// Telegram bot: the webhook's secret, the allowed-users setting, linking, and
// messages becoming tasks. A stand-in replaces Telegram's own servers.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.REGISTER_PER_HOUR = '10000';
process.env.UPLOAD_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'clearly-up-'));
// A made-up token and made-up Telegram IDs, for this test only.
const TOKEN = `123456789:${crypto.randomBytes(24).toString('base64url')}`;
const ALLOWED = 700000001;
const ALSO_ALLOWED = 700000002;
const STRANGER = 700000099;
process.env.TELEGRAM_BOT_TOKEN = TOKEN;
process.env.TELEGRAM_ALLOWED_USERS = `${ALLOWED}, ${ALSO_ALLOWED}`;
process.env.TELEGRAM_BOT_USERNAME = 'clearly_test_bot';
process.env.PUBLIC_URL = 'https://clearly.example';
const SECRET = crypto.createHmac('sha256', TOKEN).update('clearly-telegram-webhook').digest('hex');

const { migrate, pool } = await import('../src/db.js');
const { createApp } = await import('../src/app.js');
const tg = await import('../src/telegram.js');
const { messageToDraft, findDue } = await import('../src/duetext.js');

let server, base;
const files = new Map(); // file_id -> bytes the stand-in Telegram serves
const telegramCalls = [];
const webhookInfo = { url: '', pending_update_count: 0 }; // what the stand-in Telegram reports
before(async () => {
  await migrate();
  // Earlier runs against the same database linked these made-up IDs.
  await pool.query('DELETE FROM telegram_accounts WHERE telegram_id IN (?)', [[ALLOWED, ALSO_ALLOWED, STRANGER].map(String)]);
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}/api`;
  tg.setTelegramFetch(async (url, init) => {
    assert.ok(url.startsWith(`https://api.telegram.org/`), url);
    const u = new URL(url);
    if (u.pathname.startsWith('/file/bot')) {
      const bytes = files.get(u.pathname.split('/').pop());
      telegramCalls.push({ method: 'file', token: u.pathname.split('/')[2].slice(3) });
      return new Response(bytes, { status: bytes ? 200 : 404 });
    }
    const [, botPart, method] = u.pathname.split('/');
    const token = botPart.slice(3);
    const body = JSON.parse(init.body);
    telegramCalls.push({ method, body, token });
    // Telegram turns down tokens of bots that don't exist.
    if (token.startsWith('999')) return Response.json({ ok: false, error_code: 401, description: 'Unauthorized' }, { status: 401 });
    if (method === 'getMe') return Response.json({ ok: true, result: { id: Number(token.split(':')[0]), is_bot: true, username: `bot${token.split(':')[0]}_bot` } });
    if (method === 'setWebhook') webhookInfo.url = body.url;
    if (method === 'getWebhookInfo') return Response.json({ ok: true, result: { ...webhookInfo } });
    if (method === 'getFile') return Response.json({ ok: true, result: { file_id: body.file_id, file_path: `photos/${body.file_id}` } });
    return Response.json({ ok: true, result: true });
  });
});
after(async () => {
  server.close();
  await pool.end();
});

/** Posts an update; data is the reply the bot sent with sendMessage, or {}. */
async function post(url, body, headers) {
  const from = telegramCalls.length;
  const r = await call('POST', url, { body, headers });
  const sent = telegramCalls.slice(from).filter((c) => c.method === 'sendMessage');
  assert.ok(sent.length <= 1, 'one reply per update');
  assert.ok(r.status !== 200 || (r.data && Object.keys(r.data).length === 0), 'the webhook answers with an empty body');
  return r.status === 200 ? { status: r.status, data: sent[0]?.body ?? {}, token: sent[0]?.token } : r;
}
async function call(method, url, { token, body, headers = {} } = {}) {
  const h = { ...headers };
  if (token) h.authorization = `Bearer ${token}`;
  if (body) h['content-type'] = 'application/json';
  const res = await fetch(base + url, { method, headers: h, body: body && JSON.stringify(body) });
  const type = res.headers.get('content-type') || '';
  return { status: res.status, data: type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer()) };
}
async function signUp() {
  const email = `tg${crypto.randomBytes(4).toString('hex')}@example.com`;
  const r = await call('POST', '/auth/register', { body: { email, password: 'password123' } });
  assert.equal(r.status, 201);
  return r.data;
}

