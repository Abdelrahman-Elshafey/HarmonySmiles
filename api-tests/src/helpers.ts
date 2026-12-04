// Shared tools for the black-box tests. They know the API only from the outside: an address, HTTP,
// JSON. Nothing here imports the backend, so the same tests can check any backend that serves it.
import { expect } from 'vitest';
import { z } from 'zod';
import * as contract from './contract.js';
import { TEST_ADMIN } from './fixtures.js';

/** The stack's gateway, as the edge reaches it. Set by run.sh. */
export const BASE_URL = process.env.API_TEST_URL ?? 'http://gateway';

// ── Visitors ────────────────────────────────────────────────────────────────────────────────────
// The API limits requests per visitor IP (10 bookings an hour, 10 failed logins per 15 min). The
// tests all come from one machine, so each request acts as its own visitor: like the server's edge,
// it sends the visitor's address in X-Forwarded-For, which the gateway trusts from private addresses
// (the tests run inside the stack's network). 198.18.0.0/15 is reserved for tests, never a real visitor.
// Each test file gets its own copy of this module: a random start keeps their visitors apart.
let nextVisitor = Math.floor(Math.random() * 60_000);
export const newVisitor = (): string => {
  nextVisitor += 1;
  return `198.18.${(nextVisitor >> 8) & 255}.${nextVisitor & 255}`;
};

// ── Requests ────────────────────────────────────────────────────────────────────────────────────
export interface RequestOptions {
  method?: string;
  body?: unknown;
  token?: string;
  /** The visitor's IP; a new one when left out. */
  ip?: string;
  /** Sent as the raw body instead of JSON (for a malformed request). */
  rawBody?: string;
  headers?: Record<string, string>;
}

export interface ApiResponse {
  method: string;
  path: string;
  status: number;
  headers: Headers;
  /** The parsed JSON, or null. Unknown on purpose: read it only through expectAnswer and a contract schema. */
  body: unknown;
  text: string;
}

export const api = async (path: string, options: RequestOptions = {}): Promise<ApiResponse> => {
  const method = options.method ?? 'GET';
  const headers: Record<string, string> = { 'X-Forwarded-For': options.ip ?? newVisitor(), ...options.headers };
  if (options.body !== undefined || options.rawBody !== undefined) headers['Content-Type'] = 'application/json';
  if (options.token) headers.Authorization = `Bearer ${options.token}`;

  const response = await fetch(`${BASE_URL}${path}`, {
    method,
    headers,
    body: options.rawBody ?? (options.body === undefined ? undefined : JSON.stringify(options.body)),
  });
  const text = await response.text();
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    // Not JSON (a page, an empty error): body stays null, the text is there.
  }
  return { method, path, status: response.status, headers: response.headers, body, text };
};

const REQUEST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * The one way to read an answer: it must have this status, be JSON from the API (with its request
 * id), and match the contract schema exactly. Returns the body, typed by the schema.
 */
export const expectAnswer = <S extends z.ZodType>(response: ApiResponse, status: number, schema: S): z.output<S> => {
  const where = `${response.method} ${response.path}`;
  expect(response.status, `${where} answered ${response.status}: ${response.text.slice(0, 500)}`).toBe(status);
  expect(response.headers.get('content-type'), `${where}: not JSON`).toContain('application/json');
  expect(response.headers.get('x-request-id'), `${where}: no request id`).toMatch(REQUEST_ID);

  const parsed = schema.safeParse(response.body);
  if (!parsed.success) {
    throw new Error(`${where} broke the contract:\n${z.prettifyError(parsed.error)}\nBody: ${response.text.slice(0, 2000)}`);
  }
  return parsed.data;
};

/** A refusal's message (any status). */
export const failureMessage = (response: ApiResponse, status: number): string =>
  expectAnswer(response, status, contract.failure).message;

/** The messages of a 400 "Validation failed" answer. */
export const validationMessages = (response: ApiResponse): string[] =>
  expectAnswer(response, 400, contract.validationFailure).errors.map((issue) => issue.message);

// ── Clinic dates ────────────────────────────────────────────────────────────────────────────────
// The server's clock can't be frozen from outside, so the tests use real dates, in clinic time.
// What needs the past (finished days, the sweep) comes from fixtures.sql.

/** Today in the clinic's time zone, as 'YYYY-MM-DD' (en-CA formats dates that way). */
export const clinicToday = (): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Zurich' }).format(new Date());

/** The clinic's current year. */
export const clinicYear = (): number => Number(clinicToday().slice(0, 4));

