// Integration tests against a real MySQL/MariaDB. Set DB_* (and DB_NAME to a
// throwaway database) before running: `npm test`.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.REGISTER_PER_HOUR = '10000'; // tests make many accounts from one address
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

test('devices: list, sign out one or all others; change password', async () => {
  const addr = email();
  const login = (password = 'password123', device = 'Phone') =>
    call('POST', '/auth/login', { body: { email: addr, password, device } });
  const laptop = (await call('POST', '/auth/register', { body: { email: addr, password: 'password123', device: 'Laptop' } })).data.token;
  const phone = (await login()).data.token;
  const tablet = (await login('password123', 'Tablet')).data.token;
  const other = await signUp();

  const list = await call('GET', '/auth/sessions', { token: laptop });
  assert.equal(list.status, 200);
  assert.deepEqual(list.data.sessions.map((s) => s.device).sort(), ['Laptop', 'Phone', 'Tablet']);
  assert.deepEqual(list.data.sessions.filter((s) => s.current).map((s) => s.device), ['Laptop']);
  assert.ok(list.data.sessions.every((s) => /^[0-9a-f]{24}$/.test(s.id)));
  assert.ok(!JSON.stringify(list.data).includes(phone), 'no tokens');
  assert.equal((await call('GET', '/auth/sessions', { token: other.token })).data.sessions.length, 1, 'only your own devices');

  // Signing out one device.
  const phoneId = list.data.sessions.find((s) => s.device === 'Phone').id;
  const laptopId = list.data.sessions.find((s) => s.current).id;
  assert.equal((await call('DELETE', `/auth/sessions/${phoneId}`, { token: other.token })).status, 404, "not someone else's");
  assert.equal((await call('DELETE', `/auth/sessions/${laptopId}`, { token: laptop })).status, 400, 'not this one');
  assert.equal((await call('DELETE', `/auth/sessions/${phoneId}`, { token: laptop })).status, 200);
  assert.equal((await call('GET', '/auth/me', { token: phone })).status, 401);
  assert.equal((await call('GET', '/auth/me', { token: tablet })).status, 200);

  // Signing out all the others.
  await login('password123', 'Phone again');
  const others = await call('POST', '/auth/sessions/sign-out-others', { token: laptop });
  assert.equal(others.data.signedOut, 2);
  assert.equal((await call('GET', '/auth/me', { token: tablet })).status, 401);
  assert.equal((await call('GET', '/auth/me', { token: laptop })).status, 200);
  assert.equal((await call('GET', '/auth/me', { token: other.token })).status, 200, "other accounts aren't touched");

  // Changing the password needs the current one, and signs out the other devices.
  const phone2 = (await login()).data.token;
  const change = (body) => call('POST', '/auth/password', { token: laptop, body });
  assert.equal((await change({ current: 'wrongpass1', next: 'newpassword1' })).status, 403);
  assert.equal((await change({ current: 'password123', next: 'short' })).status, 400);
  assert.equal((await change({ current: 'password123', next: 'password123' })).status, 400);
  assert.equal((await call('POST', '/auth/password', { body: { current: 'password123', next: 'newpassword1' } })).status, 401);
  const ok = await change({ current: 'password123', next: 'newpassword1' });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.signedOut, 1);
  assert.equal((await call('GET', '/auth/me', { token: phone2 })).status, 401);
  assert.equal((await call('GET', '/auth/me', { token: laptop })).status, 200, 'this device stays signed in');
  assert.equal((await login()).status, 401, 'the old password stops working');
  assert.equal((await login('newpassword1')).status, 200);
});

