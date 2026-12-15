import { useMemo, useState } from 'react';
import { orderForPreview } from '../previews';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, type List, type Task } from '../db';
import type { ViewInfo } from '../App';
import { archiveCompleted, createTask, deleteList, deleteTask, LIST_COLORS, listColor, setListView, updateList } from '../model';
import { AllBoardView, BoardView, Menu } from './BoardView';
import { parseQuickAdd } from '../quickadd';
import { repeatLabel } from '../repeat';
import { formatDue, fromISODate, today } from '../dates';
import { Icon } from './Icon';
import { TaskRow, type RowExtras } from './TaskRow';

const NO_EXTRAS: RowExtras = { subtasks: { done: 0, total: 0 }, attachments: 0, files: [] };

export function TaskListView(props: {
  info: ViewInfo;
  lists: List[];
  tasks: Task[];
  allTasks: Task[];
  query: string;
  onQuery: (q: string) => void;
  selected: string | null;
  onSelect: (id: string | null) => void;
  onMenu: () => void;
  onDeletedList: () => void;
}) {
  const { info, lists, tasks, allTasks, query, onQuery, selected, onSelect, onMenu, onDeletedList } = props;
  const [showDone, setShowDone] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [menu, setMenu] = useState(false);
  const isList = info.id.startsWith('list:');
  const isArchive = info.id === 'archive' && !query;
  const searching = !!query.trim();

  const attachments = useLiveQuery(() => db.attachments.filter((a) => !a.deleted).toArray(), []) ?? [];
  const extras = useMemo(() => {
    const m = new Map<string, RowExtras>();
    const get = (id: string) => {
      if (!m.has(id)) m.set(id, { subtasks: { done: 0, total: 0 }, attachments: 0, files: [] });
      return m.get(id)!;
    };
    for (const t of allTasks) {
      if (t.deleted || !t.parentId) continue;
      const e = get(t.parentId);
      e.subtasks.total++;
      if (t.done) e.subtasks.done++;
    }
    for (const a of attachments) {
      const e = get(a.taskId);
      e.attachments++;
      e.files.push(a);
    }
    for (const e of m.values()) e.files = orderForPreview(e.files);
    return { m };
  }, [allTasks, attachments]);

  const open = tasks.filter((t) => !t.done || isArchive);
  const done = isArchive ? [] : tasks.filter((t) => t.done);

  const row = (t: Task, archived = false) => (
    <TaskRow
      key={t.id}
      task={t}
      lists={lists}
      showList={(!isList && info.id !== 'inbox') || searching}
      archived={archived || (searching && !!t.archivedAt)}
      extras={extras.m.get(t.id) ?? NO_EXTRAS}
      selected={selected === t.id}
      onSelect={() => onSelect(t.id)}
    />
  );

  // Upcoming is grouped by day.
  const groups = useMemo(() => {
    if (info.id !== 'upcoming' || searching) return null;
    const out: { label: string; items: Task[] }[] = [];
    for (const t of open) {
      const label = formatDue(t.dueDate) + (t.dueDate ? ` · ${fromISODate(t.dueDate).toLocaleDateString(undefined, { month: 'long', day: 'numeric' })}` : '');
      if (!out.length || out[out.length - 1].label !== label) out.push({ label, items: [] });
      out[out.length - 1].items.push(t);
    }
    return out;
  }, [info.id, open, searching]);

  const list = isList ? lists.find((l) => `list:${l.id}` === info.id) : undefined;
  const allBoards = info.id === 'boards' && !searching;
  const board = (!!list && list.view === 'board' && !searching) || allBoards;
  const accent = list ? listColor(list) : VIEW_COLORS[info.id];
  const openCount = tasks.filter((t) => !t.done && !t.archivedAt).length;
  const subtitle = searching
    ? `${tasks.length} result${tasks.length === 1 ? '' : 's'}`
    : info.id === 'today'
      ? new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })
      : info.id === 'archive'
        ? `${tasks.length} finished task${tasks.length === 1 ? '' : 's'}`
        : openCount
          ? `${openCount} to do`
          : 'All clear';

  const removeList = async () => {
    if (!list) return;
    const n = tasks.length;
    if (confirm(`Delete "${list.title}"${n ? ` and its ${n} task${n > 1 ? 's' : ''}` : ''}?`)) {
      await deleteList(list.id);
      onDeletedList();
    }
  };

  return (
    <main
      className={`main ${board ? 'is-board' : ''}`}
      style={accent ? ({ '--list': accent } as React.CSSProperties) : undefined}
    >
      <header className="main-head">
        <button className="icon-btn menu-btn" aria-label="Open lists" onClick={onMenu}>
          <Icon name="menu" />
        </button>
        {renaming && list ? (
          <input
            className="title-input"
            autoFocus
            defaultValue={list.title}
            dir="auto"
            onBlur={(e) => {
              if (e.target.value.trim()) void updateList(list.id, { title: e.target.value.trim() });
              setRenaming(false);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
              if (e.key === 'Escape') setRenaming(false);
            }}
          />
        ) : (
          <div className="head-title">
            {info.id === 'today' && !searching && <span className="eyebrow">{greeting()}</span>}
            <h1 dir="auto" onDoubleClick={() => list && setRenaming(true)}>
              {list && !searching && <span className="title-dot" aria-hidden="true" />}
              <span className="ellipsis">{searching ? 'Search' : info.title}</span>
            </h1>
            <span className="subtitle" key={subtitle}>{subtitle}</span>
          </div>
        )}
        {list && !searching && (
          <div className="seg view-switch" role="tablist" aria-label="Show as">
            <button role="tab" aria-label="List" aria-selected={!board} className={!board ? 'on' : ''} onClick={() => setListView(list.id, 'list')}>
              <Icon name="list" size={15} /> <span className="label">List</span>
            </button>
            <button role="tab" aria-label="Board" aria-selected={board} className={board ? 'on' : ''} onClick={() => setListView(list.id, 'board')}>
              <Icon name="board" size={15} /> <span className="label">Board</span>
            </button>
          </div>
        )}
        {list && !searching && (
          <div className="head-actions">
            <div className="menu-anchor">
              <button className="icon-btn" title="List options" aria-label="List options" aria-haspopup="menu" onClick={() => setMenu(!menu)}>
                <Icon name="more" />
              </button>
              {menu && (
                <Menu onClose={() => setMenu(false)}>
                  <button onClick={() => setRenaming(true)}>Rename</button>
                  <div className="swatches" role="group" aria-label="List colour">
                    {LIST_COLORS.map((c) => (
                      <button
                        key={c}
                        className={`swatch ${listColor(list) === c ? 'on' : ''}`}
                        style={{ background: c }}
                        aria-label={`Colour ${c}`}
                        aria-pressed={listColor(list) === c}
                        onClick={() => updateList(list.id, { color: c })}
                      />
                    ))}
                  </div>
                  <button className="danger" onClick={removeList}>
                    Delete list
                  </button>
                </Menu>
              )}
            </div>
            <button
              className="icon-btn danger"
              title="Delete list"
              aria-label="Delete list"
              onClick={removeList}
            >
              <Icon name="trash" />
            </button>
          </div>
        )}
        <label className="search">
          <Icon name="search" size={16} />
          <input
            id="search"
            type="search"
            placeholder="Search all tasks"
            value={query}
            onChange={(e) => onQuery(e.target.value)}
            dir="auto"
          />
        </label>
      </header>

      {allBoards ? (
        <AllBoardView lists={lists} tasks={tasks} allTasks={allTasks} selected={selected} onSelect={(id) => onSelect(id)} />
      ) : board && list ? (
        <BoardView list={list} tasks={tasks} allTasks={allTasks} selected={selected} onSelect={(id) => onSelect(id)} />
      ) : (
        <>
      {info.addTo && !searching && <QuickAdd info={info} lists={lists} />}

      <div className="task-scroll">
        {groups ? (
          groups.map((g) => (
            <section key={g.label}>
              <h2 className="group-label">{g.label}</h2>
              <ul className="tasks">{g.items.map((t) => row(t))}</ul>
            </section>
          ))
        ) : (
          <ul className="tasks">{open.map((t) => row(t, isArchive))}</ul>
        )}

        {!open.length && !done.length && <Empty view={info.id} searching={searching} />}

        {done.length > 0 && (
          <section className="completed">
            <div className="completed-head">
              <button className="link-btn" onClick={() => setShowDone(!showDone)}>
                {showDone ? 'Hide' : 'Show'} completed ({done.length})
              </button>
              {!searching && (
                <button
                  className="link-btn"
                  onClick={() => archiveCompleted(isList ? info.id.slice(5) : undefined)}
                  title="Move finished tasks to the archive"
                >
                  <Icon name="archive" size={14} /> Archive completed
                </button>
              )}
            </div>
            {showDone && <ul className="tasks">{done.map((t) => row(t))}</ul>}
          </section>
        )}

        {isArchive && open.length > 0 && (
          <div className="archive-foot">
            <button
              className="link-btn danger"
              onClick={async () => {
                if (confirm(`Permanently delete all ${open.length} archived tasks on every device?`)) {
                  for (const t of open) await deleteTask(t.id);
                }
              }}
            >
              Empty archive
            </button>
          </div>
        )}
      </div>
        </>
      )}
    </main>
  );
}

