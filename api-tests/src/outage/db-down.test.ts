import { describe, expect, it } from 'vitest';
import * as contract from '../contract.js';
import { TEST_ADMIN } from '../fixtures.js';
import { api, bookingBody, expectAnswer, failureMessage, nextWeekday } from '../helpers.js';

// Run by run.sh after it stopped Postgres (phase db-down). The API keeps running and says so.

describe('with the database down', () => {
  it('liveness still answers; readiness is a 503 that says the database is down', async () => {
    expectAnswer(await api('/api/health'), 200, contract.health);
    expectAnswer(await api('/api/health/db'), 503, contract.healthDbDown);
  });

  it('a booking or a login gets the usual JSON error, with nothing internal in it', async () => {
    const booking = await api('/api/appointments', { method: 'POST', body: bookingBody({ date: nextWeekday(), time: '17:30:00' }) });
    expect(failureMessage(booking, 500)).toBe('Internal server error');
    const login = await api('/api/admin/login', { method: 'POST', body: TEST_ADMIN });
    expect(failureMessage(login, 500)).toBe('Internal server error');
  });
});
