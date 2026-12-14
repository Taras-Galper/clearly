import { db, type Attachment } from './db';
import { attachmentBlob, downloadThumb, getSyncState, scheduleSync } from './sync';

/**
 * File previews: a small image for each attachment, shown on task rows, board
 * cards and in task details.
 *
 * The device that has the file makes the preview (images, PDFs, DXF drawings,
 * videos), keeps it, and uploads it so other devices only download the small
 * image rather than the whole file.
 */

export type PreviewKind = 'image' | 'pdf' | 'dxf' | 'video';

/** Thumbnails are at most this many pixels on their long side. */
export const THUMB_SIZE = 640;
/** Files bigger than this are not downloaded just to make a preview. */
const MAX_DOWNLOAD_FOR_PREVIEW = 40 * 1024 * 1024;

export function previewKind(a: Pick<Attachment, 'mime' | 'filename'>): PreviewKind | null {
  const mime = a.mime.toLowerCase();
  const ext = /\.([a-z0-9]+)$/i.exec(a.filename)?.[1]?.toLowerCase() ?? '';
  if (ext === 'dxf' || mime.includes('dxf')) return 'dxf';
  if (mime === 'application/pdf' || ext === 'pdf') return 'pdf';
  if (mime.startsWith('image/') && !/heic|heif|tiff/.test(mime)) return 'image';
  if (/^(jpe?g|png|gif|webp|avif|bmp|svg)$/.test(ext)) return 'image';
  if (mime.startsWith('video/') || /^(mp4|webm|mov|m4v)$/.test(ext)) return 'video';
  return null;
}

/** A short label and colour family for the file-type tile of files without a preview. */
export function fileBadge(filename: string): { label: string; tone: string } {
  const ext = (/\.([a-z0-9]{1,5})$/i.exec(filename)?.[1] ?? 'file').toLowerCase();
  const tone =
    ext === 'pdf' ? 'red'
    : ['dxf', 'dwg', 'step', 'stp', 'stl', 'skp', 'ifc'].includes(ext) ? 'blue'
    : ['doc', 'docx', 'odt', 'rtf', 'txt', 'md', 'pages'].includes(ext) ? 'indigo'
    : ['xls', 'xlsx', 'csv', 'ods', 'numbers'].includes(ext) ? 'green'
    : ['ppt', 'pptx', 'key', 'odp'].includes(ext) ? 'orange'
    : ['zip', 'rar', '7z', 'gz', 'tar'].includes(ext) ? 'stone'
    : ['mp4', 'mov', 'webm', 'm4v', 'avi', 'mp3', 'wav', 'm4a'].includes(ext) ? 'purple'
    : ['jpg', 'jpeg', 'png', 'gif', 'webp', 'heic', 'heif', 'tif', 'tiff', 'svg'].includes(ext) ? 'teal'
    : 'stone';
  return { label: ext.toUpperCase(), tone };
}

// ---------- rendering ----------

function canvasOf(w: number, h: number) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

function fit(w: number, h: number, max: number) {
  const s = Math.min(1, max / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * s)), h: Math.max(1, Math.round(h * s)) };
}

function toBlob(c: HTMLCanvasElement, quality = 0.82): Promise<Blob | null> {
  return new Promise((resolve) =>
    c.toBlob((b) => {
      // Older Safari can't encode WebP and quietly returns PNG; JPEG is smaller then.
      if (b && b.type !== 'image/webp') c.toBlob((j) => resolve(j), 'image/jpeg', quality);
      else resolve(b);
    }, 'image/webp', quality),
  );
}

async function renderImage(blob: Blob, max: number) {
  let source: CanvasImageSource;
  let w: number;
  let h: number;
  if (blob.type === 'image/svg+xml') {
    // SVGs are drawn through an <img> so their scripts never run.
    const url = URL.createObjectURL(blob);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      source = img;
      w = img.naturalWidth || 800;
      h = img.naturalHeight || 600;
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  } else {
    const bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' });
    source = bmp;
    w = bmp.width;
    h = bmp.height;
  }
  const size = fit(w, h, max);
  const c = canvasOf(size.w, size.h);
  const ctx = c.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, size.w, size.h);
  if ('close' in source) (source as ImageBitmap).close();
  return c;
}

async function renderPdf(blob: Blob, max: number) {
  const pdfjs = await import('pdfjs-dist');
  if (!pdfjs.GlobalWorkerOptions.workerSrc) {
    pdfjs.GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default;
  }
  const task = pdfjs.getDocument({ data: new Uint8Array(await blob.arrayBuffer()) });
  const doc = await task.promise;
  try {
    const page = await doc.getPage(1);
    const base = page.getViewport({ scale: 1 });
    const scale = max / Math.max(base.width, base.height);
    const vp = page.getViewport({ scale });
    const c = canvasOf(vp.width, vp.height);
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, c.width, c.height);
    await page.render({ canvas: c, canvasContext: ctx, viewport: vp }).promise;
    return c;
  } finally {
    void task.destroy();
  }
}

