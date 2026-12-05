import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';
import { afterEach, expect, it } from 'vitest';
import { describePg, pgTestUrl } from '../../src/testing/pg/env';
import { testDatabasePrefix, withDatabase } from '../../src/testing/pg/scratch';
import { openPgDb, type PgHandle } from './client';
import { runPgMigrations } from './migrate';
import {
  APP_ROLE_PRIVILEGES,
  RoleSetupError,
  checkAppRole,
  checkBackupRole,
  ensureBackupRole,
  grantAppRole,
  provisionDatabase,
  readSchemaLevel,
  type ProvisionOptions,
} from './roles';

const MIGRATIONS = fileURLToPath(new URL('./migrations', import.meta.url));
const JOURNAL_ENTRIES = (
  JSON.parse(readFileSync(`${MIGRATIONS}/meta/_journal.json`, 'utf8')) as { entries: unknown[] }
).entries.length;

/** Every right a table can carry, so "exactly the matrix" also means none of the others. */
const ALL_TABLE_RIGHTS = [
  'SELECT',
  'INSERT',
  'UPDATE',
  'DELETE',
  'TRUNCATE',
  'REFERENCES',
  'TRIGGER',
] as const;

const adminUrl = (): string => pgTestUrl() ?? '';

/** 40 hex characters: within the 32 to 128 letters and digits a role's password must be. */
const password = (): string => randomBytes(20).toString('hex');

/** `url` signed in as `user` with `pass`, on `database`; host, port and query kept. */
function asRole(url: string, user: string, pass: string, database: string): string {
  const parsed = new URL(withDatabase(url, database));
  parsed.username = user;
  parsed.password = pass;
  return parsed.toString();
}

interface Install {
  options: ProvisionOptions;
  /** The admin's URL on the install's database. */
  adminDbUrl: string;
  ownerUrl: string;
  appUrl: string;
}

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** A one-connection pool, ended after the test. */
function pool(url: string): postgres.Sql {
  const sql = postgres(url, { max: 1, connect_timeout: 10, onnotice: () => undefined });
  cleanups.push(() => sql.end({ timeout: 5 }));
  return sql;
}

/** A drizzle pool, closed after the test. */
function drizzlePool(url: string): PgHandle {
  const handle = openPgDb(url, { max: 1 });
  cleanups.push(() => handle.close());
  return handle;
}

/** Drops `database` and `roles` on the test server, whatever exists of them. */
async function dropAll(database: string | null, roles: readonly string[]): Promise<void> {
  const admin = postgres(adminUrl(), { max: 1, onnotice: () => undefined });
  try {
    if (database !== null) await admin.unsafe(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
    for (const role of roles) await admin.unsafe(`DROP ROLE IF EXISTS "${role}"`);
  } finally {
    await admin.end({ timeout: 5 });
  }
}

/** Names for one install, in the test naming scheme (`rampart_t_<epoch>_<8 hex>_<label>`). */
function names(label: string): ProvisionOptions {
  const prefix = testDatabasePrefix();
  const options = {
    database: `${prefix}_${label}`,
    owner: `${prefix}_owner`,
    ownerPassword: password(),
    app: `${prefix}_app`,
    appPassword: password(),
  };
  cleanups.push(() => dropAll(options.database, [options.app, options.owner]));
  return options;
}

/** A provisioned install, optionally migrated by its owner and granted. */
async function install(label: string, { migrate = false, grant = false } = {}): Promise<Install> {
  const options = names(label);
  await provisionDatabase(adminUrl(), options);
  const found: Install = {
    options,
    adminDbUrl: withDatabase(adminUrl(), options.database),
    ownerUrl: asRole(adminUrl(), options.owner, options.ownerPassword, options.database),
    appUrl: asRole(adminUrl(), options.app, options.appPassword, options.database),
  };
  if (migrate || grant) await runPgMigrations(found.ownerUrl);
  if (grant) await grantAppRole(found.ownerUrl, options.app);
  return found;
}

/** What the server says the test admin's own role and the like are called. */
async function serverState(prefix: string): Promise<{ databases: string[]; roles: string[] }> {
  const admin = pool(adminUrl());
  const like = `${prefix.replaceAll('_', '\\_')}%`;
  const [row] = await admin<{ databases: string[]; roles: string[] }[]>`
    select array(select datname::text from pg_database where datname like ${like} order by 1)
        as databases,
      array(select rolname::text from pg_roles where rolname like ${like} order by 1) as roles`;
  return row ?? { databases: [], roles: [] };
}

/** Every right `role` holds on each table of `public` and `drizzle`, as `schema.table: rights`. */
async function tableRights(sql: postgres.Sql, role: string): Promise<Record<string, string[]>> {
  const rows = await sql<{ name: string; rights: string[] }[]>`
    select n.nspname || '.' || c.relname as name,
      array(select r.p from unnest(${[...ALL_TABLE_RIGHTS]}::text[]) with ordinality r(p, n)
        where has_table_privilege(${role}, c.oid, r.p) order by r.n) as rights
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where c.relkind in ('r', 'p', 'v', 'm', 'f') and n.nspname in ('public', 'drizzle')
    order by 1`;
  return Object.fromEntries(rows.map((row) => [row.name, row.rights]));
}

/** The matrix as `tableRights` reports it: `schema.table: rights`, in ALL_TABLE_RIGHTS order. */
function matrixRights(): Record<string, string[]> {
  return Object.fromEntries(
    Object.entries(APP_ROLE_PRIVILEGES)
      .flatMap(([schema, tables]) =>
        Object.entries(tables).map(([table, rights]): [string, string[]] => [
          `${schema}.${table}`,
          ALL_TABLE_RIGHTS.filter((right) => (rights as readonly string[]).includes(right)),
        ]),
      )
      .sort(([a], [b]) => (a < b ? -1 : 1)),
  );
}

/** Resolves to the Postgres error `run` rejects with, failing the test if it resolves. */
async function refusal(
  run: () => Promise<unknown>,
  label: string,
): Promise<postgres.PostgresError> {
  const error: unknown = await run().then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error, `${label} was not refused`).toBeInstanceOf(postgres.PostgresError);
  return error as postgres.PostgresError;
}

