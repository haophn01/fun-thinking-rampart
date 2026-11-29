import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      'packages/*',
      'apps/*',
      {
        test: {
          name: 'repo',
          include: ['tests/**/*.test.ts'],
          environment: 'node',
        },
      },
      // The Postgres suites (`*.pg.test.ts`). Without TEST_DATABASE_URL they skip; CI requires it.
      {
        root: 'apps/api',
        test: {
          name: 'api-pg',
          include: ['**/*.pg.test.ts'],
          environment: 'node',
          globalSetup: ['src/testing/pg/global-setup.ts'],
          testTimeout: 30_000,
          hookTimeout: 60_000,
        },
      },
    ],
  },
});
