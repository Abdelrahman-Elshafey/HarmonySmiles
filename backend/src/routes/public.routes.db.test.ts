import request from 'supertest';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import { closePool, getClient, query } from '../config/db.js';
import { MONDAY_9AM_ZURICH, bookingBody, resetTables, setNow } from '../test/helpers.js';

// A fresh app per test: fresh rate-limit counters, so tests can't use up each other's limits.
let app = createApp();
beforeEach(() => {
  app = createApp();
});

const book = (overrides = {}) => request(app).post('/api/appointments').send(bookingBody(overrides));
const countPatients = async (): Promise<number> =>
  Number((await query<{ n: string }>('SELECT count(*) AS n FROM patients')).rows[0]?.n);
const countAppointments = async (): Promise<number> =>
  Number((await query<{ n: string }>('SELECT count(*) AS n FROM appointments')).rows[0]?.n);

describe('public booking (database)', () => {
  beforeEach(async () => {
    await resetTables();
    setNow(MONDAY_9AM_ZURICH);
  });
  afterEach(() => vi.useRealTimers());
  afterAll(() => closePool());

  it('R4: /health/db answers 200 when the database is reachable', async () => {
    const res = await request(app).get('/health/db');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', db: 'up' });
  });

  it('books an appointment: 201, Pending, date stays a plain YYYY-MM-DD string', async () => {
    const res = await book();

    expect(res.status).toBe(201);
    // S7: only what the confirmation needs; no id or patient_id that would reveal the clinic's counts.
    expect(res.body.data).toEqual({
      status: 'Pending',
      appointment_date: '2026-03-03',
      appointment_time: '10:00:00',
    });

    const { rows } = await query<{ medical_record_number: string }>('SELECT medical_record_number FROM patients');
    expect(rows[0]?.medical_record_number).toMatch(/^HS-\d{4}-0001$/);
  });

  it('a booked slot disappears from the available slots', async () => {
    await book();
    const res = await request(app).get('/api/available-slots?date=2026-03-03');

    expect(res.status).toBe(200);
    expect(res.body.data).not.toContain('10:00:00');
    expect(res.body.data).toContain('10:30:00');
  });

  it('B13: the same slot twice is a 409 that tells the patient to pick another slot', async () => {
    await book();
    const res = await book({ phone: '+41799999999', first_name: 'Other' });

    expect(res).toMatchObject({
      status: 409,
      body: { success: false, message: 'This time was just booked by someone else. Please pick another slot.' },
    });
  });

  it('a cancelled slot can be booked again', async () => {
    await book();
    await query(`UPDATE appointments SET status = 'Cancelled'`);

    expect((await book({ phone: '+41799999999' })).status).toBe(201);
  });

  const patients = async () =>
    (
      await query<{ first_name: string; phone: string; email: string | null }>(
        'SELECT first_name, phone, email FROM patients ORDER BY id',
      )
    ).rows;

  it('Q1: a returning patient (same phone, name and birth year) is reused, not duplicated', async () => {
    await book();
    await book({ appointment_time: '11:00:00' });

    expect(await countPatients()).toBe(1);
  });

  it('B4: same phone but a different person (a family member) creates a new patient', async () => {
    await book();
    await book({ first_name: 'Lukas', birth_year: 2015, gender: 'Male', appointment_time: '11:00:00' });

    expect((await patients()).map((p) => p.first_name)).toEqual(['Anna', 'Lukas']);
  });

  it('B4: a different birth year is a different patient, even with the same name', async () => {
    await book();
    await book({ birth_year: 1960, appointment_time: '11:00:00' });

    expect(await countPatients()).toBe(2);
  });

  it('Q1: names match case-insensitively; the first spelling is kept', async () => {
    await book();
    await book({ first_name: 'ANNA', last_name: 'meier', appointment_time: '11:00:00' });

    expect(await patients()).toMatchObject([{ first_name: 'Anna' }]);
  });

  it('B8: the same number typed differently is the same patient, stored as +digits', async () => {
    await book({ phone: '0041 79 123 45 67' });
    await book({ phone: '+41 (0)79 123-45-67', appointment_time: '11:00:00' });

    expect(await patients()).toMatchObject([{ phone: '+41791234567' }]);
  });

  it("S12 (Q11): a booking never changes a returning patient's stored email (the identity isn't a secret)", async () => {
    await book({ email: 'anna@example.com' });
    expect((await book({ email: 'attacker@example.com', appointment_time: '11:00:00' })).status).toBe(201);

    expect(await patients()).toMatchObject([{ email: 'anna@example.com' }]);
  });

  it("S12 (Q11): a booking doesn't add an email to a returning patient who has none either", async () => {
    await book();
    await book({ email: 'attacker@example.com', appointment_time: '11:00:00' });

    expect(await patients()).toMatchObject([{ email: null }]);
  });

  it("B11: the MRN year is the clinic's year (00:30 on 1 January in Zurich is still 2026 in UTC)", async () => {
    setNow('2026-12-31T23:30:00Z'); // Friday 1 January 2027, 00:30 in Zurich
    expect((await book({ appointment_date: '2027-01-04' })).status).toBe(201);

    const { rows } = await query<{ medical_record_number: string }>('SELECT medical_record_number FROM patients');
    expect(rows[0]?.medical_record_number).toBe('HS-2027-0001');
  });

  it('B21: patients after 9999 get a 5-digit MRN instead of colliding on a truncated one', async () => {
    await query(`SELECT setval('patients_id_seq', 9999)`);
    expect((await book()).status).toBe(201);
    expect((await book({ phone: '+41799999999', appointment_time: '11:00:00' })).status).toBe(201);

    const { rows } = await query<{ medical_record_number: string }>('SELECT medical_record_number FROM patients ORDER BY id');
    expect(rows.map((row) => row.medical_record_number)).toEqual(['HS-2026-10000', 'HS-2026-10001']);
  });

  // B1-B3 used to reach the database (and became 500s before Stage 3). The API rejects them now,
  // with a message that says what's wrong; the DB constraints stay as the backstop (schema.db.test.ts).
  it('B1: 10:15 is not a clinic slot (400 from the validator)', async () => {
    const res = await book({ appointment_time: '10:15:00' });
    expect(res.status).toBe(400);
    expect(res.body.errors[0].message).toBe('Time must be a clinic slot: 10:00:00 to 17:30:00, every 30 minutes');
  });

  it('B2: 31 February is a 400 with a clear message', async () => {
    const res = await book({ appointment_date: '2026-02-31' });
    expect(res.status).toBe(400);
    expect(res.body.errors[0].message).toBe('Date must be a real date in YYYY-MM-DD format');
  });

  it('B3: a 300-character visit reason is a 400 with a clear message', async () => {
    const res = await book({ visit_reason: 'x'.repeat(300) });
    expect(res.status).toBe(400);
    expect(res.body.errors[0].message).toBe('Visit reason must be at most 255 characters');
  });

  // S19 (Q12): neutral, so it doesn't reveal that this phone belongs to a patient with upcoming visits.
  const CAP_MESSAGE = 'We could not book this appointment online. Please call the clinic to book it.';

  it('Q3: a phone can hold 2 upcoming bookings; the third is a 409', async () => {
    expect((await book()).status).toBe(201);
    expect((await book({ appointment_time: '11:00:00' })).status).toBe(201);

    const third = await book({ appointment_time: '12:00:00' });
    expect(third).toMatchObject({ status: 409, body: { success: false, message: CAP_MESSAGE } });
    expect(await countAppointments()).toBe(2);
  });

  it('Q3: the cap counts the whole phone, so a family member is not a way around it', async () => {
    await book();
    await book({ first_name: 'Lukas', birth_year: 2015, appointment_time: '11:00:00' });

    expect((await book({ first_name: 'Mia', birth_year: 2018, appointment_time: '12:00:00' })).status).toBe(409);
  });

  it('Q3: cancelled and already-started appointments free up the cap', async () => {
    await book();
    await book({ appointment_time: '11:00:00' });
    await query(`UPDATE appointments SET status = 'Cancelled' WHERE id = 1`);
    expect((await book({ appointment_time: '12:00:00' })).status).toBe(201);

    setNow('2026-03-03T10:05:00Z'); // Tue 11:05 Zurich: the 11:00 one has started
    expect((await book({ appointment_time: '16:00:00' })).status).toBe(201);
  });

  it('Q3: a booking waits for another one on the same phone to finish, then counts it', async () => {
    await book(); // 1 upcoming booking
    // Another booking for the same phone is mid-transaction: it holds the phone's lock and has
    // inserted the 2nd appointment, but hasn't committed yet.
    const other = await getClient();
    await other.query('BEGIN');
    await other.query(`SELECT pg_advisory_xact_lock(1, hashtext('+41791234567'))`);
    await other.query(
      `INSERT INTO appointments (patient_id, appointment_date, appointment_time) VALUES (1, '2026-03-03', '11:00:00')`
    );

    let settled = false;
    const pending = book({ appointment_time: '12:00:00' }).then((res) => {
      settled = true;
      return res;
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(settled).toBe(false); // without the lock it would have counted 1 and been booked by now

    await other.query('COMMIT');
    other.release();
    expect((await pending).status).toBe(409); // after the commit it sees 2
    expect(await countAppointments()).toBe(2);
  });

  it("an empty email ('') is stored as NULL", async () => {
    expect((await book({ email: '' })).status).toBe(201);
    const { rows } = await query<{ email: string | null }>('SELECT email FROM patients');
    expect(rows[0]?.email).toBeNull();
  });
});
