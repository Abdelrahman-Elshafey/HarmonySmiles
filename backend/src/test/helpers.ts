import { vi } from 'vitest';
import { query } from '../config/db.js';
import { signToken } from '../utils/jwt.js';
import type { CreateAppointmentDTO } from '../types/appointment.types.js';

/**
 * The fixed "now" most tests use: Monday 2 March 2026, 09:00 in Zurich (08:00 UTC, winter time).
 * Tomorrow (Tue 3 March) is bookable, Sat 7 / Sun 8 March are closed, the last bookable day is 2 April.
 */
export const MONDAY_9AM_ZURICH = '2026-03-02T08:00:00Z';

/**
 * Freezes the clock. Only `Date` is faked (not timers), so Express, pg and Supertest keep working
 * while getClinicNow() and every business rule see the time we choose.
 */
export const setNow = (isoUtc: string): void => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(isoUtc));
};

/** A valid booking for Tue 3 March 2026, 10:00. Override any field per test. */
export const bookingBody = (overrides: Partial<CreateAppointmentDTO> = {}): CreateAppointmentDTO => ({
  first_name: 'Anna',
  last_name: 'Meier',
  phone: '+41791234567',
  birth_year: 1990,
  gender: 'Female',
  appointment_date: '2026-03-03',
  appointment_time: '10:00:00',
  ...overrides,
});

/** A Bearer header for admin id 1. The auth middleware also checks the admin exists: call createTestAdmin() first. */
export const adminAuth = (): string => `Bearer ${signToken({ adminId: 1, username: 'tester' })}`;

/** DB tests: the admin that adminAuth()'s token belongs to (id 1 after resetTables). The hash is never checked. */
export const createTestAdmin = async (): Promise<void> => {
  await query("INSERT INTO admins (username, password_hash) VALUES ('tester', 'not-a-real-hash')");
};

/** DB tests: empty every table and restart the ids at 1 (so MRNs and ids are predictable). */
export const resetTables = async (): Promise<void> => {
  // TRUNCATE doesn't fire the audit log's row triggers (append-only), so tests can still empty it.
  await query('TRUNCATE appointments, patients, admins, admin_audit_log RESTART IDENTITY CASCADE');
};
