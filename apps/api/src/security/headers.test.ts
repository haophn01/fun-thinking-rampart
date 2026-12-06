import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { InjectOptions, LightMyRequestResponse } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { BODY_LIMIT_BYTES } from '../app';
import { createHarness, type Harness, type HarnessOptions } from '../testing/harness';
import { ROUTE_MATRIX } from './route-matrix';
import { suiteTempDir } from '../testing/temp-dir';

const tempDir = suiteTempDir();

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

const WEB_CSP =
  "default-src 'self'; base-uri 'none'; connect-src 'self'; font-src 'self'; " +
  "form-action 'self'; frame-ancestors 'none'; img-src 'self'; object-src 'none'; " +
  "script-src 'self'; script-src-attr 'none'; style-src 'self'";
const HOSTED_WEB_CSP = `${WEB_CSP}; upgrade-insecure-requests`;
// Byte for byte what the api sent before this slice (helmet's join), so other pins still hold.
const API_CSP = "default-src 'none';base-uri 'none';form-action 'none';frame-ancestors 'none'";
const PERMISSIONS_POLICY = 'camera=(), geolocation=(), microphone=(), payment=(), usb=()';
const HSTS = 'max-age=31536000; includeSubDomains';

const harnesses: Harness[] = [];

/** A harness with stand-in web routes (P1 serves the real ones) and a route that throws. */
async function harness(options: HarnessOptions = {}): Promise<Harness> {
  const made = await createHarness({ logLevel: 'silent', ...options });
  harnesses.push(made);
  for (const url of ['/', '/assessment', '/apix', '/apix/page']) {
    made.app.get(url, (_request, reply) =>
      reply.type('text/html; charset=utf-8').send('<!doctype html><title>stand-in</title>'),
    );
  }
  made.app.get('/api/test/boom', () => {
    throw new Error('boom');
  });
  made.app.get('/test/boom', () => {
    throw new Error('boom');
  });
  return made;
}

afterEach(async () => {
  for (const made of harnesses.splice(0)) await made.close();
});

function csp(response: LightMyRequestResponse): unknown {
  return response.headers['content-security-policy'];
}

describe('security headers', () => {
  it('web paths get the strict web CSP', async () => {
    const { app } = await harness();
    for (const url of ['/', '/assessment', '/assessment?family=AC&req=AC.L2-3.1.20', '/nope']) {
      const response = await app.inject({ url });
      expect(csp(response), url).toBe(WEB_CSP);
      const value = String(csp(response));
      expect(value, url).not.toContain('unsafe-inline');
      expect(value, url).not.toContain('unsafe-eval');
      expect(value, url).not.toContain('data:');
      expect(value, url).not.toContain('nonce-');
    }
    // A web 500 keeps the web CSP too.
    const boom = await app.inject({ url: '/test/boom' });
    expect(boom.statusCode).toBe(500);
    expect(csp(boom)).toBe(WEB_CSP);
  });

  it('the CSP is chosen by path at its edges', async () => {
    const { app } = await harness();
    const apiPaths = [
      '/api',
      '/api/',
      '/api/health',
      '/api/health?x=1',
      '/api?next=/assessment',
      '/api/nope',
      '/api/test/boom',
    ];
    for (const url of apiPaths) {
      expect(csp(await app.inject({ url })), url).toBe(API_CSP);
    }
    const webPaths = ['/apix', '/apix/page', '/apix?x=/api/health', '/?/api', '/assessment?/api/'];
    for (const url of webPaths) {
      expect(csp(await app.inject({ url })), url).toBe(WEB_CSP);
    }
    // The same path asked twice keeps its choice (no state leaks between requests).
    expect(csp(await app.inject({ url: '/' }))).toBe(WEB_CSP);
    expect(csp(await app.inject({ url: '/api/health' }))).toBe(API_CSP);
    expect(csp(await app.inject({ url: '/' }))).toBe(WEB_CSP);
  });

  it('common headers on every response', async () => {
    const { app } = await harness();
    const cases: { name: string; status: number; request: InjectOptions }[] = [
      { name: 'api 200', status: 200, request: { url: '/api/health' } },
      { name: 'web 200', status: 200, request: { url: '/assessment' } },
      { name: 'api 404', status: 404, request: { url: '/api/nope' } },
      { name: 'web 404', status: 404, request: { url: '/nope.js' } },
      {
        name: '415',
        status: 415,
        request: {
          method: 'POST',
          url: '/api/session',
          headers: { 'content-type': 'text/plain' },
          payload: 'hello',
        },
      },
      { name: 'api 500', status: 500, request: { url: '/api/test/boom' } },
      { name: 'web 500', status: 500, request: { url: '/test/boom' } },
    ];
    for (const { name, status, request } of cases) {
      const response = await app.inject(request);
      expect(response.statusCode, name).toBe(status);
      expect(response.headers['x-content-type-options'], name).toBe('nosniff');
      expect(response.headers['x-frame-options'], name).toBe('DENY');
      expect(response.headers['referrer-policy'], name).toBe('no-referrer');
      expect(response.headers['permissions-policy'], name).toBe(PERMISSIONS_POLICY);
      expect(response.headers['cross-origin-opener-policy'], name).toBe('same-origin');
      expect(response.headers['cross-origin-resource-policy'], name).toBe('same-origin');
      expect(response.headers['x-powered-by'], name).toBeUndefined();
      expect(typeof csp(response), name).toBe('string');
    }
  });

  it('HSTS and upgrade only when hosted', async () => {
    const local = await harness();
    for (const url of ['/', '/api/health', '/api/nope']) {
      const response = await local.app.inject({ url });
      expect(response.headers['strict-transport-security'], url).toBeUndefined();
    }
    expect(String(csp(await local.app.inject({ url: '/' })))).not.toContain(
      'upgrade-insecure-requests',
    );

    const hosted = await harness({ env: { HOSTED: 'true' } });
    for (const url of ['/', '/assessment', '/api/health', '/api/nope', '/api/test/boom']) {
      const response = await hosted.app.inject({ url });
      expect(response.headers['strict-transport-security'], url).toBe(HSTS);
      expect(response.headers['permissions-policy'], url).toBe(PERMISSIONS_POLICY);
    }
    expect(csp(await hosted.app.inject({ url: '/' }))).toBe(HOSTED_WEB_CSP);
    expect(csp(await hosted.app.inject({ url: '/apix' }))).toBe(HOSTED_WEB_CSP);
    // The api CSP is the same hosted: it loads nothing, so there is nothing to upgrade.
    expect(csp(await hosted.app.inject({ url: '/api/health' }))).toBe(API_CSP);
  });
});

