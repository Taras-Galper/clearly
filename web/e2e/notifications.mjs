// Push notifications in the browser: the Settings switch, the service worker
// showing a pushed notification, and a notification opening its task.
// Needs the app running with VAPID keys set (npm run build && npm start).
//
// Headless Chromium has no push service, so the page's PushManager is replaced
// by a stand-in that hands out a fake push address; the server stores it like
// a real one. Pushes are then delivered to the real service worker through
// the DevTools protocol.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const { chromium } = createRequire(import.meta.url)('playwright');

const OUT = process.env.OUT_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'clearly-notify-'));
const URL = process.env.APP_URL || 'http://localhost:3000/';
const ORIGIN = new globalThis.URL(URL).origin;
const email = `notify${Date.now()}@example.com`;
const errors = [];
const step = (s) => console.log('•', s);
const fail = (m) => {
  throw new Error(m);
};

const key = await (await fetch(new globalThis.URL('/api/push/key', URL))).json();
if (!key.publicKey) fail('start the server with VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY set');

// Full Chromium: the stripped-down headless shell refuses notifications.
const browser = await chromium.launch({ channel: 'chromium' });
const ctx = await browser.newContext({ viewport: { width: 1360, height: 820 }, deviceScaleFactor: 1 });
await ctx.grantPermissions(['notifications'], { origin: ORIGIN });
await ctx.addInitScript(() => {
  let current = null;
  PushManager.prototype.subscribe = async function (opts) {
    const id = Math.random().toString(36).slice(2);
    current = {
      endpoint: `https://fcm.googleapis.com/fcm/send/e2e-${id}`,
      options: { applicationServerKey: new Uint8Array(opts.applicationServerKey).buffer },
      toJSON() {
        return { endpoint: this.endpoint, keys: { p256dh: 'B' + 'A'.repeat(86), auth: 'A'.repeat(22) } };
      },
      async unsubscribe() {
        current = null;
        return true;
      },
    };
    return current;
  };
  PushManager.prototype.getSubscription = async () => current;
});

const page = await ctx.newPage();
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => m.type() === 'error' && errors.push(`console: ${m.text()}`));
const calls = [];
page.on('response', (r) => {
  const u = new globalThis.URL(r.url());
  if (u.pathname.startsWith('/api/push/') && r.request().method() === 'POST') calls.push(`${u.pathname} ${r.status()}`);
});
const waitCall = async (what) => {
  for (let i = 0; i < 50 && !calls.includes(what); i++) await page.waitForTimeout(100);
  if (!calls.includes(what)) fail(`expected ${what}, saw ${calls.join(', ')}`);
};

await page.goto(URL);
await page.evaluate(() => navigator.serviceWorker.ready);
await page.click('.account');
await page.click('role=tab[name="Create account"]');
await page.fill('input[type=email]', email);
await page.fill('input[type=password]', 'password123');
await page.click('button.primary');

// Settings: one switch, nothing else.
const sw = page.locator('role=switch[name="Notifications"]');
await sw.waitFor();
if ((await sw.getAttribute('aria-checked')) !== 'false') fail('switch should start off');
const rowText = (await page.locator('.switch-row').innerText()).trim();
if (rowText !== 'Notifications') fail(`extra text next to the switch: ${JSON.stringify(rowText)}`);
await sw.click();
await waitCall('/api/push/subscribe 201');
await page.waitForSelector('role=switch[name="Notifications"][checked=true]');
await page.locator('.switch-row').scrollIntoViewIfNeeded();
await page.screenshot({ path: path.join(OUT, 'settings-on.png') });
step('Settings → Notifications switches on, and the server stores the subscription');

// Reopening Settings still shows it on.
await page.keyboard.press('Escape');
await page.click('.account');
await page.waitForSelector('role=switch[name="Notifications"][checked=true]');
await page.keyboard.press('Escape');

// A task to be reminded about.
await page.fill('.quick-add input', 'Call the plumber');
await page.press('.quick-add input', 'Enter');
await page.waitForSelector('.task-title:text-is("Call the plumber")');
const taskId = await page.evaluate(
  () =>
    new Promise((resolve, reject) => {
      const open = indexedDB.open('clearly');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const all = open.result.transaction('tasks').objectStore('tasks').getAll();
        all.onsuccess = () => resolve(all.result.find((t) => t.title === 'Call the plumber')?.id);
      };
    }),
);
if (!taskId) fail('no task id');