let updateId = Math.floor(Math.random() * 1e9);
const SENT = Math.floor(Date.parse('2026-12-14T08:00:00Z') / 1000); // 10:00 in Jerusalem
function update(fromId, message = {}, chatType = 'private') {
  return {
    update_id: ++updateId,
    message: {
      message_id: updateId,
      date: SENT,
      from: { id: fromId, is_bot: false, first_name: 'Taras' },
      chat: { id: fromId, type: chatType },
      ...message,
    },
  };
}
const hook = (body, secret = SECRET) =>
  post('/telegram/webhook', body, secret ? { 'x-telegram-bot-api-secret-token': secret } : {});
async function tasksOf(token) {
  const r = await call('POST', '/sync', { token, body: { cursors: {}, changes: {} } });
  return { tasks: r.data.changes.tasks.filter((t) => !t.deleted), attachments: r.data.changes.attachments };
}
async function linkUser(account, telegramId) {
  const code = await call('POST', '/telegram/link', { token: account.token, body: { tz: 'Asia/Jerusalem' } });
  assert.equal(code.status, 201);
  const r = await hook(update(telegramId, { text: `/start ${code.data.code}` }));
  assert.match(r.data.text, /^Linked to Clearly/);
}

test('telegram: dates and titles from message text', () => {
  const now = new Date('2026-12-14T08:00:00Z');
  const tz = 'Asia/Jerusalem';
  const d = (t) => messageToDraft(t, now, tz);
  assert.deepEqual(d('Call the plumber tomorrow at 9am'), { title: 'Call the plumber', dueDate: '2026-12-15', dueTime: '09:00', notesText: '' });
  assert.deepEqual(d('Pay rent 20/12'), { title: 'Pay rent', dueDate: '2026-12-20', dueTime: null, notesText: '' }, 'day first');
  assert.equal(d('Order cabinets Dec 20').dueDate, '2026-12-20');
  assert.equal(d('Tiles delivery friday').dueDate, '2026-12-18');
  assert.equal(d('Buy milk').dueDate, null);
  // WhatsApp copies: the sent-at stamp is not a due date.
  const wa = d('[14/12/2026, 10:12] Dana: bring the tiles\n[14/12/2026, 10:13] Dana: thanks');
  assert.equal(wa.title, 'bring the tiles');
  assert.equal(wa.dueDate, null);
  assert.equal(d('14/12/2026, 10:12 - Dana: site visit on tuesday').dueDate, '2026-12-15');
  // Hebrew, Ukrainian and Russian "today/tomorrow".
  assert.deepEqual([d('להתקשר לאינסטלטור מחר').title, d('להתקשר לאינסטלטור מחר').dueDate], ['להתקשר לאינסטלטור', '2026-12-15']);
  assert.equal(d('Подзвонити сьогодні').dueDate, '2026-12-14');
  assert.equal(d('Позвонить послезавтра').dueDate, '2026-12-16');
  // Late in the evening, "tomorrow" follows the person's own calendar, not UTC's.
  assert.equal(findDue('tomorrow', new Date('2026-12-14T22:30:00Z'), 'Asia/Jerusalem').dueDate, '2026-12-16');
  assert.equal(findDue('tomorrow', new Date('2026-12-14T22:30:00Z'), 'UTC').dueDate, '2026-12-15');
  // Long first lines are cut, and the full text goes to the notes.
  const long = d('x'.repeat(300));
  assert.equal(long.title.length, 200);
  assert.equal(long.notesText.length, 300);
});

test('telegram: webhook secret, allowed users only, private chats only', async () => {
  assert.equal((await hook(update(ALLOWED, { text: 'hi' }), null)).status, 401, 'no secret');
  assert.equal((await hook(update(ALLOWED, { text: 'hi' }), 'x'.repeat(64))).status, 401, 'wrong secret');
  // A stranger gets no answer at all, even for /start.
  assert.deepEqual((await hook(update(STRANGER, { text: '/start' }))).data, {});
  assert.deepEqual((await hook(update(STRANGER, { text: 'Buy milk' }))).data, {});
  // An allowed person who hasn't linked yet is told how.
  const r = await hook(update(ALSO_ALLOWED, { text: 'Buy milk' }));
  assert.ok(r.token, 'the reply went out as a sendMessage call');
  assert.equal(r.data.chat_id, ALSO_ALLOWED);
  assert.match(r.data.text, /not linked/);
  // Groups are ignored, even from an allowed person.
  assert.deepEqual((await hook(update(ALLOWED, { text: 'Buy milk' }, 'group'))).data, {});
});

