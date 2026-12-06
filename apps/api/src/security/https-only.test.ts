import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { InjectOptions, LightMyRequestResponse } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { readInstallInfo } from '../ops/install-file';
import { createHarness, type Harness, type HarnessOptions } from '../testing/harness';
import { httpsPageAddress } from './https-only';
import { suiteTempDir } from '../testing/temp-dir';

const tempDir = suiteTempDir();

// Installed mode: pages answer only through Caddy, which terminates HTTPS on this computer and
// tells the app so with X-Forwarded-Proto from 127.0.0.1. A page asked for any other way gets a
// 308 to the https address Setup gives the shop; /api on loopback answers as before, because
// Setup, the restore task and health checks use it. Local and hosted mode are unchanged.

const PAGE = '<!doctype html><title>Rampart</title>';
/** Caddy's own address: the only peer the app believes about X-Forwarded-Proto. */
const CADDY = '127.0.0.1';
const THROUGH_CADDY = { 'x-forwarded-proto': 'https' };

const harnesses: Harness[] = [];
let work = '';
let dataDir = '';
let webDist = '';

beforeAll(() => {
  work = tempDir('https-only');
  webDist = join(work, 'web');
  mkdirSync(join(webDist, 'assets'), { recursive: true });
  writeFileSync(join(webDist, 'index.html'), PAGE);
  writeFileSync(join(webDist, 'assets', 'app-abc123.js'), 'console.log(1);');
});

beforeEach(() => {
  dataDir = tempDir('https-only-data', work);
});

afterAll(() => {
  rmSync(work, { recursive: true, force: true });
});

afterEach(async () => {
  for (const made of harnesses.splice(0)) await made.close();
});

/** Writes install.json as Setup does, with `fields` over the shop's names and ports. */
function writeInstall(fields: Record<string, unknown> = {}): void {
  mkdirSync(join(dataDir, 'config'), { recursive: true });
  writeFileSync(
    join(dataDir, 'config', 'install.json'),
    JSON.stringify({
      schema: 1,
      dataDir,
      ports: { https: 8443, app: 41080, postgres: 41180 },
      serverNames: ['SHOP-PC', 'shop-pc.local', '192.168.1.20'],
      ...fields,
    }),
  );
}

async function harness(env: Record<string, string>, options: HarnessOptions = {}) {
  const made = await createHarness({
    logLevel: 'silent',
    ...options,
    env: { SERVE_WEB: 'true', WEB_DIST_PATH: webDist, ...env },
  });
  harnesses.push(made);
  return made;
}

const installed = () =>
  harness({ INSTALLED: 'true', RAMPART_DATA_DIR: dataDir, RATE_LIMIT_MULTIPLIER: '1' });

function send(
  h: Harness,
  url: string,
  options: Omit<InjectOptions, 'url'> = {},
): Promise<LightMyRequestResponse> {
  return h.app.inject({ method: 'GET', remoteAddress: CADDY, ...options, url });
}

function errorCode(response: LightMyRequestResponse): unknown {
  return response.json<{ error?: { code?: unknown } }>().error?.code;
}

