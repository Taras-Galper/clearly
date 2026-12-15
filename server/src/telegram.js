import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Router } from 'express';
import { z } from 'zod';
import { config } from './config.js';
import { pool, withSpaceLock } from './db.js';
import { requireAuth } from './auth.js';
import { applyChange } from './sync.js';
import { cleanNotes } from './entities.js';
import { storeFile } from './files.js';
import { notifySpace } from './live.js';
import { limiter } from './limits.js';
import { messageToDraft } from './duetext.js';

/**
 * Telegram bot: a message, or a message forwarded or shared to the bot (from
 * WhatsApp too), becomes a task in the linked account's Inbox, with a due date
 * when the text names one. Photos and files come along as attachments.
 *
 * Settings (environment variables only):
 * - TELEGRAM_BOT_TOKEN: from BotFather. Without it the bot is off.
 * - TELEGRAM_ALLOWED_USERS: Telegram user IDs allowed to use the bot, comma
 *   separated. Everyone else is ignored without a reply. Empty means nobody.
 * - PUBLIC_URL: the server's https address, to register the webhook with
 *   Telegram on start.
 *
 * Safety:
 * - Telegram calls POST /api/telegram/webhook with a secret header, derived
 *   from the bot token; requests without it are refused.
 * - A Telegram user is linked to a Clearly account with a single-use code made
 *   in that account's Settings, valid for 10 minutes. Even an allowed user
 *   can't add tasks until linked, and only to the account that made the code.
 * - Each update is handled once, even when Telegram resends it.
 */

const LINK_TTL = 10 * 60_000;
const MAX_FILE = 20 * 1024 * 1024; // the Bot API's download limit
const GROUP_WINDOW = 5 * 60_000;
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

// --- settings -----------------------------------------------------------------

let settings = null;
export function configureTelegram(env = process.env) {
  const token = (env.TELEGRAM_BOT_TOKEN || '').trim();
  if (!/^\d+:[\w-]{20,}$/.test(token)) {
    if (token) console.error('Telegram bot is off: TELEGRAM_BOT_TOKEN does not look like a bot token.');
    settings = null;
    return false;
  }
  const allowed = new Set(
    String(env.TELEGRAM_ALLOWED_USERS || '')
      .split(/[\s,]+/)
      .filter((s) => /^\d{1,20}$/.test(s)),
  );
  settings = {
    token,
    allowed,
    // Telegram sends this back in a header on every webhook call.
    secret: crypto.createHmac('sha256', token).update('clearly-telegram-webhook').digest('hex'),
    publicUrl: (env.PUBLIC_URL || '').trim().replace(/\/+$/, ''),
    username: (env.TELEGRAM_BOT_USERNAME || '').trim().replace(/^@/, '') || null,
  };
  return true;
}
configureTelegram();
export const telegramEnabled = () => settings !== null;

// Calls to Telegram go through here, so tests can stand in for Telegram.
let telegramFetch = (url, init) => fetch(url, init);
export function setTelegramFetch(fn) {
  telegramFetch = fn;
}
async function callTelegram(method, body, token = settings?.token) {
  const res = await telegramFetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body || {}),
    signal: AbortSignal.timeout(15_000),
  });
  const data = await res.json().catch(() => ({}));
  if (!data.ok) throw new Error(`Telegram ${method} failed: ${data.description || res.status}`);
  return data.result;
}

/** On start: learn the bot's username and point Telegram at our webhook. */
export async function startTelegram() {
  if (!settings) return;
  try {
    const me = await callTelegram('getMe');
    settings.username ??= me.username;
  } catch (err) {
    console.error('Telegram: could not read the bot\'s name:', err.message);
  }
  if (!settings.publicUrl.startsWith('https://')) {
    console.error('Telegram webhook not set: PUBLIC_URL must be the https address of this server.');
    return;
  }
  try {
    await callTelegram('setWebhook', {
      url: `${settings.publicUrl}/api/telegram/webhook`,
      secret_token: settings.secret,
      allowed_updates: ['message'],
      max_connections: 5,
    });
    console.log('Telegram webhook set.');
  } catch (err) {
    console.error('Telegram: could not set the webhook:', err.message);
  }
}

// --- linking (from Settings) ----------------------------------------------------

const validTz = (tz) => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

export const telegramRouter = Router();

