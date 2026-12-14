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

## Phase 2 — knowledge

7. **Notebooks** of standalone notes, linked to tasks.
8. **Tags and full search**, including text inside PDFs and photos (OCR).
9. **Chrome web clipper** that saves a page, selection or link as a task or note.
10. **AI assistant (Claude)**, added at the user's request:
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

    Design rules:
    - AI runs only on the server. The Anthropic API key is a Hostinger
      environment variable and never reaches a browser or the repository.
    - It uses the current Claude model (`claude-opus-5-5`), set in one place
      in the server config.
    - AI sees only spaces the person belongs to, and every change it proposes
      goes through the same permission checks and sync as a person's own edit,
      recorded as made by that person.
    - Nothing changes without the person's confirmation.
    - A per-account daily usage limit keeps costs predictable, and AI can be
      switched off for the whole server or for one account.
    - Text sent to AI goes to Anthropic's API. The app says so where AI is
      used, and email and file summaries are opt-in.

## Phase 3 — native apps

11. **Windows app** (Tauri): tray icon, global quick-add hotkey, notifications.
12. **Phone apps** (Capacitor, Android and iOS) with push reminders.

## Phase 4 — depth

13. **Previews and capture**: PDF, image and DXF previews inside tasks; photo to
    task; reusable templates.
14. **Collaboration and language**: shared lists with comments; proper Hebrew
    right-to-left support.

## Open items

- Backend subdomain on Hostinger: not confirmed yet (configurable everywhere).
- AI: an Anthropic API key for the server (from the Claude Console), needed
  when phase 2 starts.
- Email-to-task mailbox: needs a mailbox on the Hostinger plan for the server
  to read (IMAP). See `docs/EMAIL_TO_TASK.md`.
