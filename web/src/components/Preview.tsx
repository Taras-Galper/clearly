import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, type Attachment } from '../db';
import { ensureThumb, fileBadge, previewKind, renderPreview } from '../previews';
import { attachmentBlob } from '../sync';
import { formatSize } from '../dates';
import { Icon } from './Icon';

/** Object URL of an attachment's preview image, made or fetched on first use. */
export function useThumbUrl(att?: Attachment): string | null {
  const thumb = useLiveQuery(
    async () => (att ? ((await db.thumbs.get(att.id)) ?? null) : null),
    [att?.id],
  );
  useEffect(() => {
    if (att && thumb === null) void ensureThumb(att);
    else if (att && thumb && !thumb.blob && att.hasThumb) void ensureThumb(att);
  }, [att, thumb]);
  const blob = thumb?.blob ?? null;
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!blob) return setUrl(null);
    const u = URL.createObjectURL(blob);
    setUrl(u);
    // Release a moment later: the image may still show it until the new one renders.
    return () => void setTimeout(() => URL.revokeObjectURL(u), 1000);
  }, [blob]);
  return url;
}

/** A coloured tile with the file's extension, for files without a picture. */
export function FileTile({ filename, className = '' }: { filename: string; className?: string }) {
  const { label, tone } = fileBadge(filename);
  return (
    <span className={`file-tile tone-${tone} ${className}`} aria-hidden="true">
      <svg viewBox="0 0 24 24" width="40%" height="40%" fill="none" stroke="currentColor" strokeWidth="1.6">
        <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" strokeLinejoin="round" />
        <path d="M14 3v5h5" strokeLinejoin="round" />
      </svg>
      <b>{label.slice(0, 4)}</b>
    </span>
  );
}

/** Small marker on previews that aren't plain photos. */
function KindMark({ att }: { att: Attachment }) {
  const kind = previewKind(att);
  if (kind === 'video')
    return (
      <span className="kind-mark play" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="12" height="12">
          <path d="M8 5v14l11-7z" fill="currentColor" />
        </svg>
      </span>
    );
  if (kind === 'pdf' || kind === 'dxf') return <span className={`kind-mark tag ${kind}`}>{kind.toUpperCase()}</span>;
  return null;
}

/** One attachment as a picture: its preview if there is one, else a file tile. */
export function Thumb({ att, className = '' }: { att: Attachment; className?: string }) {
  const url = useThumbUrl(att);
  const kind = previewKind(att);
  return (
    <span className={`thumb ${kind ?? 'other'} ${url ? 'has-img' : ''} ${className}`} title={att.filename}>
      {url ? (
        <img src={url} alt="" draggable={false} loading="lazy" />
      ) : kind ? (
        <span className="thumb-wait" aria-hidden="true" />
      ) : (
        <FileTile filename={att.filename} />
      )}
      {url && <KindMark att={att} />}
    </span>
  );
}

const narrowQuery = typeof matchMedia === 'function' ? matchMedia('(max-width: 720px)') : null;
/** True on phone-sized screens, following rotation and window resizes. */
function useNarrow() {
  const [narrow, setNarrow] = useState(!!narrowQuery?.matches);
  useEffect(() => {
    if (!narrowQuery) return;
    const on = () => setNarrow(narrowQuery.matches);
    narrowQuery.addEventListener('change', on);
    return () => narrowQuery.removeEventListener('change', on);
  }, []);
  return narrow;
}

/** A row of small previews for a task row: up to 4 (2 on phones), then "+N". */
export function ThumbStrip({ files, onOpen }: { files: Attachment[]; onOpen: (i: number) => void }) {
  const max = useNarrow() ? 2 : 4;
  if (!files.length) return null;
  const shown = files.slice(0, max);
  const more = files.length - shown.length;
  return (
    <span className="thumb-strip">
      {shown.map((a, i) => (
        <button
          key={a.id}
          className="thumb-btn"
          aria-label={`Preview ${a.filename}`}
          onClick={(e) => {
            e.stopPropagation();
            onOpen(i);
          }}
        >
          <Thumb att={a} />
          {i === shown.length - 1 && more > 0 && <span className="thumb-more">+{more}</span>}
        </button>
      ))}
    </span>
  );
}

/** The cover of a board card: the first preview large, with the rest as a strip. */
export function CardCover({ files, onOpen }: { files: Attachment[]; onOpen: (i: number) => void }) {
  const first = files[0];
  const url = useThumbUrl(first);
  if (!first) return null;
  const kind = previewKind(first);
  const rest = files.slice(1, 4);
  const more = files.length - 1 - rest.length;
  return (
    <div className={`card-cover-wrap ${kind ?? 'other'}`}>
      <button
        className="card-cover-btn"
        aria-label={`Preview ${first.filename}`}
        onClick={(e) => {
          e.stopPropagation();
          onOpen(0);
        }}
      >
        {url ? (
          <img className={`card-cover ${kind === 'image' || kind === 'video' ? 'photo' : 'sheet'}`} src={url} alt="" draggable={false} />
        ) : kind ? (
          <span className="card-cover placeholder shimmer" />
        ) : (
          <span className="card-cover file-cover">
            <FileTile filename={first.filename} />
            <span className="file-cover-name" dir="auto">{first.filename}</span>
          </span>
        )}
        {url && <KindMark att={first} />}
      </button>
      {rest.length > 0 && (
        <span className="cover-rest">
          {rest.map((a, i) => (
            <button
              key={a.id}
              className="thumb-btn"
              aria-label={`Preview ${a.filename}`}
              onClick={(e) => {
                e.stopPropagation();
                onOpen(i + 1);
              }}
            >
              <Thumb att={a} />
              {i === rest.length - 1 && more > 0 && <span className="thumb-more">+{more}</span>}
            </button>
          ))}
        </span>
      )}
    </div>
  );
}