describePg('the app database role', () => {
  it('provision makes the database and two plain roles', { timeout: 60_000 }, async () => {
    const options = names('prov');
    expect(await provisionDatabase(adminUrl(), options)).toEqual({
      database: options.database,
      owner: options.owner,
      app: options.app,
    });
    const admin = pool(adminUrl());
    const [database] = await admin<Record<string, unknown>[]>`
      select pg_encoding_to_char(d.encoding) as encoding, d.datcollate, d.datctype,
        d.datlocprovider, r.rolname as owner,
        exists(select 1 from aclexplode(d.datacl) a where a.grantee = 0) as public_rights,
        has_database_privilege(${options.app}, d.oid, 'CONNECT') as app_connect,
        has_database_privilege(${options.app}, d.oid, 'TEMP') as app_temp,
        has_database_privilege(${options.app}, d.oid, 'CREATE') as app_create
      from pg_database d join pg_roles r on r.oid = d.datdba
      where d.datname = ${options.database}`;
    expect(database).toEqual({
      encoding: 'UTF8',
      datcollate: 'C',
      datctype: 'C',
      datlocprovider: 'c',
      owner: options.owner,
      public_rights: false,
      app_connect: true,
      app_temp: false,
      app_create: false,
    });
    const roles = await admin<Record<string, unknown>[]>`
      select rolname, rolcanlogin, rolsuper, rolcreaterole, rolcreatedb, rolreplication,
        rolbypassrls, rolinherit,
        array(select g.rolname::text from pg_auth_members m join pg_roles g on g.oid = m.roleid
          where m.member = r.oid) as member_of
      from pg_roles r where rolname in (${options.owner}, ${options.app}) order by rolname`;
    const plain = {
      rolcanlogin: true,
      rolsuper: false,
      rolcreaterole: false,
      rolcreatedb: false,
      rolreplication: false,
      rolbypassrls: false,
      member_of: [],
    };
    expect(roles).toEqual([
      { rolname: options.app, ...plain, rolinherit: false },
      { rolname: options.owner, ...plain, rolinherit: true },
    ]);
    // Each signs in with its own password, which the server holds only as a SCRAM verifier.
    const [secrets] = await admin<{ stored: string[] }[]>`
      select array(select rolpassword from pg_authid
        where rolname in (${options.owner}, ${options.app})) as stored`;
    for (const stored of secrets?.stored ?? []) {
      expect(stored).toMatch(/^SCRAM-SHA-256\$4096:/);
      expect(stored).not.toContain(options.ownerPassword);
      expect(stored).not.toContain(options.appPassword);
    }
    for (const [role, pass] of [
      [options.owner, options.ownerPassword],
      [options.app, options.appPassword],
    ] as const) {
      const sql = pool(asRole(adminUrl(), role, pass, options.database));
      expect(await sql`select current_user::text as me`).toEqual([{ me: role }]);
    }
    // A wrong password is refused, where the server checks passwords at all.
    const [hba] = await admin<{ trust: boolean }[]>`
      select exists(select 1 from pg_hba_file_rules where auth_method = 'trust'
        and type = 'host') as trust`;
    if (hba?.trust === false) {
      const wrong = pool(asRole(adminUrl(), options.app, password(), options.database));
      // The server says 28P01, though postgres.js may see only the connection end (ECONNRESET).
      await expect(wrong`select 1`).rejects.toThrow();
    }
  });

  it('provision refuses and changes nothing', { timeout: 60_000 }, async () => {
    const options = names('refuse');
    const prefix = options.owner.replace(/_owner$/, '');
    const admin = pool(adminUrl());
    const expectRefused = async (
      url: string,
      change: Partial<ProvisionOptions>,
      message: RegExp,
    ): Promise<void> => {
      const before = await serverState(prefix);
      const error: unknown = await provisionDatabase(url, { ...options, ...change }).then(
        () => null,
        (caught: unknown) => caught,
      );
      expect(error, String(message)).toBeInstanceOf(RoleSetupError);
      expect((error as Error).message).toMatch(message);
      for (const secret of [options.ownerPassword, options.appPassword, url]) {
        expect((error as Error).message).not.toContain(secret);
      }
      expect(await serverState(prefix), String(message)).toEqual(before);
    };

    await expectRefused(adminUrl(), { owner: 'Owner' }, /owner role name/);
    await expectRefused(adminUrl(), { app: 'pg_app' }, /app role name must not start with pg_/);
    await expectRefused(adminUrl(), { database: 'postgres' }, /database name must not be/);
    await expectRefused(adminUrl(), { appPassword: 'short1' }, /app role's password/);
    await expectRefused(adminUrl(), { ownerPassword: `${'a'.repeat(40)}-` }, /owner role's/);
    const remote = new URL(adminUrl());
    remote.hostname = '192.0.2.10';
    await expectRefused(remote.toString(), {}, /DATABASE_ADMIN_URL must name this computer/);

    // Something of the same name exists: the database, the owner, or the app role.
    await admin.unsafe(`CREATE DATABASE "${options.database}"`);
    await expectRefused(adminUrl(), {}, /the database \S+ already exists/);
    await admin.unsafe(`DROP DATABASE "${options.database}"`);
    await admin.unsafe(`CREATE ROLE "${options.owner}"`);
    await expectRefused(adminUrl(), {}, new RegExp(`the role ${options.owner} already exists`));
    await admin.unsafe(`DROP ROLE "${options.owner}"`);
    await admin.unsafe(`CREATE ROLE "${options.app}"`);
    await expectRefused(adminUrl(), {}, new RegExp(`the role ${options.app} already exists`));
    await admin.unsafe(`DROP ROLE "${options.app}"`);
    expect(await serverState(prefix)).toEqual({ databases: [], roles: [] });

    // CREATE DATABASE fails (an admin who may create roles but not databases): the roles this
    // run made are dropped again.
    const weak = `${prefix}_weak`;
    const weakPassword = password();
    cleanups.push(() => dropAll(null, [weak]));
    await admin.unsafe(
      `CREATE ROLE "${weak}" LOGIN CREATEROLE NOCREATEDB PASSWORD '${weakPassword}'`,
    );
    const weakUrl = asRole(adminUrl(), weak, weakPassword, new URL(adminUrl()).pathname.slice(1));
    const error: unknown = await provisionDatabase(weakUrl, options).then(
      () => null,
      (caught: unknown) => caught,
    );
    expect((error as postgres.PostgresError | null)?.code).toBe('42501');
    expect(await serverState(prefix)).toEqual({ databases: [], roles: [weak] });
  });

  it('the owner role can run every migration', { timeout: 60_000 }, async () => {
    const found = await install('own', { migrate: true });
    const owner = pool(found.ownerUrl);
    const [facts] = await owner<Record<string, unknown>[]>`
      select (select rolsuper from pg_roles where rolname = current_user) as superuser,
        (select count(*)::int from drizzle.__drizzle_migrations) as applied,
        (select count(*)::int from pg_tables where schemaname = 'public') as tables,
        (select count(*)::int from pg_tables where schemaname in ('public', 'drizzle')
          and tableowner <> current_user) as not_owned,
        exists(select 1 from pg_extension where extname = 'citext') as citext,
        (select count(*)::int from pg_trigger where tgrelid = 'public.audit_event'::regclass
          and not tgisinternal) as audit_triggers`;
    expect(facts).toEqual({
      superuser: false,
      applied: JOURNAL_ENTRIES,
      tables: Object.keys(APP_ROLE_PRIVILEGES.public).length,
      not_owned: 0,
      citext: true,
      audit_triggers: 3,
    });
    // A second run as the owner is a no-op.
    await runPgMigrations(found.ownerUrl);
    expect(await owner`select count(*)::int as n from drizzle.__drizzle_migrations`).toEqual([
      { n: JOURNAL_ENTRIES },
    ]);
  });

  it('the app role gets exactly the matrix', { timeout: 60_000 }, async () => {
    const found = await install('grant', { grant: true });
    const admin = pool(found.adminDbUrl);
    const { app } = found.options;
    expect(await tableRights(admin, app)).toEqual(matrixRights());
    const [other] = await admin<Record<string, unknown>[]>`
      select
        has_schema_privilege(${app}, 'public', 'USAGE') as public_usage,
        has_schema_privilege(${app}, 'drizzle', 'USAGE') as drizzle_usage,
        has_schema_privilege(${app}, 'public', 'CREATE') as public_create,
        has_schema_privilege(${app}, 'drizzle', 'CREATE') as drizzle_create,
        has_database_privilege(${app}, current_database(), 'CONNECT') as connect,
        has_database_privilege(${app}, current_database(), 'CREATE') as db_create,
        has_database_privilege(${app}, current_database(), 'TEMP') as temp,
        array(select c.relname::text from pg_class c join pg_namespace n on n.oid = c.relnamespace
          where c.relkind = 'S' and n.nspname in ('public', 'drizzle')
            and (has_sequence_privilege(${app}, c.oid, 'USAGE')
              or has_sequence_privilege(${app}, c.oid, 'SELECT')
              or has_sequence_privilege(${app}, c.oid, 'UPDATE'))) as sequences`;
    expect(other).toEqual({
      public_usage: true,
      drizzle_usage: true,
      public_create: false,
      drizzle_create: false,
      connect: true,
      db_create: false,
      temp: false,
      sequences: [],
    });
    // With only those rights the app's writes work: an identity column needs no sequence grant.
    const asApp = pool(found.appUrl);
    await asApp`insert into assessment (id, catalog_version) values ('a1', 'r2')`;
    const [event] = await asApp<{ id: number }[]>`
      insert into audit_event (at, action, entity_type, entity_id)
      values ('2026-11-29T00:00:00.000Z', 'assessment.created', 'assessment', 'a1') returning id`;
    expect(event?.id).toBe(1);
    await asApp`update assessment set type = 'self' where id = 'a1'`;
    expect(await asApp`select count(*)::int as n from drizzle.__drizzle_migrations`).toEqual([
      { n: JOURNAL_ENTRIES },
    ]);
  });

  it("the app role can't turn the audit guard off", { timeout: 60_000 }, async () => {
    const found = await install('guard', { grant: true });
    const asApp = pool(found.appUrl);
    await asApp`
      insert into audit_event (at, action, entity_type, entity_id)
      values ('2026-11-29T00:00:00.000Z', 'x.y', 'x', 'x1')`;
    const attempts: [string, string][] = [
      ['disable a trigger', 'alter table audit_event disable trigger audit_event_no_update'],
      ['disable every trigger', 'alter table audit_event disable trigger all'],
      ['update an event', "update audit_event set action = 'changed'"],
      ['delete an event', 'delete from audit_event'],
      ['truncate the log', 'truncate audit_event'],
      ['create in public', 'create table public.planted (id int)'],
      ['create in drizzle', 'create table drizzle.planted (id int)'],
      ['make a temp table', 'create temp table planted (id int)'],
      ['skip triggers', 'set session_replication_role = replica'],
      ['alter a table', 'alter table assessment add column planted int'],
      ['drop a table', 'drop table assessment'],
      [
        'replace the guard',
        'create or replace function audit_event_guard() returns trigger language plpgsql as $$ begin return new; end $$',
      ],
      ['drop a trigger', 'drop trigger audit_event_no_delete on audit_event'],
    ];
    for (const [label, statement] of attempts) {
      const error = await refusal(() => asApp.unsafe(statement), label);
      expect(error.code, `${label}: ${error.message}`).toBe('42501');
    }
    // The event is still there, unchanged, and the triggers are all still on.
    const admin = pool(found.adminDbUrl);
    expect(await admin`select action from audit_event`).toEqual([{ action: 'x.y' }]);
    expect(
      await admin`select tgname::text, tgenabled from pg_trigger
        where tgrelid = 'public.audit_event'::regclass and not tgisinternal order by 1`,
    ).toEqual([
      { tgname: 'audit_event_no_delete', tgenabled: 'O' },
      { tgname: 'audit_event_no_truncate', tgenabled: 'O' },
      { tgname: 'audit_event_no_update', tgenabled: 'O' },
    ]);
  });

  it('grant reruns cleanly and refuses an unknown table', { timeout: 60_000 }, async () => {
    const found = await install('rerun', { grant: true });
    const { app } = found.options;
    const admin = pool(found.adminDbUrl);
    const first = await tableRights(admin, app);
    // A stray right is swept away by the rerun, which ends in the same rights.
    await admin.unsafe(`GRANT TRUNCATE ON audit_event TO "${app}"`);
    await admin.unsafe(`GRANT CREATE ON SCHEMA public TO "${app}"`);
    expect(await grantAppRole(found.ownerUrl, app)).toEqual({
      app,
      tables: Object.keys(APP_ROLE_PRIVILEGES.public).length + 1,
    });
    expect(await tableRights(admin, app)).toEqual(first);
    expect(
      await admin`select has_schema_privilege(${app}, 'public', 'CREATE') as can_create`,
    ).toEqual([{ can_create: false }]);

    // A table the matrix doesn't classify refuses the run, naming it, and nothing changes.
    const owner = pool(found.ownerUrl);
    await owner`create table public.unclassified (id int)`;
    await expect(grantAppRole(found.ownerUrl, app)).rejects.toThrow(
      new RoleSetupError('the table public.unclassified has no entry in APP_ROLE_PRIVILEGES'),
    );
    expect(await tableRights(admin, app)).toEqual({ ...first, 'public.unclassified': [] });

    // On a database never granted, the refusal comes before any grant.
    const fresh = await install('fresh', { migrate: true });
    const freshOwner = pool(fresh.ownerUrl);
    await freshOwner`create table drizzle.unclassified (id int)`;
    await expect(grantAppRole(fresh.ownerUrl, fresh.options.app)).rejects.toThrow(
      /drizzle\.unclassified has no entry/,
    );
    const freshAdmin = pool(fresh.adminDbUrl);
    const none = await tableRights(freshAdmin, fresh.options.app);
    expect(Object.values(none).flat()).toEqual([]);
    expect(
      await freshAdmin`select has_schema_privilege(${fresh.options.app}, 'drizzle', 'USAGE') as u`,
    ).toEqual([{ u: false }]);

    // A matrix table the database lacks (a database behind the build) refuses too.
    await freshOwner`drop table drizzle.unclassified`;
    await freshOwner`drop table public.ssp_approval`;
    await expect(grantAppRole(fresh.ownerUrl, fresh.options.app)).rejects.toThrow(
      new RoleSetupError("the table public.ssp_approval in APP_ROLE_PRIVILEGES doesn't exist"),
    );

    // The grant never takes the caller's own rights away, nor names a role that isn't there.
    await expect(grantAppRole(found.ownerUrl, found.options.owner)).rejects.toThrow(
      /is the role running the grant/,
    );
    await expect(grantAppRole(found.ownerUrl, `${app}_none`)).rejects.toThrow(/doesn't exist/);
    await expect(grantAppRole(found.ownerUrl, 'Bad-Name')).rejects.toThrow(/app role name/);
  });

  it('checkAppRole names each excess right', { timeout: 60_000 }, async () => {
    const found = await install('check', { grant: true });
    const { app, owner } = found.options;
    expect(await checkAppRole(drizzlePool(found.appUrl).db)).toEqual([]);

    const asOwner = await checkAppRole(drizzlePool(found.ownerUrl).db);
    expect(asOwner).toEqual(
      expect.arrayContaining([
        `${owner} owns database ${found.options.database}`,
        `${owner} owns table audit_event`,
        `${owner} owns schema drizzle`,
        `${owner} can UPDATE audit_event`,
        `${owner} can DELETE audit_event`,
        `${owner} can TRUNCATE audit_event`,
      ]),
    );
    const [admin] = await pool(adminUrl())<{ me: string }[]>`select current_user::text as me`;
    expect(await checkAppRole(drizzlePool(found.adminDbUrl).db)).toEqual(
      expect.arrayContaining([`${admin?.me ?? ''} is a superuser`]),
    );

    // Each excess right, given to the app role, is named.
    const adminSql = pool(found.adminDbUrl);
    const group = `${owner.replace(/_owner$/, '')}_grp`;
    cleanups.push(() => dropAll(null, [group]));
    await adminSql.unsafe(`CREATE ROLE "${group}"`);
    await adminSql.unsafe(`GRANT "${group}" TO "${app}"`);
    await adminSql.unsafe(`ALTER ROLE "${app}" CREATEDB CREATEROLE`);
    await adminSql.unsafe(`GRANT UPDATE, DELETE ON audit_event TO "${app}"`);
    await adminSql.unsafe(`CREATE TABLE public.app_owned (id int)`);
    await adminSql.unsafe(`ALTER TABLE public.app_owned OWNER TO "${app}"`);
    // A new pool: the role's attributes are read afresh.
    expect((await checkAppRole(drizzlePool(found.appUrl).db)).sort()).toEqual(
      [
        `${app} can create databases`,
        `${app} can create roles`,
        `${app} is a member of ${group}`,
        `${app} owns table app_owned`,
        `${app} can UPDATE audit_event`,
        `${app} can DELETE audit_event`,
      ].sort(),
    );
    await adminSql.unsafe(`DROP TABLE public.app_owned`);
  });

  it(
    'readSchemaLevel tells current from behind, ahead and changed',
    { timeout: 60_000 },
    async () => {
      const empty = await install('level0');
      const emptyDb = drizzlePool(empty.adminDbUrl).db;
      expect(await readSchemaLevel(emptyDb, MIGRATIONS)).toEqual({
        state: 'behind',
        applied: 0,
        expected: JOURNAL_ENTRIES,
      });

      const found = await install('level', { grant: true });
      const asApp = drizzlePool(found.appUrl).db;
      const level = (state: string, applied: number) => ({
        state,
        applied,
        expected: JOURNAL_ENTRIES,
      });
      expect(await readSchemaLevel(asApp, MIGRATIONS)).toEqual(level('current', JOURNAL_ENTRIES));

      const owner = pool(found.ownerUrl);
      const [latest] = await owner<{ id: number; hash: string; created_at: string }[]>`
      select id, hash, created_at::text from drizzle.__drizzle_migrations
      order by created_at desc, id desc limit 1`;
      if (latest === undefined) throw new Error('no migration row');
      await owner`delete from drizzle.__drizzle_migrations where id = ${latest.id}`;
      expect(await readSchemaLevel(asApp, MIGRATIONS)).toEqual(
        level('behind', JOURNAL_ENTRIES - 1),
      );
      await owner`insert into drizzle.__drizzle_migrations (id, hash, created_at)
      values (${latest.id}, ${latest.hash}, ${latest.created_at}::bigint)`;
      expect(await readSchemaLevel(asApp, MIGRATIONS)).toEqual(level('current', JOURNAL_ENTRIES));

      await owner`insert into drizzle.__drizzle_migrations (hash, created_at)
      values (${'f'.repeat(64)}, ${latest.created_at}::bigint + 1000)`;
      expect(await readSchemaLevel(asApp, MIGRATIONS)).toEqual(level('ahead', JOURNAL_ENTRIES + 1));
      await owner`delete from drizzle.__drizzle_migrations where hash = ${'f'.repeat(64)}`;

      await owner`update drizzle.__drizzle_migrations set hash = ${'0'.repeat(64)}
      where id = ${latest.id}`;
      expect(await readSchemaLevel(asApp, MIGRATIONS)).toEqual(level('changed', JOURNAL_ENTRIES));
    },
  );
});

// ---------- the backup role ----------

/** The backup role's name for an install from `names`: `<prefix>_backup`. */
function backupName(options: ProvisionOptions): string {
  return options.owner.replace(/_owner$/, '_backup');
}

/**
 * Drops `role` at the end of the test: first each database it owns (its scratch databases), then
 * its rights and objects in `database` (the install's, when it is still there), then the role.
 */
function dropBackupRole(role: string, database: string): void {
  cleanups.push(async () => {
    const admin = postgres(adminUrl(), { max: 1, onnotice: () => undefined });
    try {
      const owned = await admin<{ name: string }[]>`
        select datname::text as name from pg_database d join pg_roles r on r.oid = d.datdba
        where r.rolname = ${role}`;
      for (const { name } of owned) {
        await admin.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      }
      const [there] = await admin<{ n: number }[]>`
        select count(*)::int as n from pg_database where datname = ${database}`;
      const [exists] = await admin<{ n: number }[]>`
        select count(*)::int as n from pg_roles where rolname = ${role}`;
      if (there?.n === 1 && exists?.n === 1) {
        const inside = postgres(withDatabase(adminUrl(), database), {
          max: 1,
          onnotice: () => undefined,
        });
        try {
          await inside.unsafe(`DROP OWNED BY "${role}" CASCADE`);
        } finally {
          await inside.end({ timeout: 5 });
        }
      }
      if (exists?.n === 1) await admin.unsafe(`DROP OWNED BY "${role}" CASCADE`);
    } finally {
      await admin.end({ timeout: 5 });
    }
    await dropAll(null, [role]);
  });
}

/** The backup role as the server holds it: attributes, memberships and its stored verifier. */
async function backupRoleRow(role: string): Promise<Record<string, unknown> | undefined> {
  const [row] = await pool(adminUrl())<Record<string, unknown>[]>`
    select rolcanlogin, rolinherit, rolcreatedb, rolsuper, rolcreaterole, rolreplication,
      rolbypassrls, rolpassword,
      array(select g.rolname::text from pg_auth_members m join pg_roles g on g.oid = m.roleid
        where m.member = a.oid order by 1) as member_of
    from pg_authid a where rolname = ${role}`;
  return row;
}

describePg('the backup database role', () => {
  it('the backup role reads everything and changes nothing', { timeout: 120_000 }, async () => {
    const found = await install('backup', { grant: true });
    const { database } = found.options;
    const backup = backupName(found.options);
    const backupPassword = password();
    dropBackupRole(backup, database);

    expect(await ensureBackupRole(adminUrl(), { database, backup, backupPassword })).toEqual({
      database,
      backup,
      created: true,
      passwordSet: true,
      repaired: [],
    });
    const made = await backupRoleRow(backup);
    expect({ ...made, rolpassword: undefined }).toEqual({
      rolcanlogin: true,
      rolinherit: true,
      rolcreatedb: true,
      rolsuper: false,
      rolcreaterole: false,
      rolreplication: false,
      rolbypassrls: false,
      rolpassword: undefined,
      member_of: ['pg_read_all_data'],
    });
    expect(String(made?.rolpassword)).toMatch(/^SCRAM-SHA-256\$4096:/);
    expect(String(made?.rolpassword)).not.toContain(backupPassword);
    const admin = pool(found.adminDbUrl);
    expect(
      await admin`select has_database_privilege(${backup}, current_database(), 'CONNECT') as connect,
        has_database_privilege(${backup}, current_database(), 'CREATE') as create,
        has_database_privilege(${backup}, current_database(), 'TEMP') as temp`,
    ).toEqual([{ connect: true, create: false, temp: false }]);

    // A rerun changes nothing: not even the stored verifier (its salt is random).
    expect(await ensureBackupRole(adminUrl(), { database, backup, backupPassword })).toEqual({
      database,
      backup,
      created: false,
      passwordSet: false,
      repaired: [],
    });
    expect(await backupRoleRow(backup)).toEqual(made);

    // The app writes some rows; the backup role reads every table and every sequence.
    const asApp = pool(found.appUrl);
    await asApp`insert into assessment (id, catalog_version) values ('a1', 'r2')`;
    await asApp`
      insert into audit_event (at, action, entity_type, entity_id)
      values ('2026-12-03T00:00:00.000Z', 'assessment.created', 'assessment', 'a1')`;
    const backupUrl = asRole(adminUrl(), backup, backupPassword, database);
    const asBackup = pool(backupUrl);
    const relations = await admin<{ name: string; kind: string }[]>`
      select format('%I.%I', n.nspname, c.relname) as name, c.relkind::text as kind
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where c.relkind in ('r', 'p', 'S') and n.nspname in ('public', 'drizzle') order by 1`;
    const tables = relations.filter(({ kind }) => kind !== 'S');
    const sequences = relations.filter(({ kind }) => kind === 'S');
    expect(tables.length).toBe(Object.keys(APP_ROLE_PRIVILEGES.public).length + 1);
    expect(sequences.length).toBeGreaterThan(0);
    for (const { name } of tables) {
      const rows = await asBackup.unsafe(`select count(*)::int as n from ${name}`);
      expect(rows[0]?.n, name).toBeTypeOf('number');
    }
    for (const { name } of sequences) {
      const rows = await asBackup.unsafe(`select last_value from ${name}`);
      expect(rows.length, name).toBe(1);
    }
    expect(await asBackup`select action from audit_event`).toEqual([
      { action: 'assessment.created' },
    ]);
    expect(await checkBackupRole(drizzlePool(backupUrl).db)).toEqual([]);

    // It can't change a row, a table, a trigger or a setting.
    const attempts: [string, string][] = [
      ['insert a row', "insert into assessment (id, catalog_version) values ('a2', 'r2')"],
      ['update a row', "update assessment set type = 'self'"],
      ['delete a row', 'delete from assessment'],
      ['update an event', "update audit_event set action = 'changed'"],
      ['delete an event', 'delete from audit_event'],
      ['truncate the log', 'truncate audit_event'],
      ['alter a table', 'alter table assessment add column planted int'],
      ['disable a trigger', 'alter table audit_event disable trigger audit_event_no_update'],
      ['disable every trigger', 'alter table audit_event disable trigger all'],
      ['drop a table', 'drop table assessment'],
      ['create in public', 'create table public.planted (id int)'],
      ['make a temp table', 'create temp table planted (id int)'],
      ['skip triggers', 'set session_replication_role = replica'],
      ['take a sequence value', `select nextval('${sequences[0]?.name ?? ''}')`],
      ['make a role', `create role "${backup}_x"`],
      ['drop the database', `drop database "${database}"`],
    ];
    for (const [label, statement] of attempts) {
      const error = await refusal(() => asBackup.unsafe(statement), label);
      expect(error.code, `${label}: ${error.message}`).toBe('42501');
    }
    expect(await admin`select count(*)::int as n from assessment`).toEqual([{ n: 1 }]);

    // It makes its own database, restores the schema and rows into it, and drops it.
    const scratch = `${backup.replace(/_backup$/, '')}_bkrestore`;
    await asBackup.unsafe(`CREATE DATABASE "${scratch}" TEMPLATE template0 ENCODING 'UTF8'`);
    const scratchUrl = asRole(adminUrl(), backup, backupPassword, scratch);
    await runPgMigrations(scratchUrl);
    const restored = postgres(scratchUrl, { max: 1, onnotice: () => undefined });
    try {
      await restored`insert into assessment (id, catalog_version) values ('a1', 'r2')`;
      expect(await restored`select count(*)::int as n from assessment`).toEqual([{ n: 1 }]);
      expect(
        await restored`select count(*)::int as n from pg_trigger
          where tgrelid = 'public.audit_event'::regclass and not tgisinternal`,
      ).toEqual([{ n: 3 }]);
    } finally {
      await restored.end({ timeout: 5 });
    }
    await asBackup.unsafe(`DROP DATABASE "${scratch}"`);
    expect(
      await admin`select count(*)::int as n from pg_database where datname = ${scratch}`,
    ).toEqual([{ n: 0 }]);

    // checkBackupRole names each right beyond reading, and a rerun takes back all but ownership.
    const group = `${backup}_grp`;
    cleanups.push(() => dropAll(null, [group]));
    await admin.unsafe(`CREATE ROLE "${group}"`);
    await admin.unsafe(`GRANT "${group}" TO "${backup}"`);
    await admin.unsafe(`GRANT pg_write_all_data TO "${backup}"`);
    await admin.unsafe(`ALTER ROLE "${backup}" CREATEROLE`);
    await admin.unsafe(`GRANT INSERT ON assessment TO "${backup}"`);
    await admin.unsafe(`GRANT CREATE ON SCHEMA public TO "${backup}"`);
    await admin.unsafe(`GRANT TEMP ON DATABASE "${database}" TO "${backup}"`);
    await admin.unsafe(`CREATE TABLE public.backup_owned (id int)`);
    await admin.unsafe(`ALTER TABLE public.backup_owned OWNER TO "${backup}"`);
    const named = await checkBackupRole(drizzlePool(backupUrl).db);
    expect(named).toEqual(
      expect.arrayContaining([
        `${backup} can create roles`,
        `${backup} is a member of ${group}`,
        `${backup} is a member of pg_write_all_data`,
        `${backup} owns table backup_owned`,
        `${backup} can INSERT public.assessment`,
        `${backup} can UPDATE public.audit_event`,
        `${backup} can CREATE in schema public`,
        `${backup} can make temporary tables in ${database}`,
      ]),
    );
    expect(named.join('\n')).not.toMatch(/pg_read_all_data/);

    const repair = await ensureBackupRole(adminUrl(), { database, backup, backupPassword });
    expect(repair.created).toBe(false);
    expect(repair.passwordSet).toBe(false);
    expect(repair.repaired).toEqual(
      expect.arrayContaining([
        `${backup} could create roles`,
        `${backup} was a member of ${group}`,
        `${backup} was a member of pg_write_all_data`,
        `${backup} had rights beyond reading in ${database}`,
      ]),
    );
    expect(await checkBackupRole(drizzlePool(backupUrl).db)).toEqual([
      `${backup} owns table backup_owned`,
    ]);
    await admin.unsafe(`DROP TABLE public.backup_owned`);
    expect(await checkBackupRole(drizzlePool(backupUrl).db)).toEqual([]);
    expect({ ...(await backupRoleRow(backup)), rolpassword: undefined }).toEqual({
      ...made,
      rolpassword: undefined,
    });
  });

  it(
    'the backup role gets a new password only when its own changes',
    { timeout: 60_000 },
    async () => {
      const found = await install('bkpw');
      const { database, owner, app } = found.options;
      const backup = backupName(found.options);
      const first = password();
      dropBackupRole(backup, database);
      await ensureBackupRole(adminUrl(), { database, backup, backupPassword: first });
      const others = async () =>
        pool(adminUrl())`select rolname::text, rolpassword from pg_authid
        where rolname in (${owner}, ${app}) order by 1`;
      const before = await others();

      const second = password();
      const changed = await ensureBackupRole(adminUrl(), {
        database,
        backup,
        backupPassword: second,
      });
      expect(changed).toMatchObject({ created: false, passwordSet: true, repaired: [] });
      expect(await others()).toEqual(before);
      const asBackup = pool(asRole(adminUrl(), backup, second, database));
      expect(await asBackup`select current_user::text as me`).toEqual([{ me: backup }]);
      const [hba] = await pool(adminUrl())<{ trust: boolean }[]>`
      select exists(select 1 from pg_hba_file_rules where auth_method = 'trust'
        and type = 'host') as trust`;
      if (hba?.trust === false) {
        await expect(pool(asRole(adminUrl(), backup, first, database))`select 1`).rejects.toThrow();
      }
    },
  );

  it('ensureBackupRole refuses and changes nothing', { timeout: 60_000 }, async () => {
    const found = await install('bkref');
    const { database, owner, app } = found.options;
    const backup = backupName(found.options);
    dropBackupRole(backup, database);
    const backupPassword = password();
    const cases: [Parameters<typeof ensureBackupRole>[1], RegExp][] = [
      [{ database, backup: 'Backup', backupPassword }, /backup role name/],
      [{ database, backup: owner, backupPassword }, /backup role must differ/],
      [{ database, backup: app, backupPassword }, /backup role must differ/],
      [{ database, backup, backupPassword: 'short1' }, /backup role's password/],
      [{ database: `${database}_none`, backup, backupPassword }, /doesn't exist/],
    ];
    for (const [options, message] of cases) {
      const error: unknown = await ensureBackupRole(adminUrl(), {
        ...options,
        owner,
        app,
      }).then(
        () => null,
        (caught: unknown) => caught,
      );
      expect(error, String(message)).toBeInstanceOf(RoleSetupError);
      expect((error as Error).message).toMatch(message);
      expect((error as Error).message).not.toContain(backupPassword);
      expect(await backupRoleRow(backup)).toBeUndefined();
    }
  });
});
