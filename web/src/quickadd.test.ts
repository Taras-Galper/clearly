import { describe, expect, it } from 'vitest';
import { parseQuickAdd } from './quickadd';

// Monday 14 Dec 2026, 10:00 local time.
const ref = new Date(2026, 11, 14, 10, 0);

describe('parseQuickAdd', () => {
  it('keeps plain text as the title', () => {
    expect(parseQuickAdd('Buy milk', ref)).toEqual({
      title: 'Buy milk', dueDate: null, dueTime: null, starred: false, repeat: null, listName: null,
    });
  });

  it('reads a weekday, time, list and star', () => {
    const r = parseQuickAdd('Call dentist fri 9am #Health !', ref);
    expect(r).toEqual({
      title: 'Call dentist', dueDate: '2026-12-18', dueTime: '09:00', starred: true, repeat: null, listName: 'Health',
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

  it('reads repeats, and dates them', () => {
    const bins = parseQuickAdd('Bins out every thursday 7pm #Home', ref);
    expect([bins.title, bins.repeat, bins.dueDate, bins.dueTime, bins.listName]).toEqual(['Bins out', '1w', '2026-12-17', '19:00', 'Home']);
    const water = parseQuickAdd('Water plants every day', ref);
    expect([water.title, water.repeat, water.dueDate]).toEqual(['Water plants', '1d', '2026-12-14']);
    const rent = parseQuickAdd('Pay rent monthly jan 1', ref);
    expect([rent.title, rent.repeat, rent.dueDate]).toEqual(['Pay rent', '1m', '2027-01-01']);
    // Saturday: the first weekday is Monday.
    expect(parseQuickAdd('Standup every weekday', new Date(2026, 11, 19, 10)).dueDate).toBe('2026-12-21');
  });

  it('turns underscores in #lists into spaces', () => {
    expect(parseQuickAdd('Tiles #Home_Reno', ref).listName).toBe('Home Reno');
  });

  it('does not treat a lone number as a date', () => {
    expect(parseQuickAdd('Order 3 chairs', ref).dueDate).toBeNull();
  });
});
