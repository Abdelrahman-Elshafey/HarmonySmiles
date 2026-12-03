export const CLINIC_TIMEZONE = 'Europe/Zurich';

// Current date/time in the clinic's timezone, regardless of the server's own.
export const getClinicNow = (): Date => {
  return new Date(new Date().toLocaleString('en-US', { timeZone: CLINIC_TIMEZONE }));
};

const CLOSED_WEEKDAYS = [0, 6]; // Sunday, Saturday

export const isClinicClosedOn = (date: Date): boolean => {
  return CLOSED_WEEKDAYS.includes(date.getDay());
};

// Latest calendar date (clinic-local, time-of-day ignored) a new appointment may be booked for.
// "Same day next month", clamped to that month's last day — a naive `getMonth() + 1` on e.g. Jan 31
// would otherwise overflow into March (Feb only has 28/29 days), silently widening the 1-month window.
export const getMaxBookableDate = (): Date => {
  const now = getClinicNow();
  const targetMonth = now.getMonth() + 1;
  const lastDayOfTargetMonth = new Date(now.getFullYear(), targetMonth + 1, 0).getDate();
  return new Date(now.getFullYear(), targetMonth, Math.min(now.getDate(), lastDayOfTargetMonth));
};

// The admin list's date_range presets: the validator's z.enum and the type both come from this list (D2).
export const DATE_RANGE_PRESETS = ['today', 'tomorrow', 'week', 'month', 'upcoming', 'previous'] as const;
export type DateRangePreset = (typeof DATE_RANGE_PRESETS)[number];

const pad = (n: number): string => n.toString().padStart(2, '0');
const toISODate = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/**
 * The one place that turns a 'YYYY-MM-DD' string into a Date (local midnight), or null if it isn't
 * a real calendar day. `new Date(2026, 1, 31)` silently rolls over to 3 March, so the parsed date
 * must give back exactly the same year, month and day ("round-trip"), or the input was impossible.
 */
export const parseISODate = (value: string): Date | null => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;

  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(year, month - 1, day);
  const roundTrips = date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
  return roundTrips ? date : null;
};

// Today's calendar date in the clinic (local midnight), for day-level comparisons.
export const getClinicToday = (): Date => {
  const now = getClinicNow();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
};

// Today's calendar date (clinic-local, time-of-day ignored) as 'YYYY-MM-DD'.
export const getClinicTodayISODate = (): string => toISODate(getClinicNow());

// Clinic-local "now" split into a 'YYYY-MM-DD' date and 'HH:MM:SS' time, for comparing
// against stored appointment_date/appointment_time columns without a Date round-trip.
export const getClinicNowDateTime = (): { date: string; time: string } => {
  const now = getClinicNow();
  return {
    date: toISODate(now),
    time: `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`,
  };
};

// An appointment's start as a clinic-local Date, `minutesBefore` earlier (comparable with getClinicNow()).
const appointmentStart = (date: string, time: string, minutesBefore = 0): Date => {
  const day = parseISODate(date);
  if (!day) throw new Error(`Invalid appointment date: ${date}`);

  const [hours = 0, minutes = 0, seconds = 0] = time.split(':').map(Number);
  day.setHours(hours, minutes - minutesBefore, seconds);
  return day;
};

// Whether clinic-local "now" is at or past a given appointment's date+time.
export const hasAppointmentDateTimePassed = (date: string, time: string): boolean =>
  getClinicNow() >= appointmentStart(date, time);

// Q10 (B28): a booking needs this much notice, so nobody books 10:00 at 09:59 before the clinic can see it.
export const MIN_BOOKING_NOTICE_MINUTES = 60;

// Too late to book: the slot starts in less than MIN_BOOKING_NOTICE_MINUTES (exactly that much is fine).
export const isTooLateToBook = (date: string, time: string): boolean =>
  getClinicNow() > appointmentStart(date, time, MIN_BOOKING_NOTICE_MINUTES);

// Inclusive [from, to] calendar-date bounds (YYYY-MM-DD, clinic-local) for an admin dashboard date-range preset.
// "week" is the current ISO week (Monday-Sunday); "month" is the current calendar month.
// "upcoming"/"previous" are open-ended (only one bound set) — today and forward, or strictly before today.
export const getDateRangeForPreset = (preset: DateRangePreset): { from?: string; to?: string } => {
  const today = getClinicToday();

  switch (preset) {
    case 'today':
      return { from: toISODate(today), to: toISODate(today) };

    case 'tomorrow': {
      const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
      return { from: toISODate(tomorrow), to: toISODate(tomorrow) };
    }

    case 'week': {
      const daysSinceMonday = (today.getDay() + 6) % 7;
      const monday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - daysSinceMonday);
      const sunday = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 6);
      return { from: toISODate(monday), to: toISODate(sunday) };
    }

    case 'month': {
      const firstOfMonth = new Date(today.getFullYear(), today.getMonth(), 1);
      const lastOfMonth = new Date(today.getFullYear(), today.getMonth() + 1, 0);
      return { from: toISODate(firstOfMonth), to: toISODate(lastOfMonth) };
    }

    case 'upcoming':
      return { from: toISODate(today) };

    case 'previous': {
      const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
      return { to: toISODate(yesterday) };
    }
  }
};
