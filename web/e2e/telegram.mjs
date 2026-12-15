// Telegram bot in the browser: link Telegram from Settings, then a message to
// the bot shows up as a task, with its due date, without reloading.
// Needs the app running with TELEGRAM_BOT_TOKEN, TELEGRAM_ALLOWED_USERS and
// TELEGRAM_BOT_USERNAME set; pass the same token and one allowed ID here as
// TELEGRAM_BOT_TOKEN and TELEGRAM_TEST_USER. Telegram itself is played by this
// script, which calls the webhook the way Telegram does. The bot's replies go
// out as sendMessage calls to Telegram (the server tests check their text).
import { createRequire } from 'node:module';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const { chromium } = createRequire(import.meta.url)('playwright');

const OUT = process.env.OUT_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'clearly-telegram-'));
const URL = process.env.APP_URL || 'http://localhost:3000/';
const TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const USER = Number(process.env.TELEGRAM_TEST_USER);
if (!TOKEN || !USER) throw new Error('set TELEGRAM_BOT_TOKEN and TELEGRAM_TEST_USER (as on the server)');
const SECRET = crypto.createHmac('sha256', TOKEN).update('clearly-telegram-webhook').digest('hex');
const email = `telegram${Date.now()}@example.com`;
const errors = [];
const step = (s) => console.log('•', s);
const fail = (m) => {
  throw new Error(m);
};

let updateId = Math.floor(Math.random() * 1e9);
async function telegramSends(text) {
  updateId++;
  const res = await fetch(new globalThis.URL('/api/telegram/webhook', URL), {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': SECRET },
    body: JSON.stringify({
      update_id: updateId,
      message: { message_id: updateId, date: Math.floor(Date.now() / 1000), from: { id: USER, is_bot: false, first_name: 'Taras' }, chat: { id: USER, type: 'private' }, text },
    }),
  });
  const body = await res.json();
  if (res.status !== 200 || Object.keys(body).length) fail(`webhook answered ${res.status} ${JSON.stringify(body)}`);
}

const browser = await chromium.launch();
const page = await (await browser.newContext({ viewport: { width: 1360, height: 820 }, deviceScaleFactor: 1 })).newPage();
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => m.type() === 'error' && errors.push(`console: ${m.text()}`));
await page.goto(URL);
await page.click('.account');
await page.click('role=tab[name="Create account"]');
await page.fill('input[type=email]', email);
await page.fill('input[type=password]', 'password123');
await page.click('button.primary');

await page.waitForSelector('.telegram >> text=Link Telegram');
await page.click('.telegram >> text=Link Telegram');
const open = page.locator('.telegram a.tg-open');
const href = await open.getAttribute('href');
const code = /start=([\w-]+)$/.exec(href || '')?.[1];
if (!href?.startsWith('https://t.me/') || !code) fail(`link: ${href}`);
if ((await page.locator('.telegram .copy-row code').textContent()) !== `/start ${code}`) fail('no /start fallback');
await page.locator('.telegram').scrollIntoViewIfNeeded();
await page.screenshot({ path: path.join(OUT, 'link.png') });
step('Settings → Telegram gives a one-time link to the bot, and a /start fallback');

await telegramSends(`/start ${code}`);
await page.waitForSelector('.telegram >> text=Linked to Taras', { timeout: 10000 });
await page.screenshot({ path: path.join(OUT, 'linked.png') });
step('tapping Start in Telegram links it; Settings shows it linked by itself');

await page.keyboard.press('Escape');
await telegramSends('Call the plumber tomorrow at 9am');
await page.waitForSelector('.task-title:text-is("Call the plumber")', { timeout: 15000 });
await page.click('.task-title:text-is("Call the plumber")');
await page.waitForSelector('.detail');
const due = await page.locator('.detail input[type=date]').inputValue();
const time = await page.locator('.detail input[type=time]').inputValue();
const tomorrow = new Date(Date.now() + 86400_000).toLocaleDateString('en-CA');
if (due !== tomorrow || time !== '09:00') fail(`due ${due} ${time}, expected ${tomorrow} 09:00`);
await page.screenshot({ path: path.join(OUT, 'task.png') });
step('a message to the bot appears in the Inbox at once, due tomorrow at 9:00');

await page.keyboard.press('Escape');
await page.click('.account');
page.once('dialog', (d) => d.accept());
await page.click('.telegram >> text=Unlink');
await page.waitForSelector('.telegram >> text=Link Telegram');
await page.keyboard.press('Escape');
await telegramSends('After unlinking');
await page.waitForTimeout(3000);
if (await page.locator('.task-title:text-is("After unlinking")').count()) fail('still linked');
step('unlinking stops it');

await browser.close();
if (errors.length) fail(`page errors:\n${errors.join('\n')}`);
console.log(`telegram: all good (screenshots in ${OUT})`);
