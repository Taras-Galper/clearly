import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { pool, withSpaceLock, roleIn, canWrite } from './db.js';
import { requireAuth } from './auth.js';
import { notifySpace, notifyUser } from './live.js';
import { cleanNotes } from './entities.js';
import { limiter } from './limits.js';

/**
 * AI on your computers. A small helper program (helper/clearly-helper.mjs)
 * runs on each PC, pairs with a one-time code made by the signed-in account,
 * and connects out to this server. The account sends a prompt from a task;
 * the helper passes it to an AI tool that is listed in the helper's own config
 * on that PC (the server can only name one of those tools, never a command),
 * and posts the answer back onto the task.
 *
 * Rules kept here:
 * - A computer belongs to one account. Only that account can list it, send it
 *   work, read its runs or unpair it. Members of shared lists cannot.
 * - A computer's token is stored only as a hash; unpairing deletes it, so the
 *   helper is locked out at once, and cancels the work it had not finished.
 * - Pairing codes are single-use, expire after 10 minutes and are rate-limited.
 */

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const PAIR_TTL = 10 * 60_000;
const ONLINE_WINDOW = 75_000;
const QUEUE_TTL = 24 * 3600_000;
const MAX_PROMPT = 20_000;
const MAX_OUTPUT = 200_000;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I

function newPairCode() {
  const bytes = crypto.randomBytes(8);
  let s = '';
  for (const b of bytes) s += CODE_ALPHABET[b % CODE_ALPHABET.length];
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}
const normalizeCode = (c) => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

// Rate limit pairing attempts per address, so codes cannot be guessed.
const tooManyPairs = limiter(15 * 60_000, 10);

// Open helper streams: computerId -> Set<res>.
const streams = new Map();
function wakeComputer(computerId, event = 'run', data = {}) {
  for (const res of streams.get(computerId) || []) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}
function dropComputer(computerId) {
  for (const res of streams.get(computerId) || []) res.end();
  streams.delete(computerId);
}

const toolSchema = z.object({
  name: z.string().regex(/^[\w.-]{1,40}$/),
  label: z.string().max(60).optional(),
});
const toolsSchema = z.array(toolSchema).max(20);

function parseTools(json) {
  try {
    const r = toolsSchema.safeParse(JSON.parse(json || '[]'));
    return r.success ? r.data : [];
  } catch {
    return [];
  }
}

function publicComputer(c) {
  const lastSeen = Number(c.last_seen_at) || 0;
  return {
    id: c.id,
    name: c.name,
    platform: c.platform,
    tools: parseTools(c.tools),
    online: streams.has(c.id) || Date.now() - lastSeen < ONLINE_WINDOW,
    lastSeenAt: lastSeen || null,
    createdAt: Number(c.created_at),
  };
}

function publicRun(r, computerName) {
  return {
    id: r.id,
    computerId: r.computer_id,
    computerName: computerName ?? r.computer_name ?? '',
    taskId: r.task_id,
    tool: r.tool,
    prompt: r.prompt,
    status: r.status,
    output: r.output ?? '',
    error: r.error ?? '',
    createdAt: Number(r.created_at),
    startedAt: r.started_at === null ? null : Number(r.started_at),
    finishedAt: r.finished_at === null ? null : Number(r.finished_at),
  };
}

/** Tell the owner's open apps that a run changed. */
const runsChanged = (userId, taskId) => notifyUser(userId, '', 'runs', { taskId });

/** Express middleware for the helper: `Authorization: Bearer <computer token>`. */
async function requireComputer(req, res, next) {
  const m = /^Bearer (.+)$/.exec(req.get('authorization') || '');
  if (!m) return res.status(401).json({ error: 'Pair this computer first' });
  const [rows] = await pool.query('SELECT * FROM computers WHERE token_hash = ?', [sha256(m[1])]);
  if (!rows.length) return res.status(401).json({ error: 'This computer is not paired any more' });
  req.computer = rows[0];
  next();
}

const escapeHtml = (s) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** Plain text from an AI tool → note HTML: paragraphs and line breaks, nothing else. */
export function answerToHtml(heading, text) {
  const paras = text
    .replace(/\r\n?/g, '\n')
    .trim()
    .split(/\n{2,}/)
    .map((p) => `<p>${escapeHtml(p).replace(/\n/g, '<br>')}</p>`);
  return `<h3>${escapeHtml(heading)}</h3>${paras.join('')}`;
}