// The service worker shows a pushed notification.
const cdp = await ctx.newCDPSession(page);
const registrationId = await new Promise((resolve) => {
  cdp.on('ServiceWorker.workerRegistrationUpdated', ({ registrations }) => {
    const r = registrations.find((x) => x.scopeURL.startsWith(ORIGIN) && !x.isDeleted);
    if (r) resolve(r.registrationId);
  });
  cdp.send('ServiceWorker.enable');
});
const payload = { title: 'Call the plumber', body: '09:30 · Inbox', tag: `task-${taskId}`, taskId, url: `/?task=${taskId}` };
await cdp.send('ServiceWorker.deliverPushMessage', { origin: ORIGIN, registrationId, data: JSON.stringify(payload) });
let shown = [];
for (let i = 0; i < 50 && !shown.length; i++) {
  await page.waitForTimeout(100);
  shown = await page.evaluate(async () =>
    (await (await navigator.serviceWorker.ready).getNotifications()).map((n) => ({ title: n.title, body: n.body, icon: n.icon, data: n.data })),
  );
}
if (!shown.length) fail('no notification shown');
const n = shown[0];
if (n.title !== 'Call the plumber' || n.body !== '09:30 · Inbox' || !n.icon.endsWith('/icon-192.png') || n.data.taskId !== taskId)
  fail(`notification: ${JSON.stringify(n)}`);
if (n.data.url !== `/?task=${taskId}`) fail(`url: ${n.data.url}`);
step('a push shows a notification with the task, its time and list, and the app icon');

// A push may only ever point at this app.
await cdp.send('ServiceWorker.deliverPushMessage', {
  origin: ORIGIN,
  registrationId,
  data: JSON.stringify({ title: 'Elsewhere', tag: 'x', url: 'https://evil.example/' }),
});
let other;
for (let i = 0; i < 50 && !other; i++) {
  await page.waitForTimeout(100);
  other = (await page.evaluate(async () => (await (await navigator.serviceWorker.ready).getNotifications({ tag: 'x' })).map((x) => x.data)))[0];
}
if (other?.url !== '/') fail(`outside link kept: ${JSON.stringify(other)}`);
step('links to other sites in a push are replaced by the app itself');

// Tapping it with Clearly open: the service worker messages the page.
await page.evaluate((id) => navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'clearly:open-task', taskId: id } })), taskId);
await page.waitForSelector('.detail .detail-title');
if ((await page.locator('.detail .detail-title').inputValue().catch(() => page.locator('.detail .detail-title').textContent())) !== 'Call the plumber')
  fail('wrong task opened');
await page.keyboard.press('Escape');
await page.waitForSelector('.detail', { state: 'detached' });
step('tapping the notification with Clearly open opens the task');

// Tapping it with Clearly closed opens /?task=ID.
await page.goto(new globalThis.URL(`/?task=${taskId}`, URL).href);
await page.waitForSelector('.detail .detail-title');
if (new globalThis.URL(page.url()).search !== '') fail(`address not cleaned: ${page.url()}`);
await page.screenshot({ path: path.join(OUT, 'opened-task.png') });
step('tapping it with Clearly closed opens the app on the task');

// Switching off. (A fresh page load lost the stand-in subscription, so switch on first.)
await page.keyboard.press('Escape');
await page.click('.account');
await sw.click();
await waitCall('/api/push/subscribe 201');
calls.length = 0;
await page.waitForSelector('role=switch[name="Notifications"][checked=true]');
await sw.click();
await waitCall('/api/push/unsubscribe 200');
await page.waitForSelector('role=switch[name="Notifications"][checked=false]');
step('switching off tells the server to stop');

// Signing out stops notifications for this device.
await sw.click();
await page.waitForSelector('role=switch[name="Notifications"][checked=true]');
calls.length = 0;
page.once('dialog', (d) => d.accept());
await page.click('button:has-text("Sign out")');
await waitCall('/api/push/unsubscribe 200');
step('signing out switches notifications off on this device');

await browser.close();
if (errors.length) fail(`page errors:\n${errors.join('\n')}`);
console.log(`notifications: all good (screenshots in ${OUT})`);
