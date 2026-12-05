import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../config';
import { SESSION_COOKIE } from '../contract';
import { ADMIN, createHarness, type Harness, type HarnessOptions } from '../testing/harness';
import { API_CSP, HOSTED_WEB_CSP, WEB_CSP } from './headers';
import { servesOverHttps } from './mode';

// Installed mode: the app on 127.0.0.1 behind the bundled Caddy, which terminates HTTPS for the
// shop's network. So it serves as hosted mode does behind its proxy (the __Host- cookie, HSTS,
// the upgrading CSP, and X-Forwarded-For from 127.0.0.1 only), while its other rules are its own.

const HOSTED_COOKIE = '__Host-rampart_session';
const HSTS = 'max-age=31536000; includeSubDomains';

const harnesses: Harness[] = [];
let dataDir = '';
let webDist = '';

beforeAll(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'rampart-installed-'));
  // SERVE_WEB serves a built web app, so the test gets one with just an index.html.
  webDist = mkdtempSync(join(tmpdir(), 'rampart-installed-web-'));
  writeFileSync(join(webDist, 'index.html'), '<!doctype html><title>Rampart</title>');
});

afterAll(() => {
  rmSync(dataDir, { recursive: true, force: true });
  rmSync(webDist, { recursive: true, force: true });
});

afterEach(async () => {
  for (const made of harnesses.splice(0)) await made.close();
});

/** What the installer sets, over the harness's defaults, with `env` over that. */
function installedEnv(env: Record<string, string> = {}): Record<string, string> {
  return {
    INSTALLED: 'true',
    RAMPART_DATA_DIR: dataDir,
    SERVE_WEB: 'true',
    WEB_DIST_PATH: webDist,
    RATE_LIMIT_MULTIPLIER: '1',
    ...env,
  };
}

async function harness(options: HarnessOptions = {}): Promise<Harness> {
  const made = await createHarness(options);
  harnesses.push(made);
  return made;
}

interface SetCookie {
  name: string;
  value: string;
  /** Every attribute as sent, keyed by its lower-cased name. */
  attributes: Map<string, string>;
}

/** The response's one Set-Cookie line, parsed as a browser reads it. */
function onlyCookie(response: LightMyRequestResponse): SetCookie {
  const header = response.headers['set-cookie'];
  const lines = header === undefined ? [] : Array.isArray(header) ? header : [header];
  expect(lines).toHaveLength(1);
  const [pair = '', ...rest] = (lines[0] ?? '').split(';').map((part) => part.trim());
  const at = pair.indexOf('=');
  const attributes = new Map<string, string>();
  for (const part of rest) {
    const eq = part.indexOf('=');
    attributes.set(
      (eq === -1 ? part : part.slice(0, eq)).toLowerCase(),
      eq === -1 ? '' : part.slice(eq + 1),
    );
  }
  return { name: pair.slice(0, at), value: pair.slice(at + 1), attributes };
}

describe('installed mode serves as if behind HTTPS', () => {
  it('installed mode serves as if behind HTTPS', async () => {
    // The one rule: hosted or installed, and nothing else.
    const base = { DATABASE_URL: 'postgres://rampart@127.0.0.1/rampart' };
    expect(servesOverHttps(loadConfig(base))).toBe(false);
    expect(servesOverHttps(loadConfig({ ...base, HOSTED: 'true' }))).toBe(true);
    expect(servesOverHttps(loadConfig({ ...base, ...installedEnv() }))).toBe(true);
    expect(servesOverHttps(loadConfig({ ...base, INSTALLED: 'false' }))).toBe(false);

    const h = await harness({ env: installedEnv() });
    expect(h.config).toMatchObject({ installed: true, hosted: false, dataDir });

    // Setup sets the __Host- cookie: HttpOnly, Secure, SameSite=Strict, Path=/ and no Domain.
    const setup = await h.client().post('/api/setup', ADMIN);
    expect(setup.statusCode, setup.body).toBe(201);
    const cookie = onlyCookie(setup);
    expect(cookie.name).toBe(HOSTED_COOKIE);
    expect(cookie.value).not.toBe('');
    expect([...cookie.attributes.keys()].sort()).toEqual([
      'httponly',
      'max-age',
      'path',
      'samesite',
      'secure',
    ]);
    expect(cookie.attributes.get('samesite')).toBe('Strict');
    expect(cookie.attributes.get('path')).toBe('/');

    // Only that name is read: the local name gets nowhere.
    const token = cookie.value;
    const own = await h.app.inject({
      url: '/api/users',
      headers: { cookie: `${HOSTED_COOKIE}=${token}` },
    });
    // Signed in, with two-step setup still to do: the session was read.
    expect(own.statusCode).toBe(403);
    expect(own.json()).toMatchObject({ error: { code: 'mfa_required' } });
    const local = await h.app.inject({
      url: '/api/users',
      headers: { cookie: `${SESSION_COOKIE}=${token}` },
    });
    expect(local.statusCode).toBe(401);

    // Pages answer through Caddy, which says so from 127.0.0.1 with X-Forwarded-Proto; over
    // plain http they aren't served (security/https-only.test.ts has the redirect).
    const viaCaddy = (url: string) =>
      h.app.inject({ url, remoteAddress: '127.0.0.1', headers: { 'x-forwarded-proto': 'https' } });
    expect((await h.app.inject({ url: '/' })).statusCode).not.toBe(200);

    // HSTS on every response, the page, the api, a 404 and the web app's fallback alike.
    for (const url of ['/', '/assessment', '/api/health', '/api/nope']) {
      const response = await viaCaddy(url);
      expect(response.headers['strict-transport-security'], url).toBe(HSTS);
    }
    // The pages carry the hosted CSP, which upgrades any stray http; the api keeps its own.
    const page = await viaCaddy('/');
    expect(page.statusCode).toBe(200);
    expect(page.headers['content-security-policy']).toBe(HOSTED_WEB_CSP);
    const fallback = await viaCaddy('/assessment');
    expect(fallback.statusCode).toBe(200);
    expect(fallback.headers['content-security-policy']).toBe(HOSTED_WEB_CSP);
    expect((await h.app.inject({ url: '/api/health' })).headers['content-security-policy']).toBe(
      API_CSP,
    );

    // Sign-out clears it with the same attributes (an admin set up through the harness, MFA done).
    const admin = await (await harness({ env: installedEnv() })).setupAdmin();
    const out = await admin.delete('/api/session');
    expect(out.statusCode).toBe(204);
    const cleared = onlyCookie(out);
    expect(cleared.name).toBe(HOSTED_COOKIE);
    expect(cleared.value).toBe('');
    expect(cleared.attributes.has('secure')).toBe(true);
    expect(cleared.attributes.get('path')).toBe('/');
  });

  it('local mode is unchanged', async () => {
    const h = await harness({
      env: { SERVE_WEB: 'true', WEB_DIST_PATH: webDist, RATE_LIMIT_MULTIPLIER: '1' },
    });
    expect(h.config).toMatchObject({ installed: false, hosted: false, dataDir: null });
    const setup = await h.client().post('/api/setup', ADMIN);
    expect(setup.statusCode, setup.body).toBe(201);
    const cookie = onlyCookie(setup);
    expect(cookie.name).toBe(SESSION_COOKIE);
    expect(cookie.attributes.has('secure')).toBe(false);
    for (const url of ['/', '/api/health']) {
      expect(
        (await h.app.inject({ url })).headers['strict-transport-security'],
        url,
      ).toBeUndefined();
    }
    expect((await h.app.inject({ url: '/' })).headers['content-security-policy']).toBe(WEB_CSP);
  });
});

