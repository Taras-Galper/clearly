import { useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, type Attachment } from '../db';
import { addAttachment, deleteAttachment } from '../model';
import { attachmentBlob, useSync } from '../sync';
import { formatSize } from '../dates';
import { Icon } from './Icon';

export function Attachments({ taskId }: { taskId: string }) {
  const items = useLiveQuery(
    () => db.attachments.where('taskId').equals(taskId).filter((a) => !a.deleted).sortBy('createdAt'),
    [taskId],
  );
  const pending = useLiveQuery(() => db.files.where('pendingUpload').equals(1).primaryKeys(), []) ?? [];
  const [drag, setDrag] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const addFiles = (files: FileList | File[] | null) => {
    for (const f of Array.from(files || [])) void addAttachment(taskId, f);
  };

  // Paste screenshots or files straight into the task.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const files = Array.from(e.clipboardData?.files || []);
      if (files.length && !(e.target as HTMLElement).closest('.notes')) {
        e.preventDefault();
        addFiles(files);
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  });

  return (
    <div
      className={`files ${drag ? 'drag' : ''}`}
      onDragOver={(e) => {
        e.preventDefault();
        setDrag(true);
      }}
      onDragLeave={() => setDrag(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDrag(false);
        addFiles(e.dataTransfer.files);
      }}
    >
      <ul>
        {(items ?? []).map((a) => (
          <FileItem key={a.id} att={a} uploading={pending.includes(a.id)} />
        ))}
      </ul>
      <button className="add-file" onClick={() => input.current?.click()}>
        <Icon name="clip" size={16} /> Add files <span className="hint">or drop / paste here</span>
      </button>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          addFiles(e.target.files);
          e.target.value = '';
        }}
      />
    </div>
  );
}

function FileItem({ att, uploading }: { att: Attachment; uploading: boolean }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const { session } = useSync();
  const isImage = att.mime.startsWith('image/');
  const [thumb, setThumb] = useState<string | null>(null);

  useEffect(() => {
    if (!isImage) return;
    let url: string | null = null;
    attachmentBlob(att)
      .then((b) => {
        url = URL.createObjectURL(b);
        setThumb(url);
      })
      .catch(() => {});
    return () => {
      if (url) URL.revokeObjectURL(url);
    };
  }, [att.id, att.uploaded, isImage]); // eslint-disable-line react-hooks/exhaustive-deps

  const open = async (download: boolean) => {
    setBusy(true);
    setError('');
    try {
      const blob = await attachmentBlob(att);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      if (download) a.download = att.filename;
      else a.target = '_blank';
      a.rel = 'noopener';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const state = uploading ? (session ? 'Uploading…' : 'Saved on this device') : '';

  return (
    <li className="file">
      <button className="file-open" onClick={() => open(false)} disabled={busy} title="Open">
        {thumb ? <img src={thumb} alt="" /> : <span className="file-ext">{ext(att.filename)}</span>}
        <span className="file-text">
          <span className="file-name" dir="auto">{att.filename}</span>
          <span className="file-sub">
            {formatSize(att.size)}
            {state && ` · ${state}`}
            {error && <span className="error"> · {error}</span>}
          </span>
        </span>
      </button>
      <button className="icon-btn subtle" aria-label="Download" title="Download" onClick={() => open(true)}>
        <Icon name="download" size={16} />
      </button>
      <button
        className="icon-btn subtle"
        aria-label="Remove file"
        title="Remove"
        onClick={() => confirm(`Remove "${att.filename}"?`) && deleteAttachment(att.id)}
      >
        <Icon name="close" size={16} />
      </button>
    </li>
  );
}

function ext(name: string) {
  const m = /\.([a-z0-9]{1,5})$/i.exec(name);
  return (m ? m[1] : 'file').toUpperCase();
}
