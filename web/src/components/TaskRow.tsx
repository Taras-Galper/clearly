import type { Attachment, List, Task } from '../db';
import { repeatLabel } from '../repeat';
import { INBOX } from '../db';
import { formatDue, today } from '../dates';
import { listColor, restoreFromArchive, setDone, updateTask } from '../model';
import { celebrate } from '../celebrate';
import { Icon } from './Icon';
import { ThumbStrip, showFiles } from './Preview';

export interface RowExtras {
  subtasks: { done: number; total: number };
  attachments: number;
  files: Attachment[]; // previewable first
}

export function TaskRow(props: {
  task: Task;
  lists: List[];
  showList: boolean;
  archived?: boolean;
  extras: RowExtras;
  selected: boolean;
  onSelect: () => void;
}) {
  const { task, lists, showList, archived, extras, selected, onSelect } = props;
  const t = today();
  const overdue = !task.done && task.dueDate && task.dueDate < t;
  const list = lists.find((l) => l.id === task.listId);
  const listName = task.listId === INBOX ? 'Inbox' : list?.title;
  const color = list ? listColor(list) : undefined;
  const hasNotes = task.notes && task.notes.replace(/<[^>]+>/g, '').trim().length > 0;

  return (
    <li className={`task ${task.done ? 'done' : ''} ${selected ? 'selected' : ''}`}>
      <button
        className="check"
        role="checkbox"
        aria-checked={task.done}
        aria-label={task.done ? 'Mark as not done' : 'Mark as done'}
        onClick={(e) => {
          if (archived) return void restoreFromArchive(task.id);
          if (!task.done) celebrate(e.currentTarget, color);
          void setDone(task.id, !task.done);
        }}
      >
        <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
          <path d="M6 12.5l4 4L18 8" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      <button className="task-main" onClick={onSelect}>
        <span className="task-title" dir="auto">{task.title || <em>Untitled</em>}</span>
        <span className="task-meta">
          {showList && listName && (
            <span className="chip list-chip" style={color ? ({ '--chip': color } as React.CSSProperties) : undefined}>
              {listName}
            </span>
          )}
          {task.dueDate && (
            <span className={`chip due ${overdue ? 'overdue' : task.dueDate === t ? 'today' : ''}`}>
              <Icon name="calendar" size={12} />
              {formatDue(task.dueDate, task.dueTime)}
              {task.repeat && (
                <span className="repeat-mark" title={repeatLabel(task.repeat)} aria-label={repeatLabel(task.repeat)}>
                  <Icon name="repeat" size={12} />
                </span>
              )}
            </span>
          )}
          {extras.subtasks.total > 0 && (
            <span className="chip">
              {extras.subtasks.done}/{extras.subtasks.total}
            </span>
          )}
          {extras.attachments > 4 && (
            <span className="chip">
              <Icon name="clip" size={12} />
              {extras.attachments}
            </span>
          )}
          {hasNotes && <span className="chip notes-mark" title="Has notes">¶</span>}
          {task.source === 'email' && (
            <span className="chip" title="Created from email">
              <Icon name="mail" size={12} />
            </span>
          )}
          {archived && task.archivedAt && (
            <span className="chip">Archived {new Date(task.archivedAt).toLocaleDateString()}</span>
          )}
        </span>
      </button>
      {extras.files.length > 0 && (
        <ThumbStrip files={extras.files} onOpen={(i) => showFiles(extras.files, i)} />
      )}
      {!archived && (
        <button
          className={`star ${task.starred ? 'on' : ''}`}
          aria-label={task.starred ? 'Unstar' : 'Star'}
          aria-pressed={task.starred}
          onClick={() => updateTask(task.id, { starred: !task.starred })}
        >
          <Icon name="star" filled={task.starred} />
        </button>
      )}
      {archived && (
        <button className="icon-btn" title="Restore" aria-label="Restore" onClick={() => restoreFromArchive(task.id)}>
          <Icon name="restore" />
        </button>
      )}
    </li>
  );
}
