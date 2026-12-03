import { defineConfig } from 'vitest/config';

// Database tests (*.db.test.ts) against a real Postgres: `npm run test:db` (needs `npm run db:up`).
// Kept apart from the fast tests so `npm test` never needs Docker.
//
// The test DB is configured only through TEST_DB_* variables, never the normal DB_* ones,
// so a DB_* left in your shell or .env can't point the tests (which wipe tables) at a real DB.
// Defaults = the Docker Postgres from docker-compose.yml. CI sets TEST_DB_* itself.
const testDb = {
  DB_HOST: process.env.TEST_DB_HOST ?? 'localhost',
  DB_PORT: process.env.TEST_DB_PORT ?? '5435',
  DB_USER: process.env.TEST_DB_USER ?? 'harmonysmiles',
  DB_PASSWORD: process.env.TEST_DB_PASSWORD ?? 'harmonysmiles_dev',
  DB_NAME: process.env.TEST_DB_NAME ?? 'harmonysmiles_test',
  DB_SSL: 'false',
};

// Set on process.env too: globalSetup runs in this main process, and test.env only reaches workers.
Object.assign(process.env, testDb);

export default defineConfig({
  test: {
    include: ['src/**/*.db.test.ts'],
    globalSetup: ['src/test/globalSetup.ts'],
    fileParallelism: false, // every file shares one database: run them one at a time
    env: { ...testDb, NODE_ENV: 'test', JWT_SECRET: 'test-secret-only-used-by-the-test-suite' },
  },
});
