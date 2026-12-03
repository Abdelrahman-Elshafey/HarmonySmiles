// The admin side of appointments (D5): the end-of-day sweep, lists, the status-transition table and
// deletes, each change written to the audit log. The public booking lives in booking.service.ts.
import { query } from '../config/db.js';
import { ACTIVE_STATUSES, APPOINTMENT_COLUMNS, APPOINTMENT_COLUMNS_A } from '../constants/appointment.constants.js';
import type { Appointment, AppointmentStatus, AppointmentWithPatient } from '../types/appointment.types.js';
import type { AuditAction } from '../types/audit.types.js';
import type { AdminIdentity } from '../types/auth.types.js';
import { AppError } from '../utils/AppError.js';
import {
  DateRangePreset,
  getClinicNowDateTime,
  getClinicTodayISODate,
  getDateRangeForPreset,
  hasAppointmentDateTimePassed,
} from '../utils/clinicTime.js';
import { containsPattern } from '../utils/sql.js';

// Q2: once an appointment's day has ended, a Confirmed one the clinic didn't close becomes NoShow,
// and a Pending one nobody confirmed becomes Cancelled. It runs lazily before admin reads, status
// changes and exports (no cron job needed), and the UPDATE touches only stale rows.
// B26 (Q9): each change gets a system audit row (no admin) in the same statement, like an admin's.
// FOR UPDATE: when two requests sweep at once, the second waits, then finds the rows already
// closed, so nothing is changed or logged twice.
const AUTO_CLOSE: AuditAction = 'appointment.auto-close';

export const closeFinishedDays = async (): Promise<void> => {
  await query(
    `WITH finished AS (
       SELECT id, status FROM appointments
       WHERE status = ANY($2::text[]) AND appointment_date < $1
       FOR UPDATE
     ), closed AS (
       UPDATE appointments a
       SET status = CASE finished.status WHEN 'Confirmed' THEN 'NoShow' ELSE 'Cancelled' END
       FROM finished
       WHERE a.id = finished.id
       RETURNING a.id, a.patient_id, finished.status AS from_status, a.status AS to_status
     )
     INSERT INTO admin_audit_log (action, appointment_id, patient_id, from_status, to_status)
     SELECT $3::text, id, patient_id, from_status, to_status FROM closed`,
    [getClinicTodayISODate(), ACTIVE_STATUSES, AUTO_CLOSE]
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
    params.push(containsPattern(filters.search)); // S10: % and _ match literally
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
  cancel: { to: 'Cancelled', from: ACTIVE_STATUSES, verb: 'cancel' },
  complete: { to: 'Completed', from: ['Pending', 'Confirmed', 'NoShow'], when: 'started', verb: 'complete' },
  'no-show': { to: 'NoShow', from: ['Pending', 'Confirmed', 'Completed'], when: 'started', verb: 'mark as no-show' },
};

/**
 * Changes the status in ONE statement: the rules are part of the UPDATE's WHERE, so nothing can
 * change between checking and writing (B7: a SELECT, a JS check and then an UPDATE would race).
 * The same statement writes the audit log row (S6), so a change can't happen without its record.
 * Only when no row matched do we look at the row, to tell 404 (no such id) from 409 (rule broken).
 */
export const changeAppointmentStatus = async (
  id: number,
  action: StatusAction,
  actor: AdminIdentity
): Promise<Appointment> => {
  // B18: apply Q2 first, so the answer doesn't depend on whether someone loaded the dashboard before.
  await closeFinishedDays();

  const rule = STATUS_TRANSITIONS[action];
  const { date, time } = getClinicNowDateTime();

  // B27: typed, so a new action without its AUDIT_ACTIONS entry (and migration) doesn't compile.
  const auditAction: AuditAction = `appointment.${action}`;
  const params: unknown[] = [id, rule.to, rule.from, actor.adminId, actor.username, auditAction];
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
export const deleteAppointmentService = async (id: number, actor: AdminIdentity): Promise<void> => {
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
