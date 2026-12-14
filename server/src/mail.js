import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { config } from './config.js';
import { pool, withSpaceLock } from './db.js';
import { applyChange } from './sync.js';
import { cleanNotes } from './entities.js';
import { storeFile } from './files.js';
import { notifySpace } from './live.js';

/**
 * Email to task. Each account has a private code; mail sent or forwarded to
 * tasks+<code>@domain (or <code>@domain with a catch-all) lands in that
 * account's Inbox. Works with Gmail and Outlook forwarding rules or a manual
 * "Forward".
 */

const CODE = /^[0-9a-f]{12}$/;
const MAX_ATTACHMENTS = 20;

/** Pull the account code out of a recipient address. */
export function codeFromAddress(address) {
  const local = String(address || '').toLowerCase().split('@')[0] || '';
  const plus = local.split('+');
  for (const candidate of [plus[1], plus[0]]) if (candidate && CODE.test(candidate)) return candidate;
  return null;
}

export function cleanSubject(subject) {
  let s = String(subject || '').trim();
  // Drop any number of Fwd:/FW:/RE: style prefixes (English and Hebrew clients).
  while (/^(fwd?|fw|re|הועבר|השב)\s*:\s*/i.test(s)) s = s.replace(/^(fwd?|fw|re|הועבר|השב)\s*:\s*/i, '');
  return s || '(no subject)';
}

const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function textToHtml(text) {
  return String(text || '')
    .split(/\n{2,}/)
    .map((p) => `<p>${esc(p).replace(/\n/g, '<br>')}</p>`)
    .join('');
}

function recipients(parsed) {
  const out = [];
  for (const field of ['to', 'cc', 'bcc']) {
    const v = parsed[field];
    for (const group of Array.isArray(v) ? v : v ? [v] : []) {
      for (const a of group.value || []) if (a.address) out.push(a.address);
    }
  }
  for (const h of ['delivered-to', 'x-original-to', 'envelope-to']) {
    const v = parsed.headers.get(h);
    for (const item of Array.isArray(v) ? v : v ? [v] : []) {
      const text = typeof item === 'string' ? item : item?.text || item?.value?.[0]?.address;
      if (text) out.push(String(text).replace(/.*<|>.*/g, ''));
    }
  }
  return out;
}

/** Turn one raw message into a task. Returns the task id, or null if it is not for anyone. */
export async function messageToTask(raw) {
  const parsed = await simpleParser(raw);
  const key = crypto
    .createHash('sha256')
    .update(parsed.messageId || `${parsed.date}|${parsed.subject}|${parsed.from?.text}`)
    .digest('hex');
  const [seen] = await pool.query('SELECT 1 FROM mail_seen WHERE message_key = ?', [key]);
  if (seen.length) return null;

  let user = null;
  for (const addr of recipients(parsed)) {
    const code = codeFromAddress(addr);
    if (!code) continue;
    const [rows] = await pool.query('SELECT id FROM users WHERE inbox_code = ?', [code]);
    if (rows.length) {
      user = rows[0];
      break;
    }
  }
  if (!user) {
    await pool.query('INSERT IGNORE INTO mail_seen (message_key, created_at) VALUES (?, ?)', [key, Date.now()]);
    return null;
  }

  const now = Date.now();
  const from = parsed.from?.text ? `<p><em>From ${esc(parsed.from.text)}</em></p>` : '';
  const body = parsed.html ? parsed.html : textToHtml(parsed.text);
  const taskId = crypto.randomUUID();

  // Write files to temp first so the transaction stays short.
  const files = [];
  for (const att of (parsed.attachments || []).slice(0, MAX_ATTACHMENTS)) {
    if (att.related && att.contentDisposition === 'inline') continue; // signature images etc.
    if (att.size > config.maxUploadBytes) continue;
    const tmp = path.join(os.tmpdir(), `clearly-${crypto.randomUUID()}`);
    await fsp.writeFile(tmp, att.content);
    files.push({ id: crypto.randomUUID(), tmp, att });
  }

  try {
    // Email lands in the Inbox of the person's personal space (same id as the account).
    const spaceId = user.id;
    await withSpaceLock(spaceId, async (conn, nextRev) => {
      await applyChange(conn, nextRev, user.id, spaceId, 'tasks', {
        id: taskId,
        createdAt: now,
        clientMtime: now,
        deleted: 0,
        cols: {
          list_id: 'inbox',
          title: cleanSubject(parsed.subject).slice(0, 1000),
          notes: cleanNotes(from + body),
          position: -now,
        },
      });
      await conn.query('UPDATE tasks SET source = ? WHERE id = ?', ['email', taskId]);
      for (const f of files) {
        await applyChange(conn, nextRev, user.id, spaceId, 'attachments', {
          id: f.id,
          createdAt: now,
          clientMtime: now,
          deleted: 0,
          cols: {
            task_id: taskId,
            filename: (f.att.filename || 'attachment').slice(0, 255),
            mime: f.att.contentType || 'application/octet-stream',
            size: f.att.size,
          },
        });
        await storeFile(conn, nextRev, spaceId, f.id, f.tmp, { size: f.att.size, mime: f.att.contentType });
      }
      await conn.query('INSERT INTO mail_seen (message_key, created_at) VALUES (?, ?)', [key, now]);
    });
  } finally {
    for (const f of files) await fsp.unlink(f.tmp).catch(() => {});
  }
  notifySpace(user.id);
  return taskId;
}

async function pollOnce() {
  const client = new ImapFlow({
    host: config.mail.imapHost,
    port: config.mail.imapPort,
    secure: config.mail.imapPort === 993,
    auth: { user: config.mail.imapUser, pass: config.mail.imapPassword },
    logger: false,
  });
  await client.connect();
  const lock = await client.getMailboxLock('INBOX');
  try {
    const uids = (await client.search({ seen: false }, { uid: true })) || [];
    for (const uid of uids) {
      const msg = await client.fetchOne(String(uid), { source: true }, { uid: true });
      try {
        if (msg?.source) await messageToTask(msg.source);
      } catch (err) {
        console.error('[mail] could not turn message into a task:', err.message);
      }
      await client.messageFlagsAdd(String(uid), ['\\Seen'], { uid: true });
    }
  } finally {
    lock.release();
    await client.logout().catch(() => {});
  }
}

export function startMailPoller() {
  if (!config.mail.enabled) return;
  if (!config.mail.imapHost || !config.mail.imapUser) {
    console.warn('[mail] MAIL_ENABLED is on but IMAP settings are missing; email to task is off');
    return;
  }
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await pollOnce();
    } catch (err) {
      console.error('[mail] poll failed:', err.message);
    } finally {
      running = false;
    }
  };
  tick();
  setInterval(tick, Math.max(15, config.mail.pollSeconds) * 1000).unref();
  console.log(`[mail] reading ${config.mail.imapUser} every ${config.mail.pollSeconds}s`);
}
