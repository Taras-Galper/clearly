import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { Router } from 'express';
import { z } from 'zod';
import { pool, ensurePersonalSpace } from './db.js';

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
export const newInboxCode = () => crypto.randomBytes(6).toString('hex'); // 12 chars

async function createSession(userId, device) {
  const token = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  await pool.query(
    'INSERT INTO sessions (token_hash, user_id, device, created_at, last_used_at) VALUES (?, ?, ?, ?, ?)',
    [sha256(token), userId, String(device || '').slice(0, 100), now, now],
  );
  return token;
}

function publicUser(u) {
  // The personal space has the account's id.
  return { id: u.id, email: u.email, name: u.name, inboxCode: u.inbox_code, personalSpaceId: u.id };
}

/** Express middleware: requires `Authorization: Bearer <token>`. */
export async function requireAuth(req, res, next) {
  const m = /^Bearer (.+)$/.exec(req.get('authorization') || '');
  if (!m) return res.status(401).json({ error: 'Sign in required' });
  const hash = sha256(m[1]);
  const [rows] = await pool.query(
    `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`,
    [hash],
  );
  if (!rows.length) return res.status(401).json({ error: 'Session expired, sign in again' });
  req.user = rows[0];
  req.tokenHash = hash;
  // Touch at most once a minute to keep writes low.
  pool
    .query('UPDATE sessions SET last_used_at = ? WHERE token_hash = ? AND last_used_at < ?', [
      Date.now(),
      hash,
      Date.now() - 60_000,
    ])
    .catch(() => {});
  next();
}

// Small in-memory limiter against password guessing.
const attempts = new Map();
function tooManyAttempts(key) {
  const now = Date.now();
  const a = attempts.get(key) || { n: 0, since: now };
  if (now - a.since > 15 * 60_000) Object.assign(a, { n: 0, since: now });
  a.n++;
  attempts.set(key, a);
  return a.n > 20;
}

const credentials = z.object({
  email: z.string().trim().toLowerCase().email().max(255),
  password: z.string().min(8, 'Use at least 8 characters').max(200),
  name: z.string().trim().max(100).optional(),
  device: z.string().max(100).optional(),
});

export const authRouter = Router();

authRouter.post('/register', async (req, res) => {
  const parsed = credentials.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });
  const { email, password, name, device } = parsed.data;
  const [existing] = await pool.query('SELECT id FROM users WHERE email = ?', [email]);
  if (existing.length) return res.status(409).json({ error: 'An account with this email already exists' });
  const user = {
    id: crypto.randomUUID(),
    email,
    name: name || '',
    inbox_code: newInboxCode(),
  };
  const hash = await bcrypt.hash(password, 10);
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await conn.query(
      'INSERT INTO users (id, email, password_hash, name, inbox_code, rev, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)',
      [user.id, email, hash, user.name, user.inbox_code, Date.now()],
    );
    await ensurePersonalSpace(conn, user.id);
    await conn.commit();
  } catch (err) {
    await conn.rollback().catch(() => {});
    if (err.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'An account with this email already exists' });
    throw err;
  } finally {
    conn.release();
  }
  const token = await createSession(user.id, device);
  res.status(201).json({ token, user: publicUser(user) });
});

authRouter.post('/login', async (req, res) => {
  const parsed = credentials.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Enter your email and password' });
  const { email, password, device } = parsed.data;
  if (tooManyAttempts(`${req.ip}|${email}`)) {
    return res.status(429).json({ error: 'Too many attempts. Try again in 15 minutes.' });
  }
  const [rows] = await pool.query('SELECT * FROM users WHERE email = ?', [email]);
  const user = rows[0];
  if (!user || !(await bcrypt.compare(password, user.password_hash))) {
    return res.status(401).json({ error: 'Wrong email or password' });
  }
  const token = await createSession(user.id, device);
  res.json({ token, user: publicUser(user) });
});

authRouter.post('/logout', requireAuth, async (req, res) => {
  await pool.query('DELETE FROM sessions WHERE token_hash = ?', [req.tokenHash]);
  res.json({ ok: true });
});

authRouter.get('/me', requireAuth, (req, res) => {
  res.json({ user: publicUser(req.user) });
});

/** Issue a new private email-to-task code; the old address stops working. */
authRouter.post('/inbox-code', requireAuth, async (req, res) => {
  const code = newInboxCode();
  await pool.query('UPDATE users SET inbox_code = ? WHERE id = ?', [code, req.user.id]);
  res.json({ user: publicUser({ ...req.user, inbox_code: code }) });
});
