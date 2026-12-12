import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import postgres from 'postgres';
import { afterEach, expect, it } from 'vitest';
import { describePg, pgTestUrl } from '../src/testing/pg/env';
import { testDatabasePrefix, withDatabase } from '../src/testing/pg/scratch';
import { randomBytes } from 'node:crypto';
import { APP_ROLE_PRIVILEGES, provisionDatabase, type ProvisionOptions } from './pg/roles';
import { suiteTempDir } from '../src/testing/temp-dir';

const tempDir = suiteTempDir();

const apiRoot = join(import.meta.dirname, '..');
const adminUrl = (): string => pgTestUrl() ?? '';
const LEGACY_EVENTS = 3;

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function pool(url: string): postgres.Sql {
  const sql = postgres(url, { max: 1, onnotice: () => undefined });
  cleanups.push(() => sql.end({ timeout: 5 }));
  return sql;
}

/** A provisioned, empty install; returns its names and the owner's URL. */
async function provisioned(): Promise<{ options: ProvisionOptions; ownerUrl: string }> {
  const prefix = testDatabasePrefix();
  const options = {
    database: `${prefix}_mig`,
    owner: `${prefix}_owner`,
    ownerPassword: randomBytes(20).toString('hex'),
    app: `${prefix}_app`,
    appPassword: randomBytes(20).toString('hex'),
  };
  cleanups.push(async () => {
    const admin = postgres(adminUrl(), { max: 1, onnotice: () => undefined });
    try {
      await admin.unsafe(`DROP DATABASE IF EXISTS "${options.database}" WITH (FORCE)`);
      for (const role of [options.app, options.owner]) {
        await admin.unsafe(`DROP ROLE IF EXISTS "${role}"`);
      }
    } finally {
      await admin.end({ timeout: 5 });
    }
  });
  await provisionDatabase(adminUrl(), options);
  const ownerUrl = new URL(withDatabase(adminUrl(), options.database));
  ownerUrl.username = options.owner;
  ownerUrl.password = options.ownerPassword;
  return { options, ownerUrl: ownerUrl.toString() };
}

/** Runs `db:migrate` with `args` as the owner, from source, as the installer would. */
function migrate(args: string[], databaseUrl: string): { status: number | null; output: string } {
  const dir = tempDir('migrate-cli');
  cleanups.push(() => {
    rmSync(dir, { recursive: true, force: true });
    return Promise.resolve();
  });
  const result = spawnSync(process.execPath, ['--import', 'tsx', 'db/migrate.ts', ...args], {
    cwd: apiRoot,
    env: {
      PATH: process.env.PATH ?? '',
      SYSTEMROOT: process.env.SYSTEMROOT ?? '',
      DATABASE_URL: databaseUrl,
      STORAGE_PATH: join(dir, 'files'),
      SECRET_KEY_PATH: join(dir, 'rampart-secret.key'),
    },
    encoding: 'utf8',
    timeout: 100_000,
  });
  return {
    status: result.status,
    output: `${result.stdout}${result.stderr}${result.error ? String(result.error) : ''}`,
  };
}

/** The table rights `role` holds in `public` and `drizzle`, as `schema.table: rights`. */
async function rights(sql: postgres.Sql, role: string): Promise<Record<string, string[]>> {
  const rows = await sql<{ name: string; rights: string[] }[]>`
    select n.nspname || '.' || c.relname as name,
      array(select r.p from unnest(${['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']}::text[])
        with ordinality r(p, n) where has_table_privilege(${role}, c.oid, r.p) order by r.n) as rights
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where c.relkind in ('r', 'p') and n.nspname in ('public', 'drizzle') order by 1`;
  return Object.fromEntries(rows.map((row) => [row.name, row.rights]));
}

function matrix(): Record<string, string[]> {
  const order = ['SELECT', 'INSERT', 'UPDATE', 'DELETE'];
  return Object.fromEntries(
    Object.entries(APP_ROLE_PRIVILEGES)
      .flatMap(([schema, tables]) =>
        Object.entries(tables).map(([table, granted]): [string, string[]] => [
          `${schema}.${table}`,
          order.filter((right) => (granted as readonly string[]).includes(right)),
        ]),
      )
      .sort(([a], [b]) => (a < b ? -1 : 1)),
  );
}

describePg('the db:migrate command', () => {
  // Spawns tsx three times; Windows CI needs far more than vitest's 5 s.
  it('db:migrate --app-role grants after migrating', { timeout: 120_000 }, async () => {
    const { options, ownerUrl } = await provisioned();
    const admin = pool(withDatabase(adminUrl(), options.database));

    // An unknown flag exits 1 with the usage, and touches nothing.
    for (const args of [['--bogus'], ['--app-role'], ['--app-role', 'Not-A-Role']]) {
      const refused = migrate(args, ownerUrl);
      expect(refused.status, `${args.join(' ')}: ${refused.output}`).toBe(1);
      if (args[0] === '--bogus' || args.length === 1) {
        expect(refused.output).toContain('usage: db:migrate [--app-role <role>]');
      }
      expect(refused.output).not.toContain(options.ownerPassword);
      expect(
        await admin`select to_regclass('drizzle.__drizzle_migrations') is null as untouched`,
      ).toEqual([{ untouched: true }]);
    }

    // Without the flag: migrated, nothing granted.
    const plain = migrate([], ownerUrl);
    expect(plain.status, plain.output).toBe(0);
    expect(plain.output).toContain('migrations applied');
    expect(plain.output).not.toContain('app role granted');
    expect(Object.values(await rights(admin, options.app)).flat()).toEqual([]);

    // Events written before the chain: the next migrate chains them, then grants.
    const owner = pool(ownerUrl);
    for (let i = 0; i < LEGACY_EVENTS; i += 1) {
      await owner`insert into audit_event (at, action, entity_type, entity_id)
        values (${`2026-11-0${String(i + 1)}T00:00:00.000Z`}, 'x.y', 'x', ${`e${String(i)}`})`;
    }
    const granted = migrate(['--app-role', options.app], ownerUrl);
    expect(granted.status, granted.output).toBe(0);
    expect(granted.output).toContain(`"chained":${String(LEGACY_EVENTS)}`);
    const lines = granted.output
      .split(/\r?\n/)
      .filter((line) => line.startsWith('{'))
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    const order = lines.map((line) => line.msg);
    expect(order.indexOf('audit events chained'), granted.output).toBeGreaterThanOrEqual(0);
    expect(order.indexOf('app role granted'), granted.output).toBeGreaterThan(
      order.indexOf('migrations applied'),
    );
    expect(lines.find((line) => line.msg === 'app role granted')).toMatchObject({
      appRole: options.app,
    });
    expect(granted.output).not.toContain(options.ownerPassword);
    expect(await rights(admin, options.app)).toEqual(matrix());
    expect(await admin`select count(*)::int as n from audit_event where hash is null`).toEqual([
      { n: 0 },
    ]);

    // The grant can't go to the role running it.
    const self = migrate(['--app-role', options.owner], ownerUrl);
    expect(self.status, self.output).toBe(1);
    expect(self.output).toContain('is the role running the grant');
  });
});