telegramRouter.get('/', requireAuth, async (req, res) => {
  const own = await ownBotOf(req.user.id, { health: true });
  if (!settings) return res.json({ enabled: false, own });
  const [rows] = await pool.query('SELECT name, created_at FROM telegram_accounts WHERE user_id = ? ORDER BY created_at', [req.user.id]);
  res.json({ enabled: true, own, bot: settings.username, linked: rows.map((r) => ({ name: r.name, linkedAt: Number(r.created_at) })) });
});

// --- an account's own bot (Settings → Telegram → Connect your bot) -------------

const TOKEN_RE = /^\d{5,20}:[\w-]{30,60}$/;
const parseAllowed = (s) => [...new Set(String(s || '').split(/[\s,]+/).filter((x) => /^\d{1,20}$/.test(x)))];

async function ownBotOf(userId, { health = false } = {}) {
  const [rows] = await pool.query('SELECT token, username, allowed, stranger, last_message_at FROM telegram_bots WHERE user_id = ?', [userId]);
  if (!rows.length) return null;
  const row = rows[0];
  // Never the token: it stays on the server.
  const own = {
    username: row.username,
    allowed: parseAllowed(row.allowed),
    stranger: row.stranger || null,
    lastMessageAt: row.last_message_at ? Number(row.last_message_at) : null,
  };
  if (health) own.health = await webhookHealth(row.token);
  return own;
}

/** What Telegram says about delivering to our webhook (the token is needed to ask). */
async function webhookHealth(token) {
  try {
    const info = await callTelegram('getWebhookInfo', {}, token);
    const recent = info.last_error_date && Date.now() / 1000 - info.last_error_date < 24 * 3600;
    return {
      hooked: /\/api\/telegram\/hook\/[0-9a-f]{32}$/.test(info.url || ''),
      pending: Number(info.pending_update_count) || 0,
      lastError: recent ? String(info.last_error_message || 'unknown error').slice(0, 200) : null,
      lastErrorAt: recent ? info.last_error_date * 1000 : null,
    };
  } catch (err) {
    return { unreachable: true, reason: err.message.replace(/^Telegram \w+ failed: /, '').slice(0, 200) };
  }
}

/** This server's https address, for the webhook. */
function publicBase(req) {
  const env = (process.env.PUBLIC_URL || '').trim().replace(/\/+$/, '');
  if (env.startsWith('https://')) return env;
  return req.secure && req.hostname !== 'localhost' ? `https://${req.hostname}` : null;
}

const botSaves = limiter(15 * 60_000, 10);
const ownBotSchema = z.object({
  token: z.string().trim().regex(TOKEN_RE, 'That doesn’t look like a bot token from @BotFather'),
  allowed: z.string().max(400),
  tz: z.string().max(64).refine(validTz).optional(),
});

telegramRouter.put('/bot', requireAuth, async (req, res) => {
  if (botSaves(req.user.id)) return res.status(429).json({ error: 'Too many tries. Wait a few minutes.' });
  const parsed = ownBotSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Check the fields' });
  const { token, tz = 'UTC' } = parsed.data;
  const allowed = parseAllowed(parsed.data.allowed);
  if (!allowed.length) return res.status(400).json({ error: 'Add your Telegram user ID (a number), so only you can use the bot' });
  const base = publicBase(req);
  if (!base) return res.status(400).json({ error: 'The bot needs this server to be on https' });

  const tokenHash = sha256(token);
  const [taken] = await pool.query('SELECT user_id FROM telegram_bots WHERE token_hash = ?', [tokenHash]);
  if (taken.length && taken[0].user_id !== req.user.id) return res.status(409).json({ error: 'That bot is connected to another account' });
  const [old] = await pool.query('SELECT id FROM telegram_bots WHERE user_id = ?', [req.user.id]);
  const id = old.length ? old[0].id : crypto.randomBytes(16).toString('hex');
  const secret = crypto.randomBytes(32).toString('hex');

  let me;
  try {
    me = await callTelegram('getMe', {}, token);
  } catch {
    return res.status(400).json({ error: 'Telegram didn’t accept that token. Copy it again from @BotFather.' });
  }
  try {
    await hookUp(token, base, id, secret);
  } catch (err) {
    return res.status(502).json({ error: `Telegram refused the connection: ${err.message.replace(/^Telegram \w+ failed: /, '')}` });
  }
  await pool.query(
    `INSERT INTO telegram_bots (id, user_id, token, token_hash, secret, username, allowed, tz, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE token = VALUES(token), token_hash = VALUES(token_hash), secret = VALUES(secret), username = VALUES(username),
       allowed = VALUES(allowed), tz = VALUES(tz), stranger = NULL`,
    [id, req.user.id, token, tokenHash, secret, String(me.username || '').slice(0, 64), allowed.join(','), tz, Date.now()],
  );
  res.json({ own: await ownBotOf(req.user.id) });
});

