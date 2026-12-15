import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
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
  LIST_COLORS,
  columnKey,
  listColor,
  moveToColumn,
} from '../model';
import { parseQuickAdd } from '../quickadd';
import { useBoardDrag } from '../boardDrag';
import { repeatLabel } from '../repeat';
import { orderForPreview } from '../previews';
import { CardCover, showFiles } from './Preview';
import { celebrate } from '../celebrate';
import { addDays, formatDue, today } from '../dates';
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

  // What a card's menu offers: every column, and moving there (to the end) or
  // to the top or bottom of its own.
  const choices = sections.map((s, i) => ({ id: s.id, title: s.title, tone: columnTone(s, i) }));
  const moveCard = (id: string, sectionId: string, where: 'top' | 'bottom') =>
    dropCard(sectionId, where === 'top' ? 0 : (columns.get(sectionId) ?? []).length, id);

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
          index={i}
          choices={choices}
          onMoveCard={moveCard}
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

const HIDDEN_KEY = 'clearly.boards.hidden';

/**
 * Every list's cards on one board. Columns with the same name ("To do",
 * "Doing", …) are shown as one; a list without columns counts as "To do".
 * Each card shows which list it is from, and chips choose the lists shown.
 */
export function AllBoardView(props: {
  lists: List[];
  tasks: Task[]; // top-level, non-archived tasks of every list (not the Inbox)
  allTasks: Task[];
  selected: string | null;
  onSelect: (id: string) => void;
}) {
  const { lists, tasks, allTasks, selected, onSelect } = props;
  const sectionsLoaded = useLiveQuery(() => db.sections.filter((s) => !s.deleted).toArray(), []);
  const allSections = sectionsLoaded ?? [];
  const attachments = useLiveQuery(() => db.attachments.filter((a) => !a.deleted).toArray(), []) ?? [];
  const [hidden, setHidden] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem(HIDDEN_KEY) || '[]'));
    } catch {
      return new Set();
    }
  });
  const toggle = (id: string) => {
    const next = new Set(hidden);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setHidden(next);
    localStorage.setItem(HIDDEN_KEY, JSON.stringify([...next]));
  };
  const shown = lists.filter((l) => !hidden.has(l.id));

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

  const listTags = useMemo(
    () => new Map(lists.map((l) => [l.id, { title: l.title, color: listColor(l) }])),
    [lists],
  );

  // The merged columns, in the order the lists use them, and each card's place.
  const { columns, cardsBy } = useMemo(() => {
    const order: string[] = [];
    const first = new Map<string, Section>(); // a column's name, colour, as first met
    const sectionKey = new Map<string, string>(); // section id -> merged key
    const firstOf = new Map<string, string>(); // list id -> key of its first column
    for (const list of shown) {
      const secs = allSections.filter((s) => s.listId === list.id).sort((a, b) => a.position - b.position);
      const titles = secs.length ? secs : [{ id: '', title: 'To do' } as Section];
      let prev = -1;
      for (const sec of titles) {
        const key = columnKey(sec.title);
        let at = order.indexOf(key);
        if (at < 0) {
          order.splice(prev + 1, 0, key);
          at = prev + 1;
          first.set(key, sec);
        } else if (!first.get(key)!.color && sec.color) {
          first.set(key, { ...first.get(key)!, color: sec.color });
        }
        prev = Math.max(prev, at);
        if (sec.id) sectionKey.set(sec.id, key);
        if (!firstOf.has(list.id)) firstOf.set(list.id, key);
      }
    }
    const shownIds = new Set(shown.map((l) => l.id));
    const by = new Map<string, Task[]>(order.map((k) => [k, []]));
    for (const t of tasks) {
      if (!shownIds.has(t.listId)) continue;
      const key = (t.sectionId && sectionKey.get(t.sectionId)) || firstOf.get(t.listId);
      if (key) by.get(key)!.push(t);
    }
    for (const cards of by.values()) cards.sort((a, b) => a.position - b.position);
    const columns = order.map((key, i) => {
      const sec = first.get(key)!;
      return { key, section: { ...sec, id: `all:${key}`, wipLimit: null } as Section, index: i };
    });
    return { columns, cardsBy: by };
  }, [shown, allSections, tasks]);

  const boardRef = useRef<HTMLDivElement>(null);
  const keyOf = (colId: string) => colId.slice(4);
  const dropCard = (colId: string, index: number, id: string) => {
    const key = keyOf(colId);
    const cards = (cardsBy.get(key) ?? []).filter((c) => c.id !== id);
    const position = between(cards[index - 1]?.position, cards[index]?.position);
    const title = columns.find((c) => c.key === key)?.section.title ?? key;
    void moveToColumn(id, title, position);
  };
  const drag = useBoardDrag(boardRef, { card: dropCard, column: () => {} });
  const choices = columns.map((c) => ({ id: c.section.id, title: c.section.title, tone: columnTone(c.section, c.index) }));
  const moveCard = (id: string, colId: string, where: 'top' | 'bottom') =>
    dropCard(colId, where === 'top' ? 0 : (cardsBy.get(keyOf(colId)) ?? []).length, id);

  if (!sectionsLoaded) return <div className="board" />;

  return (
    <>
      <div className="board-lists" role="group" aria-label="Lists on this board">
        {lists.map((l) => (
          <button
            key={l.id}
            className={`list-chip ${hidden.has(l.id) ? '' : 'on'}`}
            aria-pressed={!hidden.has(l.id)}
            style={{ '--tag': listColor(l) } as React.CSSProperties}
            onClick={() => toggle(l.id)}
            dir="auto"
          >
            <span className="chip-dot" aria-hidden="true" />
            {l.title}
          </button>
        ))}
      </div>
      {!lists.length ? (
        <p className="board-empty">Make a list to see its cards here.</p>
      ) : !shown.length ? (
        <p className="board-empty">Every list is hidden. Tap a list above to show it.</p>
      ) : (
        <div className="board" ref={boardRef}>
          {columns.map((c) => (
            <Column
              key={c.key}
              section={c.section}
              index={c.index}
              choices={choices}
              onMoveCard={moveCard}
              cards={cardsBy.get(c.key) ?? []}
              info={info}
              canDelete={false}
              selected={selected}
              onSelect={onSelect}
              dragCard={drag.cardId}
              dragging={false}
              dropBefore={false}
              dropIndex={drag.cardDrop?.sectionId === c.section.id ? drag.cardDrop.index : null}
              onCardPointerDown={drag.startCard}
              onColumnPointerDown={() => {}}
              listId=""
              merged
              listTags={listTags}
            />
          ))}
          {drag.ghost && (
            <div
              className="drag-ghost"
              style={{ left: drag.ghost.x, top: drag.ghost.y, width: drag.ghost.w }}
              dangerouslySetInnerHTML={{ __html: drag.ghost.html }}
            />
          )}
        </div>
      )}
    </>
  );
}

