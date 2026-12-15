import { useRef, useState } from 'react';
import { INBOX, type List, type Task } from '../db';
import { createList, isOpen, listColor, type ViewId } from '../model';
import { today } from '../dates';
import { useSync } from '../sync';
import { Icon } from './Icon';

const SMART: { id: ViewId; title: string; icon: string }[] = [
  { id: 'inbox', title: 'Inbox', icon: 'inbox' },
  { id: 'today', title: 'Today', icon: 'today' },
  { id: 'upcoming', title: 'Upcoming', icon: 'upcoming' },
  { id: 'starred', title: 'Starred', icon: 'star' },
  { id: 'boards', title: 'All boards', icon: 'board' },
];

function counts(tasks: Task[]) {
  const t = today();
  const c = { inbox: 0, today: 0, overdue: 0, starred: 0, lists: new Map<string, number>() };
  for (const x of tasks) {
    if (!isOpen(x) || x.done) continue;
    if (x.listId === INBOX) c.inbox++;
    else c.lists.set(x.listId, (c.lists.get(x.listId) ?? 0) + 1);
    if (x.dueDate && x.dueDate <= t) {
      c.today++;
      if (x.dueDate < t) c.overdue++;
    }
    if (x.starred) c.starred++;
  }
  return c;
}

const STATUS_LABEL = {
  local: 'On this device only',
  syncing: 'Syncing…',
  synced: 'Synced',
  offline: 'Offline — will sync later',
  error: 'Sync problem',
};

export function Sidebar(props: {
  lists: List[];
  tasks: Task[];
  view: ViewId;
  onSelect: (v: ViewId) => void;
  onAccount: () => void;
}) {
  const { lists, tasks, view, onSelect, onAccount } = props;
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const saving = useRef(false);
  const sync = useSync();
  const c = counts(tasks);
  const countFor = (id: ViewId) =>
    id === 'inbox' ? c.inbox : id === 'today' ? c.today : id === 'starred' ? c.starred : 0;

  // Enter and the blur that follows both call this; only the first one saves.
  const add = async () => {
    if (saving.current) return;
    saving.current = true;
    const title = name.trim();
    setName('');
    setAdding(false);
    try {
      if (title) onSelect(`list:${(await createList(title)).id}`);
    } finally {
      saving.current = false;
    }
  };

  return (
    <nav className="sidebar" aria-label="Lists">
      <div className="brand">
        <img src="/icon.svg" alt="" width={26} height={26} />
        <span>Clearly</span>
      </div>

      <ul className="nav">
        {SMART.map((s, i) => (
          <li key={s.id}>
            <button
              className={`nav-item ${view === s.id ? 'active' : ''}`}
              onClick={() => onSelect(s.id)}
              title={`${s.title} (${i + 1})`}
            >
              <Icon name={s.icon} />
              <span className="nav-title">{s.title}</span>
              {countFor(s.id) > 0 && (
                <span className={`count ${s.id === 'today' && c.overdue ? 'overdue' : ''}`}>{countFor(s.id)}</span>
              )}
            </button>
          </li>
        ))}
      </ul>

      <div className="nav-heading">Lists</div>
      <ul className="nav lists">
        {lists.map((l) => (
          <li key={l.id}>
            <button
              className={`nav-item ${view === `list:${l.id}` ? 'active' : ''}`}
              onClick={() => onSelect(`list:${l.id}`)}
            >
              <span className="dot" style={{ background: listColor(l) }} />
              <span className="nav-title" dir="auto">{l.title}</span>
              {(c.lists.get(l.id) ?? 0) > 0 && <span className="count">{c.lists.get(l.id)}</span>}
            </button>
          </li>
        ))}
        <li>
          {adding ? (
            <input
              autoFocus
              className="new-list"
              placeholder="List name"
              value={name}
              dir="auto"
              onChange={(e) => setName(e.target.value)}
              onBlur={add}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void add();
                if (e.key === 'Escape') {
                  setName('');
                  setAdding(false);
                }
              }}
            />
          ) : (
            <button className="nav-item muted" onClick={() => setAdding(true)}>
              <Icon name="plus" />
              <span className="nav-title">New list</span>
            </button>
          )}
        </li>
      </ul>

      <div className="sidebar-foot">
        <button className={`nav-item ${view === 'archive' ? 'active' : ''}`} onClick={() => onSelect('archive')} title="Archive (6)">
          <Icon name="archive" />
          <span className="nav-title">Archive</span>
        </button>
        <button className="nav-item account" onClick={onAccount}>
          <Icon name={sync.session ? 'cloud' : 'user'} />
          <span className="nav-title">
            <span className="ellipsis">{sync.session ? sync.session.user.email : 'Sign in to sync'}</span>
            <small className={`sync-status ${sync.status}`}>{STATUS_LABEL[sync.status]}</small>
          </span>
        </button>
      </div>
    </nav>
  );
}
