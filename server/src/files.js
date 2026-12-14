import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { Router } from 'express';
import multer from 'multer';
import { config } from './config.js';
import { pool, withSpaceLock, roleIn, canWrite } from './db.js';
import { requireAuth } from './auth.js';
import { notifySpace } from './live.js';

const ID = /^[0-9a-f-]{36}$/i;
const SAFE_MIME = /^[\w.+-]{1,60}\/[\w.+-]{1,80}$/;

/** Files are stored per space: UPLOAD_DIR/<space id>/<attachment id>. */
export function filePath(spaceId, attachmentId) {
  return path.join(config.uploadDir, spaceId, attachmentId);
}

/** Store bytes for an attachment row and mark it uploaded (bumps its revision). */
export async function storeFile(conn, nextRev, spaceId, attachmentId, srcPath, { size, mime }) {
  const dest = filePath(spaceId, attachmentId);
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

/** The preview image of an attachment sits next to it: <attachment id>.thumb. */
export function thumbPath(spaceId, attachmentId) {
  return filePath(spaceId, attachmentId) + '.thumb';
}

const THUMB_TYPES = new Set(['image/webp', 'image/jpeg', 'image/png']);
const MAX_THUMB_BYTES = 512 * 1024;

const thumbUpload = multer({
  dest: path.join(config.uploadDir, '.incoming'),
  limits: { fileSize: MAX_THUMB_BYTES, files: 1 },
});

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
    const [found] = await pool.query('SELECT space_id FROM attachments WHERE id = ? AND deleted = 0', [id]);
    const spaceId = found[0]?.space_id;
    const role = spaceId ? await roleIn(pool, spaceId, req.user.id) : null;
    if (!role) return res.status(404).json({ error: 'Attachment not found; sync first' });
    if (!canWrite(role)) return res.status(403).json({ error: 'You can only view this list' });
    await withSpaceLock(spaceId, async (conn, nextRev) => {
      await conn.query('SELECT id FROM attachments WHERE id = ? FOR UPDATE', [id]);
      await storeFile(conn, nextRev, spaceId, id, req.file.path, {
        size: req.file.size,
        mime: req.file.mimetype,
      });
    });
    notifySpace(spaceId);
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
    'SELECT filename, mime, space_id FROM attachments WHERE id = ? AND deleted = 0 AND uploaded = 1',
    [id],
  );
  // Any member of the attachment's space may download it.
  if (!rows.length || !(await roleIn(pool, rows[0].space_id, req.user.id))) {
    return res.status(404).json({ error: 'File not found' });
  }
  const p = filePath(rows[0].space_id, id);
  if (!fs.existsSync(p)) return res.status(404).json({ error: 'File missing on server' });
  const name = rows[0].filename || 'file';
  const disposition = req.query.download ? 'attachment' : 'inline';
  res.set({
    // The type comes from the uploading device: use it only if it is a plain media type.
    'Content-Type': SAFE_MIME.test(rows[0].mime || '') ? rows[0].mime : 'application/octet-stream',
    'Content-Disposition': `${disposition}; filename*=UTF-8''${encodeURIComponent(name)}`,
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
    'Cache-Control': 'private, max-age=31536000, immutable',
  });
  res.sendFile(p);
});

/** Look up an attachment the user may see; returns { spaceId, role } or null. */
async function access(id, userId) {
  const [rows] = await pool.query('SELECT space_id FROM attachments WHERE id = ? AND deleted = 0', [id]);
  const spaceId = rows[0]?.space_id;
  const role = spaceId ? await roleIn(pool, spaceId, userId) : null;
  return role ? { spaceId, role } : null;
}

/**
 * PUT /api/attachments/:id/thumb — multipart field "thumb": a small WebP,
 * JPEG or PNG preview made by the device that has the file.
 */
filesRouter.put('/:id/thumb', requireAuth, thumbUpload.single('thumb'), async (req, res) => {
  const { id } = req.params;
  const tmp = req.file?.path;
  try {
    if (!ID.test(id) || !req.file || !THUMB_TYPES.has(req.file.mimetype)) {
      return res.status(400).json({ error: 'Send a WebP, JPEG or PNG preview' });
    }
    const a = await access(id, req.user.id);
    if (!a) return res.status(404).json({ error: 'Attachment not found; sync first' });
    if (!canWrite(a.role)) return res.status(403).json({ error: 'You can only view this list' });
    const dest = thumbPath(a.spaceId, id);
    await fsp.mkdir(path.dirname(dest), { recursive: true });
    await fsp.copyFile(tmp, dest);
    await withSpaceLock(a.spaceId, async (conn, nextRev) => {
      await conn.query('UPDATE attachments SET has_thumb = 1, rev = ? WHERE id = ?', [nextRev(), id]);
    });
    notifySpace(a.spaceId);
    res.json({ ok: true });
  } finally {
    if (tmp) await fsp.unlink(tmp).catch(() => {});
  }
});

/** GET /api/attachments/:id/thumb — the preview image, for any member. */
filesRouter.get('/:id/thumb', requireAuth, async (req, res) => {
  const { id } = req.params;
  if (!ID.test(id)) return res.status(400).end();
  const a = await access(id, req.user.id);
  const p = a && thumbPath(a.spaceId, id);
  if (!p || !fs.existsSync(p)) return res.status(404).json({ error: 'No preview' });
  const head = Buffer.alloc(12);
  const fd = await fsp.open(p, 'r');
  await fd.read(head, 0, 12, 0);
  await fd.close();
  const type = head.toString('latin1', 8, 12) === 'WEBP' ? 'image/webp' : head[0] === 0x89 ? 'image/png' : 'image/jpeg';
  res.set({
    'Content-Type': type,
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Cache-Control': 'private, max-age=86400',
  });
  res.sendFile(p);
});
