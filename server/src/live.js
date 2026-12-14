import { Router } from 'express';
import { requireAuth } from './auth.js';
import { pool } from './db.js';

/**
 * Live change notifications over Server-Sent Events. A device holds
 * GET /api/live open; when another device syncs, it gets a "changed" event and
 * pulls. If a proxy breaks the stream, the client falls back to polling.
 */
const subscribers = new Map(); // userId -> Set<{ res, device }>
const MAX_STREAMS_PER_USER = 20;

export function notifyUser(userId, fromDevice = '', event = 'changed', data = {}) {
  const subs = subscribers.get(userId);
  if (!subs) return;
  for (const s of subs) {
    if (fromDevice && s.device === fromDevice) continue;
    s.res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }
}

/** Tell every member of a space that it changed. */
export async function notifySpace(spaceId, fromDevice = '') {
  try {
    const [rows] = await pool.query('SELECT user_id FROM space_members WHERE space_id = ?', [spaceId]);
    for (const r of rows) notifyUser(r.user_id, fromDevice);
  } catch (err) {
    console.error('[live] notify failed:', err.message);
  }
}

export const liveRouter = Router();

liveRouter.get('/', requireAuth, (req, res) => {
  res.set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders();
  res.write(': connected\n\n');
  const sub = { res, device: String(req.get('x-clearly-device') || '').slice(0, 100) };
  const userId = req.user.id;
  if (!subscribers.has(userId)) subscribers.set(userId, new Set());
  // Cap open streams per account; the oldest gives way (its app reconnects or polls).
  const subs = subscribers.get(userId);
  if (subs.size >= MAX_STREAMS_PER_USER) {
    const oldest = subs.values().next().value;
    subs.delete(oldest);
    oldest.res.end();
  }
  subs.add(sub);
  const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
  req.on('close', () => {
    clearInterval(ping);
    const subs = subscribers.get(userId);
    subs?.delete(sub);
    if (subs && !subs.size) subscribers.delete(userId);
  });
});
