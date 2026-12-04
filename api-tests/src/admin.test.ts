import { describe, expect, it } from 'vitest';
import * as contract from './contract.js';
import { FIXTURE_PHONES, TEST_ADMIN } from './fixtures.js';
import {
  adminGet,
  adminToken,
  api,
  appointmentIdFor,
  appointmentsFor,
  auditOf,
  bookOk,
  changeStatus,
  clinicToday,
  clinicYear,
  expectAnswer,
  failureMessage,
  newVisitor,
  patientsFor,
  uniquePhone,
  validationMessages,
} from './helpers.js';

// What the admin pages rely on: login, sessions, and the appointment and patient workflow.
// Past appointments come from fixtures.sql (the API only books the future).

describe('POST /api/admin/login', () => {
  it('a correct login returns a token and the admin, and is never cached', async () => {
    const response = await api('/api/admin/login', { method: 'POST', body: TEST_ADMIN });
    expect(expectAnswer(response, 200, contract.loggedIn).admin.username).toBe(TEST_ADMIN.username);
    expect(response.headers.get('cache-control')).toContain('no-store');
  });

  it('a wrong password and an unknown user get the same 401', async () => {
    const wrongPassword = await api('/api/admin/login', { method: 'POST', body: { username: TEST_ADMIN.username, password: 'not-the-password' } });
    const unknownUser = await api('/api/admin/login', { method: 'POST', body: { username: 'nobody-by-this-name', password: 'not-the-password' } });
    expect(failureMessage(wrongPassword, 401)).toBe('Invalid username or password');
    expect(failureMessage(unknownUser, 401)).toBe('Invalid username or password');
  });

  it('refuses missing fields, a username longer than 50 characters and a password over 72 bytes', async () => {
    const login = (body: unknown) => api('/api/admin/login', { method: 'POST', body });
    expect(validationMessages(await login({}))).toEqual(['Username is required', 'Password is required']);
    expect(validationMessages(await login({ username: 'a'.repeat(51), password: 'whatever' }))).toEqual(['Username is too long']);
    expect(validationMessages(await login({ username: 'admin', password: 'é'.repeat(37) }))).toEqual(['Password is too long']); // 74 bytes
  });

  it('10 failed logins from one visitor, then a 429; a correct login doesn’t count', async () => {
    const ip = newVisitor();
    const attempt = () => api('/api/admin/login', { method: 'POST', body: { username: 'nobody', password: 'wrong-password' }, ip });
    for (let i = 1; i <= 9; i += 1) failureMessage(await attempt(), 401);
    expectAnswer(await api('/api/admin/login', { method: 'POST', body: TEST_ADMIN, ip }), 200, contract.loggedIn);
    failureMessage(await attempt(), 401); // the 10th failure
    expect(failureMessage(await attempt(), 429)).toBe('Too many failed login attempts. Please wait 15 minutes and try again.');
  });
});

describe('admin routes need a valid session', () => {
  it('no token, and a forged token, are a 401 on every admin route', async () => {
    for (const path of ['/api/admin/appointments', '/api/admin/patients', '/api/admin/patients/1/export', '/api/admin/audit-log']) {
      expect(failureMessage(await api(path), 401)).toBe('Must be logged in first');
    }
    const forged = await api('/api/admin/patients', { token: 'eyJhbGciOiJIUzI1NiJ9.eyJhZG1pbklkIjoxfQ.forged' });
    expect(failureMessage(forged, 401)).toBe('Invalid or expired session.');
    expect(failureMessage(await api('/api/admin/appointments/1/cancel', { method: 'PATCH' }), 401)).toBe('Must be logged in first');
  });

  it('ids must be whole numbers within Postgres integer', async () => {
    expect(validationMessages(await changeStatus(Number.NaN, 'confirm'))).toEqual(['Appointment id must be a positive whole number']);
    expect(validationMessages(await changeStatus(99_999_999_999, 'confirm'))).toEqual(['Appointment id must be at most 2147483647']);
    expect(validationMessages(await api('/api/admin/patients/0', { token: await adminToken() }))).toEqual(['Patient id must be a positive whole number']);
  });
});

