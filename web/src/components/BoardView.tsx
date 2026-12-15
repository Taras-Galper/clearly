import { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, type Attachment, type List, type Section, type Task } from '../db';
import {
  between,
  createSection,
  createTask,
  deleteSection,
  moveTask,
  setDone,
  updateSection,
  updateTask,
} from '../model';
import { parseQuickAdd } from '../quickadd';
import { useBoardDrag } from '../boardDrag';
import { repeatLabel } from '../repeat';
import { orderForPreview } from '../previews';
import { CardCover, showFiles } from './Preview';
import { celebrate } from '../celebrate';
import { formatDue, today } from '../dates';
import { Icon } from './Icon';

interface CardInfo {
  subtasks: { done: number; total: number };
  files: Attachment[];
}

/** A list shown as columns of cards. Cards and columns can be dragged. */
export function BoardView(props: {
  list: List;
  tasks: Task[]; // the list's top-level, non-archived tasks
  allTasks: Task[];
  selected: string | null;
  onSelect: (id: string) => void;
}) {
  const { list, tasks, allTasks, selected, onSelect } = props;
  const loaded = useLiveQuery(
    async () =>
      (await db.sections.where('listId').equals(list.id).toArray())
        .filter((s) => !s.deleted)
        .sort((a, b) => a.position - b.position),
    [list.id],
  );
  const sections = loaded ?? [];
  const attachments = useLiveQuery(() => db.attachments.filter((a) => !a.deleted).toArray(), []) ?? [];

  const info = useMemo(() => {
    const m = new Map<string, CardInfo>();
    const get = (id: string) => {
      if (!m.has(id)) m.set(id, { subtasks: { done: 0, total: 0 }, files: [] });
      return m.get(id)!;
    };
    for (const t of allTasks) {
      if (t.deleted || !t.parentId) continue;
      const e = get(t.parentId);
      e.subtasks.total++;
      if (t.done) e.subtasks.done++;
    }
    for (const a of attachments) get(a.taskId).files.push(a);
    for (const e of m.values()) e.files = orderForPreview(e.files);
    return m;
  }, [allTasks, attachments]);

  // Cards without a (still existing) column belong to the first one.
  const columns = useMemo(() => {
    const ids = new Set(sections.map((s) => s.id));
    const by = new Map<string, Task[]>(sections.map((s) => [s.id, []]));
    for (const t of tasks) {
      const sid = t.sectionId && ids.has(t.sectionId) ? t.sectionId : sections[0]?.id;
      if (sid) by.get(sid)!.push(t);
    }
    for (const cards of by.values()) cards.sort((a, b) => a.position - b.position);
    return by;
  }, [sections, tasks]);

  const boardRef = useRef<HTMLDivElement>(null);

  const dropCard = (sectionId: string, index: number, id: string) => {
    const cards = (columns.get(sectionId) ?? []).filter((c) => c.id !== id);
    const position = between(cards[index - 1]?.position, cards[index]?.position);
    void moveTask(id, sectionId, position);
  };

  const dropColumn = (index: number, id: string) => {
    const rest = sections.filter((s) => s.id !== id);
    void updateSection(id, { position: between(rest[index - 1]?.position, rest[index]?.position) });
  };

  const drag = useBoardDrag(boardRef, { card: dropCard, column: dropColumn });

  // Draw nothing until the columns are read: on phones the board snaps to a
  // column, and an "Add column"-only first frame would keep it snapped there.
  if (!loaded) return <div className="board" />;

  return (
    <div className="board" ref={boardRef}>
      {sections.map((section, i) => (
        <Column
          key={section.id}
          section={section}
          cards={columns.get(section.id) ?? []}
          info={info}
          canDelete={sections.length > 1}
          selected={selected}
          onSelect={onSelect}
          dragCard={drag.cardId}
          dragging={drag.columnId === section.id}
          dropBefore={drag.columnDrop === i && drag.columnId !== null}
          dropIndex={drag.cardDrop?.sectionId === section.id ? drag.cardDrop.index : null}
          onCardPointerDown={drag.startCard}
          onColumnPointerDown={(e) => drag.startColumn(e, section.id)}
          listId={list.id}
        />
      ))}
      {drag.columnDrop === sections.length && drag.columnId && <div className="column-drop" />}
      <AddColumn listId={list.id} />
      {drag.ghost && (
        <div
          className="drag-ghost"
          style={{ left: drag.ghost.x, top: drag.ghost.y, width: drag.ghost.w }}
          dangerouslySetInnerHTML={{ __html: drag.ghost.html }}
        />
      )}
    </div>
  );
}