async function renderVideo(blob: Blob, max: number) {
  const url = URL.createObjectURL(blob);
  const v = document.createElement('video');
  v.muted = true;
  v.playsInline = true;
  v.preload = 'auto';
  v.src = url;
  try {
    await new Promise<void>((resolve, reject) => {
      v.onloadedmetadata = () => resolve();
      v.onerror = () => reject(new Error('video'));
    });
    v.currentTime = Math.min(1, (v.duration || 0) / 4);
    await new Promise<void>((resolve, reject) => {
      v.onseeked = () => resolve();
      v.onerror = () => reject(new Error('video'));
      setTimeout(() => reject(new Error('timeout')), 8000);
    });
    const size = fit(v.videoWidth, v.videoHeight, max);
    const c = canvasOf(size.w, size.h);
    c.getContext('2d')!.drawImage(v, 0, 0, size.w, size.h);
    return c;
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function renderDxf(blob: Blob, max: number) {
  const { dxfPaths } = await import('./dxf');
  const paths = dxfPaths(await blob.text());
  if (!paths.length) throw new Error('empty drawing');
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of paths)
    for (let i = 0; i < p.length; i += 2) {
      minX = Math.min(minX, p[i]);
      maxX = Math.max(maxX, p[i]);
      minY = Math.min(minY, p[i + 1]);
      maxY = Math.max(maxY, p[i + 1]);
    }
  const dw = maxX - minX || 1;
  const dh = maxY - minY || 1;
  const pad = 0.06;
  const size = fit(Math.max(dw, dh * 0.4), Math.max(dh, dw * 0.4), max); // avoid hair-thin canvases
  const c = canvasOf(size.w, size.h);
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#fbfcfd';
  ctx.fillRect(0, 0, c.width, c.height);
  const s = Math.min((c.width * (1 - 2 * pad)) / dw, (c.height * (1 - 2 * pad)) / dh);
  const ox = (c.width - dw * s) / 2;
  const oy = (c.height - dh * s) / 2;
  ctx.strokeStyle = '#1d3a5f';
  ctx.lineWidth = Math.max(1, max / 640);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (const p of paths) {
    ctx.moveTo(ox + (p[0] - minX) * s, c.height - (oy + (p[1] - minY) * s));
    for (let i = 2; i < p.length; i += 2) ctx.lineTo(ox + (p[i] - minX) * s, c.height - (oy + (p[i + 1] - minY) * s));
  }
  ctx.stroke();
  return c;
}

/** Render a preview image of a file, or null when it can't be previewed. */
export async function renderPreview(blob: Blob, kind: PreviewKind, max = THUMB_SIZE): Promise<Blob | null> {
  try {
    const c =
      kind === 'image' ? await renderImage(blob, max)
      : kind === 'pdf' ? await renderPdf(blob, max)
      : kind === 'dxf' ? await renderDxf(blob, max)
      : await renderVideo(blob, max);
    return await toBlob(c);
  } catch (err) {
    console.warn('No preview:', (err as Error).message);
    return null;
  }
}

// ---------- the preview store ----------

const inFlight = new Map<string, Promise<void>>();
let active = 0;
const queue: (() => void)[] = [];

/** At most two previews are made at once, so a long list stays responsive. */
async function slot<T>(fn: () => Promise<T>): Promise<T> {
  if (active >= 2) await new Promise<void>((r) => queue.push(r));
  active++;
  try {
    return await fn();
  } finally {
    active--;
    queue.shift()?.();
  }
}

/**
 * Make sure this device has a preview for an attachment: download the server's,
 * else make one from the file and share it. Safe to call often.
 */
export function ensureThumb(att: Attachment): Promise<void> {
  const key = `${att.id}:${att.hasThumb ? 1 : 0}:${att.uploaded ? 1 : 0}`;
  const running = inFlight.get(key);
  if (running) return running;
  const job = slot(async () => {
    const have = await db.thumbs.get(att.id);
    if (have?.blob) return;
    const remote = await downloadThumb(att);
    if (remote) {
      await db.thumbs.put({ id: att.id, blob: remote, pendingUpload: 0 });
      return;
    }
    const kind = previewKind(att);
    if (!kind) return;
    if (have && !have.blob) return; // tried before and failed
    const local = await db.files.get(att.id);
    const signedIn = !!getSyncState().session;
    if (!local && !(att.uploaded && signedIn && att.size <= MAX_DOWNLOAD_FOR_PREVIEW)) return;
    const blob = local?.blob ?? (await attachmentBlob(att));
    const thumb = await renderPreview(blob, kind);
    // Shared once signed in, so other devices only download the small image.
    await db.thumbs.put({ id: att.id, blob: thumb, pendingUpload: thumb ? 1 : 0 });
    if (thumb && signedIn) scheduleSync(1500);
  }).catch(() => {});
  inFlight.set(key, job);
  void job.finally(() => inFlight.delete(key));
  return job;
}

/** Previewable before the file-type tiles, then by when they were added. */
export function orderForPreview<T extends Attachment>(atts: T[]): T[] {
  return [...atts].sort(
    (a, b) => Number(!previewKind(a)) - Number(!previewKind(b)) || a.createdAt - b.createdAt,
  );
}
