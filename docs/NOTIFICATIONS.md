# Notifications

Clearly can send push notifications for tasks coming due:

- **A task with a due time:** a notification when that time comes, with the
  task, the time and its list. Tapping it opens the task.
- **Tasks due today without a time:** one summary each morning, between 8 and
  11 in the device's own time zone. With one task it names the task; with
  several it lists up to four and says how many more.

Each device turns them on in **Settings → Notifications**. The switch appears
only where notifications can work:

- **Android:** Chrome, Edge, Firefox and Samsung Internet, in the browser or as
  an installed app.
- **iPhone and iPad:** iOS 16.4 or later, and only after Clearly is added to the
  Home Screen (Share → Add to Home Screen). Open it from there, then turn the
  switch on.
- **Computers:** Chrome, Edge, Firefox and Safari.

Push needs HTTPS. Until the certificate for the site works, the switch stays
hidden.

## Setting it up on the server (once)

1. **Make the keys.** On your own computer, with Node.js installed:

   ```bash
   npx web-push generate-vapid-keys
   ```

   It prints a public key and a private key. Don't paste them into chats,
   issues or the repository.

2. **Add three environment variables** to the Node.js website in hPanel, next
   to the `DB_*` ones:

   | Name | Value |
   | --- | --- |
   | `VAPID_PUBLIC_KEY` | the public key |
   | `VAPID_PRIVATE_KEY` | the private key |
   | `VAPID_SUBJECT` | the site's address, e.g. `https://api.taftaras.com` |

   Then redeploy (or restart) the site. `https://<address>/api/push/key` should
   now show a `publicKey`.

   Keep the same keys from then on. New keys make every device's subscription
   stop working until it is switched on again.

3. **Add a cron job** in hPanel (Advanced → Cron Jobs), every minute:

   ```bash
   curl -fsS https://<address>/api/push/tick > /dev/null
   ```

   Hostinger stops an idle Node.js app after a few minutes, and a stopped app
   can't send reminders. The cron job wakes it, and it then checks what is due.
   If every 5 minutes is the shortest interval offered, use that: reminders
   then arrive up to 5 minutes late. Extra calls are harmless, since checks
   closer together than 20 seconds are skipped.

Without the keys, notifications are simply off: the switch is hidden and
nothing is sent.

## How it works

- Turning the switch on asks the browser for permission, then for a push
  subscription: an address at the browser maker's push service (Google, Mozilla,
  Apple or Microsoft) plus keys for encrypting messages to that device. The
  server stores it with the account and the sign-in it came from.
- Every minute the server looks at each subscription's tasks due yesterday,
  today and tomorrow (in that device's time zone), in every list the person can
  see, shared lists included. It skips tasks that are done, deleted, archived,
  or subtasks.
- What was sent is recorded per device, so nothing is sent twice. Moving a
  task's due time makes it due again. A reminder more than 15 minutes late is
  dropped, not sent.
- Messages are encrypted for the device; the push service can't read them.

Code: `server/src/push.js` (server), `web/src/push.ts` and
`web/src/components/Notifications.tsx` (switch), `web/public/push-sw.js`
(showing and tapping notifications).

## Privacy and safety

- A device stops getting notifications when it is switched off, when it signs
  out, or when its sign-in expires. Only the person signed in on that device
  gets that device's notifications.
- The server accepts subscriptions only at the real push services, over HTTPS.
  So nobody can make it send requests to other addresses.
- If a push service says a subscription is gone (the browser dropped it), it
  is deleted. After 10 failures in a row it is deleted too.
- Notifications show the task's title and list on the lock screen. That is the
  point of a reminder, but it means anyone holding the phone can read it.
- The private key exists only in the server's environment variables.

## Tests

- `server/test/push.test.js`: subscriptions and their checks, reminders sent
  once and only to the owner, time zones, the morning summary, dropped
  subscriptions, switching off and signing out. A stand-in replaces the push
  service.
- `web/e2e/notifications.mjs`: the Settings switch, a push shown by the real
  service worker, and tapping it to open the task. Run it against a server
  started with VAPID keys.
