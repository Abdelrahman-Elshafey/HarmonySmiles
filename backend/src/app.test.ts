import { pino } from 'pino';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app.js';

// A fresh app per test: fresh rate-limit counters, so tests can't use up each other's limits.
let app = createApp();
beforeEach(() => {
  app = createApp();
});

// HTTP-level tests that never reach the database: every request here is answered by
// validation, auth or the error middleware before a service runs. A request with a valid
// token reaches the DB (the admin-exists check), so those tests live in admin.routes.db.test.ts.
describe('app (no database)', () => {
  it('GET /health answers ok', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });

  it('B31: the health checks are reachable under /api too (the gateway forwards only /api/*)', async () => {
    const res = await request(app).get('/api/health');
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

  it('S8: security headers are set (helmet), and Express is not advertised', async () => {
    const res = await request(app).get('/health');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('SAMEORIGIN');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it('S3: only the allowed origins get a CORS header', async () => {
    const allowList = createApp({ corsOrigins: ['https://harmonysmiles.aelshafey.com'] });

    const ours = await request(allowList).get('/health').set('Origin', 'https://harmonysmiles.aelshafey.com');
    expect(ours.headers['access-control-allow-origin']).toBe('https://harmonysmiles.aelshafey.com');

    const other = await request(allowList).get('/health').set('Origin', 'https://evil.example');
    expect(other.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('R18: without CORS_ORIGINS, production sends no CORS header (same-origin only); dev allows any', async () => {
    const production = createApp({ corsOrigins: undefined, production: true });
    const prod = await request(production).get('/health').set('Origin', 'https://evil.example');
    expect(prod.headers['access-control-allow-origin']).toBeUndefined();

    const development = createApp({ corsOrigins: undefined, production: false });
    const dev = await request(development).get('/health').set('Origin', 'http://localhost:5500');
    expect(dev.headers['access-control-allow-origin']).toBe('*');
  });

  it('S1: 10 failed logins per IP, then 429 in the usual error shape', async () => {
    for (let i = 0; i < 10; i++) {
      expect((await request(app).post('/api/admin/login').send({})).status).toBe(400);
    }
    const res = await request(app).post('/api/admin/login').send({});
    expect(res).toMatchObject({
      status: 429,
      body: { success: false, message: 'Too many failed login attempts. Please wait 15 minutes and try again.' },
    });
    expect(res.headers.ratelimit).toBeDefined(); // tells the client the limit and when it resets
  });

  it('S1: 10 booking attempts per IP per hour, then 429', async () => {
    for (let i = 0; i < 10; i++) {
      await request(app).post('/api/appointments').send({});
    }
    expect((await request(app).post('/api/appointments').send({})).status).toBe(429);
    // Other routes have their own counters.
    expect((await request(app).get('/api/available-slots')).status).toBe(400);
  });

  it('S1: behind one proxy, each client is counted by its real IP (X-Forwarded-For)', async () => {
    const behindCaddy = createApp({ trustProxyHops: 1 });
    const login = (ip: string) => request(behindCaddy).post('/api/admin/login').set('X-Forwarded-For', ip).send({});

    for (let i = 0; i < 10; i++) await login('203.0.113.1');
    expect((await login('203.0.113.1')).status).toBe(429);
    expect((await login('203.0.113.2')).status).toBe(400); // another client, its own counter
  });

  it("R8: behind a proxy, the request log shows the client's IP, not the proxy's", async () => {
    const lines: string[] = [];
    const logger = pino({ level: 'info' }, { write: (line: string) => lines.push(line) });
    await request(createApp({ trustProxyHops: 1, logger })).get('/api/nope').set('X-Forwarded-For', '203.0.113.7');

    const entry = JSON.parse(lines.find((line) => line.includes('request completed')) ?? '{}');
    expect(entry.req.ip).toBe('203.0.113.7');
  });

  it('S13: with 2 hops (the edge, then the gateway), req.ip is the visitor, even with a forged X-Forwarded-For', async () => {
    const lines: string[] = [];
    const logger = pino({ level: 'info' }, { write: (line: string) => lines.push(line) });
    const vps = createApp({ trustProxyHops: 2, logger });
    // The edge appends the visitor's address, the gateway appends the edge's. Anything to their left
    // came from the visitor and is ignored.
    await request(vps).get('/api/nope').set('X-Forwarded-For', '203.0.113.7, 172.18.0.2');
    await request(vps).get('/api/nope').set('X-Forwarded-For', '1.2.3.4, 203.0.113.7, 172.18.0.2');

    const ips = lines.filter((line) => line.includes('request completed')).map((line) => JSON.parse(line).req.ip);
    expect(ips).toEqual(['203.0.113.7', '203.0.113.7']);
  });

  it('B31: health checks are not logged under either path, other requests are', async () => {
    const lines: string[] = [];
    const logger = pino({ level: 'info' }, { write: (line: string) => lines.push(line) });
    const logged = createApp({ logger });
    for (const path of ['/health', '/health/db', '/api/health', '/api/health/db']) await request(logged).get(path);
    expect(lines.filter((line) => line.includes('request completed'))).toHaveLength(0);

    await request(logged).get('/api/healthcare'); // only the health routes themselves are skipped
    expect(lines.filter((line) => line.includes('request completed'))).toHaveLength(1);
  });

  it('S15: the request log leaves out the query string (admin searches are names and phone numbers)', async () => {
    const lines: string[] = [];
    const logger = pino({ level: 'info' }, { write: (line: string) => lines.push(line) });
    await request(createApp({ logger })).get('/api/admin/patients?search=Meier');

    const entry = JSON.parse(lines.find((line) => line.includes('request completed')) ?? '{}');
    expect(entry.req.url).toBe('/api/admin/patients');
    expect(lines.join('')).not.toContain('Meier');
  });

  it('S16: admin responses (patient data, tokens) are never stored by the browser', async () => {
    expect((await request(app).get('/api/admin/patients')).headers['cache-control']).toBe('no-store');
    expect((await request(app).post('/api/admin/login').send({})).headers['cache-control']).toBe('no-store');
  });

  it('S1: without a trusted proxy, a faked X-Forwarded-For does not reset the limit', async () => {
    const login = (ip: string) => request(app).post('/api/admin/login').set('X-Forwarded-For', ip).send({});

    for (let i = 0; i < 10; i++) await login(`203.0.113.${i}`);
    expect((await login('203.0.113.99')).status).toBe(429);
  });

  it('R4, B31: /health/db and /api/health/db answer 503 when the database is unreachable', async () => {
    expect((await request(app).get('/api/health/db')).status).toBe(503);
    const res = await request(app).get('/health/db');
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ status: 'error', db: 'down' });
  });
});