describe('installed pages answer only through Caddy', () => {
  it('installed pages answer only through Caddy', async () => {
    writeInstall();
    const h = await installed();

    // Every page path over plain http, GET or HEAD, is sent to the https address with its path
    // and query kept: the page, the SPA fallback, an asset, a missing file, and a path that only
    // starts like /api.
    for (const url of [
      '/',
      '/assessment',
      '/assessment?family=AC&req=AC.L2-3.1.20',
      '/ssp?tab=boundary&x=%2Fapi%2F',
      '/assets/app-abc123.js',
      '/nope.js',
      '/apix?next=/api/health',
    ]) {
      for (const method of ['GET', 'HEAD'] as const) {
        const response = await send(h, url, { method });
        expect(response.statusCode, `${method} ${url}`).toBe(308);
        expect(response.headers.location, `${method} ${url}`).toBe(`https://SHOP-PC:8443${url}`);
        expect(response.body, `${method} ${url}`).not.toContain('Rampart</title>');
      }
    }
    // Any other method is sent on too (308 keeps it), never served.
    const posted = await send(h, '/assessment', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      payload: '{}',
    });
    expect(posted.statusCode).toBe(308);
    expect(posted.headers.location).toBe('https://SHOP-PC:8443/assessment');

    // Through Caddy the pages are served.
    for (const method of ['GET', 'HEAD'] as const) {
      const page = await send(h, '/assessment?family=AC', { method, headers: THROUGH_CADDY });
      expect(page.statusCode, method).toBe(200);
      expect(page.headers.location, method).toBeUndefined();
    }
    expect((await send(h, '/', { headers: THROUGH_CADDY })).body).toBe(PAGE);
    const asset = await send(h, '/assets/app-abc123.js', { headers: THROUGH_CADDY });
    expect(asset.statusCode).toBe(200);
    expect(asset.body).toBe('console.log(1);');
    // A missing file through Caddy is the usual 404, not a redirect.
    expect((await send(h, '/nope.js', { headers: THROUGH_CADDY })).statusCode).toBe(404);

    // Only Caddy is believed: the same header from another computer, or Caddy saying http, is
    // still sent to the https address.
    for (const [remoteAddress, proto] of [
      ['203.0.113.7', 'https'],
      ['192.168.1.30', 'https'],
      ['127.0.0.2', 'https'],
      [CADDY, 'http'],
      [CADDY, 'https, http'],
      [CADDY, 'HTTPS'],
      [CADDY, ''],
    ] as const) {
      const response = await send(h, '/assessment', {
        remoteAddress,
        headers: { 'x-forwarded-proto': proto },
      });
      expect(response.statusCode, `${remoteAddress} ${proto}`).toBe(308);
      expect(response.headers.location).toBe('https://SHOP-PC:8443/assessment');
    }

    // install.json is read when a page needs the address, so Setup's next run counts at once:
    // port 443 leaves the port out, and the first name Setup recorded that is still valid leads.
    writeInstall({ ports: { https: 443 }, serverNames: ['127.0.0.1', 'shop-pc.local'] });
    const moved = await send(h, '/assessment?x=1');
    expect(moved.statusCode).toBe(308);
    expect(moved.headers.location).toBe('https://shop-pc.local/assessment?x=1');

    // No name to send it to: 403 forbidden, through no address of anyone's choosing.
    for (const fields of [
      { serverNames: [] },
      { serverNames: ['127.0.0.1', 'bad name'] },
      { serverNames: undefined },
      { ports: {} },
      { ports: { https: 70000 } },
      { dataDir: join(work, 'another') },
      { schema: 2 },
    ]) {
      writeInstall(fields);
      const refused = await send(h, '/assessment?x=1');
      expect(refused.statusCode, JSON.stringify(fields)).toBe(403);
      expect(errorCode(refused), JSON.stringify(fields)).toBe('forbidden');
      expect(refused.headers.location).toBeUndefined();
      // Through Caddy the page still answers: the rule is only about plain http.
      const page = await send(h, '/assessment', { headers: THROUGH_CADDY });
      expect(page.statusCode, JSON.stringify(fields)).toBe(200);
    }
    rmSync(join(dataDir, 'config', 'install.json'));
    const missing = await send(h, '/');
    expect(missing.statusCode).toBe(403);
    expect(errorCode(missing)).toBe('forbidden');
  });

  it('the https address is built only from install.json and the path', () => {
    writeInstall();
    const read = readInstallInfo(dataDir);
    expect(httpsPageAddress(read, '/')).toBe('https://SHOP-PC:8443/');
    // An empty query is kept as sent (inject drops it, so it is checked here).
    expect(httpsPageAddress(read, '/?')).toBe('https://SHOP-PC:8443/?');
    expect(httpsPageAddress(read, '/a/b?c=d&e=/f')).toBe('https://SHOP-PC:8443/a/b?c=d&e=/f');
    // A request line in absolute form names a host: only the address's own host is used.
    expect(httpsPageAddress(read, 'http://evil.example/x')).toBe('https://SHOP-PC:8443/');
    expect(httpsPageAddress(read, '*')).toBe('https://SHOP-PC:8443/');
    expect(httpsPageAddress(read, '')).toBe('https://SHOP-PC:8443/');
    // A path that starts with two slashes stays a path under the address's host.
    expect(new URL(httpsPageAddress(read, '//evil.example/x') ?? '').host).toBe('shop-pc:8443');
    // The longest name Setup records (253 characters) on port 443.
    const long = `${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(61)}`;
    expect(long).toHaveLength(253);
    writeInstall({ serverNames: [long], ports: { https: 443 } });
    expect(httpsPageAddress(readInstallInfo(dataDir), '/x')).toBe(`https://${long}/x`);
    expect(httpsPageAddress({ ok: false, problem: 'is missing' }, '/')).toBeNull();
  });
});

describe('the api and health still answer on loopback', () => {
  it('the api and health still answer on loopback', async () => {
    writeInstall();
    const h = await installed();
    // Plain http on loopback, as Setup, the restore task and the health checks reach it.
    const health = await send(h, '/api/health');
    expect(health.statusCode).toBe(200);
    expect(health.json()).toEqual({ status: 'ok', db: 'ok' });
    expect((await send(h, '/api/health?fresh=1', { method: 'HEAD' })).statusCode).toBe(200);
    for (const url of ['/api', '/api/', '/api/nope', '/api/nope?x=/assessment']) {
      const response = await send(h, url);
      expect(response.statusCode, url).toBe(404);
      expect(errorCode(response), url).toBe('not_found');
      expect(response.headers.location, url).toBeUndefined();
    }
    // The signed-out session read answers as it always has.
    expect((await send(h, '/api/session')).statusCode).toBe(200);
    // First-run setup, sign-in and an admin read over plain http still work.
    const admin = await h.setupAdmin();
    expect((await admin.get('/api/users')).statusCode).toBe(200);

    // With no names in install.json the api still answers: only pages are refused.
    writeInstall({ serverNames: [] });
    expect((await send(h, '/api/health')).statusCode).toBe(200);
    expect((await admin.get('/api/users')).statusCode).toBe(200);
    expect((await send(h, '/')).statusCode).toBe(403);
  });
});

describe('local and hosted pages are unchanged', () => {
  it('local and hosted pages are unchanged', async () => {
    // install.json is there, as it might be beside a local run: only installed mode reads it.
    writeInstall();
    const local = await harness({});
    const hosted = await harness({ HOSTED: 'true' });
    for (const h of [local, hosted]) {
      const mode = h.config.hosted ? 'hosted' : 'local';
      for (const url of ['/', '/assessment?family=AC', '/apix']) {
        for (const method of ['GET', 'HEAD'] as const) {
          const response = await send(h, url, { method, remoteAddress: '203.0.113.7' });
          expect(response.statusCode, `${mode} ${method} ${url}`).toBe(200);
          expect(response.headers.location, `${mode} ${url}`).toBeUndefined();
        }
      }
      expect((await send(h, '/')).body).toBe(PAGE);
      expect((await send(h, '/assets/app-abc123.js')).statusCode).toBe(200);
      expect((await send(h, '/nope.js')).statusCode).toBe(404);
      expect((await send(h, '/api/health')).statusCode).toBe(200);
    }
  });
});
