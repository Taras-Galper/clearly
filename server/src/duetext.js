import * as chrono from 'chrono-node';

/**
 * Turn a message into a task: a title, and a due date (and time) when the
 * text names one. Used by the Telegram bot; dates are read in the person's
 * time zone. Numbers are day first (20/12 is 20 December), as in Israel and
 * Europe.
 */

// Lines copied from WhatsApp start with a timestamp and a name, e.g.
// "[14/12/2026, 10:12] Dana: …" or "14/12/2026, 10:12 - Dana: …". That
// timestamp is when it was sent, not when it is due.
const WHATSAPP_PREFIX = /^\s*\[?\d{1,2}[./-]\d{1,2}[./-]\d{2,4},?\s+\d{1,2}:\d{2}(?::\d{2})?(?:\s?[ap]\.?m\.?)?\]?\s*(?:-\s*)?(?:[^:\n]{1,60}:\s*)?/i;
export const stripWhatsApp = (text) =>
  String(text || '')
    .split('\n')
    .map((l) => l.replace(WHATSAPP_PREFIX, ''))
    .join('\n');

// Words chrono doesn't know: Hebrew, Ukrainian and Russian today/tomorrow.
const DAY_WORDS = [
  [/(^|[\s,.!?])(מחרתיים|післязавтра|послезавтра)(?=$|[\s,.!?])/i, 2],
  [/(^|[\s,.!?])(מחר|завтра)(?=$|[\s,.!?])/i, 1],
  [/(^|[\s,.!?])(היום|сьогодні|сегодня)(?=$|[\s,.!?])/i, 0],
];

/** Minutes east of UTC for a time zone at an instant (for chrono). */
export function zoneOffset(tz, instant) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(instant)
      .map((p) => [p.type, p.value]),
  );
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute);
  return Math.round((asUtc - Math.floor(instant.getTime() / 60_000) * 60_000) / 60_000);
}

/** 'YYYY-MM-DD' and 'HH:MM' of an instant in a time zone. */
function localParts(date, tz) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(date)
      .map((x) => [x.type, x.value]),
  );
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}

function addDays(date, days) {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** Find a due date in text. Returns { dueDate, dueTime, match } or nulls. */
export function findDue(text, now = new Date(), tz = 'UTC') {
  const ref = { instant: now, timezone: zoneOffset(tz, now) };
  const opts = { forwardDate: true };
  let hit = chrono.en.GB.parse(text, ref, opts)[0];
  // Day-first reading turns "Dec 20" into a year; the US reading gets it right.
  if (hit && hit.start.date().getTime() < now.getTime() - 366 * 86400_000) hit = chrono.en.parse(text, ref, opts)[0];
  if (hit) {
    const s = hit.start;
    const hasDay = s.isCertain('day') || s.isCertain('weekday');
    const hasTime = s.isCertain('hour');
    if (hasDay || hasTime) {
      const local = localParts(s.date(), tz);
      return { dueDate: local.date, dueTime: hasTime ? local.time : null, match: hit.text };
    }
  }
  const today = localParts(now, tz).date;
  for (const [re, days] of DAY_WORDS) {
    const m = re.exec(text);
    if (m) return { dueDate: addDays(today, days), dueTime: null, match: m[2] };
  }
  return { dueDate: null, dueTime: null, match: null };
}

const TITLE_MAX = 200;

/**
 * A task from a message: the first line is the title (without the date words,
 * when the date is in it); the whole text goes to the notes when there is more.
 */
export function messageToDraft(text, now = new Date(), tz = 'UTC') {
  const clean = stripWhatsApp(text).trim();
  const due = findDue(clean, now, tz);
  const lines = clean.split('\n').map((l) => l.trim()).filter(Boolean);
  let title = lines[0] || '';
  if (due.match && title.includes(due.match)) {
    const without = title
      .replace(due.match, ' ')
      .replace(/\s(on|at|by|due)\s*$/i, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (without) title = without;
  }
  if (title.length > TITLE_MAX) title = `${title.slice(0, TITLE_MAX - 1).trimEnd()}…`;
  const hasMore = lines.length > 1 || (lines[0] || '').length > TITLE_MAX;
  return { title, dueDate: due.dueDate, dueTime: due.dueTime, notesText: hasMore ? String(text).trim() : '' };
}
