import { Router } from 'express';
import { pool, withSpaceLock, roleIn, canWrite } from './db.js';
import { ENTITIES, parseChange, rowToApi } from './entities.js';
import { requireAuth } from './auth.js';
import { notifySpace } from './live.js';

const PULL_LIMIT = 2000;
const PUSH_LIMIT = 5000;

const REQUIRED_ON_INSERT = {
  lists: {},
  sections: { list_id: null },
  tasks: { list_id: 'inbox' },
  attachments: { task_id: null },
};

/**
 * Write one change into a space with per-row last-write-wins on the client's
 * modification time. Deletions are final. A row never moves between spaces
 * here (that will be an explicit "move/share" operation). Returns true when
 * the row was written. The caller holds the space lock and has checked that
 * `userId` may write to it.
 */
export async function applyChange(conn, nextRev, userId, spaceId, kind, change) {
  const { table } = ENTITIES[kind];
  const [rows] = await conn.query(
    `SELECT space_id, client_mtime, deleted FROM ${table} WHERE id = ? FOR UPDATE`,
    [change.id],
  );
  const existing = rows[0];
  if (existing) {
    if (existing.space_id !== spaceId) return false;
    if (existing.deleted) return false;
    if (Number(existing.client_mtime) > change.clientMtime) return false;
    const sets = {
      ...change.cols,
      client_mtime: change.clientMtime,
      deleted: change.deleted,
      updated_by: userId,
      rev: nextRev(),
    };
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
      space_id: spaceId,
      user_id: userId, // creator
      updated_by: userId,
      created_at: change.createdAt,
      client_mtime: change.clientMtime,
      deleted: change.deleted,
      rev: nextRev(),
    },
  ]);
  return true;
}

/** The spaces a person belongs to, with their role in each. */
export async function spacesOf(userId) {
  const [rows] = await pool.query(
    `SELECT s.id, s.kind, s.name, s.owner_id, s.rev, m.role
       FROM space_members m JOIN spaces s ON s.id = m.space_id
      WHERE m.user_id = ? ORDER BY s.created_at`,
    [userId],
  );
  return rows;
}

/**
 * Rows changed after each space's cursor, oldest first. Capped per request so
 * a first sync stays small; `hasMore` asks the client to call again.
 */
export async function pull(spaces, cursors) {
  const changes = Object.fromEntries(Object.keys(ENTITIES).map((k) => [k, []]));
  const nextCursors = {};
  let hasMore = false;
  for (const space of spaces) {
    const cursor = Math.max(0, Number(cursors?.[space.id]) || 0);
    let limitRev = Infinity;
    for (const [kind, { table }] of Object.entries(ENTITIES)) {
      const [rows] = await pool.query(
        `SELECT * FROM ${table} WHERE space_id = ? AND rev > ? ORDER BY rev LIMIT ?`,
        [space.id, cursor, PULL_LIMIT],
      );
      for (const r of rows) changes[kind].push(rowToApi(kind, r));
      if (rows.length === PULL_LIMIT) limitRev = Math.min(limitRev, Number(rows[rows.length - 1].rev));
    }
    if (limitRev !== Infinity) hasMore = true;
    nextCursors[space.id] = limitRev !== Infinity ? limitRev : Number(space.rev);
  }
  return { changes, cursors: nextCursors, hasMore };
}

export const syncRouter = Router();

/**
 * POST /api/sync
 *   { cursors: { [spaceId]: rev }, changes: { lists, sections, tasks, attachments } }
 * Each pushed row names its spaceId (default: the person's personal space).
 * Applies what the person may write, then returns their spaces and every row
 * newer than the cursors.
 */
syncRouter.post('/', requireAuth, async (req, res) => {
  const userId = req.user.id;
  const pushed = req.body?.changes || {};
  const bySpace = new Map();
  let rejected = 0;
  let total = 0;
  for (const kind of Object.keys(ENTITIES)) {
    const list = Array.isArray(pushed[kind]) ? pushed[kind] : [];
    for (const raw of list) {
      total++;
      const c = parseChange(kind, raw);
      if (!c) {
        rejected++;
        continue;
      }
      const spaceId = c.spaceId || userId;
      if (!bySpace.has(spaceId)) bySpace.set(spaceId, []);
      bySpace.get(spaceId).push([kind, c]);
    }
  }
  if (total > PUSH_LIMIT) return res.status(413).json({ error: 'Too many changes in one sync' });

  let applied = 0;
  for (const [spaceId, items] of bySpace) {
    if (!canWrite(await roleIn(pool, spaceId, userId))) {
      rejected += items.length;
      continue;
    }
    // Parents first (lists, columns, tasks, files), as ENTITIES is ordered.
    const n = await withSpaceLock(spaceId, async (conn, nextRev) => {
      let count = 0;
      for (const [kind, c] of items) {
        // A false here is an older edit losing to a newer one: not an error.
        if (await applyChange(conn, nextRev, userId, spaceId, kind, c)) count++;
      }
      return count;
    });
    applied += n;
    if (n) notifySpace(spaceId, req.get('x-clearly-device') || '');
  }

  const spaces = await spacesOf(userId);
  const result = await pull(spaces, req.body?.cursors);
  res.json({
    spaces: spaces.map((s) => ({ id: s.id, kind: s.kind, name: s.name, ownerId: s.owner_id, role: s.role })),
    ...result,
    applied,
    rejected,
  });
});
