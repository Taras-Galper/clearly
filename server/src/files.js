import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { Router } from 'express';
import multer from 'multer';
import { config } from './config.js';
import { pool, withUserLock } from './db.js';
import { requireAuth } from './auth.js';
import { notifyUser } from './live.js';

const ID = /^[0-9a-f-]{36}$/i;

export function filePath(userId, attachmentId) {
  return path.join(config.uploadDir, userId, attachmentId);
}

/** Store bytes for an attachment row and mark it uploaded (bumps its revision). */
export async function storeFile(conn, nextRev, userId, attachmentId, srcPath, { size, mime }) {
  const dest = filePath(userId, attachmentId);
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  await fsp.rename(srcPath, dest).catch(async () => {
    await fsp.copyFile(srcPath, dest);
    await fsp.unlink(srcPath).catch(() => {});
  });
  await conn.query('UPDATE attachments SET uploaded = 1, size = ?, mime = ?, rev = ? WHERE id = ?', [
    size,
    mime || 'application/octet-stream',
    nextRev(),
    attachmentId,
  ]);
}

const upload = multer({
  dest: path.join(config.uploadDir, '.incoming'),
  limits: { fileSize: config.maxUploadBytes, files: 1 },
});

export const filesRouter = Router();

/**
 * PUT /api/attachments/:id/file — multipart field "file". The attachment's
 * row must already exist (created through /api/sync).
 */
filesRouter.put('/:id/file', requireAuth, upload.single('file'), async (req, res) => {
  const { id } = req.params;
  if (!ID.test(id) || !req.file) {
    if (req.file) await fsp.unlink(req.file.path).catch(() => {});
    return res.status(400).json({ error: 'Missing file' });
  }
  try {
    const found = await withUserLock(req.user.id, async (conn, nextRev) => {
      const [rows] = await conn.query(
        'SELECT id FROM attachments WHERE id = ? AND user_id = ? AND deleted = 0 FOR UPDATE',
        [id, req.user.id],
      );
      if (!rows.length) return false;
      await storeFile(conn, nextRev, req.user.id, id, req.file.path, {
        size: req.file.size,
        mime: req.file.mimetype,
      });
      return true;
    });
    if (!found) return res.status(404).json({ error: 'Attachment not found; sync first' });
    notifyUser(req.user.id);
    res.json({ ok: true });
  } finally {
    await fsp.unlink(req.file.path).catch(() => {});
  }
});

/** GET /api/attachments/:id/file — download (inline for previews, ?download=1 to save). */
filesRouter.get('/:id/file', requireAuth, async (req, res) => {
  const { id } = req.params;
  if (!ID.test(id)) return res.status(400).end();
  const [rows] = await pool.query(
    'SELECT filename, mime FROM attachments WHERE id = ? AND user_id = ? AND deleted = 0 AND uploaded = 1',
    [id, req.user.id],
  );
  if (!rows.length) return res.status(404).json({ error: 'File not found' });
  const p = filePath(req.user.id, id);
  if (!fs.existsSync(p)) return res.status(404).json({ error: 'File missing on server' });
  const name = rows[0].filename || 'file';
  const disposition = req.query.download ? 'attachment' : 'inline';
  res.set({
    'Content-Type': rows[0].mime,
    'Content-Disposition': `${disposition}; filename*=UTF-8''${encodeURIComponent(name)}`,
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
    'Cache-Control': 'private, max-age=31536000, immutable',
  });
  res.sendFile(p);
});