function Column(props: {
  section: Section;
  index: number;
  choices: ColumnChoice[];
  onMoveCard: (id: string, sectionId: string, where: 'top' | 'bottom') => void;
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
  /** A column of the all-lists board: the same-named columns of every list, read-only here. */
  merged?: boolean;
  listTags?: Map<string, ListTag>;
}) {
  const { section, cards, info, canDelete, selected, onSelect, dragCard, dropIndex } = props;
  const [renaming, setRenaming] = useState(false);
  const [menu, setMenu] = useState(false);
  const [adding, setAdding] = useState<false | 'top' | 'bottom'>(false);
  const listRef = useRef<HTMLUListElement>(null);
  const open = cards.filter((c) => !c.done).length;
  const limit = section.wipLimit && section.wipLimit > 0 ? section.wipLimit : null;
  const over = limit !== null && open > limit;
  const tone = columnTone(section, props.index);


  return (
    <>
      {props.dropBefore && <div className="column-drop" />}
      <section
        className={`column ${props.dragging ? 'dragging' : ''} ${over ? 'over-limit' : ''}`}
        data-col={section.id}
        style={{ '--col': tone } as React.CSSProperties}
      >
        <header
          className="column-head"
          onPointerDown={(e) => {
            if (props.merged || renaming || (e.target as HTMLElement).closest('input,button')) return;
            props.onColumnPointerDown(e);
          }}
        >
          <span className="column-dot" aria-hidden="true" />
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
            <h2
              className="column-title"
              dir="auto"
              onClick={() => !props.merged && setRenaming(true)}
              title={props.merged ? `Every list's “${section.title}” column` : 'Click to rename'}
            >
              {section.title}
            </h2>
          )}
          <span
            className={`column-count ${over ? 'over' : ''} ${limit !== null && open === limit ? 'full' : ''}`}
            title={limit === null ? `${open} open` : `${open} open, limit ${limit}`}
          >
            {open}
            {limit !== null && <span className="column-limit">/{limit}</span>}
          </span>
          {!props.merged && (
          <button className="icon-btn subtle" aria-label={`Add a card to ${section.title}`} onClick={() => setAdding('top')}>
            <Icon name="plus" size={16} />
          </button>
          )}
          {!props.merged && (
          <div className="menu-anchor">
            <button className="icon-btn subtle" aria-label="Column options" onClick={() => setMenu(!menu)}>
              <Icon name="more" size={16} />
            </button>
            {menu && (
              <Menu onClose={() => setMenu(false)}>
                <button onClick={() => setRenaming(true)}>Rename</button>
                <button onClick={() => setAdding('bottom')}>Add a card</button>
                <div className="menu-label">Colour</div>
                <div className="swatches" role="group" aria-label="Column colour">
                  <button
                    className={`swatch auto ${section.color ? '' : 'on'}`}
                    title="Automatic, from the column's name"
                    aria-label="Automatic colour"
                    aria-pressed={!section.color}
                    onClick={() => updateSection(section.id, { color: null })}
                  >
                    A
                  </button>
                  {LIST_COLORS.slice(0, 7).map((c) => (
                    <button
                      key={c}
                      className={`swatch ${section.color === c ? 'on' : ''}`}
                      style={{ background: c }}
                      aria-label={`Colour ${c}`}
                      aria-pressed={section.color === c}
                      onClick={() => updateSection(section.id, { color: c })}
                    />
                  ))}
                </div>
                <WipLimitField section={section} />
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
          )}
        </header>

        {adding === 'top' && (
          <AddCard
            listId={props.listId}
            sectionId={section.id}
            top
            firstPosition={cards[0]?.position}
            onDone={() => setAdding(false)}
          />
        )}
        {over && (
          <p className="wip-warn" role="status">
            {open - limit!} over the limit of {limit} — finish something before starting more
          </p>
        )}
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
                  sectionId={section.id}
                  choices={props.choices}
                  onMove={(sid, where) => props.onMoveCard(card.id, sid, where)}
                  listTag={props.listTags?.get(card.listId)}
                  first={k === 1 && !isDragged}
                  last={card === cards[cards.length - 1]}
                />,
              );
            }
            if (dropIndex !== null && dropIndex >= k) out.push(<li key="drop" className="card-drop" />);
            return out;
          })()}
        </ul>

        {props.merged ? null : adding === 'bottom' ? (
          <AddCard
            listId={props.listId}
            sectionId={section.id}
            lastPosition={cards.length ? cards[cards.length - 1].position : undefined}
            onDone={() => setAdding(false)}
          />
        ) : (
          <button className="add-card" onClick={() => setAdding('bottom')}>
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
  sectionId: string;
  choices: ColumnChoice[];
  onMove: (sectionId: string, where: 'top' | 'bottom') => void;
  first: boolean;
  last: boolean;
  listTag?: ListTag;
}) {
  const { task, info, selected, dragging } = props;
  const [menuAt, setMenuAt] = useState<DOMRect | null>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const t = today();
  const files = info?.files ?? [];
  const excerpt = useMemo(() => notesExcerpt(task.notes), [task.notes]);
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
      {props.listTag && (
        <span className="card-list" style={{ '--tag': props.listTag.color } as React.CSSProperties} dir="auto">
          {props.listTag.title}
        </span>
      )}
      <div className={`card-body ${props.listTag ? 'tagged' : ''}`}>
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
        <button
          ref={moreRef}
          className={`card-more ${menuAt ? 'on' : ''}`}
          aria-label="Card actions: due date, move"
          aria-haspopup="menu"
          aria-expanded={!!menuAt}
          onClick={(e) => setMenuAt(menuAt ? null : e.currentTarget.getBoundingClientRect())}
        >
          <Icon name="more" size={16} />
        </button>
      </div>
      {menuAt && (
        <CardMenu
          task={task}
          at={menuAt}
          anchor={moreRef}
          sectionId={props.sectionId}
          choices={props.choices}
          first={props.first}
          last={props.last}
          onMove={props.onMove}
          onClose={() => setMenuAt(null)}
        />
      )}
      {excerpt && (
        <p className="card-excerpt" dir="auto" onClick={props.onSelect}>
          {excerpt}
        </p>
      )}
      {(task.dueDate || files.length > 1 || (sub && sub.total > 0) || task.source === 'email') && (
        <div className="card-foot" onClick={props.onSelect}>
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
          <span className="card-meta">
            {sub && sub.total > 0 && (
              <span className={`meta ${sub.done === sub.total ? 'complete' : ''}`} title={`${sub.done} of ${sub.total} steps done`}>
                <CheckIcon />
                {sub.done}/{sub.total}
              </span>
            )}
            {files.length > 1 && (
              <span className="meta" title={`${files.length} files`}>
                <Icon name="clip" size={12} />
                {files.length}
              </span>
            )}
            {task.source === 'email' && (
              <span className="meta" title="From email">
                <Icon name="mail" size={12} />
              </span>
            )}
          </span>
          {sub && sub.done > 0 && sub.done < sub.total && (
            <span className="card-progress" aria-hidden="true">
              <span style={{ width: `${(sub.done / sub.total) * 100}%` }} />
            </span>
          )}
        </div>
      )}
    </li>
  );
}

