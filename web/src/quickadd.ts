import * as chrono from 'chrono-node/en';
import { toISODate } from './dates';
import { findRepeat, firstDue, type RepeatRule } from './repeat';

export interface QuickAdd {
  title: string;
  dueDate: string | null;
  dueTime: string | null;
  starred: boolean;
  repeat: RepeatRule | null; // from "every week", "daily", "every monday"…
  listName: string | null; // from #Name; matched against lists by the caller
}

/**
 * Parse a quick-add line such as "Call dentist fri 9am #Health !".
 * - a date or time anywhere ("tomorrow", "next mon", "dec 20", "at 5pm")
 * - "#List" files it into that list
 * - a standalone "!" stars it
 * - "every day", "weekly", "every 2 weeks", "every monday" make it repeat
 */
export function parseQuickAdd(input: string, ref: Date = new Date()): QuickAdd {
  let text = ` ${input} `;
  let starred = false;
  let listName: string | null = null;

  if (/\s!+(?=\s)/.test(text)) {
    starred = true;
    text = text.replace(/\s!+(?=\s)/g, ' ');
  }

  const tag = /\s#([^\s#]+)(?=\s)/.exec(text);
  if (tag) {
    listName = tag[1].replace(/_/g, ' ');
    text = text.replace(tag[0], ' ');
  }

  const rep = findRepeat(text);
  text = rep.text;

  let dueDate: string | null = null;
  let dueTime: string | null = null;
  const results = chrono.parse(text, ref, { forwardDate: true });
  const hit = results[0];
  if (hit) {
    const start = hit.start;
    const d = start.date();
    const hasDay = start.isCertain('day') || start.isCertain('weekday');
    const hasTime = start.isCertain('hour');
    if (hasDay || hasTime) {
      dueDate = toISODate(d);
      if (hasTime) {
        dueTime = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
        // A bare time that already passed today means tomorrow.
        if (!hasDay && d.getTime() < ref.getTime()) {
          const next = new Date(d);
          next.setDate(next.getDate() + 1);
          dueDate = toISODate(next);
        }
      }
      text = text.slice(0, hit.index) + ' ' + text.slice(hit.index + hit.text.length);
      // Drop a dangling connector left behind, e.g. "Pay rent on" / "Call at".
      text = text.replace(/\s(on|at|by|due)\s*$/i, ' ');
    }
  }

  // A repeating task needs a date to repeat from.
  if (rep.rule && !dueDate) dueDate = firstDue(rep.rule, toISODate(ref));

  const title = text.replace(/\s+/g, ' ').trim();
  return { title: title || input.trim(), dueDate, dueTime, starred, repeat: rep.rule, listName };
}
