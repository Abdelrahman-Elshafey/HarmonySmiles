import { describe, expect, it } from 'vitest';
import { adminCredentials, adminToken, api, appointmentIdFor, book, newVisitor, validationMessages } from './helpers.js';

// What the admin pages rely on: login, sessions, and the appointment and patient workflow.

describe('POST /api/admin/login', () => {
  it('a correct login returns a token and the admin, and is never cached', async () => {
    const { username, password } = adminCredentials();
    const response = await api('/api/admin/login', { method: 'POST', body: { username, password } });
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ success: true, message: 'Logged in successfully', admin: { username } });
    expect(typeof response.body.token).toBe('string');
    expect(response.body.admin).not.toHaveProperty('password_hash');
    expect(response.headers.get('cache-control')).toContain('no-store');
  });

  it('a wrong password and an unknown user get the same 401', async () => {
    const wrongPassword = await api('/api/admin/login', { method: 'POST', body: { username: adminCredentials().username, password: 'not-the-password' } });
    const unknownUser = await api('/api/admin/login', { method: 'POST', body: { username: 'nobody-by-this-name', password: 'not-the-password' } });
    expect(wrongPassword.status).toBe(401);
    expect(wrongPassword.body).toEqual({ success: false, message: 'Invalid username or password' });
    expect(unknownUser.body).toEqual(wrongPassword.body);
  });

  it('refuses a username longer than 50 characters and a password over 72 bytes', async () => {
    const longName = await api('/api/admin/login', { method: 'POST', body: { username: 'a'.repeat(51), password: 'whatever' } });
    expect(validationMessages(longName)).toEqual(['Username is too long']);
    const longPassword = await api('/api/admin/login', { method: 'POST', body: { username: 'admin', password: 'é'.repeat(37) } }); // 74 bytes
    expect(validationMessages(longPassword)).toEqual(['Password is too long']);
  });

  it('10 failed logins from one visitor, then a 429', async () => {
    const ip = newVisitor();
    const attempt = () => api('/api/admin/login', { method: 'POST', body: { username: 'nobody', password: 'wrong-password' }, ip });
    for (let i = 1; i <= 10; i += 1) expect((await attempt()).status).toBe(401);
    const blocked = await attempt();
    expect(blocked.status).toBe(429);
    expect(blocked.body.message).toBe('Too many failed login attempts. Please wait 15 minutes and try again.');
  });
});

describe('admin routes need a valid session', () => {
  it('no token, and a forged token, are a 401', async () => {
    const none = await api('/api/admin/patients');
    expect(none.status).toBe(401);
    expect(none.body).toEqual({ success: false, message: 'Must be logged in first' });

    const forged = await api('/api/admin/patients', { token: 'eyJhbGciOiJIUzI1NiJ9.eyJhZG1pbklkIjoxfQ.forged' });
    expect(forged.status).toBe(401);
    expect(forged.body).toEqual({ success: false, message: 'Invalid or expired session.' });
  });

  it('ids must be whole numbers within Postgres integer', async () => {
    const token = await adminToken();
    expect((await api('/api/admin/appointments/abc/confirm', { method: 'PATCH', token })).status).toBe(400);
    expect((await api('/api/admin/appointments/99999999999/confirm', { method: 'PATCH', token })).status).toBe(400);
    expect((await api('/api/admin/patients/0', { token })).status).toBe(400);
  });
});

describe('the appointment workflow', () => {
  it('confirm, refused changes, cancel, each logged in the audit log', async () => {
    const token = await adminToken();
    const { body } = await book();
    const id = await appointmentIdFor(body.phone);
    const patch = (action: string) => api(`/api/admin/appointments/${id}/${action}`, { method: 'PATCH', token });

    const confirmed = await patch('confirm');
    expect(confirmed.status).toBe(200);
    expect(confirmed.body.data).toMatchObject({ id, status: 'Confirmed' });
    expect(confirmed.headers.get('cache-control')).toContain('no-store');

    // The status table's rules, from outside: no double confirm, nothing "done" before it starts.
    expect((await patch('confirm')).body).toEqual({ success: false, message: 'Cannot confirm an appointment that is Confirmed' });
    const tooEarly = await patch('complete');
    expect(tooEarly.status).toBe(409);
    expect(tooEarly.body.message).toBe('Cannot complete an appointment before its scheduled date and time');

    expect((await patch('cancel')).body.data.status).toBe('Cancelled');
    expect((await patch('cancel')).status).toBe(409); // Cancelled is final

    const log = await api(`/api/admin/audit-log?appointment_id=${id}`, { token });
    expect(log.body.data.map((entry: { action: string }) => entry.action)).toEqual(['appointment.cancel', 'appointment.confirm']); // newest first
    expect(log.body.data[0]).toMatchObject({ admin_username: adminCredentials().username, from_status: 'Confirmed', to_status: 'Cancelled' });
  });

  it('delete removes the appointment, logs it, and then it is a 404', async () => {
    const token = await adminToken();
    const { body } = await book();
    const id = await appointmentIdFor(body.phone);

    const deleted = await api(`/api/admin/appointments/${id}`, { method: 'DELETE', token });
    expect(deleted.body).toEqual({ success: true, message: 'Appointment deleted' });

    const gone = await api(`/api/admin/appointments/${id}/confirm`, { method: 'PATCH', token });
    expect(gone.status).toBe(404);
    expect(gone.body).toEqual({ success: false, message: 'Appointment not found' });

    const log = await api(`/api/admin/audit-log?appointment_id=${id}`, { token });
    expect(log.body.data[0].action).toBe('appointment.delete');
  });
});

describe('patients', () => {
  it('the list, the profile and the export show the booked patient', async () => {
    const token = await adminToken();
    const { body } = await book({ first_name: 'Profile', birth_year: 1985 });

    const list = await api(`/api/admin/patients?search=${encodeURIComponent(body.phone)}`, { token });
    expect(list.body.data).toHaveLength(1);
    const patient = list.body.data[0];
    expect(patient).toMatchObject({ first_name: 'Profile', last_name: 'Test', phone: body.phone });
    expect(typeof patient.age).toBe('number'); // the list shows an age, not the birth year
    expect(patient).not.toHaveProperty('birth_year');

    const profile = await api(`/api/admin/patients/${patient.id}`, { token });
    expect(profile.body.data.patient.id).toBe(patient.id);
    expect(profile.body.data.upcomingAppointments).toEqual([
      expect.objectContaining({ appointment_date: body.appointment_date, appointment_time: body.appointment_time, status: 'Pending' }),
    ]);
    expect(profile.body.data.pastAppointments).toEqual([]);

    // The export is the patient as stored (birth year) with every appointment, and it is logged.
    const exported = await api(`/api/admin/patients/${patient.id}/export`, { token });
    expect(exported.body.data.patient).toMatchObject({ id: patient.id, birth_year: 1985 });
    expect(exported.body.data.appointments).toHaveLength(1);
    expect(typeof exported.body.data.exported_at).toBe('string');
    const log = await api(`/api/admin/audit-log?patient_id=${patient.id}`, { token });
    expect(log.body.data[0].action).toBe('patient.export');
  });

  it('an unknown patient is a 404, and its export logs nothing', async () => {
    const token = await adminToken();
    const missing = await api('/api/admin/patients/2147483647', { token });
    expect(missing.status).toBe(404);
    expect(missing.body).toEqual({ success: false, message: 'Patient not found' });
    expect((await api('/api/admin/patients/2147483647/export', { token })).status).toBe(404);
    expect((await api('/api/admin/audit-log?patient_id=2147483647', { token })).body.data).toEqual([]);
  });
});
