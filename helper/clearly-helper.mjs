#!/usr/bin/env node
// Clearly helper: lets your Clearly account send prompts to the AI tools on
// this computer and get the answers back on the task.
//
//   node clearly-helper.mjs pair ABCD-EFGH --server https://api.taftaras.com --name "Home PC"
//   node clearly-helper.mjs            (runs and waits for work; same as "run")
//   node clearly-helper.mjs tools      (shows the AI tools it may use)
//   node clearly-helper.mjs unpair     (removes this computer from your account)
//
// Safety:
// - It only connects out to your Clearly server. Nothing listens on this PC.
// - It only runs the AI tools listed in its own config file on this PC
//   (config.json in the folder shown by "tools"). Clearly sends a prompt and
//   the name of one of those tools; it can never send a command to run.
// - The prompt goes to the tool on its standard input, never on a command line.
// - Only the account that made the pairing code can send it work, and
//   unpairing (here or in Clearly's Settings) locks it out at once.
//
// Needs Node.js 20 or newer. No other installs.

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const VERSION = '1.0.0';
const HOME = process.env.CLEARLY_HELPER_HOME || path.join(os.homedir(), '.clearly-helper');
const CONFIG = path.join(HOME, 'config.json');
const MAX_OUTPUT = 400_000;
const HEARTBEAT = 30_000;
const CANCEL_CHECK = 5_000;

// Tools offered when pairing, if they are installed. Each gets the prompt on stdin.
const PRESETS = {
  claude: { label: 'Claude Code', command: 'claude', args: ['-p'] },
  codex: { label: 'Codex', command: 'codex', args: ['exec', '-'] },
};

const log = (...a) => console.log(new Date().toLocaleTimeString(), ...a);

function readConfig() {
  try {
    return JSON.parse(fs.readFileSync(CONFIG, 'utf8'));
  } catch {
    return {};
  }
}
function writeConfig(cfg) {
  fs.mkdirSync(HOME, { recursive: true, mode: 0o700 });
  fs.writeFileSync(CONFIG, JSON.stringify(cfg, null, 2), { mode: 0o600 });
  try {
    fs.chmodSync(CONFIG, 0o600);
  } catch {
    /* Windows */
  }
}

function onPath(command) {
  const r = spawnSync(process.platform === 'win32' ? 'where' : 'which', [command], { encoding: 'utf8' });
  return r.status === 0 && r.stdout.trim().length > 0;
}

function args(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) out[a.slice(2)] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
    else out._.push(a);
  }
  return out;
}

