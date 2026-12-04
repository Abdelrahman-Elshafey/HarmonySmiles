import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppointmentSchema } from './appointment.validator.js';
import { availableSlotsSchema } from './general.validator.js';
import { loginSchema } from './login.validator.js';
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

  it('B28: rejects a slot that passed or starts in less than 1 hour', () => {
    setNow('2026-03-02T10:00:00Z'); // Monday 11:00 in Zurich
    const TOO_SOON = 'Appointments must be booked at least 1 hour in advance';
    expect(messages(book({ appointment_date: '2026-03-02', appointment_time: '10:30:00' }))).toEqual([TOO_SOON]);
    expect(messages(book({ appointment_date: '2026-03-02', appointment_time: '11:30:00' }))).toEqual([TOO_SOON]);
    expect(book({ appointment_date: '2026-03-02', appointment_time: '12:00:00' }).success).toBe(true); // exactly 1 hour
  });

  it('rejects Saturday and Sunday', () => {
    expect(messages(book({ appointment_date: '2026-03-07' }))).toContain('Clinic is closed on Saturdays and Sundays');
  });

  it('accepts the last day of the 1-month window and rejects the day after', () => {
    expect(book({ appointment_date: '2026-04-02' }).success).toBe(true);
    expect(messages(book({ appointment_date: '2026-04-03' })))
      .toContain('Appointments can only be booked up to 1 month in advance');
  });

  it('rejects unknown fields (strict)', () => {
    expect(book({ is_admin: true }).success).toBe(false);
  });

  it('B25 (Q8): short real names (Li, Wu, Ng) are accepted; blank ones are not', () => {
    expect(book({ first_name: 'Li', last_name: 'Wu' }).success).toBe(true);
    expect(book({ first_name: 'A', last_name: 'Ng' }).success).toBe(true);
    expect(messages(book({ first_name: '   ' }))).toContain('First name is required');
    expect(messages(book({ last_name: '' }))).toContain('Last name is required');
  });

  it('requires a phone with country code: 10-15 digits after the +', () => {
    expect(book({ phone: '+4179123456' }).success).toBe(true); // 10 digits
    expect(book({ phone: '+417912345' }).success).toBe(false); // 9 digits
    expect(messages(book({ phone: '0791234567' }))).toContain('Phone must include the country code, e.g. +41 79 123 45 67');
  });

  it('B8: normalizes the phone, so one number typed three ways is stored the same', () => {
    for (const typed of ['+41 79 123 45 67', '0041791234567', '+41 (0)79 123-45-67']) {
      expect(book({ phone: typed }).data?.body.phone).toBe('+41791234567');
    }
  });

  it('B1: rejects a time that is not one of the clinic slots', () => {
    const slotMessage = 'Time must be a clinic slot: 10:00:00 to 17:30:00, every 30 minutes';
    expect(messages(book({ appointment_time: '10:15:00' }))).toEqual([slotMessage]);
    expect(book({ appointment_time: '03:00:00' }).success).toBe(false);
    expect(book({ appointment_time: '18:00:00' }).success).toBe(false);
    expect(book({ appointment_time: '17:30:00' }).success).toBe(true);
  });

  it('B2: rejects an impossible date such as 31 February', () => {
    expect(messages(book({ appointment_date: '2026-02-31' }))).toEqual(['Date must be a real date in YYYY-MM-DD format']);
  });

  it('B3: limits match the DB columns (visit_reason 255, email 100)', () => {
    expect(book({ visit_reason: 'x'.repeat(255) }).success).toBe(true);
    expect(messages(book({ visit_reason: 'x'.repeat(256) }))).toContain('Visit reason must be at most 255 characters');
    expect(messages(book({ email: `${'a'.repeat(89)}@example.com` }))).toContain('Email must be at most 100 characters');
  });

  it("email: '' and a missing email both mean no email; a real one is trimmed", () => {
    expect(book({ email: '' }).data?.body.email).toBeUndefined();
    expect(book().data?.body.email).toBeUndefined();
    expect(book({ email: ' anna@example.com ' }).data?.body.email).toBe('anna@example.com');
    expect(messages(book({ email: 'not-an-email' }))).toContain('Invalid email address');
  });

  it('B9: the birth-year limit follows the clinic clock, not the server start time', () => {
    expect(messages(book({ birth_year: 2027 }))).toContain('Birth year cannot be after 2026');

    setNow('2027-01-04T08:00:00Z'); // the same process, after New Year (a Monday)
    expect(book({ birth_year: 2027, appointment_date: '2027-01-05' }).success).toBe(true);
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

  it('B2: rejects an impossible date with a clear message', () => {
    expect(slots('2026-03-32').error?.issues.map((issue) => issue.message)).toEqual([
      'Date must be a real date in YYYY-MM-DD format',
    ]);
  });
});

describe('loginSchema', () => {
  const login = (username: string, password: string) => loginSchema.safeParse({ body: { username, password } });
  const messages = (username: string, password: string) => login(username, password).error?.issues.map((issue) => issue.message);

  it('accepts a normal login, and the limits themselves', () => {
    expect(login('admin', 'a-long-enough-password').success).toBe(true);
    expect(login('a'.repeat(50), 'p'.repeat(72)).success).toBe(true);
  });

  it('S24: a username longer than its column (50) is refused', () => {
    expect(messages('a'.repeat(51), 'whatever-password')).toEqual(['Username is too long']);
  });

  it('S24: a password over the 72 bytes bcrypt reads is refused, counted in bytes, not characters', () => {
    expect(messages('admin', 'p'.repeat(73))).toEqual(['Password is too long']);
    // "é" is 2 bytes in UTF-8: 37 of them are 74 bytes but only 37 characters.
    expect(messages('admin', 'é'.repeat(37))).toEqual(['Password is too long']);
    expect(login('admin', 'é'.repeat(36)).success).toBe(true);
  });
});
