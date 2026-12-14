import { api, getSyncState } from './sync';

/**
 * Push notifications for tasks coming due. "On" means this browser holds a
 * push subscription that the server knows about. On iPhone this works only
 * when Clearly was added to the home screen (iOS 16.4 or later); elsewhere
 * the browser decides, and the Settings switch is hidden where it can't.
 */

export const pushSupported = () =>
  typeof window !== 'undefined' &&
  'serviceWorker' in navigator &&
  'PushManager' in window &&
  'Notification' in window &&
  window.isSecureContext;

let keyPromise: Promise<string | null> | null = null;
/** The server's public key, or null when the server has notifications off. */
export function pushKey(): Promise<string | null> {
  keyPromise ??= api<{ publicKey: string | null }>('/push/key')
    .then((r) => r.publicKey)
    .catch(() => {
      keyPromise = null;
      return null;
    });
  return keyPromise;
}

async function registration() {
  return navigator.serviceWorker.ready;
}

export async function currentSubscription(): Promise<PushSubscription | null> {
  if (!pushSupported()) return null;
  return (await registration()).pushManager.getSubscription();
}

const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

async function register(sub: PushSubscription) {
  const json = sub.toJSON();
  await api('/push/subscribe', {
    method: 'POST',
    body: JSON.stringify({ endpoint: json.endpoint, keys: json.keys, tz: timeZone() }),
  });
}

export class PushBlocked extends Error {}

/** Ask permission, subscribe this browser and tell the server. */
export async function enablePush() {
  const key = await pushKey();
  if (!key) throw new Error('Notifications are not set up on this server');
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new PushBlocked('Notifications are blocked for Clearly in this browser’s settings');
  const reg = await registration();
  let sub = await reg.pushManager.getSubscription();
  // A subscription made for other keys (e.g. another server) can't be reused.
  if (sub && keyOf(sub) !== key.replace(/=+$/, '')) {
    await sub.unsubscribe();
    sub = null;
  }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: fromBase64Url(key) });
  await register(sub);
}

/** Stop notifications on this browser. */
export async function disablePush() {
  const sub = await currentSubscription().catch(() => null);
  if (!sub) return;
  if (getSyncState().session) {
    await api('/push/unsubscribe', { method: 'POST', body: JSON.stringify({ endpoint: sub.endpoint }) }).catch(() => {});
  }
  await sub.unsubscribe().catch(() => {});
}

/**
 * On start: re-send this browser's subscription, so the server has its current
 * address and time zone (both can change), and this sign-in owns it.
 */
export async function refreshPush() {
  if (!getSyncState().session || !pushSupported()) return;
  const sub = await currentSubscription();
  if (sub) await register(sub).catch(() => {});
}

function keyOf(sub: PushSubscription): string | null {
  const raw = sub.options?.applicationServerKey;
  if (!raw) return null;
  const bytes = new Uint8Array(raw);
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromBase64Url(s: string): Uint8Array<ArrayBuffer> {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
