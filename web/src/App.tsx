import { useEffect, useMemo, useState } from 'react';
import { flushSync } from 'react-dom';
import { smoothly } from './celebrate';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, INBOX, type List, type Task } from './db';
import { tasksForView, type ViewId } from './model';
import { Sidebar } from './components/Sidebar';
import { TaskListView } from './components/TaskListView';
import { TaskDetail } from './components/TaskDetail';
import { Viewer } from './components/Preview';
import { AccountPanel } from './components/AccountPanel';

export interface ViewInfo {
  id: ViewId;
  title: string;
  icon: string;
  /** Where quick-add puts new tasks in this view, and with what defaults. */
  addTo: { listId: string; dueToday?: boolean; starred?: boolean } | null;
}

export function viewInfo(view: ViewId, lists: List[]): ViewInfo {
  switch (view) {
    case 'inbox':
      return { id: view, title: 'Inbox', icon: 'inbox', addTo: { listId: INBOX } };
    case 'today':
      return { id: view, title: 'Today', icon: 'today', addTo: { listId: INBOX, dueToday: true } };
    case 'upcoming':
      return { id: view, title: 'Upcoming', icon: 'upcoming', addTo: { listId: INBOX } };
    case 'starred':
      return { id: view, title: 'Starred', icon: 'star', addTo: { listId: INBOX, starred: true } };
    case 'boards':
      return { id: view, title: 'All boards', icon: 'board', addTo: null };
    case 'archive':
      return { id: view, title: 'Archive', icon: 'archive', addTo: null };
    default: {
      const list = lists.find((l) => l.id === view.slice(5));
      return { id: view, title: list?.title ?? 'List', icon: 'list', addTo: { listId: view.slice(5) } };
    }
  }
}

export function App() {
  const lists = useLiveQuery(() => db.lists.filter((l) => !l.deleted).sortBy('position'), []) ?? [];
  const allTasks = useLiveQuery(() => db.tasks.toArray(), []) ?? [];
  const [view, setView] = useState<ViewId>(() => (localStorage.getItem('clearly.view') as ViewId) || 'inbox');
  // A tapped notification opens its task: ?task=ID on a fresh start, or a
  // message from the service worker when Clearly is already open.
  const [selected, setSelected] = useState<string | null>(() => new URLSearchParams(location.search).get('task'));
  useEffect(() => {
    if (new URLSearchParams(location.search).has('task')) history.replaceState(null, '', location.pathname);
    const onMessage = (e: MessageEvent) => {
      if (e.data?.type === 'clearly:open-task' && typeof e.data.taskId === 'string') setSelected(e.data.taskId);
    };
    navigator.serviceWorker?.addEventListener('message', onMessage);
    return () => navigator.serviceWorker?.removeEventListener('message', onMessage);
  }, []);
  const [query, setQuery] = useState('');
  const [accountOpen, setAccountOpen] = useState(false);
  const [navOpen, setNavOpen] = useState(false);

  // A list that was deleted (here or on another device) falls back to the Inbox.
  useEffect(() => {
    if (view.startsWith('list:') && lists.length && !lists.some((l) => `list:${l.id}` === view)) setView('inbox');
  }, [lists, view]);
  useEffect(() => localStorage.setItem('clearly.view', view), [view]);

  const info = viewInfo(view, lists);
  const tasks: Task[] = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return tasksForView(view, allTasks);
    // Search covers every list and the archive: titles, notes and subtasks.
    const parentsOfMatches = new Set(
      allTasks.filter((t) => !t.deleted && t.parentId && t.title.toLowerCase().includes(q)).map((t) => t.parentId),
    );
    return allTasks
      .filter(
        (t) =>
          !t.deleted &&
          !t.parentId &&
          (t.title.toLowerCase().includes(q) ||
            t.notes.replace(/<[^>]+>/g, ' ').toLowerCase().includes(q) ||
            parentsOfMatches.has(t.id)),
      )
      .sort((a, b) => Number(a.done) - Number(b.done) || b.clientMtime - a.clientMtime);
  }, [view, allTasks, query]);

  const selectedTask = allTasks.find((t) => t.id === selected && !t.deleted) ?? null;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      const typing = target.closest('input, textarea, [contenteditable="true"], select');
      if (e.key === 'Escape') {
        if (accountOpen) setAccountOpen(false);
        else if (selected) setSelected(null);
        else if (query) setQuery('');
        (document.activeElement as HTMLElement | null)?.blur?.();
        return;
      }
      if (typing || e.metaKey || e.ctrlKey || e.altKey) {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
          e.preventDefault();
          document.getElementById('search')?.focus();
        }
        return;
      }
      if (e.key === 'n') {
        e.preventDefault();
        document.getElementById('quick-add')?.focus();
      } else if (e.key === '/') {
        e.preventDefault();
        document.getElementById('search')?.focus();
      } else if (/^[1-6]$/.test(e.key)) {
        setView((['inbox', 'today', 'upcoming', 'starred', 'boards', 'archive'] as ViewId[])[Number(e.key) - 1]);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [accountOpen, selected, query]);

  const choose = (v: ViewId) => {
    const go = () =>
      flushSync(() => {
        setView(v);
        setQuery('');
        setNavOpen(false);
      });
    if (v === view) go();
    else smoothly(go);
  };

  return (
    <div className={`app ${selectedTask ? 'has-detail' : ''} ${navOpen ? 'nav-open' : ''}`}>
      <Sidebar
        lists={lists}
        tasks={allTasks}
        view={view}
        onSelect={choose}
        onAccount={() => {
          setAccountOpen(true);
          setNavOpen(false);
        }}
      />
      <div className="scrim" onClick={() => setNavOpen(false)} />
      <TaskListView
        info={info}
        lists={lists}
        tasks={tasks}
        allTasks={allTasks}
        query={query}
        onQuery={setQuery}
        selected={selected}
        onSelect={setSelected}
        onMenu={() => setNavOpen(true)}
        onDeletedList={() => choose('inbox')}
      />
      {selectedTask && (
        <TaskDetail
          key={selectedTask.id}
          task={selectedTask}
          lists={lists}
          allTasks={allTasks}
          onClose={() => setSelected(null)}
        />
      )}
      {accountOpen && <AccountPanel onClose={() => setAccountOpen(false)} />}
      <Viewer />
    </div>
  );
}
