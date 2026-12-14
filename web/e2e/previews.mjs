// File previews end to end: photos, a PDF, a DXF drawing and an unknown file
// on task rows, board cards, task details and the viewer; then a second
// device gets the previews from the server without downloading the files.
// Needs the app running (npm run build && npm start).
//   FIXTURES: folder with plumber-quote.pdf, kitchen-plan.dxf and specs.docx
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
const { chromium } = createRequire(import.meta.url)('playwright');

const OUT = process.env.OUT_DIR || fs.mkdtempSync('/tmp/clearly-previews-');
const URL = process.env.APP_URL || 'http://localhost:3000/';
const FX = process.env.FIXTURES;
if (!FX) throw new Error('Set FIXTURES to the folder with the sample files');
const email = `previews${Date.now()}@example.com`;
const errors = [];
const step = (s) => console.log('•', s);
const fail = (m) => {
  throw new Error(m);
};

const browser = await chromium.launch();
async function device(name, opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 820 }, deviceScaleFactor: 2, ...opts });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && errors.push(`${name} console: ${m.text()}`));
  await page.goto(URL);
  return page;
}

// Two "photos" drawn on a canvas: tile samples and a cabinet colour board.
async function photos(page) {
  const make = (kind) =>
    page.evaluate((kind) => {
      const c = document.createElement('canvas');
      c.width = 1600;
      c.height = 1200;
      const x = c.getContext('2d');
      if (kind === 'tiles') {
        const g = x.createLinearGradient(0, 0, 1600, 1200);
        g.addColorStop(0, '#d9d4cb');
        g.addColorStop(1, '#a9a39a');
        x.fillStyle = g;
        x.fillRect(0, 0, 1600, 1200);
        const cols = ['#e8e4dc', '#c9c2b6', '#8f8a82', '#f2efe9', '#b5ada1'];
        for (let i = 0; i < 8; i++)
          for (let j = 0; j < 6; j++) {
            x.fillStyle = cols[(i * 3 + j) % cols.length];
            x.fillRect(40 + i * 192, 40 + j * 192, 180, 180);
          }
      } else {
        x.fillStyle = '#f4f1ea';
        x.fillRect(0, 0, 1600, 1200);
        const sw = ['#2f4858', '#33658a', '#86bbd8', '#f6ae2d', '#f26419', '#55a630'];
        sw.forEach((s, i) => {
          x.fillStyle = s;
          x.beginPath();
          x.roundRect(80 + (i % 3) * 490, 120 + Math.floor(i / 3) * 520, 430, 440, 30);
          x.fill();
        });
      }
      return c.toDataURL('image/jpeg', 0.9);
    }, kind);
  const buf = async (k) => Buffer.from((await make(k)).split(',')[1], 'base64');
  return [
    { name: 'tile-samples.jpg', mimeType: 'image/jpeg', buffer: await buf('tiles') },
    { name: 'cabinet-colours.jpg', mimeType: 'image/jpeg', buffer: await buf('colours') },
  ];
}
const file = (name, mimeType) => ({ name, mimeType, buffer: fs.readFileSync(path.join(FX, name)) });

const a = await device('A');
// Sign up first, so previews made on this device are shared.
await a.click('.account');
await a.click('role=tab[name="Create account"]');
await a.fill('input[type=email]', email);
await a.fill('input[type=password]', 'password123');
await a.click('button.primary');
await a.waitForFunction(() => document.querySelector('.modal .sync-status')?.textContent?.startsWith('Synced'), null, { timeout: 15000 });
await a.keyboard.press('Escape');

await a.click('text=New list');
await a.fill('.new-list', 'Kitchen Reno');
await a.press('.new-list', 'Enter');
await a.waitForSelector('h1:has-text("Kitchen Reno")');
if (!(await a.locator('.empty-list h2').isVisible())) fail('empty state missing');
await a.screenshot({ path: path.join(OUT, 'empty-list.png') });
step('a new list gets a colour and a friendly empty state');