/** Add the answer to the end of the task's notes, if the task is still there and its owner may edit it. */
async function appendToTask(run, computerName) {
  const [tasks] = await pool.query('SELECT space_id FROM tasks WHERE id = ? AND deleted = 0', [run.task_id]);
  if (!tasks.length) return;
  const spaceId = tasks[0].space_id;
  if (!canWrite(await roleIn(pool, spaceId, run.user_id))) return;
  const block = answerToHtml(`Answer from ${computerName} · ${run.tool}`, run.output);
  await withSpaceLock(spaceId, async (conn, nextRev) => {
    const [rows] = await conn.query('SELECT notes, client_mtime, deleted FROM tasks WHERE id = ? FOR UPDATE', [run.task_id]);
    if (!rows.length || rows[0].deleted) return;
    const notes = cleanNotes((rows[0].notes || '') + block);
    // Newer than any edit so far, so it wins last-write-wins on every device.
    const mtime = Math.max(Date.now(), Number(rows[0].client_mtime) + 1);
    await conn.query('UPDATE tasks SET notes = ?, client_mtime = ?, updated_by = ?, rev = ? WHERE id = ?', [
      notes,
      mtime,
      run.user_id,
      nextRev(),
      run.task_id,
    ]);
  });
  notifySpace(spaceId);
}

export const computersRouter = Router();

// ---------- the helper on a PC ----------

const pairBody = z.object({
  code: z.string().max(20),
  name: z.string().trim().min(1).max(100),
  platform: z.string().max(50).optional(),
  tools: toolsSchema.optional(),
});

computersRouter.post('/helper/pair', async (req, res) => {
  if (tooManyPairs(req.ip)) return res.status(429).json({ error: 'Too many attempts. Try again in 15 minutes.' });
  const parsed = pairBody.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Send the pairing code and a name for this computer' });
  const { code, name, platform, tools } = parsed.data;
  const codeHash = sha256(normalizeCode(code));
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [rows] = await conn.query('SELECT user_id, expires_at FROM pair_codes WHERE code_hash = ? FOR UPDATE', [codeHash]);
    if (rows.length) await conn.query('DELETE FROM pair_codes WHERE code_hash = ?', [codeHash]);
    if (!rows.length || Number(rows[0].expires_at) < Date.now()) {
      await conn.commit();
      return res.status(400).json({ error: 'That code is wrong or has expired. Make a new one in Clearly.' });
    }
    const token = `clc_${crypto.randomBytes(32).toString('base64url')}`;
    const id = crypto.randomUUID();
    const now = Date.now();
    await conn.query('INSERT INTO computers SET ?', [
      {
        id,
        user_id: rows[0].user_id,
        name,
        platform: platform || '',
        tools: JSON.stringify(tools || []),
        token_hash: sha256(token),
        created_at: now,
        last_seen_at: now,
      },
    ]);
    await conn.commit();
    notifyUser(rows[0].user_id, '', 'computers');
    res.status(201).json({ computerId: id, token, name });
  } catch (err) {
    await conn.rollback().catch(() => {});
    throw err;
  } finally {
    conn.release();
  }
});

/** The helper unpairs itself (its local `unpair` command). */
computersRouter.post('/helper/unpair', requireComputer, async (req, res) => {
  await removeComputer(req.computer);
  res.json({ ok: true });
});

/** Wake-up stream: "run" when work is waiting, "cancel" when a run was cancelled. */
computersRouter.get('/helper/stream', requireComputer, (req, res) => {
  res.set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders();
  res.write(': connected\n\n');
  const id = req.computer.id;
  if (!streams.has(id)) streams.set(id, new Set());
  // One helper per PC; a few streams cover reconnects. Close the oldest beyond that.
  const open = streams.get(id);
  if (open.size >= 3) {
    const oldest = open.values().next().value;
    open.delete(oldest);
    oldest.end();
  }
  open.add(res);
  notifyUser(req.computer.user_id, '', 'computers');
  const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
  req.on('close', () => {
    clearInterval(ping);
    const set = streams.get(id);
    set?.delete(res);
    if (set && !set.size) {
      streams.delete(id);
      notifyUser(req.computer.user_id, '', 'computers');
    }
  });
});

/**
 * The helper asks for its next run (also its heartbeat, with its current tools).
 * `busy` lists the runs it is still working on; any other run left "running"
 * for this computer was lost (the helper restarted) and is marked failed.
 */
