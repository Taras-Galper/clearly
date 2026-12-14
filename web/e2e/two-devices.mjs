import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
import fs from 'node:fs';

const OUT = process.env.OUT_DIR || fs.mkdtempSync('/tmp/clearly-e2e-');
const URL = process.env.APP_URL || 'http://localhost:3000/';
const email = `e2e${Date.now()}@example.com`;
const errors = [];

const browser = await chromium.launch();
async function device(name, viewport = { width: 1280, height: 800 }) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && errors.push(`${name} console: ${m.text()}`));
  await page.goto(URL);
  return page;
}
const step = (s) => console.log('•', s);

// Device A works offline-first, then creates an account.
const a = await device('A');
await a.waitForSelector('#quick-add');
await a.fill('#quick-add', 'Call dentist fri 9am !');
await a.press('#quick-add', 'Enter');
await a.fill('#quick-add', 'Buy milk');
await a.press('#quick-add', 'Enter');
await a.waitForSelector('text=Call dentist');
step('quick-add works without an account');

// New list and a task filed into it via #List.
await a.click('text=New list');
await a.fill('.new-list', 'Home Reno');
await a.press('.new-list', 'Enter');
await a.fill('#quick-add', 'Pick tiles #Home_Reno tomorrow');
await a.press('#quick-add', 'Enter');
await a.waitForSelector('.task >> text=Pick tiles');
if ((await a.locator('.nav-item:has-text("Home Reno")').count()) !== 1) throw new Error('duplicate list');
step('list created once; #list filing works');

// Open the task: subtask, rich notes, attachment.
await a.click('.task >> text=Pick tiles');
await a.fill('.add-subtask', 'Measure bathroom');
await a.press('.add-subtask', 'Enter');
await a.waitForSelector('.notes.ProseMirror');
await a.click('.notes.ProseMirror');
await a.keyboard.type('Bathroom floor: ');
await a.keyboard.press('Control+b');
await a.keyboard.type('matte grey');
await a.keyboard.press('Control+b');
const file = `${OUT}/floorplan.txt`;
fs.writeFileSync(file, 'floor plan v1');
await a.setInputFiles('.files input[type=file]', file);
await a.waitForSelector('.file >> text=floorplan.txt');
await a.click('.detail-title'); // blur notes to save
await a.waitForTimeout(800);
await a.screenshot({ path: `${OUT}/a-detail.png` });
step('subtask, notes and file added');

// Sign up: local data goes to the account.
await a.click('.account');
await a.click('role=tab[name="Create account"]');
await a.fill('input[type=email]', email);
await a.fill('input[type=password]', 'password123');
await a.click('button.primary');
await a.waitForSelector('text=Sync now');
await a.waitForFunction(() => document.querySelector('.modal .sync-status')?.textContent?.startsWith('Synced'), null, { timeout: 15000 });
await a.keyboard.press('Escape');
step('account created and synced');

// Device B (a phone-sized screen) signs in and gets everything.
const b = await device('B', { width: 390, height: 844 });
await b.click('.menu-btn');
await b.click('.account');
await b.fill('input[type=email]', email);
await b.fill('input[type=password]', 'password123');
await b.click('button.primary');
await b.waitForSelector('text=Sync now');
await b.keyboard.press('Escape');
await b.waitForSelector('.task >> text=Buy milk', { timeout: 15000 });
await b.click('.menu-btn');
await b.click('.nav-item >> text=Home Reno');
await b.click('.task >> text=Pick tiles');
await b.waitForSelector('.notes strong >> text=matte grey');
await b.waitForSelector('.subtask input[value="Measure bathroom"]');
await b.waitForSelector('.file >> text=floorplan.txt');
const [download] = await Promise.all([b.waitForEvent('download'), b.click('.file [aria-label=Download]')]);
const got = fs.readFileSync(await download.path(), 'utf8');
if (got !== 'floor plan v1') throw new Error(`download mismatch: ${got}`);
await b.screenshot({ path: `${OUT}/b-phone-detail.png` });
step('device B sees list, notes, subtask and downloads the file');

// B completes a task; A sees it live without reloading.
await b.click('[aria-label=Close]');
await b.click('.menu-btn');
await b.click('.nav-item >> text=Inbox');
await b.click('.task:has-text("Buy milk") .check');
await a.click('.nav-item >> text=Inbox');
await a.waitForSelector('text=Show completed (1)', { timeout: 15000 });
step('completion on B appears on A live');

// Archive and restore.
await a.click('text=Archive completed');
await a.click('.sidebar-foot >> text=Archive');
await a.waitForSelector('.task >> text=Buy milk');
await a.screenshot({ path: `${OUT}/a-archive.png` });
await a.click('.task:has-text("Buy milk") [aria-label=Restore]');
await a.click('.nav-item >> text=Inbox');
await a.waitForSelector('.task:not(.done) >> text=Buy milk');
step('archive and restore work');

// Search covers notes.
await a.fill('#search', 'matte');
await a.waitForSelector('.task >> text=Pick tiles');
await a.fill('#search', '');
await a.click('.nav-item >> text=Today');
await a.waitForTimeout(600);
await a.screenshot({ path: `${OUT}/a-today.png` });
await a.click('.nav-item >> text=Upcoming');
await a.waitForTimeout(600);
await a.screenshot({ path: `${OUT}/a-upcoming.png` });
step('search finds text inside notes');

console.log(errors.length ? `ERRORS:\n${errors.join('\n')}` : 'no page errors');
await browser.close();
