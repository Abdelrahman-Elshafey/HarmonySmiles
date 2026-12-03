import { DatabaseError } from 'pg';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { closePool, query } from '../config/db.js';
import { resetTables } from '../test/helpers.js';

// The database's own rules (migrations 0002-0005), tested with raw SQL that skips the API entirely:
// exactly the situation they exist for.

const insertPatient = (fields: Record<string, unknown> = {}) => {
  const row = {
    mrn: 'HS-TEST-0001',
    phone: '+41791234567',
    first_name: 'Anna',
    last_name: 'Meier',
    birth_year: 1990,
    email: null,
    ...fields,
  };
  return query<{ id: number }>(
    `INSERT INTO patients (medical_record_number, first_name, last_name, phone, birth_year, gender, email)
     VALUES ($6, $1, $2, $3, $4, 'Female', $5) RETURNING id`,
    [row.first_name, row.last_name, row.phone, row.birth_year, row.email, row.mrn],
  );
};

const insertAppointment = async (time: string, status: string | null = 'Pending') => {
  const patient = await insertPatient();
  return query(
    `INSERT INTO appointments (patient_id, appointment_date, appointment_time, status) VALUES ($1, '2026-03-03', $2, $3)`,
    [patient.rows[0]?.id, time, status],
  );
};

/** The Postgres error code a statement fails with (23514 = CHECK, 23502 = NOT NULL). */
const errorCode = async (statement: Promise<unknown>): Promise<string | undefined> => {
  try {
    await statement;
    return undefined;
  } catch (error) {
    if (error instanceof DatabaseError) return error.code;
    throw error;
  }
};

describe('schema constraints (database)', () => {
  beforeEach(() => resetTables());
  afterAll(() => closePool());

  it('B1 backstop: only clinic slots (10:00-17:30, on the half hour)', async () => {
    expect(await errorCode(insertAppointment('10:00:00'))).toBeUndefined();
    await resetTables();
    expect(await errorCode(insertAppointment('17:30:00'))).toBeUndefined();
    await resetTables();
    expect(await errorCode(insertAppointment('10:15:00'))).toBe('23514');
    await resetTables();
    expect(await errorCode(insertAppointment('18:00:00'))).toBe('23514');
    await resetTables();
    expect(await errorCode(insertAppointment('09:30:00'))).toBe('23514');
  });

  it('B15: status can no longer be NULL', async () => {
    expect(await errorCode(insertAppointment('10:00:00', null))).toBe('23502');
  });

  it('patients: phone format, birth year range, no blank names, no empty email', async () => {
    expect(await errorCode(insertPatient({ phone: '12345' }))).toBe('23514');
    expect(await errorCode(insertPatient({ phone: '41791234567' }))).toBe('23514'); // B8: the '+' is required
    expect(await errorCode(insertPatient({ birth_year: 1850 }))).toBe('23514');
    expect(await errorCode(insertPatient({ first_name: '   ' }))).toBe('23514');
    expect(await errorCode(insertPatient({ email: '' }))).toBe('23514');
    expect(await errorCode(insertPatient())).toBeUndefined();
  });

  it('Q1/B4: one phone can hold several patients, but not the same person twice', async () => {
    const mrn = (n: number) => ({ mrn: `HS-TEST-000${n}` });
    expect(await errorCode(insertPatient(mrn(1)))).toBeUndefined();
    expect(await errorCode(insertPatient({ ...mrn(2), first_name: 'Lukas', birth_year: 2015 }))).toBeUndefined();
    // The same person in other capitals: unique_patient_identity compares lower(name).
    expect(await errorCode(insertPatient({ ...mrn(3), first_name: 'ANNA', last_name: 'meier' }))).toBe('23505');
  });

  it('S6: the audit log is append-only: rows can be added, never changed or deleted', async () => {
    await query(`INSERT INTO admin_audit_log (admin_id, admin_username, action, patient_id) VALUES (1, 'tester', 'patient.export', 1)`);

    // P0001 = raise_exception: the trigger's own error.
    expect(await errorCode(query(`UPDATE admin_audit_log SET admin_username = 'someone else'`))).toBe('P0001');
    expect(await errorCode(query('DELETE FROM admin_audit_log'))).toBe('P0001');
    expect((await query('SELECT count(*)::int AS n FROM admin_audit_log')).rows[0]).toEqual({ n: 1 });
  });

  it('S6: the audit log accepts only known actions, each with its target', async () => {
    const log = (action: string, appointmentId: number | null, patientId: number | null) =>
      query(
        `INSERT INTO admin_audit_log (admin_id, admin_username, action, appointment_id, patient_id) VALUES (1, 'tester', $1, $2, $3)`,
        [action, appointmentId, patientId],
      );

    expect(await errorCode(log('appointment.confirm', 1, 1))).toBeUndefined();
    expect(await errorCode(log('appointment.hack', 1, 1))).toBe('23514');
    expect(await errorCode(log('appointment.cancel', null, 1))).toBe('23514'); // which appointment?
    expect(await errorCode(log('patient.export', null, null))).toBe('23514'); // which patient?
  });

  it('B26: only the end-of-day sweep writes rows without an admin; every other action names one', async () => {
    const log = (action: string, adminId: number | null, username: string | null) =>
      query(
        `INSERT INTO admin_audit_log (admin_id, admin_username, action, appointment_id, patient_id) VALUES ($1, $2, $3, 1, 1)`,
        [adminId, username, action],
      );

    expect(await errorCode(log('appointment.auto-close', null, null))).toBeUndefined();
    expect(await errorCode(log('appointment.auto-close', 1, 'tester'))).toBe('23514'); // the sweep has no admin
    expect(await errorCode(log('appointment.confirm', null, null))).toBe('23514'); // an admin action must say who
    expect(await errorCode(log('appointment.confirm', 1, null))).toBe('23514'); // the copied username too
  });

  it('B15: updated_at is set by the database on every update', async () => {
    const { rows } = await insertPatient();
    // Even an UPDATE that tries to set an old updated_at gets now() from the trigger.
    await query(`UPDATE patients SET first_name = 'Anja', updated_at = '2000-01-01' WHERE id = $1`, [rows[0]?.id]);

    const after = await query<{ updated_at: Date }>('SELECT updated_at FROM patients WHERE id = $1', [rows[0]?.id]);
    expect(after.rows[0]?.updated_at.getFullYear()).toBeGreaterThan(2000);
  });
});
