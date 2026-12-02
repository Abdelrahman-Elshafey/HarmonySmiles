import { query, withTransaction } from '../config/db.js';
import { DatabaseError, type PoolClient } from 'pg';
import type {
  Appointment,
  AppointmentStatus,
  AppointmentWithPatient,
  BookingConfirmation,
  CreateAppointmentDTO,
} from '../types/appointment.types.js';
import { AppError } from '../utils/AppError.js';
import { APPOINTMENT_COLUMNS, APPOINTMENT_COLUMNS_A } from '../constants/appointment.constants.js';
import type { AdminActor } from '../types/audit.types.js';
import { generateAvailableSlots } from '../utils/generateSlots.js';
import {
  DateRangePreset,
  getClinicNow,
  getDateRangeForPreset,
  getClinicNowDateTime,
  getClinicTodayISODate,
  hasAppointmentDateTimePassed,
} from '../utils/clinicTime.js';

// Who a booking belongs to (Q1): same phone + first name + last name + birth year = the same patient
// (names compared case-insensitively), otherwise a new patient. One statement does both cases:
// INSERT, or on conflict with unique_patient_identity, UPDATE. Either way RETURNING gives the id,
// and concurrent bookings by the same new patient can't create two rows.
const UPSERT_PATIENT_SQL = `
  INSERT INTO patients (id, medical_record_number, first_name, last_name, phone, birth_year, gender, email)
  VALUES (
    nextval('patients_id_seq'),
    'HS-' || $7::text || '-' || lpad(currval('patients_id_seq')::text, 4, '0'),
    $1, $2, $3, $4, $5, $6
  )
  ON CONFLICT (phone, lower(first_name), lower(last_name), birth_year)
  DO UPDATE SET email = COALESCE(EXCLUDED.email, patients.email)
  RETURNING id
`;

// Q3 (S1): a phone may hold at most this many upcoming (Pending/Confirmed, not yet started)
// appointments, counted over every patient on that phone, so a family can't be used to get around it.
export const MAX_UPCOMING_BOOKINGS_PER_PHONE = 2;

// Lock namespace for pg_advisory_xact_lock(namespace, key): keeps these locks apart from the migrator's.
const BOOKING_LOCK_NAMESPACE = 1;

const assertBookingCapNotReached = async (client: PoolClient, phone: string): Promise<void> => {
  // Two simultaneous bookings for one phone would both count 1 and both insert. This lock makes the
  // second wait until the first commits, so it counts 2. It's released at COMMIT/ROLLBACK, and only
  // bookings for the *same* phone wait for each other.
  await client.query('SELECT pg_advisory_xact_lock($1, hashtext($2))', [BOOKING_LOCK_NAMESPACE, phone]);

  const { date, time } = getClinicNowDateTime();
  const result = await client.query<{ upcoming: number }>(
    `SELECT count(*)::int AS upcoming
     FROM appointments a
     JOIN patients p ON p.id = a.patient_id
     WHERE p.phone = $1
       AND a.status IN ('Pending', 'Confirmed')
       AND (a.appointment_date > $2 OR (a.appointment_date = $2 AND a.appointment_time > $3))`,
    [phone, date, time]
  );

  if ((result.rows[0]?.upcoming ?? 0) >= MAX_UPCOMING_BOOKINGS_PER_PHONE) {
    throw new AppError(
      `This phone number already has ${MAX_UPCOMING_BOOKINGS_PER_PHONE} upcoming appointments. Please call the clinic to book another one.`,
      409
    );
  }
};

export const createAppointmentService = async (data: CreateAppointmentDTO): Promise<BookingConfirmation> => {
  try {
    return await withTransaction(async (client) => {
      await assertBookingCapNotReached(client, data.phone);

      // A returning patient who gives an email updates it; one who leaves it empty keeps the old one.
      // The MRN year is the clinic's year, not the DB server's (B11: UTC is still last year on 1 Jan at 00:30 in Zurich).
      const patientRes = await client.query<{ id: number }>(UPSERT_PATIENT_SQL, [
        data.first_name,
        data.last_name,
        data.phone,
        data.birth_year,
        data.gender,
        data.email ?? null,
        String(getClinicNow().getFullYear()),
      ]);
      const [patient] = patientRes.rows;
      if (!patient) {
        throw new Error('Patient upsert returned no row');
      }

      // Only what the confirmation needs: internal ids (patient_id, id) would reveal how many
      // patients and bookings the clinic has (S7).
      const appointmentRes = await client.query<BookingConfirmation>(
        `INSERT INTO appointments (patient_id, appointment_date, appointment_time, visit_reason, notes)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING appointment_date, appointment_time, status`,
        [patient.id, data.appointment_date, data.appointment_time, data.visit_reason ?? null, data.notes ?? null]
      );
      const [booking] = appointmentRes.rows;
      if (!booking) {
        throw new Error('Appointment insert returned no row');
      }

      return booking;
    });
  } catch (error: unknown) {
    // Two people can see the same free slot; the second INSERT hits the partial unique index (B13).
    if (error instanceof DatabaseError && error.constraint === 'unique_active_appointment') {
      throw new AppError('This time was just booked by someone else. Please pick another slot.', 409);
    }

    throw error;
  }
};

