import postgres from 'postgres';
import { afterEach, describe, expect, it, vi } from 'vitest';
import setup from './global-setup';
import {
  PG_REQUIRED_IN_CI,
  TEST_DATABASE_URL_REQUIRED,
  checkPgServer,
  checkPgTestEnv,
  describePg,
  describePgFor,
  pgTestUrl,
  requireTestDatabaseUrl,
} from './env';
import { leaseDatabase } from './databases';
import { createHarness } from '../harness';
import { createScratchDatabase, scratchDatabaseName, withDatabase } from './scratch';

afterEach(() => {
  vi.unstubAllEnvs();
});

// Probe suites: each records whether its test ran, so the gating is checked by behaviour.
const ran = { unset: false, empty: false, set: false, current: false };
describePgFor({})('probe: TEST_DATABASE_URL unset', () => {
  it('is skipped', () => {
    ran.unset = true;
  });
});
describePgFor({ TEST_DATABASE_URL: '' })('probe: TEST_DATABASE_URL empty', () => {
  it('is skipped', () => {
    ran.empty = true;
  });
});
describePgFor({ TEST_DATABASE_URL: 'postgres://a@h:1/d' })('probe: TEST_DATABASE_URL set', () => {
  it('runs', () => {
    ran.set = true;
  });
});
describePg('probe: this run', () => {
  it('runs only with TEST_DATABASE_URL', () => {
    ran.current = true;
  });
});

describe('Postgres tests skip locally and are required in CI', () => {
  it('reads TEST_DATABASE_URL, treating unset and empty as null', () => {
    expect(pgTestUrl({})).toBeNull();
    expect(pgTestUrl({ TEST_DATABASE_URL: '' })).toBeNull();
    expect(pgTestUrl({ TEST_DATABASE_URL: 'postgres://a@h:1/d' })).toBe('postgres://a@h:1/d');
  });

  it('skips the Postgres suites when there is no URL', () => {
    // The probe suites above ran (or were skipped) before this test.
    expect(ran).toEqual({ unset: false, empty: false, set: true, current: pgTestUrl() !== null });
  });

  it('fails in CI without a URL and passes locally', () => {
    expect(() => checkPgTestEnv({ CI: 'true' })).toThrow(new Error(PG_REQUIRED_IN_CI));
    expect(() => checkPgTestEnv({ CI: 'true', TEST_DATABASE_URL: '' })).toThrow(
      new Error(PG_REQUIRED_IN_CI),
    );
    expect(PG_REQUIRED_IN_CI).toBe('TEST_DATABASE_URL is not set; CI must run the Postgres tests');
    expect(checkPgTestEnv({})).toBeNull();
    expect(checkPgTestEnv({ CI: 'false' })).toBeNull();
    expect(checkPgTestEnv({ CI: 'true', TEST_DATABASE_URL: 'postgres://a@h:1/d' })).toBe(
      'postgres://a@h:1/d',
    );
  });

  it('the global setup itself throws in CI without a URL, and passes locally', async () => {
    vi.stubEnv('TEST_DATABASE_URL', '');
    vi.stubEnv('CI', 'true');
    await expect(setup()).rejects.toThrow(PG_REQUIRED_IN_CI);
    vi.stubEnv('CI', '');
    await expect(setup()).resolves.toBeUndefined();
  });

  it(
    'an unreachable server fails the setup by name, without the password',
    { timeout: 30_000 },
    async () => {
      // nosemgrep: generic.secrets.security.detected-generic-secret — fake password of a closed port
      const url = 'postgres://rampart:s3cr3t-pw@127.0.0.1:5449/rampart';
      const error: unknown = await checkPgServer(url).then(
        () => null,
        (caught: unknown) => caught,
      );
      expect(error).toBeInstanceOf(Error);
      const message = (error as Error).message;
      expect(message).toMatch(/^cannot connect to TEST_DATABASE_URL/);
      expect(message).not.toContain('s3cr3t-pw');
      expect(String((error as Error).stack)).not.toContain('s3cr3t-pw');
    },
  );
});

const adminUrl = pgTestUrl();