describe('rate limits count each client behind Caddy', () => {
  /** A sign-in for an account that doesn't exist: 401 when it gets through, 429 when limited. */
  function signIn(h: Harness, remoteAddress: string, forwarded?: string) {
    return h.app.inject({
      method: 'POST',
      url: '/api/session',
      remoteAddress,
      headers: {
        'content-type': 'application/json',
        ...(forwarded === undefined ? {} : { 'x-forwarded-for': forwarded }),
      },
      payload: JSON.stringify({ email: 'nobody@example.com', password: 'not the password' }),
    });
  }

  async function statuses(count: number, make: () => Promise<LightMyRequestResponse>) {
    const codes: number[] = [];
    for (let i = 0; i < count; i += 1) codes.push((await make()).statusCode);
    return codes;
  }

  it('rate limits count each client behind Caddy', async () => {
    const h = await harness({ env: installedEnv() });
    // Under /api, which answers on loopback whichever way it is reached.
    h.app.get('/api/test/ip', (request) => ({ ip: request.ip }));
    const ipOf = async (remoteAddress: string, forwarded?: string) => {
      const response = await h.app.inject({
        url: '/api/test/ip',
        remoteAddress,
        headers: forwarded === undefined ? {} : { 'x-forwarded-for': forwarded },
      });
      return (JSON.parse(response.body) as { ip: string }).ip;
    };

    // The client is the address Caddy saw, read only from Caddy on 127.0.0.1, and only the last
    // hop: Caddy appends the peer, so a header a shop PC sends itself can't hide it.
    expect(await ipOf('127.0.0.1', '192.168.1.20')).toBe('192.168.1.20');
    expect(await ipOf('127.0.0.1', '10.9.9.9, 192.168.1.21')).toBe('192.168.1.21');
    expect(await ipOf('127.0.0.1')).toBe('127.0.0.1');
    expect(await ipOf('192.168.1.30', '192.168.1.20')).toBe('192.168.1.30');
    expect(await ipOf('127.0.0.2', '192.168.1.20')).toBe('127.0.0.2');

    // Two shop PCs behind Caddy: one used up its 10 sign-ins, the other still signs in.
    const first = () => signIn(h, '127.0.0.1', '192.168.1.20');
    const second = () => signIn(h, '127.0.0.1', '192.168.1.21');
    expect(await statuses(10, first)).toEqual(Array.from({ length: 10 }, () => 401));
    expect((await first()).statusCode).toBe(429);
    expect((await second()).statusCode).toBe(401);
    // The first PC can't get out of its limit by sending its own header through Caddy.
    expect((await signIn(h, '127.0.0.1', '192.168.1.99, 192.168.1.20')).statusCode).toBe(429);
    // A forwarded header from anything but Caddy is ignored: that peer is the client.
    const direct = () => signIn(h, '192.168.1.40', '192.168.1.41');
    expect(await statuses(10, direct)).toEqual(Array.from({ length: 10 }, () => 401));
    expect((await direct()).statusCode).toBe(429);
    expect((await signIn(h, '127.0.0.1', '192.168.1.41')).statusCode).toBe(401);
  });
});
