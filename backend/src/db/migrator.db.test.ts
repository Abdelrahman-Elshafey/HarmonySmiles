import type { PoolClient } from 'pg';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { closePool, getClient } from '../config/db.js';
import { migrations } from './migrations/index.js';
import { runMigrations } from './migrator.js';

// globalSetup already ran every migration on the test database. These tests only pass modified
// lists to the migrator: they never change what's applied.
describe('runMigrations (database)', () => {
  let client: PoolClient;
  beforeEach(async () => {
    client = await getClient();
  });
  afterEach(() => client.release());
  afterAll(() => closePool());

  const newest = migrations.at(-1)?.name;
  // The code of an older release: everything but the newest migration.
  const olderRelease = migrations.slice(0, -1);

  it('records every migration, and a second run applies nothing', async () => {
    const { rows } = await client.query<{ name: string }>('SELECT name FROM schema_migrations ORDER BY name');
    expect(rows.map((row) => row.name)).toEqual(migrations.map((m) => m.name));

    expect(await runMigrations(client)).toEqual({ applied: [], ahead: [] });
  });

  it('refuses when a migration that already ran was edited', async () => {
    const edited = migrations.map((m, i) => (i === 0 ? { ...m, up: `${m.up}\n-- an edit` } : m));
    await expect(runMigrations(client, edited)).rejects.toThrow('0001_initial was changed after it ran');
  });

  it('the same migration with Windows (CRLF) line endings is not "changed"', async () => {
    const crlf = migrations.map((m) => ({ ...m, up: m.up.replace(/\r?\n/g, '\r\n') }));
    expect(await runMigrations(client, crlf)).toEqual({ applied: [], ahead: [] });
  });

  it('refuses when a migration in the middle was deleted from the code', async () => {
    const withoutSecond = migrations.filter((_, i) => i !== 1);
    await expect(runMigrations(client, withoutSecond)).rejects.toThrow(`${migrations[1]?.name} ran on this database but is missing from the code`);
  });

  it('R21: an older release runs on a database that is ahead (a rollback), and says so', async () => {
    expect(await runMigrations(client, olderRelease)).toEqual({ applied: [], ahead: [newest] });
  });

  it('R21: a database that is ahead still has its known migrations checked', async () => {
    const edited = olderRelease.map((m, i) => (i === 0 ? { ...m, up: `${m.up}\n-- an edit` } : m));
    await expect(runMigrations(client, edited)).rejects.toThrow('0001_initial was changed after it ran');
  });

  it('R21: refuses a database that is ahead while the code has migrations it lacks (another branch)', async () => {
    const otherBranch = [...olderRelease, { name: '9999_other_branch', up: 'CREATE TABLE other_branch (id INT)' }];

    await expect(runMigrations(client, otherBranch)).rejects.toThrow(`${newest} ran on this database but is missing from the code`);

    const table = await client.query(`SELECT to_regclass('public.other_branch') AS t`);
    expect(table.rows[0].t).toBeNull();
  });

  it('a failing migration is rolled back completely and not recorded', async () => {
    const broken = { name: '9999_broken', up: 'CREATE TABLE half_done (id INT); SELECT * FROM no_such_table;' };

    await expect(runMigrations(client, [...migrations, broken])).rejects.toThrow('9999_broken failed and was rolled back');

    const table = await client.query(`SELECT to_regclass('public.half_done') AS t`);
    expect(table.rows[0].t).toBeNull();
    const recorded = await client.query(`SELECT 1 FROM schema_migrations WHERE name = '9999_broken'`);
    expect(recorded.rowCount).toBe(0);
  });
});
