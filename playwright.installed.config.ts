import { registerHooks } from 'node:module';
import { defineConfig, devices } from '@playwright/test';

// The installed Rampart in a browser (tests/installed/), as a shop first meets it: run only by the
// package job, on a CI windows runner where Setup.exe really installed Rampart. No web server is
// started: the spec reinstalls Rampart fresh and opens the address Setup gives
// (https://<computername>[:<port>]/). Chromium keeps its own certificate checks: no
// ignoreHTTPSErrors and no certificate flags, so the page loads only if Windows' own store trusts
// Rampart's root, as Setup left it.

// The same JSON import hook as playwright.config.ts: the contract pulls in @rampart/catalog,
// whose JSON imports Node's own ESM loader refuses without it.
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

export default defineConfig({
  testDir: 'tests/installed',
  testMatch: '*.spec.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: process.env.CI !== undefined,
  // The fresh install alone takes minutes; the walk itself well under one.
  timeout: 900_000,
  expect: { timeout: 30_000 },
  reporter: [['list']],
  outputDir: 'test-results/installed',
  use: {
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    acceptDownloads: true,
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
