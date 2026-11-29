/// <reference lib="dom" />
// The security baseline, checked on the production serving path: the config's server (the built
// web app and the api from one process) and a hosted server of this file's own.
//
// Playwright runs spec files in name order against one database, and shell.spec.ts and
// smoke.spec.ts, which sort after this file, need a fresh install. So on the config's server this
// file only reads, signed out. The hosted checks (HSTS and the __Host- cookie) run on a server of
// their own on 3294, with its own database: hosted mode keeps the real rate limits, so it gets
// only a handful of requests. `__Host-` cookies need TLS in a browser, so the cookie is read from
// the Set-Cookie header through Playwright's request API, never from the browser's jar.
//
// Hosted mode needs an https bucket, so the hosted checks run only when the run has one
// (TEST_S3_*: the compose RustFS, as on ubuntu CI) and skip otherwise (windows CI). The server
// reaches the bucket through a TLS endpoint this file starts in front of it, with a certificate
// the run makes and the server trusts through NODE_EXTRA_CA_CERTS, and checks it with a signed
// HEAD before it opens its database and serves.
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type APIResponse, type Page } from '@playwright/test';
import type { S3Config } from '../apps/api/src/config.ts';
import { PRODUCT_NAME } from '../apps/api/src/contract/index.ts';
import { e2eDatabaseUrl } from './helpers/databases';
import {
  anonymousHead,
  bucketTarget,
  e2eBucket,
  hostedEnv,
  type HostedTls,
} from './helpers/object-store';
import {
  loopbackInterceptor,
  selfSignedCertificate,
  startTlsEndpoint,
  type TlsEndpoint,
} from './helpers/tls';

const API_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../apps/api');
const HOST = '127.0.0.1';
const HOSTED_PORT = process.env.E2E_HOSTED_PORT ?? '3294';
const HOSTED_ORIGIN = `http://${HOST}:${HOSTED_PORT}`;

// The contract's strings, spelled out here so a change to the api's constants fails this file.
const WEB_CSP =
  "default-src 'self'; base-uri 'none'; connect-src 'self'; font-src 'self'; " +
  "form-action 'self'; frame-ancestors 'none'; img-src 'self'; object-src 'none'; " +
  "script-src 'self'; script-src-attr 'none'; style-src 'self'";
const HOSTED_WEB_CSP = `${WEB_CSP}; upgrade-insecure-requests`;
const API_CSP = "default-src 'none';base-uri 'none';form-action 'none';frame-ancestors 'none'";
const PERMISSIONS_POLICY = 'camera=(), geolocation=(), microphone=(), payment=(), usb=()';
const HSTS = 'max-age=31536000; includeSubDomains';
const IMMUTABLE = 'public, max-age=31536000, immutable';
// Hosted mode needs RAMPART_SECRET_KEY and never uses a key file. A fixed test key only.
const HOSTED_SECRET_KEY = '0f1e2d3c4b5a69788796a5b4c3d2e1f0'.repeat(2);

// ---------- the CSP violation collector ----------

declare global {
  interface Window {
    __cspViolations?: string[];
  }
}

/**
 * Records every `securitypolicyviolation` in the page, from before the app's first script runs.
 * Playwright injects init scripts outside the page's CSP, so the collector itself never trips it.
 */
async function collectCspViolations(page: Page) {
  await page.addInitScript(() => {
    window.__cspViolations = [];
    document.addEventListener('securitypolicyviolation', (event) => {
      window.__cspViolations?.push(
        `${event.effectiveDirective} blocked ${event.blockedURI || '(inline)'} at ${event.sourceFile || document.location.pathname}:${String(event.lineNumber)}`,
      );
    });
  });
}

async function cspViolations(page: Page): Promise<string[]> {
  return page.evaluate(() => [...(window.__cspViolations ?? [])]);
}

// ---------- header checks ----------

