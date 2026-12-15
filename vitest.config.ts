/**
 * vitest.config.ts — settings for the test runner (Vitest).
 * The database tests start an in-memory Postgres, which takes a few
 * seconds, so the time limit per test is raised from 5 to 30 seconds.
 */
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