/** Plain text of a card's notes, for a two-line preview. */
function notesExcerpt(html?: string | null) {
  if (!html) return '';
  const text = new DOMParser().parseFromString(html, 'text/html').body.textContent ?? '';
  return text.replace(/\s+/g, ' ').trim().slice(0, 220);
}

const TONES = ['#8a94a6', '#e0a526', '#3b82f6', '#8b5cf6', '#ec6a5e', '#14b8a6'];
/** A column's colour: its own, else from its name when that says what it is, else by place. */
function columnTone(section: Section, index: number) {
  if (section.color) return section.color;
  const t = section.title.toLowerCase();
  if (/done|finish|complete|closed|shipped|סיים|בוצע/.test(t)) return '#2f9e62';
  if (/doing|progress|active|wip|working|בתהליך/.test(t)) return '#3b82f6';
  if (/review|test|qa|check|wait|block/.test(t)) return '#8b5cf6';
  if (/to ?do|backlog|idea|later|next|לעשות/.test(t)) return '#8a94a6';
  return TONES[index % TONES.length];
}

interface ListTag {
  title: string;
  color: string;
}

interface ColumnChoice {
  id: string;
  title: string;
  tone: string;
}

/**
 * A card's quick actions: set or clear its due date and move it to another
 * column, without opening it. Drawn on top of the page (cards and columns clip
 * what overflows them) and kept inside the window.
 */