/** The headers every web page carries locally: the strict CSP and the rest, and no HSTS. */
function expectLocalPageHeaders(response: APIResponse, path: string) {
  const headers = response.headers();
  expect(response.status(), path).toBe(200);
  expect(headers['content-type'], path).toBe('text/html; charset=utf-8');
  expect(headers['content-security-policy'], path).toBe(WEB_CSP);
  expect(headers['x-content-type-options'], path).toBe('nosniff');
  expect(headers['referrer-policy'], path).toBe('no-referrer');
  expect(headers['permissions-policy'], path).toBe(PERMISSIONS_POLICY);
  expect(headers['x-frame-options'], path).toBe('DENY');
  expect(headers['strict-transport-security'], path).toBeUndefined();
  expect(headers['x-powered-by'], path).toBeUndefined();
}

// ---------- the config's server: signed-out reads only ----------

test.describe('production serving on the config server', () => {
  test('production HTML carries the strict CSP and headers', async ({ request }) => {
    for (const path of ['/', '/assessment']) {
      const response = await request.get(path);
      expectLocalPageHeaders(response, path);
      expect(await response.text(), path).toContain('<div id="root"></div>');
    }
  });

  test('api responses keep the api CSP', async ({ request }) => {
    const health = await request.get('/api/health');
    expect(health.status()).toBe(200);
    expect(health.headers()['content-security-policy']).toBe(API_CSP);
    expect(health.headers()['permissions-policy']).toBe(PERMISSIONS_POLICY);
    expect(health.headers()['strict-transport-security']).toBeUndefined();
    // An unknown api path is still the api: JSON 404 under the api CSP, never the page.
    const missing = await request.get('/api/nope');
    expect(missing.status()).toBe(404);
    expect(missing.headers()['content-type']).toMatch(/^application\/json/);
    expect(missing.headers()['content-security-policy']).toBe(API_CSP);
  });

  test('the config server is the production build', async ({ request }) => {
    const index = await request.get('/');
    const html = await index.text();
    const refs = [...html.matchAll(/<(?:script|link)\b[^>]*\b(?:src|href)="([^"]+)"/g)].map(
      (match) => match[1] ?? '',
    );
    // The built page loads its script and its stylesheet, and nothing else.
    expect(refs.length, html).toBeGreaterThanOrEqual(2);
    expect(refs.some((ref) => ref.endsWith('.js'))).toBe(true);
    expect(refs.some((ref) => ref.endsWith('.css'))).toBe(true);
    // No inline script or style for the CSP to block.
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/);
    expect(html).not.toMatch(/<style\b/);
    expect(html).not.toMatch(/\sstyle="/);
    for (const ref of refs) {
      // Only hashed files under /assets/, each served immutable with its own type.
      expect(ref).toMatch(/^\/assets\/[\w.-]+-[\w-]{8}\.(?:js|css)$/);
      const asset = await request.get(ref);
      expect(asset.status(), ref).toBe(200);
      expect(asset.headers()['cache-control'], ref).toBe(IMMUTABLE);
      expect(asset.headers()['content-type'], ref).toBe(
        ref.endsWith('.js') ? 'text/javascript; charset=utf-8' : 'text/css; charset=utf-8',
      );
    }
    expect(index.headers()['cache-control']).toBe('no-cache');
    // No dev server: `/@vite/client` has no extension, so it is the SPA fallback (the same
    // index.html), never Vite's client script.
    expect(html).not.toContain('/@vite/client');
    const vite = await request.get('/@vite/client');
    expect(vite.status()).toBe(200);
    expect(vite.headers()['content-type']).toBe('text/html; charset=utf-8');
    expect(await vite.text()).toBe(html);
  });

  test('the built app loads under the CSP', async ({ page }) => {
    await collectCspViolations(page);
    const session = page.waitForResponse(
      (response) => new URL(response.url()).pathname === '/api/session',
    );
    await page.goto('/');
    expect((await session).ok()).toBe(true);
    // A fresh install: the shell renders Setup, with the built styles and fonts in.
    await expect(
      page.getByRole('heading', { level: 1, name: `Set up ${PRODUCT_NAME}` }),
    ).toBeVisible();
    await page.waitForLoadState('networkidle');
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    expect(await page.title()).toContain(PRODUCT_NAME);
    expect(await cspViolations(page)).toEqual([]);

    // The collector sees a violation when there is one: a data: image the CSP must block.
    await page.evaluate(() => {
      const img = document.createElement('img');
      img.src = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=';
      document.body.append(img);
    });
    await expect
      .poll(() => cspViolations(page), { timeout: 15_000 })
      .toEqual([expect.stringMatching(/^img-src blocked data/)]);
  });
});