function Column(props: {
  section: Section;
  cards: Task[];
  info: Map<string, CardInfo>;
  canDelete: boolean;
  selected: string | null;
  onSelect: (id: string) => void;
  dragCard: string | null;
  dragging: boolean;
  dropBefore: boolean;
  dropIndex: number | null;
  onCardPointerDown: (e: React.PointerEvent, id: string) => void;
  onColumnPointerDown: (e: React.PointerEvent) => void;
  listId: string;
}) {
  const { section, cards, info, canDelete, selected, onSelect, dragCard, dropIndex } = props;
  const [renaming, setRenaming] = useState(false);
  const [menu, setMenu] = useState(false);
  const [adding, setAdding] = useState(false);
  const listRef = useRef<HTMLUListElement>(null);
  const open = cards.filter((c) => !c.done).length;


  return (
    <>
      {props.dropBefore && <div className="column-drop" />}
      <section className={`column ${props.dragging ? 'dragging' : ''}`} data-col={section.id}>
        <header
          className="column-head"
          onPointerDown={(e) => {
            if (renaming || (e.target as HTMLElement).closest('input,button')) return;
            props.onColumnPointerDown(e);
          }}
        >
          {renaming ? (
            <input
              className="column-title-input"
              autoFocus
              defaultValue={section.title}
              dir="auto"
              onBlur={(e) => {
                if (e.target.value.trim()) void updateSection(section.id, { title: e.target.value.trim() });
                setRenaming(false);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                if (e.key === 'Escape') setRenaming(false);
              }}
            />
          ) : (
            <h2 className="column-title" dir="auto" onClick={() => setRenaming(true)} title="Click to rename">
              {section.title}
            </h2>
          )}
          <span className="column-count">{open}</span>
          <div className="menu-anchor">
            <button className="icon-btn subtle" aria-label="Column options" onClick={() => setMenu(!menu)}>
              <Icon name="more" size={16} />
            </button>
            {menu && (
              <Menu onClose={() => setMenu(false)}>
                <button onClick={() => setRenaming(true)}>Rename</button>
                <button onClick={() => setAdding(true)}>Add a card</button>
                {canDelete && (
                  <button
                    className="danger"
                    onClick={() =>
                      confirm(
                        `Delete the "${section.title}" column?${cards.length ? ' Its cards move to the first column.' : ''}`,
                      ) && deleteSection(section.id)
                    }
                  >
                    Delete column
                  </button>
                )}
              </Menu>
            )}
          </div>
        </header>

        <ul className="cards" ref={listRef}>
          {(() => {
            // The dragged card stays in the DOM (collapsed) so the drag keeps working;
            // the drop placeholder is placed among the other cards.
            let k = 0;
            const out: React.ReactNode[] = [];
            for (const card of cards) {
              const isDragged = card.id === dragCard;
              if (!isDragged && dropIndex === k) out.push(<li key="drop" className="card-drop" />);
              if (!isDragged) k++;
              out.push(
                <Card
                  key={card.id}
                  task={card}
                  info={info.get(card.id)}
                  selected={selected === card.id}
                  dragging={isDragged}
                  onSelect={() => onSelect(card.id)}
                  onPointerDown={(e) => props.onCardPointerDown(e, card.id)}
                />,
              );
            }
            if (dropIndex !== null && dropIndex >= k) out.push(<li key="drop" className="card-drop" />);
            return out;
          })()}
        </ul>

        {adding ? (
          <AddCard
            listId={props.listId}
            sectionId={section.id}
            lastPosition={cards.length ? cards[cards.length - 1].position : undefined}
            onDone={() => setAdding(false)}
          />
        ) : (
          <button className="add-card" onClick={() => setAdding(true)}>
            <Icon name="plus" size={16} /> Add a card
          </button>
        )}
      </section>
    </>
  );
}