const VIEW_COLORS: Record<string, string> = {
  inbox: '#0f9b8e',
  today: '#f0803c',
  upcoming: '#3b82f6',
  starred: '#d4a72c',
  boards: '#8b5cf6',
  archive: '#64748b',
};

function greeting() {
  const h = new Date().getHours();
  return h < 5 ? 'Up late' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
}

const EMPTY: Record<string, { title: string; text: string }> = {
  search: { title: 'Nothing found', text: 'Try fewer words, or search the notes and steps too: they are included.' },
  today: { title: 'Nothing due today', text: 'Enjoy it, or pull something forward from Upcoming.' },
  upcoming: { title: 'A clear horizon', text: 'Nothing scheduled for the next 30 days.' },
  starred: { title: 'No stars yet', text: 'Star a task to keep it close. Type ! when adding one.' },
  archive: { title: 'The archive is empty', text: 'Finished tasks move here a day after you complete them.' },
  inbox: { title: 'Inbox zero', text: 'Type a task above and press Enter. Try "Send photos to Dana tomorrow 9am".' },
  list: { title: 'A fresh list', text: 'Add the first task above. Drop photos, PDFs and drawings on it in the task details.' },
};

function Empty({ view, searching }: { view: string; searching: boolean }) {
  const key = searching ? 'search' : view.startsWith('list:') ? 'list' : view;
  const e = EMPTY[key] ?? EMPTY.list;
  return (
    <div className={`empty empty-${key}`}>
      <EmptyArt kind={key} />
      <h2>{e.title}</h2>
      <p>{e.text}</p>
    </div>
  );
}

