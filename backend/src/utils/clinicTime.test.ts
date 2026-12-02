import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  getClinicNowDateTime,
  getDateRangeForPreset,
  getMaxBookableDate,
  hasAppointmentDateTimePassed,
  parseISODate,
} from './clinicTime.js';
import { MONDAY_9AM_ZURICH, setNow } from '../test/helpers.js';

// getClinicNow() returns a Date whose *local* fields are Zurich time, so compare local fields.
const localISO = (d: Date): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

describe('parseISODate', () => {
  it('returns local midnight for a real date', () => {
    const date = parseISODate('2024-02-29'); // a leap day
    expect(date && localISO(date)).toBe('2024-02-29');
    expect(date?.getHours()).toBe(0);
  });

  it('B2: rejects impossible dates instead of rolling them over', () => {
    expect(parseISODate('2026-02-31')).toBeNull();
    expect(parseISODate('2025-02-29')).toBeNull(); // not a leap year
    expect(parseISODate('2026-13-01')).toBeNull();
    expect(parseISODate('2026-00-10')).toBeNull();
  });

  it('rejects anything that is not exactly YYYY-MM-DD', () => {
    for (const value of ['2026-3-3', '03/03/2026', '2026-03-03T10:00', '', '2026-03-03 ']) {
      expect(parseISODate(value)).toBeNull();
    }
  });
});

describe('clinicTime', () => {
  afterEach(() => vi.useRealTimers());

  it('reads "now" in Zurich time, not server time', () => {
    setNow(MONDAY_9AM_ZURICH);
    expect(getClinicNowDateTime()).toEqual({ date: '2026-03-02', time: '09:00:00' });
  });

  it('booking window ends on the same day next month', () => {
    setNow(MONDAY_9AM_ZURICH);
    expect(localISO(getMaxBookableDate())).toBe('2026-04-02');
  });

  it('booking window is clamped to the shorter month (31 Jan -> 28 Feb, not 3 March)', () => {
    setNow('2026-01-31T09:00:00Z');
    expect(localISO(getMaxBookableDate())).toBe('2026-02-28');
  });

  it('date-range presets: week is Monday to Sunday, previous/upcoming are open-ended', () => {
    setNow('2026-03-04T09:00:00Z'); // Wednesday
    expect(getDateRangeForPreset('today')).toEqual({ from: '2026-03-04', to: '2026-03-04' });
    expect(getDateRangeForPreset('tomorrow')).toEqual({ from: '2026-03-05', to: '2026-03-05' });
    expect(getDateRangeForPreset('week')).toEqual({ from: '2026-03-02', to: '2026-03-08' });
    expect(getDateRangeForPreset('month')).toEqual({ from: '2026-03-01', to: '2026-03-31' });
    expect(getDateRangeForPreset('upcoming')).toEqual({ from: '2026-03-04' });
    expect(getDateRangeForPreset('previous')).toEqual({ to: '2026-03-03' });
  });

  it('an appointment has "passed" from its start time on', () => {
    setNow(MONDAY_9AM_ZURICH);
    expect(hasAppointmentDateTimePassed('2026-03-02', '09:00:00')).toBe(true);
    expect(hasAppointmentDateTimePassed('2026-03-02', '09:30:00')).toBe(false);
  });
});
