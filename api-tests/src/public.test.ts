import { describe, expect, it } from 'vitest';
import * as contract from './contract.js';
import { FIXTURE_PHONES } from './fixtures.js';
import {
  addDays,
  api,
  book,
  bookOk,
  bookingBody,
  clinicToday,
  clinicYear,
  expectAnswer,
  failureMessage,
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
    expectAnswer(await api('/api/health'), 200, contract.health);
    expectAnswer(await api('/api/health/db'), 200, contract.healthDb);
  });

  it('an unknown API path is a JSON 404, not a page', async () => {
    expect(failureMessage(await api('/api/no-such-route'), 404)).toBe('No route for GET /api/no-such-route');
  });
});

describe('GET /api/available-slots', () => {
  it('lists free clinic slots for a weekday', async () => {
    expectAnswer(await api(`/api/available-slots?date=${nextWeekday()}`), 200, contract.slots);
  });

  it('a weekend has no slots', async () => {
    expect(expectAnswer(await api(`/api/available-slots?date=${nextSaturday()}`), 200, contract.slots).data).toEqual([]);
  });

  it('refuses dates outside the booking window, impossible dates, and unknown parameters', async () => {
    expect(validationMessages(await api(`/api/available-slots?date=${addDays(clinicToday(), -1)}`))).toEqual(['Date must not be in the past']);
    expect(validationMessages(await api(`/api/available-slots?date=${addDays(clinicToday(), 40)}`))).toEqual(['Date must be within 1 month from today']);
    expect(validationMessages(await api(`/api/available-slots?date=${clinicYear()}-02-31`))).toEqual(['Date must be a real date in YYYY-MM-DD format']);
    expect(validationMessages(await api('/api/available-slots'))).toEqual(['Date is required']);
    expect(validationMessages(await api(`/api/available-slots?date=${nextWeekday()}&all=1`))).toHaveLength(1);
  });

  it('one visitor may ask 120 times in 15 minutes, then a 429', async () => {
    const ip = newVisitor();
    const date = nextWeekday();
    const answers = await Promise.all(Array.from({ length: 120 }, () => api(`/api/available-slots?date=${date}`, { ip })));
    expect(answers.map((answer) => answer.status)).toEqual(Array(120).fill(200));
    expect(failureMessage(await api(`/api/available-slots?date=${date}`, { ip }), 429)).toBe(
      'Too many requests. Please wait a few minutes and try again.',
    );
  });
});