function CardMenu(props: {
  task: Task;
  at: DOMRect;
  anchor: React.RefObject<HTMLButtonElement | null>;
  sectionId: string;
  choices: ColumnChoice[];
  first: boolean;
  last: boolean;
  onMove: (sectionId: string, where: 'top' | 'bottom') => void;
  onClose: () => void;
}) {
  const { task, at, onClose } = props;
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: at.right, top: at.bottom + 4, ready: false });
  const t = today();

  useLayoutEffect(() => {
    const el = ref.current!;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const left = Math.max(8, Math.min(at.right - w, window.innerWidth - w - 8));
    const below = at.bottom + 4;
    const top = below + h > window.innerHeight - 8 ? Math.max(8, at.top - h - 4) : below;
    setPos({ left, top, ready: true });
    el.querySelector<HTMLElement>('button')?.focus({ preventScroll: true });
  }, [at]);

  useEffect(() => {
    const away = (e: PointerEvent) => {
      const target = e.target as Node;
      if (ref.current?.contains(target) || props.anchor.current?.contains(target)) return;
      onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
        props.anchor.current?.focus();
      }
    };
    // The board scrolling under it would leave the menu pointing at nothing.
    // A scroll that only settles (e.g. the one that brought the card into view)
    // fires after the menu opens: close only once the button has really moved.
    const scrolled = (e: Event) => {
      if (ref.current?.contains(e.target as Node)) return;
      const now = props.anchor.current?.getBoundingClientRect();
      if (!now || Math.abs(now.top - at.top) > 4 || Math.abs(now.left - at.left) > 4) onClose();
    };
    document.addEventListener('pointerdown', away, true);
    document.addEventListener('keydown', key, true);
    window.addEventListener('scroll', scrolled, true);
    window.addEventListener('resize', onClose);
    return () => {
      document.removeEventListener('pointerdown', away, true);
      document.removeEventListener('keydown', key, true);
      window.removeEventListener('scroll', scrolled, true);
      window.removeEventListener('resize', onClose);
    };
  }, [onClose, props.anchor, at]);

  const setDue = (dueDate: string | null) => {
    void updateTask(task.id, dueDate ? { dueDate } : { dueDate: null, dueTime: null });
    onClose();
  };
  const quick = [
    { label: 'Today', date: t },
    { label: 'Tomorrow', date: addDays(t, 1) },
    { label: 'Next week', date: addDays(t, 7) },
  ];

  return createPortal(
    <div
      className="menu card-menu"
      role="menu"
      aria-label={`Actions for ${task.title || 'card'}`}
      ref={ref}
      style={{ left: pos.left, top: pos.top, visibility: pos.ready ? 'visible' : 'hidden' }}
      // Portals pass events up the React tree: keep presses here from picking up the card.
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="menu-label">Due date</div>
      <div className="due-quick">
        {quick.map((q) => (
          <button
            key={q.label}
            role="menuitemradio"
            aria-checked={task.dueDate === q.date}
            className={`pill ${task.dueDate === q.date ? 'on' : ''}`}
            onClick={() => setDue(q.date)}
          >
            {q.label}
          </button>
        ))}
      </div>
      <label className="due-pick">
        <input
          type="date"
          aria-label="Pick a due date"
          value={task.dueDate ?? ''}
          onChange={(e) => e.target.value && setDue(e.target.value)}
        />
      </label>
      {task.dueDate && (
        <button role="menuitem" className="danger" onClick={() => setDue(null)}>
          Remove due date
        </button>
      )}
      {props.choices.length > 1 && <div className="menu-label">Move to</div>}
      {props.choices.length > 1 &&
        props.choices.map((c) => (
          <button
            key={c.id}
            role="menuitem"
            className="move-to"
            disabled={c.id === props.sectionId}
            style={{ '--col': c.tone } as React.CSSProperties}
            onClick={() => {
              props.onMove(c.id, 'bottom');
              onClose();
            }}
          >
            <span className="column-dot" aria-hidden="true" />
            <span className="move-title" dir="auto">{c.title}</span>
            {c.id === props.sectionId && <span className="move-here">here</span>}
          </button>
        ))}
      {!(props.first && props.last) && <div className="menu-sep" />}
      {!props.first && (
        <button role="menuitem" onClick={() => (props.onMove(props.sectionId, 'top'), onClose())}>
          Move to top
        </button>
      )}
      {!props.last && (
        <button role="menuitem" onClick={() => (props.onMove(props.sectionId, 'bottom'), onClose())}>
          Move to bottom
        </button>
      )}
    </div>,
    document.body,
  );
}

