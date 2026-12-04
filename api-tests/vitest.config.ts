import { defineConfig } from 'vitest/config';

// One file at a time: tests pick free slots from the same calendar, and two running at once could
// pick the same one. Network calls through a real stack: a longer timeout than unit tests need.
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    fileParallelism: false,
    testTimeout: 20_000,
  },
});
