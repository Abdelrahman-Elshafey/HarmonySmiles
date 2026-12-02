import bcrypt from 'bcrypt';
import request from 'supertest';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../app.js';
import { closePool, query } from '../config/db.js';
import { MONDAY_9AM_ZURICH, adminAuth, bookingBody, resetTables, setNow } from '../test/helpers.js';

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

describe('admin appointments and patients (database)', () => {
  beforeEach(async () => {
    await resetTables();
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

  it('confirm sets Confirmed; an unknown id is a 404', async () => {
    expect((await asAdmin.patch('/api/admin/appointments/1/confirm')).body.data.status).toBe('Confirmed');
    expect((await asAdmin.patch('/api/admin/appointments/999/confirm')).status).toBe(404);
  });

  it('complete is refused before the appointment time (409) and allowed after it', async () => {
    expect((await asAdmin.patch('/api/admin/appointments/1/complete')).status).toBe(409);

    setNow('2026-03-03T10:05:00Z'); // Tue 11:05 Zurich, after the 11:00 appointment
    const res = await asAdmin.patch('/api/admin/appointments/1/complete');
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('Completed');
  });

  it('today: reading the list marks started Pending/Confirmed appointments as NoShow (changes with B5)', async () => {
    setNow('2026-03-03T09:30:00Z'); // Tue 10:30 Zurich: the 10:00 one has started, 11:00 not yet
    const res = await asAdmin.get('/api/admin/appointments');

    expect(res.body.data.map((a: { status: string }) => a.status)).toEqual(['NoShow', 'Pending']);
  });

  it('delete removes the appointment', async () => {
    expect((await asAdmin.delete('/api/admin/appointments/1')).status).toBe(200);
    expect((await asAdmin.get('/api/admin/appointments/1')).status).toBe(404);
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

  it.fails('B6: a Completed appointment cannot be cancelled (409)', async () => {
    setNow('2026-03-03T10:05:00Z');
    await asAdmin.patch('/api/admin/appointments/1/complete');

    expect((await asAdmin.patch('/api/admin/appointments/1/cancel')).status).toBe(409);
  });
});
