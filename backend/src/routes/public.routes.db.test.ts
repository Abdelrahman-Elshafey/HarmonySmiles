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
    expect(res.body.data).toMatchObject({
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

  it('the same slot twice: 409 (partial unique index)', async () => {
    await book();
    const res = await book({ phone: '+41799999999', first_name: 'Other' });

    expect(res.status).toBe(409);
    expect(res.body.success).toBe(false);
  });

  it('a cancelled slot can be booked again', async () => {
    await book();
    await query(`UPDATE appointments SET status = 'Cancelled'`);

    expect((await book({ phone: '+41799999999' })).status).toBe(201);
  });

  it('a returning patient (same phone and name) is reused, not duplicated', async () => {
    await book();
    await book({ appointment_time: '11:00:00' });

    expect(await countPatients()).toBe(1);
  });

  it.fails('B4: same phone but a different person creates a new patient', async () => {
    await book();
    await book({ first_name: 'Lukas', birth_year: 2015, gender: 'Male', appointment_time: '11:00:00' });

    expect(await countPatients()).toBe(2);
  });

  // The three below pass through the API's validation today (B1-B3, fixed properly in Stage 4);
  // the database rejects them, and the error middleware turns that into a 400 instead of a 500.
  it('B3 backstop: a 300-character visit reason is a 400, not a 500', async () => {
    const res = await book({ visit_reason: 'x'.repeat(300) });
    expect(res).toMatchObject({ status: 400, body: { success: false, message: 'A value is too long' } });
  });

  it('B1 backstop: 10:15 is not a clinic slot (400)', async () => {
    const res = await book({ appointment_time: '10:15:00' });
    expect(res).toMatchObject({ status: 400, body: { message: 'A value is not allowed' } });
  });

  it('B2 backstop: 31 February is a 400, not a 500', async () => {
    const res = await book({ appointment_date: '2026-02-31' });
    expect(res).toMatchObject({ status: 400, body: { message: 'Invalid date or time' } });
  });

  it("an empty email ('') is stored as NULL", async () => {
    expect((await book({ email: '' })).status).toBe(201);
    const { rows } = await query<{ email: string | null }>('SELECT email FROM patients');
    expect(rows[0]?.email).toBeNull();
  });
});