test('telegram: linking needs a fresh code from the account, used once, by an allowed person', async () => {
  const a = await signUp();
  assert.equal((await call('POST', '/telegram/link', { body: {} })).status, 401);
  const st = await call('GET', '/telegram', { token: a.token });
  assert.deepEqual(st.data, { enabled: true, own: null, bot: 'clearly_test_bot', linked: [] });
  const code = await call('POST', '/telegram/link', { token: a.token, body: { tz: 'Asia/Jerusalem' } });
  assert.equal(code.data.url, `https://t.me/clearly_test_bot?start=${code.data.code}`);
  // A stranger holding the code gets nowhere, and doesn't use it up.
  assert.deepEqual((await hook(update(STRANGER, { text: `/start ${code.data.code}` }))).data, {});
  assert.match((await hook(update(ALLOWED, { text: `/start ${code.data.code}` }))).data.text, /^Linked to Clearly/);
  // Used once only.
  assert.match((await hook(update(ALSO_ALLOWED, { text: `/start ${code.data.code}` }))).data.text, /expired/);
  assert.match((await hook(update(ALSO_ALLOWED, { text: '/start not-a-real-code' }))).data.text, /expired/);
  // An old code no longer works.
  const old = await call('POST', '/telegram/link', { token: a.token, body: {} });
  await pool.query('UPDATE telegram_link_codes SET expires_at = 1 WHERE user_id = ?', [a.user.id]);
  assert.match((await hook(update(ALSO_ALLOWED, { text: `/start ${old.data.code}` }))).data.text, /expired/);
  const linked = (await call('GET', '/telegram', { token: a.token })).data.linked;
  assert.deepEqual(linked.map((l) => l.name), ['Taras']);
});

test('telegram: a message becomes a task in the Inbox, with its due date, once', async () => {
  const a = await signUp();
  const b = await signUp();
  await linkUser(a, ALLOWED);
  const u = update(ALLOWED, { text: 'Call the plumber tomorrow at 9am' });
  const r = await hook(u);
  assert.equal(r.data.text, 'Added to Inbox: Call the plumber\nDue Tue 15 Dec, 09:00');
  // Telegram resending the same update doesn't make a second task.
  assert.deepEqual((await hook(u)).data, {});
  const { tasks } = await tasksOf(a.token);
  assert.equal(tasks.length, 1);
  assert.deepEqual(
    [tasks[0].title, tasks[0].listId, tasks[0].dueDate, tasks[0].dueTime, tasks[0].done],
    ['Call the plumber', 'inbox', '2026-12-15', '09:00', false],
  );
  assert.equal((await tasksOf(b.token)).tasks.length, 0, 'nobody else gets it');

  // A forwarded WhatsApp conversation keeps everything in the notes.
  await hook(
    update(ALLOWED, {
      text: '[14/12/2026, 10:12] Dana: Bring the tiles friday <b>please</b>\n[14/12/2026, 10:13] Dana: 3 boxes',
      forward_origin: { type: 'user', date: SENT, sender_user: { id: 5, first_name: 'Dana', is_bot: false } },
    }),
  );
  const fwd = (await tasksOf(a.token)).tasks.find((t) => t.title.startsWith('Bring the tiles'));
  assert.equal(fwd.title, 'Bring the tiles <b>please</b>', 'kept as text');
  assert.equal(fwd.dueDate, '2026-12-18');
  assert.match(fwd.notes, /Forwarded from Dana/);
  assert.match(fwd.notes, /3 boxes/);
  assert.doesNotMatch(fwd.notes, /<b>/, 'markup in messages is shown as text, not run');

  // Unlinking from Settings stops it.
  await call('DELETE', '/telegram/link', { token: a.token });
  assert.match((await hook(update(ALLOWED, { text: 'One more' }))).data.text, /not linked/);
});

