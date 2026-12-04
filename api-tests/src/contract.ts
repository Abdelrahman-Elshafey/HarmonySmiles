import { z } from 'zod';

// The API's answers, written down once: one strict schema per answer. "Strict" means a field that
// isn't listed fails the test as surely as a missing one, so a new column can't leak into an answer
// unnoticed, and a renamed one can't break the pages unnoticed. Every test reads the API's answers
// only through these schemas (expectAnswer), which makes this file the contract that any backend
// for these pages must meet, field by field.

// ── Values ──────────────────────────────────────────────────────────────────────────────────────
/** A calendar date as text, never a timestamp: '2026-12-07'. */
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
/** A clinic slot as text: '10:00:00' to '17:30:00', on the half hour. */
const slot = z.string().regex(/^1[0-7]:[03]0:00$/);
/** An instant, as JSON writes a date: '2026-12-04T09:15:00.123Z'. */
const timestamp = z.iso.datetime();
/** A row id: a Postgres integer, sent as a JSON number. */
const id = z.number().int().positive().max(2_147_483_647);
const status = z.enum(['Pending', 'Confirmed', 'Cancelled', 'Completed', 'NoShow']);
/** Stored only as '+' and digits. */
const phone = z.string().regex(/^\+\d{10,15}$/);
/** HS-<year>-<id>, at least 4 digits. */
const medicalRecordNumber = z.string().regex(/^HS-\d{4}-\d{4,}$/);
const name = z.string().min(1).max(50);

const succeeded = <T extends z.ZodType>(data: T) => z.strictObject({ success: z.literal(true), data });

// ── Errors: the same two shapes on every route ──────────────────────────────────────────────────
/** Every refusal: 401, 404, 409, 413, 429, 500, and a 400 that isn't a validation (bad JSON). */
export const failure = z.strictObject({ success: z.literal(false), message: z.string().min(1) });
/** A 400 from validation, with every problem found. */
export const validationFailure = z.strictObject({
  success: z.literal(false),
  message: z.literal('Validation failed'),
  errors: z.array(z.strictObject({ path: z.string(), message: z.string().min(1) })).min(1),
});

// ── Health ──────────────────────────────────────────────────────────────────────────────────────
export const health = z.strictObject({ status: z.literal('ok') });
export const healthDb = z.strictObject({ status: z.literal('ok'), db: z.literal('up') });
export const healthDbDown = z.strictObject({ status: z.literal('error'), db: z.literal('down') });

// ── Public ──────────────────────────────────────────────────────────────────────────────────────
export const slots = succeeded(z.array(slot));
/** Only what the confirmation shows: no ids, which would reveal how many bookings the clinic has. */
export const booked = z.strictObject({
  success: z.literal(true),
  message: z.literal('Appointment booked successfully'),
  data: z.strictObject({ appointment_date: date, appointment_time: slot, status: z.literal('Pending') }),
});

// ── Admin ───────────────────────────────────────────────────────────────────────────────────────
/** Login keeps token and admin at the top level (the pages read them there), and never the hash. */
export const loggedIn = z.strictObject({
  success: z.literal(true),
  message: z.literal('Logged in successfully'),
  token: z.string().regex(/^[\w-]+\.[\w-]+\.[\w-]+$/), // a JWT: header.payload.signature
  admin: z.strictObject({ id, username: z.string().min(1), created_at: timestamp }),
});

const appointmentFields = {
  id,
  patient_id: id,
  appointment_date: date,
  appointment_time: slot,
  visit_reason: z.string().nullable(),
  notes: z.string().nullable(),
  status,
  created_at: timestamp,
  updated_at: timestamp,
};
const appointment = z.strictObject(appointmentFields);
/** A row of the dashboard's list: the appointment plus who it is for. */
const appointmentWithPatient = z.strictObject({
  ...appointmentFields,
  first_name: name,
  last_name: name,
  phone,
  medical_record_number: medicalRecordNumber,
});

const patientFields = {
  id,
  medical_record_number: medicalRecordNumber,
  first_name: name,
  last_name: name,
  phone,
  gender: z.enum(['Male', 'Female']),
  email: z.string().min(1).nullable(),
  created_at: timestamp,
  updated_at: timestamp,
};
/** A patient as the dashboard shows one: an age, never the stored birth year. */
const patient = z.strictObject({ ...patientFields, age: z.number().int().nonnegative() });
/** A patient as stored (the export): the birth year, no age. */
const patientRecord = z.strictObject({ ...patientFields, birth_year: z.number().int().min(1900) });

export const appointmentList = succeeded(z.array(appointmentWithPatient));
export const statusChanged = z.strictObject({
  success: z.literal(true),
  message: z.enum(['Appointment confirmed', 'Appointment cancelled', 'Appointment completed', 'Appointment marked as no-show']),
  data: appointment,
});
export const deleted = z.strictObject({ success: z.literal(true), message: z.literal('Appointment deleted') });

export const patientList = succeeded(z.array(patient));
export const patientProfile = succeeded(
  z.strictObject({ patient, upcomingAppointments: z.array(appointment), pastAppointments: z.array(appointment) }),
);
export const patientExport = succeeded(
  z.strictObject({ exported_at: timestamp, patient: patientRecord, appointments: z.array(appointment) }),
);

const auditAction = z.enum([
  'appointment.confirm', 'appointment.cancel', 'appointment.complete', 'appointment.no-show',
  'appointment.delete', 'appointment.auto-close', 'patient.export',
]);
/** One audit row. No admin only on the end-of-day sweep's rows (appointment.auto-close). */
const auditEntry = z.strictObject({
  id,
  admin_id: id.nullable(),
  admin_username: z.string().min(1).nullable(),
  action: auditAction,
  appointment_id: id.nullable(),
  patient_id: id.nullable(),
  from_status: status.nullable(),
  to_status: status.nullable(),
  created_at: timestamp,
});
export const auditLog = succeeded(z.array(auditEntry));
