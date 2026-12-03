import request from 'supertest';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import { closePool, query } from '../config/db.js';
import { MONDAY_9AM_ZURICH, adminAuth, bookingBody, createTestAdmin, resetTables, setNow } from '../test/helpers.js';

// Stage 8 (S6): every admin change and every export leaves a row in admin_audit_log.
let app = createApp();
beforeEach(() => {
  app = createApp();
});

const asAdmin = {
  get: (url: string) => request(app).get(url).set('Authorization', adminAuth()),
  patch: (url: string) => request(app).patch(url).set('Authorization', adminAuth()),
  delete: (url: string) => request(app).delete(url).set('Authorization', adminAuth()),
};

interface LogRow {
  admin_id: number | null;
  admin_username: string | null;
  action: string;
  appointment_id: number | null;
  patient_id: number | null;
  from_status: string | null;
  to_status: string | null;
}
const logRows = async () =>
  (
    await query<LogRow>(
      'SELECT admin_id, admin_username, action, appointment_id, patient_id, from_status, to_status FROM admin_audit_log ORDER BY id',
    )
  ).rows;

describe('admin audit log (database)', () => {
  beforeEach(async () => {
    await resetTables();
    await createTestAdmin(); // id 1, 'tester': the admin adminAuth() acts as
    setNow(MONDAY_9AM_ZURICH);
    await request(app).post('/api/appointments').send(bookingBody()); // appointment 1, patient 1 (Anna)
  });
  afterEach(() => vi.useRealTimers());
  afterAll(() => closePool());

  it('S6: a status change writes who, what, and from which status to which', async () => {
    await asAdmin.patch('/api/admin/appointments/1/confirm');
    await asAdmin.patch('/api/admin/appointments/1/cancel');

    expect(await logRows()).toEqual([
      { admin_id: 1, admin_username: 'tester', action: 'appointment.confirm', appointment_id: 1, patient_id: 1, from_status: 'Pending', to_status: 'Confirmed' },
      { admin_id: 1, admin_username: 'tester', action: 'appointment.cancel', appointment_id: 1, patient_id: 1, from_status: 'Confirmed', to_status: 'Cancelled' },
    ]);
  });

  it('S6: a refused change (409) or an unknown id (404) logs nothing', async () => {
    expect((await asAdmin.patch('/api/admin/appointments/1/complete')).status).toBe(409); // not started yet
    expect((await asAdmin.patch('/api/admin/appointments/999/confirm')).status).toBe(404);
    expect((await asAdmin.delete('/api/admin/appointments/999')).status).toBe(404);

    expect(await logRows()).toEqual([]);
  });

  it('S6: a deleted appointment keeps its log rows, plus one for the deletion', async () => {
    await asAdmin.patch('/api/admin/appointments/1/confirm');
    expect((await asAdmin.delete('/api/admin/appointments/1')).status).toBe(200);

    const rows = await logRows();
    expect(rows.map((row) => row.action)).toEqual(['appointment.confirm', 'appointment.delete']);
    expect(rows[1]).toMatchObject({ appointment_id: 1, patient_id: 1, from_status: 'Confirmed', to_status: null });
  });

  it('B26 (Q9): the end-of-day sweep logs each change it makes as a system row, once', async () => {
    await request(app).post('/api/appointments').send(bookingBody({ appointment_time: '11:00:00' })); // appointment 2, Pending
    await asAdmin.patch('/api/admin/appointments/1/confirm');
    setNow('2026-03-04T08:00:00Z'); // Wednesday: Tuesday's day is over

    // Two dashboards at once, then a third: the sweep runs before each list, and closes (and logs) each row once.
    await Promise.all([asAdmin.get('/api/admin/appointments'), asAdmin.get('/api/admin/appointments')]);
    await asAdmin.get('/api/admin/appointments');

    expect((await logRows()).slice(1)).toEqual([
      { admin_id: null, admin_username: null, action: 'appointment.auto-close', appointment_id: 1, patient_id: 1, from_status: 'Confirmed', to_status: 'NoShow' },
      { admin_id: null, admin_username: null, action: 'appointment.auto-close', appointment_id: 2, patient_id: 1, from_status: 'Pending', to_status: 'Cancelled' },
    ]);
  });

  it('S6: the log outlives the admin who wrote it (no foreign key; the username was copied)', async () => {
    await asAdmin.patch('/api/admin/appointments/1/confirm');
    await query('DELETE FROM admins WHERE id = 1');

    expect((await logRows())[0]).toMatchObject({ admin_id: 1, admin_username: 'tester' });
  });

  it('export: the stored patient data and every appointment, logged as patient.export', async () => {
    await asAdmin.patch('/api/admin/appointments/1/confirm');
    const res = await asAdmin.get('/api/admin/patients/1/export');

    expect(res.status).toBe(200);
    expect(res.body.data.patient).toMatchObject({ first_name: 'Anna', birth_year: 1990, phone: '+41791234567' });
    expect(res.body.data.patient).not.toHaveProperty('age'); // stored values, not the dashboard's view
    expect(res.body.data.appointments).toEqual([
      expect.objectContaining({ id: 1, appointment_date: '2026-03-03', status: 'Confirmed' }),
    ]);
    expect(res.body.data.exported_at).toEqual(expect.any(String));
    expect((await logRows()).at(-1)).toMatchObject({ action: 'patient.export', patient_id: 1, appointment_id: null });
  });

  it('B23: the export applies the end-of-day rule first, so it matches the profile', async () => {
    await asAdmin.patch('/api/admin/appointments/1/confirm');
    setNow('2026-03-04T08:00:00Z'); // Wednesday: Tuesday's Confirmed appointment was never closed

    const exported = (await asAdmin.get('/api/admin/patients/1/export')).body.data;
    const profile = (await asAdmin.get('/api/admin/patients/1')).body.data;

    expect(exported.appointments[0].status).toBe('NoShow');
    expect(profile.pastAppointments[0].status).toBe('NoShow');
  });

  it('export: an unknown patient is a 404, and nothing is logged', async () => {
    expect((await asAdmin.get('/api/admin/patients/999/export')).status).toBe(404);
    expect(await logRows()).toEqual([]);
  });

  it('export and the log need an admin token', async () => {
    expect((await request(app).get('/api/admin/patients/1/export')).status).toBe(401);
    expect((await request(app).get('/api/admin/audit-log')).status).toBe(401);
  });

  it('GET /admin/audit-log: newest first, filtered by patient or appointment, limited', async () => {
    await request(app).post('/api/appointments').send(bookingBody({ appointment_time: '11:00:00', first_name: 'Marco' })); // appointment 2, patient 2
    await asAdmin.patch('/api/admin/appointments/1/confirm');
    await asAdmin.patch('/api/admin/appointments/2/confirm');
    await asAdmin.get('/api/admin/patients/1/export');

    const all = (await asAdmin.get('/api/admin/audit-log')).body.data;
    expect(all.map((e: LogRow) => e.action)).toEqual(['patient.export', 'appointment.confirm', 'appointment.confirm']);
    expect(all.map((e: LogRow) => e.appointment_id)).toEqual([null, 2, 1]);

    const forPatient1 = (await asAdmin.get('/api/admin/audit-log?patient_id=1')).body.data;
    expect(forPatient1.map((e: LogRow) => e.action)).toEqual(['patient.export', 'appointment.confirm']);
    expect((await asAdmin.get('/api/admin/audit-log?appointment_id=2')).body.data).toHaveLength(1);
    expect((await asAdmin.get('/api/admin/audit-log?limit=1')).body.data).toHaveLength(1);
    expect((await asAdmin.get('/api/admin/audit-log?limit=501')).status).toBe(400);
    expect((await asAdmin.get('/api/admin/audit-log?admin=1')).status).toBe(400); // .strict(): unknown filter
  });
});
