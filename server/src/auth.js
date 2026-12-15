import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { Router } from 'express';
import { z } from 'zod';
import { pool, ensurePersonalSpace } from './db.js';
import { limiter } from './limits.js';

// bcrypt cost: about a quarter second per check, so stolen hashes are slow to crack.
const BCRYPT_ROUNDS = 12;
// A hash to compare against when the email is unknown, so both cases take as long.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', BCRYPT_ROUNDS);
// Sessions not used for this long are signed out.
export const SESSION_IDLE_MS = Number(process.env.SESSION_IDLE_DAYS || 180) * 24 * 3600_000;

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
    `SELECT u.*, s.last_used_at AS session_last_used FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`,
    [hash],
  );
  if (!rows.length) return res.status(401).json({ error: 'Session expired, sign in again' });
  if (Date.now() - Number(rows[0].session_last_used) > SESSION_IDLE_MS) {
    await pool.query('DELETE FROM sessions WHERE token_hash = ?', [hash]);
    return res.status(401).json({ error: 'Session expired, sign in again' });
  }
  const { session_last_used: _unused, ...user } = rows[0];
  req.user = user;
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

// Against password guessing: per address and email, and per address overall.
const loginPerAccount = limiter(15 * 60_000, 20);
const loginPerAddress = limiter(15 * 60_000, 100);
// Against mass sign-ups from one address.
const registerPerAddress = limiter(60 * 60_000, Number(process.env.REGISTER_PER_HOUR || 10));

const credentials = z.object({
  email: z.string().trim().toLowerCase().email().max(255),
  password: z.string().min(8, 'Use at least 8 characters').max(200),
  name: z.string().trim().max(100).optional(),
  device: z.string().max(100).optional(),
});

export const authRouter = Router();

authRouter.post('/register', async (req, res) => {
  if (registerPerAddress(req.ip)) {
    return res.status(429).json({ error: 'Too many new accounts from this address. Try again in an hour.' });
  }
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
  const hash = await bcrypt.hash(password, BCRYPT_ROUNDS);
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
  if (loginPerAccount(`${req.ip}|${email}`) || loginPerAddress(req.ip)) {
    return res.status(429).json({ error: 'Too many attempts. Try again in 15 minutes.' });
  }
  const [rows] = await pool.query('SELECT * FROM users WHERE email = ?', [email]);
  const user = rows[0];
  const ok = await bcrypt.compare(password, user?.password_hash || DUMMY_HASH);
  if (!user || !ok) return res.status(401).json({ error: 'Wrong email or password' });
  // Accounts made with a weaker setting get the stronger hash now.
  if (bcrypt.getRounds(user.password_hash) < BCRYPT_ROUNDS) {
    const stronger = await bcrypt.hash(password, BCRYPT_ROUNDS);
    await pool.query('UPDATE users SET password_hash = ? WHERE id = ?', [stronger, user.id]);
  }
  loginPerAccount.reset(`${req.ip}|${email}`);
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

// --- devices and password (Settings → Account) --------------------------------

// A session's public id: derived from its token hash, so it can't be used to sign in.
const sessionId = (tokenHash) => sha256(`session:${tokenHash}`).slice(0, 24);

/** The devices signed in to this account, most recently used first. */
authRouter.get('/sessions', requireAuth, async (req, res) => {
  const [rows] = await pool.query(
    'SELECT token_hash, device, created_at, last_used_at FROM sessions WHERE user_id = ? AND last_used_at > ? ORDER BY last_used_at DESC',
    [req.user.id, Date.now() - SESSION_IDLE_MS],
  );
  res.json({
    sessions: rows.map((r) => ({
      id: sessionId(r.token_hash),
      device: r.device,
      createdAt: Number(r.created_at),
      lastUsedAt: Number(r.last_used_at),
      current: r.token_hash === req.tokenHash,
    })),
  });
});

/** Signs out one other device. */
authRouter.delete('/sessions/:id', requireAuth, async (req, res) => {
  const [rows] = await pool.query('SELECT token_hash FROM sessions WHERE user_id = ?', [req.user.id]);
  const hit = rows.find((r) => sessionId(r.token_hash) === req.params.id);
  if (!hit) return res.status(404).json({ error: 'That device is already signed out' });
  if (hit.token_hash === req.tokenHash) return res.status(400).json({ error: 'Use Sign out for this device' });
  await pool.query('DELETE FROM sessions WHERE token_hash = ? AND user_id = ?', [hit.token_hash, req.user.id]);
  res.json({ ok: true });
});

/** Signs out every device but this one. */
authRouter.post('/sessions/sign-out-others', requireAuth, async (req, res) => {
  const [r] = await pool.query('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?', [req.user.id, req.tokenHash]);
  res.json({ signedOut: r.affectedRows });
});

const passwordChange = z.object({
  current: z.string().min(1, 'Enter your current password').max(200),
  next: z.string().min(8, 'Use at least 8 characters for the new password').max(200),
});
const passwordTries = limiter(15 * 60_000, 10);

/** Changes the password; every other device is signed out. */
authRouter.post('/password', requireAuth, async (req, res) => {
  const parsed = passwordChange.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });
  if (passwordTries(req.user.id)) return res.status(429).json({ error: 'Too many attempts. Try again in 15 minutes.' });
  const { current, next } = parsed.data;
  if (!(await bcrypt.compare(current, req.user.password_hash))) {
    return res.status(403).json({ error: 'Your current password is not right' });
  }
  if (current === next) return res.status(400).json({ error: 'The new password is the same as the current one' });
  const hash = await bcrypt.hash(next, BCRYPT_ROUNDS);
  await pool.query('UPDATE users SET password_hash = ? WHERE id = ?', [hash, req.user.id]);
  const [r] = await pool.query('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?', [req.user.id, req.tokenHash]);
  passwordTries.reset(req.user.id);
  res.json({ ok: true, signedOut: r.affectedRows });
});

/** Issue a new private email-to-task code; the old address stops working. */
authRouter.post('/inbox-code', requireAuth, async (req, res) => {
  const code = newInboxCode();
  await pool.query('UPDATE users SET inbox_code = ? WHERE id = ?', [code, req.user.id]);
  res.json({ user: publicUser({ ...req.user, inbox_code: code }) });
});
