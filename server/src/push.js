import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import * as webpush from 'web-push';
import { pool, getSetting, setSetting } from './db.js';
import { requireAuth, SESSION_IDLE_MS } from './auth.js';

/**
 * Push notifications (Web Push). A signed-in device turns them on in Settings;
 * the browser gives us a subscription (an address at its push service plus
 * keys), and the server sends notifications for tasks coming due:
 * - a task with a due time: when that time comes (within REMINDER_WINDOW);
 * - tasks due today without a time: one morning summary, MORNING_FROM–MORNING_TO
 *   in the device's own time zone.
 *
 * Keys: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT live only in the
 * server's environment variables. Without them push is off and the Settings
 * switch is hidden.
 *
 * Timing: the scheduler runs every minute while the server is up. Hostinger
 * stops an idle Node app after a few minutes, so a cron job also calls
 * /api/push/tick every minute to wake it; extra calls are ignored.
 *
 * Safety: a subscription belongs to one account and one signed-in session;
 * signing out (or the session expiring) stops its notifications. Only real push
 * services are accepted as addresses, so the server cannot be made to send
 * requests anywhere else.
 */

const REMINDER_WINDOW = 15 * 60_000;
const MORNING_FROM = 8;
const MORNING_TO = 11;
const TICK_GAP = 20_000;
const MAX_SUBS_PER_USER = 20;
const MAX_FAILURES = 10;
const SENT_KEEP = 3 * 86400_000;

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

// --- keys -------------------------------------------------------------------

let vapid = null;
export function configurePush(env = process.env) {
  vapid = null;
  const publicKey = (env.VAPID_PUBLIC_KEY || '').trim();
  const privateKey = (env.VAPID_PRIVATE_KEY || '').trim();
  if (!publicKey || !privateKey) return false;
  const subject = (env.VAPID_SUBJECT || '').trim() || 'mailto:noreply@example.invalid';
  try {
    // Checks the keys' format; never logs them.
    webpush.getVapidHeaders('https://fcm.googleapis.com', subject, publicKey, privateKey, 'aes128gcm');
    vapid = { subject, publicKey, privateKey };
    return true;
  } catch (err) {
    console.error('Push is off: the VAPID keys or subject are not valid.', err.message);
    return false;
  }
}
configurePush();
export const pushEnabled = () => vapid !== null;

const FALLBACK_SUBJECT = 'mailto:noreply@example.invalid';
/**
 * Without keys in the environment, the server makes its own pair once and
 * keeps it in the database (server_settings), so push works with no setup.
 * The private key never leaves the server.
 */
export async function loadPushKeys(env = process.env) {
  if (configurePush(env)) return true;
  if ((env.VAPID_PUBLIC_KEY || '').trim() || (env.VAPID_PRIVATE_KEY || '').trim()) return false; // set but invalid
  let stored = await getSetting('vapid_keys');
  if (!stored) {
    const k = webpush.generateVAPIDKeys();
    // INSERT IGNORE: if two starts race, both end up with the first pair.
    await pool.query('INSERT IGNORE INTO server_settings (name, value, updated_at) VALUES (?, ?, ?)', [
      'vapid_keys',
      JSON.stringify({ publicKey: k.publicKey, privateKey: k.privateKey }),
      Date.now(),
    ]);
    stored = await getSetting('vapid_keys');
  }
  const { publicKey, privateKey } = JSON.parse(stored);
  const subject = (env.VAPID_SUBJECT || '').trim() || (await getSetting('vapid_subject')) || FALLBACK_SUBJECT;
  vapid = { subject, publicKey, privateKey, subjectFromEnv: !!(env.VAPID_SUBJECT || '').trim() };
  return true;
}

/** Push services want a contact address: the site's own https address will do. */
async function learnSubject(req) {
  if (!vapid || vapid.subjectFromEnv || !req.secure) return;
  const subject = `https://${req.hostname}`;
  if (vapid.subject === subject || !/^[a-z0-9.-]+$/i.test(req.hostname) || req.hostname === 'localhost') return;
  vapid = { ...vapid, subject };
  await setSetting('vapid_subject', subject);
}

// The sender is swappable so tests never reach a real push service.
let sender = (sub, payload, options) => webpush.sendNotification(sub, payload, options);
export function setPushSender(fn) {
  sender = fn;
}

// --- subscriptions -----------------------------------------------------------

