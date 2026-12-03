import { z } from 'zod';
import {
  getClinicNow,
  getMaxBookableDate,
  MIN_BOOKING_NOTICE_MINUTES,
  isClinicClosedOn,
  isTooLateToBook,
  parseISODate,
} from '../../utils/clinicTime.js';
import { CLINIC_SLOT_TIMES } from '../../utils/generateSlots.js';
import { isoDate, phone } from './common.js';

// Every max() below matches its column in the DB (patients/appointments), so a value that passes
// here also fits there (audit B3). Change both together.
export const createAppointmentSchema = z
  .object({
    body: z
      .object({
        // Patient. Q8 (B25): any non-blank name; a minimum of 3 refused real names such as Li, Wu or Ng.
        first_name: z
          .string({ error: 'First name is required' })
          .trim()
          .min(1, 'First name is required')
          .max(50, 'First name must be at most 50 characters'),

        last_name: z
          .string({ error: 'Last name is required' })
          .trim()
          .min(1, 'Last name is required')
          .max(50, 'Last name must be at most 50 characters'),

        phone,

        // The upper bound is checked per request: a limit computed once at startup goes stale on 1 January (B9).
        birth_year: z.coerce
          .number({ error: 'Birth year is required' })
          .int('Birth year must be an integer')
          .min(1900, 'Birth year must be 1900 or later')
          .superRefine((year, ctx) => {
            const currentYear = getClinicNow().getFullYear();
            if (year > currentYear) {
              ctx.addIssue({ code: 'custom', message: `Birth year cannot be after ${currentYear}` });
            }
          }),

        gender: z.enum(['Male', 'Female'], { error: 'Gender must be Male or Female' }),

        // '' means "no email" (the form sends it for an empty field): it becomes undefined, stored as NULL.
        email: z
          .string()
          .trim()
          .max(100, 'Email must be at most 100 characters')
          .pipe(z.union([z.literal(''), z.email('Invalid email address')]))
          .transform((value) => value || undefined)
          .optional(),

        // Appointment
        appointment_date: isoDate('Appointment date is required'),

        // Only real slots: a 10:15 booking would overlap the 10:00 and 10:30 patients (B1).
        appointment_time: z
          .string({ error: 'Appointment time is required' })
          .refine((time) => CLINIC_SLOT_TIMES.includes(time), {
            message: 'Time must be a clinic slot: 10:00:00 to 17:30:00, every 30 minutes',
          }),

        visit_reason: z.string().trim().max(255, 'Visit reason must be at most 255 characters').optional(),

        notes: z.string().trim().max(1000, 'Notes must be at most 1000 characters').optional(),
      })
      .strict(),
  })
  .superRefine(({ body }, ctx) => {
    // The rules below need "today", so they can't live in a DB CHECK: the API is their only guard.
    const day = parseISODate(body.appointment_date);
    if (!day || !CLINIC_SLOT_TIMES.includes(body.appointment_time)) return; // already reported above

    const issue = (message: string) => ctx.addIssue({ code: 'custom', path: ['body', 'appointment_date'], message });

    if (isTooLateToBook(body.appointment_date, body.appointment_time)) {
      issue(`Appointments must be booked at least ${MIN_BOOKING_NOTICE_MINUTES / 60} hour in advance`);
    }
    if (isClinicClosedOn(day)) {
      issue('Clinic is closed on Saturdays and Sundays');
    }
    if (day > getMaxBookableDate()) {
      issue('Appointments can only be booked up to 1 month in advance');
    }
  });