export const getAvailableSlotsService = async (date: string): Promise<string[]> => {
  const bookedRes = await query<{ appointment_time: string }>(
    `SELECT appointment_time FROM appointments WHERE appointment_date = $1 AND status IN ('Pending', 'Confirmed')`,
    [date]
  );

  const bookedTimes = bookedRes.rows.map((row) => row.appointment_time);

  return generateAvailableSlots(date, bookedTimes);
};

// Q2: once an appointment's day has ended, a Confirmed one the clinic didn't close becomes NoShow,
// and a Pending one nobody confirmed becomes Cancelled. Before Stage 5 this fired at the slot's
// *start*, flagging the patient who was sitting in the chair (B5). It runs lazily before admin reads
// (no cron job needed): the admin always sees the result, and the UPDATE touches only stale rows.
const closeFinishedDays = async (): Promise<void> => {
  await query(
    `UPDATE appointments
     SET status = CASE status WHEN 'Confirmed' THEN 'NoShow' ELSE 'Cancelled' END
     WHERE status IN ('Pending', 'Confirmed') AND appointment_date < $1`,
    [getClinicTodayISODate()]
  );
};

export interface ListAppointmentsFilters {
  status?: AppointmentStatus;
  search?: string;
  dateRange?: DateRangePreset;
}