// Push services of Chrome/Android, Firefox, Edge/Windows and Safari/iPhone.
const PUSH_HOSTS = [
  /^fcm\.googleapis\.com$/,
  /^android\.googleapis\.com$/,
  /^updates\.push\.services\.mozilla\.com$/,
  /^[a-z0-9-]+\.push\.services\.mozilla\.com$/,
  /^[a-z0-9-]+\.notify\.windows\.com$/,
  /^web\.push\.apple\.com$/,
  /^[a-z0-9-]+\.push\.apple\.com$/,
];
export function isPushEndpoint(endpoint) {
  let u;
  try {
    u = new URL(endpoint);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:' || u.username || u.password || (u.port && u.port !== '443')) return false;
  return PUSH_HOSTS.some((re) => re.test(u.hostname));
}

export function validTimeZone(tz) {
  if (typeof tz !== 'string' || !tz || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const b64url = (min, max) => z.string().regex(/^[A-Za-z0-9_-]+={0,2}$/).min(min).max(max);
const subscribeSchema = z.object({
  endpoint: z.string().max(1000).refine(isPushEndpoint, 'Not a push service address'),
  keys: z.object({ p256dh: b64url(80, 100), auth: b64url(16, 32) }),
  tz: z.string().max(64).refine(validTimeZone, 'Unknown time zone').optional(),
});

export const pushRouter = Router();

pushRouter.get('/key', (_req, res) => {
  res.json({ publicKey: vapid ? vapid.publicKey : null });
});

pushRouter.post('/subscribe', requireAuth, async (req, res) => {
  if (!vapid) return res.status(503).json({ error: 'Notifications are not set up on this server' });
  const parsed = subscribeSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid subscription' });
  const { endpoint, keys, tz = 'UTC' } = parsed.data;
  await learnSubject(req);
  const hash = sha256(endpoint);
  // One browser, one subscription: a new sign-in on it takes the subscription over.
  await pool.query(
    `INSERT INTO push_subscriptions (id, user_id, session_hash, endpoint_hash, endpoint, p256dh, auth, tz, created_at, failures)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
     ON DUPLICATE KEY UPDATE user_id = VALUES(user_id), session_hash = VALUES(session_hash), endpoint = VALUES(endpoint),
       p256dh = VALUES(p256dh), auth = VALUES(auth), tz = VALUES(tz), failures = 0`,
    [crypto.randomUUID(), req.user.id, req.tokenHash, hash, endpoint, keys.p256dh, keys.auth, tz, Date.now()],
  );
  // Keep each account's list short: drop the oldest beyond the limit.
  const [rows] = await pool.query('SELECT id FROM push_subscriptions WHERE user_id = ? ORDER BY created_at DESC', [req.user.id]);
  const extra = rows.slice(MAX_SUBS_PER_USER).map((r) => r.id);
  if (extra.length) await pool.query('DELETE FROM push_subscriptions WHERE id IN (?)', [extra]);
  res.status(201).json({ ok: true });
});

pushRouter.post('/unsubscribe', requireAuth, async (req, res) => {
  const endpoint = typeof req.body?.endpoint === 'string' ? req.body.endpoint : '';
  if (endpoint) {
    await pool.query('DELETE FROM push_subscriptions WHERE endpoint_hash = ? AND user_id = ?', [sha256(endpoint), req.user.id]);
  } else {
    // No address given: stop notifications for this signed-in device.
    await pool.query('DELETE FROM push_subscriptions WHERE session_hash = ? AND user_id = ?', [req.tokenHash, req.user.id]);
  }
  res.json({ ok: true });
});

// Wakes the server and runs the scheduler. Called by a cron job; harmless to
// call more often, since runs closer together than TICK_GAP are skipped.
let lastTick = 0;
pushRouter.all('/tick', async (_req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!vapid) return res.json({ ok: true, enabled: false });
  const now = Date.now();
  if (now - lastTick < TICK_GAP) return res.json({ ok: true, skipped: true });
  lastTick = now;
  const sent = await runPushPass(now);
  res.json({ ok: true, sent });
});

// --- scheduler ---------------------------------------------------------------

/** Local date ('YYYY-MM-DD'), hour, and minutes since a fixed point, in tz. */
export function localClock(ms, tz) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(new Date(ms))
      .map((p) => [p.type, p.value]),
  );
  const date = `${parts.year}-${parts.month}-${parts.day}`;
  const hour = Number(parts.hour);
  const minute = Number(parts.minute);
  return { date, hour, minute, wall: wallMs(date, `${parts.hour}:${parts.minute}`) };
}
/** A local date and time as milliseconds on a time-zone-free clock. */
function wallMs(date, time) {
  const [y, m, d] = date.split('-').map(Number);
  const [h, mi] = (time || '00:00').split(':').map(Number);
  return Date.UTC(y, m - 1, d, h, mi);
}
const shiftDate = (date, days) => new Date(wallMs(date, '00:00') + days * 86400_000).toISOString().slice(0, 10);

const listName = (t) => (t.list_id === 'inbox' ? 'Inbox' : t.list_title || '');

