import { useEffect, useState } from 'react';
import { currentSubscription, disablePush, enablePush, pushKey, pushSupported } from '../push';

/** Settings → Notifications: one switch, shown where push can work. */
export function NotificationsSetting() {
  const [available, setAvailable] = useState(false);
  const [on, setOn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!pushSupported()) return;
    let live = true;
    void (async () => {
      const key = await pushKey();
      if (!live || !key) return;
      const sub = await currentSubscription().catch(() => null);
      if (!live) return;
      setOn(!!sub);
      setAvailable(true);
    })();
    return () => {
      live = false;
    };
  }, []);

  if (!available) return null;

  const toggle = async () => {
    setBusy(true);
    setError('');
    try {
      if (on) {
        await disablePush();
        setOn(false);
      } else {
        await enablePush();
        setOn(true);
      }
    } catch (e) {
      setError((e as Error).message);
      setOn(!!(await currentSubscription().catch(() => null)));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="switch-row">
      <label htmlFor="notifications-switch">Notifications</label>
      <button
        id="notifications-switch"
        type="button"
        role="switch"
        aria-checked={on}
        className={`switch ${on ? 'on' : ''}`}
        disabled={busy}
        onClick={toggle}
      >
        <span />
      </button>
      {error && <p className="error">{error}</p>}
    </div>
  );
}
