import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { closePool, query } from '../config/db.js';
import { resetTables } from '../test/helpers.js';
import { createAdminService, resetAdminPasswordService } from './auth.service.js';

const login = (username: string, password: string) =>
  request(createApp()).post('/api/admin/login').send({ username, password });

// The services behind the seed script (db/seed.ts), checked through a real login.
describe('admin accounts (database)', () => {
  beforeEach(() => resetTables());
  afterAll(() => closePool());

  it('creates an admin who can sign in; a second create with the same username changes nothing', async () => {
    expect(await createAdminService('clinic-admin', 'first-password-123')).toBe(true);
    expect(await createAdminService('clinic-admin', 'other-password-456')).toBe(false);

    expect((await login('clinic-admin', 'first-password-123')).status).toBe(200);
    expect((await login('clinic-admin', 'other-password-456')).status).toBe(401);
  });

  it('R13: --reset-password replaces the password of an existing admin', async () => {
    await createAdminService('clinic-admin', 'first-password-123');

    expect(await resetAdminPasswordService('clinic-admin', 'second-password-456')).toBe(true);
    expect((await login('clinic-admin', 'first-password-123')).status).toBe(401);
    expect((await login('clinic-admin', 'second-password-456')).status).toBe(200);
  });

  it('R13: resetting an unknown admin creates nobody', async () => {
    expect(await resetAdminPasswordService('nobody', 'second-password-456')).toBe(false);
    expect((await query('SELECT count(*)::int AS n FROM admins')).rows[0]).toEqual({ n: 0 });
  });

  it('a password that breaks the rules is refused before anything is written', async () => {
    await expect(createAdminService('clinic-admin', 'short')).rejects.toThrow('at least 12 characters');
    await createAdminService('clinic-admin', 'first-password-123');
    await expect(resetAdminPasswordService('clinic-admin', 'short')).rejects.toThrow('at least 12 characters');
    expect((await login('clinic-admin', 'first-password-123')).status).toBe(200);
  });
});
