# Clearly — product plan

Clearly is a fast, practical to-do app in the spirit of Wunderlist, with its own
name and look. One codebase runs on the web (installable PWA), Windows (Tauri)
and phones (Capacitor). Lists sync between devices through our own backend on
the Hostinger plan (Node.js + MySQL).

## Principles

- **Local-first.** Every action writes to the device's own database first, so
  the app is instant and fully usable offline. Sync runs in the background.
- **One codebase.** The web app is the app; desktop and phone wrap it.
- **Own the data.** The backend runs on our Hostinger plan; no third-party
  backend service. Secrets live in server environment variables, never in code.
- **Built for many users from the start.** All data lives in *spaces*. Each
  account gets a personal space (same id as the account); a shared list or a
  team is another space with members whose role is owner, editor or viewer.
  Every write is checked against the writer's role, sync revisions are counted
  per space, and every row records who created and last changed it. Adding
  sharing later (phase 4) adds screens and an invite flow, not a new data model.
- **Configurable endpoints.** The backend address is not hard-coded: the web
  build reads `VITE_API_URL`, and the user can change the server address in
  Settings.

## Phase 1 — sync core and the web app

1. **Cloud sync** on a Node.js + MySQL backend hosted on Hostinger: accounts,
   per-row last-write-wins sync with a per-user revision counter, offline queue.
2. **File attachments** on tasks, uploaded from any device and downloadable on
   any other.
3. **Rich notes** inside tasks (headings, lists, checklists, links, bold/italic).
4. **Archive** of finished tasks: completed tasks move to the archive, where
   they can be searched and restored.
5. **Email to task** from Gmail and Outlook: each account gets a private
   address; mail forwarded to it becomes a task in the Inbox, with the body as
   notes and the email's files as attachments.
6. **Web app as a PWA**: installable, offline, with quick-add parsing
   (`Call dentist fri 9am #Health !`), smart lists (Inbox, Today, Upcoming,
   Starred), subtasks and keyboard shortcuts.
   - **Board view (kanban)**, added at the user's request: any list can be shown
     as a board with its own columns (named, reordered, added and deleted),
     cards dragged within and between columns, image covers from attachments,
     and a Column picker in task details for phones and touch screens.
   - **Look and motion**: a modern, calm interface with subtle animations (cards
     lift on hover, the check pops, panels slide and fade), turned off when the
     system asks for reduced motion.
   - **File previews**, built because the workflow is mostly images: task rows
     show a strip of thumbnails, board cards show the first file as a large
     cover with up to three more, and task details show each file's preview.
     Images, PDFs (first page), DXF drawings and videos get a real preview;
     other files get a tile coloured by type. Tapping any preview opens a
     full-screen viewer with arrows between files. Each thumbnail is made
     once on the device that has the file, then synced, so other devices
     download only the small thumbnail, not the whole file.
   - **Visual polish pass**: a colour for each list (in the sidebar, the
     header and the quick-add bar, changeable from the list menu), a
     greeting and date on Today, task counts under each title, illustrated
     empty states, a small confetti burst when a task is completed, smooth
     transitions between views, and loading shimmers in place of blank
     boxes. Motion still turns off when the system asks for reduced motion.
   - **Repeating tasks**: every day, weekday, week, 2 weeks, month or year,
     picked in task details or typed in quick-add ("every monday", "monthly",
     "every 3 days"). Completing one adds the next, due on the next date
     (missed dates are skipped; month ends are kept), with its steps unticked.
   - **Push notifications** (Web Push): a reminder when a timed task comes due,
     and a morning summary of tasks due today, on Android, on iPhone when added
     to the Home Screen, and on computers. One switch per device in Settings.
     Needs HTTPS, the server's own keys and a cron job; see
     [NOTIFICATIONS.md](NOTIFICATIONS.md).
   - **AI on your computers**, built at the user's request: Clearly can hand
     a task to the AI tools running on your own PCs at home and at work, and
     the answer comes back onto the task.
     - A small helper program (`helper/clearly-helper.mjs`, Node.js, no
       installs) runs on each PC. It only connects out to the Clearly server,
       so nothing on the PC is opened to the internet.
     - Pairing: Settings → AI on your computers → Pair a computer gives a
       one-time code (works once, for 10 minutes). The PC pairs with it and
       gets its own key; the server keeps only a hash of it. Each PC shows as
       online or offline with its AI tools, and Unpair (in Settings, or
       `unpair` on the PC) locks it out at once and cancels its waiting work.
     - Only the account that paired a PC can send it work, list it or read its
       answers; people a list is shared with cannot.
     - Clearly sends a prompt and the name of a tool. The PC runs only tools
       listed in its own config file (Claude Code and Codex are set up when
       found), with the prompt on standard input, so Clearly can never make a
       PC run a command.
     - In task details, "AI on your computers": pick a PC and a tool, write
       what the AI should do (the task's title and notes are added unless you
       untick it), and send. You can see it waiting, working, done or failed,
       and cancel it. The answer is shown there and added to the task's
       notes. A prompt for an offline PC waits for it for up to a day.

## Phase 2 — knowledge and connections

