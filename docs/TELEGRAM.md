# Telegram bot

Send, forward or share anything to Clearly's Telegram bot, and it becomes a
task in your Inbox. That includes messages shared from WhatsApp.

- **The first line becomes the title.** If there is more, the whole text goes
  into the task's notes, with "Forwarded from …" when it was forwarded.
- **Due dates are picked from the text:** "tomorrow at 9am", "friday",
  "20/12" (day first), "Dec 20", "in 3 days", and also מחר / היום, завтра /
  сьогодні / сегодня. The date words are taken out of the title. If there is
  no date, the task has none.
- **WhatsApp copies** start each line with when it was sent
  (`[14/12/2026, 10:12] Dana: …`). That stamp is ignored, so it is never taken
  as the due date.
- **Photos, files, videos and voice notes** are attached to the task, up to
  20 MB each (Telegram's limit for bots). Photos sent together as an album
  become one task.
- **The bot replies** with what it added, e.g. "Added to Inbox: Call the
  plumber / Due Tue 15 Dec, 09:00".

## Setting it up (once)

1. **Make the bot.** In Telegram, open @BotFather, send `/newbot` and follow the
   steps. BotFather gives you a token. Don't paste it into chats, issues or the
   repository.
2. **Find your Telegram user ID.** It's a number; @userinfobot shows it.
3. **Add environment variables** to the Node.js website in hPanel:

   | Name | Value |
   | --- | --- |
   | `TELEGRAM_BOT_TOKEN` | the token from BotFather |
   | `TELEGRAM_ALLOWED_USERS` | your Telegram user ID. For more people, separate the IDs with commas. |
   | `PUBLIC_URL` | the site's https address, e.g. `https://api.taftaras.com` |

   Then redeploy (or restart) the site. On start, the server tells Telegram to
   send the bot's messages to `PUBLIC_URL/api/telegram/webhook`. Telegram only
   accepts an https address with a valid certificate, so this needs HTTPS
   working on the site.
4. **Link your account.** In Clearly, open Settings → Telegram → Link Telegram,
   then "Open Telegram and tap Start". You can also send the `/start …` line it
   shows to the bot. Settings then shows "Linked".

To stop, tap **Unlink** in Settings.

## Who can use it

- **Only the Telegram users in `TELEGRAM_ALLOWED_USERS`.** Messages from anyone
  else get no reply and do nothing. If the setting is empty, nobody can use the
  bot. Changing it needs only a restart, no code change.
- **Only private chats** with the bot. Groups are ignored.
- **An allowed user still has to link first,** with a code made in Settings of
  the account the tasks should go to. The code works once, for 10 minutes. The
  person's time zone is taken from the browser that made the code, so "today"
  and "tomorrow" follow their own calendar.
- **Telegram's calls carry a secret header,** made from the bot token. The
  server refuses webhook calls without it, so nobody can post fake messages
  to the webhook address.
- **Each message is handled once,** even when Telegram sends it again.
- **There is a rate limit:** 30 messages a minute per person.

Code: `server/src/telegram.js` (webhook, linking, files),
`server/src/duetext.js` (titles and dates), and
`web/src/components/Telegram.tsx` (Settings).

## Tests

- `server/test/telegram.test.js`:
  - dates and titles, in several languages and time zones, and WhatsApp copies;
  - the webhook secret, allowed users and private chats only;
  - linking: single use, expiry, strangers;
  - messages becoming tasks once, forwarded text kept as text;
  - photos, albums, files, and files too large to fetch.

  A stand-in plays Telegram's servers.
- `web/e2e/telegram.mjs`: linking from Settings, a message appearing in the
  Inbox with its due date, and unlinking. Run it against a server started with
  a made-up `TELEGRAM_BOT_TOKEN`, `TELEGRAM_ALLOWED_USERS` and
  `TELEGRAM_BOT_USERNAME`. Pass the same token, and one of those IDs as
  `TELEGRAM_TEST_USER`.