describe('GET /api/admin/appointments', () => {
  it('lists appointments with their patient, by date and time, and filters by status, search and date range', async () => {
    const booked = await bookOk();
    const all = await adminGet('/api/admin/appointments', contract.appointmentList);
    const keys = all.data.map((row) => `${row.appointment_date} ${row.appointment_time}`);
    expect(keys).toEqual([...keys].sort());
    expect(all.data.find((row) => row.phone === booked.phone)).toMatchObject({
      first_name: 'Api',
      last_name: 'Test',
      appointment_date: booked.appointment_date,
      status: 'Pending',
    });

    const history = (query: string) =>
      adminGet(`/api/admin/appointments?search=${encodeURIComponent(FIXTURE_PHONES.history)}&${query}`, contract.appointmentList);
    expect((await history('date_range=previous')).data.map((row) => row.appointment_time)).toEqual(['10:00:00', '10:30:00', '11:00:00', '11:30:00']);
    expect((await history('date_range=upcoming')).data.every((row) => row.appointment_date >= clinicToday())).toBe(true);
    expect((await history('status=Completed')).data.map((row) => row.appointment_time)).toEqual(['10:00:00']);

    const upcomingPending = await adminGet('/api/admin/appointments?status=Pending&date_range=upcoming', contract.appointmentList);
    expect(upcomingPending.data.every((row) => row.status === 'Pending' && row.appointment_date >= clinicToday())).toBe(true);
    expect(upcomingPending.data.some((row) => row.phone === booked.phone)).toBe(true);
  });

  it('refuses an unknown status, date range or parameter', async () => {
    const token = await adminToken();
    expect(validationMessages(await api('/api/admin/appointments?status=Done', { token }))).toHaveLength(1);
    expect(validationMessages(await api('/api/admin/appointments?date_range=year', { token }))).toHaveLength(1);
    expect(validationMessages(await api('/api/admin/appointments?sort=id', { token }))).toHaveLength(1);
  });
});

describe('the appointment workflow', () => {
  it('confirm, refused changes, cancel, each logged in the audit log; the slot is free again', async () => {
    const booked = await bookOk();
    const id = await appointmentIdFor(booked.phone);

    const confirmed = await changeStatus(id, 'confirm');
    expect(expectAnswer(confirmed, 200, contract.statusChanged)).toMatchObject({ message: 'Appointment confirmed', data: { id, status: 'Confirmed' } });
    expect(confirmed.headers.get('cache-control')).toContain('no-store');

    // The status table's rules, from outside: no double confirm, nothing "done" before it starts.
    expect(failureMessage(await changeStatus(id, 'confirm'), 409)).toBe('Cannot confirm an appointment that is Confirmed');
    expect(failureMessage(await changeStatus(id, 'complete'), 409)).toBe('Cannot complete an appointment before its scheduled date and time');
    expect(failureMessage(await changeStatus(id, 'no-show'), 409)).toBe('Cannot mark as no-show an appointment before its scheduled date and time');

    expect(expectAnswer(await changeStatus(id, 'cancel'), 200, contract.statusChanged).data.status).toBe('Cancelled');
    expect(failureMessage(await changeStatus(id, 'cancel'), 409)).toBe('Cannot cancel an appointment that is Cancelled'); // final

    const log = await auditOf(id);
    expect(log.map((entry) => entry.action)).toEqual(['appointment.cancel', 'appointment.confirm']); // newest first
    expect(log[0]).toMatchObject({ admin_username: TEST_ADMIN.username, from_status: 'Confirmed', to_status: 'Cancelled' });

    // A cancelled appointment no longer holds its slot.
    const slots = await api(`/api/available-slots?date=${booked.appointment_date}`);
    expect(expectAnswer(slots, 200, contract.slots).data).toContain(booked.appointment_time);
  });

  it('delete removes the appointment, logs it, and then it is a 404', async () => {
    const booked = await bookOk();
    const id = await appointmentIdFor(booked.phone);

    const deleted = await api(`/api/admin/appointments/${id}`, { method: 'DELETE', token: await adminToken() });
    expectAnswer(deleted, 200, contract.deleted);

    expect(failureMessage(await changeStatus(id, 'confirm'), 404)).toBe('Appointment not found');
    expect(failureMessage(await api(`/api/admin/appointments/${id}`, { method: 'DELETE', token: await adminToken() }), 404)).toBe('Appointment not found');
    expect(await auditOf(id)).toEqual([expect.objectContaining({ action: 'appointment.delete', from_status: 'Pending', to_status: null })]);
  });
});

