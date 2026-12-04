import pg from 'pg';
import { resetAndMigrate } from '../db/migrator.js';
import { testDb } from './testDb.js';

// Runs once before the DB tests: creates the test database if needed, then rebuilds it by running
// every migration on an empty schema, exactly the way a new production database is built.
export default async function globalSetup(): Promise<void> {
  const dbName = testDb.DB_NAME;

  // Safety: these tests wipe tables, so refuse any database not clearly meant for tests.
  if (!dbName.endsWith('_test')) {
    throw new Error(`DB tests need a database name ending in "_test" (got "${dbName}")`);
  }

  const connection = {
    host: testDb.DB_HOST,
    port: Number(testDb.DB_PORT),
    user: testDb.DB_USER,
    password: testDb.DB_PASSWORD,
  };

  // Connect to the built-in "postgres" maintenance DB to create ours (a DB can't create itself).
  const admin = new pg.Client({ ...connection, database: 'postgres' });
  await admin.connect();
  try {
    const { rowCount } = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [dbName]);
    if (rowCount === 0) {
      // Identifiers can't be query parameters; the name was validated above, and quoted here.
      await admin.query(`CREATE DATABASE "${dbName.replaceAll('"', '""')}"`);
    }
  } finally {
    await admin.end();
  }

  // Fresh schema: drop everything, then apply all migrations.
  const client = new pg.Client({ ...connection, database: dbName });
  await client.connect();
  try {
    await resetAndMigrate(client);
  } finally {
    await client.end();
  }
}