const hookUp = (token, base, id, secret) =>
  callTelegram('setWebhook', { url: `${base}/api/telegram/hook/${id}`, secret_token: secret, allowed_updates: ['message'], max_connections: 5 }, token);

/** Points Telegram at this server again (after a failure Telegram gave up on). */
telegramRouter.post('/bot/reconnect', requireAuth, async (req, res) => {
  if (botSaves(req.user.id)) return res.status(429).json({ error: 'Too many tries. Wait a few minutes.' });
  const [rows] = await pool.query('SELECT id, token FROM telegram_bots WHERE user_id = ?', [req.user.id]);
  if (!rows.length) return res.status(404).json({ error: 'No bot is connected' });
  const base = publicBase(req);
  if (!base) return res.status(400).json({ error: 'The bot needs this server to be on https' });
  const secret = crypto.randomBytes(32).toString('hex');
  try {
    await hookUp(rows[0].token, base, rows[0].id, secret);
  } catch (err) {
    return res.status(502).json({ error: `Telegram refused the connection: ${err.message.replace(/^Telegram \w+ failed: /, '')}` });
  }
  await pool.query('UPDATE telegram_bots SET secret = ? WHERE id = ?', [secret, rows[0].id]);
  res.json({ own: await ownBotOf(req.user.id, { health: true }) });
});

/** Lets the Telegram user the bot last turned away use it. */
telegramRouter.post('/bot/allow', requireAuth, async (req, res) => {
  const id = String(req.body?.id ?? '');
  const [rows] = await pool.query('SELECT allowed, stranger FROM telegram_bots WHERE user_id = ?', [req.user.id]);
  // Only the ID the bot actually saw, so this can't be used to add anyone else.
  if (!rows.length || !/^\d{1,20}$/.test(id) || rows[0].stranger !== id) return res.status(400).json({ error: 'Nothing to allow' });
  const allowed = [...new Set([...parseAllowed(rows[0].allowed), id])].join(',');
  if (allowed.length > 500) return res.status(400).json({ error: 'Too many people allowed' });
  await pool.query('UPDATE telegram_bots SET allowed = ?, stranger = NULL WHERE user_id = ?', [allowed, req.user.id]);
  res.json({ own: await ownBotOf(req.user.id) });
});

telegramRouter.delete('/bot', requireAuth, async (req, res) => {
  const [rows] = await pool.query('SELECT token FROM telegram_bots WHERE user_id = ?', [req.user.id]);
  if (rows.length) {
    await callTelegram('deleteWebhook', {}, rows[0].token).catch(() => {});
    await pool.query('DELETE FROM telegram_bots WHERE user_id = ?', [req.user.id]);
  }
  res.json({ ok: true });
});

telegramRouter.post('/link', requireAuth, async (req, res) => {
  if (!settings) return res.status(503).json({ error: 'The Telegram bot is not set up on this server' });
  const tz = z.string().max(64).refine(validTz).safeParse(req.body?.tz);
  const code = crypto.randomBytes(18).toString('base64url'); // 24 chars, fits Telegram's /start
  await pool.query('DELETE FROM telegram_link_codes WHERE user_id = ? OR expires_at < ?', [req.user.id, Date.now()]);
  const expiresAt = Date.now() + LINK_TTL;
  await pool.query('INSERT INTO telegram_link_codes (code_hash, user_id, tz, expires_at) VALUES (?, ?, ?, ?)', [
    sha256(code),
    req.user.id,
    tz.success ? tz.data : 'UTC',
    expiresAt,
  ]);
  res.status(201).json({
    code,
    expiresAt,
    url: settings.username ? `https://t.me/${settings.username}?start=${code}` : null,
  });
});

telegramRouter.delete('/link', requireAuth, async (req, res) => {
  await pool.query('DELETE FROM telegram_accounts WHERE user_id = ?', [req.user.id]);
  await pool.query('DELETE FROM telegram_link_codes WHERE user_id = ?', [req.user.id]);
  res.json({ ok: true });
});

// --- webhook ------------------------------------------------------------------

const perSender = limiter(60_000, 30);

