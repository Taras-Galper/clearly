import sanitizeHtml from 'sanitize-html';
import { z } from 'zod';

/** HTML allowed in task notes: what the rich-text editor produces. */
export function cleanNotes(html) {
  if (!html) return '';
  return sanitizeHtml(String(html), {
    allowedTags: [
      'p', 'br', 'strong', 'b', 'em', 'i', 'u', 's', 'code', 'pre', 'blockquote',
      'h1', 'h2', 'h3', 'ul', 'ol', 'li', 'a', 'hr', 'label', 'input', 'div', 'span',
    ],
    allowedAttributes: {
      a: ['href', 'target', 'rel'],
      ul: ['data-type'],
      li: ['data-type', 'data-checked'],
      input: ['type', 'checked', 'disabled'],
      '*': ['dir'],
    },
    allowedSchemes: ['http', 'https', 'mailto', 'tel'],
    transformTags: {
      a: sanitizeHtml.simpleTransform('a', { target: '_blank', rel: 'noopener noreferrer' }),
    },
  }).slice(0, 2_000_000);
}

const id = z.string().min(1).max(36);
const ms = z.number().int().nonnegative();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable();
const time = z.string().regex(/^\d{2}:\d{2}$/).nullable();

/**
 * Each synced entity: its table, the client-writable fields (API name →
 * column, validator) and the server-owned columns sent back on pull.
 */
export const ENTITIES = {
  lists: {
    table: 'lists',
    fields: {
      title: ['title', z.string().max(255)],
      color: ['color', z.string().max(20)],
      position: ['position', z.number()],
      view: ['view', z.enum(['list', 'board'])],
    },
    serverFields: {},
  },
  // Board columns of a list.
  sections: {
    table: 'sections',
    fields: {
      listId: ['list_id', id],
      title: ['title', z.string().max(255)],
      position: ['position', z.number()],
      // A column's own colour (#rrggbb), or null to pick one from its name.
      color: ['color', z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable()],
      // Most open cards the column should hold; null or 0 means no limit.
      wipLimit: ['wip_limit', z.number().int().min(0).max(999).nullable()],
    },
    serverFields: {},
  },
  tasks: {
    table: 'tasks',
    fields: {
      listId: ['list_id', id],
      parentId: ['parent_id', id.nullable()],
      sectionId: ['section_id', id.nullable()],
      title: ['title', z.string().max(1000)],
      notes: ['notes', z.string().max(2_000_000).transform(cleanNotes)],
      done: ['done', z.boolean()],
      doneAt: ['done_at', ms.nullable()],
      starred: ['starred', z.boolean()],
      dueDate: ['due_date', date],
      dueTime: ['due_time', time],
      // How a task repeats: 'wd' (weekdays) or a count and unit, e.g. '1d', '2w', '1m', '1y'.
      repeat: ['repeat_rule', z.string().regex(/^(wd|[1-9]\d?[dwmy])$/).nullable()],
      position: ['position', z.number()],
      archivedAt: ['archived_at', ms.nullable()],
    },
    serverFields: { source: 'source' },
  },
  attachments: {
    table: 'attachments',
    fields: {
      taskId: ['task_id', id],
      filename: ['filename', z.string().max(255)],
      mime: ['mime', z.string().max(150)],
      size: ['size', z.number().int().nonnegative()],
    },
    serverFields: { uploaded: 'uploaded', hasThumb: 'has_thumb' },
  },
};

const BOOL_COLS = new Set(['done', 'starred', 'deleted', 'uploaded', 'has_thumb']);

/** Database row → API object. */
export function rowToApi(kind, row) {
  const def = ENTITIES[kind];
  const out = {
    id: row.id,
    spaceId: row.space_id,
    createdBy: row.user_id,
    updatedBy: row.updated_by || row.user_id,
    createdAt: Number(row.created_at),
    clientMtime: Number(row.client_mtime),
    deleted: !!row.deleted,
    rev: Number(row.rev),
  };
  const all = {
    ...Object.fromEntries(Object.entries(def.fields).map(([k, [col]]) => [k, col])),
    ...def.serverFields,
  };
  for (const [key, col] of Object.entries(all)) {
    let v = row[col];
    if (BOOL_COLS.has(col)) v = !!v;
    else if (typeof v === 'bigint') v = Number(v);
    else if (['done_at', 'archived_at', 'size'].includes(col) && v !== null) v = Number(v);
    if (col === 'notes' && v === null) v = '';
    out[key] = v;
  }
  return out;
}

/** Validate one pushed change; returns { id, createdAt, clientMtime, deleted, cols } or null. */
export function parseChange(kind, change) {
  const def = ENTITIES[kind];
  if (!change || typeof change !== 'object') return null;
  const base = z
    .object({
      id: z.string().regex(/^[\w-]{1,36}$/),
      spaceId: z.string().regex(/^[\w-]{1,36}$/).optional(),
      clientMtime: ms,
      createdAt: ms.optional(),
      deleted: z.boolean().optional(),
    })
    .safeParse(change);
  if (!base.success) return null;
  const cols = {};
  for (const [key, [col, schema]] of Object.entries(def.fields)) {
    if (!(key in change)) continue;
    const r = schema.safeParse(change[key]);
    if (!r.success) return null;
    cols[col] = typeof r.data === 'boolean' ? (r.data ? 1 : 0) : r.data;
  }
  return {
    id: base.data.id,
    spaceId: base.data.spaceId,
    createdAt: base.data.createdAt ?? base.data.clientMtime,
    clientMtime: base.data.clientMtime,
    deleted: base.data.deleted ? 1 : 0,
    cols,
  };
}
