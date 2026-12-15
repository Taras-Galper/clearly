# Deploying Clearly on Hostinger

One **Node.js website** on the Hostinger plan runs everything: the server
answers `/api/*` and serves the built web app for every other address. Lists,
tasks and file details live in a MySQL database on the same plan.

It runs at `https://api.taftaras.com`: a Node.js website on the plan, built
from the `main` branch of this repo, which redeploys on every push. Its
database is `u982733660_clearly`. Nothing in the code depends on the address.

Hostinger's Node.js runner loads the entry file with `require()`, so
`server/src/index.js` must not use top-level `await`.

## 1. Database

In hPanel, open **Databases → MySQL databases** and create a database and a user
with a strong password. The server creates its own tables the first time it
starts.

From the app itself, connect to **host `127.0.0.1`, port `3306`**. Do not use the
`srvNNNN.hstgr.io` host shown in hPanel: that is only for connections from
outside Hostinger.

## 2. Website

Create a Node.js website for the chosen domain or subdomain and connect it to
the GitHub repository `Taras-Galper/clearly`, branch `main`.

| Setting | Value |
| --- | --- |
| Node.js version | 20 or newer (22 recommended) |
| Install | `npm install` (installs `server/` and `web/` as workspaces) |
| Build command | `npm run build` |
| Start command / entry | `npm start` (runs `server/src/index.js`) |

## 3. Environment variables

Set these on the Node.js website. Never commit them to the repository.

| Name | Example | Notes |
| --- | --- | --- |
| `DB_HOST` | `127.0.0.1` | |
| `DB_PORT` | `3306` | |
| `DB_NAME` | `u123_clearly` | from step 1 |
| `DB_USER` | `u123_clearly` | from step 1 |
| `DB_PASSWORD` | | from step 1 |
| `UPLOAD_DIR` | `/home/<user>/clearly-uploads` | **outside** the deployed code, so redeploys keep the files |
| `MAX_UPLOAD_MB` | `50` | largest file a person can attach |
| `CORS_ORIGINS` | | only needed if the web app is served from a different address than the API |
| `PORT` | | usually set by Hostinger; leave it unless told otherwise |

For email to task, also set the `MAIL_*` and `IMAP_*` variables in
[EMAIL_TO_TASK.md](EMAIL_TO_TASK.md).

For push notifications, set `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and
`VAPID_SUBJECT`, and add a cron job that calls `/api/push/tick` every minute.
See [NOTIFICATIONS.md](NOTIFICATIONS.md).

For the Telegram bot, set `TELEGRAM_BOT_TOKEN`, `TELEGRAM_ALLOWED_USERS` and
`PUBLIC_URL`. See [TELEGRAM.md](TELEGRAM.md).

## 4. Check it

- `https://<address>/api/health` should answer `{"ok":true,...}`.
- Open `https://<address>/`, create an account under **Sign in to sync**, add a
  task, then sign in on a second device or browser and check that the task appears.

## Live updates

Devices hold `GET /api/live` open, a Server-Sent Events stream, and are told
when another device changes something. If Hostinger's proxy buffers or cuts that
stream, nothing breaks: devices still sync every minute, when the app comes back
into view, and right after each change.

## Backups

Back up the MySQL database and the `UPLOAD_DIR` folder together. Each
attachment's file is stored as `UPLOAD_DIR/<space id>/<attachment id>`
(a personal space has the same id as its account).
