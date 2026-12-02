import { configDefaults, defineConfig } from 'vitest/config';

// Fast tests (`npm test`): no database, no Docker. Database tests (*.db.test.ts) have their own
// config, vitest.db.config.ts.
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    exclude: [...configDefaults.exclude, 'src/**/*.db.test.ts'],
    env: {
      NODE_ENV: 'test',
      JWT_SECRET: 'test-secret-only-used-by-the-test-suite',
      // Port 1 refuses connections at once: if a "fast" test ever touches the DB by mistake,
      // it fails loudly instead of quietly reading or writing your local database.
      DB_HOST: '127.0.0.1',
      DB_PORT: '1',
      DB_USER: 'none',
      DB_PASSWORD: 'none',
      DB_NAME: 'none',
      DB_SSL: 'false',
    },
  },
});
