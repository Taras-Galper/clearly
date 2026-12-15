import Dexie, { type EntityTable } from 'dexie';

/** Fields every synced row carries. `dirty` is local only: 1 = not yet sent. */
interface Synced {
  id: string;
  /** The space the row belongs to; missing until the device signs in. */
  spaceId?: string;
  createdBy?: string; // account ids, filled in by the server
  updatedBy?: string;
  createdAt: number;
  clientMtime: number;
  deleted: boolean;
  rev?: number;
  dirty: 0 | 1;
}

export interface List extends Synced {
  title: string;
  color: string;
  position: number;
  view?: 'list' | 'board';
}

/** A board column of a list. */
export interface Section extends Synced {
  listId: string;
  title: string;
  position: number;
  color?: string | null; // own colour; unset = picked from the name
  wipLimit?: number | null; // most open cards; unset or 0 = no limit
}

export interface Task extends Synced {
  listId: string; // a list id, or INBOX
  parentId: string | null; // set for subtasks
  sectionId?: string | null; // board column; null = the list's first column
  title: string;
  notes: string; // sanitized HTML
  done: boolean;
  doneAt: number | null;
  starred: boolean;
  dueDate: string | null; // YYYY-MM-DD
  dueTime: string | null; // HH:MM
  repeat?: string | null; // see repeat.ts: 'wd', '1d', '2w', '1m', '1y'…
  position: number;
  archivedAt: number | null;
  source?: string; // 'email' when created by email to task
}

export interface Attachment extends Synced {
  taskId: string;
  filename: string;
  mime: string;
  size: number;
  uploaded?: boolean; // set by the server once the bytes are stored
  hasThumb?: boolean; // set by the server once a preview image is stored
}

/**
 * A small preview image of an attachment, kept on this device. `blob` is null
 * when no preview can be made (an unknown file type, or a file that failed).
 */
export interface Thumb {
  id: string; // attachment id
  blob: Blob | null;
  pendingUpload: 0 | 1;
}

/** File bytes kept on this device: pending uploads and downloaded copies. */
export interface FileBlob {
  id: string; // attachment id
  blob: Blob;
  pendingUpload: 0 | 1;
}

export interface Meta {
  key: string;
  value: unknown;
}

export const INBOX = 'inbox';

export class ClearlyDB extends Dexie {
  lists!: EntityTable<List, 'id'>;
  sections!: EntityTable<Section, 'id'>;
  tasks!: EntityTable<Task, 'id'>;
  attachments!: EntityTable<Attachment, 'id'>;
  files!: EntityTable<FileBlob, 'id'>;
  thumbs!: EntityTable<Thumb, 'id'>;
  meta!: EntityTable<Meta, 'key'>;

  constructor(name = 'clearly') {
    super(name);
    this.version(1).stores({
      lists: 'id, dirty',
      tasks: 'id, listId, parentId, dirty, dueDate',
      attachments: 'id, taskId, dirty',
      files: 'id, pendingUpload',
      meta: 'key',
    });
    this.version(2).stores({ sections: 'id, listId, dirty' });
    this.version(3).stores({
      lists: 'id, dirty, spaceId',
      sections: 'id, listId, dirty, spaceId',
      tasks: 'id, listId, parentId, dirty, dueDate, spaceId',
      attachments: 'id, taskId, dirty, spaceId',
    });
    this.version(4).stores({ thumbs: 'id, pendingUpload' });
  }
}

export const db = new ClearlyDB();

export async function getMeta<T>(key: string, fallback: T): Promise<T> {
  const row = await db.meta.get(key);
  return row ? (row.value as T) : fallback;
}

export function setMeta(key: string, value: unknown) {
  return db.meta.put({ key, value });
}
