import { describe, expect, it } from 'vitest';
import { findRepeat, firstDue, nextDue, repeatLabel } from './repeat';

describe('nextDue', () => {
  it('steps from the due date', () => {
    expect(nextDue('2026-12-15', '1d', '2026-12-15')).toBe('2026-12-16');
    expect(nextDue('2026-12-15', '1w', '2026-12-15')).toBe('2026-12-22');
    expect(nextDue('2026-12-15', '2w', '2026-12-15')).toBe('2026-12-29');
    expect(nextDue('2026-12-15', '1m', '2026-12-15')).toBe('2027-01-15');
    expect(nextDue('2026-12-15', '1y', '2026-12-15')).toBe('2027-12-15');
  });
  it('keeps the day of the month, or the last day', () => {
    expect(nextDue('2027-01-31', '1m', '2027-01-31')).toBe('2027-02-28');
    expect(nextDue('2027-01-31', '1m', '2027-03-01')).toBe('2027-03-31');
    expect(nextDue('2028-02-29', '1y', '2028-02-29')).toBe('2029-02-28');
  });
  it('skips occurrences already past', () => {
    expect(nextDue('2026-12-01', '1w', '2026-12-15')).toBe('2026-12-22');
    expect(nextDue('2026-12-10', '1d', '2026-12-15')).toBe('2026-12-16');
  });
  it('done early: the one after the due date', () => {
    expect(nextDue('2026-12-20', '1w', '2026-12-15')).toBe('2026-12-27');
  });
  it('undated: from today', () => {
    expect(nextDue(null, '1d', '2026-12-15')).toBe('2026-12-16');
  });
  it('weekdays skip the weekend', () => {
    expect(nextDue('2026-12-18', 'wd', '2026-12-18')).toBe('2026-12-21'); // Fri → Mon
    expect(nextDue('2026-12-15', 'wd', '2026-12-15')).toBe('2026-12-16');
    expect(firstDue('wd', '2026-12-19')).toBe('2026-12-21'); // Sat → Mon
    expect(firstDue('1w', '2026-12-19')).toBe('2026-12-19');
  });
});

describe('findRepeat', () => {
  const r = (s: string) => {
    const f = findRepeat(` ${s} `);
    return [f.rule, f.text.replace(/\s+/g, ' ').trim()];
  };
  it('reads common phrases', () => {
    expect(r('Water plants every day')).toEqual(['1d', 'Water plants']);
    expect(r('Standup every weekday 9am')).toEqual(['wd', 'Standup 9am']);
    expect(r('Pay rent monthly on the 1st')).toEqual(['1m', 'Pay rent on the 1st']);
    expect(r('Bins every monday')).toEqual(['1w', 'Bins monday']);
    expect(r('Review every 2 weeks')).toEqual(['2w', 'Review']);
    expect(r('Haircut every other month')).toEqual(['2m', 'Haircut']);
    expect(r('Renew insurance yearly')).toEqual(['1y', 'Renew insurance']);
    expect(r('Call mum')).toEqual([null, 'Call mum']);
    expect(r('Everyday carry list')).toEqual([null, 'Everyday carry list']);
  });
  it('labels', () => {
    expect(repeatLabel('1d')).toBe('Every day');
    expect(repeatLabel('3w')).toBe('Every 3 weeks');
    expect(repeatLabel('wd')).toBe('Every weekday');
    expect(repeatLabel(null)).toBe('');
  });
});
