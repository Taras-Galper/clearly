// Push notifications: subscriptions, the scheduler and its safety rules.
// Nothing reaches a real push service: the sender is replaced by a stub.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { generateVAPIDKeys } from 'web-push';

process.env.REGISTER_PER_HOUR = '10000';
process.env.UPLOAD_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'clearly-up-'));
// Throwaway keys made for this run only.
const keys = generateVAPIDKeys();
process.env.VAPID_PUBLIC_KEY = keys.publicKey;
process.env.VAPID_PRIVATE_KEY = keys.privateKey;
process.env.VAPID_SUBJECT = 'https://clearly.example';

const { migrate, pool } = await import('../src/db.js');
const { createApp } = await import('../src/app.js');
const push = await import('../src/push.js');

let server, base;
const sent = [];
let failWith = null; // status code the stub answers with for the next sends
before(async () => {
  await migrate();
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}/api`;
  push.setPushSender(async (sub, payload, options) => {
    assert.deepEqual(Object.keys(options.vapidDetails).sort(), ['privateKey', 'publicKey', 'subject']);
    if (failWith) {
      const err = new Error('push service said no');
      err.statusCode = failWith;
      throw err;
    }
    sent.push({ endpoint: sub.endpoint, ...JSON.parse(payload) });
  });
});
after(async () => {
  server.close();
  await pool.end();
});

async function call(method, url, { token, body } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body) headers['content-type'] = 'application/json';
  const res = await fetch(base + url, { method, headers, body: body && JSON.stringify(body) });
  const type = res.headers.get('content-type') || '';
  return { status: res.status, data: type.includes('json') ? await res.json() : await res.text() };
}
async function signUp() {
  const email = `p${crypto.randomBytes(4).toString('hex')}@example.com`;
  const r = await call('POST', '/auth/register', { body: { email, password: 'password123' } });
  assert.equal(r.status, 201);
  return r.data;
}
const b64u = (n) => crypto.randomBytes(n).toString('base64url');
function subscription(host = 'fcm.googleapis.com') {
  return { endpoint: `https://${host}/fcm/send/${b64u(24)}`, keys: { p256dh: b64u(65), auth: b64u(16) } };
}
async function subscribe(token, tz, sub = subscription()) {
  const r = await call('POST', '/push/subscribe', { token, body: { ...sub, tz } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return sub;
}
async function addTasks(token, tasks) {
  const t0 = Date.now();
  const r = await call('POST', '/sync', {
    token,
    body: {
      cursors: {},
      changes: {
        tasks: tasks.map((t, i) => ({
          id: crypto.randomUUID(), listId: 'inbox', parentId: null, notes: '', done: false, doneAt: null,
          starred: false, dueDate: null, dueTime: null, position: i, archivedAt: null, clientMtime: t0, ...t,
        })),
      },
    },
  });
  assert.equal(r.status, 200);
  return r.data.changes.tasks;
}
const to = (sub) => sent.filter((s) => s.endpoint === sub.endpoint);

test('push: key, and subscriptions only to real push services', async () => {
  assert.equal((await call('GET', '/push/key')).data.publicKey, keys.publicKey);
  const a = await signUp();
  const bad = async (body) => (await call('POST', '/push/subscribe', { token: a.token, body })).status;
  assert.equal((await call('POST', '/push/subscribe', { body: subscription() })).status, 401, 'sign-in needed');
  const ok = subscription();
  assert.equal(await bad({ ...ok, endpoint: ok.endpoint.replace('https:', 'http:') }), 400, 'https only');
  assert.equal(await bad({ ...ok, endpoint: 'https://127.0.0.1/x' }), 400, 'no local addresses');
  assert.equal(await bad({ ...ok, endpoint: 'https://fcm.googleapis.com.evil.example/x' }), 400, 'no look-alikes');
  assert.equal(await bad({ ...ok, endpoint: 'https://user@fcm.googleapis.com/x' }), 400);
  assert.equal(await bad({ ...ok, endpoint: 'https://fcm.googleapis.com:8443/x' }), 400);
  assert.equal(await bad({ ...ok, keys: { p256dh: 'short', auth: ok.keys.auth } }), 400);
  assert.equal(await bad({ ...ok, tz: 'Mars/Olympus' }), 400, 'real time zones only');
  for (const host of ['fcm.googleapis.com', 'updates.push.services.mozilla.com', 'web.push.apple.com', 'wns2-db5p.notify.windows.com']) {
    await subscribe(a.token, 'Europe/Kyiv', subscription(host));
  }
  const [rows] = await pool.query('SELECT COUNT(*) AS n FROM push_subscriptions WHERE user_id = ?', [a.user.id]);
  assert.equal(rows[0].n, 4);
  // The same browser signing in to another account moves to that account.
  const b = await signUp();
  await subscribe(b.token, 'UTC', ok);
  await subscribe(a.token, 'UTC', ok);
  const [owner] = await pool.query('SELECT user_id FROM push_subscriptions WHERE endpoint = ?', [ok.endpoint]);
  assert.deepEqual(owner.map((r) => r.user_id), [a.user.id]);
});

test('push: a timed task is announced once, when due, only to its owner', async () => {
  const a = await signUp();
  const b = await signUp();
  const subA = await subscribe(a.token, 'Asia/Jerusalem'); // UTC+2 in December
  const subB = await subscribe(b.token, 'Asia/Jerusalem');
  const [due] = await addTasks(a.token, [
    { title: 'Call the plumber', dueDate: '2026-12-15', dueTime: '09:30' },
    { title: 'Already done', dueDate: '2026-12-15', dueTime: '09:30', done: true, doneAt: Date.now() },
    { title: 'Later', dueDate: '2026-12-15', dueTime: '11:00' },
  ]);
  assert.equal(to(subA).length, 0);
  await push.runPushPass(Date.parse('2026-12-15T07:25:00Z')); // 09:25 local: not yet
  assert.equal(to(subA).length, 0);
  await push.runPushPass(Date.parse('2026-12-15T07:31:00Z')); // 09:31 local
  assert.deepEqual(
    to(subA).map((s) => [s.title, s.body, s.taskId, s.url]),
    [['Call the plumber', '09:30 · Inbox', due.id, `/?task=${due.id}`]],
  );
  await push.runPushPass(Date.parse('2026-12-15T07:36:00Z'));
  assert.equal(to(subA).length, 1, 'not repeated');
  assert.equal(to(subB).length, 0, "nobody else's tasks");

  // Moving the time announces it again at the new time.
  await addTasks(a.token, [{ ...due, title: 'Call the plumber', dueTime: '10:00', clientMtime: Date.now() + 1 }]);
  await push.runPushPass(Date.parse('2026-12-15T08:20:00Z')); // 20 minutes late: missed, not sent
  assert.equal(to(subA).length, 1);
});

test('push: one morning summary of tasks due today, in the device time zone', async () => {
  const a = await signUp();
  const sub = await subscribe(a.token, 'America/New_York'); // UTC-5 in December
  await addTasks(a.token, ['Milk', 'Bread', 'Eggs', 'Rent', 'Gym', 'Taxes'].map((title) => ({ title, dueDate: '2026-12-15' })));
  await addTasks(a.token, [{ title: 'Tomorrow', dueDate: '2026-12-16' }]);
  await push.runPushPass(Date.parse('2026-12-15T12:30:00Z')); // 07:30 there: too early
  assert.equal(to(sub).length, 0);
  await push.runPushPass(Date.parse('2026-12-15T13:05:00Z')); // 08:05
  assert.equal(to(sub).length, 1);
  assert.equal(to(sub)[0].title, 'Due today: 6 tasks');
  assert.equal(to(sub)[0].body, 'Milk\nBread\nEggs\nRent\n+2 more');
  assert.equal(to(sub)[0].url, '/');
  await push.runPushPass(Date.parse('2026-12-15T14:05:00Z'));
  assert.equal(to(sub).length, 1, 'once a day');

  // A single task names the task and opens it.
  const b = await signUp();
  const subB = await subscribe(b.token, 'UTC');
  const [t] = await addTasks(b.token, [{ title: 'Dentist', dueDate: '2026-12-15' }]);
  await push.runPushPass(Date.parse('2026-12-15T09:00:00Z'));
  assert.deepEqual(to(subB).map((s) => [s.title, s.body, s.taskId]), [['Dentist', 'Due today · Inbox', t.id]]);
});

test('push: dropped subscriptions, sign-out and switching off stop notifications', async () => {
  const a = await signUp();
  const gone = await subscribe(a.token, 'UTC');
  await addTasks(a.token, [{ title: 'Water plants', dueDate: '2026-12-17', dueTime: '18:00' }]);
  failWith = 410;
  await push.runPushPass(Date.parse('2026-12-17T18:01:00Z'));
  failWith = null;
  const [left] = await pool.query('SELECT id FROM push_subscriptions WHERE endpoint = ?', [gone.endpoint]);
  assert.equal(left.length, 0, 'a subscription the browser dropped is forgotten');

  // A temporary failure is retried on the next pass.
  const flaky = await subscribe(a.token, 'UTC');
  failWith = 500;
  await push.runPushPass(Date.parse('2026-12-17T18:02:00Z'));
  failWith = null;
  await push.runPushPass(Date.parse('2026-12-17T18:03:00Z'));
  assert.equal(to(flaky).length, 1);

  // Switching off in Settings.
  const off = await subscribe(a.token, 'UTC');
  assert.equal((await call('POST', '/push/unsubscribe', { token: a.token, body: { endpoint: off.endpoint } })).status, 200);
  // Signing out.
  const login = await call('POST', '/auth/login', { body: { email: a.user.email, password: 'password123' } });
  const out = await subscribe(login.data.token, 'UTC');
  await call('POST', '/auth/logout', { token: login.data.token });
  await addTasks(a.token, [{ title: 'Feed cat', dueDate: '2026-12-17', dueTime: '19:00' }]);
  await push.runPushPass(Date.parse('2026-12-17T19:00:00Z'));
  assert.equal(to(off).length, 0);
  assert.equal(to(out).length, 0);
  assert.equal(to(flaky).length, 2, 'still on for the device that stayed signed in');
  // A sign-in left unused past the limit stops too.
  const idle = await call('POST', '/auth/login', { body: { email: a.user.email, password: 'password123' } });
  const old = await subscribe(idle.data.token, 'UTC');
  await pool.query('UPDATE sessions SET last_used_at = 0 WHERE user_id = ? AND token_hash = (SELECT session_hash FROM push_subscriptions WHERE endpoint = ?)', [a.user.id, old.endpoint]);
  await addTasks(a.token, [{ title: 'Pay rent', dueDate: '2026-12-17', dueTime: '20:00' }]);
  await push.runPushPass(Date.parse('2026-12-17T20:00:00Z'));
  assert.equal(to(old).length, 0);
  assert.equal(to(flaky).length, 3);
  // Another account cannot switch off someone else's device.
  const b = await signUp();
  await call('POST', '/push/unsubscribe', { token: b.token, body: { endpoint: flaky.endpoint } });
  const [still] = await pool.query('SELECT id FROM push_subscriptions WHERE endpoint = ?', [flaky.endpoint]);
  assert.equal(still.length, 1);
});

test('push: the wake-up tick runs the scheduler, at most every 20 seconds', async () => {
  const first = await call('GET', '/push/tick');
  assert.equal(first.status, 200);
  assert.equal(typeof first.data.sent, 'number');
  assert.equal((await call('POST', '/push/tick')).data.skipped, true);
});

test('push: without keys in the environment, the server makes its own and keeps them', async () => {
  try {
    await pool.query("DELETE FROM server_settings WHERE name IN ('vapid_keys', 'vapid_subject')");
    assert.equal(await push.loadPushKeys({}), true);
    const first = (await call('GET', '/push/key')).data.publicKey;
    assert.match(first, /^[A-Za-z0-9_-]{80,90}$/);
    assert.notEqual(first, keys.publicKey);
    // A restart reuses the same pair, so devices stay subscribed.
    push.configurePush({});
    assert.equal(await push.loadPushKeys({}), true);
    assert.equal((await call('GET', '/push/key')).data.publicKey, first);
    const [rows] = await pool.query("SELECT value FROM server_settings WHERE name = 'vapid_keys'");
    assert.equal(JSON.parse(rows[0].value).publicKey, first);
    // Keys set in the environment win; broken ones switch push off rather than fall back.
    assert.equal(await push.loadPushKeys(process.env), true);
    assert.equal((await call('GET', '/push/key')).data.publicKey, keys.publicKey);
    assert.equal(await push.loadPushKeys({ VAPID_PUBLIC_KEY: 'nonsense', VAPID_PRIVATE_KEY: 'nonsense' }), false);
  } finally {
    push.configurePush(process.env);
  }
  // Sending with the stored keys still works.
  const a = await signUp();
  push.configurePush({});
  await push.loadPushKeys({});
  const sub = await subscribe(a.token, 'UTC');
  await addTasks(a.token, [{ title: 'Stored keys', dueDate: '2026-12-20', dueTime: '10:00' }]);
  await push.runPushPass(Date.parse('2026-12-20T10:00:00Z'));
  assert.equal(to(sub).length, 1);
  push.configurePush(process.env);
});

test('push: off without keys', async () => {
  const saved = { ...process.env };
  try {
    assert.equal(push.configurePush({}), false);
    assert.equal((await call('GET', '/push/key')).data.publicKey, null);
    const a = await signUp();
    assert.equal((await call('POST', '/push/subscribe', { token: a.token, body: { ...subscription(), tz: 'UTC' } })).status, 503);
    assert.equal(push.configurePush({ VAPID_PUBLIC_KEY: 'nonsense', VAPID_PRIVATE_KEY: 'nonsense' }), false);
  } finally {
    assert.equal(push.configurePush(saved), true);
  }
});
