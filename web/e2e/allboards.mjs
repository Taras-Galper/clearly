// "All boards": every list's cards on one board, columns merged by name.
// Needs the app running (npm run build && npm start).
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
const { chromium } = createRequire(import.meta.url)('playwright');

const OUT = process.env.OUT_DIR || fs.mkdtempSync('/tmp/clearly-allboards-');
const URL = process.env.APP_URL || 'http://localhost:3000/';
const errors = [];
const step = (s) => console.log('•', s);
const fail = (m) => { throw new Error(m); };

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 860 } });
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));
p.on('console', (m) => m.type() === 'error' && errors.push(`console: ${m.text()}`));
await p.goto(URL);

const column = (title) => p.locator('.column', { has: p.locator(`.column-title:text-is("${title}")`) });
const titles = (loc) => loc.locator('.card-title').allInnerTexts().then((t) => t.map((x) => x.trim()));
const colTitles = () => p.locator('.column-title').allInnerTexts();
// Changing views runs a short page transition that takes presses for itself.
const settle = () => p.waitForFunction(() => !document.activeViewTransition);
async function nav(name) {
  await p.click(`.nav-item:has-text("${name}")`);
  await settle();
}
async function newList(name) {
  await p.click('text=New list');
  await p.keyboard.type(name);
  await p.keyboard.press('Enter');
  await p.locator(`h1:has-text("${name}")`).waitFor();
  await settle();
}
async function quickAdd(items) {
  for (const t of items) { await p.fill('#quick-add', t); await p.press('#quick-add', 'Enter'); }
}
async function addCards(col, items) {
  await column(col).locator('.add-card').click();
  for (const t of items) { await p.keyboard.type(t); await p.keyboard.press('Enter'); }
  await p.keyboard.press('Escape');
}

await quickAdd(['Inbox only thought']);
await newList('Kitchen');
await p.click('role=tab[name="Board"]');
await column('Doing').waitFor();
await addCards('To do', ['Order tiles']);
await addCards('Doing', ['Fit cabinets']);
await newList('Garden');
await quickAdd(['Plant tulips', 'Fix the fence']);
await newList('Office');
await p.click('role=tab[name="Board"]');
await column('Doing').waitFor();
await p.click('.add-column');
await p.keyboard.type('Review');
await p.keyboard.press('Enter');
await column('Review').waitFor();
await p.keyboard.press('Escape');
await addCards('Review', ['Check the invoice']);
step('three lists: two boards (one with a Review column) and a plain list, plus an Inbox task');

await nav('All boards');
await p.locator('h1:has-text("All boards")').waitFor();
await column('To do').waitFor();
const cols = await colTitles();
if (cols.join('|') !== 'To do|Doing|Done|Review') fail(`merged columns: ${cols}`);
const todo = await titles(column('To do'));
for (const t of ['Order tiles', 'Plant tulips', 'Fix the fence']) if (!todo.includes(t)) fail(`To do lacks ${t}: ${todo}`);
if ((await titles(column('Doing'))).join() !== 'Fit cabinets') fail('Doing');
if ((await titles(column('Review'))).join() !== 'Check the invoice') fail('Review');
if (await p.locator('.card-title:text-is("Inbox only thought")').count()) fail('Inbox tasks stay off the board');
const tag = await p.locator('.card', { has: p.locator('.card-title:text-is("Plant tulips")') }).locator('.card-list').innerText();
if (tag.trim() !== 'Garden') fail(`list tag: ${tag}`);
step('same-named columns merge across lists; a plain list counts as "To do"; cards show their list');
await p.screenshot({ path: path.join(OUT, 'all-boards.png') });

// Drag a plain list's card to Doing: its list gets columns, the card lands in Doing.
const card = p.locator('.card', { has: p.locator('.card-title:text-is("Plant tulips")') });
const from = await card.boundingBox();
const to = await column('Doing').boundingBox();
await p.mouse.move(from.x + from.width / 2, from.y + 20);
await p.mouse.down();
await p.mouse.move(from.x + from.width / 2 + 15, from.y + 30, { steps: 3 });
await p.mouse.move(to.x + to.width / 2, to.y + 160, { steps: 10 });
await p.mouse.up();
await column('Doing').locator('.card-title:text-is("Plant tulips")').waitFor();
step('dragging a card to another merged column moves it');

// The card menu moves a Kitchen card to Review, which Kitchen did not have.
const tiles = p.locator('.card', { has: p.locator('.card-title:text-is("Order tiles")') });
await tiles.hover();
await tiles.locator('.card-more').click();
const menuCols = await p.locator('.card-menu .move-title').allInnerTexts();
if (menuCols.join('|') !== 'To do|Doing|Done|Review') fail(`menu columns: ${menuCols}`);
await p.locator('.card-menu .move-to:has-text("Review")').click();
await column('Review').locator('.card-title:text-is("Order tiles")').waitFor();
step('the card menu moves a card to a column its list did not have yet');

// Hide a list with its chip; the choice is remembered.
await p.click('.list-chip:has-text("Office")');
await p.locator('.card-title:text-is("Check the invoice")').waitFor({ state: 'detached' });
await p.reload();
await column('To do').waitFor();
if (await p.locator('.card-title:text-is("Check the invoice")').count()) fail('hidden list came back after reload');
if (await p.locator('.list-chip.on:has-text("Office")').count()) fail('chip should stay off');
await p.click('.list-chip:has-text("Office")');
await p.locator('.card-title:text-is("Check the invoice")').waitFor();
step('list chips hide and show a list, and the choice survives a reload');

// In the lists themselves.
await nav('Garden');
await p.click('role=tab[name="Board"]');
await column('Doing').locator('.card-title:text-is("Plant tulips")').waitFor();
if ((await titles(column('To do'))).join() !== 'Fix the fence') fail('Garden To do');
await nav('Kitchen');
await column('Review').locator('.card-title:text-is("Order tiles")').waitFor();
step('the lists themselves show the moves: Garden got To do / Doing / Done, Kitchen got Review');

// A card opens from the all-lists board.
await nav('All boards');
await p.locator('.card-title:text-is("Fit cabinets")').click();
await p.locator('.detail').waitFor();
step('a card opens in the side panel from All boards');

// Phone.
await p.setViewportSize({ width: 390, height: 800 });
await p.keyboard.press('Escape');
await p.waitForTimeout(400);
await p.screenshot({ path: path.join(OUT, 'all-boards-phone.png') });

console.log(errors.length ? `ERRORS:\n${errors.join('\n')}` : 'no page errors');
console.log('screenshots in', OUT);
await browser.close();
if (errors.length) process.exit(1);
