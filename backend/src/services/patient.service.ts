import { containsPattern } from '../utils/sql.js';
import { query, withTransaction } from '../config/db.js';
import { APPOINTMENT_COLUMNS } from '../constants/appointment.constants.js';
import type { Appointment } from '../types/appointment.types.js';
import type { AdminIdentity } from '../types/auth.types.js';
import { Patient, PatientRecord } from '../types/patient.types.js';
import { getClinicNow } from '../utils/clinicTime.js';
import { AppError } from '../utils/AppError.js';
import { closeFinishedDays } from './appointmentAdmin.service.js';

export interface ListPatientsFilters {
  search?: string;
}

export const listPatientsService = async (filters: ListPatientsFilters): Promise<Patient[]> => {
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (filters.search) {
    params.push(containsPattern(filters.search)); // S10: % and _ match literally
    conditions.push(
      `(first_name ILIKE $${params.length} OR last_name ILIKE $${params.length} OR phone ILIKE $${params.length} OR medical_record_number ILIKE $${params.length})`
    );
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  // No DOB is stored, only birth_year — age is derived from it against the clinic's
  // current year (not the DB server's) each time the table is fetched, never persisted,
  // so it's always correct without needing a yearly update job.
  params.push(getClinicNow().getFullYear());
  const currentYearParam = `$${params.length}`;

  const result = await query<Patient>(
    `SELECT id, medical_record_number, first_name, last_name, phone,
            (${currentYearParam}::int - birth_year) AS age, gender, email, created_at, updated_at
     FROM patients
     ${whereClause}
     ORDER BY id`, // registration order: MRNs sort as text, so HS-2026-10000 would come before HS-2026-9999 (B10)
    params
  );

  return result.rows;
};

export const getPatientByIdService = async (id: number): Promise<Patient> => {
  const result = await query<Patient>(
    `SELECT id, medical_record_number, first_name, last_name, phone,
            ($2::int - birth_year) AS age, gender, email, created_at, updated_at
     FROM patients
     WHERE id = $1`,
    [id, getClinicNow().getFullYear()]
  );

  const [patient] = result.rows;
  if (!patient) {
    throw new AppError('Patient not found', 404);
  }

  return patient;
};

export interface PatientExport {
  /** When the export was made: the audit row's own timestamp, so the file and the log agree. */
  exported_at: Date;
  patient: PatientRecord;
  appointments: Appointment[];
}

/**
 * Everything stored about one patient (S6: the right of access under Swiss nFADP), for an admin to
 * hand over on request. The stored values, not the dashboard's view: birth_year rather than age.
 * One transaction: the data and its audit row ('patient.export') are read and written together,
 * and an unknown id rolls back before anything is logged.
 */
export const exportPatientService = async (id: number, actor: AdminIdentity): Promise<PatientExport> => {
  // B23: the same end-of-day rule the profile applies, so the file and the screen agree on statuses.
  await closeFinishedDays();

  return withTransaction(async (client) => {
    const patientRes = await client.query<PatientRecord>(
      `SELECT id, medical_record_number, first_name, last_name, phone, birth_year, gender, email, created_at, updated_at
       FROM patients WHERE id = $1`,
      [id]
    );
    const [patient] = patientRes.rows;
    if (!patient) {
      throw new AppError('Patient not found', 404);
    }

    const appointmentsRes = await client.query<Appointment>(
      `SELECT ${APPOINTMENT_COLUMNS} FROM appointments WHERE patient_id = $1 ORDER BY appointment_date, appointment_time`,
      [id]
    );

    const logRes = await client.query<{ created_at: Date }>(
      `INSERT INTO admin_audit_log (admin_id, admin_username, action, patient_id)
       VALUES ($1, $2, 'patient.export', $3)
       RETURNING created_at`,
      [actor.adminId, actor.username, id]
    );
    const [logged] = logRes.rows;
    if (!logged) {
      throw new Error('Audit log insert returned no row');
    }

    return { exported_at: logged.created_at, patient, appointments: appointmentsRes.rows };
  });
};
