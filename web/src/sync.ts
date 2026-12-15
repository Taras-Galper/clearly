import { useSyncExternalStore } from 'react';
import { deviceName } from './devicename';
import { db, getMeta, setMeta, type Attachment } from './db';
import { disablePush } from './push';

/**
 * Background sync with the Clearly server.
 *
 * Every local write marks its row dirty. A sync sends dirty rows, the server
 * keeps the newest version of each row (by modification time) and returns
 * everything changed since our cursor. A live event stream tells us when
 * another device changed something; polling covers proxies that break it.
 */

export interface User {
  id: string;
  email: string;
  name: string;
  inboxCode: string;
  personalSpaceId?: string;
}

export interface Space {
  id: string;
  kind: 'personal' | 'shared' | string;
  name: string;
  ownerId: string;
  role: 'owner' | 'editor' | 'viewer' | string;
}

interface Session {
  token: string;
  user: User;
}

export type SyncStatus = 'local' | 'syncing' | 'synced' | 'offline' | 'error';

interface State {
  session: Session | null;
  status: SyncStatus;
  message: string;
  lastSync: number | null;
  serverUrl: string;
  mailAddress: string | null; // email-to-task base address, from the server
}

const SESSION_KEY = 'clearly.session';
const SERVER_KEY = 'clearly.server';
const DEVICE_KEY = 'clearly.device';
// Parents before children, so the server sees a list before its columns and tasks.
const TABLES = ['lists', 'sections', 'tasks', 'attachments'] as const;

/** The server address: user setting, else build-time VITE_API_URL, else this site. */
function defaultServer(): string {
  return (import.meta.env.VITE_API_URL as string | undefined) || location.origin;
}

function load<T>(key: string): T | null {
  try {
    return JSON.parse(localStorage.getItem(key) || 'null');
  } catch {
    return null;
  }
}

const deviceId =
  localStorage.getItem(DEVICE_KEY) ||
  (() => {
    const id = crypto.randomUUID();
    localStorage.setItem(DEVICE_KEY, id);
    return id;
  })();

let state: State = {
  session: load<Session>(SESSION_KEY),
  status: load<Session>(SESSION_KEY) ? 'syncing' : 'local',
  message: '',
  lastSync: null,
  serverUrl: localStorage.getItem(SERVER_KEY) || defaultServer(),
  mailAddress: null,
};
const listeners = new Set<() => void>();

function set(patch: Partial<State>) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}

export function useSync(): State {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
  );
}

export function getSyncState() {
  return state;
}

// ---------- HTTP ----------

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

function apiBase() {
  return state.serverUrl.replace(/\/+$/, '') + '/api';
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set('X-Clearly-Device', deviceId);
  if (state.session) headers.set('Authorization', `Bearer ${state.session.token}`);
  if (init.body && typeof init.body === 'string') headers.set('Content-Type', 'application/json');
  let res: Response;
  try {
    res = await fetch(apiBase() + path, { ...init, headers });
  } catch {
    throw new ApiError(0, 'Cannot reach the server');
  }
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : null;
  if (!res.ok) throw new ApiError(res.status, data?.error || `Server error (${res.status})`);
  return data as T;
}

// ---------- account ----------

export function setServerUrl(url: string) {
  const clean = url.trim().replace(/\/+$/, '') || defaultServer();
  localStorage.setItem(SERVER_KEY, clean);
  set({ serverUrl: clean });
}

export async function checkServer(): Promise<{ ok: boolean; mail: string | null }> {
  return api('/health');
}

async function startSession(path: string, body: object) {
  const res = await api<Session>(path, {
    method: 'POST',
    body: JSON.stringify({ ...body, device: deviceName(navigator.userAgent) }),
  });
  localStorage.setItem(SESSION_KEY, JSON.stringify(res));
  set({ session: res, status: 'syncing', message: '' });
  await setMeta('cursors', {}); // first sync with this account: send everything local, fetch everything remote
  startBackground();
  await syncNow();
}

export const signIn = (email: string, password: string) => startSession('/auth/login', { email, password });
export const register = (email: string, password: string, name: string) =>
  startSession('/auth/register', { email, password, name });

