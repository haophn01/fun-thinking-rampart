import { mkdtempSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig, devices } from '@playwright/test';
import { setupE2eBucket, setupE2eDatabases } from './e2e/global-setup.ts';
import { e2eDatabaseUrl } from './e2e/helpers/databases.ts';
import { e2eBucket, serverS3Env } from './e2e/helpers/object-store.ts';

// `@rampart/catalog` imports its JSON data without `with { type: 'json' }` (Vite, Vitest, tsx and
// tsup don't need it), but Playwright loads specs through Node's own ESM loader, which refuses
// that import. This resolve hook marks .json imports as JSON. Every Playwright process that runs
// specs loads this config, so each one gets the hook.
registerHooks({
  resolve(specifier, context, nextResolve) {
    const result = nextResolve(specifier, context);
    const isJson = /\.json$/i.test(new URL(result.url).pathname);
    if (isJson && context.importAttributes.type === undefined) {
      return { ...result, importAttributes: { ...context.importAttributes, type: 'json' } };
    }
    return result;
  },
});

// Fresh state every run: one new folder per `pnpm e2e`, shared by every worker through the env.
process.env.E2E_RUN_DIR ??= mkdtempSync(join(tmpdir(), 'rampart-e2e-'));
const runDir = process.env.E2E_RUN_DIR;

// The run's bucket, when TEST_S3_* name one (the compose RustFS): every server gets it, and the
// hosted checks reach it over https through a TLS endpoint of their own; without one they skip.
// TEST_S3_REQUIRED=true without a bucket, or a bucket that doesn't answer, stops the run here,
// before the build. It is checked before the databases are made, so a failed check leaves none.
await setupE2eBucket(process.env);

// Every server gets its own Postgres database on TEST_DATABASE_URL, which must speak TLS; without
// it the run stops here, before the build. This runs while the config loads, not as Playwright's
// `globalSetup`, because Playwright starts the webServer below first. Workers load the config
// again and inherit the URLs, so they make nothing. The teardown drops them all. The servers keep
// their data only there: none is given a DATABASE_PATH, and none opens SQLite.
await setupE2eDatabases(process.env);

const HOST = '127.0.0.1';
// One server, the production serving path: the api serves the built web app and `/api` together.
const webPort = process.env.E2E_WEB_PORT ?? '3290';

export default defineConfig({
  testDir: 'e2e',
  testMatch: '*.spec.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: process.env.CI !== undefined,
  timeout: 60_000,
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]],
  outputDir: 'test-results',
  globalTeardown: './e2e/global-teardown.ts',
  use: {
    baseURL: `http://${HOST}:${webPort}`,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    // Build first (SERVE_WEB needs apps/web/dist/index.html), then the built api, as `pnpm start`
    // serves it, on a database and file store that live only for this run. The server migrates.
    command: 'pnpm build && pnpm --filter @rampart/api start',
    url: `http://${HOST}:${webPort}/api/health`,
    env: {
      API_PORT: webPort,
      SERVE_WEB: 'true',
      DATABASE_URL: e2eDatabaseUrl('web'),
      // The run's bucket, or the five S3_ keys blank: an S3_* in the shell never reaches it.
      ...serverS3Env(e2eBucket()),
      STORAGE_PATH: join(runDir, 'files'),
      // This run's own master key, never the checkout's apps/api/data key; a RAMPART_SECRET_KEY
      // inherited from the shell is blanked so it can't win.
      SECRET_KEY_PATH: join(runDir, 'rampart-secret.key'),
      RAMPART_SECRET_KEY: '',
      LOG_LEVEL: 'warn',
      // The real limits stay on, raised so the suite's own traffic never trips them.
      RATE_LIMIT_MULTIPLIER: '100',
    },
    reuseExistingServer: false,
    // A clean build of every package comes first.
    timeout: 300_000,
    stdout: 'pipe',
    stderr: 'pipe',
  },
});
