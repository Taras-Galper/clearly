import { describe, expect, it } from 'vitest';
import { parseQuickAdd } from './quickadd';

// Monday 14 Dec 2026, 10:00 local time.
const ref = new Date(2026, 11, 14, 10, 0);

describe('parseQuickAdd', () => {
  it('keeps plain text as the title', () => {
    expect(parseQuickAdd('Buy milk', ref)).toEqual({
      title: 'Buy milk', dueDate: null, dueTime: null, starred: false, listName: null,
    });
  });

  it('reads a weekday, time, list and star', () => {
    const r = parseQuickAdd('Call dentist fri 9am #Health !', ref);
    expect(r).toEqual({
      title: 'Call dentist', dueDate: '2026-12-18', dueTime: '09:00', starred: true, listName: 'Health',
    });
  });

  it('reads tomorrow and drops the connector', () => {
    const r = parseQuickAdd('Pay rent by tomorrow', ref);
    expect(r.title).toBe('Pay rent');
    expect(r.dueDate).toBe('2026-12-15');
    expect(r.dueTime).toBeNull();
  });

  it('moves a time that already passed to tomorrow', () => {
    const r = parseQuickAdd('Stand-up at 9am', ref);
    expect(r.dueDate).toBe('2026-12-15');
    expect(r.dueTime).toBe('09:00');
    expect(r.title).toBe('Stand-up');
  });

  it('turns underscores in #lists into spaces', () => {
    expect(parseQuickAdd('Tiles #Home_Reno', ref).listName).toBe('Home Reno');
  });

  it('does not treat a lone number as a date', () => {
    expect(parseQuickAdd('Order 3 chairs', ref).dueDate).toBeNull();
  });
});
