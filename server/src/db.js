import mysql from 'mysql2/promise';
import { config } from './config.js';

export const pool = mysql.createPool({
  ...config.db,
  connectionLimit: 10,
  charset: 'utf8mb4',
  // Keep BIGINT millisecond timestamps as JS numbers.
  supportBigNumbers: true,
  bigNumberStrings: false,
  dateStrings: true,
});

// Each statement is idempotent so migrate() can run on every start.
const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (
    id CHAR(36) NOT NULL PRIMARY KEY,
    email VARCHAR(255) NOT NULL,
    password_hash VARCHAR(100) NOT NULL,
    name VARCHAR(100) NOT NULL DEFAULT '',
    inbox_code VARCHAR(32) NOT NULL,
    rev BIGINT NOT NULL DEFAULT 0,
    created_at BIGINT NOT NULL,
    UNIQUE KEY uq_users_email (email),
    UNIQUE KEY uq_users_inbox_code (inbox_code)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE IF NOT EXISTS sessions (
    token_hash CHAR(64) NOT NULL PRIMARY KEY,
    user_id CHAR(36) NOT NULL,
    device VARCHAR(100) NOT NULL DEFAULT '',
    created_at BIGINT NOT NULL,
    last_used_at BIGINT NOT NULL,
    KEY ix_sessions_user (user_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE IF NOT EXISTS lists (
    id CHAR(36) NOT NULL PRIMARY KEY,
    user_id CHAR(36) NOT NULL,
    title VARCHAR(255) NOT NULL DEFAULT '',
    color VARCHAR(20) NOT NULL DEFAULT '',
    position DOUBLE NOT NULL DEFAULT 0,
    created_at BIGINT NOT NULL,
    client_mtime BIGINT NOT NULL,
    deleted TINYINT(1) NOT NULL DEFAULT 0,
    rev BIGINT NOT NULL,
    KEY ix_lists_user_rev (user_id, rev)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE IF NOT EXISTS tasks (
    id CHAR(36) NOT NULL PRIMARY KEY,
    user_id CHAR(36) NOT NULL,
    list_id VARCHAR(36) NOT NULL,
    parent_id CHAR(36) NULL,
    title VARCHAR(1000) NOT NULL DEFAULT '',
    notes MEDIUMTEXT NULL,
    done TINYINT(1) NOT NULL DEFAULT 0,
    done_at BIGINT NULL,
    starred TINYINT(1) NOT NULL DEFAULT 0,
    due_date CHAR(10) NULL,
    due_time CHAR(5) NULL,
    position DOUBLE NOT NULL DEFAULT 0,
    archived_at BIGINT NULL,
    source VARCHAR(20) NOT NULL DEFAULT '',
    created_at BIGINT NOT NULL,
    client_mtime BIGINT NOT NULL,
    deleted TINYINT(1) NOT NULL DEFAULT 0,
    rev BIGINT NOT NULL,
    KEY ix_tasks_user_rev (user_id, rev)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE IF NOT EXISTS attachments (
    id CHAR(36) NOT NULL PRIMARY KEY,
    user_id CHAR(36) NOT NULL,
    task_id CHAR(36) NOT NULL,
    filename VARCHAR(255) NOT NULL DEFAULT '',
    mime VARCHAR(150) NOT NULL DEFAULT 'application/octet-stream',
    size BIGINT NOT NULL DEFAULT 0,
    uploaded TINYINT(1) NOT NULL DEFAULT 0,
    created_at BIGINT NOT NULL,
    client_mtime BIGINT NOT NULL,
    deleted TINYINT(1) NOT NULL DEFAULT 0,
    rev BIGINT NOT NULL,
    KEY ix_attachments_user_rev (user_id, rev)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  `CREATE TABLE IF NOT EXISTS sections (
    id CHAR(36) NOT NULL PRIMARY KEY,
    user_id CHAR(36) NOT NULL,
    list_id CHAR(36) NOT NULL,
    title VARCHAR(255) NOT NULL DEFAULT '',
    position DOUBLE NOT NULL DEFAULT 0,
    created_at BIGINT NOT NULL,
    client_mtime BIGINT NOT NULL,
    deleted TINYINT(1) NOT NULL DEFAULT 0,
    rev BIGINT NOT NULL,
    KEY ix_sections_user_rev (user_id, rev)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

  // Message-IDs already turned into tasks, so a re-read never duplicates.
  `CREATE TABLE IF NOT EXISTS mail_seen (
    message_key CHAR(64) NOT NULL PRIMARY KEY,
    created_at BIGINT NOT NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
];

// Spaces: every synced row belongs to one. A person's personal space has the
// same id as their account; a team or a shared list is another space with
// several members. Sync revisions are counted per space, so an edit by any
// member reaches every member's devices.
SCHEMA.push(
  `CREATE TABLE IF NOT EXISTS spaces (
    id CHAR(36) NOT NULL PRIMARY KEY,
    kind VARCHAR(20) NOT NULL DEFAULT 'personal',
    name VARCHAR(255) NOT NULL DEFAULT '',
    owner_id CHAR(36) NOT NULL,
    rev BIGINT NOT NULL DEFAULT 0,
    created_at BIGINT NOT NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS space_members (
    space_id CHAR(36) NOT NULL,
    user_id CHAR(36) NOT NULL,
    role VARCHAR(10) NOT NULL DEFAULT 'editor',
    created_at BIGINT NOT NULL,
    PRIMARY KEY (space_id, user_id),
    KEY ix_members_user (user_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
);

// AI on your computers (computers.js): paired PCs, one-time pairing codes,
// and the prompts sent to them with their answers.
SCHEMA.push(
  `CREATE TABLE IF NOT EXISTS computers (
    id CHAR(36) NOT NULL PRIMARY KEY,
    user_id CHAR(36) NOT NULL,
    name VARCHAR(100) NOT NULL DEFAULT '',
    platform VARCHAR(50) NOT NULL DEFAULT '',
    tools VARCHAR(2000) NOT NULL DEFAULT '[]',
    token_hash CHAR(64) NOT NULL,
    created_at BIGINT NOT NULL,
    last_seen_at BIGINT NOT NULL DEFAULT 0,
    UNIQUE KEY uq_computers_token (token_hash),
    KEY ix_computers_user (user_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS pair_codes (
    code_hash CHAR(64) NOT NULL PRIMARY KEY,
    user_id CHAR(36) NOT NULL,
    expires_at BIGINT NOT NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS ai_runs (
    id CHAR(36) NOT NULL PRIMARY KEY,
    user_id CHAR(36) NOT NULL,
    computer_id CHAR(36) NOT NULL,
    task_id CHAR(36) NOT NULL,
    tool VARCHAR(40) NOT NULL,
    prompt MEDIUMTEXT NOT NULL,
    status VARCHAR(12) NOT NULL DEFAULT 'queued',
    output MEDIUMTEXT NULL,
    error VARCHAR(1000) NULL,
    created_at BIGINT NOT NULL,
    started_at BIGINT NULL,
    finished_at BIGINT NULL,
    KEY ix_runs_computer (computer_id, status),
    KEY ix_runs_task (user_id, task_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
);

// Push notifications (push.js): each device's subscription, and what was
// already sent to it so nothing repeats.
SCHEMA.push(
  `CREATE TABLE IF NOT EXISTS push_subscriptions (
    id CHAR(36) NOT NULL PRIMARY KEY,
    user_id CHAR(36) NOT NULL,
    session_hash CHAR(64) NOT NULL,
    endpoint_hash CHAR(64) NOT NULL,
    endpoint VARCHAR(1000) NOT NULL,
    p256dh VARCHAR(100) NOT NULL,
    auth VARCHAR(40) NOT NULL,
    tz VARCHAR(64) NOT NULL DEFAULT 'UTC',
    created_at BIGINT NOT NULL,
    failures INT NOT NULL DEFAULT 0,
    UNIQUE KEY uq_push_endpoint (endpoint_hash),
    KEY ix_push_user (user_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS push_sent (
    sub_id CHAR(36) NOT NULL,
    sent_key VARCHAR(120) NOT NULL,
    created_at BIGINT NOT NULL,
    PRIMARY KEY (sub_id, sent_key),
    KEY ix_push_sent_created (created_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
);

// Telegram bot (telegram.js): linked Telegram users, one-time link codes, and
// albums (several photos sent together) being gathered onto one task.
SCHEMA.push(
  `CREATE TABLE IF NOT EXISTS telegram_accounts (
    telegram_id VARCHAR(20) NOT NULL PRIMARY KEY,
    user_id CHAR(36) NOT NULL,
    chat_id VARCHAR(20) NOT NULL,
    name VARCHAR(100) NOT NULL DEFAULT '',
    tz VARCHAR(64) NOT NULL DEFAULT 'UTC',
    created_at BIGINT NOT NULL,
    KEY ix_telegram_user (user_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS telegram_link_codes (
    code_hash CHAR(64) NOT NULL PRIMARY KEY,
    user_id CHAR(36) NOT NULL,
    tz VARCHAR(64) NOT NULL DEFAULT 'UTC',
    expires_at BIGINT NOT NULL,
    KEY ix_tlc_user (user_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS telegram_groups (
    group_key CHAR(64) NOT NULL PRIMARY KEY,
    task_id CHAR(36) NOT NULL,
    created_at BIGINT NOT NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
);

// Telegram bots connected from an account's own Settings (telegram.js). The
// token stays on the server; Telegram calls /api/telegram/hook/<id>.
SCHEMA.push(
  `CREATE TABLE IF NOT EXISTS telegram_bots (
    id CHAR(32) NOT NULL PRIMARY KEY,
    user_id CHAR(36) NOT NULL,
    token VARCHAR(100) NOT NULL,
    token_hash CHAR(64) NOT NULL,
    secret CHAR(64) NOT NULL,
    username VARCHAR(64) NOT NULL DEFAULT '',
    allowed VARCHAR(500) NOT NULL DEFAULT '',
    tz VARCHAR(64) NOT NULL DEFAULT 'UTC',
    created_at BIGINT NOT NULL,
    UNIQUE KEY uq_tgbot_user (user_id),
    UNIQUE KEY uq_tgbot_token (token_hash)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
);

// Server-wide settings the server makes or learns itself (e.g. its push keys).
SCHEMA.push(
  `CREATE TABLE IF NOT EXISTS server_settings (
    name VARCHAR(64) NOT NULL PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at BIGINT NOT NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
);

export async function getSetting(name) {
  const [rows] = await pool.query('SELECT value FROM server_settings WHERE name = ?', [name]);
  return rows.length ? rows[0].value : null;
}
export async function setSetting(name, value) {
  await pool.query(
    'INSERT INTO server_settings (name, value, updated_at) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE value = VALUES(value), updated_at = VALUES(updated_at)',
    [name, value, Date.now()],
  );
}

export const SYNCED_TABLES = ['lists', 'sections', 'tasks', 'attachments'];

// Columns added after the first release: [table, column, definition].
const ADDED_COLUMNS = [
  ['lists', 'view', "VARCHAR(10) NOT NULL DEFAULT 'list'"],
  ['tasks', 'section_id', 'CHAR(36) NULL'],
  // A small preview image (made by the uploading device) is stored next to the file.
  ['attachments', 'has_thumb', 'TINYINT(1) NOT NULL DEFAULT 0'],
  // What Settings shows about an account's own bot: the last message turned
  // away (its sender's Telegram ID) and when one last got through.
  ['tasks', 'repeat_rule', 'VARCHAR(4) NULL'],
  ['telegram_bots', 'stranger', 'VARCHAR(20) NULL'],
  ['telegram_bots', 'last_message_at', 'BIGINT NULL'],
  // Board columns: an own colour and a work-in-progress limit.
  ['sections', 'color', 'VARCHAR(20) NULL'],
  ['sections', 'wip_limit', 'INT NULL'],
  // user_id on synced rows means "created by"; space_id says who can see it.
  ...SYNCED_TABLES.flatMap((t) => [
    [t, 'space_id', 'CHAR(36) NULL'],
    [t, 'updated_by', 'CHAR(36) NULL'],
  ]),
];

async function hasColumn(table, column) {
  const [rows] = await pool.query(
    'SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?',
    [table, column],
  );
  return rows.length > 0;
}

async function hasIndex(table, index) {
  const [rows] = await pool.query(
    'SELECT 1 FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ?',
    [table, index],
  );
  return rows.length > 0;
}

/** Give an account its personal space (id = account id) with itself as owner. */
export async function ensurePersonalSpace(conn, userId, rev = 0) {
  const now = Date.now();
  await conn.query(
    `INSERT IGNORE INTO spaces (id, kind, name, owner_id, rev, created_at) VALUES (?, 'personal', '', ?, ?, ?)`,
    [userId, userId, rev, now],
  );
  await conn.query(
    `INSERT IGNORE INTO space_members (space_id, user_id, role, created_at) VALUES (?, ?, 'owner', ?)`,
    [userId, userId, now],
  );
}

export async function migrate() {
  for (const sql of SCHEMA) await pool.query(sql);
  // MySQL 8 has no ADD COLUMN IF NOT EXISTS, so check first.
  for (const [table, column, ddl] of ADDED_COLUMNS) {
    if (!(await hasColumn(table, column))) await pool.query(`ALTER TABLE \`${table}\` ADD COLUMN \`${column}\` ${ddl}`);
  }
  for (const table of SYNCED_TABLES) {
    if (!(await hasIndex(table, 'ix_space_rev'))) await pool.query(`ALTER TABLE \`${table}\` ADD KEY ix_space_rev (space_id, rev)`);
  }
  // Data from before spaces: each account's rows go into its personal space,
  // which continues the account's old revision count.
  const [users] = await pool.query(
    'SELECT u.id, u.rev FROM users u LEFT JOIN spaces s ON s.id = u.id WHERE s.id IS NULL',
  );
  for (const u of users) await ensurePersonalSpace(pool, u.id, Number(u.rev));
  for (const table of SYNCED_TABLES) {
    await pool.query(`UPDATE \`${table}\` SET space_id = user_id WHERE space_id IS NULL`);
  }
}

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** The person's role in a space, or null if they are not a member. */
export async function roleIn(conn, spaceId, userId) {
  const [rows] = await conn.query('SELECT role FROM space_members WHERE space_id = ? AND user_id = ?', [
    spaceId,
    userId,
  ]);
  return rows[0]?.role ?? null;
}

export const canWrite = (role) => role === 'owner' || role === 'editor';

/**
 * Run fn inside a transaction that holds the space's row lock. Every write to
 * a space's data goes through here, so revisions are assigned in commit order
 * and a sync cursor never skips a row.
 */
export async function withSpaceLock(spaceId, fn) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [rows] = await conn.query('SELECT rev FROM spaces WHERE id = ? FOR UPDATE', [spaceId]);
    if (!rows.length) throw new HttpError(404, 'Space not found');
    let rev = Number(rows[0].rev);
    const nextRev = () => ++rev;
    const result = await fn(conn, nextRev);
    await conn.query('UPDATE spaces SET rev = ? WHERE id = ?', [rev, spaceId]);
    await conn.commit();
    return result;
  } catch (err) {
    await conn.rollback().catch(() => {});
    throw err;
  } finally {
    conn.release();
  }
}
