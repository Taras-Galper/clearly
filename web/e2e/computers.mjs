// AI on your computers, end to end in the browser: pair a PC from Settings,
// run the real helper with a stand-in AI tool, send a prompt from a task, see
// the answer on the task (and on a phone), then unpair from Settings.
// Needs the app running (npm run build && npm start).
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const { chromium, devices } = createRequire(import.meta.url)('playwright');

const OUT = process.env.OUT_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'clearly-computers-'));
const URL = process.env.APP_URL || 'http://localhost:3000/';
const HELPER = new globalThis.URL('../../helper/clearly-helper.mjs', import.meta.url).pathname;
const email = `computers${Date.now()}@example.com`;
const errors = [];
const step = (s) => console.log('•', s);
const fail = (m) => {
  throw new Error(m);
};

// A helper home on this machine with a stand-in "AI": it answers in a fixed format.
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'clearly-helper-'));
const fake = `let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const ask=s.split('\\n---\\n')[0];const task=(s.match(/Task: (.*)/)||[])[1]||'';console.log('Summary for "'+task+'":\\n\\nYou asked: '+ask+'\\n\\n1. Labour: 2,400\\n2. Parts: 1,150')})`;
fs.writeFileSync(
  path.join(home, 'config.json'),
  JSON.stringify({ tools: { claude: { label: 'Claude Code', command: process.execPath, args: ['-e', fake] } } }),
);
const helper = (...args) => spawn(process.execPath, [HELPER, ...args], { env: { ...process.env, CLEARLY_HELPER_HOME: home } });
const exitOf = (p) => new Promise((r) => p.on('exit', (c) => r(c)));

const browser = await chromium.launch();
async function device(name, opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 820 }, deviceScaleFactor: 1, ...opts });
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {});
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && errors.push(`${name} console: ${m.text()}`));
  await page.goto(URL);
  return page;
}

const a = await device('desktop');
await a.click('.account');
await a.click('role=tab[name="Create account"]');
await a.fill('input[type=email]', email);
await a.fill('input[type=password]', 'password123');
await a.click('button.primary');
await a.waitForSelector('text=AI on your computers');
step('Settings shows "AI on your computers" after signing in');

// Pair.
await a.click('button:has-text("Pair a computer")');
await a.waitForSelector('.pair-steps');
const code = (await a.locator('.pair-code').textContent()).trim();
if (!/^[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(code)) fail(`odd code ${code}`);
const command = await a.locator('.pair-steps .copy-row code').textContent();
if (!command.includes(`pair ${code} --server http://localhost:3000`)) fail(`command: ${command}`);
const href = await a.locator('.pair-steps a[download]').getAttribute('href');
const dl = await fetch(href);
if (!dl.ok || !(await dl.text()).includes('Clearly helper')) fail('helper download');
await a.screenshot({ path: path.join(OUT, 'pair.png') });
if ((await exitOf(helper('pair', code, '--server', URL.replace(/\/$/, ''), '--name', 'Home PC'))) !== 0) fail('pairing failed');
await a.waitForSelector('.pc-paired', { timeout: 35000 });
step(`paired with code ${code} using the command shown, helper downloaded from the server`);

const run = helper('run');
let log = '';
run.stdout.on('data', (d) => (log += d));
const exited = exitOf(run);
await a.waitForSelector('.pc-list .pc-dot.on', { timeout: 15000 });
await a.waitForSelector('.pc-list >> text=Claude Code');
await a.click('.pc-paired button:has-text("Done")');
await a.screenshot({ path: path.join(OUT, 'settings.png') });
await a.keyboard.press('Escape');
step('the PC shows as online with its AI tool');

// Send a prompt from a task.
await a.fill('.quick-add input', 'Plumber quote');
await a.press('.quick-add input', 'Enter');
await a.click('.task-title:text-is("Plumber quote")');
await a.waitForSelector('.ask-ai');
if ((await a.locator('.ask-pickers select[aria-label=Computer]').inputValue()) === '') fail('no computer picked');
await a.fill('.ask-form textarea', 'Summarise the quote and list the costs');
await a.click('.ask-form button.primary');
await a.waitForSelector('.run .run-status.done', { timeout: 20000 });
const answer = await a.locator('.run .run-output').first().textContent();
if (!answer.includes('Summary for "Plumber quote"') || !answer.includes('You asked: Summarise the quote')) fail(`answer: ${answer}`);
await a.waitForFunction(() => document.querySelector('.notes')?.textContent?.includes('Answer from Home PC'), null, { timeout: 15000 });
await a.waitForTimeout(400);
await a.screenshot({ path: path.join(OUT, 'task.png') });
step('a prompt sent from the task comes back as an answer, and is added to the notes');

// The phone sees the answer on the task too.
const b = await device('phone', { ...devices['iPhone 13'] });
await b.click('.menu-btn');
await b.click('.account');
await b.fill('input[type=email]', email);
await b.fill('input[type=password]', 'password123');
await b.click('button.primary');
await b.waitForSelector('.pc-list >> text=Home PC');
await b.keyboard.press('Escape');
await b.click('.task-title:text-is("Plumber quote")');
await b.waitForSelector('.run .run-status.done');
await b.waitForFunction(() => document.querySelector('.notes')?.textContent?.includes('Labour: 2,400'));
await b.locator('.ask-ai').scrollIntoViewIfNeeded();
await b.waitForTimeout(400);
await b.screenshot({ path: path.join(OUT, 'phone-task.png') });
step('the phone shows the run and the answer in the notes');

// Unpair from Settings: the helper stops.
await a.click('.detail [aria-label=Close]');
await a.click('.account');
a.once('dialog', (d) => d.accept());
await a.click('.pc-list button:has-text("Unpair")');
await a.waitForSelector('.pc-list', { state: 'detached' });
const code2 = await Promise.race([exited, new Promise((r) => setTimeout(() => r('still running'), 15000))]);
if (code2 !== 2) fail(`helper did not stop after unpairing (${code2})\n${log}`);
step('unpairing in Settings locks the helper out; it stops');

run.kill();
await browser.close();
if (errors.length) {
  console.error(errors.join('\n'));
  process.exit(1);
}
console.log(`\nAll good, no page errors. Screenshots in ${OUT}`);