function Card(props: {
  task: Task;
  info?: CardInfo;
  selected: boolean;
  dragging: boolean;
  onSelect: () => void;
  onPointerDown: (e: React.PointerEvent) => void;
}) {
  const { task, info, selected, dragging } = props;
  const t = today();
  const files = info?.files ?? [];
  const hasNotes = task.notes && task.notes.replace(/<[^>]+>/g, '').trim().length > 0;
  const due = task.dueDate
    ? task.done
      ? 'done'
      : task.dueDate < t
        ? 'overdue'
        : task.dueDate === t
          ? 'today'
          : task.dueDate <= addDaysISO(t, 2)
            ? 'soon'
            : ''
    : '';
  const sub = info?.subtasks;

  return (
    <li
      className={`card ${task.done ? 'done' : ''} ${selected ? 'selected' : ''} ${dragging ? 'dragging' : ''}`}
      data-card={task.id}
      onPointerDown={props.onPointerDown}
    >
      <CardCover files={files} onOpen={(i) => showFiles(files, i)} />
      <div className="card-body">
        <button
          className="card-check"
          role="checkbox"
          aria-checked={task.done}
          aria-label={task.done ? 'Mark as not done' : 'Mark as done'}
          onClick={(e) => {
            if (!task.done) celebrate(e.currentTarget);
            void setDone(task.id, !task.done);
          }}
        >
          <svg viewBox="0 0 24 24" width="11" height="11" aria-hidden="true">
            <path d="M6 12.5l4 4L18 8" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
        <button className="card-title" dir="auto" onClick={props.onSelect}>
          {task.title || <em>Untitled</em>}
        </button>
        <button
          className={`card-star ${task.starred ? 'on' : ''}`}
          aria-label={task.starred ? 'Unstar' : 'Star'}
          aria-pressed={task.starred}
          onClick={() => updateTask(task.id, { starred: !task.starred })}
        >
          <Icon name="star" size={15} filled={task.starred} />
        </button>
      </div>
      {(task.dueDate || hasNotes || files.length > 1 || (sub && sub.total > 0) || task.source === 'email') && (
        <div className="card-badges" onClick={props.onSelect}>
          {task.dueDate && (
            <span className={`badge due ${due}`}>
              <Icon name="calendar" size={12} />
              {formatDue(task.dueDate, task.dueTime)}
              {task.repeat && (
                <span className="repeat-mark" title={repeatLabel(task.repeat)} aria-label={repeatLabel(task.repeat)}>
                  <Icon name="repeat" size={12} />
                </span>
              )}
            </span>
          )}
          {sub && sub.total > 0 && (
            <span className={`badge ${sub.done === sub.total ? 'complete' : ''}`}>
              <CheckIcon />
              {sub.done}/{sub.total}
            </span>
          )}
          {files.length > 1 && (
            <span className="badge">
              <Icon name="clip" size={12} />
              {files.length}
            </span>
          )}
          {hasNotes && (
            <span className="badge" title="Has notes">
              <NotesIcon />
            </span>
          )}
          {task.source === 'email' && (
            <span className="badge" title="From email">
              <Icon name="mail" size={12} />
            </span>
          )}
        </div>
      )}
    </li>
  );
}

function addDaysISO(iso: string, n: number) {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(y, m - 1, d + n);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

const CheckIcon = () => (
  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
    <rect x="4" y="4" width="16" height="16" rx="4" />
    <path d="M8.5 12.5l2.5 2.5 4.5-5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);
const NotesIcon = () => (
  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
    <path d="M5 7h14M5 12h14M5 17h9" strokeLinecap="round" />
  </svg>
);

function AddCard(props: { listId: string; sectionId: string; lastPosition?: number; onDone: () => void }) {
  const [text, setText] = useState('');
  const position = useRef(props.lastPosition);
  const submit = async () => {
    if (!text.trim()) return;
    const p = parseQuickAdd(text);
    setText(''); // clear first, so fast typing goes into the next card
    position.current = position.current === undefined ? 0 : position.current + 1;
    await createTask({
      title: p.title,
      listId: props.listId,
      sectionId: props.sectionId,
      position: position.current,
      dueDate: p.dueDate,
      dueTime: p.dueTime,
      repeat: p.repeat,
      starred: p.starred,
    });
  };
  return (
    <div className="add-card-form">
      <textarea
        autoFocus
        rows={2}
        dir="auto"
        placeholder="Card title — e.g. “Order tiles fri !”"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void submit();
          }
          if (e.key === 'Escape') props.onDone();
        }}
        onBlur={() => !text.trim() && props.onDone()}
      />
      <div className="add-card-actions">
        <button className="primary small" onMouseDown={(e) => e.preventDefault()} onClick={submit}>
          Add card
        </button>
        <button className="icon-btn" aria-label="Cancel" onClick={props.onDone}>
          <Icon name="close" size={16} />
        </button>
      </div>
    </div>
  );
}

function AddColumn({ listId }: { listId: string }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const save = async () => {
    if (name.trim()) await createSection(listId, name);
    setName('');
  };
  return open ? (
    <div className="column add-column-form">
      <input
        autoFocus
        placeholder="Column name"
        dir="auto"
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') void save();
          if (e.key === 'Escape') setOpen(false);
        }}
        onBlur={() => {
          void save();
          setOpen(false);
        }}
      />
    </div>
  ) : (
    <button className="add-column" onClick={() => setOpen(true)}>
      <Icon name="plus" size={16} /> Add column
    </button>
  );
}

export function Menu({ onClose, children }: { onClose: () => void; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const away = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && onClose();
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    setTimeout(() => document.addEventListener('mousedown', away));
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', esc);
    };
  }, [onClose]);
  return (
    <div className="menu" role="menu" ref={ref} onClick={onClose}>
      {children}
    </div>
  );
}