export const listAppointmentsService = async (filters: ListAppointmentsFilters): Promise<AppointmentWithPatient[]> => {
  await closeFinishedDays();

  const conditions: string[] = [];
  const params: unknown[] = [];

  if (filters.status) {
    params.push(filters.status);
    conditions.push(`a.status = $${params.length}`);
  }

  if (filters.search) {
    params.push(`%${filters.search}%`);
    conditions.push(
      `(p.first_name ILIKE $${params.length} OR p.last_name ILIKE $${params.length} OR p.phone ILIKE $${params.length})`
    );
  }

  if (filters.dateRange) {
    const { from, to } = getDateRangeForPreset(filters.dateRange);

    if (from !== undefined) {
      params.push(from);
      conditions.push(`a.appointment_date >= $${params.length}`);
    }

    if (to !== undefined) {
      params.push(to);
      conditions.push(`a.appointment_date <= $${params.length}`);
    }
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const result = await query<AppointmentWithPatient>(
    `SELECT ${APPOINTMENT_COLUMNS_A}, p.first_name, p.last_name, p.phone, p.medical_record_number
     FROM appointments a
     JOIN patients p ON p.id = a.patient_id
     ${whereClause}
     ORDER BY a.appointment_date, a.appointment_time`,
    params
  );

  return result.rows;
};

export interface PatientAppointmentsSplit {
  upcoming: Appointment[];
  past: Appointment[];
}

// All of a patient's appointments (any status), split into upcoming vs past for a profile view.
export const listAppointmentsByPatientIdService = async (patientId: number): Promise<PatientAppointmentsSplit> => {
  await closeFinishedDays();

  const result = await query<Appointment>(
    `SELECT ${APPOINTMENT_COLUMNS} FROM appointments WHERE patient_id = $1 ORDER BY appointment_date, appointment_time`,
    [patientId]
  );

  // By date *and* time: at 15:00, today's 09:00 appointment is already past (B12).
  const isPast = (a: Appointment) => hasAppointmentDateTimePassed(a.appointment_date, a.appointment_time);

  return {
    upcoming: result.rows.filter((a) => !isPast(a)),
    past: result.rows.filter(isPast),
  };
};

export const getAppointmentByIdService = async (id: number): Promise<AppointmentWithPatient> => {
  await closeFinishedDays();

  const result = await query<AppointmentWithPatient>(
    `SELECT ${APPOINTMENT_COLUMNS_A}, p.first_name, p.last_name, p.phone, p.medical_record_number
     FROM appointments a
     JOIN patients p ON p.id = a.patient_id
     WHERE a.id = $1`,
    [id]
  );

  const [appointment] = result.rows;
  if (!appointment) {
    throw new AppError('Appointment not found', 404);
  }

  return appointment;
};

export type StatusAction = 'confirm' | 'cancel' | 'complete' | 'no-show';

interface Transition {
  to: AppointmentStatus;
  /** The only statuses this action may start from (B6). */
  from: readonly AppointmentStatus[];
  /** 'started': the slot's start time has arrived. 'dayNotOver': the appointment's day hasn't ended. */
  when?: 'started' | 'dayNotOver';
  verb: string;
}

// Every allowed status change, in one place. The API enforces it, because the dashboard's
// disabled <option>s are only UX: anyone can send the PATCH by hand. Cancelled is final.
// complete <-> no-show are allowed from each other, so an admin can correct a wrong click.
export const STATUS_TRANSITIONS: Record<StatusAction, Transition> = {
  // 'dayNotOver' is a backstop: the sweep before each change already cancels a past day's Pending.
  confirm: { to: 'Confirmed', from: ['Pending'], when: 'dayNotOver', verb: 'confirm' },
  cancel: { to: 'Cancelled', from: ['Pending', 'Confirmed'], verb: 'cancel' },
  complete: { to: 'Completed', from: ['Pending', 'Confirmed', 'NoShow'], when: 'started', verb: 'complete' },
  'no-show': { to: 'NoShow', from: ['Pending', 'Confirmed', 'Completed'], when: 'started', verb: 'mark as no-show' },
};

/**
 * Changes the status in ONE statement: the rules are part of the UPDATE's WHERE, so nothing can
 * change between checking and writing (B7: the old code did SELECT, then a JS check, then UPDATE).
 * The same statement writes the audit log row (S6), so a change can't happen without its record.
 * Only when no row matched do we look at the row, to tell 404 (no such id) from 409 (rule broken).
 */
export const changeAppointmentStatus = async (
  id: number,
  action: StatusAction,
  actor: AdminActor
): Promise<Appointment> => {
  // B18: apply Q2 first, so the answer doesn't depend on whether someone loaded the dashboard before.
  await closeFinishedDays();

  const rule = STATUS_TRANSITIONS[action];
  const { date, time } = getClinicNowDateTime();

  const params: unknown[] = [id, rule.to, rule.from, actor.adminId, actor.username, `appointment.${action}`];
  let timeCondition = '';
  if (rule.when === 'started') {
    params.push(date, time);
    timeCondition = 'AND (a.appointment_date < $7 OR (a.appointment_date = $7 AND a.appointment_time <= $8))';
  } else if (rule.when === 'dayNotOver') {
    params.push(date);
    timeCondition = 'AND a.appointment_date >= $7';
  }

  // A data-modifying CTE: each step can use the rows the step before returned, and the whole
  // statement is atomic, so the UPDATE and its log row both happen or neither does.
  // - previous: FOR UPDATE locks the row and reads its latest status (the log's from_status).
  // - updated: the rule-checked UPDATE; no row when a rule is broken, so nothing gets logged.
  // - logged: the audit row, written from whatever `updated` returned (zero or one row).
  const result = await query<Appointment>(
    `WITH previous AS (
       SELECT id, status FROM appointments WHERE id = $1 FOR UPDATE
     ), updated AS (
       UPDATE appointments a SET status = $2
       FROM previous
       WHERE a.id = previous.id AND a.status = ANY($3::text[]) ${timeCondition}
       RETURNING ${APPOINTMENT_COLUMNS_A}, previous.status AS from_status
     ), logged AS (
       INSERT INTO admin_audit_log (admin_id, admin_username, action, appointment_id, patient_id, from_status, to_status)
       SELECT $4::int, $5::text, $6::text, id, patient_id, from_status, status FROM updated
     )
     SELECT ${APPOINTMENT_COLUMNS} FROM updated`, // updated_at: DB trigger
    params
  );
  const [updated] = result.rows;
  if (updated) return updated;

  const current = await query<Pick<Appointment, 'status'>>('SELECT status FROM appointments WHERE id = $1', [id]);
  const [appointment] = current.rows;
  if (!appointment) {
    throw new AppError('Appointment not found', 404);
  }
  if (!rule.from.includes(appointment.status)) {
    throw new AppError(`Cannot ${rule.verb} an appointment that is ${appointment.status}`, 409);
  }
  if (rule.when === 'started') {
    throw new AppError(`Cannot ${rule.verb} an appointment before its scheduled date and time`, 409);
  }
  throw new AppError(`Cannot ${rule.verb} an appointment whose day has already passed`, 409);
};

// The DELETE and its audit row in one statement. The log keeps the ids and the last status,
// not the patient's name: the record that a deletion happened survives the appointment.
export const deleteAppointmentService = async (id: number, actor: AdminActor): Promise<void> => {
  const result = await query(
    `WITH deleted AS (
       DELETE FROM appointments WHERE id = $1 RETURNING id, patient_id, status
     )
     INSERT INTO admin_audit_log (admin_id, admin_username, action, appointment_id, patient_id, from_status)
     SELECT $2::int, $3::text, 'appointment.delete', id, patient_id, status FROM deleted
     RETURNING appointment_id`,
    [id, actor.adminId, actor.username]
  );

  if (result.rows.length === 0) {
    throw new AppError('Appointment not found', 404);
  }
};