describe('POST /api/appointments', () => {
  it('books a free slot and answers with only date, time and status', async () => {
    const { response, body } = await book();
    expect(expectAnswer(response, 201, contract.booked).data).toEqual({
      appointment_date: body.appointment_date,
      appointment_time: body.appointment_time,
      status: 'Pending',
    });

    // The slot is gone from the list the booking page shows.
    const slots = expectAnswer(await api(`/api/available-slots?date=${body.appointment_date}`), 200, contract.slots);
    expect(slots.data).not.toContain(body.appointment_time);
  });

  it('a slot that was just taken is a 409 that says to pick another', async () => {
    const booked = await bookOk();
    const second = await api('/api/appointments', {
      method: 'POST',
      body: bookingBody({ date: booked.appointment_date, time: booked.appointment_time }),
    });
    expect(failureMessage(second, 409)).toBe('This time was just booked by someone else. Please pick another slot.');
  });

  it('a phone may hold 2 upcoming bookings; the third gets a neutral message', async () => {
    const phone = uniquePhone();
    await bookOk({ phone });
    await bookOk({ phone, first_name: 'Sibling' }); // a family shares a phone, and the cap
    expect(failureMessage((await book({ phone })).response, 409)).toBe(
      'We could not book this appointment online. Please call the clinic to book it.',
    );
  });

  it('past bookings, even ones still Pending or Confirmed, don’t count toward the cap', async () => {
    const returning = { phone: FIXTURE_PHONES.cap, first_name: 'Cap', last_name: 'Fixture', birth_year: 1982 };
    await bookOk(returning);
    await bookOk(returning);
    expect((await book(returning)).response.status).toBe(409);
  });

  it('missing fields are a 400 listing every problem', async () => {
    expect(validationMessages(await api('/api/appointments', { method: 'POST', body: {} }))).toEqual(
      expect.arrayContaining([
        'First name is required',
        'Last name is required',
        'Phone number is required',
        'Birth year is required',
        'Gender must be Male or Female',
        'Appointment date is required',
        'Appointment time is required',
      ]),
    );
  });

  it('refuses what the clinic can’t take: weekends, odd times, far dates, phones without a country code', async () => {
    const slot = await freeSlot();
    const refused = async (overrides: Record<string, unknown>) =>
      validationMessages(await api('/api/appointments', { method: 'POST', body: bookingBody(slot, overrides) }));

    expect(await refused({ appointment_date: nextSaturday() })).toContain('Clinic is closed on Saturdays and Sundays');
    expect(await refused({ appointment_time: '10:15:00' })).toEqual(['Time must be a clinic slot: 10:00:00 to 17:30:00, every 30 minutes']);
    expect(await refused({ appointment_date: addDays(clinicToday(), 40) })).toContain('Appointments can only be booked up to 1 month in advance');
    expect(await refused({ appointment_date: addDays(clinicToday(), -7) })).toContain('Appointments must be booked at least 1 hour in advance');
    expect(await refused({ phone: '079 123 45 67' })).toEqual(['Phone must include the country code, e.g. +41 79 123 45 67']);
  });

  it('refuses bad patient details: future birth year, bad email, too-long text', async () => {
    const slot = await freeSlot();
    const refused = async (overrides: Record<string, unknown>) =>
      validationMessages(await api('/api/appointments', { method: 'POST', body: bookingBody(slot, overrides) }));

    expect(await refused({ birth_year: clinicYear() + 1 })).toEqual([`Birth year cannot be after ${clinicYear()}`]);
    expect(await refused({ birth_year: 1899 })).toEqual(['Birth year must be 1900 or later']);
    expect(await refused({ email: 'not-an-email' })).toEqual(['Invalid email address']);
    expect(await refused({ first_name: 'x'.repeat(51) })).toEqual(['First name must be at most 50 characters']);
    expect(await refused({ notes: 'x'.repeat(1001) })).toEqual(['Notes must be at most 1000 characters']);
    expect(await refused({ gender: 'Other' })).toEqual(['Gender must be Male or Female']);
  });

  it('refuses fields the API doesn’t know (strict), a body that isn’t JSON, and one that is too large', async () => {
    const unknownField = await api('/api/appointments', { method: 'POST', body: { ...bookingBody(await freeSlot()), is_admin: true } });
    expect(validationMessages(unknownField)).toHaveLength(1);

    expect(failureMessage(await api('/api/appointments', { method: 'POST', rawBody: '{ not json' }), 400)).toBe('Invalid JSON body');

    const huge = await api('/api/appointments', { method: 'POST', body: { notes: 'x'.repeat(200_000) } });
    expect(failureMessage(huge, 413)).toBe('request entity too large');
  });

  it('one visitor gets 10 booking attempts an hour, then a 429', async () => {
    const ip = newVisitor();
    for (let attempt = 1; attempt <= 10; attempt += 1) {
      validationMessages(await api('/api/appointments', { method: 'POST', body: {}, ip })); // invalid ones count too
    }
    const blocked = await api('/api/appointments', { method: 'POST', body: {}, ip });
    expect(failureMessage(blocked, 429)).toBe('Too many bookings from your network. Please try again later or call the clinic.');
    expect(blocked.headers.has('ratelimit')).toBe(true);

    // Another visitor isn't affected.
    validationMessages(await api('/api/appointments', { method: 'POST', body: {} }));
  });

  it('another website can’t call the API from a visitor’s browser (no CORS headers)', async () => {
    const response = await api('/api/health', { headers: { Origin: 'https://other-site.example' } });
    expectAnswer(response, 200, contract.health);
    expect(response.headers.has('access-control-allow-origin')).toBe(false);
  });
});