// ---------- a hosted server of this file's own ----------

/** The run's bucket: without one there is no https bucket for hosted mode, and its checks skip. */
const bucket = e2eBucket();

let hosted: ChildProcess | null = null;
const hostedOutput: string[] = [];
/** The TLS endpoint in front of the bucket, while the hosted checks run. */
let s3Endpoint: TlsEndpoint | null = null;
/** The endpoint's connections once this file's own probe is done, and once the server serves. */
let connectionsAfterProbe = 0;
let connectionsAtHealth = 0;

function hostedRunDir() {
  return join(process.env.E2E_RUN_DIR ?? '', 'hosted');
}

/**
 * The TLS endpoint in front of `run`'s bucket: a certificate for 127.0.0.1, of which only the
 * certificate is written (to `<run>/hosted/s3-ca.pem`; the key stays in memory), the endpoint,
 * then one https HEAD of the bucket through it that trusts only that certificate (any HTTP answer
 * passes). Where something re-signs loopback TLS on its way, it stops, naming it.
 */
async function startS3Endpoint(run: S3Config): Promise<HostedTls> {
  const runDir = hostedRunDir();
  mkdirSync(runDir, { recursive: true });
  const { cert, key } = selfSignedCertificate();
  const caFile = join(runDir, 's3-ca.pem');
  writeFileSync(caFile, cert);
  const endpoint = await startTlsEndpoint({ cert, key, target: bucketTarget(run) });
  s3Endpoint = endpoint;
  const interceptor = await loopbackInterceptor(endpoint, cert);
  if (interceptor !== null) {
    throw new Error(
      `TLS to 127.0.0.1 is re-signed on this machine by ${interceptor}, so the hosted server can't trust the run's TLS endpoint. Exclude node from that HTTPS scanning, or unset TEST_S3_* to skip the hosted checks.`,
    );
  }
  await anonymousHead(`${endpoint.url}/${run.bucket}`, { ca: cert });
  return { url: endpoint.url, caFile };
}