describe('every route and error answer carries the security headers', () => {
  let work = '';
  let webDist = '';
  let dataDir = '';

  beforeAll(() => {
    work = tempDir('headers');
    webDist = join(work, 'web');
    mkdirSync(join(webDist, 'assets'), { recursive: true });
    writeFileSync(join(webDist, 'index.html'), '<!doctype html><title>Rampart</title>');
    writeFileSync(join(webDist, 'assets', 'app-abc123.js'), 'console.log(1);');
    dataDir = join(work, 'data');
    mkdirSync(join(dataDir, 'config'), { recursive: true });
  });

  afterAll(() => {
    rmSync(work, { recursive: true, force: true });
  });

  function writeInstall(serverNames: string[]): void {
    writeFileSync(
      join(dataDir, 'config', 'install.json'),
      JSON.stringify({ schema: 1, dataDir, ports: { https: 443, app: 41080 }, serverNames }),
    );
  }

  /** The routes that end the admin's session go last, so every other one is reached signed in. */
  const ENDS_SESSION = ['POST /api/session/lock', 'DELETE /api/session'];
  const routeOrder = (key: string) => (ENDS_SESSION.includes(key) ? 1 : 0);

  it(
    'every route and error answer carries the security headers',
    { timeout: 120_000 },
    async () => {
      writeInstall(['SHOP-PC']);
      for (const mode of ['local', 'installed'] as const) {
        const installed = mode === 'installed';
        const h = await harness({
          env: {
            SERVE_WEB: 'true',
            WEB_DIST_PATH: webDist,
            RATE_LIMIT_MULTIPLIER: '1',
            ...(installed ? { INSTALLED: 'true', RAMPART_DATA_DIR: dataDir } : {}),
          },
        });
        // In installed mode pages answer through Caddy, which says so from 127.0.0.1.
        const caddy: Record<string, string> = installed ? { 'x-forwarded-proto': 'https' } : {};
        const statuses = new Set<number>();

        /** Every header the contract names, by path and mode, on one answer. */
        const check = (name: string, url: string, response: LightMyRequestResponse) => {
          const what = `${mode} ${name} (${String(response.statusCode)})`;
          statuses.add(response.statusCode);
          const api = url === '/api' || url.startsWith('/api/') || url.startsWith('/api?');
          expect(csp(response), what).toBe(api ? API_CSP : installed ? HOSTED_WEB_CSP : WEB_CSP);
          expect(response.headers['x-content-type-options'], what).toBe('nosniff');
          expect(response.headers['x-frame-options'], what).toBe('DENY');
          expect(response.headers['referrer-policy'], what).toBe('no-referrer');
          expect(response.headers['permissions-policy'], what).toBe(PERMISSIONS_POLICY);
          expect(response.headers['strict-transport-security'], what).toBe(
            installed ? HSTS : undefined,
          );
          expect(response.headers.server, what).toBeUndefined();
          expect(response.headers['x-powered-by'], what).toBeUndefined();
        };

        // Every route in the matrix with its sample request, signed out and as an admin.
        const keys = Object.keys(ROUTE_MATRIX).sort((a, b) => routeOrder(a) - routeOrder(b));
        const signedOut = h.client();
        const admin = await h.setupAdmin();
        for (const [who, client] of [
          ['signed out', signedOut],
          ['admin', admin],
        ] as const) {
          for (const key of keys) {
            const entry = ROUTE_MATRIX[key];
            if (entry === undefined) continue;
            const method = key.slice(0, key.indexOf(' ')) as Method;
            const { url, body, upload } = entry.sample;
            const response =
              upload === undefined
                ? await client.request(method, url, {
                    ...(body === undefined ? {} : { body }),
                    headers: caddy,
                  })
                : await client.upload(url, upload.bytes, upload.fileName, { headers: caddy });
            check(`${who} ${key}`, url, response);
          }
        }

        // A page, an asset, and each error answer.
        const send = (options: InjectOptions & { url: string }) =>
          h.app.inject({ ...options, headers: { ...caddy, ...options.headers } });
        const cases: { name: string; status: number; request: InjectOptions & { url: string } }[] =
          [
            { name: 'page', status: 200, request: { url: '/assessment?family=AC' } },
            { name: 'asset', status: 200, request: { url: '/assets/app-abc123.js' } },
            { name: 'api 404', status: 404, request: { url: '/api/nope' } },
            { name: 'web 404', status: 404, request: { url: '/nope.js' } },
            {
              name: '413',
              status: 413,
              request: {
                method: 'POST',
                url: '/api/session',
                headers: { 'content-type': 'application/json' },
                payload: JSON.stringify({ email: 'x'.repeat(BODY_LIMIT_BYTES), password: 'p' }),
              },
            },
            {
              name: '415',
              status: 415,
              request: {
                method: 'POST',
                url: '/api/session',
                headers: { 'content-type': 'text/plain' },
                payload: 'hello',
              },
            },
            { name: 'api 500', status: 500, request: { url: '/api/test/boom' } },
            { name: 'web 500', status: 500, request: { url: '/test/boom' } },
          ];
        for (const { name, status, request } of cases) {
          const response = await send(request);
          expect(response.statusCode, `${mode} ${name}`).toBe(status);
          check(name, request.url, response);
        }
        // 429: one computer's eleventh sign-in in a minute.
        let limited: LightMyRequestResponse | undefined;
        for (let i = 0; i < 11; i += 1) {
          limited = await send({
            method: 'POST',
            url: '/api/session',
            remoteAddress: '198.51.100.9',
            headers: { 'content-type': 'application/json' },
            payload: JSON.stringify({ email: 'nobody@example.com', password: 'not it' }),
          });
        }
        expect(limited?.statusCode, `${mode} 429`).toBe(429);
        if (limited !== undefined) check('429', '/api/session', limited);

        if (installed) {
          // The page over plain http is sent to the https address, and with no name to send it
          // to it is refused: both answers carry the headers too.
          const moved = await h.app.inject({ url: '/assessment' });
          expect(moved.statusCode).toBe(308);
          check('308', '/assessment', moved);
          writeInstall([]);
          const refused = await h.app.inject({ url: '/assessment' });
          expect(refused.statusCode).toBe(403);
          check('403', '/assessment', refused);
          writeInstall(['SHOP-PC']);
        }
        // Signed out and signed in, the matrix reached the guard and the handlers alike.
        for (const status of [200, 401, 404, 413, 415, 429, 500]) {
          expect(statuses.has(status), `${mode} answered ${String(status)}`).toBe(true);
        }
      }
    },
  );
});