computersRouter.post('/helper/claim', requireComputer, async (req, res) => {
  const c = req.computer;
  const now = Date.now();
  const tools = toolsSchema.safeParse(req.body?.tools);
  const busy = z.array(z.string().max(36)).max(20).safeParse(req.body?.busy);
  const wantsWork = req.body?.take !== false;
  await pool.query('UPDATE computers SET last_seen_at = ?, tools = ? WHERE id = ?', [
    now,
    tools.success ? JSON.stringify(tools.data) : c.tools,
    c.id,
  ]);

  const lost = busy.success ? busy.data : [];
  const [stale] = await pool.query(
    `SELECT id, task_id FROM ai_runs WHERE computer_id = ? AND status = 'running'${lost.length ? ' AND id NOT IN (?)' : ''}`,
    lost.length ? [c.id, lost] : [c.id],
  );
  const [expired] = await pool.query(
    `SELECT id, task_id FROM ai_runs WHERE computer_id = ? AND status = 'queued' AND created_at < ?`,
    [c.id, now - QUEUE_TTL],
  );
  for (const r of stale) {
    await pool.query(`UPDATE ai_runs SET status = 'failed', error = ?, finished_at = ? WHERE id = ? AND status = 'running'`, [
      'The helper stopped before it finished.',
      now,
      r.id,
    ]);
  }
  for (const r of expired) {
    await pool.query(`UPDATE ai_runs SET status = 'failed', error = ?, finished_at = ? WHERE id = ? AND status = 'queued'`, [
      'The computer was not online within a day.',
      now,
      r.id,
    ]);
  }
  for (const r of [...stale, ...expired]) runsChanged(c.user_id, r.task_id);

  if (!wantsWork) return res.json({ run: null });
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [rows] = await conn.query(
      `SELECT * FROM ai_runs WHERE computer_id = ? AND status = 'queued' ORDER BY created_at LIMIT 1 FOR UPDATE`,
      [c.id],
    );
    if (!rows.length) {
      await conn.commit();
      return res.json({ run: null });
    }
    const run = rows[0];
    await conn.query(`UPDATE ai_runs SET status = 'running', started_at = ? WHERE id = ?`, [now, run.id]);
    await conn.commit();
    runsChanged(c.user_id, run.task_id);
    res.json({ run: { id: run.id, tool: run.tool, prompt: run.prompt } });
  } catch (err) {
    await conn.rollback().catch(() => {});
    throw err;
  } finally {
    conn.release();
  }
});

/** The helper checks whether a run it is working on was cancelled. */
computersRouter.get('/helper/runs/:id', requireComputer, async (req, res) => {
  const [rows] = await pool.query('SELECT status FROM ai_runs WHERE id = ? AND computer_id = ?', [
    req.params.id,
    req.computer.id,
  ]);
  if (!rows.length) return res.status(404).json({ error: 'Not found' });
  res.json({ status: rows[0].status });
});

const finishBody = z.object({
  ok: z.boolean(),
  output: z.string().max(MAX_OUTPUT * 2).optional(),
  error: z.string().max(5000).optional(),
});

computersRouter.post('/helper/runs/:id/finish', requireComputer, async (req, res) => {
  const parsed = finishBody.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Bad result' });
  const { ok, output = '', error = '' } = parsed.data;
  const [rows] = await pool.query('SELECT * FROM ai_runs WHERE id = ? AND computer_id = ?', [
    req.params.id,
    req.computer.id,
  ]);
  if (!rows.length) return res.status(404).json({ error: 'Not found' });
  if (rows[0].status !== 'running') return res.status(409).json({ error: `This run is ${rows[0].status}` });
  const text = output.length > MAX_OUTPUT ? `${output.slice(0, MAX_OUTPUT)}\n\n[…cut: the answer was too long]` : output;
  const [upd] = await pool.query(
    `UPDATE ai_runs SET status = ?, output = ?, error = ?, finished_at = ? WHERE id = ? AND status = 'running'`,
    [ok ? 'done' : 'failed', text, error.slice(0, 1000), Date.now(), req.params.id],
  );
  if (!upd.affectedRows) return res.status(409).json({ error: 'This run was cancelled' });
  const run = { ...rows[0], output: text };
  if (ok && text.trim()) await appendToTask(run, req.computer.name);
  runsChanged(run.user_id, run.task_id);
  res.json({ ok: true });
});

// ---------- the signed-in account ----------

computersRouter.post('/pair-code', requireAuth, async (req, res) => {
  const code = newPairCode();
  const expiresAt = Date.now() + PAIR_TTL;
  await pool.query('DELETE FROM pair_codes WHERE expires_at < ?', [Date.now()]);
  await pool.query('INSERT INTO pair_codes (code_hash, user_id, expires_at) VALUES (?, ?, ?)', [
    sha256(normalizeCode(code)),
    req.user.id,
    expiresAt,
  ]);
  res.status(201).json({ code, expiresAt });
});

computersRouter.get('/', requireAuth, async (req, res) => {
  const [rows] = await pool.query('SELECT * FROM computers WHERE user_id = ? ORDER BY created_at', [req.user.id]);
  res.json({ computers: rows.map(publicComputer) });
});

