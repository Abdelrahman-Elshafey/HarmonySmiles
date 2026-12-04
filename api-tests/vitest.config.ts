import { defineConfig } from 'vitest/config';

// run.sh runs three phases against the same stack: everything up ('running', the default), then
// with Postgres stopped ('db-down'), then with the API stopped too ('api-down').
const phase = process.env.API_TEST_PHASE ?? 'running';
const include = phase === 'running' ? ['src/*.test.ts'] : [`src/outage/${phase}.test.ts`];

// One file at a time: tests pick free slots from the same calendar, and two running at once could
// pick the same one. Network calls through a real stack: a longer timeout than unit tests need.
export default defineConfig({
  test: {
    include,
    fileParallelism: false,
    testTimeout: 20_000,
  },
});
