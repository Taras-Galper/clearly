import { useCallback, useEffect, useState } from 'react';
import { telegramLink, telegramStatus, telegramUnlink, type TelegramStatus } from '../sync';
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

  if (!status?.enabled) return null;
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
