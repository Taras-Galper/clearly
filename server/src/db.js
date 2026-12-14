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

  // Message-IDs already turned into tasks, so a re-read never duplicates.
  `CREATE TABLE IF NOT EXISTS mail_seen (
    message_key CHAR(64) NOT NULL PRIMARY KEY,
    created_at BIGINT NOT NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
];

export async function migrate() {
  for (const sql of SCHEMA) await pool.query(sql);
}

/**
 * Run fn inside a transaction that holds the user's row lock. Every write to a
 * user's data goes through here, so revisions are assigned in commit order and
 * a sync cursor never skips a row.
 */
export async function withUserLock(userId, fn) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [rows] = await conn.query('SELECT rev FROM users WHERE id = ? FOR UPDATE', [userId]);
    if (!rows.length) throw Object.assign(new Error('User not found'), { status: 404 });
    let rev = Number(rows[0].rev);
    const nextRev = () => ++rev;
    const result = await fn(conn, nextRev);
    await conn.query('UPDATE users SET rev = ? WHERE id = ?', [rev, userId]);
    await conn.commit();
    return result;
  } catch (err) {
    await conn.rollback().catch(() => {});
    throw err;
  } finally {
    conn.release();
  }
}