function secretOk(header, secret) {
  const a = Buffer.from(String(header || ''));
  const b = Buffer.from(secret);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * Answers with a sendMessage call of its own. A reply put in the webhook's
 * response body is dropped silently when anything on the way changes the
 * response, and nothing reports it; a call of our own fails loudly instead.
 */
async function reply(res, chatId, text, token) {
  try {
    await callTelegram('sendMessage', { chat_id: chatId, text, link_preview_options: { is_disabled: true } }, token);
  } catch (err) {
    console.error('Telegram: could not send a reply:', err.message);
  }
  res.json({});
}

/**
 * Checks shared by both kinds of bot. Returns the message to handle, or null
 * when the request was answered already (ignored, limited or a repeat).
 */
async function acceptUpdate(req, res, { secret, allowed, dedupeKey, onStranger }) {
  if (!secretOk(req.get('x-telegram-bot-api-secret-token'), secret)) {
    res.status(401).json({ error: 'Unauthorized' });
    return null;
  }
  const update = req.body || {};
  const msg = update.message;
  const from = msg?.from;
  // Only private chats with allowed people; everyone else gets no answer at all.
  if (!msg || !from || from.is_bot || msg.chat?.type !== 'private' || !allowed.has(String(from.id))) {
    if (msg && from && !from.is_bot && msg.chat?.type === 'private' && Number.isSafeInteger(from.id)) {
      console.log(`Telegram: ignored a message from user ${from.id}, who is not on the allowed list`);
      await onStranger?.(String(from.id));
    }
    res.json({});
    return null;
  }
  if (perSender(String(from.id))) {
    res.json({});
    return null;
  }
  // Telegram resends an update until it gets a 200; handle each one once.
  if (Number.isSafeInteger(update.update_id)) {
    const [seen] = await pool.query('INSERT IGNORE INTO mail_seen (message_key, created_at) VALUES (?, ?)', [
      sha256(`${dedupeKey}:${update.update_id}`),
      Date.now(),
    ]);
    if (!seen.affectedRows) {
      res.json({});
      return null;
    }
  }
  return msg;
}

telegramRouter.post('/webhook', async (req, res) => {
  if (!settings) return res.status(404).json({ error: 'Not found' });
  const msg = await acceptUpdate(req, res, { secret: settings.secret, allowed: settings.allowed, dedupeKey: 'telegram' });
  if (!msg) return;
  const from = msg.from;
  const chatId = msg.chat.id;
  const text = String(msg.text ?? msg.caption ?? '');

  const start = /^\/start(?:@\w+)?(?:\s+([\w-]{1,64}))?\s*$/.exec(text);
  if (start) return reply(res, chatId, await link(from, chatId, start[1]), settings.token);

  const [acct] = await pool.query('SELECT user_id, tz FROM telegram_accounts WHERE telegram_id = ?', [String(from.id)]);
  if (!acct.length) return reply(res, chatId, 'This chat is not linked yet. In Clearly, open Settings → Telegram → Link Telegram.', settings.token);
  if (/^\/(help)(?:@\w+)?\s*$/.test(text)) return reply(res, chatId, 'Send or forward me anything and it becomes a task in your Clearly Inbox.', settings.token);

  const result = await messageToTask(msg, acct[0].user_id, acct[0].tz, settings.token);
  if (!result) return res.json({});
  return reply(res, chatId, result, settings.token);
});

// Messages to an account's own bot: from its allowed people straight to that account's Inbox.
telegramRouter.post('/hook/:id', async (req, res) => {
  if (!/^[0-9a-f]{32}$/.test(req.params.id)) return res.status(404).json({ error: 'Not found' });
  const [rows] = await pool.query('SELECT * FROM telegram_bots WHERE id = ?', [req.params.id]);
  if (!rows.length) return res.status(404).json({ error: 'Not found' });
  const bot = rows[0];
  const msg = await acceptUpdate(req, res, {
    secret: bot.secret,
    allowed: new Set(parseAllowed(bot.allowed)),
    dedupeKey: `telegram-bot:${bot.id}`,
    onStranger: (id) => pool.query('UPDATE telegram_bots SET stranger = ? WHERE id = ?', [id, bot.id]),
  });
  if (!msg) return;
  await pool.query('UPDATE telegram_bots SET last_message_at = ? WHERE id = ?', [Date.now(), bot.id]);
  const chatId = msg.chat.id;
  const text = String(msg.text ?? msg.caption ?? '');
  if (/^\/(start|help)(?:@\w+)?(?:\s.*)?$/.test(text)) {
    return reply(res, chatId, 'Connected to Clearly. Send or forward me anything and it becomes a task in your Inbox.', bot.token);
  }
  const result = await messageToTask(msg, bot.user_id, bot.tz, bot.token);
  if (!result) return res.json({});
  return reply(res, chatId, result, bot.token);
});

async function link(from, chatId, code) {
  if (!code) {
    const [rows] = await pool.query('SELECT 1 FROM telegram_accounts WHERE telegram_id = ?', [String(from.id)]);
    return rows.length
      ? 'Send or forward me anything and it becomes a task in your Clearly Inbox.'
      : 'To link this chat, open Clearly: Settings → Telegram → Link Telegram.';
  }
  const hash = sha256(code);
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [rows] = await conn.query('SELECT user_id, tz, expires_at FROM telegram_link_codes WHERE code_hash = ? FOR UPDATE', [hash]);
    await conn.query('DELETE FROM telegram_link_codes WHERE code_hash = ?', [hash]);
    if (!rows.length || Number(rows[0].expires_at) < Date.now()) {
      await conn.commit();
      return 'That link has expired. In Clearly, open Settings → Telegram and tap Link Telegram again.';
    }
    const name = [from.first_name, from.last_name].filter(Boolean).join(' ').slice(0, 100) || (from.username ? `@${from.username}` : 'Telegram');
    await conn.query(
      `INSERT INTO telegram_accounts (telegram_id, user_id, chat_id, name, tz, created_at) VALUES (?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE user_id = VALUES(user_id), chat_id = VALUES(chat_id), name = VALUES(name), tz = VALUES(tz), created_at = VALUES(created_at)`,
      [String(from.id), rows[0].user_id, String(chatId), name, rows[0].tz, Date.now()],
    );
    await conn.commit();
    return 'Linked to Clearly. Send or forward me anything and it becomes a task in your Inbox.';
  } catch (err) {
    await conn.rollback().catch(() => {});
    throw err;
  } finally {
    conn.release();
  }
}

