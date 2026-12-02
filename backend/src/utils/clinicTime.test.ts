import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  getClinicNowDateTime,
  getDateRangeForPreset,
  getMaxBookableDate,
  hasAppointmentDateTimePassed,
} from './clinicTime.js';
import { MONDAY_9AM_ZURICH, setNow } from '../test/helpers.js';

// getClinicNow() returns a Date whose *local* fields are Zurich time, so compare local fields.
const localISO = (d: Date): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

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
