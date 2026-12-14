import { db, INBOX, getMeta, type Attachment, type List, type Task } from './db';
import { addDays, today } from './dates';
import { scheduleSync } from './sync';

const now = () => Date.now();
const uuid = () => crypto.randomUUID();

function stamp<T extends object>(patch: T) {
  return { ...patch, clientMtime: now(), dirty: 1 as const };
}

// ---------- lists ----------

export async function createList(title: string): Promise<List> {
  const lists = await db.lists.toArray();
  const t = now();
  const list: List = {
    id: uuid(),
    title: title.trim() || 'Untitled list',
    color: '',
    position: Math.max(0, ...lists.map((l) => l.position)) + 1,
    createdAt: t,
    clientMtime: t,
    deleted: false,
    dirty: 1,
  };
  await db.lists.add(list);
  scheduleSync();
  return list;
}

export async function updateList(id: string, patch: Partial<Pick<List, 'title' | 'color' | 'position'>>) {
  await db.lists.update(id, stamp(patch));
  scheduleSync();
}

/** Delete a list and everything in it. */
export async function deleteList(id: string) {
  await db.transaction('rw', [db.lists, db.tasks, db.attachments, db.files], async () => {
    await db.lists.update(id, stamp({ deleted: true }));
    const tasks = await db.tasks.where('listId').equals(id).toArray();
    for (const t of tasks) await deleteTaskRows(t.id);
  });
  scheduleSync();
}

// ---------- tasks ----------

export interface NewTask {
  title: string;
  listId?: string;
  parentId?: string | null;
  dueDate?: string | null;
  dueTime?: string | null;
  starred?: boolean;
  notes?: string;
}

export async function createTask(input: NewTask): Promise<Task> {
  const t = now();
  const task: Task = {
    id: uuid(),
    listId: input.listId || INBOX,
    parentId: input.parentId ?? null,
    title: input.title.trim(),
    notes: input.notes ?? '',
    done: false,
    doneAt: null,
    starred: !!input.starred,
    dueDate: input.dueDate ?? null,
    dueTime: input.dueTime ?? null,
    // New tasks go on top; subtasks go at the bottom.
    position: input.parentId ? t : -t,
    archivedAt: null,
    createdAt: t,
    clientMtime: t,
    deleted: false,
    dirty: 1,
  };
  await db.tasks.add(task);
  scheduleSync();
  return task;
}

export type TaskPatch = Partial<
  Pick<Task, 'title' | 'notes' | 'starred' | 'dueDate' | 'dueTime' | 'listId' | 'position' | 'archivedAt'>
>;

export async function updateTask(id: string, patch: TaskPatch) {
  await db.tasks.update(id, stamp(patch));
  scheduleSync();
}

export async function setDone(id: string, done: boolean) {
  await db.tasks.update(id, stamp({ done, doneAt: done ? now() : null, ...(done ? {} : { archivedAt: null }) }));
  scheduleSync();
}

async function deleteTaskRows(id: string) {
  await db.tasks.update(id, stamp({ deleted: true }));
  for (const sub of await db.tasks.where('parentId').equals(id).toArray()) {
    await db.tasks.update(sub.id, stamp({ deleted: true }));
  }
  for (const a of await db.attachments.where('taskId').equals(id).toArray()) {
    await db.attachments.update(a.id, stamp({ deleted: true }));
    await db.files.delete(a.id);
  }
}

export async function deleteTask(id: string) {
  await db.transaction('rw', db.tasks, db.attachments, db.files, () => deleteTaskRows(id));
  scheduleSync();
}

/** Move finished tasks (top-level) of one list, or all lists, to the archive now. */
export async function archiveCompleted(listId?: string) {
  const t = now();
  await db.transaction('rw', db.tasks, async () => {
    const tasks = await db.tasks.filter((x) => !x.deleted && x.done && !x.archivedAt && !x.parentId).toArray();
    for (const x of tasks) if (!listId || x.listId === listId) await db.tasks.update(x.id, stamp({ archivedAt: t }));
  });
  scheduleSync();
}

export async function restoreFromArchive(id: string) {
  await db.tasks.update(id, stamp({ archivedAt: null, done: false, doneAt: null }));
  scheduleSync();
}

/** Days after completion before a task moves to the archive by itself (0 = never). */
export const AUTO_ARCHIVE_KEY = 'autoArchiveDays';

export async function autoArchive() {
  const days = await getMeta<number>(AUTO_ARCHIVE_KEY, 1);
  if (!days) return;
  const cutoff = now() - days * 86_400_000;
  const due = await db.tasks
    .filter((x) => !x.deleted && x.done && !x.archivedAt && !x.parentId && (x.doneAt ?? 0) < cutoff)
    .toArray();
  if (!due.length) return;
  const t = now();
  await db.transaction('rw', db.tasks, async () => {
    for (const x of due) await db.tasks.update(x.id, stamp({ archivedAt: t }));
  });
  scheduleSync();
}

// ---------- attachments ----------

export async function addAttachment(taskId: string, file: File) {
  const t = now();
  const att: Attachment = {
    id: uuid(),
    taskId,
    filename: file.name || 'file',
    mime: file.type || 'application/octet-stream',
    size: file.size,
    uploaded: false,
    createdAt: t,
    clientMtime: t,
    deleted: false,
    dirty: 1,
  };
  await db.transaction('rw', db.attachments, db.files, async () => {
    await db.attachments.add(att);
    await db.files.put({ id: att.id, blob: file, pendingUpload: 1 });
  });
  scheduleSync();
  return att;
}

export async function deleteAttachment(id: string) {
  await db.transaction('rw', db.attachments, db.files, async () => {
    await db.attachments.update(id, stamp({ deleted: true }));
    await db.files.delete(id);
  });
  scheduleSync();
}

// ---------- views ----------

export type ViewId = 'inbox' | 'today' | 'upcoming' | 'starred' | 'archive' | `list:${string}`;

export function isOpen(t: Task) {
  return !t.deleted && !t.archivedAt && !t.parentId;
}

/** Top-level tasks for a view, open first then done. */
export function tasksForView(view: ViewId, all: Task[]): Task[] {
  const t = today();
  const live = all.filter(isOpen);
  let picked: Task[];
  switch (view) {
    case 'inbox':
      picked = live.filter((x) => x.listId === INBOX);
      break;
    case 'today':
      picked = live.filter((x) => x.dueDate && x.dueDate <= t && (!x.done || x.dueDate === t));
      break;
    case 'upcoming':
      picked = live.filter((x) => x.dueDate && x.dueDate > t && x.dueDate <= addDays(t, 30));
      break;
    case 'starred':
      picked = live.filter((x) => x.starred && !x.done);
      break;
    case 'archive':
      return all
        .filter((x) => !x.deleted && x.archivedAt && !x.parentId)
        .sort((a, b) => (b.archivedAt ?? 0) - (a.archivedAt ?? 0));
    default:
      picked = live.filter((x) => x.listId === view.slice(5));
  }
  const byDue = view === 'today' || view === 'upcoming';
  return picked.sort((a, b) => {
    if (a.done !== b.done) return a.done ? 1 : -1;
    if (a.done && b.done) return (b.doneAt ?? 0) - (a.doneAt ?? 0);
    if (byDue && a.dueDate !== b.dueDate) return (a.dueDate ?? '').localeCompare(b.dueDate ?? '');
    return a.position - b.position;
  });
}