/** The column's card limit, typed into its menu. Clicks inside keep the menu open. */
function WipLimitField({ section }: { section: Section }) {
  const [value, setValue] = useState(section.wipLimit ? String(section.wipLimit) : '');
  // Saved as it is typed: the menu may close (and drop this field) without a blur.
  const save = (v: string) => {
    const n = Math.min(999, Math.max(0, Math.floor(Number(v) || 0)));
    if (n !== (section.wipLimit ?? 0)) void updateSection(section.id, { wipLimit: n || null });
  };
  return (
    <label className="wip-field" onClick={(e) => e.stopPropagation()}>
      <span>Card limit</span>
      <input
        type="number"
        inputMode="numeric"
        min={0}
        max={999}
        placeholder="None"
        aria-label="Most open cards in this column"
        value={value}
        onChange={(e) => {
          setValue(e.target.value);
          save(e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        }}
      />
    </label>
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

function AddCard(props: {
  listId: string;
  sectionId: string;
  lastPosition?: number;
  /** Add above the first card instead of after the last. */
  top?: boolean;
  firstPosition?: number;
  onDone: () => void;
}) {
  const [text, setText] = useState('');
  const position = useRef(props.lastPosition);
  const added = useRef<number | undefined>(undefined);
  const firstPosition = useRef(props.firstPosition); // the first card when the form opened
  const submit = async () => {
    if (!text.trim()) return;
    const p = parseQuickAdd(text);
    setText(''); // clear first, so fast typing goes into the next card
    if (props.top) {
      // Each new card goes under the one added before it, all above the old first card.
      added.current = between(added.current, firstPosition.current);
      position.current = added.current;
    } else {
      position.current = position.current === undefined ? 0 : position.current + 1;
    }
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
    <div className={`add-card-form ${props.top ? 'top' : ''}`}>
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
