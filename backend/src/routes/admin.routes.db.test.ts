import bcrypt from 'bcrypt';
import request from 'supertest';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import { closePool, query } from '../config/db.js';
import { MONDAY_9AM_ZURICH, adminAuth, bookingBody, createTestAdmin, resetTables, setNow } from '../test/helpers.js';
import { signToken } from '../utils/jwt.js';

// A fresh app per test: fresh rate-limit counters, so tests can't use up each other's limits.
let app = createApp();
beforeEach(() => {
  app = createApp();
});

const book = (overrides = {}) => request(app).post('/api/appointments').send(bookingBody(overrides));
const asAdmin = {
  get: (url: string) => request(app).get(url).set('Authorization', adminAuth()),
  patch: (url: string) => request(app).patch(url).set('Authorization', adminAuth()),
  delete: (url: string) => request(app).delete(url).set('Authorization', adminAuth()),
};

describe('admin login (database)', () => {
  beforeEach(async () => {
    await resetTables();
    // Cost 4 instead of 10: the same algorithm, just fast enough for tests.
    const hash = await bcrypt.hash('correct-password', 4);
    await query('INSERT INTO admins (username, password_hash) VALUES ($1, $2)', ['clinic', hash]);
  });

  it('right password: 200 with a token, and the hash is never sent', async () => {
    const res = await request(app).post('/api/admin/login').send({ username: 'clinic', password: 'correct-password' });

    expect(res.status).toBe(200);
    expect(res.body.token).toEqual(expect.any(String));
    expect(res.body.admin).not.toHaveProperty('password_hash');
  });

  it('wrong password and unknown user get the same 401 message', async () => {
    const wrong = await request(app).post('/api/admin/login').send({ username: 'clinic', password: 'nope' });
    const unknown = await request(app).post('/api/admin/login').send({ username: 'ghost', password: 'nope' });

    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body.message).toBe(unknown.body.message);
  });
});

describe('admin session (database)', () => {
  beforeEach(async () => {
    await resetTables();
    await createTestAdmin();
  });
  afterEach(() => vi.useRealTimers());

  it('a valid token of an existing admin passes auth and reaches validation (bad filter -> 400)', async () => {
    expect((await asAdmin.get('/api/admin/appointments?status=Lost')).status).toBe(400);
    expect((await asAdmin.patch('/api/admin/appointments/abc/confirm')).status).toBe(400);
  });

  it('B22: an id too large for a Postgres integer is a 400, not a 500 from the database', async () => {
    expect((await asAdmin.get('/api/admin/patients/99999999999')).status).toBe(400);
    expect((await asAdmin.patch('/api/admin/appointments/2147483648/confirm')).status).toBe(400);
    expect((await asAdmin.get('/api/admin/audit-log?patient_id=99999999999')).status).toBe(400);
    // The largest integer is still a valid id (a plain 404 here).
    expect((await asAdmin.get('/api/admin/patients/2147483647')).status).toBe(404);
  });

  it('B22: ids are plain digits: no exponent, hex or sign', async () => {
    for (const id of ['1e3', '0x10', '+5', '-1', '0', '1.0']) {
      expect((await asAdmin.get(`/api/admin/patients/${id}`)).status, id).toBe(400);
    }
  });

  it('S5: the token of a deleted admin stops working at once (401)', async () => {
    expect((await asAdmin.get('/api/admin/appointments')).status).toBe(200);

    await query('DELETE FROM admins WHERE id = 1');
    const res = await asAdmin.get('/api/admin/appointments');

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ success: false, message: 'Invalid or expired session.' });
  });

  it('S5: a token lasts 8 hours, not a day', async () => {
    setNow(MONDAY_9AM_ZURICH);
    const auth = adminAuth();

    setNow('2026-03-02T15:59:00Z'); // 7 h 59 min later
    expect((await request(app).get('/api/admin/appointments').set('Authorization', auth)).status).toBe(200);

    setNow('2026-03-02T16:01:00Z'); // 8 h 1 min later
    expect((await request(app).get('/api/admin/appointments').set('Authorization', auth)).status).toBe(401);
  });

  it('a validly signed token with an unexpected payload is refused (401)', async () => {
    const odd = signToken({ adminId: 'one', username: 'tester' } as unknown as { adminId: number; username: string });
    expect((await request(app).get('/api/admin/appointments').set('Authorization', `Bearer ${odd}`)).status).toBe(401);
  });
});