describe('finished days (appointments from fixtures.sql)', () => {
  it('the end-of-day sweep closes them: Pending becomes Cancelled, Confirmed becomes NoShow, logged as the system', async () => {
    const [pending, confirmed] = await appointmentsFor(FIXTURE_PHONES.sweep); // 10:00 Pending, 10:30 Confirmed
    expect([pending?.status, confirmed?.status]).toEqual(['Cancelled', 'NoShow']);

    for (const [appointment, from, to] of [[pending, 'Pending', 'Cancelled'], [confirmed, 'Confirmed', 'NoShow']] as const) {
      expect(await auditOf(appointment!.id)).toEqual([
        expect.objectContaining({ action: 'appointment.auto-close', admin_id: null, admin_username: null, from_status: from, to_status: to }),
      ]);
    }
  });

  it('a visit that happened can be completed, then corrected to no-show; a closed one can’t be confirmed', async () => {
    const [visit, pending] = await appointmentsFor(FIXTURE_PHONES.visit); // 10:00 Confirmed, 10:30 Pending

    const completed = await changeStatus(visit!.id, 'complete');
    expect(expectAnswer(completed, 200, contract.statusChanged)).toMatchObject({ message: 'Appointment completed', data: { status: 'Completed' } });
    const noShow = await changeStatus(visit!.id, 'no-show');
    expect(expectAnswer(noShow, 200, contract.statusChanged)).toMatchObject({ message: 'Appointment marked as no-show', data: { status: 'NoShow' } });
    expect((await auditOf(visit!.id)).map((entry) => entry.action)).toEqual([
      'appointment.no-show',
      'appointment.complete',
      'appointment.auto-close', // the sweep closed it as NoShow before the first change
    ]);

    expect(failureMessage(await changeStatus(pending!.id, 'confirm'), 409)).toBe('Cannot confirm an appointment that is Cancelled');
  });
});