7. **Notebooks** of standalone notes, linked to tasks.
8. **Tags and full search**, including text inside PDFs and photos (OCR).
9. **Chrome web clipper** that saves a page, selection or link as a task or note.
10. **AI assistant**, on your choice of Claude, ChatGPT, Gemini or Grok, added
    at the user's request:
    - **Smart capture**: type or paste anything messy (a sentence, an email,
      meeting notes) and get clean tasks with dates, lists and steps, shown as
      a preview to accept, edit or drop.
    - **Break down a task**: one click suggests steps for a task, editable
      before they are added.
    - **Ask your lists**: a chat panel that answers questions about your tasks
      ("what's overdue?", "plan my week") and can propose changes, applied
      only after you confirm.
    - **Summaries of emails and files**: email-to-task and attachments (PDFs,
      photos) get a short summary and suggested next steps in the notes.

    Providers:
    - The server has one provider-neutral AI layer that every AI feature
      calls, with one adapter per provider, each using its vendor's official
      SDK:
      - **Claude** (Anthropic, `@anthropic-ai/sdk`), default model
        `claude-opus-5-5`.
      - **ChatGPT** (OpenAI, `openai`).
      - **Gemini** (Google, `@google/genai`).
      - **Grok** (xAI, its official API).
    - Each provider's API key is its own Hostinger environment variable
      (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `XAI_API_KEY`).
      Only providers with a key set are offered in the app.
    - `AI_DEFAULT_PROVIDER` sets the server default, and each account can pick
      another provider in Settings. The model for each provider is set in one
      place in the server config.
    - Features that need structured output (smart capture, break down) are
      checked against a shared schema whatever the provider, so results look
      the same. If a provider fails or refuses, the app says so and offers to
      retry with another provider; it never switches silently.

    Design rules:
    - AI runs only on the server. API keys never reach a browser or the
      repository.
    - AI sees only spaces the person belongs to, and every change it proposes
      goes through the same permission checks and sync as a person's own edit,
      recorded as made by that person.
    - Nothing changes without the person's confirmation.
    - A per-account daily usage limit keeps costs predictable, and AI can be
      switched off for the whole server or for one account.
    - Text sent to AI goes to the chosen provider's API. The app names that
      provider where AI is used, and email and file summaries are opt-in.

11. **Open API and webhooks**, so Clearly can connect to other apps later:
    - A documented REST API over lists, tasks, notes and files, used with
      personal access tokens that each person creates, names and revokes in
      Settings. Each token has a scope (read only, or read and write) and
      is limited to the person's own spaces, with the same permission checks
      as the app.
    - Webhooks: send an HTTPS POST to an address the person chooses when a task
      is created, completed, changed or deleted. Each request is signed with a
      per-webhook secret so the receiver can check it came from Clearly, and
      failed deliveries are retried for a while and shown in Settings.
    - The web clipper (item 9) and the chat bots (item 12) use this same API.
      It also leaves room for Zapier, Make or IFTTT connectors later.
12. **Text yourself a task** from Telegram (**built**, see
    [TELEGRAM.md](TELEGRAM.md): messages, forwards and WhatsApp shares become
    Inbox tasks with due dates from the text, and photos and files are
    attached. It is locked to the Telegram users in `TELEGRAM_ALLOWED_USERS`.
    Still to do: `#list` and `!`, and commands such as "today"):
    - A Clearly bot on Telegram. You link your account once with a one-time
      code from Settings. After that, any message you send it becomes a task
      in your Inbox, with the same quick-add parsing as the app (dates,
      `#list`, `!` for starred). Photos, voice notes and files sent with the
      message become attachments.
    - The bot can also answer simple commands, such as "today" for what's
      due.
    - Telegram's bot API is free.
    - Bot tokens are server environment variables, like the other keys.

## Phase 3 — native apps

13. **Windows app** (Tauri): tray icon, global quick-add hotkey, notifications.
    The computers helper moves into the Windows app here, so it runs from the
    tray without a terminal.
14. **Phone apps** (Capacitor, Android and iOS), reusing the push reminders
    the web app already has.
15. **Google Calendar, two-way**: it sits with reminders and notifications,
    and even with light calendar use it keeps everything in one place.
    - Connect a Google account in Settings (OAuth, calendar access only).
      Tasks with a due date, or a date and time, appear in a dedicated
      "Clearly" calendar, so your own calendars stay untouched.
    - Changes go both ways. Moving or renaming the event in Google Calendar
      updates the task, and changing the task updates the event. Completing
      or deleting the task removes the event.
    - Optionally show your other calendars' events read-only in a "Today"
      view next to your tasks, so the day's plan is in one place.
    - Kept in sync through Google's push notifications, with a regular check
      as a fallback. Google's OAuth tokens are stored encrypted on the server.

## Phase 4 — depth

16. **Capture**: photo to task (snap a photo and it becomes a task with the
    photo attached) and reusable templates. File previews were moved up and
    built in phase 1.
17. **Collaboration and language**: shared lists with comments; proper Hebrew
    right-to-left support.
18. **Attach from Google Drive and Dropbox**: pick files with each service's
    own file picker, and either link them (always the latest version, opened
    in Drive or Dropbox) or copy them into Clearly (works offline and is
    found by search). Connected in Settings with each service's OAuth. Uses
    the file previews from phase 1.

## Open items

- Backend: live at `https://api.taftaras.com` (still configurable everywhere).
- AI: an API key for each provider you want to use (Anthropic, OpenAI,
  Google, xAI), set in Hostinger environment variables when phase 2 starts.
  ChatGPT, Gemini and Grok chat subscriptions don't include API access, so
  each API is billed separately by its vendor.
- Email-to-task mailbox: `meh@taftaras.com`, waiting for the plan's free
  email to be activated for taftaras.com in hPanel. See `docs/EMAIL_TO_TASK.md`.
- Integrations, when their phase starts:
  - Telegram: a bot created with BotFather.
  - Google Calendar and Drive: a Google Cloud project with an OAuth client.
  - Dropbox: a Dropbox app.
  Each one's keys go in Hostinger environment variables, never in chat.
