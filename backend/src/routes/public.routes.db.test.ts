import request from 'supertest';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../app.js';
import { closePool, query } from '../config/db.js';
import { MONDAY_9AM_ZURICH, bookingBody, resetTables, setNow } from '../test/helpers.js';

const book = (overrides = {}) => request(app).post('/api/appointments').send(bookingBody(overrides));
const countPatients = async (): Promise<number> =>
  Number((await query<{ n: string }>('SELECT count(*) AS n FROM patients')).rows[0]?.n);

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

  it('a returning patient who gives an email updates it; leaving it empty keeps the old one', async () => {
    await book({ email: 'old@example.com' });
    await book({ email: 'new@example.com', appointment_time: '11:00:00' });
    expect((await patients())[0]?.email).toBe('new@example.com');

    await book({ email: '', appointment_time: '11:30:00' });
    expect((await patients())[0]?.email).toBe('new@example.com');
  });

  it("B11: the MRN year is the clinic's year (00:30 on 1 January in Zurich is still 2026 in UTC)", async () => {
    setNow('2026-12-31T23:30:00Z'); // Friday 1 January 2027, 00:30 in Zurich
    expect((await book({ appointment_date: '2027-01-04' })).status).toBe(201);

    const { rows } = await query<{ medical_record_number: string }>('SELECT medical_record_number FROM patients');
    expect(rows[0]?.medical_record_number).toBe('HS-2027-0001');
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

  it("an empty email ('') is stored as NULL", async () => {
    expect((await book({ email: '' })).status).toBe(201);
    const { rows } = await query<{ email: string | null }>('SELECT email FROM patients');
    expect(rows[0]?.email).toBeNull();
  });
});
