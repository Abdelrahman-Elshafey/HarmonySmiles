import { defineConfig } from 'vitest/config';
import { testDb } from './src/test/testDb.js';

// Database tests (*.db.test.ts) against a real Postgres: `npm run test:db` (needs `npm run db:up`).
// Kept apart from the fast tests so `npm test` never needs Docker.
// The connection comes from src/test/testDb.ts (TEST_DB_* only, never DB_*).
export default defineConfig({
  test: {
    include: ['src/**/*.db.test.ts'],
    globalSetup: ['src/test/globalSetup.ts'],
    fileParallelism: false, // every file shares one database: run them one at a time
    env: { ...testDb, NODE_ENV: 'test', JWT_SECRET: 'test-secret-only-used-by-the-test-suite' },
  },
});