describe('patients', () => {
  it('the list, the profile and the export show a booked patient', async () => {
    const booked = await bookOk({ first_name: 'Profile', birth_year: 1985, email: 'profile@example.com', visit_reason: 'Check-up' });

    const [patient, ...others] = await patientsFor(booked.phone);
    expect(others).toEqual([]);
    expect(patient).toMatchObject({ first_name: 'Profile', last_name: 'Test', phone: booked.phone, email: 'profile@example.com', age: clinicYear() - 1985 });

    const profile = await adminGet(`/api/admin/patients/${patient!.id}`, contract.patientProfile);
    expect(profile.data.patient).toEqual(patient);
    expect(profile.data.upcomingAppointments).toEqual([
      expect.objectContaining({ appointment_date: booked.appointment_date, appointment_time: booked.appointment_time, status: 'Pending', visit_reason: 'Check-up' }),
    ]);
    expect(profile.data.pastAppointments).toEqual([]);

    // The export is the patient as stored (birth year) with every appointment, and it is logged.
    const exported = await adminGet(`/api/admin/patients/${patient!.id}/export`, contract.patientExport);
    expect(exported.data.patient).toMatchObject({ id: patient!.id, birth_year: 1985 });
    expect(exported.data.appointments).toHaveLength(1);
    const log = await adminGet(`/api/admin/audit-log?patient_id=${patient!.id}`, contract.auditLog);
    expect(log.data[0]).toMatchObject({ action: 'patient.export', patient_id: patient!.id, appointment_id: null, admin_username: TEST_ADMIN.username });
  });

  it('a returning patient: the profile splits past from upcoming, the export has every status, stored details stay', async () => {
    const [patient] = await patientsFor(FIXTURE_PHONES.history);
    // Same phone, names in another case, same birth year: the same patient. A different email is not stored.
    await bookOk({ phone: FIXTURE_PHONES.history, first_name: 'HISTORY', last_name: 'fixture', birth_year: 1970, email: 'someone-else@example.com' });
    expect(await patientsFor(FIXTURE_PHONES.history)).toEqual([expect.objectContaining({ id: patient!.id, email: 'history@example.com' })]);

    const profile = await adminGet(`/api/admin/patients/${patient!.id}`, contract.patientProfile);
    expect(profile.data.pastAppointments.map((a) => a.status)).toEqual(['Completed', 'NoShow', 'Cancelled', 'Cancelled']); // the Pending one was swept
    expect(profile.data.upcomingAppointments.map((a) => a.status)).toEqual(['Pending']);

    const exported = await adminGet(`/api/admin/patients/${patient!.id}/export`, contract.patientExport);
    expect(exported.data.patient).toMatchObject({ first_name: 'History', birth_year: 1970, email: 'history@example.com' });
    expect(exported.data.appointments.map((a) => a.status)).toEqual(['Completed', 'NoShow', 'Cancelled', 'Cancelled', 'Pending']);
  });

  it('a family shares a phone as separate patients; phones are stored in one form however they are typed', async () => {
    const digits = uniquePhone().slice(3); // the 9 digits after +41
    await bookOk({ phone: `0041 ${digits.slice(0, 2)} ${digits.slice(2)}`, first_name: 'Parent' });
    await bookOk({ phone: `+41 (0)${digits}`, first_name: 'Child', birth_year: 2015 });
    const family = await patientsFor(`+41${digits}`);
    expect(family.map((p) => [p.first_name, p.phone])).toEqual([['Parent', `+41${digits}`], ['Child', `+41${digits}`]]);
  });

  it('searches by MRN, and % and _ are matched as plain characters', async () => {
    const [patient] = await patientsFor(FIXTURE_PHONES.history);
    expect(await patientsFor(patient!.medical_record_number)).toEqual([patient]);
    expect(await patientsFor('%')).toEqual([]);
    expect(await patientsFor('_')).toEqual([]);
  });

  it('an unknown patient is a 404, and its export logs nothing', async () => {
    const token = await adminToken();
    expect(failureMessage(await api('/api/admin/patients/2147483647', { token }), 404)).toBe('Patient not found');
    expect(failureMessage(await api('/api/admin/patients/2147483647/export', { token }), 404)).toBe('Patient not found');
    expect((await adminGet('/api/admin/audit-log?patient_id=2147483647', contract.auditLog)).data).toEqual([]);
  });
});

describe('GET /api/admin/audit-log', () => {
  it('newest first, 100 rows by default, at most 500', async () => {
    const token = await adminToken();
    const one = await adminGet('/api/admin/audit-log?limit=1', contract.auditLog);
    expect(one.data).toHaveLength(1);
    const all = await adminGet('/api/admin/audit-log', contract.auditLog);
    expect(all.data.length).toBeLessThanOrEqual(100);
    expect(all.data[0]).toEqual(one.data[0]);
    expect(validationMessages(await api('/api/admin/audit-log?limit=501', { token }))).toEqual(['limit must be at most 500']);
    expect(validationMessages(await api('/api/admin/audit-log?admin_id=1', { token }))).toHaveLength(1);
  });
});
