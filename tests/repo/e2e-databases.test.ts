import { describe, expect, it } from 'vitest';
import { openPgDb } from '../../apps/api/db/pg/client.ts';
import { loadConfig } from '../../apps/api/src/config.ts';
import { assertSafeStartup, StartupCheckError } from '../../apps/api/src/security/startup.ts';
import { staleTestDatabases } from '../../apps/api/src/testing/pg/global-setup.ts';
import { setupE2eDatabases } from '../../e2e/global-setup.ts';
import { teardownE2eDatabases } from '../../e2e/global-teardown.ts';
import {
  E2E_DATABASE_URL_REQUIRED,
  E2E_NEEDS_TLS,
  E2E_SERVERS,
  e2eDatabase,
  e2eDatabaseUrl,
  hostedEnv,
  probeTls,
} from '../../e2e/helpers/databases.ts';

const ADMIN_URL = 'postgres://ram%40part:p%3Ass%2Fword@db.example.test:5433/rampart'; // gitleaks:allow
const NAME = /^rampart_t_(\d+)_[0-9a-f]{8}_s_e2e([a-z0-9]{1,13})$/;
// A fixed test key only, the same shape the hosted e2e server uses.
const HOSTED_KEY = '0f1e2d3c4b5a69788796a5b4c3d2e1f0'.repeat(2); // gitleaks:allow
const NO_FIPS = { fipsEnabled: () => false };

const testUrl = process.env.TEST_DATABASE_URL ?? '';
// CI's e2e job promises a TLS server with TEST_DATABASE_TLS=true, and a test below holds it to
// that. Which branch runs is decided by asking the server, not by the flag: a flag that disagrees
// with the server would run the wrong branch, and the "without TLS" setup would then leave its
// four databases behind (decisions.md 2026-11-28).
const tlsPromised = process.env.TEST_DATABASE_TLS === 'true';
const tlsServer =
  testUrl === ''
    ? false
    : await probeTls(testUrl).then(
        () => true,
        () => false,
      );

/** The e2e databases on the test server, by name. */
async function e2eNames(url: string): Promise<string[]> {
  const handle = openPgDb(url, { max: 1 });
  try {
    const rows = await handle.sql<{ datname: string }[]>`
      select datname from pg_database where datname like 'rampart\_t\_%\_s\_e2e%'`;
    return rows.map((row) => row.datname);
  } finally {
    await handle.close();
  }
}

describe('e2e databases follow the scratch naming', () => {
  it('names rampart_t_<epoch>_<8 hex>_s_e2e<name>, from now', () => {
    const now = new Date('2026-11-28T12:00:00Z');
    const database = e2eDatabase('auth', { adminUrl: ADMIN_URL, now });
    const match = NAME.exec(database.name);
    expect(match, database.name).not.toBeNull();
    expect(match?.[1]).toBe(String(Math.floor(now.getTime() / 1000)));
    expect(match?.[2]).toBe('auth');
    // Postgres cuts identifiers at 63 bytes; the longest name stays well inside.
    expect(e2eDatabase('a'.repeat(13), { adminUrl: ADMIN_URL }).name.length).toBeLessThan(64);
    // Two runs never share a database.
    expect(e2eDatabase('auth', { adminUrl: ADMIN_URL, now }).name).not.toBe(database.name);
  });

  it('takes a name of 1 to 13 of [a-z0-9]', () => {
    expect(() => e2eDatabase('a'.repeat(13), { adminUrl: ADMIN_URL })).not.toThrow();
    for (const bad of ['', 'a'.repeat(14), 'Auth', 'au-th', 'au_th', 'au th', 'au"th']) {
      expect(() => e2eDatabase(bad, { adminUrl: ADMIN_URL }), bad).toThrow(/\[a-z0-9\]\{1,13\}/);
    }
  });

  it('H1 cleanup drops a leftover after 6 h', () => {
    const now = new Date('2026-11-28T12:00:00Z');
    const { name } = e2eDatabase('look', { adminUrl: ADMIN_URL, now });
    expect(staleTestDatabases([name], new Date(now.getTime() + 5 * 3600_000))).toEqual([]);
    expect(staleTestDatabases([name], new Date(now.getTime() + 7 * 3600_000))).toEqual([name]);
  });

  it('keeps the credentials, host, port and query; only the path changes', () => {
    const database = e2eDatabase('web', {
      adminUrl: `${ADMIN_URL}?application_name=e2e`,
    });
    const url = new URL(database.url);
    const admin = new URL(ADMIN_URL);
    expect(url.protocol).toBe('postgres:');
    expect(url.username).toBe(admin.username);
    expect(url.password).toBe(admin.password);
    expect(url.host).toBe('db.example.test:5433');
    expect(url.pathname).toBe(`/${database.name}`);
    expect(url.searchParams.get('application_name')).toBe('e2e');
    expect(url.searchParams.has('sslmode')).toBe(false);
  });

  it('tls sets sslmode=require, replacing any other sslmode', () => {
    for (const query of ['', '?sslmode=disable', '?sslmode=prefer&sslmode=allow', '?a=1']) {
      const { url } = e2eDatabase('hosted', { adminUrl: ADMIN_URL + query, tls: true });
      const parsed = new URL(url);
      expect(parsed.searchParams.getAll('sslmode'), query).toEqual(['require']);
      expect(parsed.password).toBe(new URL(ADMIN_URL).password);
    }
    // Without tls the admin URL's sslmode stays as written.
    const plain = e2eDatabase('web', { adminUrl: `${ADMIN_URL}?sslmode=disable` });
    expect(new URL(plain.url).searchParams.getAll('sslmode')).toEqual(['disable']);
  });

  it('every e2e server has its database, and only hosted uses TLS', () => {
    expect(E2E_SERVERS).toEqual({
      web: { tls: false },
      auth: { tls: false },
      look: { tls: false },
      hosted: { tls: true },
    });
    expect(e2eDatabaseUrl('auth', { E2E_DATABASE_URL_AUTH: 'postgres://h/x' })).toBe(
      'postgres://h/x',
    );
    // A spec that runs without the global setup says so, rather than starting on no database.
    expect(() => e2eDatabaseUrl('auth', {})).toThrow(/E2E_DATABASE_URL_AUTH.*global setup/);
  });
});

