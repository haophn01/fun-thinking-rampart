import { configDefaults, defineProject } from 'vitest/config';

// The api's SQLite tests. The Postgres suites (`*.pg.test.ts`) run in the root config's `api-pg`
// project instead, which has their global setup.
export default defineProject({
  test: {
    name: '@rampart/api',
    environment: 'node',
    exclude: [...configDefaults.exclude, '**/*.pg.test.ts'],
  },
});
