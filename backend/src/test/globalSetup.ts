import { readFile } from 'node:fs/promises';
import pg from 'pg';

const SCHEMA_FILE = new URL('../../../database/schema.sql', import.meta.url);

// Runs once before the DB tests: creates the test database if needed, then rebuilds its schema
// from database/schema.sql, so every run starts from exactly what production is built from.
export default async function globalSetup(): Promise<void> {
  const dbName = process.env.DB_NAME ?? '';

  // Safety: these tests wipe tables, so refuse any database not clearly meant for tests.
  if (!dbName.endsWith('_test')) {
    throw new Error(`DB tests need a database name ending in "_test" (got "${dbName}")`);
  }

  const connection = {
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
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

  // Fresh schema: drop everything, then run schema.sql (a multi-statement query without params).
  const client = new pg.Client({ ...connection, database: dbName });
  await client.connect();
  try {
    await client.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await client.query(await readFile(SCHEMA_FILE, 'utf8'));
  } finally {
    await client.end();
  }
}