describe('the hosted e2e env passes the hosted startup rules', () => {
  const hostedServer = (databaseUrl: string) => ({
    HOSTED: 'true',
    SERVE_WEB: 'true',
    RATE_LIMIT_MULTIPLIER: '1',
    LOG_LEVEL: 'warn',
    RAMPART_SECRET_KEY: HOSTED_KEY,
    ...hostedEnv(databaseUrl),
  });

  it('passes loadConfig and assertSafeStartup', () => {
    const { url } = e2eDatabase('hosted', { adminUrl: ADMIN_URL, tls: true });
    const config = loadConfig(hostedServer(url));
    expect(config.hosted).toBe(true);
    expect(config.databaseUrl).toBe(url);
    expect(config.s3).toEqual({
      endpoint: 'https://s3.rampart-e2e.invalid',
      bucket: 'rampart',
      accessKeyId: 'e2e-placeholder',
      secretAccessKey: 'e2e-placeholder-secret', // gitleaks:allow
      region: 'auto',
    });
    expect(() => {
      assertSafeStartup(config, NO_FIPS);
    }).not.toThrow();
  });

  it('carries the contract S3 placeholders and a TLS database URL', () => {
    const env = hostedEnv(`${ADMIN_URL}?sslmode=disable`);
    expect(env).toEqual({
      DATABASE_URL: expect.any(String) as string,
      S3_ENDPOINT: 'https://s3.rampart-e2e.invalid',
      S3_BUCKET: 'rampart',
      S3_ACCESS_KEY_ID: 'e2e-placeholder',
      S3_SECRET_ACCESS_KEY: 'e2e-placeholder-secret', // gitleaks:allow
    });
    // Whatever URL it is given, the hosted server gets sslmode=require.
    expect(new URL(env.DATABASE_URL).searchParams.getAll('sslmode')).toEqual(['require']);
  });

  it('without sslmode, hosted-database-tls fires', () => {
    const { url } = e2eDatabase('hosted', { adminUrl: ADMIN_URL });
    const config = loadConfig({ ...hostedServer(url), DATABASE_URL: url });
    let thrown: unknown;
    try {
      assertSafeStartup(config, NO_FIPS);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(StartupCheckError);
    expect((thrown as StartupCheckError).rules).toEqual(['hosted-database-tls']);
  });
});

describe('e2e needs TEST_DATABASE_URL with TLS', () => {
  it('the global setup without TEST_DATABASE_URL throws, naming it', async () => {
    expect(E2E_DATABASE_URL_REQUIRED).toMatch(/^TEST_DATABASE_URL is not set/);
    for (const env of [{}, { TEST_DATABASE_URL: '' }]) {
      const given: NodeJS.ProcessEnv = { ...env };
      await expect(setupE2eDatabases(given, () => undefined)).rejects.toThrow(
        E2E_DATABASE_URL_REQUIRED,
      );
      // Nothing is recorded for the servers or the teardown.
      expect(Object.keys(given).filter((key) => key.startsWith('E2E_'))).toEqual([]);
    }
  });

  it('the teardown with nothing recorded does nothing', async () => {
    await expect(teardownE2eDatabases({})).resolves.toBeUndefined();
  });

  it('the TLS message is the contract one', () => {
    expect(E2E_NEEDS_TLS).toBe(
      'pnpm e2e needs a Postgres with TLS at TEST_DATABASE_URL (the hosted check uses sslmode=require)',
    );
  });

  describe.skipIf(testUrl === '')('on the test Postgres', () => {
    it.runIf(tlsPromised)('TEST_DATABASE_TLS=true promises a TLS server', () => {
      expect(tlsServer).toBe(true);
    });

    it.runIf(tlsServer)('probeTls resolves on a TLS server', { timeout: 30_000 }, async () => {
      await expect(probeTls(testUrl)).resolves.toBeUndefined();
    });

    it.runIf(!tlsServer)('probeTls rejects without TLS', { timeout: 30_000 }, async () => {
      await expect(probeTls(testUrl)).rejects.toThrow(E2E_NEEDS_TLS);
      // The reason never carries the password.
      const password = new URL(testUrl).password;
      const error = await probeTls(testUrl).catch((caught: unknown) => caught);
      if (password !== '') expect(String(error)).not.toContain(password);
    });

    it.runIf(!tlsServer)(
      'the global setup without TLS throws and makes no database',
      { timeout: 30_000 },
      async () => {
        const before = await e2eNames(testUrl);
        const env: NodeJS.ProcessEnv = { TEST_DATABASE_URL: testUrl };
        await expect(setupE2eDatabases(env, () => undefined)).rejects.toThrow(E2E_NEEDS_TLS);
        expect(env.E2E_DATABASES).toBeUndefined();
        expect(await e2eNames(testUrl)).toEqual(before);
      },
    );

    it.runIf(tlsServer)(
      'the global setup makes one database per server, and the teardown drops them all',
      { timeout: 60_000 },
      async () => {
        const env: NodeJS.ProcessEnv = { TEST_DATABASE_URL: testUrl };
        const logged: string[] = [];
        await setupE2eDatabases(env, (line) => logged.push(line));
        expect(logged.join('\n')).toMatch(/TLS probe passed/);
        const created = JSON.parse(env.E2E_DATABASES ?? '[]') as string[];
        expect(created).toHaveLength(4);
        try {
          for (const [server, { tls }] of Object.entries(E2E_SERVERS)) {
            const url = new URL(e2eDatabaseUrl(server, env));
            const name = url.pathname.slice(1);
            expect(created).toContain(name);
            expect(NAME.exec(name)?.[2]).toBe(server);
            // A tls server gets exactly sslmode=require; the others keep the admin URL's own sslmode
            // (a Neon URL, say, already carries one).
            expect(url.searchParams.getAll('sslmode')).toEqual(
              tls ? ['require'] : new URL(testUrl).searchParams.getAll('sslmode'),
            );
          }
          expect((await e2eNames(testUrl)).filter((name) => created.includes(name))).toEqual(
            expect.arrayContaining(created),
          );
          // The hosted server reaches its own database over TLS.
          await expect(probeTls(e2eDatabaseUrl('hosted', env))).resolves.toBeUndefined();

          // Every Playwright worker loads the config again: the second call makes nothing new.
          await setupE2eDatabases(env, () => undefined);
          expect(JSON.parse(env.E2E_DATABASES ?? '[]')).toEqual(created);
        } finally {
          await teardownE2eDatabases(env);
        }
        const left = await e2eNames(testUrl);
        expect(left.filter((name) => created.includes(name))).toEqual([]);
        // A second teardown is a no-op.
        await expect(teardownE2eDatabases(env)).resolves.toBeUndefined();
      },
    );
  });
});
