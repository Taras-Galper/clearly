// Board view end to end: columns, cards, drag and drop, covers, sync to a
// second device. Needs the app running (npm run build && npm start).
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
const { chromium } = createRequire(import.meta.url)('playwright');

const OUT = process.env.OUT_DIR || fs.mkdtempSync('/tmp/clearly-board-');
const URL = process.env.APP_URL || 'http://localhost:3000/';
const IMAGE = process.env.COVER_IMAGE; // optional PNG/JPEG for a card cover
const email = `board${Date.now()}@example.com`;
const errors = [];
const step = (s) => console.log('•', s);

const browser = await chromium.launch();
async function device(name, opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 800 }, deviceScaleFactor: 2, ...opts });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && errors.push(`${name} console: ${m.text()}`));
  await page.goto(URL);
  return page;
}
const column = (p, title) => p.locator('.column', { has: p.locator(`.column-title:text-is("${title}")`) });

const a = await device('A');
await a.click('text=New list');
await a.fill('.new-list', 'Kitchen Reno');
await a.press('.new-list', 'Enter');
await a.click('role=tab[name="Board"]');
await a.waitForSelector('.column-title:text-is("Doing")');
if ((await a.locator('.column').count()) !== 3) throw new Error('expected 3 default columns');
step('switching to Board creates To do / Doing / Done');

async function addCards(col, titles) {
  await column(a, col).locator('.add-card').click();
  for (const t of titles) {
    await a.keyboard.type(t);
    await a.keyboard.press('Enter');
  }
  await a.keyboard.press('Escape');
}
await addCards('To do', ['Pick tiles tomorrow !', 'Measure for cabinets', 'Get plumber quote fri']);
await addCards('Doing', ['Order sink', 'Demolish old counter']);
await addCards('Done', ['Choose paint colour']);
const todoTitles = await column(a, 'To do').locator('.card-title').allTextContents();
if (todoTitles.join('|') !== 'Pick tiles|Measure for cabinets|Get plumber quote') throw new Error(`order: ${todoTitles}`);
step('cards added in order; quick-add parsing works on cards');

// Rich card: steps, a file, a cover image, notes.
await a.click('.card-title:text-is("Pick tiles")');
for (const s of ['Visit showroom', 'Get samples', 'Decide']) {
  await a.fill('.add-subtask', s);
  await a.press('.add-subtask', 'Enter');
}
await a.click('.subtask:has(input[value="Visit showroom"]) .check');
if (IMAGE) await a.setInputFiles('.files input[type=file]', IMAGE);
await a.waitForSelector('.notes.ProseMirror');
await a.click('.notes.ProseMirror');
await a.keyboard.type('Matte grey, 60×60');
await a.click('[aria-label=Close]');
await a.click('.card-title:text-is("Order sink")');
await a.click('.detail [aria-label=Close]');
step('steps, notes and a cover image added');

// Drag "Get plumber quote" into Doing, between the two cards there.
await a.locator('.card', { hasText: 'Get plumber quote' }).dragTo(column(a, 'Doing').locator('.card', { hasText: 'Demolish old counter' }), {
  targetPosition: { x: 40, y: 5 },
});
await a.waitForTimeout(300);
const doing = await column(a, 'Doing').locator('.card-title').allTextContents();
if (doing.join('|') !== 'Order sink|Get plumber quote|Demolish old counter') throw new Error(`drag result: ${doing}`);
step('drag and drop moves a card between columns, in place');

// Column reorder: drag "Done" before "Doing".
await column(a, 'Done').locator('.column-head').dragTo(column(a, 'Doing').locator('.column-head'), { targetPosition: { x: 10, y: 10 } });
await a.waitForTimeout(300);
const order = await a.locator('.column-title').allTextContents();
if (order.join('|') !== 'To do|Done|Doing') throw new Error(`column order: ${order}`);
await column(a, 'Done').locator('.column-head').dragTo(a.locator('.add-column'), { targetPosition: { x: 10, y: 10 } });
await a.waitForTimeout(300);
step('columns can be reordered by dragging');

// Add and rename a column.
await a.click('.add-column');
await a.keyboard.type('Waiting');
await a.keyboard.press('Enter');
await a.waitForSelector('.column-title:text-is("Waiting")');
await column(a, 'Waiting').locator('.column-title').click();
await a.fill('.column-title-input', 'Waiting on others');
await a.press('.column-title-input', 'Enter');
await a.waitForSelector('.column-title:text-is("Waiting on others")');
step('new column added and renamed');

