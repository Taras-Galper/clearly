# Clearly

Fast, practical to-do lists that work offline and sync across your devices.

- **Web app** (`web/`): React + TypeScript, installable as a PWA, local-first
  (IndexedDB), rich notes, file attachments, archive, quick-add parsing.
- **Backend** (`server/`): Node.js + MySQL for accounts, sync, files, live
  updates and email to task. Runs on the Hostinger plan.

The product plan and phases are in [docs/PLAN.md](docs/PLAN.md).

## Using it

- **Quick add**: type into the box at the top of a list and press Enter.
  `Call dentist fri 9am #Health !` sets the due date and time, files the task in
  the *Health* list and stars it. Use `_` for spaces in list names
  (`#Home_Reno`).
- **Board view**: switch any list between **List** and **Board** at the top.
  A board starts with *To do / Doing / Done*. Rename columns by clicking their
  title, add more with *Add column*, drag cards between columns and drag column
  headers to reorder. The first image attached to a card becomes its cover. On a
  phone, swipe between columns and use the **Column** picker in a task to move it.
- **Smart lists**: Inbox, Today (includes overdue), Upcoming (next 30 days, by
  day) and Starred.
- **Task details**: due date and time, list, steps (subtasks), rich notes
  (headings, lists, checklists, links), and files: add, drop or paste them.
- **Archive**: finished tasks move to the archive after a day (adjustable in
  Account), or right away with *Archive completed*. Restore from there.
- **Search** (`/` or Ctrl+K) looks through titles, notes and steps in every
  list and the archive.
- **Keyboard**: `n` new task, `/` search, `1`–`5` switch smart lists, `Esc`
  close.
- **Sync**: without an account everything stays on the device. Sign in from the
  bottom of the sidebar and your tasks go to your account, then stay in sync live
  on every device.
- **Email to task**: Account shows your private address. Forward an email there
  and it becomes an Inbox task, with the email's files attached. See
  [docs/EMAIL_TO_TASK.md](docs/EMAIL_TO_TASK.md).

## Developing

Needs Node.js 20+ and a MySQL or MariaDB database.

```bash
npm install                       # installs server and web (npm workspaces)
cp server/.env.example server/.env  # then fill in the database settings
npm run dev:server                # API on http://localhost:3000
npm run dev:web                   # app on http://localhost:5173 (proxies /api)
```

Tests:

```bash
npm test -w web                                    # quick-add parser
DB_NAME=clearly_test DB_PASSWORD=... npm test -w server  # API, against a throwaway database
npm run build && REGISTER_PER_HOUR=1000 npm start  # then, with Playwright installed:
node web/e2e/two-devices.mjs                        # two devices end to end
node web/e2e/board.mjs                              # board: columns, drag and drop, sync
SHARE_SQL_CMD="mysql clearly_test -e" node web/e2e/two-people.mjs  # two people sharing a list
FIXTURES=/path/to/samples node web/e2e/previews.mjs  # file previews (folder with plumber-quote.pdf, kitchen-plan.dxf, specs.docx)
node web/e2e/computers.mjs                          # AI on your computers: pair, send, answer, unpair
node web/e2e/notifications.mjs                      # notifications (server started with VAPID_* keys)
TELEGRAM_BOT_TOKEN=... TELEGRAM_TEST_USER=... node web/e2e/telegram.mjs  # Telegram bot (same made-up values as the server)
```

## AI on your computers

Clearly can send a task to the AI tools on your own PCs and put the answer back
on the task. On each PC, a small helper connects out to the server; see
[`helper/README.md`](helper/README.md) for setup and what it may run.

## Notifications

Reminders for tasks coming due, on Android, iPhone (added to the Home Screen)
and computers. Switched on per device in Settings. The server needs its own
keys and a cron job; see [`docs/NOTIFICATIONS.md`](docs/NOTIFICATIONS.md).

## Telegram

Send or forward anything to Clearly's Telegram bot, including WhatsApp shares,
and it becomes a task in your Inbox, with a due date when the text names one.
See [`docs/TELEGRAM.md`](docs/TELEGRAM.md).

## Security

See [`docs/SECURITY.md`](docs/SECURITY.md) for how accounts, files and the PC
helper are protected, and what is still open.

## Deploying

See [docs/DEPLOY_HOSTINGER.md](docs/DEPLOY_HOSTINGER.md). In short: one
Hostinger Node.js website runs `npm run build` and `npm start`, and serves both
the app and the API from the same address.

## Server address

The backend address is not fixed in code:

- By default the app talks to the address it was loaded from (one site serves
  both).
- To host the app and the API on different addresses, build the app with
  `VITE_API_URL=https://api.example.com npm run build` and list the app's
  address in the server's `CORS_ORIGINS`.
- People can also change it in the app under **Account → Server**.

## Accounts, spaces and sharing

Every list, column, task and file belongs to a **space**. Each account has a
personal space whose id is the account id. A shared space (a family list, a
team) has several members, each an `owner`, `editor` or `viewer`
(`spaces` and `space_members` tables). The server checks the writer's role on
every write and file upload, and any member can read and download. Rows record
who created them (`createdBy`) and who last changed them (`updatedBy`). New
tasks, columns and files take the space of their list or task. Sharing
screens and invitations come in phase 4; the data model and sync already
support them (see `web/e2e/two-people.mjs`).

## How sync works

Every change is written to the device first and marked unsent. The app sends
unsent rows to `POST /api/sync` along with, for each of its spaces, the
revision it last saw. The server keeps the newest version of each row (by the
time it was edited), gives each saved row a new revision number in its space,
and returns the person's spaces and every row newer than those revisions. If
someone loses access to a space, its data leaves their devices at the next
sync. Deletions are final. Devices hold `GET /api/live` open, so
when one device syncs, the others pull straight away. If a network breaks that
stream, they still sync every minute, when the app comes back into view, and
when the connection returns.
