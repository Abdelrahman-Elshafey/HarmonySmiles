// The public side of appointments (D5): booking and free slots. Admin work on appointments lives
// in appointmentAdmin.service.ts.
import { DatabaseError, type PoolClient } from 'pg';
import { query, withTransaction } from '../config/db.js';
import { ACTIVE_STATUSES } from '../constants/appointment.constants.js';
import type { BookingConfirmation, CreateAppointmentDTO } from '../types/appointment.types.js';
import { AppError } from '../utils/AppError.js';
import { getClinicNow, getClinicNowDateTime } from '../utils/clinicTime.js';
import { generateAvailableSlots } from '../utils/generateSlots.js';

// Who a booking belongs to (Q1): same phone + first name + last name + birth year = the same patient
// (names compared case-insensitively), otherwise a new patient. One statement does both cases:
// INSERT, or on conflict with unique_patient_identity, a no-op UPDATE (DO NOTHING would return no
// row). Either way RETURNING gives the id, and concurrent bookings by one new patient can't create two rows.
// S12 (Q11): a returning patient's stored data is never changed by a booking: the identity isn't a
// secret, so anyone could otherwise replace a patient's email. Changing it is an admin's job (v2).
// B21: lpad() also *cuts* longer text to the given length (id 10000 became '1000', a duplicate MRN),
// so pad to at least 4 digits but never fewer than the id has.
const UPSERT_PATIENT_SQL = `
  INSERT INTO patients (id, medical_record_number, first_name, last_name, phone, birth_year, gender, email)
  VALUES (
    nextval('patients_id_seq'),
    'HS-' || $7::text || '-' || lpad(currval('patients_id_seq')::text, greatest(4, length(currval('patients_id_seq')::text)), '0'),
    $1, $2, $3, $4, $5, $6
  )
  ON CONFLICT (phone, lower(first_name), lower(last_name), birth_year)
  DO UPDATE SET email = patients.email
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
       AND a.status = ANY($4::text[])
       AND (a.appointment_date > $2 OR (a.appointment_date = $2 AND a.appointment_time > $3))`,
    [phone, date, time, ACTIVE_STATUSES]
  );

  if ((result.rows[0]?.upcoming ?? 0) >= MAX_UPCOMING_BOOKINGS_PER_PHONE) {
    throw new AppError(
      // S19 (Q12): neutral. Naming the cap would tell anyone that this phone has upcoming visits.
      'We could not book this appointment online. Please call the clinic to book it.',
      409
    );
  }
};

export const createAppointmentService = async (data: CreateAppointmentDTO): Promise<BookingConfirmation> => {
  try {
    return await withTransaction(async (client) => {
      await assertBookingCapNotReached(client, data.phone);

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
    `SELECT appointment_time FROM appointments WHERE appointment_date = $1 AND status = ANY($2::text[])`,
    [date, ACTIVE_STATUSES]
  );

  const bookedTimes = bookedRes.rows.map((row) => row.appointment_time);

  return generateAvailableSlots(date, bookedTimes);
};