// Complete a card from the board.
await a.locator('.card', { hasText: 'Choose paint colour' }).hover();
await a.locator('.card', { hasText: 'Choose paint colour' }).locator('.card-check').click();
await a.waitForSelector('.card.done:has-text("Choose paint colour")');
await a.mouse.move(5, 5);
await a.waitForTimeout(500);
await a.screenshot({ path: path.join(OUT, 'board-desktop.png') });
step('card completed from the board');

// Sign up and check a second device sees the same board.
await a.click('.account');
await a.click('role=tab[name="Create account"]');
await a.fill('input[type=email]', email);
await a.fill('input[type=password]', 'password123');
await a.click('button.primary');
await a.waitForFunction(() => document.querySelector('.modal .sync-status')?.textContent?.startsWith('Synced'), null, { timeout: 15000 });
await a.keyboard.press('Escape');

const b = await device('B', { viewport: { width: 390, height: 844 }, colorScheme: 'dark' });
await b.click('.menu-btn');
await b.click('.account');
await b.fill('input[type=email]', email);
await b.fill('input[type=password]', 'password123');
await b.click('button.primary');
await b.waitForSelector('text=Sync now');
await b.keyboard.press('Escape');
await b.click('.menu-btn');
await b.click('.nav-item >> text=Kitchen Reno');
await b.waitForSelector('.column-title:text-is("Waiting on others")', { timeout: 15000 });
const bDoing = await column(b, 'Doing').locator('.card-title').allTextContents();
if (bDoing.join('|') !== 'Order sink|Get plumber quote|Demolish old counter') throw new Error(`B doing: ${bDoing}`);
step('second device shows the same board, columns and order');

// Live: move a card on B with the column picker (touch-friendly), A follows.
await column(b, 'To do').locator('.card-title:text-is("Measure for cabinets")').click();
const doingId = await b.locator('select[aria-label=Column] option', { hasText: 'Doing' }).getAttribute('value');
await b.selectOption('select[aria-label=Column]', doingId);
await b.click('.detail [aria-label=Close]');
await column(a, 'Doing').locator('.card-title:text-is("Measure for cabinets")').waitFor({ timeout: 15000 });
step('moving a card on the phone shows up live on the desktop');
await b.waitForTimeout(500);
await b.screenshot({ path: path.join(OUT, 'board-phone-dark.png') });

// Touch: press-and-hold a card and drag it with a finger (native drag ignores
// touch). Reorder within "Doing", which has three known cards, top to bottom.
await a.keyboard.press('Escape');
const doingCol = column(a, 'Doing');
const before = (await doingCol.locator('.card-title').allInnerTexts()).map((t) => t.trim());
const lastText = before[before.length - 1];
await doingCol.locator('.card[data-card]').last().scrollIntoViewIfNeeded();
const fromBox = await doingCol.locator('.card[data-card]').last().boundingBox();
const topBox = await doingCol.locator('.card[data-card]').first().boundingBox();
const from = { x: fromBox.x + fromBox.width / 2, y: fromBox.y + fromBox.height / 2 };
const to = { x: topBox.x + topBox.width / 2, y: topBox.y + 2 };
await a.evaluate(async ({ from, to }) => {
  const el = document.elementFromPoint(from.x, from.y).closest('.card');
  const ev = (t, type, x, y) => t.dispatchEvent(new PointerEvent(type, { pointerId: 1, pointerType: 'touch', clientX: x, clientY: y, bubbles: true, cancelable: true, isPrimary: true }));
  ev(el, 'pointerdown', from.x, from.y);
  await new Promise((r) => setTimeout(r, 260)); // long-press picks the card up
  if (!document.body.classList.contains('board-dragging')) throw new Error('touch long-press did not start a drag');
  for (let i = 1; i <= 14; i++) { ev(window, 'pointermove', from.x + ((to.x - from.x) * i) / 14, from.y + ((to.y - from.y) * i) / 14); await new Promise((r) => setTimeout(r, 10)); }
  ev(window, 'pointerup', to.x, to.y);
}, { from, to });
await a.waitForFunction(
  (want) => {
    const col = [...document.querySelectorAll('.column')].find((c) => c.querySelector('.column-title')?.textContent === 'Doing');
    return col?.querySelector('.card .card-title')?.textContent === want;
  },
  lastText,
  { timeout: 10000 },
);
step('a card can be dragged and reordered by touch');