describe('scratch databases', () => {
  it('names scratch databases rampart_t_<epoch>_<hex>_s_<label>', () => {
    const name = scratchDatabaseName('abc123', new Date('2026-11-28T00:00:00.000Z'));
    expect(name).toMatch(/^rampart_t_1795824000_[0-9a-f]{8}_s_abc123$/);
    expect(scratchDatabaseName('abc123')).not.toBe(scratchDatabaseName('abc123'));
  });

  it('changes only the path of the admin URL, keeping credentials and query', () => {
    // nosemgrep: generic.secrets.security.detected-generic-secret — fake credentials, no server
    const admin = 'postgres://ra%40mp:p%2Fw%3Ad@db.example:6543/postgres?sslmode=require&x=1';
    expect(withDatabase(admin, 'rampart_t_1_aaaaaaaa_s_a')).toBe(
      'postgres://ra%40mp:p%2Fw%3Ad@db.example:6543/rampart_t_1_aaaaaaaa_s_a?sslmode=require&x=1',
    );
    expect(withDatabase('postgresql://u@h/d', 'n')).toBe('postgresql://u@h/n');
  });

  it('refuses a bad label before connecting', async () => {
    const closed = 'postgres://u@127.0.0.1:5449/postgres';
    for (const label of ['', 'A', 'a_b', 'a-b', 'x'.repeat(17), 'é']) {
      await expect(createScratchDatabase(closed, label), JSON.stringify(label)).rejects.toThrow(
        'scratch database label must match [a-z0-9]{1,16}',
      );
    }
  });

  it.skipIf(adminUrl === null)(
    'creates an empty database at the returned URL, and drop() twice resolves',
    { timeout: 60_000 },
    async () => {
      const admin = `${adminUrl ?? ''}${(adminUrl ?? '').includes('?') ? '&' : '?'}sslmode=disable`;
      const scratch = await createScratchDatabase(admin, 'envtest');
      expect(scratch.name).toMatch(/^rampart_t_\d+_[0-9a-f]{8}_s_envtest$/);
      expect(scratch.url).toBe(withDatabase(admin, scratch.name));
      const sql = postgres(scratch.url, { max: 1, onnotice: () => undefined });
      try {
        const [row] = await sql<
          { db: string; tables: number }[]
        >`select current_database() as db, (select count(*)::int from pg_tables where schemaname = 'public') as tables`;
        expect(row).toEqual({ db: scratch.name, tables: 0 });
      } finally {
        await sql.end();
      }
      await scratch.drop();
      await scratch.drop();
      const check = postgres(adminUrl ?? '', { max: 1, onnotice: () => undefined });
      try {
        const rows = await check`select 1 from pg_database where datname = ${scratch.name}`;
        expect(rows).toHaveLength(0);
      } finally {
        await check.end();
      }
    },
  );
});

describe('the global setup checks the server', () => {
  it.skipIf(adminUrl === null)(
    'refuses a role that can neither create databases nor is a superuser',
    { timeout: 60_000 },
    async () => {
      const admin = adminUrl ?? '';
      await expect(checkPgServer(admin)).resolves.toBeUndefined();
      const role = `rampart_t_role_${String(Date.now())}`;
      // nosemgrep: generic.secrets.security.detected-generic-secret — throwaway role in a test database
      const password = 'role-pw-not-secret';
      const sql = postgres(admin, { max: 1, onnotice: () => undefined });
      try {
        await sql.unsafe(`CREATE ROLE ${role} LOGIN NOSUPERUSER NOCREATEDB PASSWORD '${password}'`);
        const url = new URL(admin);
        url.username = role;
        url.password = password;
        const error: unknown = await checkPgServer(url.toString()).then(
          () => null,
          (caught: unknown) => caught,
        );
        expect(error).toBeInstanceOf(Error);
        const message = (error as Error).message;
        expect(message).toBe(
          'the TEST_DATABASE_URL role needs SUPERUSER or CREATEDB to make test databases',
        );
        expect(message).not.toContain(password);
      } finally {
        await sql.unsafe(`DROP ROLE IF EXISTS ${role}`);
        await sql.end();
      }
    },
  );
});

describe('the api suites need Postgres', () => {
  it('the api suites need TEST_DATABASE_URL', async () => {
    const message =
      'TEST_DATABASE_URL is not set: the api tests need Postgres (see the Smoke recipe)';
    expect(TEST_DATABASE_URL_REQUIRED).toBe(message);
    expect(() => requireTestDatabaseUrl({})).toThrow(message);
    expect(() => requireTestDatabaseUrl({ TEST_DATABASE_URL: '' })).toThrow(message);
    expect(requireTestDatabaseUrl({ TEST_DATABASE_URL: 'postgres://a@h:1/d' })).toBe(
      'postgres://a@h:1/d',
    );

    // A lease, and so every harness, refuses with the same message before connecting.
    vi.stubEnv('TEST_DATABASE_URL', '');
    await expect(leaseDatabase()).rejects.toThrow(message);
    await expect(createHarness()).rejects.toThrow(message);
  });
});