/** A 'YYYY-MM-DD' date moved by `days`. Noon UTC, so no time zone can push it to another day. */
export const addDays = (date: string, days: number): string => {
  const day = new Date(`${date}T12:00:00Z`);
  day.setUTCDate(day.getUTCDate() + days);
  return day.toISOString().slice(0, 10);
};

export const isWeekend = (date: string): boolean => [0, 6].includes(new Date(`${date}T12:00:00Z`).getUTCDay());

/** The first Saturday after today. */
export const nextSaturday = (): string => {
  let date = addDays(clinicToday(), 1);
  while (new Date(`${date}T12:00:00Z`).getUTCDay() !== 6) date = addDays(date, 1);
  return date;
};

/** The first weekday after today (never today: a slot an hour away could expire mid-test). */
export const nextWeekday = (): string => {
  let date = addDays(clinicToday(), 1);
  while (isWeekend(date)) date = addDays(date, 1);
  return date;
};

export interface Slot {
  date: string;
  time: string;
}

/**
 * A free slot, asked from the API itself: the first one from tomorrow on. Each booking takes its
 * own, so tests never fight over a slot. Stops at the end of the booking window (a 400).
 */
export const freeSlot = async (): Promise<Slot> => {
  for (let date = addDays(clinicToday(), 1); ; date = addDays(date, 1)) {
    if (isWeekend(date)) continue;
    const response = await api(`/api/available-slots?date=${date}`);
    if (response.status !== 200) break;
    const time = expectAnswer(response, 200, contract.slots).data[0];
    if (time) return { date, time };
  }
  throw new Error('No free slot left in the booking window');
};

// ── Patients and bookings ───────────────────────────────────────────────────────────────────────

/** A Swiss mobile number no other test uses: 7 random digits after +4178 (the fixtures use +4179000…). */
export const uniquePhone = (): string => `+4178${String(Math.floor(Math.random() * 10_000_000)).padStart(7, '0')}`;

export const bookingBody = (slot: Slot, overrides: Record<string, unknown> = {}) => ({
  first_name: 'Api',
  last_name: 'Test',
  phone: uniquePhone(),
  birth_year: 1990,
  gender: 'Female',
  email: '',
  appointment_date: slot.date,
  appointment_time: slot.time,
  ...overrides,
});

/** Books a free slot for a new patient (or `overrides`), and returns the answer and what was sent. */
export const book = async (overrides: Record<string, unknown> = {}) => {
  const body = bookingBody(await freeSlot(), overrides);
  const response = await api('/api/appointments', { method: 'POST', body });
  return { response, body };
};

/** Books, and expects it to work. */
export const bookOk = async (overrides: Record<string, unknown> = {}) => {
  const { response, body } = await book(overrides);
  expectAnswer(response, 201, contract.booked);
  return body;
};

// ── Admin ───────────────────────────────────────────────────────────────────────────────────────

let token: string | undefined;
/** A session of the fixture admin, logged in once per test file. */
export const adminToken = async (): Promise<string> => {
  if (!token) {
    const response = await api('/api/admin/login', { method: 'POST', body: TEST_ADMIN });
    token = expectAnswer(response, 200, contract.loggedIn).token;
  }
  return token;
};

/** GET an admin route, expecting a 200 that matches `schema`. */
export const adminGet = async <S extends z.ZodType>(path: string, schema: S): Promise<z.output<S>> =>
  expectAnswer(await api(path, { token: await adminToken() }), 200, schema);

/** The appointments booked with this phone, from the dashboard's list (it searches phones), by date and time. */
export const appointmentsFor = async (phone: string) =>
  (await adminGet(`/api/admin/appointments?search=${encodeURIComponent(phone)}`, contract.appointmentList)).data;

/** The id of the one appointment booked with this phone. */
export const appointmentIdFor = async (phone: string): Promise<number> => {
  const [appointment, ...more] = await appointmentsFor(phone);
  if (!appointment || more.length > 0) throw new Error(`Expected one appointment for ${phone}`);
  return appointment.id;
};

/** The patients with this phone. */
export const patientsFor = async (phone: string) =>
  (await adminGet(`/api/admin/patients?search=${encodeURIComponent(phone)}`, contract.patientList)).data;

/** A status change (confirm, cancel, complete, no-show) by the test admin. */
export const changeStatus = async (id: number, action: string) =>
  api(`/api/admin/appointments/${id}/${action}`, { method: 'PATCH', token: await adminToken() });

/** The audit log of one appointment, newest first. */
export const auditOf = async (appointmentId: number) =>
  (await adminGet(`/api/admin/audit-log?appointment_id=${appointmentId}`, contract.auditLog)).data;
