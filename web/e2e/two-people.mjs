// Two different people sharing a list, end to end in the browser.
// Sharing has no screen yet (planned for phase 4), so this test creates the
// shared space with SQL. Set SHARE_SQL_CMD to a command that runs SQL on the
// test database, e.g. SHARE_SQL_CMD="mysql clearly_test -e".
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
const { chromium } = createRequire(import.meta.url)('playwright');

const URL = process.env.APP_URL || 'http://localhost:3000/';
const SQL = (process.env.SHARE_SQL_CMD || '').split(' ').filter(Boolean);
if (!SQL.length) throw new Error('Set SHARE_SQL_CMD, e.g. "mysql clearly_test -e"');
const errors = [];
const step = (s) => console.log('•', s);

async function api(path, token, body) {
  const res = await fetch(new globalThis.URL(`/api${path}`, URL), {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  return res.json();
}

const stamp = Date.now();
const dana = await api('/auth/register', null, { email: `dana${stamp}@example.com`, password: 'password123', name: 'Dana' });
const noa = await api('/auth/register', null, { email: `noa${stamp}@example.com`, password: 'password123', name: 'Noa' });
const spaceId = crypto.randomUUID();
const listId = crypto.randomUUID();
execFileSync(SQL[0], [
  ...SQL.slice(1),
  `INSERT INTO spaces (id, kind, name, owner_id, rev, created_at) VALUES ('${spaceId}', 'shared', 'Home', '${dana.user.id}', 0, ${stamp});
   INSERT INTO space_members (space_id, user_id, role, created_at) VALUES
     ('${spaceId}', '${dana.user.id}', 'owner', ${stamp}), ('${spaceId}', '${noa.user.id}', 'editor', ${stamp});`,
]);
await api('/sync', dana.token, {
  cursors: {},
  changes: { lists: [{ id: listId, spaceId, title: 'Shared groceries', color: '', position: 1, clientMtime: stamp }] },
});
step('two accounts share a space holding "Shared groceries"');

const browser = await chromium.launch();
async function person(name, session) {
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 760 } });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && errors.push(`${name} console: ${m.text()}`));
  await page.goto(URL);
  await page.evaluate((s) => localStorage.setItem('clearly.session', JSON.stringify(s)), session);
  await page.reload();
  return page;
}
const a = await person('Dana', dana);
const b = await person('Noa', noa);

for (const p of [a, b]) await p.click('.nav-item >> text=Shared groceries', { timeout: 15000 });
step('both people see the shared list');

// Each adds a task in the shared list; each sees the other's, live.
await a.fill('#quick-add', 'Oat milk');
await a.press('#quick-add', 'Enter');
await b.fill('#quick-add', 'Tomatoes');
await b.press('#quick-add', 'Enter');
await a.waitForSelector('.task >> text=Tomatoes', { timeout: 15000 });
await b.waitForSelector('.task >> text=Oat milk', { timeout: 15000 });
step('tasks added by either person appear for the other, live');

// Private tasks stay private.
await a.click('.nav-item >> text=Inbox');
await a.fill('#quick-add', 'Dana private note');
await a.press('#quick-add', 'Enter');
await b.waitForTimeout(2500);
await b.fill('#search', 'Dana private');
await b.waitForSelector('.empty-search h2:text-is("Nothing found")');
step("a personal task is not visible to the other person");

// The shared task was stored in the shared space, with its author.
const pulled = await api('/sync', noa.token, { cursors: {} });
const oat = pulled.changes.tasks.find((t) => t.title === 'Oat milk');
if (oat.spaceId !== spaceId) throw new Error('task not in the shared space');
if (oat.createdBy !== dana.user.id) throw new Error('wrong author');
step('new tasks in a shared list inherit its space and record who made them');

console.log(errors.length ? `ERRORS:\n${errors.join('\n')}` : 'no page errors');
await browser.close();