/** The built api (`node dist/server.js`) in hosted mode, on a database in the run folder. */
async function startHosted(run: S3Config, tls: HostedTls) {
  const entry = join(API_DIR, 'dist', 'server.js');
  if (!existsSync(entry)) throw new Error(`${entry} is missing: the config server builds it.`);
  const runDir = hostedRunDir();
  mkdirSync(runDir, { recursive: true });
  const child = spawn(process.execPath, [entry], {
    cwd: API_DIR,
    env: {
      ...process.env,
      API_PORT: HOSTED_PORT,
      HOSTED: 'true',
      SERVE_WEB: 'true',
      // Its own database over TLS, and the run's bucket over https, through the TLS endpoint
      // whose certificate it trusts through NODE_EXTRA_CA_CERTS.
      ...hostedEnv(e2eDatabaseUrl('hosted'), run, tls),
      STORAGE_PATH: join(runDir, 'files'),
      LOG_LEVEL: 'warn',
      // Hosted mode refuses any other multiplier: the real limits, so few requests.
      RATE_LIMIT_MULTIPLIER: '1',
      RAMPART_SECRET_KEY: HOSTED_SECRET_KEY,
      // Never written: the env key wins. The check below proves it.
      SECRET_KEY_PATH: join(runDir, 'never.key'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  hosted = child;
  child.stdout.on('data', (chunk: Buffer) => hostedOutput.push(chunk.toString()));
  child.stderr.on('data', (chunk: Buffer) => hostedOutput.push(chunk.toString()));

  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null)
      throw new Error(`The hosted server exited:\n${hostedOutput.join('')}`);
    try {
      if ((await fetch(`${HOSTED_ORIGIN}/api/health`)).ok) return;
    } catch {
      // Not listening yet.
    }
    await new Promise((done) => setTimeout(done, 500));
  }
  throw new Error(`The hosted server did not answer:\n${hostedOutput.join('')}`);
}

async function stopHosted() {
  const child = hosted;
  if (child === null || child.exitCode !== null) return;
  await new Promise<void>((done) => {
    child.once('exit', () => {
      done();
    });
    child.kill();
  });
}

test.describe('hosted mode', () => {
  test.skip(
    bucket === null,
    'hosted mode needs an https bucket: set TEST_S3_* (RustFS), as ubuntu CI does',
  );
  test.beforeAll(async () => {
    test.setTimeout(90_000);
    if (bucket === null) throw new Error('the hosted checks need TEST_S3_*');
    const tls = await startS3Endpoint(bucket);
    // Every connection so far is this file's own (the interception check, which hangs up as soon
    // as it has the certificate and so may not count, and the probe). Any more are the server's.
    connectionsAfterProbe = s3Endpoint?.connections() ?? 0;
    await startHosted(bucket, tls);
    connectionsAtHealth = s3Endpoint?.connections() ?? 0;
  });
  test.afterAll(async () => {
    await stopHosted();
    await s3Endpoint?.close();
  });

  test('hosted mode checks its bucket over TLS before it serves', () => {
    // The server answered health only after its startup check: a signed HEAD of the bucket that
    // reached it over https, through the endpoint, trusting only the run's certificate.
    expect(connectionsAtHealth).toBeGreaterThan(connectionsAfterProbe);
  });

  test('hosted mode sends HSTS and a __Host- Secure cookie', async ({ playwright }) => {
    const request = await playwright.request.newContext({ baseURL: HOSTED_ORIGIN });
    try {
      // The page: HSTS, and the CSP with upgrade-insecure-requests.
      const page = await request.get('/');
      expect(page.status()).toBe(200);
      expect(page.headers()['strict-transport-security']).toBe(HSTS);
      expect(page.headers()['content-security-policy']).toBe(HOSTED_WEB_CSP);

      // Setup: the one auth request this server gets. It signs the new admin in.
      const setup = await request.post('/api/setup', {
        data: {
          email: 'hana@example.test',
          displayName: 'Hana Hosted',
          password: 'hosted-check-pass-1',
        },
      });
      expect(setup.status(), await setup.text()).toBe(201);
      expect(setup.headers()['strict-transport-security']).toBe(HSTS);
      expect(setup.headers()['content-security-policy']).toBe(API_CSP);

      const cookies = setup
        .headersArray()
        .filter((header) => header.name.toLowerCase() === 'set-cookie')
        .map((header) => header.value);
      expect(cookies).toHaveLength(1);
      const [cookie = ''] = cookies;
      const [pair = '', ...rest] = cookie.split(';').map((part) => part.trim());
      expect(pair).toMatch(/^__Host-rampart_session=[^;\s]+$/);
      const attributes = rest.map((part) => part.split('=')[0]?.toLowerCase());
      expect(attributes).toEqual(
        expect.arrayContaining(['secure', 'httponly', 'samesite', 'path']),
      );
      expect(rest).toContain('Path=/');
      expect(rest).toContain('SameSite=Strict');
      expect(attributes).not.toContain('domain');
      // The env key was used: hosted mode wrote no key file.
      expect(existsSync(join(hostedRunDir(), 'never.key'))).toBe(false);
    } finally {
      await request.dispose();
    }
  });
});