test('telegram: photos and files are attached; an album becomes one task', async () => {
  const a = await signUp();
  await linkUser(a, ALSO_ALLOWED);
  files.set('ph1', crypto.randomBytes(2000));
  files.set('ph2', crypto.randomBytes(3000));
  files.set('doc1', Buffer.from('%PDF-1.4 quote'));
  const album = `album-${crypto.randomUUID()}`;
  const photo = (id) => [{ file_id: `${id}-small`, file_size: 10, width: 90, height: 90 }, { file_id: id, file_size: files.get(id).length, width: 1280, height: 960 }];
  const r1 = await hook(update(ALSO_ALLOWED, { media_group_id: album, photo: photo('ph1'), caption: 'Kitchen wall 20/12' }));
  assert.equal(r1.data.text, 'Added to Inbox: Kitchen wall\nDue Sun 20 Dec');
  assert.deepEqual((await hook(update(ALSO_ALLOWED, { media_group_id: album, photo: photo('ph2') }))).data, {}, 'one reply per album');
  await hook(update(ALSO_ALLOWED, { document: { file_id: 'doc1', file_name: 'quote.pdf', mime_type: 'application/pdf', file_size: files.get('doc1').length } }));
  // A file over Telegram's 20 MB limit is noted, not fetched.
  await hook(update(ALSO_ALLOWED, { document: { file_id: 'big', file_name: 'site.mov', mime_type: 'video/quicktime', file_size: 50 * 1024 * 1024 } }));

  const { tasks, attachments } = await tasksOf(a.token);
  const wall = tasks.find((t) => t.title === 'Kitchen wall');
  const wallFiles = attachments.filter((x) => x.taskId === wall.id);
  assert.equal(wallFiles.length, 2);
  const got = await call('GET', `/attachments/${wallFiles.find((x) => x.size === 3000).id}/file`, { token: a.token });
  assert.deepEqual(got.data, files.get('ph2'));
  const quote = tasks.find((t) => t.title === 'quote.pdf');
  assert.equal(attachments.find((x) => x.taskId === quote.id).mime, 'application/pdf');
  const big = tasks.find((t) => t.title === 'site.mov');
  assert.match(big.notes, /could not be attached/);
  assert.equal(attachments.filter((x) => x.taskId === big.id).length, 0);
  assert.ok(!telegramCalls.some((c) => c.method === 'getFile' && c.body.file_id === 'big'));
});

test('telegram: off without a token', async () => {
  try {
    assert.equal(tg.configureTelegram({}), false);
    assert.equal((await hook(update(ALLOWED, { text: 'hi' }))).status, 404);
    const a = await signUp();
    assert.deepEqual((await call('GET', '/telegram', { token: a.token })).data, { enabled: false, own: null });
    assert.equal(tg.configureTelegram({ TELEGRAM_BOT_TOKEN: 'nonsense' }), false);
  } finally {
    assert.equal(tg.configureTelegram(process.env), true);
  }
  // Nobody allowed: the bot ignores everyone.
  tg.configureTelegram({ ...process.env, TELEGRAM_ALLOWED_USERS: '' });
  assert.deepEqual((await hook(update(ALLOWED, { text: '/start' }))).data, {});
  tg.configureTelegram(process.env);
});