async function ownComputer(id, userId) {
  const [rows] = await pool.query('SELECT * FROM computers WHERE id = ? AND user_id = ?', [String(id), userId]);
  return rows[0] || null;
}

async function removeComputer(c) {
  const now = Date.now();
  const [open] = await pool.query(
    `SELECT id, task_id FROM ai_runs WHERE computer_id = ? AND status IN ('queued', 'running')`,
    [c.id],
  );
  await pool.query(
    `UPDATE ai_runs SET status = 'cancelled', error = 'The computer was unpaired.', finished_at = ?
      WHERE computer_id = ? AND status IN ('queued', 'running')`,
    [now, c.id],
  );
  await pool.query('DELETE FROM computers WHERE id = ?', [c.id]);
  dropComputer(c.id);
  for (const r of open) runsChanged(c.user_id, r.task_id);
  notifyUser(c.user_id, '', 'computers');
}

computersRouter.patch('/:id', requireAuth, async (req, res) => {
  const name = z.string().trim().min(1).max(100).safeParse(req.body?.name);
  if (!name.success) return res.status(400).json({ error: 'Give the computer a name' });
  const c = await ownComputer(req.params.id, req.user.id);
  if (!c) return res.status(404).json({ error: 'Not found' });
  await pool.query('UPDATE computers SET name = ? WHERE id = ?', [name.data, c.id]);
  res.json({ computer: publicComputer({ ...c, name: name.data }) });
});

/** Unpair: the computer's token stops working at once. */
computersRouter.delete('/:id', requireAuth, async (req, res) => {
  const c = await ownComputer(req.params.id, req.user.id);
  if (!c) return res.status(404).json({ error: 'Not found' });
  await removeComputer(c);
  res.json({ ok: true });
});

const runBody = z.object({
  computerId: z.string().max(36),
  taskId: z.string().regex(/^[\w-]{1,36}$/),
  tool: z.string().regex(/^[\w.-]{1,40}$/),
  prompt: z.string().trim().min(1, 'Write what the AI should do').max(MAX_PROMPT),
});

computersRouter.post('/runs', requireAuth, async (req, res) => {
  const parsed = runBody.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });
  const { computerId, taskId, tool, prompt } = parsed.data;
  // Only the account that paired a computer can send it work.
  const c = await ownComputer(computerId, req.user.id);
  if (!c) return res.status(404).json({ error: 'Computer not found' });
  if (!parseTools(c.tools).some((t) => t.name === tool)) {
    return res.status(400).json({ error: `“${tool}” is not set up on ${c.name}` });
  }
  const [tasks] = await pool.query('SELECT space_id FROM tasks WHERE id = ? AND deleted = 0', [taskId]);
  if (!tasks.length || !canWrite(await roleIn(pool, tasks[0].space_id, req.user.id))) {
    return res.status(404).json({ error: 'Task not found. Wait for it to sync, then try again.' });
  }
  const run = {
    id: crypto.randomUUID(),
    user_id: req.user.id,
    computer_id: c.id,
    task_id: taskId,
    tool,
    prompt,
    status: 'queued',
    output: null,
    error: null,
    created_at: Date.now(),
    started_at: null,
    finished_at: null,
  };
  await pool.query('INSERT INTO ai_runs SET ?', [run]);
  wakeComputer(c.id);
  runsChanged(req.user.id, taskId);
  res.status(201).json({ run: publicRun(run, c.name) });
});

computersRouter.get('/runs', requireAuth, async (req, res) => {
  const taskId = String(req.query.taskId || '');
  const [rows] = await pool.query(
    `SELECT r.*, c.name AS computer_name FROM ai_runs r LEFT JOIN computers c ON c.id = r.computer_id
      WHERE r.user_id = ? AND r.task_id = ? ORDER BY r.created_at DESC LIMIT 20`,
    [req.user.id, taskId],
  );
  res.json({ runs: rows.map((r) => publicRun(r)) });
});

computersRouter.post('/runs/:id/cancel', requireAuth, async (req, res) => {
  const [rows] = await pool.query('SELECT * FROM ai_runs WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
  if (!rows.length) return res.status(404).json({ error: 'Not found' });
  const [upd] = await pool.query(
    `UPDATE ai_runs SET status = 'cancelled', finished_at = ? WHERE id = ? AND status IN ('queued', 'running')`,
    [Date.now(), rows[0].id],
  );
  if (upd.affectedRows) {
    wakeComputer(rows[0].computer_id, 'cancel', { id: rows[0].id });
    runsChanged(req.user.id, rows[0].task_id);
  }
  res.json({ ok: true });
});