// Column colour and a work-in-progress limit, set on A, shown on both devices.
const doingA = column(a, 'Doing');
await doingA.locator('[aria-label="Column options"]').click();
await doingA.locator('.menu [aria-label="Colour #e0568b"]').click();
await doingA.locator('[aria-label="Column options"]').click();
const openDoing = await doingA.locator('.card:not(.done)').count();
await doingA.locator('.wip-field input').fill(String(openDoing - 1));
await a.keyboard.press('Escape');
await doingA.locator('.wip-warn').waitFor();
const shown = (await doingA.locator('.column-count').innerText()).replace(/\s/g, '');
if (shown !== `${openDoing}/${openDoing - 1}`) throw new Error(`count reads ${shown}`);
const tone = (p) => column(p, 'Doing').evaluate((el) => el.style.getPropertyValue('--col'));
if ((await tone(a)) !== '#e0568b') throw new Error(`colour on A: ${await tone(a)}`);
await column(b, 'Doing').locator('.wip-warn').waitFor({ timeout: 15000 });
if ((await tone(b)) !== '#e0568b') throw new Error(`colour on B: ${await tone(b)}`);
step('a column colour and card limit sync; going over the limit warns on both devices');
await a.screenshot({ path: path.join(OUT, 'board-wip.png') });
await doingA.locator('[aria-label="Column options"]').click();
await doingA.locator('.wip-field input').fill('');
await doingA.locator('[aria-label="Automatic colour"]').click();
await doingA.locator('.wip-warn').waitFor({ state: 'detached' });
await a.waitForFunction(() => {
  const col = [...document.querySelectorAll('.column')].find((c) => c.querySelector('.column-title')?.textContent === 'Doing');
  return col?.style.getPropertyValue('--col') === '#3b82f6';
}).catch(async () => { throw new Error(`automatic colour should come back from the name, got ${await tone(a)}`); });
await column(b, 'Doing').locator('.wip-warn').waitFor({ state: 'detached', timeout: 15000 });
step('clearing the limit and going back to the automatic colour syncs too');

// Card quick actions: due date and move, without opening the card.
const todoA = column(a, 'To do');
const quickTitle = (await todoA.locator('.card-title').first().innerText()).trim();
const quickCard = (p) => p.locator('.card', { has: p.locator(`.card-title:text-is("${quickTitle}")`) });
await quickCard(a).hover();
await quickCard(a).locator('.card-more').click();
await a.locator('.card-menu [role=menuitemradio]:text-is("Tomorrow")').click();
await quickCard(a).locator('.badge.due:has-text("Tomorrow")').waitFor();
if (await a.locator('.card-menu').count()) throw new Error('menu should close after choosing');
if (await a.locator('.detail').count()) throw new Error('quick actions must not open the card');
await quickCard(a).locator('.card-more').click();
await a.locator('.card-menu .move-to:has-text("Doing")').click();
await column(a, 'Doing').locator(`.card-title:text-is("${quickTitle}")`).waitFor();
const doingNow = (p) => column(p, 'Doing').locator('.card-title').allInnerTexts().then((t) => t.map((x) => x.trim()));
if ((await doingNow(a)).at(-1) !== quickTitle) throw new Error('a moved card goes to the end of the column');
await quickCard(a).locator('.card-more').click();
await a.locator('.card-menu [role=menuitem]:text-is("Move to top")').click();
await a.waitForFunction((t) => [...document.querySelectorAll('.column')].find((c) => c.querySelector('.column-title')?.textContent === 'Doing')?.querySelector('.card-title')?.textContent === t, quickTitle);
await b.waitForFunction((t) => [...document.querySelectorAll('.column')].find((c) => c.querySelector('.column-title')?.textContent === 'Doing')?.querySelector('.card-title')?.textContent === t, quickTitle, { timeout: 15000 });
await quickCard(b).locator('.badge.due:has-text("Tomorrow")').waitFor({ timeout: 15000 });
step('a card\'s menu sets its due date and moves it to another column and to the top; the other device follows');
await quickCard(a).locator('.card-more').click();
await a.screenshot({ path: path.join(OUT, 'board-card-menu.png') });
await a.locator('.card-menu [role=menuitem]:text-is("Remove due date")').click();
await quickCard(a).locator('.badge.due').waitFor({ state: 'detached' });
await quickCard(a).locator('.card-more').click();
await a.keyboard.press('Escape');
if (await a.locator('.card-menu').count()) throw new Error('Escape closes the card menu');
step('removing the due date and closing with Escape work');

await a.click('.card-title:text-is("Pick tiles")');
await a.waitForTimeout(600);
await a.screenshot({ path: path.join(OUT, 'board-detail.png') });

console.log(errors.length ? `ERRORS:\n${errors.join('\n')}` : 'no page errors');
console.log('screenshots in', OUT);
await browser.close();