// ---------- full-screen viewer ----------

type ViewerState = { files: Attachment[]; index: number } | null;
let openViewer: (s: ViewerState) => void = () => {};

/** Open the viewer on one of a task's files. */
export function showFiles(files: Attachment[], index: number) {
  openViewer({ files, index });
}

/** Mount once: a lightbox for photos, PDFs, drawings and videos, with arrows to move between files. */
export function Viewer() {
  const [state, setState] = useState<ViewerState>(null);
  openViewer = setState;
  const att = state ? state.files[state.index] : undefined;
  const [loaded, setSrc] = useState<{ url: string; kind: string; id: string } | null>(null);
  const [error, setError] = useState('');
  const thumbUrl = useThumbUrl(att);

  useEffect(() => {
    if (!att) return;
    let made: string | null = null;
    let alive = true;
    setSrc(null);
    setError('');
    (async () => {
      const kind = previewKind(att);
      const blob = await attachmentBlob(att);
      if (!alive) return;
      if (kind === 'image' || kind === 'video') {
        made = URL.createObjectURL(blob);
        setSrc({ url: made, kind, id: att.id });
      } else if (kind === 'pdf' || kind === 'dxf') {
        // A sharp, large render of the first page or the whole drawing.
        const big = await renderPreview(blob, kind, 2000);
        if (!alive) return;
        if (big) {
          made = URL.createObjectURL(big);
          setSrc({ url: made, kind: 'image', id: att.id });
        } else setError('No preview for this file');
      } else setError('No preview for this file type');
    })().catch((e) => alive && setError((e as Error).message));
    return () => {
      alive = false;
      const old = made;
      if (old) setTimeout(() => URL.revokeObjectURL(old), 1000);
    };
  }, [att]);

  useEffect(() => {
    if (!state) return;
    const onKey = (e: KeyboardEvent) => {
      if (!['Escape', 'ArrowRight', 'ArrowLeft'].includes(e.key)) return;
      e.stopPropagation(); // Esc closes the viewer, not the task behind it
      if (e.key === 'Escape') setState(null);
      if (e.key === 'ArrowRight') step(1);
      if (e.key === 'ArrowLeft') step(-1);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  if (!state || !att) return null;
  // Only this file's image: the previous one's address is already released.
  const src = loaded?.id === att.id ? loaded : null;
  const n = state.files.length;
  function step(d: number) {
    setState((s) => (s ? { ...s, index: (s.index + d + s.files.length) % s.files.length } : s));
  }
  const open = async (download: boolean) => {
    const blob = await attachmentBlob(att);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    if (download) a.download = att.filename;
    else a.target = '_blank';
    a.rel = 'noopener';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };

  return createPortal(
    <div className="viewer" role="dialog" aria-modal="true" aria-label={att.filename} onClick={() => setState(null)}>
      <div className="viewer-bar" onClick={(e) => e.stopPropagation()}>
        <span className="viewer-name" dir="auto">
          {att.filename}
          <small>
            {formatSize(att.size)}
            {n > 1 && ` · ${state.index + 1} of ${n}`}
          </small>
        </span>
        <button className="icon-btn" title="Open" aria-label="Open in a new tab" onClick={() => open(false)}>
          <Icon name="external" size={18} />
        </button>
        <button className="icon-btn" title="Download" aria-label="Download" onClick={() => open(true)}>
          <Icon name="download" size={18} />
        </button>
        <button className="icon-btn" title="Close" aria-label="Close" onClick={() => setState(null)}>
          <Icon name="close" size={18} />
        </button>
      </div>
      <div className="viewer-stage" key={att.id}>
        {src?.kind === 'video' ? (
          <video src={src.url} controls autoPlay playsInline onClick={(e) => e.stopPropagation()} />
        ) : src ? (
          <img src={src.url} alt={att.filename} onClick={(e) => e.stopPropagation()} />
        ) : thumbUrl ? (
          <img className="loading" src={thumbUrl} alt="" onClick={(e) => e.stopPropagation()} />
        ) : error ? (
          <div className="viewer-empty" onClick={(e) => e.stopPropagation()}>
            <FileTile filename={att.filename} className="big" />
            <p>{error}</p>
            <button className="primary" onClick={() => open(true)}>
              Download
            </button>
          </div>
        ) : (
          <span className="spinner" />
        )}
      </div>
      {n > 1 && (
        <>
          <button className="viewer-nav prev" aria-label="Previous file" onClick={(e) => (e.stopPropagation(), step(-1))}>
            <Icon name="chevron" size={22} />
          </button>
          <button className="viewer-nav next" aria-label="Next file" onClick={(e) => (e.stopPropagation(), step(1))}>
            <Icon name="chevron" size={22} />
          </button>
        </>
      )}
    </div>,
    document.body,
  );
}
