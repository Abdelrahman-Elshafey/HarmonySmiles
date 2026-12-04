import { createHash } from 'node:crypto';
import type { ClientBase } from 'pg';
import { migrations as allMigrations, type Migration } from './migrations/index.js';

// Any fixed number: pg_advisory_lock(n) lets only one session at a time hold lock n.
const MIGRATION_LOCK_ID = 7_202_612;

// Line endings are normalized first: git checks files out with CRLF on Windows and LF on Linux,
// and the same migration must hash the same whether it's run from your PC or from the server.
export const checksum = (sql: string): string => createHash('sha256').update(sql.replace(/\r\n/g, '\n')).digest('hex');

export interface MigrationResult {
  /** Migrations this run applied. */
  applied: string[];
  /** Migrations the database has but this code doesn't, all newer than the code's: a rollback. */
  ahead: string[];
}

/**
 * Applies every migration that hasn't run yet, in order.
 * - schema_migrations records each applied migration with a checksum of its SQL.
 * - Each migration runs in its own transaction: if it fails, none of it stays and it isn't recorded.
 * - An advisory lock makes a second, simultaneous run wait instead of applying things twice.
 * - Refuses to run if an applied migration was edited or deleted: the DB and the code would disagree.
 * - Accepts a database that is AHEAD of the code (every migration of the code applied, plus newer
 *   ones): that's an older release after a rollback, and it must start. Migrations are written to
 *   keep the previous release working ("expand, then contract"), so the older code fits the schema.
 * Takes a client instead of opening its own connection, so the CLI, the tests and a future deploy
 * step can all use it. The list is a parameter only so tests can pass a broken migration.
 */
export const runMigrations = async (client: ClientBase, migrations: Migration[] = allMigrations): Promise<MigrationResult> => {
  await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_ID]);

  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        name TEXT PRIMARY KEY,
        checksum TEXT NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);

    const { rows } = await client.query<{ name: string; checksum: string }>('SELECT name, checksum FROM schema_migrations');
    const applied = new Map(rows.map((row) => [row.name, row.checksum]));

    // Names start with a 4-digit number, so they sort in the order they were written.
    const newestInCode = migrations.at(-1)?.name ?? '';
    const pending = migrations.filter((m) => !applied.has(m.name));
    const ahead: string[] = [];
    for (const [name, storedChecksum] of applied) {
      const migration = migrations.find((m) => m.name === name);
      if (!migration) {
        // Unknown to the code is fine only if it's newer than all of the code and nothing of the code
        // is missing: then this is an older release. Anything else is a deleted migration, or code
        // from another branch, and running it could build a schema nobody wrote.
        if (name > newestInCode && pending.length === 0) {
          ahead.push(name);
          continue;
        }
        throw new Error(`Migration ${name} ran on this database but is missing from the code. Never delete a migration.`);
      }
      if (checksum(migration.up) !== storedChecksum) {
        throw new Error(`Migration ${name} was changed after it ran. Revert the edit and add a new migration instead.`);
      }
    }

    const newlyApplied: string[] = [];
    for (const migration of pending) {
      await client.query('BEGIN');
      try {
        await client.query(migration.up);
        await client.query('INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)', [
          migration.name,
          checksum(migration.up),
        ]);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        const reason = error instanceof Error ? error.message : String(error);
        throw new Error(`Migration ${migration.name} failed and was rolled back: ${reason}`, { cause: error });
      }
      newlyApplied.push(migration.name);
    }

    return { applied: newlyApplied, ahead: ahead.sort() };
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_ID]);
  }
};

/** Development only: drop every table, then run all migrations on an empty schema. */
export const resetAndMigrate = async (client: ClientBase): Promise<MigrationResult> => {
  await client.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  return runMigrations(client);
};
