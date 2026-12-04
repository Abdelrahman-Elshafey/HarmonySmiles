import pg, { type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePool, getClient } from '../config/db.js';
import { env } from '../config/env.js';
import { resetTables } from '../test/helpers.js';
import { syncAppRole } from './appRole.js';

// Roles belong to the whole Postgres server, not one database: a name only these tests use.
const ROLE = 'harmonysmiles_app_test';
const PASSWORD = 'app-role-test-password-1';

/** Opens a connection as the app role, the way the API connects on the VPS. */
const connectAsApp = async (password = PASSWORD): Promise<pg.Client> => {
  const client = new pg.Client({
    host: env.DB_HOST,
    port: env.DB_PORT,
    database: env.DB_NAME,
    user: ROLE,
    password,
  });
  await client.connect();
  return client;
};

/** The Postgres error code a query fails with ('42501' = insufficient privilege). */
const failsWith = (promise: Promise<unknown>): Promise<string | undefined> =>
  promise.then(
    () => undefined,
    (error: { code?: string }) => error.code,
  );

describe('S14: syncAppRole (database)', () => {
  let owner: PoolClient;
  let app: pg.Client;

  beforeAll(async () => {
    await resetTables();
    owner = await getClient();
    await syncAppRole(owner, ROLE, PASSWORD);
    app = await connectAsApp();
  });

  afterAll(async () => {
    await app.end();
    // DROP OWNED also revokes its rights (on the database too), which DROP ROLE requires first.
    await owner.query(`DROP OWNED BY ${ROLE}; DROP ROLE ${ROLE}`);
    owner.release();
    await closePool();
  });

  it('reads and writes rows, including the SERIAL ids (sequence usage)', async () => {
    const { rows } = await app.query<{ id: number }>(
      "INSERT INTO admins (username, password_hash) VALUES ('app-role', 'x') RETURNING id",
    );
    expect(rows[0]?.id).toBeGreaterThan(0);
    await app.query("UPDATE admins SET password_hash = 'y' WHERE username = 'app-role'");
    await app.query("DELETE FROM admins WHERE username = 'app-role'");
    expect((await app.query('SELECT count(*) FROM patients')).rowCount).toBe(1);
  });

  it('may add rows to the audit log, but never change or delete them', async () => {
    await app.query(
      "INSERT INTO admin_audit_log (admin_id, admin_username, action, patient_id) VALUES (1, 'tester', 'patient.export', 1)",
    );
    expect(await failsWith(app.query('UPDATE admin_audit_log SET admin_username = $1', ['someone else']))).toBe('42501');
    expect(await failsWith(app.query('DELETE FROM admin_audit_log'))).toBe('42501');
    expect(await failsWith(app.query('TRUNCATE admin_audit_log'))).toBe('42501');
  });

  it("can't do what only the owner may: drop the trigger, truncate, change the schema", async () => {
    expect(await failsWith(app.query('DROP TRIGGER admin_audit_log_append_only ON admin_audit_log'))).toBe('42501');
    expect(await failsWith(app.query('TRUNCATE appointments'))).toBe('42501');
    expect(await failsWith(app.query('DROP TABLE appointments'))).toBe('42501');
    expect(await failsWith(app.query('CREATE TABLE intruder (id INT)'))).toBe('42501');
    expect(await failsWith(app.query('SELECT * FROM schema_migrations'))).toBe('42501');
  });

  it('a second run changes the password and keeps the rights (each deploy runs it)', async () => {
    await syncAppRole(owner, ROLE, 'a-new-app-role-password');
    await expect(connectAsApp()).rejects.toThrow(/password authentication failed/);

    const again = await connectAsApp('a-new-app-role-password');
    try {
      await again.query('SELECT 1 FROM appointments');
      expect(await failsWith(again.query('DELETE FROM admin_audit_log'))).toBe('42501');
    } finally {
      await again.end();
    }
  });
});
