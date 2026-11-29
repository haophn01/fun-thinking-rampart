import { defineProject } from 'vitest/config';

// The api's tests, all on Postgres: the global setup checks TEST_DATABASE_URL's server, makes the
// run's migrated template database, and drops every database the run made when it ends. Without
// TEST_DATABASE_URL each suite that builds a harness fails, naming it; the pure suites still run.
export default defineProject({
  test: {
    name: '@rampart/api',
    environment: 'node',
    globalSetup: ['src/testing/pg/global-setup.ts'],
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
