import { describe, expect, it } from 'vitest';
import {
  addDays,
  api,
  book,
  bookingBody,
  clinicToday,
  freeSlot,
  newVisitor,
  nextSaturday,
  nextWeekday,
  uniquePhone,
  validationMessages,
} from './helpers.js';

// What the booking page relies on: health, free slots, booking, and every refusal it shows.

describe('health', () => {
  it('answers through the gateway, with the database', async () => {
    expect((await api('/api/health')).body).toEqual({ status: 'ok' });
    expect((await api('/api/health/db')).body).toEqual({ status: 'ok', db: 'up' });
  });

  it('an unknown API path is a JSON 404, not a page', async () => {
    const response = await api('/api/no-such-route');
    expect(response.status).toBe(404);
    expect(response.body).toEqual({ success: false, message: 'No route for GET /api/no-such-route' });
  });
});

describe('GET /api/available-slots', () => {
  it('lists free clinic slots for a weekday', async () => {
    const response = await api(`/api/available-slots?date=${nextWeekday()}`);
    expect(response.status).toBe(200);
    expect(response.body.success).toBe(true);
    expect(Array.isArray(response.body.data)).toBe(true);
    for (const time of response.body.data) expect(time).toMatch(/^1[0-7]:[03]0:00$/); // 10:00:00 … 17:30:00
  });

  it('a weekend has no slots', async () => {
    const response = await api(`/api/available-slots?date=${nextSaturday()}`);
    expect(response.status).toBe(200);
    expect(response.body.data).toEqual([]);
  });

  it('refuses dates outside the booking window, and impossible dates', async () => {
    const past = await api(`/api/available-slots?date=${addDays(clinicToday(), -1)}`);
    expect(past.status).toBe(400);
    expect(validationMessages(past)).toEqual(['Date must not be in the past']);

    const tooFar = await api(`/api/available-slots?date=${addDays(clinicToday(), 40)}`);
    expect(validationMessages(tooFar)).toEqual(['Date must be within 1 month from today']);

    const impossible = await api(`/api/available-slots?date=${clinicToday().slice(0, 4)}-02-31`);
    expect(impossible.status).toBe(400);
    expect(impossible.body).toMatchObject({ success: false, message: 'Validation failed' });
  });
});

describe('POST /api/appointments', () => {
  it('books a free slot and answers with only date, time and status', async () => {
    const { response, body } = await book();
    expect(response.status).toBe(201);
    expect(response.body).toEqual({
      success: true,
      message: 'Appointment booked successfully',
      data: { appointment_date: body.appointment_date, appointment_time: body.appointment_time, status: 'Pending' },
    });

    // The slot is gone from the list the booking page shows.
    const slots = await api(`/api/available-slots?date=${body.appointment_date}`);
    expect(slots.body.data).not.toContain(body.appointment_time);
  });

  it('a slot that was just taken is a 409 that says to pick another', async () => {
    const { body } = await book();
    const second = await api('/api/appointments', {
      method: 'POST',
      body: bookingBody({ date: body.appointment_date, time: body.appointment_time }),
    });
    expect(second.status).toBe(409);
    expect(second.body).toEqual({ success: false, message: 'This time was just booked by someone else. Please pick another slot.' });
  });

  it('a phone may hold 2 upcoming bookings; the third gets a neutral message', async () => {
    const phone = uniquePhone();
    expect((await book({ phone })).response.status).toBe(201);
    expect((await book({ phone, first_name: 'Sibling' })).response.status).toBe(201); // a family shares a phone
    const third = await book({ phone });
    expect(third.response.status).toBe(409);
    expect(third.response.body.message).toBe('We could not book this appointment online. Please call the clinic to book it.');
  });

  it('missing fields are a 400 listing every problem', async () => {
    const response = await api('/api/appointments', { method: 'POST', body: {} });
    expect(response.status).toBe(400);
    expect(response.body.message).toBe('Validation failed');
    expect(validationMessages(response)).toEqual(
      expect.arrayContaining(['First name is required', 'Last name is required', 'Appointment date is required', 'Appointment time is required']),
    );
  });

  it('refuses what the clinic can’t take: weekends, odd times, far dates, phones without a country code', async () => {
    const slot = await freeSlot();
    const refused = async (overrides: Record<string, unknown>) =>
      validationMessages(await api('/api/appointments', { method: 'POST', body: bookingBody(slot, overrides) }));

    expect(await refused({ appointment_date: nextSaturday() })).toContain('Clinic is closed on Saturdays and Sundays');
    expect(await refused({ appointment_time: '10:15:00' })).toEqual(['Time must be a clinic slot: 10:00:00 to 17:30:00, every 30 minutes']);
    expect(await refused({ appointment_date: addDays(clinicToday(), 40) })).toContain('Appointments can only be booked up to 1 month in advance');
    expect(await refused({ phone: '079 123 45 67' })).toEqual(['Phone must include the country code, e.g. +41 79 123 45 67']);
  });

  it('refuses fields the API doesn’t know (strict), and a body that isn’t JSON', async () => {
    const unknownField = await api('/api/appointments', { method: 'POST', body: { ...bookingBody(await freeSlot()), is_admin: true } });
    expect(unknownField.status).toBe(400);

    const notJson = await api('/api/appointments', { method: 'POST', rawBody: '{ not json' });
    expect(notJson.status).toBe(400);
    expect(notJson.body.success).toBe(false);
  });

  it('one visitor gets 10 booking attempts an hour, then a 429', async () => {
    const ip = newVisitor();
    for (let attempt = 1; attempt <= 10; attempt += 1) {
      expect((await api('/api/appointments', { method: 'POST', body: {}, ip })).status).toBe(400); // invalid ones count too
    }
    const blocked = await api('/api/appointments', { method: 'POST', body: {}, ip });
    expect(blocked.status).toBe(429);
    expect(blocked.body).toEqual({ success: false, message: 'Too many bookings from your network. Please try again later or call the clinic.' });
    expect(blocked.headers.has('ratelimit')).toBe(true);

    // Another visitor isn't affected.
    expect((await api('/api/appointments', { method: 'POST', body: {} })).status).toBe(400);
  });
});