// --- message → task -------------------------------------------------------------

const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const textToHtml = (text) =>
  String(text)
    .split(/\n{2,}/)
    .map((p) => `<p>${esc(p).replace(/\n/g, '<br>')}</p>`)
    .join('');

function forwardedFrom(msg) {
  const o = msg.forward_origin;
  if (o) {
    if (o.type === 'user') return [o.sender_user?.first_name, o.sender_user?.last_name].filter(Boolean).join(' ');
    if (o.type === 'hidden_user') return o.sender_user_name || '';
    if (o.type === 'chat') return o.sender_chat?.title || '';
    if (o.type === 'channel') return o.chat?.title || '';
  }
  if (msg.forward_from) return [msg.forward_from.first_name, msg.forward_from.last_name].filter(Boolean).join(' ');
  return msg.forward_sender_name || msg.forward_from_chat?.title || '';
}

const SAFE_MIME = /^[\w.+-]{1,60}\/[\w.+-]{1,80}$/;
const safeMime = (m, dflt = 'application/octet-stream') => (SAFE_MIME.test(m || '') ? m : dflt);

/** The file in a message, if any: { fileId, name, mime, size }. */
function fileOf(msg) {
  if (msg.photo?.length) {
    const p = msg.photo[msg.photo.length - 1]; // largest size
    return { fileId: p.file_id, name: `photo-${msg.message_id}.jpg`, mime: 'image/jpeg', size: p.file_size };
  }
  for (const kind of ['document', 'video', 'audio', 'voice', 'video_note', 'animation']) {
    const f = msg[kind];
    if (!f) continue;
    const ext = { video: 'mp4', audio: 'mp3', voice: 'ogg', video_note: 'mp4', animation: 'mp4' }[kind] || 'bin';
    return {
      fileId: f.file_id,
      name: f.file_name || `${kind}-${msg.message_id}.${ext}`,
      mime: safeMime(f.mime_type, kind === 'voice' ? 'audio/ogg' : 'application/octet-stream'),
      size: f.file_size,
    };
  }
  return null;
}