describe('admin appointments and patients (database)', () => {
  beforeEach(async () => {
    await resetTables();
    await createTestAdmin();
    setNow(MONDAY_9AM_ZURICH);
    await book({ appointment_time: '11:00:00' });
    await book({ appointment_time: '10:00:00', phone: '+41798888888', first_name: 'Marco' });
  });
  afterEach(() => vi.useRealTimers());
  afterAll(() => closePool());

  it('lists appointments by date and time, joined with the patient', async () => {
    const res = await asAdmin.get('/api/admin/appointments');

    expect(res.status).toBe(200);
    expect(res.body.data.map((a: { appointment_time: string }) => a.appointment_time)).toEqual(['10:00:00', '11:00:00']);
    expect(res.body.data[0]).toMatchObject({ first_name: 'Marco', medical_record_number: expect.any(String) });
  });

  it('S11: admin responses carry exactly the named columns, nothing more', async () => {
    const fields = ['id', 'patient_id', 'appointment_date', 'appointment_time', 'visit_reason', 'notes', 'status', 'created_at', 'updated_at'];
    const withPatient = [...fields, 'first_name', 'last_name', 'phone', 'medical_record_number'];

    expect(Object.keys((await asAdmin.get('/api/admin/appointments')).body.data[0]).sort()).toEqual([...withPatient].sort());
    expect(Object.keys((await asAdmin.patch('/api/admin/appointments/1/cancel')).body.data).sort()).toEqual([...fields].sort());
    const profile = (await asAdmin.get('/api/admin/patients/1')).body.data;
    expect(Object.keys(profile.upcomingAppointments[0]).sort()).toEqual([...fields].sort());
  });

  it('confirm sets Confirmed; an unknown id is a 404', async () => {
    expect((await asAdmin.patch('/api/admin/appointments/1/confirm')).body.data.status).toBe('Confirmed');
    expect((await asAdmin.patch('/api/admin/appointments/999/confirm')).status).toBe(404);
  });

  // The appointments from beforeEach: id 1 = Tue 3 March 11:00 (Anna), id 2 = Tue 10:00 (Marco).
  const AFTER_11AM_TUESDAY = '2026-03-03T10:05:00Z'; // Tue 11:05 Zurich
  const status = async (id: number) =>
    (await query<{ status: string }>('SELECT status FROM appointments WHERE id = $1', [id])).rows[0]?.status;
  const setStatus = (id: number, value: string) => query('UPDATE appointments SET status = $1 WHERE id = $2', [value, id]);

  it('complete is refused before the appointment time (409) and allowed after it', async () => {
    expect((await asAdmin.patch('/api/admin/appointments/1/complete')).status).toBe(409);

    setNow('2026-03-03T10:05:00Z'); // Tue 11:05 Zurich, after the 11:00 appointment
    const res = await asAdmin.patch('/api/admin/appointments/1/complete');
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('Completed');
  });

  it('B5: an appointment that has started is NOT flagged while its day is still running', async () => {
    setNow('2026-03-03T09:30:00Z'); // Tue 10:30 Zurich: the 10:00 patient may be in the chair
    const res = await asAdmin.get('/api/admin/appointments');

    expect(res.body.data.map((a: { status: string }) => a.status)).toEqual(['Pending', 'Pending']);
  });

  it('Q2: after the day ends, Confirmed becomes NoShow and Pending becomes Cancelled', async () => {
    await asAdmin.patch('/api/admin/appointments/1/confirm');
    setNow('2026-03-04T08:00:00Z'); // Wed 09:00 Zurich
    await asAdmin.get('/api/admin/appointments');

    expect(await status(1)).toBe('NoShow'); // confirmed, never closed by the clinic
    expect(await status(2)).toBe('Cancelled'); // never confirmed
  });

  it('B18: a status change applies the end-of-day rule itself, without waiting for a read', async () => {
    setNow('2026-03-04T08:00:00Z'); // Wed: yesterday's Pending appointment is already Cancelled under Q2
    const res = await asAdmin.patch('/api/admin/appointments/2/complete');

    expect(res.status).toBe(409);
    expect(await status(2)).toBe('Cancelled');
  });

  it('Q2: the sweep leaves statuses the clinic already set alone', async () => {
    setNow(AFTER_11AM_TUESDAY);
    await asAdmin.patch('/api/admin/appointments/1/complete');
    setNow('2026-03-04T08:00:00Z');
    await asAdmin.get('/api/admin/appointments');

    expect(await status(1)).toBe('Completed');
  });

  it('delete removes the appointment', async () => {
    expect((await asAdmin.delete('/api/admin/appointments/1')).status).toBe(200);
    expect((await asAdmin.delete('/api/admin/appointments/1')).status).toBe(404);
    expect((await asAdmin.get('/api/admin/appointments')).body.data).toHaveLength(1);
  });

  it('patient list and profile: age from birth year, upcoming appointments', async () => {
    const list = await asAdmin.get('/api/admin/patients?search=Anna');
    expect(list.body.data).toHaveLength(1);
    expect(list.body.data[0]).toMatchObject({ first_name: 'Anna', age: 36 });
    expect(list.body.data[0]).not.toHaveProperty('birth_year');

    const profile = await asAdmin.get(`/api/admin/patients/${list.body.data[0].id}`);
    expect(profile.status).toBe(200);
    expect(profile.body.data.upcomingAppointments).toHaveLength(1);
    expect(profile.body.data.pastAppointments).toHaveLength(0);
  });

  it("B12: the profile splits by date and time: at 15:00, today's 11:00 is past", async () => {
    await book({ appointment_date: '2026-03-04', appointment_time: '16:00:00' }); // Anna again, Wednesday
    setNow('2026-03-03T14:00:00Z'); // Tue 15:00 Zurich

    const profile = await asAdmin.get('/api/admin/patients/1');
    expect(profile.body.data.pastAppointments.map((a: { appointment_time: string }) => a.appointment_time)).toEqual(['11:00:00']);
    expect(profile.body.data.upcomingAppointments.map((a: { appointment_date: string }) => a.appointment_date)).toEqual(['2026-03-04']);
  });

  it('B10: patients are listed in registration order, not by MRN text', async () => {
    await query(
      `INSERT INTO patients (medical_record_number, first_name, last_name, phone, birth_year, gender)
       VALUES ('HS-2026-9999', 'Nina', 'Keller', '+41790000001', 1980, 'Female'),
              ('HS-2026-10000', 'Otto', 'Keller', '+41790000002', 1981, 'Male')`
    );

    const res = await asAdmin.get('/api/admin/patients');
    expect(res.body.data.map((p: { medical_record_number: string }) => p.medical_record_number.slice(8)))
      .toEqual(['0001', '0002', '9999', '10000']);
  });

  it('S10: % and _ in a search are literal characters, not ILIKE wildcards', async () => {
    const count = async (url: string) => (await asAdmin.get(url)).body.data.length;

    // Unescaped, '%' matches every row and '_' any single character.
    expect(await count('/api/admin/patients?search=%25')).toBe(0); // %25 = '%' in a URL
    expect(await count('/api/admin/patients?search=_')).toBe(0);
    expect(await count('/api/admin/appointments?search=%25')).toBe(0);
    expect(await count('/api/admin/appointments?search=_')).toBe(0);
    expect(await count('/api/admin/patients?search=Mar')).toBe(1); // a normal search still works
  });

  it('B6: a Completed appointment cannot be cancelled (409, and the status stays)', async () => {
    setNow(AFTER_11AM_TUESDAY);
    await asAdmin.patch('/api/admin/appointments/1/complete');

    const res = await asAdmin.patch('/api/admin/appointments/1/cancel');
    expect(res).toMatchObject({ status: 409, body: { message: 'Cannot cancel an appointment that is Completed' } });
    expect(await status(1)).toBe('Completed');
  });

  it('B6: Cancelled is final: it cannot be confirmed, completed or marked as no-show', async () => {
    await setStatus(1, 'Cancelled');
    setNow(AFTER_11AM_TUESDAY);

    for (const action of ['confirm', 'complete', 'no-show']) {
      expect((await asAdmin.patch(`/api/admin/appointments/1/${action}`)).status).toBe(409);
    }
    expect(await status(1)).toBe('Cancelled');
  });

  it('B6: confirm only from Pending, and not once the day has passed', async () => {
    await asAdmin.patch('/api/admin/appointments/1/confirm');
    expect((await asAdmin.patch('/api/admin/appointments/1/confirm')).body.message)
      .toBe('Cannot confirm an appointment that is Confirmed');

    // Wednesday: the status change runs the end-of-day sweep first (B18), so Tuesday's Pending
    // appointment is already Cancelled. (The 'dayNotOver' rule stays in the UPDATE as a backstop.)
    setNow('2026-03-04T08:00:00Z');
    expect((await asAdmin.patch('/api/admin/appointments/2/confirm')).body.message)
      .toBe('Cannot confirm an appointment that is Cancelled');
  });

  it('complete and no-show can correct each other (a wrong click)', async () => {
    setNow(AFTER_11AM_TUESDAY);
    expect((await asAdmin.patch('/api/admin/appointments/1/no-show')).body.data.status).toBe('NoShow');
    expect((await asAdmin.patch('/api/admin/appointments/1/complete')).body.data.status).toBe('Completed');
    expect((await asAdmin.patch('/api/admin/appointments/1/no-show')).body.data.status).toBe('NoShow');
  });

  it('B7: no-show before the start time is a 409; an unknown id is still a 404', async () => {
    expect((await asAdmin.patch('/api/admin/appointments/1/no-show')).body.message)
      .toBe('Cannot mark as no-show an appointment before its scheduled date and time');
    expect((await asAdmin.patch('/api/admin/appointments/999/no-show')).status).toBe(404);
  });
});