export interface DeviceSession {
  id: string;
  device: string;
  createdAt: number;
  lastUsedAt: number;
  current: boolean;
}
export const listSessions = async () => (await api<{ sessions: DeviceSession[] }>('/auth/sessions')).sessions;
export const signOutSession = (id: string) => api(`/auth/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' });
export const signOutOthers = () => api<{ signedOut: number }>('/auth/sessions/sign-out-others', { method: 'POST' });
export const changePassword = (current: string, next: string) =>
  api<{ signedOut: number }>('/auth/password', { method: 'POST', body: JSON.stringify({ current, next }) });

/** Sign out and remove this account's data from this device. */
export async function signOut() {
  if (state.session) {
    await syncNow().catch(() => {});
    // This device stops getting the account's notifications.
    await disablePush().catch(() => {});
    await api('/auth/logout', { method: 'POST' }).catch(() => {});
  }
  stopBackground();
  localStorage.removeItem(SESSION_KEY);
  await Promise.all([db.lists.clear(), db.sections.clear(), db.tasks.clear(), db.attachments.clear(), db.files.clear(), db.thumbs.clear(), db.meta.clear()]);
  set({ session: null, status: 'local', message: '', lastSync: null });
}

export async function newInboxCode() {
  const res = await api<{ user: User }>('/auth/inbox-code', { method: 'POST' });
  const session = { ...state.session!, user: res.user };
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  set({ session });
}

function handleAuthFailure(err: unknown) {
  if (err instanceof ApiError && err.status === 401 && state.session) {
    // Keep local data; just ask the person to sign in again.
    localStorage.removeItem(SESSION_KEY);
    stopBackground();
    set({ session: null, status: 'error', message: 'Signed out. Sign in again to keep syncing.' });
    return true;
  }
  return false;
}

// ---------- sync ----------

let running: Promise<void> | null = null;
let again = false;

export function syncNow(): Promise<void> {
  if (!state.session) return Promise.resolve();
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    try {
      do {
        again = false;
        await syncOnce();
        await uploadPending();
        await uploadThumbs();
      } while (again);
      set({ status: 'synced', message: '', lastSync: Date.now() });
    } catch (err) {
      if (handleAuthFailure(err)) return;
      const offline = err instanceof ApiError && err.status === 0;
      set({ status: offline ? 'offline' : 'error', message: (err as Error).message });
    } finally {
      running = null;
    }
  })();
  return running;
}

let timer: ReturnType<typeof setTimeout> | undefined;
/** Sync soon after local edits, batching a burst of changes into one request. */
export function scheduleSync(delay = 700) {
  if (!state.session) return;
  clearTimeout(timer);
  timer = setTimeout(() => void syncNow(), delay);
}

type Row = { id: string; spaceId?: string; clientMtime: number; dirty?: number; deleted?: boolean };

/** The signed-in person's personal space (same id as the account). */
export function personalSpaceId(): string | undefined {
  const u = state.session?.user;
  return u ? u.personalSpaceId || u.id : undefined;
}

/** Rows made before signing in have no space yet: they go to the personal space. */
async function adoptLocalRows() {
  const space = personalSpaceId();
  if (!space) return;
  for (const t of TABLES) {
    const rows = (await db[t].filter((r) => !r.spaceId).toArray()) as Row[];
    for (const r of rows) await db[t].update(r.id, { spaceId: space, dirty: 1 });
  }
}

async function syncOnce() {
  if (state.status !== 'syncing') set({ status: 'syncing' });
  await adoptLocalRows();
  let hasMore = true;
  let pushed = false;
  while (hasMore) {
    const cursors = await getMeta<Record<string, number>>('cursors', {});
    const changes: Record<string, Row[]> = {};
    if (!pushed) {
      for (const t of TABLES) {
        const rows = (await db[t].where('dirty').equals(1).toArray()) as Row[];
        changes[t] = rows.map(({ dirty: _d, ...r }) => r as Row);
      }
    }
    const res = await api<{
      spaces: Space[];
      changes: Record<string, Row[]>;
      cursors: Record<string, number>;
      hasMore: boolean;
    }>('/sync', {
      method: 'POST',
      body: JSON.stringify({ cursors, changes }),
    });
    await db.transaction('rw', [db.lists, db.sections, db.tasks, db.attachments, db.files, db.thumbs, db.meta], async () => {
      // What we sent is saved unless it changed again while the request ran.
      for (const t of TABLES) {
        for (const sent of changes[t] || []) {
          const cur = (await db[t].get(sent.id)) as Row | undefined;
          if (cur && cur.clientMtime === sent.clientMtime) await db[t].update(sent.id, { dirty: 0 });
        }
      }
      for (const t of TABLES) {
        for (const remote of res.changes[t] || []) {
          const local = (await db[t].get(remote.id)) as Row | undefined;
          if (local?.dirty && local.clientMtime > remote.clientMtime && !remote.deleted) continue;
          await (db[t] as any).put({ ...remote, dirty: 0 });
          if (t === 'attachments' && remote.deleted) {
            await db.files.delete(remote.id);
            await db.thumbs.delete(remote.id);
          }
        }
      }
      // Spaces this person no longer belongs to leave this device.
      const member = new Set(res.spaces.map((x) => x.id));
      for (const t of TABLES) {
        const gone = (await db[t].filter((r) => !!r.spaceId && !member.has(r.spaceId)).primaryKeys()) as string[];
        if (gone.length) await db[t].bulkDelete(gone);
        if (t === 'attachments' && gone.length) {
          await db.files.bulkDelete(gone);
          await db.thumbs.bulkDelete(gone);
        }
      }
      await setMeta('spaces', res.spaces);
      await setMeta('cursors', res.cursors);
    });
    pushed = true;
    hasMore = res.hasMore;
  }
}

async function uploadPending() {
  const pending = await db.files.where('pendingUpload').equals(1).toArray();
  for (const f of pending) {
    const att = await db.attachments.get(f.id);
    if (!att || att.deleted) {
      await db.files.delete(f.id);
      continue;
    }
    if (att.dirty) continue; // the row must reach the server first
    const form = new FormData();
    form.append('file', f.blob, att.filename);
    try {
      await api(`/attachments/${att.id}/file`, { method: 'PUT', body: form });
      await db.files.update(f.id, { pendingUpload: 0 });
      await db.attachments.update(f.id, { uploaded: true });
    } catch (err) {
      if (err instanceof ApiError && err.status === 413) {
        set({ message: `"${att.filename}" is too large for the server` });
        await db.files.update(f.id, { pendingUpload: 0 });
        continue;
      }
      throw err;
    }
  }
}

/** Previews made on this device go up after their attachment row. */
async function uploadThumbs() {
  const pending = await db.thumbs.where('pendingUpload').equals(1).toArray();
  for (const th of pending) {
    const att = await db.attachments.get(th.id);
    if (!att || att.deleted || !th.blob) {
      await db.thumbs.update(th.id, { pendingUpload: 0 });
      continue;
    }
    if (att.dirty) continue;
    const form = new FormData();
    form.append('thumb', th.blob, 'preview.' + (th.blob.type.split('/')[1] || 'webp'));
    try {
      await api(`/attachments/${att.id}/thumb`, { method: 'PUT', body: form });
      await db.thumbs.update(th.id, { pendingUpload: 0 });
    } catch (err) {
      // Viewers can't add previews, and a rejected image won't get better on retry.
      if (err instanceof ApiError && [400, 403, 404, 413].includes(err.status)) {
        await db.thumbs.update(th.id, { pendingUpload: 0 });
        continue;
      }
      throw err;
    }
  }
}

/** The preview image the server keeps for an attachment, or null if it has none. */
export async function downloadThumb(att: Attachment): Promise<Blob | null> {
  if (!state.session || !att.hasThumb) return null;
  const res = await fetch(`${apiBase()}/attachments/${att.id}/thumb`, {
    headers: { Authorization: `Bearer ${state.session.token}` },
  }).catch(() => null);
  return res && res.ok ? res.blob() : null;
}

/** A blob URL for an attachment: the copy on this device, else downloaded once and kept. */
export async function attachmentBlob(att: Attachment): Promise<Blob> {
  const local = await db.files.get(att.id);
  if (local) return local.blob;
  if (!state.session) throw new Error('Sign in to download this file');
  const res = await fetch(`${apiBase()}/attachments/${att.id}/file`, {
    headers: { Authorization: `Bearer ${state.session.token}` },
  }).catch(() => null);
  if (!res || !res.ok) throw new Error(res?.status === 404 ? 'Not uploaded yet' : 'Download failed');
  const blob = await res.blob();
  await db.files.put({ id: att.id, blob, pendingUpload: 0 });
  return blob;
}

// ---------- background: live events, polling, focus ----------

let liveAbort: AbortController | null = null;
let pollTimer: ReturnType<typeof setInterval> | undefined;

async function liveLoop(signal: AbortSignal) {
  let backoff = 2000;
  while (!signal.aborted && state.session) {
    try {
      const res = await fetch(`${apiBase()}/live`, {
        headers: { Authorization: `Bearer ${state.session.token}`, 'X-Clearly-Device': deviceId },
        signal,
      });
      if (res.status === 401) return handleAuthFailure(new ApiError(401, ''));
      if (!res.ok || !res.body) throw new Error('live unavailable');
      backoff = 2000;
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += value;
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const event = buf.slice(0, i);
          buf = buf.slice(i + 2);
          if (event.includes('event: changed')) scheduleSync(150);
          // AI on your computers: run and computer updates for open screens.
          const m = /^event: (runs|computers)\ndata: (.*)$/m.exec(event);
          if (m) {
            let detail = {};
            try {
              detail = JSON.parse(m[2]);
            } catch {
              /* no details */
            }
            window.dispatchEvent(new CustomEvent(`clearly:${m[1]}`, { detail }));
          }
        }
      }
    } catch {
      if (signal.aborted) return;
    }
    await new Promise((r) => setTimeout(r, backoff));
    backoff = Math.min(backoff * 2, 60_000);
  }
}

const onWake = () => scheduleSync(100);
const onVisible = () => document.visibilityState === 'visible' && onWake();

export function startBackground() {
  if (!state.session || liveAbort) return;
  liveAbort = new AbortController();
  void liveLoop(liveAbort.signal);
  pollTimer = setInterval(() => scheduleSync(0), 60_000);
  window.addEventListener('online', onWake);
  document.addEventListener('visibilitychange', onVisible);
  checkServer()
    .then((h) => set({ mailAddress: h.mail }))
    .catch(() => {});
  void syncNow();
}

function stopBackground() {
  liveAbort?.abort();
  liveAbort = null;
  clearInterval(pollTimer);
  window.removeEventListener('online', onWake);
  document.removeEventListener('visibilitychange', onVisible);
}

// ---------- AI on your computers ----------

export interface Computer {
  id: string;
  name: string;
  platform: string;
  tools: { name: string; label?: string }[];
  online: boolean;
  lastSeenAt: number | null;
  createdAt: number;
}

export type RunStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
export interface AiRun {
  id: string;
  computerId: string;
  computerName: string;
  taskId: string;
  tool: string;
  prompt: string;
  status: RunStatus;
  output: string;
  error: string;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
}

export const listComputers = () => api<{ computers: Computer[] }>('/computers').then((r) => r.computers);
export const newPairCode = () => api<{ code: string; expiresAt: number }>('/computers/pair-code', { method: 'POST' });
export const unpairComputer = (id: string) => api(`/computers/${encodeURIComponent(id)}`, { method: 'DELETE' });
export const renameComputer = (id: string, name: string) =>
  api(`/computers/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ name }) });
