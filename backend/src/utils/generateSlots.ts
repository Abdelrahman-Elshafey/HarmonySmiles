import { getClinicNow, isClinicClosedOn, parseISODate } from './clinicTime.js';

const CLINIC_OPEN_HOUR = 10;
const CLINIC_CLOSE_HOUR = 18;
const SLOT_MINUTES = 30;

const pad = (n: number): string => n.toString().padStart(2, '0');
const toTime = (minutes: number): string => `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}:00`;

const SLOT_START_MINUTES = Array.from(
  { length: ((CLINIC_CLOSE_HOUR - CLINIC_OPEN_HOUR) * 60) / SLOT_MINUTES },
  (_, i) => CLINIC_OPEN_HOUR * 60 + i * SLOT_MINUTES
);

// Every bookable start time ('10:00:00' … '17:30:00'). The booking validator accepts only these,
// so the list of slots shown to patients and the list the API accepts can never drift apart.
export const CLINIC_SLOT_TIMES: readonly string[] = SLOT_START_MINUTES.map(toTime);

// Free 30-min slots ("HH:MM:SS") for `date`, 10:00-18:00 clinic time. Saturday/Sunday closed; past slots excluded for today.
export const generateAvailableSlots = (date: string, bookedTimes: string[]): string[] => {
  const targetDate = parseISODate(date);
  if (!targetDate || isClinicClosedOn(targetDate)) {
    return [];
  }

  const now = getClinicNow();
  const isToday = targetDate.toDateString() === now.toDateString();
  const nowMinutes = now.getHours() * 60 + now.getMinutes();

  return SLOT_START_MINUTES
    .filter((minutes) => !isToday || minutes > nowMinutes)
    .map(toTime)
    .filter((time) => !bookedTimes.includes(time));
};
