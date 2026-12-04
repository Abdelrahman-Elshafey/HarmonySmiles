// The test database's connection, for the DB tests (vitest.db.config.ts and globalSetup.ts).
// The one place outside config/env.ts that reads process.env: env.ts can't be used here, because
// importing it validates the whole app config and exits Vitest's main process if that fails.
//
// Only TEST_DB_* variables, never the normal DB_* ones, so a DB_* left in your shell or .env can't
// point the tests (which wipe tables) at a real database. Defaults = the Docker Postgres from
// docker-compose.yml. CI sets TEST_DB_* itself.
export const testDb = {
  DB_HOST: process.env.TEST_DB_HOST ?? 'localhost',
  DB_PORT: process.env.TEST_DB_PORT ?? '5435',
  DB_USER: process.env.TEST_DB_USER ?? 'harmonysmiles',
  DB_PASSWORD: process.env.TEST_DB_PASSWORD ?? 'harmonysmiles_dev',
  DB_NAME: process.env.TEST_DB_NAME ?? 'harmonysmiles_test',
  DB_SSL: 'false',
};
