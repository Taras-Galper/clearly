/**
 * Repeating tasks. A rule is 'wd' (every weekday) or a count and a unit:
 * '1d' every day, '2w' every 2 weeks, '1m' every month, '1y' every year.
 * Completing a repeating task makes its next one, due on the next date.
 */
import { fromISODate, toISODate } from './dates';

export type RepeatRule = string;
export const REPEAT_RE = /^(wd|[1-9]\d?[dwmy])$/;

/** The choices offered in task details, in order. */
export const REPEAT_CHOICES: { rule: RepeatRule; label: string }[] = [
  { rule: '1d', label: 'Every day' },
  { rule: 'wd', label: 'Every weekday' },
  { rule: '1w', label: 'Every week' },
  { rule: '2w', label: 'Every 2 weeks' },
  { rule: '1m', label: 'Every month' },
  { rule: '1y', label: 'Every year' },
];

const UNIT_NAMES: Record<string, [string, string]> = { d: ['day', 'days'], w: ['week', 'weeks'], m: ['month', 'months'], y: ['year', 'years'] };

export function repeatLabel(rule: RepeatRule | null | undefined): string {
  if (!rule || !REPEAT_RE.test(rule)) return '';
  if (rule === 'wd') return 'Every weekday';
  const n = Number(rule.slice(0, -1));
  const [one, many] = UNIT_NAMES[rule.slice(-1)];
  return n === 1 ? `Every ${one}` : `Every ${n} ${many}`;
}

const isWeekday = (d: Date) => d.getDay() !== 0 && d.getDay() !== 6;

/** The date k steps after base; months and years keep the day, or the month's last day. */
function step(base: string, rule: RepeatRule, k: number): string {
  const b = fromISODate(base);
  const n = Number(rule.slice(0, -1)) * k;
  switch (rule.slice(-1)) {
    case 'd':
      return toISODate(new Date(b.getFullYear(), b.getMonth(), b.getDate() + n));
    case 'w':
      return toISODate(new Date(b.getFullYear(), b.getMonth(), b.getDate() + 7 * n));
    default: {
      const months = rule.endsWith('y') ? 12 * n : n;
      const first = new Date(b.getFullYear(), b.getMonth() + months, 1);
      const last = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
      return toISODate(new Date(first.getFullYear(), first.getMonth(), Math.min(b.getDate(), last)));
    }
  }
}

/**
 * The next due date after completing a task due on `due` (or undated) today.
 * Occurrences that are already past are skipped, so the next one is after today.
 */
export function nextDue(due: string | null, rule: RepeatRule, today: string): string {
  const base = due ?? today;
  if (rule === 'wd') {
    const d = fromISODate(base > today ? base : today);
    do d.setDate(d.getDate() + 1);
    while (!isWeekday(d));
    return toISODate(d);
  }
  let k = 1;
  let next = step(base, rule, k);
  while (next <= today && k < 10_000) next = step(base, rule, ++k);
  return next;
}

/** The first due date for a new repeating task with no date: today, or the next weekday. */
export function firstDue(rule: RepeatRule, today: string): string {
  if (rule !== 'wd' || isWeekday(fromISODate(today))) return today;
  return nextDue(today, 'wd', today);
}

const DAY_NAMES = '(monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tues?|wed|thu(?:rs?)?|fri|sat|sun)';
const UNIT = '(day|week|month|year)s?';

/**
 * Finds a repeat in quick-add text ("every day", "weekly", "every 2 weeks",
 * "every monday"). Returns the rule and the text without it; a day name stays
 * in the text so the date parser makes it the first due date.
 */
export function findRepeat(text: string): { rule: RepeatRule | null; text: string } {
  const patterns: [RegExp, (m: RegExpExecArray) => [RepeatRule, string]][] = [
    [new RegExp(`\\bevery\\s+(\\d{1,2}|other)\\s+${UNIT}\\b`, 'i'), (m) => [`${m[1].toLowerCase() === 'other' ? 2 : Number(m[1])}${m[2][0].toLowerCase()}`, ' ']],
    [/\b(every\s+weekday|on\s+weekdays|weekdays)\b/i, () => ['wd', ' ']],
    [new RegExp(`\\bevery\\s+${DAY_NAMES}\\b`, 'i'), (m) => ['1w', ` ${m[1]} `]],
    [new RegExp(`\\bevery\\s+${UNIT}\\b`, 'i'), (m) => [`1${m[1][0].toLowerCase()}`, ' ']],
    [/\b(daily)\b/i, () => ['1d', ' ']],
    [/\b(weekly)\b/i, () => ['1w', ' ']],
    [/\b(monthly)\b/i, () => ['1m', ' ']],
    [/\b(yearly|annually)\b/i, () => ['1y', ' ']],
  ];
  for (const [re, make] of patterns) {
    const m = re.exec(text);
    if (!m) continue;
    const [rule, keep] = make(m);
    if (!REPEAT_RE.test(rule)) continue;
    return { rule, text: text.slice(0, m.index) + keep + text.slice(m.index + m[0].length) };
  }
  return { rule: null, text };
}