test('telegram: an account connects its own bot from Settings', async () => {
  const a = await signUp();
  const b = await signUp();
  const own = `${100000 + Math.floor(Math.random() * 899999)}:${crypto.randomBytes(27).toString('base64url')}`;
  const put = (acct, body) => call('PUT', '/telegram/bot', { token: acct?.token, body });
  assert.equal((await put(null, { token: own, allowed: '700000005' })).status, 401);
  assert.equal((await put(a, { token: 'not a token', allowed: '700000005' })).status, 400);
  assert.match((await put(a, { token: own, allowed: 'me' })).data.error, /user ID/, 'someone must be allowed');
  assert.match((await put(a, { token: `999${own.slice(3)}`, allowed: '700000005' })).data.error, /didn’t accept/);

  telegramCalls.length = 0;
  const ok = await put(a, { token: own, allowed: '700000005, 700000006', tz: 'Asia/Jerusalem' });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.deepEqual(ok.data.own, { username: `bot${own.split(':')[0]}_bot`, allowed: ['700000005', '700000006'], stranger: null, lastMessageAt: null });
  const hook = telegramCalls.find((c) => c.method === 'setWebhook');
  assert.equal(hook.token, own);
  const id = /^https:\/\/clearly\.example\/api\/telegram\/hook\/([0-9a-f]{32})$/.exec(hook.body.url)?.[1];
  assert.ok(id, hook.body.url);
  assert.match(hook.body.secret_token, /^[0-9a-f]{64}$/);
  // The token never comes back to the app.
  const status = await call('GET', '/telegram', { token: a.token });
  assert.ok(!JSON.stringify(status.data).includes(own.split(':')[1]));
  assert.equal(status.data.own.username, ok.data.own.username);
  // Nobody else can take the same bot.
  assert.equal((await put(b, { token: own, allowed: '700000007' })).status, 409);

  const send = (fromId, message, secret = hook.body.secret_token) =>
    post(`/telegram/hook/${id}`, update(fromId, message), { 'x-telegram-bot-api-secret-token': secret });
  assert.equal((await send(700000005, { text: 'hi' }, SECRET)).status, 401, "another bot's secret doesn't fit");
  assert.deepEqual((await send(700000099, { text: 'Buy milk' })).data, {}, 'strangers are ignored');
  assert.match((await send(700000005, { text: '/start' })).data.text, /^Connected to Clearly/);
  const r = await send(700000006, { text: 'Order tiles friday' });
  assert.equal(r.token, own, "the account's own bot sends the reply");
  assert.equal(r.data.text, 'Added to Inbox: Order tiles\nDue Fri 18 Dec');
  files.set('own1', crypto.randomBytes(500));
  telegramCalls.length = 0;
  await send(700000005, { photo: [{ file_id: 'own1', file_size: 500 }], caption: 'Site photo' });
  assert.ok(telegramCalls.filter((c) => c.method === 'getFile' || c.method === 'file').every((c) => c.token === own), "files come through the account's own bot");
  const { tasks, attachments } = await tasksOf(a.token);
  assert.deepEqual(tasks.map((t) => t.title).sort(), ['Order tiles', 'Site photo']);
  assert.equal(tasks.find((t) => t.title === 'Order tiles').dueDate, '2026-12-18');
  assert.equal(attachments.length, 1);
  assert.equal((await tasksOf(b.token)).tasks.length, 0);

  // Settings shows what went wrong: who was turned away, and Telegram's own report.
  webhookInfo.last_error_date = Math.floor(Date.now() / 1000) - 60;
  webhookInfo.last_error_message = 'Wrong response from the webhook: 502 Bad Gateway';
  webhookInfo.pending_update_count = 3;
  let st = (await call('GET', '/telegram', { token: a.token })).data.own;
  assert.equal(st.stranger, '700000099');
  assert.ok(st.lastMessageAt > Date.now() - 60_000);
  assert.deepEqual(st.health, { hooked: true, pending: 3, lastError: 'Wrong response from the webhook: 502 Bad Gateway', lastErrorAt: webhookInfo.last_error_date * 1000 });
  assert.equal((await call('POST', '/telegram/bot/allow', { token: a.token, body: { id: '700000123' } })).status, 400, 'only the ID the bot saw');
  assert.equal((await call('POST', '/telegram/bot/allow', { token: b.token, body: { id: '700000099' } })).status, 400, "not someone else's bot");
  const allowedNow = await call('POST', '/telegram/bot/allow', { token: a.token, body: { id: '700000099' } });
  assert.deepEqual(allowedNow.data.own.allowed, ['700000005', '700000006', '700000099']);
  assert.equal(allowedNow.data.own.stranger, null);
  assert.match((await send(700000099, { text: 'Hello' })).data.text, /^Added to Inbox: Hello/);
  // Reconnecting points Telegram at us again with a fresh secret.
  const oldSecret = hook.body.secret_token;
  telegramCalls.length = 0;
  const again = await call('POST', '/telegram/bot/reconnect', { token: a.token });
  assert.equal(again.status, 200);
  const rehook = telegramCalls.find((c) => c.method === 'setWebhook');
  assert.equal(rehook.body.url, hook.body.url);
  assert.notEqual(rehook.body.secret_token, oldSecret);
  assert.equal((await send(700000005, { text: 'hi' }, oldSecret)).status, 401, 'the old secret stops working');
  hook.body.secret_token = rehook.body.secret_token;
  assert.equal((await call('POST', '/telegram/bot/reconnect', { token: b.token })).status, 404);

  // Disconnecting stops it and tells Telegram.
  telegramCalls.length = 0;
  await call('DELETE', '/telegram/bot', { token: a.token });
  assert.ok(telegramCalls.some((c) => c.method === 'deleteWebhook' && c.token === own));
  assert.equal((await send(700000005, { text: 'After' })).status, 404);
  assert.equal((await call('GET', '/telegram', { token: a.token })).data.own, null);
});
