import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db';
import { AUTO_ARCHIVE_KEY, autoArchive } from '../model';
import {
  checkServer,
  inboxAddress,
  newInboxCode,
  register,
  setServerUrl,
  signIn,
  signOut,
  syncNow,
  useSync,
} from '../sync';
import { Icon } from './Icon';
import { ComputersSettings } from './Computers';
import { NotificationsSetting } from './Notifications';
import { TelegramSettings } from './Telegram';
import { DevicesSettings } from './Security';
import { BUILT_AT, checkForUpdate } from '../update';

type InstallPrompt = Event & { prompt: () => Promise<void> };
let deferredInstall: InstallPrompt | null = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstall = e as InstallPrompt;
});

export function AccountPanel({ onClose }: { onClose: () => void }) {
  const sync = useSync();
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-label="Account and settings">
        <header className="modal-head">
          <h2>{sync.session ? 'Account' : 'Sync your lists'}</h2>
          <button className="icon-btn" aria-label="Close" onClick={onClose}>
            <Icon name="close" />
          </button>
        </header>
        {sync.session ? <SignedIn /> : <SignInForm />}
        <ArchiveSetting />
        <InstallApp />
        <AppVersion />
      </div>
    </div>
  );
}

function SignInForm() {
  const sync = useSync();
  const [mode, setMode] = useState<'in' | 'up'>('in');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(sync.message);
  const [server, setServer] = useState(sync.serverUrl);
  const [serverNote, setServerNote] = useState('');
  const localCount = useLiveQuery(() => db.tasks.filter((t) => !t.deleted).count(), []) ?? 0;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      if (server !== sync.serverUrl) setServerUrl(server);
      if (mode === 'in') await signIn(email, password);
      else await register(email, password, name);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const test = async () => {
    setServerUrl(server);
    setServerNote('Checking…');
    try {
      const h = await checkServer();
      setServerNote(h.ok ? 'Server is reachable.' : 'Unexpected answer.');
    } catch (e) {
      setServerNote((e as Error).message);
    }
  };

  return (
    <form className="form" onSubmit={submit}>
      <p className="muted-text">
        Sign in to keep your lists in sync on every device.
        {localCount > 0 && ` Your ${localCount} task${localCount > 1 ? 's' : ''} on this device will be added to the account.`}
      </p>
      <div className="seg" role="tablist">
        <button type="button" role="tab" aria-selected={mode === 'in'} className={mode === 'in' ? 'on' : ''} onClick={() => setMode('in')}>
          Sign in
        </button>
        <button type="button" role="tab" aria-selected={mode === 'up'} className={mode === 'up' ? 'on' : ''} onClick={() => setMode('up')}>
          Create account
        </button>
      </div>
      {mode === 'up' && (
        <label>
          Name
          <input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />
        </label>
      )}
      <label>
        Email
        <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" />
      </label>
      <label>
        Password
        <input
          type="password"
          required
          minLength={8}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete={mode === 'in' ? 'current-password' : 'new-password'}
        />
      </label>
      {error && <p className="error">{error}</p>}
      <button className="primary" disabled={busy}>
        {busy ? 'One moment…' : mode === 'in' ? 'Sign in' : 'Create account'}
      </button>
      <details className="advanced">
        <summary>Server</summary>
        <label>
          Server address
          <input value={server} onChange={(e) => setServer(e.target.value)} placeholder="https://api.example.com" />
        </label>
        <button type="button" className="secondary" onClick={test}>
          Test connection
        </button>
        {serverNote && <p className="muted-text">{serverNote}</p>}
      </details>
    </form>
  );
}