async function api(cfg, method, url, body) {
  const res = await fetch(`${cfg.server.replace(/\/+$/, '')}/api${url}`, {
    method,
    headers: {
      ...(cfg.token ? { authorization: `Bearer ${cfg.token}` } : {}),
      ...(body ? { 'content-type': 'application/json' } : {}),
      'user-agent': `clearly-helper/${VERSION}`,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = (res.headers.get('content-type') || '').includes('json') ? await res.json() : {};
  if (!res.ok) {
    const err = new Error(data.error || `Server answered ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

const toolList = (cfg) =>
  Object.entries(cfg.tools || {})
    .filter(([name]) => /^[\w.-]{1,40}$/.test(name))
    .map(([name, t]) => ({ name, label: String(t.label || name).slice(0, 60) }));

/** The key must never travel unencrypted, except to this same machine (testing). */
function checkSecure(server, allowInsecure) {
  let u;
  try {
    u = new URL(server);
  } catch {
    throw new Error(`"${server}" is not a web address`);
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !local && !allowInsecure) {
    throw new Error(`Use an https:// address, so this computer's key is never sent unencrypted (got ${u.protocol}//).`);
  }
}

// ---------- commands ----------

async function pair(opts) {
  const code = opts._[1];
  if (!code) throw new Error('Usage: pair <CODE> --server <https://your-clearly-server> [--name "Home PC"]');
  const cfg = readConfig();
  const server = opts.server || cfg.server;
  if (!server) throw new Error('Add --server with your Clearly address, e.g. --server https://api.taftaras.com');
  checkSecure(server, opts.insecure);
  if (!cfg.tools) {
    cfg.tools = {};
    for (const [name, preset] of Object.entries(PRESETS)) if (onPath(preset.command)) cfg.tools[name] = { ...preset };
  }
  const name = String(opts.name || cfg.name || os.hostname()).slice(0, 100);
  const res = await api({ server }, 'POST', '/computers/helper/pair', {
    code,
    name,
    platform: `${os.platform()} ${os.arch()}`.slice(0, 50),
    tools: toolList(cfg),
  });
  writeConfig({ ...cfg, server, name, computerId: res.computerId, token: res.token, ...(opts.insecure ? { insecure: true } : {}) });
  console.log(`Paired "${name}" with your Clearly account.`);
  showTools(readConfig());
  console.log('\nNow start it with:  node clearly-helper.mjs run');
}

function showTools(cfg) {
  const tools = Object.entries(cfg.tools || {});
  console.log(`Config: ${CONFIG}`);
  if (!tools.length) {
    console.log('No AI tools set up yet. Add one to "tools" in the config, for example:');
    console.log('  "tools": { "claude": { "label": "Claude Code", "command": "claude", "args": ["-p"] } }');
    return;
  }
  console.log('AI tools Clearly may use on this computer (the prompt goes in on standard input):');
  for (const [name, t] of tools) {
    const found = onPath(t.command) || fs.existsSync(t.command);
    console.log(`  ${name}: ${t.command} ${(t.args || []).join(' ')}${t.cwd ? `  (in ${t.cwd})` : ''}${found ? '' : '   <- not found'}`);
  }
}

async function unpair() {
  const cfg = readConfig();
  if (cfg.token) await api(cfg, 'POST', '/computers/helper/unpair').catch((e) => console.log(`Server: ${e.message}`));
  delete cfg.token;
  delete cfg.computerId;
  writeConfig(cfg);
  console.log('Unpaired. This computer no longer takes work from Clearly.');
}

// ---------- running ----------

/** Run one tool with the prompt on stdin. Resolves { ok, output, error }. */
export function runTool(tool, prompt, { signal, timeoutMs } = {}) {
  return new Promise((resolve) => {
    let out = '';
    let err = '';
    let done = false;
    const child = spawn(tool.command, tool.args || [], {
      cwd: tool.cwd || os.homedir(),
      env: process.env,
      // Windows starts .cmd shims (npm-installed tools) only through the shell.
      // The arguments come from this computer's own config, never from Clearly.
      shell: process.platform === 'win32',
      windowsHide: true,
    });
    const finish = (r) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve(r);
    };
    const kill = () => {
      try {
        child.kill();
      } catch {
        /* already gone */
      }
    };
    const onAbort = () => {
      kill();
      finish({ ok: false, cancelled: true, output: out, error: 'Cancelled' });
    };
    signal?.addEventListener('abort', onAbort);
    const timer = setTimeout(() => {
      kill();
      finish({ ok: false, output: out, error: `Stopped after ${Math.round(timeoutMs / 60000)} minutes` });
    }, timeoutMs || 30 * 60_000);
    child.stdout.on('data', (d) => {
      if (out.length < MAX_OUTPUT) out += d;
    });
    child.stderr.on('data', (d) => {
      err = (err + d).slice(-4000);
    });
    child.on('error', (e) => finish({ ok: false, output: '', error: `Could not start ${tool.command}: ${e.message}` }));
    child.on('close', (code) => {
      if (code === 0) finish({ ok: true, output: out.trim(), error: '' });
      else finish({ ok: false, output: out.trim(), error: err.trim().slice(-1000) || `${tool.command} exited with code ${code}` });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(prompt);
  });
}

async function run() {
  let cfg = readConfig();
  if (!cfg.token) throw new Error('Not paired yet. In Clearly: Settings → AI on your computers → Pair a computer.');
  checkSecure(cfg.server, cfg.insecure);
  log(`Clearly helper ${VERSION} for "${cfg.name}", connecting to ${cfg.server}`);
  showTools(cfg);

  let current = null; // { id, abort }
  let claiming = false;
  let stopped = false;

  const fatal = (e) => {
    if (e.status === 401) {
      log('This computer was unpaired in Clearly. Pair it again to use it.');
      process.exit(2);
    }
  };

  async function claim() {
    if (claiming || stopped) return;
    claiming = true;
    try {
      cfg = readConfig(); // pick up tool changes without a restart
      const { run: job } = await api(cfg, 'POST', '/computers/helper/claim', {
        tools: toolList(cfg),
        busy: current ? [current.id] : [],
        take: !current,
      });
      if (job) void work(job);
    } catch (e) {
      fatal(e);
      log(`Could not reach Clearly: ${e.message}`);
    } finally {
      claiming = false;
    }
  }

  async function work(job) {
    const tool = (cfg.tools || {})[job.tool];
    const abort = new AbortController();
    current = { id: job.id, abort };
    log(`Run ${job.id.slice(0, 8)}: ${job.tool}`);
    const watch = setInterval(async () => {
      try {
        const { status } = await api(cfg, 'GET', `/computers/helper/runs/${job.id}`);
        if (status !== 'running') abort.abort();
      } catch (e) {
        if (e.status === 404) abort.abort();
      }
    }, CANCEL_CHECK);
    const result = tool
      ? await runTool(tool, job.prompt, { signal: abort.signal, timeoutMs: (tool.timeoutMinutes || 30) * 60_000 })
      : { ok: false, output: '', error: `"${job.tool}" is not set up on this computer` };
    clearInterval(watch);
    if (result.cancelled) log(`Run ${job.id.slice(0, 8)} cancelled`);
    else {
      try {
        await api(cfg, 'POST', `/computers/helper/runs/${job.id}/finish`, {
          ok: result.ok,
          output: result.output,
          error: result.error,
        });
        log(`Run ${job.id.slice(0, 8)} ${result.ok ? 'done' : `failed: ${result.error}`}`);
      } catch (e) {
        fatal(e);
        log(`Could not send the result: ${e.message}`);
      }
    }
    current = null;
    void claim();
  }

  // Live wake-ups; the heartbeat below also picks up work if the stream breaks.
  async function stream() {
    let backoff = 2000;
    while (!stopped) {
      try {
        const res = await fetch(`${cfg.server.replace(/\/+$/, '')}/api/computers/helper/stream`, {
          headers: { authorization: `Bearer ${cfg.token}`, 'user-agent': `clearly-helper/${VERSION}` },
        });
        if (res.status === 401) return fatal({ status: 401 });
        if (!res.ok || !res.body) throw new Error(`stream ${res.status}`);
        backoff = 2000;
        void claim();
        const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
        let buf = '';
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += value;
          let i;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const ev = buf.slice(0, i);
            buf = buf.slice(i + 2);
            if (ev.includes('event: run')) void claim();
            const m = /event: cancel\ndata: (.*)/.exec(ev);
            if (m && current) {
              try {
                if (JSON.parse(m[1]).id === current.id) current.abort.abort();
              } catch {
                /* ignore */
              }
            }
          }
        }
      } catch {
        /* reconnect below */
      }
      await new Promise((r) => setTimeout(r, backoff));
      backoff = Math.min(backoff * 2, 60_000);
    }
  }

  const beat = setInterval(claim, HEARTBEAT);
  const stop = () => {
    stopped = true;
    clearInterval(beat);
    current?.abort.abort();
    log('Stopped.');
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  void claim();
  await stream();
}

// ---------- main ----------

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const opts = args(process.argv.slice(2));
  const cmd = opts._[0] || 'run';
  const commands = { pair: () => pair(opts), run, tools: () => showTools(readConfig()), unpair };
  if (opts.help || cmd === 'help' || !commands[cmd]) {
    console.log(fs.readFileSync(new URL(import.meta.url), 'utf8').split('\n').slice(1, 20).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
  } else {
    Promise.resolve(commands[cmd]()).catch((e) => {
      console.error(e.message);
      process.exit(1);
    });
  }
}