async function download(file, token) {
  if (file.size && (file.size > MAX_FILE || file.size > config.maxUploadBytes)) return null;
  const info = await callTelegram('getFile', { file_id: file.fileId }, token);
  if (!info.file_path || !/^[\w./-]+$/.test(info.file_path)) return null;
  const res = await telegramFetch(`https://api.telegram.org/file/bot${token}/${info.file_path}`, {
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) return null;
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_FILE || buf.length > config.maxUploadBytes) return null;
  const tmp = path.join(os.tmpdir(), `clearly-tg-${crypto.randomUUID()}`);
  await fsp.writeFile(tmp, buf);
  return { tmp, size: buf.length };
}

const formatDue = (date, time) => {
  const d = new Date(`${date}T00:00:00Z`);
  const day = d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  return time ? `${day}, ${time}` : day;
};

/** Make (or, for an album, add to) a task. Returns the reply text, or null. */
async function messageToTask(msg, userId, tz, token) {
  const text = String(msg.text ?? msg.caption ?? '');
  const file = fileOf(msg);
  if (!text.trim() && !file) return 'I can add text, photos and files. This kind of message isn’t supported yet.';

  const sentAt = Number.isFinite(msg.date) ? new Date(msg.date * 1000) : new Date();
  const draft = messageToDraft(text, sentAt, tz || 'UTC');
  let fileNote = '';
  let stored = null;
  if (file) {
    stored = await download(file, token).catch((err) => {
      console.error('Telegram file download failed:', err.message);
      return null;
    });
    if (!stored) fileNote = `<p><em>${esc(file.name)} could not be attached (over ${Math.round(Math.min(MAX_FILE, config.maxUploadBytes) / 1048576)} MB, or not downloadable).</em></p>`;
  }

  const origin = forwardedFrom(msg);
  const notes = cleanNotes(
    (origin ? `<p><em>Forwarded from ${esc(origin)}</em></p>` : '') + (draft.notesText ? textToHtml(draft.notesText) : '') + fileNote,
  );
  const title = draft.title || (file ? file.name : 'Telegram message');
  const now = Date.now();
  const spaceId = userId; // the personal space, whose Inbox this goes to
  let taskId = crypto.randomUUID();
  let addedToAlbum = false;

  try {
    await withSpaceLock(spaceId, async (conn, nextRev) => {
      // Photos sent together arrive one message each; keep them on one task.
      if (msg.media_group_id) {
        const groupKey = sha256(`tg-group:${msg.chat.id}:${msg.media_group_id}`);
        const [g] = await conn.query('SELECT task_id FROM telegram_groups WHERE group_key = ? AND created_at > ?', [groupKey, now - GROUP_WINDOW]);
        if (g.length) {
          taskId = g[0].task_id;
          addedToAlbum = true;
        } else {
          await conn.query('REPLACE INTO telegram_groups (group_key, task_id, created_at) VALUES (?, ?, ?)', [groupKey, taskId, now]);
        }
      }
      if (!addedToAlbum) {
        await applyChange(conn, nextRev, userId, spaceId, 'tasks', {
          id: taskId,
          createdAt: now,
          clientMtime: now,
          deleted: 0,
          cols: {
            list_id: 'inbox',
            title: title.slice(0, 1000),
            notes,
            due_date: draft.dueDate,
            due_time: draft.dueTime,
            position: -now,
          },
        });
        await conn.query('UPDATE tasks SET source = ? WHERE id = ?', ['telegram', taskId]);
      } else if (draft.title) {
        // A caption on a later photo of the album: add it to the notes.
        const [t] = await conn.query('SELECT notes FROM tasks WHERE id = ?', [taskId]);
        if (t.length) {
          await applyChange(conn, nextRev, userId, spaceId, 'tasks', {
            id: taskId,
            clientMtime: now,
            deleted: 0,
            cols: { notes: cleanNotes((t[0].notes || '') + textToHtml(text)) },
          });
        }
      }
      if (stored) {
        const attId = crypto.randomUUID();
        await applyChange(conn, nextRev, userId, spaceId, 'attachments', {
          id: attId,
          createdAt: now,
          clientMtime: now,
          deleted: 0,
          cols: { task_id: taskId, filename: file.name.slice(0, 255), mime: file.mime, size: stored.size },
        });
        await storeFile(conn, nextRev, spaceId, attId, stored.tmp, { size: stored.size, mime: file.mime });
      }
    });
  } finally {
    if (stored) await fsp.unlink(stored.tmp).catch(() => {});
  }
  notifySpace(spaceId);
  if (addedToAlbum) return null; // one reply per album
  return `Added to Inbox: ${title}${draft.dueDate ? `\nDue ${formatDue(draft.dueDate, draft.dueTime)}` : ''}`;
}
