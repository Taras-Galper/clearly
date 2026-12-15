import { db, INBOX, getMeta, type Attachment, type List, type Section, type Task } from './db';
import { addDays, today } from './dates';
import { nextDue } from './repeat';
import { personalSpaceId, scheduleSync } from './sync';

const now = () => Date.now();
const uuid = () => crypto.randomUUID();

/**
 * The space a new row belongs to: its parent's (list, task) when it has one,
 * else the person's personal space. Undefined before signing in; such rows
 * join the personal space at the first sync.
 */
async function spaceFor(parent?: { listId?: string; taskId?: string }): Promise<string | undefined> {
  if (parent?.taskId) {
    const t = await db.tasks.get(parent.taskId);
    if (t?.spaceId) return t.spaceId;
  }
  if (parent?.listId && parent.listId !== INBOX) {
    const l = await db.lists.get(parent.listId);
    if (l?.spaceId) return l.spaceId;
  }
  return personalSpaceId();
}

function stamp<T extends object>(patch: T) {
  return { ...patch, clientMtime: now(), dirty: 1 as const };
}

// ---------- lists ----------

/** List colours: picked in turn for new lists, and changeable from the list menu. */
export const LIST_COLORS = ['#0f9b8e', '#3b82f6', '#8b5cf6', '#e0568b', '#f0803c', '#d4a72c', '#3fa34d', '#64748b'];

