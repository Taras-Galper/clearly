# Email to task

Every Clearly account has a private address such as
`tasks+3f9a1c2b7d4e@example.com`. Mail sent or forwarded there becomes a task in
that account's **Inbox**:

- the subject becomes the title, without leading `Fwd:`, `FW:` or `RE:`
- the email body, and who sent it, become the task's notes
- the email's files become the task's attachments, downloadable on any device

People find their address under **Account → Email to task** and can replace it
with a new one at any time. The old address then stops working.

## Server setup (once)

1. In hPanel, create a mailbox for receiving tasks, for example `tasks@<your domain>`.
2. Set these environment variables on the Node.js website:

   | Name | Value |
   | --- | --- |
   | `MAIL_ENABLED` | `true` |
   | `MAIL_ADDRESS` | `tasks@<your domain>` (the address people see, before `+code`) |
   | `IMAP_HOST` | `imap.hostinger.com` |
   | `IMAP_PORT` | `993` |
   | `IMAP_USER` | `tasks@<your domain>` |
   | `IMAP_PASSWORD` | the mailbox password |
   | `MAIL_POLL_SECONDS` | `60` (how often the mailbox is checked) |

3. Restart the site. The log shows `[mail] reading tasks@… every 60s`.

The server checks the mailbox for unread messages, turns each into a task and
marks it read. A message is never added twice, even if it is read again.

### If `+` addresses are not delivered

Plus addressing (`tasks+code@…`) must reach the `tasks@` mailbox. If the mail
host does not deliver it, set up a **catch-all** for the domain into the
`tasks@` mailbox instead. The server also accepts the bare code as the whole
address (`3f9a1c2b7d4e@<your domain>`).

## For users: Gmail

- **One email**: open it, choose **Forward**, and send it to your Clearly address.
- **Automatically**: Settings → *See all settings* → **Forwarding and POP/IMAP**
  → *Add a forwarding address*. Gmail sends a confirmation code to that address.
  It shows up as a task in your Clearly Inbox, with the code in the notes. Then create a
  filter (for example, emails you label *todo*, or from a certain sender) with
  **Forward it to** your Clearly address.

## For users: Outlook

- **One email**: **Forward** it to your Clearly address.
- **Automatically**: Settings → Mail → **Rules** → *Add new rule* → pick a
  condition → **Forward to** your Clearly address. Some work and school accounts
  block forwarding outside the organization; forwarding by hand still works there.

## Security

Anyone who knows an account's address can add tasks to it, so it acts like a
password. Replace it if it leaks. Messages are size-limited by `MAX_UPLOAD_MB`
per attachment (up to 20 attachments per email). Notes from email are cleaned
of scripts and unsafe HTML before they are stored.