export const listRuns = (taskId: string) =>
  api<{ runs: AiRun[] }>(`/computers/runs?taskId=${encodeURIComponent(taskId)}`).then((r) => r.runs);
export const cancelRun = (id: string) => api(`/computers/runs/${encodeURIComponent(id)}/cancel`, { method: 'POST' });
// ---------- Telegram bot ----------

export interface OwnBot {
  username: string;
  allowed: string[];
  /** Telegram ID of the last person the bot turned away. */
  stranger?: string | null;
  lastMessageAt?: number | null;
  /** What Telegram reports about delivering messages to Clearly. */
  health?:
    | { hooked: boolean; pending: number; lastError: string | null; lastErrorAt: number | null }
    | { unreachable: true; reason: string };
}
export interface TelegramStatus {
  enabled: boolean;
  own?: OwnBot | null;
  bot?: string | null;
  linked?: { name: string; linkedAt: number }[];
}
export const telegramStatus = () => api<TelegramStatus>('/telegram');
export const telegramLink = () =>
  api<{ code: string; url: string | null; expiresAt: number }>('/telegram/link', {
    method: 'POST',
    body: JSON.stringify({ tz: Intl.DateTimeFormat().resolvedOptions().timeZone }),
  });
export const telegramUnlink = () => api('/telegram/link', { method: 'DELETE' });
export const telegramConnectBot = (token: string, allowed: string) =>
  api<{ own: OwnBot }>('/telegram/bot', {
    method: 'PUT',
    body: JSON.stringify({ token, allowed, tz: Intl.DateTimeFormat().resolvedOptions().timeZone }),
  });
export const telegramDisconnectBot = () => api('/telegram/bot', { method: 'DELETE' });
export const telegramReconnectBot = () => api<{ own: OwnBot }>('/telegram/bot/reconnect', { method: 'POST' });
export const telegramAllow = (id: string) =>
  api<{ own: OwnBot }>('/telegram/bot/allow', { method: 'POST', body: JSON.stringify({ id }) });

export async function sendRun(body: { computerId: string; taskId: string; tool: string; prompt: string }) {
  await syncNow(); // the server must have the task first
  return (await api<{ run: AiRun }>('/computers/runs', { method: 'POST', body: JSON.stringify(body) })).run;
}
/** Where a PC downloads the helper program. */
export const helperUrl = () => `${apiBase()}/helper/clearly-helper.mjs`;

/** The private email-to-task address for the signed-in account. */
export function inboxAddress(): string | null {
  const { session, mailAddress } = state;
  if (!session || !mailAddress) return null;
  const [local, domain] = mailAddress.split('@');
  return `${local}+${session.user.inboxCode}@${domain}`;
}
