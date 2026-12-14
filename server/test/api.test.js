// Integration tests against a real MySQL/MariaDB. Set DB_* (and DB_NAME to a
// throwaway database) before running: `npm test`.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.UPLOAD_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'clearly-up-'));
const { migrate, pool } = await import('../src/db.js');
const { createApp } = await import('../src/app.js');
const { messageToTask, codeFromAddress, cleanSubject } = await import('../src/mail.js');

let server, base;
before(async () => {
  await migrate();
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}/api`;
});
after(async () => {
  server.close();
  await pool.end();
});

async function call(method, url, { token, body, form } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body) headers['content-type'] = 'application/json';
  const res = await fetch(base + url, { method, headers, body: form || (body && JSON.stringify(body)) });
  const type = res.headers.get('content-type') || '';
  return { status: res.status, data: type.includes('json') ? await res.json() : await res.text() };
}

const email = () => `t${crypto.randomBytes(4).toString('hex')}@example.com`;

async function signUp() {
  const r = await call('POST', '/auth/register', { body: { email: email(), password: 'password123' } });
  assert.equal(r.status, 201);
  return r.data;
}

test('register, login, me, logout', async () => {
  const addr = email();
  const reg = await call('POST', '/auth/register', { body: { email: addr, password: 'password123' } });
  assert.equal(reg.status, 201);
  assert.match(reg.data.user.inboxCode, /^[0-9a-f]{12}$/);
  assert.equal((await call('POST', '/auth/register', { body: { email: addr, password: 'password123' } })).status, 409);
  assert.equal((await call('POST', '/auth/login', { body: { email: addr, password: 'wrongpass1' } })).status, 401);
  const login = await call('POST', '/auth/login', { body: { email: addr.toUpperCase(), password: 'password123' } });
  assert.equal(login.status, 200);
  assert.equal((await call('GET', '/auth/me', { token: login.data.token })).data.user.email, addr);
  await call('POST', '/auth/logout', { token: login.data.token });
  assert.equal((await call('GET', '/auth/me', { token: login.data.token })).status, 401);
});

test('sync: push, pull, last-write-wins, deletes, isolation', async () => {
  const a = await signUp();
  const listId = crypto.randomUUID();
  const taskId = crypto.randomUUID();
  const t0 = Date.now();
  const push = await call('POST', '/sync', {
    token: a.token,
    body: {
      cursor: 0,
      changes: {
        lists: [{ id: listId, title: 'Groceries', color: '', position: 1, clientMtime: t0 }],
        tasks: [{
          id: taskId, listId, parentId: null, title: 'Milk', notes: '<p>2%<script>x</script></p>',
          done: false, doneAt: null, starred: true, dueDate: '2026-12-15', dueTime: null,
          position: 1, archivedAt: null, clientMtime: t0,
        }],
      },
    },
  });
  assert.equal(push.status, 200);
  assert.equal(push.data.applied, 2);
  const task = push.data.changes.tasks.find((t) => t.id === taskId);
  assert.equal(task.notes, '<p>2%</p>', 'notes are sanitized');
  assert.equal(task.starred, true);
  const cursor = push.data.cursor;

  // Older write loses, newer write wins.
  await call('POST', '/sync', { token: a.token, body: { cursor, changes: { tasks: [{ id: taskId, title: 'Old', clientMtime: t0 - 1 }] } } });
  const win = await call('POST', '/sync', { token: a.token, body: { cursor, changes: { tasks: [{ id: taskId, title: 'Oat milk', done: true, clientMtime: t0 + 5 }] } } });
  const latest = win.data.changes.tasks.filter((t) => t.id === taskId);
  assert.equal(latest.length, 1);
  assert.equal(latest[0].title, 'Oat milk');
  assert.equal(latest[0].done, true);

  // A second account cannot read or overwrite it.
  const b = await signUp();
  const bPull = await call('POST', '/sync', { token: b.token, body: { cursor: 0, changes: { tasks: [{ id: taskId, title: 'hijack', clientMtime: t0 + 99 }] } } });
  assert.equal(bPull.data.applied, 0);
  assert.equal(bPull.data.changes.tasks.length, 0);

  // Deletes are final.
  await call('POST', '/sync', { token: a.token, body: { cursor, changes: { tasks: [{ id: taskId, deleted: true, clientMtime: t0 + 10 }] } } });
  const after = await call('POST', '/sync', { token: a.token, body: { cursor: 0, changes: { tasks: [{ id: taskId, title: 'back', clientMtime: t0 + 20 }] } } });
  const final = after.data.changes.tasks.find((t) => t.id === taskId);
  assert.equal(final.deleted, true);
  assert.equal(final.title, 'Oat milk');

  // Pulling from the latest cursor returns nothing new.
  const idle = await call('POST', '/sync', { token: a.token, body: { cursor: after.data.cursor } });
  assert.equal(idle.data.changes.tasks.length + idle.data.changes.lists.length, 0);
});

test('attachments: upload and download', async () => {
  const a = await signUp();
  const taskId = crypto.randomUUID();
  const attId = crypto.randomUUID();
  const now = Date.now();
  await call('POST', '/sync', {
    token: a.token,
    body: {
      cursor: 0,
      changes: {
        tasks: [{ id: taskId, listId: 'inbox', title: 'Plan', clientMtime: now }],
        attachments: [{ id: attId, taskId, filename: 'plan.txt', mime: 'text/plain', size: 5, clientMtime: now }],
      },
    },
  });
  const form = new FormData();
  form.append('file', new Blob(['hello'], { type: 'text/plain' }), 'plan.txt');
  assert.equal((await call('PUT', `/attachments/${attId}/file`, { token: a.token, form })).status, 200);
  const dl = await call('GET', `/attachments/${attId}/file`, { token: a.token });
  assert.equal(dl.status, 200);
  assert.equal(dl.data, 'hello');
  const b = await signUp();
  assert.equal((await call('GET', `/attachments/${attId}/file`, { token: b.token })).status, 404);
  const pulled = await call('POST', '/sync', { token: a.token, body: { cursor: 0 } });
  assert.equal(pulled.data.changes.attachments[0].uploaded, true);
});

test('email to task', async () => {
  assert.equal(codeFromAddress('tasks+0123456789ab@x.com'), '0123456789ab');
  assert.equal(codeFromAddress('0123456789ab@x.com'), '0123456789ab');
  assert.equal(codeFromAddress('hello@x.com'), null);
  assert.equal(cleanSubject('Fwd: FW: RE: Invoice'), 'Invoice');

  const a = await signUp();
  const boundary = 'b1';
  const raw = [
    'From: Dana <dana@example.com>',
    `To: tasks+${a.user.inboxCode}@example.com`,
    'Subject: Fwd: Send the quote',
    `Message-ID: <${crypto.randomUUID()}@example.com>`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=utf-8',
    '',
    'Please send it by Friday.',
    `--${boundary}`,
    'Content-Type: application/pdf; name="quote.pdf"',
    'Content-Disposition: attachment; filename="quote.pdf"',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from('%PDF-1.4 test').toString('base64'),
    `--${boundary}--`,
    '',
  ].join('\r\n');
  const id = await messageToTask(Buffer.from(raw));
  assert.ok(id);
  assert.equal(await messageToTask(Buffer.from(raw)), null, 'same message is not added twice');

  const pulled = await call('POST', '/sync', { token: a.token, body: { cursor: 0 } });
  const task = pulled.data.changes.tasks[0];
  assert.equal(task.title, 'Send the quote');
  assert.equal(task.listId, 'inbox');
  assert.equal(task.source, 'email');
  assert.match(task.notes, /Please send it by Friday/);
  const att = pulled.data.changes.attachments[0];
  assert.equal(att.filename, 'quote.pdf');
  const dl = await call('GET', `/attachments/${att.id}/file`, { token: a.token });
  assert.equal(dl.data, '%PDF-1.4 test');
});

test('board: list view mode, sections and task columns sync', async () => {
  const a = await signUp();
  const listId = crypto.randomUUID();
  const colA = crypto.randomUUID();
  const colB = crypto.randomUUID();
  const taskId = crypto.randomUUID();
  const t0 = Date.now();
  const r = await call('POST', '/sync', {
    token: a.token,
    body: {
      cursor: 0,
      changes: {
        lists: [{ id: listId, title: 'Kitchen', color: '', position: 1, view: 'board', clientMtime: t0 }],
        sections: [
          { id: colA, listId, title: 'To do', position: 1, clientMtime: t0 },
          { id: colB, listId, title: 'Ordered', position: 2, clientMtime: t0 },
          { id: crypto.randomUUID(), title: 'no list', position: 3, clientMtime: t0 },
        ],
        tasks: [{ id: taskId, listId, sectionId: colB, title: 'Cabinets', clientMtime: t0 }],
      },
    },
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.applied, 4, 'a column without a list is refused');
  assert.equal(r.data.changes.lists[0].view, 'board');
  assert.deepEqual(r.data.changes.sections.map((s) => s.title).sort(), ['Ordered', 'To do']);
  assert.equal(r.data.changes.tasks[0].sectionId, colB);
  const bad = await call('POST', '/sync', {
    token: a.token,
    body: { cursor: r.data.cursor, changes: { lists: [{ id: listId, view: 'grid', clientMtime: t0 + 1 }] } },
  });
  assert.equal(bad.data.rejected, 1);
});
