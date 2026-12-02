import { afterEach, describe, expect, it, vi } from 'vitest';
import { generateAvailableSlots } from './generateSlots.js';
import { MONDAY_9AM_ZURICH, setNow } from '../test/helpers.js';

describe('generateAvailableSlots', () => {
  afterEach(() => vi.useRealTimers());

  it('offers 16 half-hour slots from 10:00 to 17:30 on an open day', () => {
    setNow(MONDAY_9AM_ZURICH);
    const slots = generateAvailableSlots('2026-03-03', []);

    expect(slots).toHaveLength(16);
    expect(slots[0]).toBe('10:00:00');
    expect(slots.at(-1)).toBe('17:30:00');
  });

  it('returns nothing on Saturday and Sunday', () => {
    setNow(MONDAY_9AM_ZURICH);
    expect(generateAvailableSlots('2026-03-07', [])).toEqual([]);
    expect(generateAvailableSlots('2026-03-08', [])).toEqual([]);
  });

  it('leaves out booked times', () => {
    setNow(MONDAY_9AM_ZURICH);
    const slots = generateAvailableSlots('2026-03-03', ['10:00:00', '14:30:00']);

    expect(slots).not.toContain('10:00:00');
    expect(slots).not.toContain('14:30:00');
    expect(slots).toHaveLength(14);
  });

  it('today: leaves out slots that already started (clinic time, 12:10 Zurich)', () => {
    setNow('2026-03-02T11:10:00Z'); // 12:10 in Zurich
    const slots = generateAvailableSlots('2026-03-02', []);

    expect(slots[0]).toBe('12:30:00');
  });
});
