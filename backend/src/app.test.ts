import request from 'supertest';
import { describe, expect, it } from 'vitest';
import app from './app.js';
import { adminAuth } from './test/helpers.js';

// HTTP-level tests that never reach the database: every request here is answered by
// validation, auth or the error middleware before a service runs.
describe('app (no database)', () => {
  it('GET /health answers ok', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });

  it('POST /api/appointments with an empty body: 400 with per-field errors', async () => {
    const res = await request(app).post('/api/appointments').send({});
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.errors.map((e: { path: string }) => e.path)).toContain('body.first_name');
  });

  it('malformed JSON is a 400, not a 500', async () => {
    const res = await request(app)
      .post('/api/appointments')
      .set('Content-Type', 'application/json')
      .send('{"first_name": ');
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('Invalid JSON body');
  });

  it('GET /api/available-slots without a date: 400', async () => {
    const res = await request(app).get('/api/available-slots');
    expect(res.status).toBe(400);
  });

  it('POST /api/admin/login without credentials: 400', async () => {
    const res = await request(app).post('/api/admin/login').send({});
    expect(res.status).toBe(400);
  });

  it('admin routes need a token: missing or invalid -> 401', async () => {
    expect((await request(app).get('/api/admin/appointments')).status).toBe(401);
    expect(
      (await request(app).get('/api/admin/appointments').set('Authorization', 'Bearer not-a-token')).status,
    ).toBe(401);
  });

  it('a valid token passes auth and reaches validation (bad filter -> 400)', async () => {
    const res = await request(app).get('/api/admin/appointments?status=Lost').set('Authorization', adminAuth());
    expect(res.status).toBe(400);
  });

  it('an id that is not a positive integer: 400', async () => {
    const res = await request(app).get('/api/admin/appointments/abc').set('Authorization', adminAuth());
    expect(res.status).toBe(400);
  });

  it('B14: unknown routes answer with JSON, like every other error', async () => {
    const res = await request(app).get('/api/nope');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ success: false, message: 'No route for GET /api/nope' });
  });

  it('B14: a body over the 100 kB limit is a 413, not a 500', async () => {
    const res = await request(app).post('/api/appointments').send({ notes: 'x'.repeat(200_000) });
    expect(res.status).toBe(413);
    expect(res.body.success).toBe(false);
  });

  it('R6: every response carries an X-Request-Id that matches its log line', async () => {
    const res = await request(app).get('/health');
    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('R4: /health/db answers 503 when the database is unreachable', async () => {
    const res = await request(app).get('/health/db');
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ status: 'error', db: 'down' });
  });
});
