// Shared tools for the black-box tests. They know the API only from the outside: an address, HTTP,
// JSON. Nothing here imports the backend, so the same tests can check any backend that serves it.

/** The stack's gateway, as the edge reaches it. Set by run.sh; any running stack works. */
export const BASE_URL = process.env.API_TEST_URL ?? 'http://gateway';

// ── Visitors ────────────────────────────────────────────────────────────────────────────────────
// The API limits requests per visitor IP (10 bookings an hour, 10 failed logins per 15 min). The
// tests all come from one machine, so each test acts as its own visitor: like the server's edge, it
// sends the visitor's address in X-Forwarded-For, which the gateway trusts from private addresses
// (the tests run inside the stack's network). 198.18.0.0/15 is reserved for tests, never a real
// visitor. A random start keeps two runs against the same stack apart.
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
}

export interface ApiResponse {
  status: number;
  headers: Headers;
  /** The parsed JSON, or null when the answer isn't JSON. Typed loosely: each test checks its shape. */
  body: any;
  text: string;
}

export const api = async (path: string, options: RequestOptions = {}): Promise<ApiResponse> => {
  const headers: Record<string, string> = { 'X-Forwarded-For': options.ip ?? newVisitor() };
  if (options.body !== undefined || options.rawBody !== undefined) headers['Content-Type'] = 'application/json';
  if (options.token) headers.Authorization = `Bearer ${options.token}`;

  const response = await fetch(`${BASE_URL}${path}`, {
    method: options.method ?? 'GET',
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
  return { status: response.status, headers: response.headers, body, text };
};

/** The messages of a 400 "Validation failed" answer. */
export const validationMessages = (response: ApiResponse): string[] =>
  (response.body?.errors ?? []).map((issue: { message: string }) => issue.message);

// ── Clinic dates ────────────────────────────────────────────────────────────────────────────────
// The server's clock can't be frozen from outside, so the tests use real dates, in clinic time.

/** Today in the clinic's time zone, as 'YYYY-MM-DD' (en-CA formats dates that way). */
export const clinicToday = (): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Zurich' }).format(new Date());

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

/**
 * A free slot, asked from the API itself: the first one from tomorrow on. Each booking takes its
 * own, so tests never fight over a slot. Stops at the end of the booking window (a 400).
 */
export const freeSlot = async (): Promise<{ date: string; time: string }> => {
  for (let date = addDays(clinicToday(), 1); ; date = addDays(date, 1)) {
    if (isWeekend(date)) continue;
    const response = await api(`/api/available-slots?date=${date}`);
    if (response.status !== 200) break;
    const time = response.body.data[0] as string | undefined;
    if (time) return { date, time };
  }
  throw new Error('No free slot left in the booking window: reset the test stack');
};

// ── Patients and bookings ───────────────────────────────────────────────────────────────────────

/** A Swiss mobile number no other test uses (7 random digits). */
export const uniquePhone = (): string => `+4179${String(Math.floor(Math.random() * 10_000_000)).padStart(7, '0')}`;

export const bookingBody = (slot: { date: string; time: string }, overrides: Record<string, unknown> = {}) => ({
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

// ── Admin ───────────────────────────────────────────────────────────────────────────────────────
// A test admin made by the seed before the run (run.sh's caller; CI does it in the stack job).

export const adminCredentials = () => {
  const username = process.env.API_TEST_ADMIN_USERNAME;
  const password = process.env.API_TEST_ADMIN_PASSWORD;
  if (!username || !password) throw new Error('Set API_TEST_ADMIN_USERNAME and API_TEST_ADMIN_PASSWORD (a seeded admin)');
  return { username, password };
};

let token: string | undefined;
export const adminToken = async (): Promise<string> => {
  if (!token) {
    const response = await api('/api/admin/login', { method: 'POST', body: adminCredentials() });
    if (response.status !== 200) throw new Error(`Test admin login failed: ${response.status} ${response.text}`);
    token = response.body.token as string;
  }
  return token;
};

/** The id of the appointment booked with this phone (the admin list searches phones). */
export const appointmentIdFor = async (phone: string): Promise<number> => {
  const response = await api(`/api/admin/appointments?search=${encodeURIComponent(phone)}`, { token: await adminToken() });
  const id = response.body?.data?.[0]?.id as number | undefined;
  if (!id) throw new Error(`No appointment found for ${phone}: ${response.status} ${response.text}`);
  return id;
};