const qa = '.quick-add input';
for (const t of ['Pick tiles', 'Plumber quote', 'Kitchen layout', 'Cabinet specs', 'Book electrician']) {
  await a.fill(qa, t);
  await a.press(qa, 'Enter');
}
async function attach(title, files) {
  await a.click(`.task-title:text-is("${title}")`);
  await a.setInputFiles('.files input[type=file]', files);
  await a.waitForFunction((n) => document.querySelectorAll(".files .file").length === n, files.length, { timeout: 8000 }).catch(async (e) => { await a.screenshot({ path: path.join(OUT, "fail.png") }); console.log(await a.locator(".files").innerHTML().catch(()=>"no files")); throw e; });
}
const pics = await photos(a);
await attach('Pick tiles', [...pics, file('specs.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')]);
await attach('Plumber quote', [file('plumber-quote.pdf', 'application/pdf')]);
await attach('Kitchen layout', [file('kitchen-plan.dxf', 'application/dxf')]);
await attach('Cabinet specs', [file('specs.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')]);
// Details: every previewable file shows its picture.
await a.waitForFunction(() => document.querySelectorAll('.files .thumb img').length === 0 && document.querySelectorAll('.files .file-tile').length === 1);
await a.click('.task-title:text-is("Pick tiles")');
await a.waitForFunction(() => document.querySelectorAll('.files .thumb img').length === 2, null, { timeout: 15000 });
step('task details show previews for photos, and a type tile for other files');

// Rows: a strip of previews, including the PDF's first page and the drawing.
await a.click('.detail [aria-label=Close]');
const rowThumbs = (title) =>
  a.locator('.task', { has: a.locator(`.task-title:text-is("${title}")`) }).locator('.thumb-strip .thumb');
await a.waitForFunction(() => document.querySelectorAll('.thumb-strip .thumb img').length === 4, null, { timeout: 20000 });
if ((await rowThumbs('Pick tiles').count()) !== 3) fail('Pick tiles should show 3 thumbs');
if (!(await rowThumbs('Plumber quote').locator('img').count())) fail('PDF row has no preview');
if (!(await rowThumbs('Kitchen layout').locator('img').count())) fail('DXF row has no preview');
if (!(await rowThumbs('Cabinet specs').locator('.file-tile').count())) fail('docx should show a file tile');
if ((await rowThumbs('Book electrician').count()) !== 0) fail('a task without files shows no strip');
// The DXF preview really has a drawing on it (not a blank canvas).
const inked = await rowThumbs('Kitchen layout').locator('img').evaluate(async (img) => {
  await img.decode();
  const c = document.createElement('canvas');
  c.width = img.naturalWidth;
  c.height = img.naturalHeight;
  const x = c.getContext('2d');
  x.drawImage(img, 0, 0);
  const d = x.getImageData(0, 0, c.width, c.height).data;
  let dark = 0;
  for (let i = 0; i < d.length; i += 4) if (d[i] < 120) dark++;
  return dark / (d.length / 4);
});
if (inked < 0.01) fail(`DXF preview looks blank (${inked})`);
await a.waitForTimeout(400);
await a.screenshot({ path: path.join(OUT, 'rows.png') });
step(`rows show previews: photos, PDF page, DXF drawing (${(inked * 100).toFixed(1)}% ink), file tile`);

// Viewer: opens from a row, moves between files, closes with Esc.
await rowThumbs('Pick tiles').first().click();
await a.waitForSelector('.viewer .viewer-stage img:not(.loading)');
if (!(await a.locator('.viewer-name').textContent()).includes('1 of 3')) fail('viewer count');
await a.keyboard.press('ArrowRight');
await a.waitForFunction(() => document.querySelector('.viewer-name')?.textContent?.includes('2 of 3'));
await a.waitForTimeout(500);
await a.screenshot({ path: path.join(OUT, 'viewer.png') });
await a.keyboard.press('Escape');
if (await a.locator('.viewer').count()) fail('viewer did not close');
await rowThumbs('Kitchen layout').first().click();
await a.waitForSelector('.viewer .viewer-stage img:not(.loading)', { timeout: 15000 });
await a.waitForTimeout(400);
await a.screenshot({ path: path.join(OUT, 'viewer-dxf.png') });
await a.keyboard.press('Escape');
step('viewer shows full photos and a large render of the drawing');