function SignedIn() {
  const sync = useSync();
  const address = inboxAddress();
  const [copied, setCopied] = useState(false);
  const user = sync.session!.user;

  return (
    <div className="form">
      <div className="account-row">
        <div>
          <strong>{user.name || user.email}</strong>
          {user.name && <div className="muted-text">{user.email}</div>}
          <div className={`sync-status ${sync.status}`}>
            {sync.status === 'synced' && sync.lastSync
              ? `Synced ${new Date(sync.lastSync).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
              : sync.status === 'syncing'
                ? 'Syncing…'
                : sync.message || sync.status}
          </div>
        </div>
        <button className="secondary" onClick={() => syncNow()}>
          Sync now
        </button>
      </div>

      <NotificationsSetting />

      <section className="email-task">
        <h3>
          <Icon name="mail" size={16} /> Email to task
        </h3>
        {address ? (
          <>
            <p className="muted-text">Forward any email to this private address and it becomes a task in your Inbox, with its files attached.</p>
            <div className="copy-row">
              <code dir="ltr">{address}</code>
              <button
                className="secondary"
                onClick={async () => {
                  await navigator.clipboard.writeText(address);
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1500);
                }}
              >
                {copied ? 'Copied' : 'Copy'}
              </button>
            </div>
            <details>
              <summary>Set it up in Gmail or Outlook</summary>
              <p>
                <strong>Any app:</strong> use Forward and send the email to the address above.
              </p>
              <p>
                <strong>Gmail, automatically:</strong> Settings → See all settings → Forwarding and POP/IMAP → Add a
                forwarding address (paste the address above; Gmail sends a confirmation code, which arrives as a task
                in your Inbox). Then create a filter (e.g. emails you label “todo”) with “Forward it to” this address.
              </p>
              <p>
                <strong>Outlook, automatically:</strong> Settings → Mail → Rules → Add new rule → choose a condition →
                “Forward to” this address.
              </p>
            </details>
            <button
              className="link-btn"
              onClick={() => confirm('Make a new address? The current one will stop working.') && newInboxCode()}
            >
              Get a new address
            </button>
          </>
        ) : (
          <p className="muted-text">Email to task is not turned on for this server yet.</p>
        )}
      </section>

      <TelegramSettings />

      <ComputersSettings />

      <DevicesSettings />

      <button
        className="secondary danger"
        onClick={() =>
          confirm('Sign out? Your lists stay in your account but are removed from this device.') && signOut()
        }
      >
        Sign out
      </button>
    </div>
  );
}

function ArchiveSetting() {
  const value = useLiveQuery(async () => (await db.meta.get(AUTO_ARCHIVE_KEY))?.value as number | undefined, []);
  const days = value ?? 1;
  return (
    <div className="form setting">
      <label>
        Move finished tasks to the archive
        <select
          value={days}
          onChange={async (e) => {
            await db.meta.put({ key: AUTO_ARCHIVE_KEY, value: Number(e.target.value) });
            await autoArchive();
          }}
        >
          <option value={0}>Only when I choose</option>
          <option value={1}>After 1 day</option>
          <option value={7}>After 1 week</option>
          <option value={30}>After 30 days</option>
        </select>
      </label>
    </div>
  );
}

function InstallApp() {
  const [available, setAvailable] = useState(!!deferredInstall);
  useEffect(() => {
    const on = () => setAvailable(true);
    window.addEventListener('beforeinstallprompt', on);
    return () => window.removeEventListener('beforeinstallprompt', on);
  }, []);
  if (!available) return null;
  return (
    <div className="form setting">
      <button
        className="secondary"
        onClick={async () => {
          await deferredInstall?.prompt();
          deferredInstall = null;
          setAvailable(false);
        }}
      >
        Install Clearly as an app
      </button>
    </div>
  );
}

/** Which version this is, and a way to fetch a newer one now. */
function AppVersion() {
  const [state, setState] = useState<'' | 'checking' | 'updating' | 'latest' | 'unavailable' | 'offline'>('');
  const built = new Date(BUILT_AT);
  const label = isNaN(built.getTime())
    ? 'development'
    : built.toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const check = async () => {
    if (!navigator.onLine) return setState('offline');
    setState('checking');
    try {
      setState(await checkForUpdate());
    } catch {
      setState('offline');
    }
  };
  const note = {
    '': '',
    checking: 'Checking…',
    updating: 'A new version is on its way — Clearly will reload in a moment.',
    latest: 'You have the latest version.',
    unavailable: 'Updates are not available in this browser.',
    offline: 'You seem to be offline. Try again when connected.',
  }[state];
  return (
    <section className="form setting app-version">
      <p className="muted-text">
        Version from {label}{' '}
        <button className="link-btn" onClick={check} disabled={state === 'checking'}>
          Check for updates
        </button>
      </p>
      {note && <p className="muted-text" role="status">{note}</p>}
    </section>
  );
}
