import { useCallback, useEffect, useState } from 'react';
import { changePassword, listSessions, signOutOthers, signOutSession, type DeviceSession } from '../sync';
import { deviceName } from '../devicename';
import { Icon } from './Icon';

function when(ms: number) {
  const ago = Date.now() - ms;
  if (ago < 5 * 60_000) return 'active now';
  if (ago < 24 * 3600_000) return `active ${new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
  return `active ${new Date(ms).toLocaleDateString()}`;
}

/** Settings → Devices: who is signed in, and signing them out. */
export function DevicesSettings() {
  const [sessions, setSessions] = useState<DeviceSession[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    listSessions()
      .then(setSessions)
      .catch((e) => setError((e as Error).message));
  }, []);
  useEffect(load, [load]);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
      load();
    }
  };

  const others = (sessions ?? []).filter((s) => !s.current);
  return (
    <section className="email-task devices">
      <h3>
        <Icon name="computer" size={16} /> Signed-in devices
      </h3>
      {sessions === null && !error && <p className="muted-text">Loading…</p>}
      {sessions && (
        <ul className="device-list">
          {sessions.map((s) => (
            <li key={s.id}>
              <span>
                <strong>{deviceName(s.device)}</strong>
                <span className="muted-text"> · {s.current ? 'this device' : when(s.lastUsedAt)}</span>
              </span>
              {!s.current && (
                <button
                  className="link-btn"
                  disabled={busy}
                  onClick={() => confirm(`Sign out ${deviceName(s.device)}?`) && run(() => signOutSession(s.id))}
                >
                  Sign out
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {others.length > 1 && (
        <button
          className="link-btn"
          disabled={busy}
          onClick={() => confirm(`Sign out all ${others.length} other devices?`) && run(signOutOthers)}
        >
          Sign out all other devices
        </button>
      )}
      {error && <p className="error">{error}</p>}
      <PasswordForm onChanged={load} />
    </section>
  );
}

function PasswordForm({ onChanged }: { onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  const [busy, setBusy] = useState(false);

  if (!open) {
    return (
      <>
        {done && <p className="muted-text">{done}</p>}
        <button className="link-btn" onClick={() => (setOpen(true), setDone(''))}>
          Change password
        </button>
      </>
    );
  }
  return (
    <form
      className="form pw-form"
      onSubmit={async (e) => {
        e.preventDefault();
        if (next !== again) return setError('The new passwords don’t match');
        setBusy(true);
        setError('');
        try {
          const r = await changePassword(current, next);
          setDone(
            r.signedOut
              ? `Password changed. ${r.signedOut} other device${r.signedOut === 1 ? ' was' : 's were'} signed out.`
              : 'Password changed.',
          );
          setOpen(false);
          setCurrent('');
          setNext('');
          setAgain('');
          onChanged();
        } catch (err) {
          setError((err as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <label>
        Current password
        <input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required />
      </label>
      <label>
        New password
        <input type="password" autoComplete="new-password" minLength={8} value={next} onChange={(e) => setNext(e.target.value)} required />
      </label>
      <label>
        New password again
        <input type="password" autoComplete="new-password" minLength={8} value={again} onChange={(e) => setAgain(e.target.value)} required />
      </label>
      <p className="muted-text">Other devices are signed out when you change it.</p>
      {error && <p className="error">{error}</p>}
      <div className="row-btns">
        <button className="primary" disabled={busy}>
          Change password
        </button>
        <button type="button" className="link-btn" onClick={() => (setOpen(false), setError(''))}>
          Cancel
        </button>
      </div>
    </form>
  );
}
