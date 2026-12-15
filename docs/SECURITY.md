# Security

What protects Clearly, from the review of 14 December 2026, and what is still open.

## In place

**Accounts and sessions**
- Passwords are hashed with bcrypt, cost 12. Older, weaker hashes are upgraded
  at the next sign-in.
- A sign-in for an unknown email takes as long as one with a wrong password, so
  timing doesn't reveal which emails have accounts. (The sign-up form still says
  when an email is taken; that is a product choice.)
- Session keys are 32 random bytes. The app sends them in the Authorization
  header, never in cookies, so cross-site request forgery doesn't apply. The
  server stores only their SHA-256.
- Sessions unused for 180 days (`SESSION_IDLE_DAYS`) are signed out.
- Settings → Signed-in devices lists each device (by a name it reports, such
  as "Chrome on Windows") and signs out one or all others. Changing the
  password needs the current one (10 tries per 15 minutes) and signs out every
  other device.
- Rate limits, all per address:
  - sign-in: 20 tries per address and email, and 100 per address, every 15 minutes;
  - sign-up: 10 accounts per hour (`REGISTER_PER_HOUR`);
  - PC pairing: 10 tries per 15 minutes.

**Data access**
- Every row belongs to a space, and every read and write checks the person's
  role in it (owner, editor or viewer).
- Every SQL statement uses placeholders. Table and column names come only from
  the server's own lists.
- Input is checked with zod. Notes HTML is cleaned on the server with an
  allow-list of tags, attributes and link types.

**Files**
- Stored under the space and attachment id, never under the uploaded name.
- Served with `Content-Security-Policy: sandbox` and `nosniff`, so an uploaded
  HTML or SVG file can't run scripts. The stored file type is used only if it is
  a plain media type.
- Size limits on uploads (`MAX_UPLOAD_MB`) and on previews (512 KB, images only).

**Browser**
- A Content Security Policy with no inline or outside scripts and no framing.
- Also `X-Frame-Options: DENY`, `nosniff`, a referrer policy, a permissions
  policy and COOP.
- HSTS (one year) is sent on HTTPS responses.

**AI on your computers**
- Covered in [`helper/README.md`](../helper/README.md): pairing codes are single
  use and expire in 10 minutes, and PC keys are stored hashed.
- Only the owner's account can use a PC, and the helper runs only the tools in
  its own config, with the prompt on stdin.
- The helper refuses to pair or connect over plain `http://` except to the
  same machine.
- Task details sent with a prompt are labelled as information, not
  instructions.

**Notifications**
- A device's subscription is tied to its sign-in. Signing out, or the sign-in
  expiring, stops its notifications.
- Subscriptions are accepted only at the real push services (Google, Mozilla,
  Apple, Microsoft) over HTTPS, so the server can't be used to reach other
  addresses.
- Tapping a notification opens only pages of Clearly itself.
- The VAPID private key is made by the server and kept in its database, or set
  in its environment variables. It never reaches a browser. See
  [NOTIFICATIONS.md](NOTIFICATIONS.md).

**Telegram bot**
- Only the Telegram user IDs in `TELEGRAM_ALLOWED_USERS` are served, in private
  chats only. Everyone else gets no reply. An empty setting means nobody.
- Webhook calls must carry a secret header derived from the bot token.
- Linking needs a single-use, 10-minute code from the account's own Settings.
- Text from messages is stored as text, never as markup. Files are capped at
  20 MB, and their types are cleaned up before they are stored.
- A shared bot's token lives in the server's environment variables. A bot
  connected from Settings has its token kept in the database, never sent back
  to the app, and its webhook uses its own random address and secret. Only
  the account that connected it can change or disconnect it. See
  [TELEGRAM.md](TELEGRAM.md).

**Secrets**
- None are in the repository or its history (scanned for API key, token, key
  file and password patterns). `server/.env.example` holds placeholders only.
- Real values live only in the Hostinger Node.js environment variables.

**Dependencies**
- `npm audit`: 0 known vulnerabilities.
- The PWA build tools' `glob` is pinned to a patched version through `overrides`
  in `package.json`.

**Database**
- No remote connections are allowed. The app connects to 127.0.0.1 only.

## Open (owner's decision)

1. **HTTPS on api.taftaras.com is not working yet.** Hostinger's certificate is
   stuck at "Domain challenge failed / waiting for retry", so passwords and
   session keys travel unencrypted until it is fixed. DNS is now correct. Retry
   in hPanel (Security → SSL), or ask Hostinger support. Once it is active, turn
   on "Force HTTPS".
2. **Database user rights.** The app's MySQL user has every right on its own
   database. It needs CREATE, ALTER and INDEX for the start-up migrations, plus
   SELECT, INSERT, UPDATE and DELETE. DROP, TRIGGER, EVENT, routines and views
   could be removed in hPanel. This is low risk, since it is one database used
   only by Clearly.
3. **Session keys are kept in the browser's localStorage.** The strict Content
   Security Policy is the main defence against a script stealing them.
   HttpOnly cookies would also need CSRF protection, and so a larger change.
4. **No "forgot password" yet.** It needs email sending, which waits on email
   activation for taftaras.com. A signed-in person can change their password
   and sign out other devices in Settings.
5. **Prompts to PC AI tools.** Notes can contain text from forwarded email or
   from people a list is shared with. That text is labelled as information,
   but an AI tool can still be misled by it. Keep each tool's own permissions
   (file edits, commands) strict on the PCs.
6. **Hostinger platform.** A shared or cloud plan has no firewall settings to
   change; Hostinger's own WAF and DDoS protection apply. The app runs on Node
   22 (supported until April 2027); move to Node 24 during 2027.
