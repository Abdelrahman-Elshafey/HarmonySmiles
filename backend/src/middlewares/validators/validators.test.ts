import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppointmentSchema } from './appointment.validator.js';
import { availableSlotsSchema } from './general.validator.js';
import { MONDAY_9AM_ZURICH, bookingBody, setNow } from '../../test/helpers.js';

// `it.fails` = a known bug from docs/CODE_AUDIT.md: the test describes the *correct* behavior and
// is expected to fail today. When the bug is fixed, Vitest reports it, and `it.fails` becomes `it`.

const book = (overrides: Record<string, unknown> = {}) =>
  createAppointmentSchema.safeParse({ body: { ...bookingBody(), ...overrides } });

const messages = (result: { success: boolean; error?: { issues: { message: string }[] } }): string[] =>
  result.error?.issues.map((issue) => issue.message) ?? [];

describe('createAppointmentSchema', () => {
  beforeEach(() => setNow(MONDAY_9AM_ZURICH));
  afterEach(() => vi.useRealTimers());

  it('accepts a valid booking and coerces birth_year to a number', () => {
    const result = book({ birth_year: '1990' });
    expect(result.success).toBe(true);
    expect(result.data?.body.birth_year).toBe(1990);
  });

  it('rejects a time that already passed today', () => {
    expect(messages(book({ appointment_date: '2026-03-02', appointment_time: '08:30:00' })))
      .toContain('Appointment must be in the future');
  });

  it('rejects Saturday and Sunday', () => {
    expect(messages(book({ appointment_date: '2026-03-07' }))).toContain('Clinic is closed on Saturdays and Sundays');
  });

  it('accepts the last day of the 1-month window and rejects the day after', () => {
    expect(book({ appointment_date: '2026-04-02' }).success).toBe(true);
    expect(messages(book({ appointment_date: '2026-04-03' })))
      .toContain('Appointments can only be booked up to 1 month in advance');
  });

  it('rejects unknown fields (strict) and too-short names', () => {
    expect(book({ is_admin: true }).success).toBe(false);
    expect(messages(book({ first_name: 'Al' }))).toContain('First name must be at least 3 characters');
  });

  it('requires a phone of 10-15 digits with an optional +', () => {
    expect(book({ phone: '+4179123456' }).success).toBe(true); // 10 digits
    expect(book({ phone: '+417912345' }).success).toBe(false); // 9 digits
  });

  it.fails('B1: rejects a time that is not one of the clinic slots', () => {
    expect(book({ appointment_time: '10:15:00' }).success).toBe(false);
    expect(book({ appointment_time: '03:00:00' }).success).toBe(false);
  });

  it.fails('B2: rejects an impossible date such as 31 February', () => {
    expect(book({ appointment_date: '2026-02-31' }).success).toBe(false);
  });

  it.fails('B3: limits match the DB columns (visit_reason 255, email 100)', () => {
    expect(book({ visit_reason: 'x'.repeat(300) }).success).toBe(false);
    expect(book({ email: `${'a'.repeat(95)}@example.com` }).success).toBe(false);
  });
});

describe('availableSlotsSchema', () => {
  beforeEach(() => setNow(MONDAY_9AM_ZURICH));
  afterEach(() => vi.useRealTimers());

  const slots = (date: string) => availableSlotsSchema.safeParse({ query: { date } });

  it('accepts today and dates inside the 1-month window', () => {
    expect(slots('2026-03-02').success).toBe(true);
    expect(slots('2026-04-02').success).toBe(true);
  });

  it('rejects past dates, dates after the window, and a wrong format', () => {
    expect(slots('2026-03-01').success).toBe(false);
    expect(slots('2026-04-03').success).toBe(false);
    expect(slots('03/03/2026').success).toBe(false);
  });
});