/** Small line illustrations for empty views, drawn in the view's colour. */
function EmptyArt({ kind }: { kind: string }) {
  const common = { fill: 'none', stroke: 'currentColor', strokeWidth: 2.2, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };
  return (
    <svg className="empty-art" viewBox="0 0 120 96" width="120" height="96" aria-hidden="true">
      <ellipse cx="60" cy="86" rx="38" ry="5" className="empty-shadow" />
      {kind === 'today' ? (
        <g {...common}>
          <circle cx="60" cy="42" r="16" className="fill-soft" />
          {[0, 45, 90, 135, 180, 225, 270, 315].map((a) => (
            <path key={a} d={`M${60 + 24 * Math.cos((a * Math.PI) / 180)} ${42 + 24 * Math.sin((a * Math.PI) / 180)}l${6 * Math.cos((a * Math.PI) / 180)} ${6 * Math.sin((a * Math.PI) / 180)}`} />
          ))}
        </g>
      ) : kind === 'starred' ? (
        <g {...common}>
          <path className="fill-soft" d="M60 16l9 18 20 3-14.5 14 3.5 20L60 61.5 42 71l3.5-20L31 37l20-3z" />
          <path d="M92 18l2 4M98 28h4M26 22l-3 3" />
        </g>
      ) : kind === 'search' ? (
        <g {...common}>
          <circle cx="54" cy="42" r="20" className="fill-soft" />
          <path d="M69 57l16 16M47 36c2-3 5-4 8-4" />
        </g>
      ) : kind === 'archive' ? (
        <g {...common}>
          <rect x="30" y="24" width="60" height="14" rx="4" className="fill-soft" />
          <path d="M35 38v32a4 4 0 0 0 4 4h42a4 4 0 0 0 4-4V38M52 50h16" />
        </g>
      ) : kind === 'upcoming' ? (
        <g {...common}>
          <rect x="30" y="22" width="60" height="54" rx="8" className="fill-soft" />
          <path d="M30 38h60M45 16v12M75 16v12M44 52h8M58 52h8M72 52h4M44 63h8" />
        </g>
      ) : (
        <g {...common}>
          <rect x="34" y="18" width="52" height="60" rx="8" className="fill-soft" />
          <path d="M45 36l4 4 8-8M62 36h14M45 52l4 4 8-8M62 52h14M46 68h30" />
          <path d="M92 20l3 3M98 32h4M24 30l-3-2" />
        </g>
      )}
    </svg>
  );
}

function QuickAdd({ info, lists }: { info: ViewInfo; lists: List[] }) {
  const [text, setText] = useState('');
  const parsed = text.trim() ? parseQuickAdd(text) : null;
  const target = parsed?.listName
    ? lists.find((l) => l.title.toLowerCase() === parsed.listName!.toLowerCase())
    : undefined;

  const submit = async () => {
    if (!parsed || !info.addTo) return;
    setText(''); // clear first, so fast typing goes into the next task
    const t = today();
    await createTask({
      title: parsed.listName && !target ? `${parsed.title} #${parsed.listName}` : parsed.title,
      listId: target?.id ?? info.addTo.listId,
      dueDate: parsed.dueDate ?? (info.addTo.dueToday ? t : null),
      dueTime: parsed.dueTime,
      repeat: parsed.repeat,
      starred: parsed.starred || !!info.addTo.starred,
    });
  };

  return (
    <div className="quick-add">
      <Icon name="plus" />
      <input
        id="quick-add"
        placeholder={`Add a task to ${info.title}  —  try "Call Dana fri 3pm #Work !"`}
        value={text}
        dir="auto"
        autoComplete="off"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) void submit();
        }}
      />
      {parsed && (parsed.dueDate || parsed.starred || target || parsed.repeat) && (
        <div className="quick-preview" aria-live="polite">
          {parsed.dueDate && <span className="chip due">{formatDue(parsed.dueDate, parsed.dueTime)}</span>}
          {parsed.repeat && <span className="chip repeat-chip">↻ {repeatLabel(parsed.repeat)}</span>}
          {target && <span className="chip list-chip">{target.title}</span>}
          {parsed.starred && <span className="chip star-chip">★</span>}
        </div>
      )}
    </div>
  );
}