test('sync: push, pull, last-write-wins, deletes, isolation', async () => {
  const a = await signUp();
  const listId = crypto.randomUUID();
  const taskId = crypto.randomUUID();
  const t0 = Date.now();
  const push = await call('POST', '/sync', {
    token: a.token,
    body: {
      cursors: {},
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
  assert.equal(task.repeat, null, 'not repeating unless set');
  const cursors = push.data.cursors;

  // How a task repeats syncs; anything but a known rule is refused.
  const rep = await call('POST', '/sync', { token: a.token, body: { cursors, changes: { tasks: [{ id: taskId, repeat: '2w', clientMtime: t0 + 1 }] } } });
  assert.equal(rep.data.changes.tasks.find((t) => t.id === taskId).repeat, '2w');
  const bad = await call('POST', '/sync', { token: a.token, body: { cursors, changes: { tasks: [{ id: taskId, repeat: 'every', clientMtime: t0 + 2 }] } } });
  assert.equal(bad.data.applied, 0);

  // Older write loses, newer write wins.
  await call('POST', '/sync', { token: a.token, body: { cursors, changes: { tasks: [{ id: taskId, title: 'Old', clientMtime: t0 - 1 }] } } });
  const win = await call('POST', '/sync', { token: a.token, body: { cursors, changes: { tasks: [{ id: taskId, title: 'Oat milk', done: true, clientMtime: t0 + 5 }] } } });
  const latest = win.data.changes.tasks.filter((t) => t.id === taskId);
  assert.equal(latest.length, 1);
  assert.equal(latest[0].title, 'Oat milk');
  assert.equal(latest[0].done, true);

  // A second account cannot read or overwrite it.
  const b = await signUp();
  const bPull = await call('POST', '/sync', { token: b.token, body: { cursors: {}, changes: { tasks: [{ id: taskId, title: 'hijack', clientMtime: t0 + 99 }] } } });
  assert.equal(bPull.data.applied, 0);
  assert.equal(bPull.data.changes.tasks.length, 0);

  // Deletes are final.
  await call('POST', '/sync', { token: a.token, body: { cursors, changes: { tasks: [{ id: taskId, deleted: true, clientMtime: t0 + 10 }] } } });
  const after = await call('POST', '/sync', { token: a.token, body: { cursors: {}, changes: { tasks: [{ id: taskId, title: 'back', clientMtime: t0 + 20 }] } } });
  const final = after.data.changes.tasks.find((t) => t.id === taskId);
  assert.equal(final.deleted, true);
  assert.equal(final.title, 'Oat milk');

  // Pulling from the latest cursor returns nothing new.
  const idle = await call('POST', '/sync', { token: a.token, body: { cursors: after.data.cursors } });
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
      cursors: {},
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
  const pulled = await call('POST', '/sync', { token: a.token, body: { cursors: {} } });
  assert.equal(pulled.data.changes.attachments[0].uploaded, true);
  assert.equal(pulled.data.changes.attachments[0].hasThumb, false);

  // Preview image: stored, flagged on the row, and readable by members only.
  const webp = Buffer.from('RIFF\0\0\0\0WEBPVP8 fake', 'latin1');
  const thumb = new FormData();
  thumb.append('thumb', new Blob([webp], { type: 'image/webp' }), 'thumb.webp');
  assert.equal((await call('PUT', `/attachments/${attId}/thumb`, { token: a.token, form: thumb })).status, 200);
  const bad = new FormData();
  bad.append('thumb', new Blob(['<svg/>'], { type: 'image/svg+xml' }), 't.svg');
  assert.equal((await call('PUT', `/attachments/${attId}/thumb`, { token: a.token, form: bad })).status, 400);
  const got = await call('GET', `/attachments/${attId}/thumb`, { token: a.token });
  assert.equal(got.status, 200);
  assert.equal((await call('GET', `/attachments/${attId}/thumb`, { token: b.token })).status, 404);
  const again = await call('POST', '/sync', { token: a.token, body: { cursors: pulled.data.cursors } });
  assert.equal(again.data.changes.attachments[0].hasThumb, true);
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

  const pulled = await call('POST', '/sync', { token: a.token, body: { cursors: {} } });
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
      cursors: {},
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
  const styled = await call('POST', '/sync', {
    token: a.token,
    body: {
      cursors: r.data.cursors,
      changes: {
        sections: [
          { id: colA, color: '#e0568b', wipLimit: 3, clientMtime: t0 + 1 },
          { id: colB, color: 'red; x', clientMtime: t0 + 1 },
          { id: colB, wipLimit: -1, clientMtime: t0 + 1 },
        ],
      },
    },
  });
  assert.equal(styled.data.applied, 1, 'a bad colour or a negative limit is refused');
  assert.equal(styled.data.rejected, 2);
  const col = styled.data.changes.sections.find((s) => s.id === colA);
  assert.equal(col.color, '#e0568b');
  assert.equal(col.wipLimit, 3);
  assert.equal(col.title, 'To do', 'a partial change keeps the other fields');
  const bad = await call('POST', '/sync', {
    token: a.token,
    body: { cursors: r.data.cursors, changes: { lists: [{ id: listId, view: 'grid', clientMtime: t0 + 1 }] } },
  });
  assert.equal(bad.data.rejected, 1);
});

test('multi-user: shared space with editor and viewer, isolation, live attribution', async () => {
  const owner = await signUp();
  const editor = await signUp();
  const viewer = await signUp();
  const outsider = await signUp();
  assert.equal(owner.user.personalSpaceId, owner.user.id);

  // Sharing has no API yet (phase 4); set up a shared space directly.
  const spaceId = crypto.randomUUID();
  const now = Date.now();
  await pool.query("INSERT INTO spaces (id, kind, name, owner_id, rev, created_at) VALUES (?, 'shared', 'Family', ?, 0, ?)", [spaceId, owner.user.id, now]);
  await pool.query(
    "INSERT INTO space_members (space_id, user_id, role, created_at) VALUES (?, ?, 'owner', ?), (?, ?, 'editor', ?), (?, ?, 'viewer', ?)",
    [spaceId, owner.user.id, now, spaceId, editor.user.id, now, spaceId, viewer.user.id, now],
  );

  const listId = crypto.randomUUID();
  const taskId = crypto.randomUUID();
  const ownerPush = await call('POST', '/sync', {
    token: owner.token,
    body: {
      cursors: {},
      changes: {
        lists: [{ id: listId, spaceId, title: 'Groceries', color: '', position: 1, clientMtime: now }],
        tasks: [
          { id: taskId, spaceId, listId, title: 'Bread', clientMtime: now },
          { id: crypto.randomUUID(), title: 'Private task', clientMtime: now }, // personal space
        ],
      },
    },
  });
  assert.equal(ownerPush.data.applied, 3);
  assert.deepEqual(ownerPush.data.spaces.map((s) => s.kind).sort(), ['personal', 'shared']);

  // The editor sees the shared list but not the owner's private task, and can edit.
  const e1 = await call('POST', '/sync', { token: editor.token, body: { cursors: {} } });
  assert.deepEqual(e1.data.changes.tasks.map((t) => t.title), ['Bread']);
  assert.equal(e1.data.spaces.find((s) => s.id === spaceId).role, 'editor');
  const e2 = await call('POST', '/sync', {
    token: editor.token,
    body: { cursors: e1.data.cursors, changes: { tasks: [{ id: taskId, spaceId, listId, title: 'Rye bread', clientMtime: now + 1 }] } },
  });
  assert.equal(e2.data.applied, 1);

  // The owner's next sync (from its old cursor) gets the editor's change, with who made it.
  const o2 = await call('POST', '/sync', { token: owner.token, body: { cursors: ownerPush.data.cursors } });
  const bread = o2.data.changes.tasks.find((t) => t.id === taskId);
  assert.equal(bread.title, 'Rye bread');
  assert.equal(bread.createdBy, owner.user.id);
  assert.equal(bread.updatedBy, editor.user.id);

  // The viewer can read but not write.
  const v = await call('POST', '/sync', {
    token: viewer.token,
    body: { cursors: {}, changes: { tasks: [{ id: taskId, spaceId, listId, title: 'hack', clientMtime: now + 5 }] } },
  });
  assert.equal(v.data.applied, 0);
  assert.equal(v.data.rejected, 1);
  assert.equal(v.data.changes.tasks.find((t) => t.id === taskId).title, 'Rye bread');

  // An outsider can neither see nor write into the space, nor steal a row by
  // pushing it into their own space.
  const x = await call('POST', '/sync', {
    token: outsider.token,
    body: {
      cursors: { [spaceId]: 0 },
      changes: { tasks: [
        { id: taskId, spaceId, listId, title: 'hack', clientMtime: now + 9 },
        { id: taskId, listId, title: 'stolen', clientMtime: now + 9 },
      ] },
    },
  });
  assert.equal(x.data.applied, 0);
  assert.equal(x.data.changes.tasks.length, 0);
  assert.equal(x.data.spaces.length, 1);

  // Files in a shared space: the editor uploads, the viewer downloads, the outsider cannot.
  const attId = crypto.randomUUID();
  await call('POST', '/sync', {
    token: editor.token,
    body: { cursors: {}, changes: { attachments: [{ id: attId, spaceId, taskId, filename: 'list.txt', mime: 'text/plain', size: 4, clientMtime: now }] } },
  });
  const form = new FormData();
  form.append('file', new Blob(['eggs'], { type: 'text/plain' }), 'list.txt');
  assert.equal((await call('PUT', `/attachments/${attId}/file`, { token: editor.token, form })).status, 200);
  assert.equal((await call('GET', `/attachments/${attId}/file`, { token: viewer.token })).data, 'eggs');
  assert.equal((await call('GET', `/attachments/${attId}/file`, { token: outsider.token })).status, 404);
  const form2 = new FormData();
  form2.append('file', new Blob(['nope'], { type: 'text/plain' }), 'list.txt');
  assert.equal((await call('PUT', `/attachments/${attId}/file`, { token: viewer.token, form: form2 })).status, 403);
});

test('AI on your computers: pair, isolation, run through the helper, cancel, unpair', async () => {
  const { spawn } = await import('node:child_process');
  const a = await signUp();
  const b = await signUp();
  const taskId = crypto.randomUUID();
  const t0 = Date.now();
  await call('POST', '/sync', {
    token: a.token,
    body: { cursors: {}, changes: { tasks: [{ id: taskId, listId: 'inbox', title: 'Summarise the quote', notes: '<p>Mine</p>', clientMtime: t0 }] } },
  });

  // A helper home with a fake AI tool (echoes the prompt in capitals) and a slow one.
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'clearly-helper-'));
  const echo = "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log('ANSWER: '+s.toUpperCase()))";
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({
    tools: {
      echo: { label: 'Echo AI', command: process.execPath, args: ['-e', echo] },
      slow: { label: 'Slow AI', command: process.execPath, args: ['-e', 'setTimeout(()=>{},60000)'] },
    },
  }));
  const helperPath = new URL('../../helper/clearly-helper.mjs', import.meta.url).pathname;
  const root = base.replace(/\/api$/, '');
  const helper = (...args) =>
    spawn(process.execPath, [helperPath, ...args], { env: { ...process.env, CLEARLY_HELPER_HOME: home } });
  const finished = (p) => new Promise((r) => p.on('exit', (code) => r(code)));
  const until = async (fn, ms = 10000) => {
    const end = Date.now() + ms;
    for (;;) {
      const v = await fn();
      if (v) return v;
      if (Date.now() > end) throw new Error('timed out');
      await new Promise((r) => setTimeout(r, 100));
    }
  };

  // Pairing: a code from A's account, single use.
  const code = (await call('POST', '/computers/pair-code', { token: a.token })).data.code;
  assert.match(code, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.equal((await call('POST', '/computers/helper/pair', { body: { code: 'ZZZZ-ZZZZ', name: 'x' } })).status, 400);
  assert.equal(await finished(helper('pair', code.toLowerCase(), '--server', root, '--name', 'Test PC')), 0);
  assert.equal((await call('POST', '/computers/helper/pair', { body: { code, name: 'again' } })).status, 400, 'codes are single-use');
  const cfg = JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8'));
  assert.match(cfg.token, /^clc_/);

  const mine = (await call('GET', '/computers', { token: a.token })).data.computers;
  assert.equal(mine.length, 1);
  assert.deepEqual(mine[0].tools.map((t) => t.name), ['echo', 'slow']);
  assert.equal((await call('GET', '/computers', { token: b.token })).data.computers.length, 0, 'B cannot see A\'s computer');
  const pc = mine[0].id;

  // Only A may send work, only to tools the PC lists, only on A's tasks.
  const send = (token, body) => call('POST', '/computers/runs', { token, body: { computerId: pc, taskId, tool: 'echo', prompt: 'hi', ...body } });
  assert.equal((await send(b.token, {})).status, 404, 'another account cannot use this computer');
  assert.equal((await send(a.token, { tool: 'rm' })).status, 400, 'only tools set up on the PC');
  assert.equal((await send(a.token, { taskId: crypto.randomUUID() })).status, 404);
  // The computer's token is not an account session.
  assert.equal((await call('GET', '/computers', { token: cfg.token })).status, 401);
  assert.equal((await call('POST', '/sync', { token: cfg.token, body: {} })).status, 401);

  const running = helper('run');
  let helperLog = '';
  running.stdout.on('data', (d) => (helperLog += d));
  const exited = finished(running);
  try {
    await until(async () => (await call('GET', '/computers', { token: a.token })).data.computers[0].online);
    const runOf = async (id) => (await call('GET', `/computers/runs?taskId=${taskId}`, { token: a.token })).data.runs.find((r) => r.id === id);

    const r1 = (await send(a.token, { prompt: 'hello <b>there</b>' })).data.run;
    assert.equal(r1.status, 'queued');
    const done = await until(async () => {
      const r = await runOf(r1.id);
      return r.status === 'done' && r;
    });
    assert.equal(done.output, 'ANSWER: HELLO <B>THERE</B>');
    assert.equal(done.computerName, 'Test PC');
    assert.equal((await call('GET', `/computers/runs?taskId=${taskId}`, { token: b.token })).data.runs.length, 0);
    // The answer was added to the task's notes, escaped, on every device.
    const pulled = (await call('POST', '/sync', { token: a.token, body: { cursors: {} } })).data.changes.tasks.find((t) => t.id === taskId);
    assert.match(pulled.notes, /^<p>Mine<\/p><h3>Answer from Test PC · echo<\/h3>/);
    assert.match(pulled.notes, /<p>ANSWER: HELLO &lt;B&gt;THERE&lt;\/B&gt;<\/p>$/);

    // Cancel a run while it is working; the helper stops it and takes the next one.
    const r2 = (await send(a.token, { tool: 'slow' })).data.run;
    await until(async () => (await runOf(r2.id)).status === 'running');
    assert.equal((await call('POST', `/computers/runs/${r2.id}/cancel`, { token: b.token })).status, 404);
    await call('POST', `/computers/runs/${r2.id}/cancel`, { token: a.token });
    const r3 = (await send(a.token, { prompt: 'next' })).data.run;
    await until(async () => (await runOf(r3.id)).status === 'done');
    assert.equal((await runOf(r2.id)).status, 'cancelled');
    assert.equal((await runOf(r3.id)).output, 'ANSWER: NEXT');

    // Unpair from Clearly: queued work is cancelled and the helper is locked out.
    const r4 = (await send(a.token, { tool: 'slow' })).data.run;
    await until(async () => (await runOf(r4.id)).status === 'running');
    assert.equal((await call('DELETE', `/computers/${pc}`, { token: b.token })).status, 404);
    assert.equal((await call('DELETE', `/computers/${pc}`, { token: a.token })).status, 200);
    assert.equal((await runOf(r4.id)).status, 'cancelled');
    assert.equal(await Promise.race([exited, new Promise((r) => setTimeout(() => r('still running'), 10000))]), 2, helperLog);
    assert.equal((await call('POST', '/computers/helper/claim', { token: cfg.token, body: {} })).status, 401);
    assert.equal((await call('GET', '/computers', { token: a.token })).data.computers.length, 0);
  } finally {
    running.kill();
  }
});

test('security: headers, session expiry, stronger password hash, safe file types', async () => {
  // Headers on API answers and on the app itself.
  const res = await fetch(`${base}/health`);
  assert.match(res.headers.get('content-security-policy'), /default-src 'self'.*script-src 'self'.*frame-ancestors 'none'/);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('x-frame-options'), 'DENY');
  assert.equal(res.headers.get('x-powered-by'), null);
  assert.equal(res.headers.get('strict-transport-security'), null, 'HSTS only over HTTPS');
  const secure = await fetch(`${base}/health`, { headers: { 'x-forwarded-proto': 'https' } });
  assert.equal(secure.headers.get('strict-transport-security'), 'max-age=31536000');

  // Sessions not used for 180 days are signed out.
  const a = await signUp();
  const hash = crypto.createHash('sha256').update(a.token).digest('hex');
  await pool.query('UPDATE sessions SET last_used_at = ? WHERE token_hash = ?', [Date.now() - 181 * 24 * 3600_000, hash]);
  assert.equal((await call('GET', '/auth/me', { token: a.token })).status, 401);
  const [left] = await pool.query('SELECT 1 FROM sessions WHERE token_hash = ?', [hash]);
  assert.equal(left.length, 0, 'the expired session is deleted');

  // New accounts use cost 12; older cost-10 hashes are upgraded at sign-in.
  const bcrypt = (await import('bcryptjs')).default;
  const [[u]] = await pool.query('SELECT password_hash FROM users WHERE id = ?', [a.user.id]);
  assert.equal(bcrypt.getRounds(u.password_hash), 12);
  await pool.query('UPDATE users SET password_hash = ? WHERE id = ?', [await bcrypt.hash('password123', 10), a.user.id]);
  assert.equal((await call('POST', '/auth/login', { body: { email: a.user.email, password: 'password123' } })).status, 200);
  const [[u2]] = await pool.query('SELECT password_hash FROM users WHERE id = ?', [a.user.id]);
  assert.equal(bcrypt.getRounds(u2.password_hash), 12);
  assert.equal((await call('POST', '/auth/login', { body: { email: 'nobody@example.com', password: 'password123' } })).status, 401);

  // A file whose stored type is not a plain media type is served as a download type.
  const b = await signUp();
  const taskId = crypto.randomUUID();
  const attId = crypto.randomUUID();
  const t0 = Date.now();
  await call('POST', '/sync', {
    token: b.token,
    body: {
      cursors: {},
      changes: {
        tasks: [{ id: taskId, listId: 'inbox', title: 'x', clientMtime: t0 }],
        attachments: [{ id: attId, taskId, filename: 'a.html', mime: 'text/html; charset=utf-8\r\nX-Evil: 1', size: 5, clientMtime: t0 }],
      },
    },
  });
  const form = new FormData();
  form.append('file', new Blob(['<b>x</b>']), 'a.html');
  assert.equal((await call('PUT', `/attachments/${attId}/file`, { token: b.token, form })).status, 200);
  await pool.query('UPDATE attachments SET mime = ? WHERE id = ?', ['text/html; charset=utf-8\r\nX-Evil: 1', attId]);
  const file = await fetch(`${base}/attachments/${attId}/file`, { headers: { authorization: `Bearer ${b.token}` } });
  assert.equal(file.status, 200);
  assert.equal(file.headers.get('content-type'), 'application/octet-stream');
  assert.equal(file.headers.get('x-evil'), null);
  assert.match(file.headers.get('content-security-policy'), /sandbox/);
});

test('helper refuses to send its key over plain http', async () => {
  const { spawnSync } = await import('node:child_process');
  const helperPath = new URL('../../helper/clearly-helper.mjs', import.meta.url).pathname;
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'clearly-helper-'));
  const r = spawnSync(process.execPath, [helperPath, 'pair', 'AAAA-BBBB', '--server', 'http://example.com'], {
    env: { ...process.env, CLEARLY_HELPER_HOME: home },
    encoding: 'utf8',
  });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /https:\/\//);
});