/** What to send one subscription now: [{ key, payload }]. Pure, for tests. */
export function plan(tasks, clock) {
  const out = [];
  const timed = tasks.filter((t) => t.due_time);
  for (const t of timed) {
    const late = clock.wall - wallMs(t.due_date, t.due_time);
    if (late >= 0 && late < REMINDER_WINDOW) {
      out.push({
        key: `t:${t.id}:${t.due_date}T${t.due_time}`,
        payload: { title: t.title || 'Task due', body: [t.due_time, listName(t)].filter(Boolean).join(' · '), tag: `task-${t.id}`, taskId: t.id },
      });
    }
  }
  if (clock.hour >= MORNING_FROM && clock.hour < MORNING_TO) {
    const today = tasks.filter((t) => !t.due_time && t.due_date === clock.date);
    if (today.length === 1) {
      const t = today[0];
      out.push({
        key: `d:${clock.date}`,
        payload: { title: t.title || 'Task due', body: ['Due today', listName(t)].filter(Boolean).join(' · '), tag: 'today', taskId: t.id },
      });
    } else if (today.length > 1) {
      const names = today.slice(0, 4).map((t) => t.title || 'Untitled');
      if (today.length > 4) names.push(`+${today.length - 4} more`);
      out.push({ key: `d:${clock.date}`, payload: { title: `Due today: ${today.length} tasks`, body: names.join('\n'), tag: 'today' } });
    }
  }
  return out;
}

let running = null;
/** One pass over every subscription. Returns how many notifications were sent. */
export function runPushPass(now = Date.now()) {
  if (!vapid) return Promise.resolve(0);
  // Never two passes at once (the timer and a tick can meet).
  running ??= pass(now).finally(() => {
    running = null;
  });
  return running;
}

async function pass(now) {
  await pool.query('DELETE FROM push_sent WHERE created_at < ?', [now - SENT_KEEP]);
  // Subscriptions whose sign-in has ended (signed out or expired) stop here.
  await pool.query(
    `DELETE ps FROM push_subscriptions ps LEFT JOIN sessions s ON s.token_hash = ps.session_hash
      WHERE s.token_hash IS NULL OR s.last_used_at < ?`,
    [Date.now() - SESSION_IDLE_MS],
  );
  const [subs] = await pool.query('SELECT * FROM push_subscriptions');
  const byUser = new Map();
  for (const s of subs) {
    if (!byUser.has(s.user_id)) byUser.set(s.user_id, []);
    byUser.get(s.user_id).push(s);
  }
  let sent = 0;
  for (const [userId, list] of byUser) {
    // Every date any of this person's devices might be on today.
    const dates = new Set();
    for (const s of list) {
      const d = localClock(now, s.tz).date;
      dates.add(shiftDate(d, -1)).add(d);
    }
    const [tasks] = await pool.query(
      `SELECT t.id, t.title, t.list_id, t.due_date, t.due_time, l.title AS list_title
         FROM tasks t
         JOIN space_members m ON m.space_id = t.space_id AND m.user_id = ?
         LEFT JOIN lists l ON l.id = t.list_id
        WHERE t.due_date IN (?) AND t.done = 0 AND t.deleted = 0 AND t.archived_at IS NULL
          AND t.parent_id IS NULL AND (t.list_id = 'inbox' OR (l.id IS NOT NULL AND l.deleted = 0))
        ORDER BY t.due_time IS NULL, t.due_time, t.position`,
      [userId, [...dates]],
    );
    for (const s of list) {
      for (const n of plan(tasks, localClock(now, s.tz))) {
        // Claim first, so the timer and a tick never send the same thing twice.
        const [claim] = await pool.query('INSERT IGNORE INTO push_sent (sub_id, sent_key, created_at) VALUES (?, ?, ?)', [s.id, n.key, now]);
        if (!claim.affectedRows) continue;
        if (await deliver(s, n.payload)) sent++;
        else await pool.query('DELETE FROM push_sent WHERE sub_id = ? AND sent_key = ?', [s.id, n.key]);
      }
    }
  }
  return sent;
}

async function deliver(sub, payload) {
  try {
    await sender(
      { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
      JSON.stringify({ ...payload, url: payload.taskId ? `/?task=${encodeURIComponent(payload.taskId)}` : '/' }),
      { vapidDetails: { subject: vapid.subject, publicKey: vapid.publicKey, privateKey: vapid.privateKey }, TTL: 3600, urgency: 'high', timeout: 15_000 },
    );
    if (sub.failures) await pool.query('UPDATE push_subscriptions SET failures = 0 WHERE id = ?', [sub.id]);
    return true;
  } catch (err) {
    const code = err?.statusCode;
    if (code === 404 || code === 410) {
      // The browser dropped this subscription; forget it.
      await pool.query('DELETE FROM push_subscriptions WHERE id = ?', [sub.id]);
    } else {
      await pool.query('UPDATE push_subscriptions SET failures = failures + 1 WHERE id = ?', [sub.id]);
      await pool.query('DELETE FROM push_subscriptions WHERE id = ? AND failures >= ?', [sub.id, MAX_FAILURES]);
      console.error('Push send failed:', code || err?.message);
    }
    return false;
  }
}

let timer = null;
export function startPushScheduler() {
  if (!vapid || timer) return;
  timer = setInterval(() => runPushPass().catch((err) => console.error('Push pass failed:', err)), 60_000);
  timer.unref();
}
