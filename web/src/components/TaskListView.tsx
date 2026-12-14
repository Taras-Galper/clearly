import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, type List, type Task } from '../db';
import type { ViewInfo } from '../App';
import { archiveCompleted, createTask, deleteList, deleteTask, setListView, updateList } from '../model';
import { BoardView } from './BoardView';
import { parseQuickAdd } from '../quickadd';
import { formatDue, fromISODate, today } from '../dates';
import { Icon } from './Icon';
import { TaskRow, type RowExtras } from './TaskRow';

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
  const isList = info.id.startsWith('list:');
  const isArchive = info.id === 'archive' && !query;
  const searching = !!query.trim();

  const attachments = useLiveQuery(() => db.attachments.filter((a) => !a.deleted).toArray(), []) ?? [];
  const extras = useMemo(() => {
    const m = new Map<string, RowExtras>();
    const get = (id: string) => {
      if (!m.has(id)) m.set(id, { subtasks: { done: 0, total: 0 }, attachments: 0 });
      return m.get(id)!;
    };
    for (const t of allTasks) {
      if (t.deleted || !t.parentId) continue;
      const e = get(t.parentId);
      e.subtasks.total++;
      if (t.done) e.subtasks.done++;
    }
    for (const a of attachments) get(a.taskId).attachments++;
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
      extras={extras.m.get(t.id) ?? { subtasks: { done: 0, total: 0 }, attachments: 0 }}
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
  const board = !!list && list.view === 'board' && !searching;

  return (
    <main className={`main ${board ? 'is-board' : ''}`}>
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
          <h1 dir="auto" onDoubleClick={() => list && setRenaming(true)}>
            {searching ? 'Search' : info.title}
          </h1>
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
            <button className="icon-btn" title="Rename list" aria-label="Rename list" onClick={() => setRenaming(true)}>
              <Icon name="more" />
            </button>
            <button
              className="icon-btn danger"
              title="Delete list"
              aria-label="Delete list"
              onClick={async () => {
                const n = tasks.length;
                if (confirm(`Delete "${list.title}"${n ? ` and its ${n} task${n > 1 ? 's' : ''}` : ''}?`)) {
                  await deleteList(list.id);
                  onDeletedList();
                }
              }}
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

      {board && list ? (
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

function Empty({ view, searching }: { view: string; searching: boolean }) {
  const text = searching
    ? 'Nothing matches that search.'
    : view === 'today'
      ? 'Nothing due today. Enjoy it.'
      : view === 'upcoming'
        ? 'Nothing scheduled for the next 30 days.'
        : view === 'starred'
          ? 'Star a task to see it here.'
          : view === 'archive'
            ? 'Finished tasks move here a day after you complete them.'
            : 'No tasks yet. Type one above and press Enter.';
  return <p className="empty">{text}</p>;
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
      {parsed && (parsed.dueDate || parsed.starred || target) && (
        <div className="quick-preview" aria-live="polite">
          {parsed.dueDate && <span className="chip due">{formatDue(parsed.dueDate, parsed.dueTime)}</span>}
          {target && <span className="chip list-chip">{target.title}</span>}
          {parsed.starred && <span className="chip star-chip">★</span>}
        </div>
      )}
    </div>
  );
}
