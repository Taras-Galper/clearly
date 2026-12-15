import { useCallback, useEffect, useState } from 'react';
import {
  telegramConnectBot,
  telegramDisconnectBot,
  telegramLink,
  telegramStatus,
  telegramUnlink,
  type TelegramStatus,
} from '../sync';
import { CopyRow } from './Computers';
import { Icon } from './Icon';

/** Settings → Telegram: link a Telegram chat so messages to the bot become tasks. */
export function TelegramSettings() {
  const [status, setStatus] = useState<TelegramStatus | null>(null);
  const [link, setLink] = useState<{ code: string; url: string | null; expiresAt: number } | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(() => {
    telegramStatus()
      .then((s) => {
        setStatus(s);
        if (s.linked?.length) setLink(null);
      })
      .catch(() => {});
  }, []);
  useEffect(load, [load]);

  // While a link is waiting, check every few seconds whether it was used.
  useEffect(() => {
    if (!link) return;
    const t = setInterval(() => (Date.now() > link.expiresAt ? setLink(null) : load()), 3000);
    window.addEventListener('focus', load);
    return () => {
      clearInterval(t);
      window.removeEventListener('focus', load);
    };
  }, [link, load]);

  if (!status) return null;

  // Connected to the account's own bot.
  if (status.own) {
    return (
      <section className="email-task telegram">
        <h3>
          <Icon name="send" size={16} /> Telegram
        </h3>
        <p className="muted-text">
          Send or forward anything to @{status.own.username} (from WhatsApp too) and it becomes a task in your Inbox. Only
          Telegram user {status.own.allowed.join(', ')} can use it.
        </p>
        {/^\w{5,32}$/.test(status.own.username) && (
          <a className="tg-open" href={`https://t.me/${status.own.username}`} target="_blank" rel="noreferrer">
            Open @{status.own.username} in Telegram
          </a>
        )}
        <button
          className="link-btn"
          onClick={async () => {
            if (!confirm(`Disconnect @${status.own!.username}? Messages to it stop becoming tasks.`)) return;
            await telegramDisconnectBot().catch((e) => setError((e as Error).message));
            load();
          }}
        >
          Disconnect
        </button>
        {error && <p className="error">{error}</p>}
      </section>
    );
  }

  if (!status.enabled) {
    return (
      <section className="email-task telegram">
        <h3>
          <Icon name="send" size={16} /> Telegram
        </h3>
        <OwnBotForm onDone={load} />
      </section>
    );
  }

  const linked = status.linked ?? [];
  const bot = status.bot ? `@${status.bot}` : 'the Clearly bot';

  return (
    <section className="email-task telegram">
      <h3>
        <Icon name="send" size={16} /> Telegram
      </h3>
      {linked.length ? (
        <>
          <p className="muted-text">
            Send or forward anything to {bot} (from WhatsApp too) and it becomes a task in your Inbox. Linked to{' '}
            {linked.map((l) => l.name).join(', ')}.
          </p>
          <button
            className="link-btn"
            onClick={async () => {
              if (!confirm('Unlink Telegram? Messages to the bot stop becoming tasks.')) return;
              await telegramUnlink().catch((e) => setError((e as Error).message));
              load();
            }}
          >
            Unlink
          </button>
        </>
      ) : link ? (
        <div className="pair-steps">
          {link.url && (
            <a className="tg-open" href={link.url} target="_blank" rel="noreferrer">
              Open Telegram and tap Start
            </a>
          )}
          <p className="muted-text">{link.url ? 'Or send this to' : 'Send this to'} {bot}:</p>
          <CopyRow text={`/start ${link.code}`} />
        </div>
      ) : (
        <>
          <p className="muted-text">Send or forward messages to the bot and they become tasks in your Inbox.</p>
          <button
            className="secondary"
            onClick={async () => {
              setError('');
              try {
                setLink(await telegramLink());
              } catch (e) {
                setError((e as Error).message);
              }
            }}
          >
            Link Telegram
          </button>
        </>
      )}
      {error && <p className="error">{error}</p>}
    </section>
  );
}

/** Connect a bot made in @BotFather: its token stays on the server. */
function OwnBotForm({ onDone }: { onDone: () => void }) {
  const [token, setToken] = useState('');
  const [allowed, setAllowed] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <form
      className="tg-form"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError('');
        try {
          await telegramConnectBot(token.trim(), allowed);
          setToken('');
          onDone();
        } catch (err) {
          setError((err as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <p className="muted-text">
        Make a bot with @BotFather (/newbot), then connect it here. Messages you send or forward to it become tasks in your
        Inbox.
      </p>
      <label>
        Bot token
        <input type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} placeholder="From @BotFather" />
      </label>
      <label>
        Your Telegram user ID
        <input inputMode="numeric" value={allowed} onChange={(e) => setAllowed(e.target.value)} placeholder="e.g. 123456789 (from @userinfobot)" />
      </label>
      <button className="secondary" disabled={busy || !token.trim() || !allowed.trim()}>
        {busy ? 'Connecting…' : 'Connect bot'}
      </button>
      {error && <p className="error">{error}</p>}
    </form>
  );
}