// Board: covers on cards, never blank.
await a.click('role=tab[name="Board"]');
await a.waitForSelector('.card-cover-wrap');
await a.waitForFunction(() => document.querySelectorAll('.card-cover-wrap img.card-cover').length === 3, null, { timeout: 15000 });
if (!(await a.locator('.card', { hasText: 'Cabinet specs' }).locator('.file-cover').count())) fail('docx card cover');
if (!(await a.locator('.card', { hasText: 'Pick tiles' }).locator('.cover-rest .thumb').count())) fail('extra files strip');
// Complete a card: the burst appears.
await a.locator('.card', { hasText: 'Book electrician' }).hover();
await a.locator('.card', { hasText: 'Book electrician' }).locator('.card-check').click();
if (!(await a.locator('.burst').count())) fail('no completion burst');
await a.waitForTimeout(800);
for (const t of ['Cabinet specs', 'Kitchen layout', 'Plumber quote', 'Pick tiles']) {
  const box = await a.locator('.card-title', { hasText: t }).boundingBox();
  if (!box || box.height < 10) fail(`card title "${t}" is squeezed out`);
}
await a.screenshot({ path: path.join(OUT, 'board.png') });
step('board cards use the previews as covers; completing a card bursts');

// List colour from the list menu.
await a.click('[aria-label="List options"]');
await a.click('.swatch[aria-label="Colour #e0568b"]');
await a.waitForFunction(() => getComputedStyle(document.querySelector('.main')).getPropertyValue('--list').trim() === '#e0568b');
step('list colour changes from the list menu');

// Wait until A has shared its previews.
await a.waitForFunction(
  async () => {
    const r = await new Promise((res) => {
      const o = indexedDB.open('clearly');
      o.onsuccess = () => {
        const tx = o.result.transaction('thumbs');
        const q = tx.objectStore('thumbs').getAll();
        q.onsuccess = () => res(q.result);
      };
    });
    return r.filter((t) => t.blob).length === 4 && r.every((t) => !t.pendingUpload);
  },
  null,
  { timeout: 20000, polling: 500 },
);
step('previews uploaded to the server');

// Second device, phone, dark: gets previews without downloading the files.
const b = await device('B', { viewport: { width: 390, height: 844 }, colorScheme: 'dark' });
const fileGets = [];
const thumbGets = [];
b.on('request', (r) => {
  if (/\/attachments\/[^/]+\/file$/.test(r.url())) fileGets.push(r.url());
  if (/\/attachments\/[^/]+\/thumb$/.test(r.url())) thumbGets.push(r.url());
});
await b.click('.menu-btn');
await b.click('.account');
await b.fill('input[type=email]', email);
await b.fill('input[type=password]', 'password123');
await b.click('button.primary');
await b.waitForSelector('text=Sync now');
await b.keyboard.press('Escape');
await b.click('.menu-btn');
await b.click('.nav-item >> text=Kitchen Reno');
await b.waitForFunction(() => document.querySelectorAll('.card-cover-wrap img.card-cover').length === 3, null, { timeout: 20000 });
await b.waitForTimeout(600);
if ((await b.evaluate(() => document.querySelector('.board').scrollLeft)) !== 0) fail('phone board did not open on the first column');
if (fileGets.length) fail(`B downloaded whole files for previews: ${fileGets.length}`);
if (thumbGets.length < 4) fail(`B fetched ${thumbGets.length} previews`);
await b.screenshot({ path: path.join(OUT, 'phone-board-dark.png') });
await b.click('role=tab[name="List"]');
await b.waitForFunction(() => document.querySelectorAll('.thumb-strip .thumb img').length >= 3);
await b.waitForTimeout(400);
await b.screenshot({ path: path.join(OUT, 'phone-rows-dark.png') });
step(`second device shows ${thumbGets.length} previews from the server, no full downloads`);

// Today view: greeting + empty art.
await a.click('.nav-item >> text=Today');
await a.waitForSelector('.eyebrow');
await a.waitForTimeout(500);
await a.screenshot({ path: path.join(OUT, 'today-empty.png') });

await browser.close();
if (errors.length) {
  console.error(errors.join('\n'));
  process.exit(1);
}
console.log(`\nAll good, no page errors. Screenshots in ${OUT}`);