/** A list's colour; older lists without one get a stable colour from their id. */
export function listColor(list: Pick<List, 'id' | 'color'>): string {
  if (list.color) return list.color;
  let h = 0;
  for (const ch of list.id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return LIST_COLORS[h % LIST_COLORS.length];
}

export async function createList(title: string): Promise<List> {
  const lists = await db.lists.toArray();
  const t = now();
  const list: List = {
    id: uuid(),
    spaceId: await spaceFor(),
    title: title.trim() || 'Untitled list',
    color: LIST_COLORS[lists.filter((l) => !l.deleted).length % LIST_COLORS.length],
    position: Math.max(0, ...lists.map((l) => l.position)) + 1,
    view: 'list',
    createdAt: t,
    clientMtime: t,
    deleted: false,
    dirty: 1,
  };
  await db.lists.add(list);
  scheduleSync();
  return list;
}

export async function updateList(id: string, patch: Partial<Pick<List, 'title' | 'color' | 'position' | 'view'>>) {
  await db.lists.update(id, stamp(patch));
  scheduleSync();
}

/** Delete a list and everything in it. */
export async function deleteList(id: string) {
  await db.transaction('rw', [db.lists, db.sections, db.tasks, db.attachments, db.files, db.thumbs], async () => {
    await db.lists.update(id, stamp({ deleted: true }));
    for (const s of await db.sections.where('listId').equals(id).toArray()) {
      await db.sections.update(s.id, stamp({ deleted: true }));
    }
    const tasks = await db.tasks.where('listId').equals(id).toArray();
    for (const t of tasks) await deleteTaskRows(t.id);
  });
  scheduleSync();
}

// ---------- board columns ----------

export async function listSections(listId: string): Promise<Section[]> {
  return (await db.sections.where('listId').equals(listId).toArray())
    .filter((s) => !s.deleted)
    .sort((a, b) => a.position - b.position);
}

async function addSectionRow(listId: string, title: string, position: number): Promise<Section> {
  const t = now();
  const section: Section = {
    id: uuid(),
    spaceId: await spaceFor({ listId }),
    listId,
    title: title.trim() || 'Untitled',
    position,
    createdAt: t,
    clientMtime: t,
    deleted: false,
    dirty: 1,
  };
  await db.sections.add(section);
  return section;
}

/** Show a list as a list or a board. A board starts with three columns. */
export async function setListView(listId: string, view: 'list' | 'board') {
  await db.transaction('rw', db.lists, db.sections, async () => {
    await db.lists.update(listId, stamp({ view }));
    if (view === 'board' && !(await listSections(listId)).length) {
      let pos = 1;
      for (const title of ['To do', 'Doing', 'Done']) await addSectionRow(listId, title, pos++);
    }
  });
  scheduleSync();
}

export async function createSection(listId: string, title: string) {
  const existing = await listSections(listId);
  const section = await addSectionRow(listId, title, Math.max(0, ...existing.map((s) => s.position)) + 1);
  scheduleSync();
  return section;
}

/** Column names match across lists whatever their case or spacing. */
export const columnKey = (title: string) => title.trim().replace(/\s+/g, ' ').toLowerCase();

/**
 * Move a card into the column called `title` of its own list (the all-lists
 * board). A list without columns first gets the usual three, so its other
 * cards stay in "To do"; a missing column is added at the end.
 */
export async function moveToColumn(taskId: string, title: string, position: number) {
  await db.transaction('rw', db.tasks, db.sections, db.lists, async () => {
    const task = await db.tasks.get(taskId);
    if (!task || task.listId === INBOX) return;
    let sections = await listSections(task.listId);
    if (!sections.length) {
      let pos = 1;
      for (const t of ['To do', 'Doing', 'Done']) await addSectionRow(task.listId, t, pos++);
      sections = await listSections(task.listId);
    }
    let section = sections.find((s) => columnKey(s.title) === columnKey(title));
    if (!section) {
      section = await addSectionRow(task.listId, title.trim(), Math.max(0, ...sections.map((s) => s.position)) + 1);
    }
    await db.tasks.update(taskId, stamp({ sectionId: section.id, position }));
  });
  scheduleSync();
}

export async function updateSection(
  id: string,
  patch: Partial<Pick<Section, 'title' | 'position' | 'color' | 'wipLimit'>>,
) {
  await db.sections.update(id, stamp(patch));
  scheduleSync();
}

/** Delete a column; its cards move to the first remaining column. */
export async function deleteSection(id: string) {
  await db.transaction('rw', db.sections, db.tasks, async () => {
    const section = await db.sections.get(id);
    if (!section) return;
    const others = (await listSections(section.listId)).filter((s) => s.id !== id);
    if (!others.length) return; // a board keeps at least one column
    await db.sections.update(id, stamp({ deleted: true }));
    const cards = await db.tasks.filter((t) => t.sectionId === id && !t.deleted).toArray();
    for (const c of cards) await db.tasks.update(c.id, stamp({ sectionId: others[0].id }));
  });
  scheduleSync();
}

/** A position between two neighbours (either may be missing). */
export function between(before?: number, after?: number): number {
  if (before === undefined && after === undefined) return 0;
  if (before === undefined) return after! - 1;
  if (after === undefined) return before + 1;
  return (before + after) / 2;
}

/** Move a card to a column, placed between two neighbouring cards. */
export async function moveTask(id: string, sectionId: string, position: number) {
  await db.tasks.update(id, stamp({ sectionId, position }));
  scheduleSync();
}

// ---------- tasks ----------

export interface NewTask {
  title: string;
  listId?: string;
  parentId?: string | null;
  sectionId?: string | null;
  position?: number;
  dueDate?: string | null;
  dueTime?: string | null;
  starred?: boolean;
  notes?: string;
  repeat?: string | null;
}

export async function createTask(input: NewTask): Promise<Task> {
  const t = now();
  const task: Task = {
    id: uuid(),
    spaceId: await spaceFor({ taskId: input.parentId ?? undefined, listId: input.listId }),
    listId: input.listId || INBOX,
    parentId: input.parentId ?? null,
    sectionId: input.sectionId ?? null,
    title: input.title.trim(),
    notes: input.notes ?? '',
    done: false,
    doneAt: null,
    starred: !!input.starred,
    dueDate: input.dueDate ?? null,
    dueTime: input.dueTime ?? null,
    repeat: input.repeat ?? null,
    // New tasks go on top; subtasks go at the bottom.
    position: input.position ?? (input.parentId ? t : -t),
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
  Pick<Task, 'title' | 'notes' | 'starred' | 'dueDate' | 'dueTime' | 'repeat' | 'listId' | 'sectionId' | 'position' | 'archivedAt'>
>;

export async function updateTask(id: string, patch: TaskPatch) {
  if (patch.listId !== undefined) {
    // Moving into a list of another space (e.g. a shared list) will be its own
    // server operation; plain sync never moves rows between spaces.
    const [task, target] = [await db.tasks.get(id), await spaceFor({ listId: patch.listId })];
    if (task?.spaceId && target && task.spaceId !== target) {
      throw new Error('Moving tasks between personal and shared lists is not available yet');
    }
  }
  // A card moved to another list starts in that list's first column.
  if (patch.listId !== undefined && !('sectionId' in patch)) patch = { ...patch, sectionId: null };
  await db.tasks.update(id, stamp(patch));
  scheduleSync();
}

export async function setDone(id: string, done: boolean) {
  const task = await db.tasks.get(id);
  if (done && task && !task.done && task.repeat && !task.parentId) {
    await completeRepeating(task);
  } else {
    await db.tasks.update(id, stamp({ done, doneAt: done ? now() : null, ...(done ? {} : { archivedAt: null }) }));
  }
  scheduleSync();
}

/**
 * Completing a repeating task: it is done (and stops repeating), and its next
 * one is made, due on the next date, with its subtasks unticked.
 */
async function completeRepeating(task: Task) {
  const t = now();
  const next: Task = {
    ...task,
    id: uuid(),
    done: false,
    doneAt: null,
    archivedAt: null,
    dueDate: nextDue(task.dueDate, task.repeat!, today()),
    createdAt: t,
    clientMtime: t,
    deleted: false,
    dirty: 1,
  };
  delete next.rev; // a new row: the server numbers it
  await db.transaction('rw', [db.tasks], async () => {
    await db.tasks.update(task.id, stamp({ done: true, doneAt: t, repeat: null }));
    await db.tasks.add(next);
    const subs = await db.tasks.where('parentId').equals(task.id).filter((s) => !s.deleted).toArray();
    for (const { rev: _rev, ...s } of subs) {
      await db.tasks.add({ ...s, id: uuid(), parentId: next.id, done: false, doneAt: null, createdAt: t, clientMtime: t, dirty: 1 });
    }
  });
  return next;
}

async function deleteTaskRows(id: string) {
  await db.tasks.update(id, stamp({ deleted: true }));
  for (const sub of await db.tasks.where('parentId').equals(id).toArray()) {
    await db.tasks.update(sub.id, stamp({ deleted: true }));
  }
  for (const a of await db.attachments.where('taskId').equals(id).toArray()) {
    await db.attachments.update(a.id, stamp({ deleted: true }));
    await db.files.delete(a.id);
    await db.thumbs.delete(a.id);
  }
}

export async function deleteTask(id: string) {
  await db.transaction('rw', [db.tasks, db.attachments, db.files, db.thumbs], () => deleteTaskRows(id));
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
    spaceId: await spaceFor({ taskId }),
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
  await db.transaction('rw', [db.attachments, db.files, db.thumbs], async () => {
    await db.attachments.update(id, stamp({ deleted: true }));
    await db.files.delete(id);
    await db.thumbs.delete(id);
  });
  scheduleSync();
}

// ---------- views ----------

export type ViewId = 'inbox' | 'today' | 'upcoming' | 'starred' | 'boards' | 'archive' | `list:${string}`;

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
    case 'boards':
      picked = live.filter((x) => x.listId !== INBOX);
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
