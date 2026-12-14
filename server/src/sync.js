import { Router } from 'express';
import { pool, withUserLock } from './db.js';
import { ENTITIES, parseChange, rowToApi } from './entities.js';
import { requireAuth } from './auth.js';
import { notifyUser } from './live.js';

const PULL_LIMIT = 2000;
const PUSH_LIMIT = 5000;

const REQUIRED_ON_INSERT = {
  lists: {},
  sections: { list_id: null },
  tasks: { list_id: 'inbox' },
  attachments: { task_id: null },
};

/**
 * Write one change with per-row last-write-wins on the client's modification
 * time. Deletions are final. Returns true when the row was written.
 */
export async function applyChange(conn, nextRev, userId, kind, change) {
  const { table } = ENTITIES[kind];
  const [rows] = await conn.query(
    `SELECT user_id, client_mtime, deleted FROM ${table} WHERE id = ? FOR UPDATE`,
    [change.id],
  );
  const existing = rows[0];
  if (existing) {
    if (existing.user_id !== userId) return false; // never touch another account's row
    if (existing.deleted) return false;
    if (Number(existing.client_mtime) > change.clientMtime) return false;
    const sets = { ...change.cols, client_mtime: change.clientMtime, deleted: change.deleted, rev: nextRev() };
    await conn.query(`UPDATE ${table} SET ? WHERE id = ?`, [sets, change.id]);
    return true;
  }
  const cols = { ...change.cols };
  for (const [col, dflt] of Object.entries(REQUIRED_ON_INSERT[kind])) {
    if (cols[col] === undefined) {
      if (dflt === null) return false;
      cols[col] = dflt;
    }
  }
  await conn.query(`INSERT INTO ${table} SET ?`, [
    {
      ...cols,
      id: change.id,
      user_id: userId,
      created_at: change.createdAt,
      client_mtime: change.clientMtime,
      deleted: change.deleted,
      rev: nextRev(),
    },
  ]);
  return true;
}

/** Rows changed after `cursor`, oldest first, capped so first syncs stay small. */
export async function pull(userId, cursor) {
  const changes = {};
  let hasMore = false;
  let limitRev = Infinity;
  for (const [kind, { table }] of Object.entries(ENTITIES)) {
    const [rows] = await pool.query(
      `SELECT * FROM ${table} WHERE user_id = ? AND rev > ? ORDER BY rev LIMIT ?`,
      [userId, cursor, PULL_LIMIT],
    );
    changes[kind] = rows.map((r) => rowToApi(kind, r));
    if (rows.length === PULL_LIMIT) {
      hasMore = true;
      limitRev = Math.min(limitRev, Number(rows[rows.length - 1].rev));
    }
  }
  const [[u]] = await pool.query('SELECT rev FROM users WHERE id = ?', [userId]);
  const nextCursor = hasMore ? limitRev : Number(u.rev);
  return { changes, cursor: nextCursor, hasMore };
}

export const syncRouter = Router();

/**
 * POST /api/sync { cursor, changes: { lists: [...], tasks: [...], attachments: [...] } }
 * Applies the pushed rows, then returns everything newer than the cursor.
 */
syncRouter.post('/', requireAuth, async (req, res) => {
  const userId = req.user.id;
  const cursor = Math.max(0, Number(req.body?.cursor) || 0);
  const pushed = req.body?.changes || {};
  const parsed = [];
  let rejected = 0;
  for (const kind of Object.keys(ENTITIES)) {
    const list = Array.isArray(pushed[kind]) ? pushed[kind] : [];
    for (const raw of list) {
      const c = parseChange(kind, raw);
      if (c) parsed.push([kind, c]);
      else rejected++;
    }
  }
  if (parsed.length > PUSH_LIMIT) return res.status(413).json({ error: 'Too many changes in one sync' });

  let applied = 0;
  if (parsed.length) {
    // Parents first, so a list exists before its tasks and a task before its files.
    applied = await withUserLock(userId, async (conn, nextRev) => {
      let n = 0;
      for (const [kind, c] of parsed) if (await applyChange(conn, nextRev, userId, kind, c)) n++;
      return n;
    });
    if (applied) notifyUser(userId, req.get('x-clearly-device') || '');
  }
  const result = await pull(userId, cursor);
  res.json({ ...result, applied, rejected });
});
