import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { REPEAT_CHOICES, firstDue, repeatLabel } from '../repeat';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, INBOX, type List, type Task } from '../db';
import { createTask, deleteTask, restoreFromArchive, setDone, updateTask } from '../model';
import { addDays, today } from '../dates';
import { Icon } from './Icon';
import { Attachments } from './Attachments';
import { AskAI } from './Computers';
import { celebrate } from '../celebrate';

// The rich-text editor is the heaviest part of the app; load it on first use.
const NotesEditor = lazy(() => import('./NotesEditor').then((m) => ({ default: m.NotesEditor })));

export function TaskDetail(props: { task: Task; lists: List[]; allTasks: Task[]; onClose: () => void }) {
  const { task, lists, allTasks, onClose } = props;
  const [title, setTitle] = useState(task.title);
  const titleRef = useRef<HTMLTextAreaElement>(null);
  const subtasks = allTasks
    .filter((t) => t.parentId === task.id && !t.deleted)
    .sort((a, b) => a.position - b.position);

  // Follow changes made on another device unless the person is typing here.
  useEffect(() => {
    if (document.activeElement !== titleRef.current) setTitle(task.title);
  }, [task.title]);

  useEffect(() => {
    const el = titleRef.current;
    if (el) {
      el.style.height = 'auto';
      el.style.height = `${el.scrollHeight}px`;
    }
  }, [title]);

  const saveTitle = () => {
    const v = title.replace(/\s+/g, ' ').trim();
    if (v && v !== task.title) void updateTask(task.id, { title: v });
    else setTitle(task.title);
  };

  const t = today();
  const list = lists.find((l) => l.id === task.listId);
  const columns =
    useLiveQuery(
      async () =>
        list?.view === 'board'
          ? (await db.sections.where('listId').equals(list.id).toArray())
              .filter((s) => !s.deleted)
              .sort((a, b) => a.position - b.position)
          : [],
      [list?.id, list?.view],
    ) ?? [];

  return (
    <aside className="detail" aria-label="Task details">
      <div className="detail-head">
        <button
          className={`check big ${task.done ? 'on' : ''}`}
          role="checkbox"
          aria-checked={task.done}
          aria-label="Done"
          onClick={(e) => {
            if (!task.done) celebrate(e.currentTarget);
            void setDone(task.id, !task.done);
          }}
        >
          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
            <path d="M6 12.5l4 4L18 8" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
        <textarea
          ref={titleRef}
          className={`detail-title ${task.done ? 'done' : ''}`}
          value={title}
          rows={1}
          dir="auto"
          onChange={(e) => setTitle(e.target.value)}
          onBlur={saveTitle}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              (e.target as HTMLTextAreaElement).blur();
            }
          }}
        />
        <button
          className={`star ${task.starred ? 'on' : ''}`}
          aria-label="Star"
          aria-pressed={task.starred}
          onClick={() => updateTask(task.id, { starred: !task.starred })}
        >
          <Icon name="star" filled={task.starred} />
        </button>
        <button className="icon-btn" aria-label="Close" onClick={onClose}>
          <Icon name="close" />
        </button>
      </div>

      {task.archivedAt && (
        <div className="banner">
          In the archive since {new Date(task.archivedAt).toLocaleDateString()}.
          <button className="link-btn" onClick={() => restoreFromArchive(task.id)}>
            Restore
          </button>
        </div>
      )}

      <div className="detail-body">
        <div className="field-row">
          <Icon name="calendar" />
          <input
            type="date"
            aria-label="Due date"
            value={task.dueDate ?? ''}
            onChange={(e) => updateTask(task.id, { dueDate: e.target.value || null, ...(e.target.value ? {} : { dueTime: null }) })}
          />
          {task.dueDate && (
            <input
              type="time"
              aria-label="Due time"
              value={task.dueTime ?? ''}
              onChange={(e) => updateTask(task.id, { dueTime: e.target.value || null })}
            />
          )}
          <div className="quick-dates">
            <button className="pill" onClick={() => updateTask(task.id, { dueDate: t })}>Today</button>
            <button className="pill" onClick={() => updateTask(task.id, { dueDate: addDays(t, 1) })}>Tomorrow</button>
            <button className="pill" onClick={() => updateTask(task.id, { dueDate: addDays(t, 7) })}>Next week</button>
            {task.dueDate && (
              <button className="pill" onClick={() => updateTask(task.id, { dueDate: null, dueTime: null })}>Clear</button>
            )}
          </div>
        </div>

        {!task.parentId && (
          <div className="field-row">
            <Icon name="repeat" />
            <select
              aria-label="Repeat"
              value={task.repeat ?? ''}
              onChange={(e) => {
                const rule = e.target.value || null;
                // A repeating task needs a date to repeat from.
                updateTask(task.id, { repeat: rule, ...(rule && !task.dueDate ? { dueDate: firstDue(rule, t) } : {}) });
              }}
            >
              <option value="">Doesn’t repeat</option>
              {REPEAT_CHOICES.map((c) => (
                <option key={c.rule} value={c.rule}>
                  {c.label}
                </option>
              ))}
              {task.repeat && !REPEAT_CHOICES.some((c) => c.rule === task.repeat) && (
                <option value={task.repeat}>{repeatLabel(task.repeat)}</option>
              )}
            </select>
            {task.repeat && <span className="muted-text repeat-hint">When you complete it, the next one is added.</span>}
          </div>
        )}

        <div className="field-row">
          <Icon name="list" />
          <select
            aria-label="List"
            value={task.listId}
            onChange={(e) => updateTask(task.id, { listId: e.target.value })}
          >
            <option value={INBOX}>Inbox</option>
            {lists.map((l) => (
              <option key={l.id} value={l.id}>
                {l.title}
              </option>
            ))}
          </select>
          {columns.length > 0 && (
            <select
              aria-label="Column"
              value={columns.some((c) => c.id === task.sectionId) ? task.sectionId! : columns[0].id}
              onChange={(e) => updateTask(task.id, { sectionId: e.target.value, position: Date.now() })}
            >
              {columns.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title}
                </option>
              ))}
            </select>
          )}
        </div>

        <section className="subtasks">
          <h3>Steps</h3>
          <ul>
            {subtasks.map((s) => (
              <Subtask key={s.id} task={s} />
            ))}
          </ul>
          <input
            className="add-subtask"
            placeholder="Add a step"
            dir="auto"
            onKeyDown={(e) => {
              const input = e.target as HTMLInputElement;
              if (e.key === 'Enter' && input.value.trim()) {
                void createTask({ title: input.value, listId: task.listId, parentId: task.id });
                input.value = '';
              }
            }}
          />
        </section>

        <section>
          <h3>Notes</h3>
          <Suspense fallback={<div className="notes-wrap"><div className="notes" /></div>}>
            <NotesEditor taskId={task.id} html={task.notes} />
          </Suspense>
        </section>

        <section>
          <h3>Files</h3>
          <Attachments taskId={task.id} />
        </section>

        <AskAI task={task} />
      </div>

      <footer className="detail-foot">
        <span>
          {task.source === 'email' ? 'From email · ' : ''}Created {new Date(task.createdAt).toLocaleDateString()}
          {task.done && task.doneAt ? ` · Done ${new Date(task.doneAt).toLocaleDateString()}` : ''}
        </span>
        <button
          className="icon-btn danger"
          title="Delete task"
          aria-label="Delete task"
          onClick={async () => {
            if (confirm(`Delete "${task.title}"?`)) {
              await deleteTask(task.id);
              onClose();
            }
          }}
        >
          <Icon name="trash" />
        </button>
      </footer>
    </aside>
  );
}

function Subtask({ task }: { task: Task }) {
  const [title, setTitle] = useState(task.title);
  useEffect(() => setTitle(task.title), [task.title]);
  return (
    <li className={`subtask ${task.done ? 'done' : ''}`}>
      <button
        className="check small"
        role="checkbox"
        aria-checked={task.done}
        aria-label="Done"
        onClick={() => setDone(task.id, !task.done)}
      >
        <svg viewBox="0 0 24 24" width="11" height="11" aria-hidden="true">
          <path d="M6 12.5l4 4L18 8" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      <input
        value={title}
        dir="auto"
        aria-label="Step"
        onChange={(e) => setTitle(e.target.value)}
        onBlur={() => title.trim() && title !== task.title && updateTask(task.id, { title: title.trim() })}
        onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
      />
      <button className="icon-btn subtle" aria-label="Delete step" onClick={() => deleteTask(task.id)}>
        <Icon name="close" size={14} />
      </button>
    </li>
  );
}
