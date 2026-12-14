# Clearly helper

Lets your Clearly account send prompts to the AI tools on this computer (such as
Claude Code), and puts the answers back on the task in Clearly.

## Set up a PC

1. Install [Node.js](https://nodejs.org) 20 or newer.
2. In Clearly: **Settings → AI on your computers → Pair a computer**. Download
   the helper from there (`clearly-helper.mjs`, one file), into any folder.
3. In a terminal in that folder, run the command Clearly shows, for example:

   ```
   node clearly-helper.mjs pair ABCD-EFGH --server https://api.taftaras.com --name "Home PC"
   ```

4. Start it, and leave it running:

   ```
   node clearly-helper.mjs run
   ```

To start it with the computer:
- **Windows:** in Task Scheduler, create a task "At log on" that runs `node`
  with the argument `C:\path\to\clearly-helper.mjs run`.
- **macOS / Linux:** a login item, a `launchd` agent or a `systemd --user`
  service running the same command.

Other commands: `node clearly-helper.mjs tools` shows the AI tools it may use
and where its config is; `node clearly-helper.mjs unpair` removes this PC from
your account.

## What it may run

The helper runs **only** the tools listed in its own config file on this PC:
`config.json` in `~/.clearly-helper` (on Windows `C:\Users\<you>\.clearly-helper`).
Clearly sends a prompt and the name of one of these tools, and nothing else.
It can't add a tool or send a command. The prompt goes to the tool on
standard input, never on a command line.

At pairing it adds the tools it finds installed:

```json
{
  "tools": {
    "claude": { "label": "Claude Code", "command": "claude", "args": ["-p"] },
    "codex": { "label": "Codex", "command": "codex", "args": ["exec", "-"] }
  }
}
```

You can add others, remove any, or set for each tool:
- `cwd`: the folder it runs in (default: your home folder). Point it at a
  project folder if the AI should work there.
- `timeoutMinutes`: when to stop a run (default 30).

Changes apply on the next run, without a restart.

What a tool may do on the PC is up to that tool and its own settings. For
example, Claude Code run with `-p` has no one to ask for permission, so it
won't edit files or run commands unless its own settings already allow that.
Allow more there only if you want Clearly's prompts to be able to do it.

## Safety

- It only connects out to your Clearly server. Nothing on the PC listens for
  connections.
- Only the account that made the pairing code can send this PC work. People
  you share lists with can't.
- The PC's key is stored only on the PC (file readable only by you) and as a
  hash on the server. Unpairing, in Clearly or with `unpair`, locks it out at
  once.
- A prompt for an offline PC waits for up to a day, then is dropped.
