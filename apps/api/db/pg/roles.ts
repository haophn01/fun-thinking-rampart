import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { sql as drizzleSql } from 'drizzle-orm';
import postgres from 'postgres';
import { readDatabaseUrl } from '../../src/security/database-url';
import { pgConnectionOptions, type PgAppDb } from './client';

// The app's own limited database role. An installed Rampart keeps its tables under an owner role
// that runs the migrations, and connects as an app role that owns nothing and holds only the
// rights in APP_ROLE_PRIVILEGES: it can't disable the audit triggers, alter a table, or change
// or remove an audit event. Provisioning makes the database and both roles once; the grant runs
// after every migration (`db:migrate --app-role`); installed mode's start checks the role
// (`checkAppRole`) and the schema level (`readSchemaLevel`) before it listens.

/** The names an install uses unless told otherwise. */
export const DEFAULT_DATABASE = 'rampart';
export const DEFAULT_OWNER_ROLE = 'rampart_owner';
export const DEFAULT_APP_ROLE = 'rampart_app';

/** The table rights the matrix may give; never TRUNCATE, REFERENCES or TRIGGER. */
export type TablePrivilege = 'SELECT' | 'INSERT' | 'UPDATE' | 'DELETE';
export const TABLE_PRIVILEGES = ['SELECT', 'INSERT', 'UPDATE', 'DELETE'] as const;

const READ_WRITE = ['SELECT', 'INSERT', 'UPDATE'] as const;
const APPEND_ONLY = ['SELECT', 'INSERT'] as const;
const LINKS = ['SELECT', 'INSERT', 'DELETE'] as const;

/**
 * What the app role may do to each table, by schema, filled from what the code under `src/`
 * writes (`roles.test.ts` checks both ways). Collection rows are removed softly, so DELETE is only
 * for the rows the app really deletes: sessions, link rows, old password hashes and used
 * recovery codes. `audit_event` is append-only. Each schema named here gets USAGE, and nothing
 * gets CREATE.
 */
export const APP_ROLE_PRIVILEGES = {
  public: {
    assessment: READ_WRITE,
    user: READ_WRITE,
    session: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
    audit_event: APPEND_ONLY,
    objective_result: READ_WRITE,
    requirement_state: READ_WRITE,
    poam_item: READ_WRITE,
    evidence_item: READ_WRITE,
    evidence_version: APPEND_ONLY,
    evidence_link: LINKS,
    policy: READ_WRITE,
    policy_version: APPEND_ONLY,
    policy_link: LINKS,
    system_profile: READ_WRITE,
    ssp_profile: READ_WRITE,
    system_role: READ_WRITE,
    asset: READ_WRITE,
    service_provider: READ_WRITE,
    responsibility: READ_WRITE,
    diagram_link: READ_WRITE,
    ssp_revision: APPEND_ONLY,
    ssp_approval: READ_WRITE,
    password_history: LINKS,
    mfa_recovery_code: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
    // An insert that updates on conflict (`saveSettings`) needs UPDATE too.
    settings: READ_WRITE,
  },
  drizzle: {
    __drizzle_migrations: ['SELECT'],
  },
} as const satisfies Record<string, Record<string, readonly TablePrivilege[]>>;

/** A refusal from provisioning, the grant or a CLI: its message names no password and no URL. */
export class RoleSetupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RoleSetupError';
  }
}

// ---------- names and passwords ----------

const NAME = /^[a-z_][a-z0-9_]{0,62}$/;
const PASSWORD = /^[A-Za-z0-9]{32,128}$/;
/** Databases a server already has, which provisioning must never take. */
const RESERVED_DATABASES: ReadonlySet<string> = new Set(['postgres', 'template0', 'template1']);
/** Exactly the loopback names: the migration tool's set, and I1's `isLoopbackHost`. */
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['127.0.0.1', '::1', 'localhost']);

/** Why `name` can't be a role's name, or null. Every name this module quotes passed it. */
export function roleNameProblem(name: string): string | null {
  if (!NAME.test(name)) return 'must be 1 to 63 of a-z, 0-9 and _, not starting with a digit';
  if (name === 'postgres') return 'must not be postgres';
  if (name.startsWith('pg_')) return 'must not start with pg_';
  return null;
}

function databaseNameProblem(name: string): string | null {
  if (!NAME.test(name)) return 'must be 1 to 63 of a-z, 0-9 and _, not starting with a digit';
  if (RESERVED_DATABASES.has(name)) return `must not be ${name}`;
  return null;
}

/**
 * The SCRAM-SHA-256 verifier Postgres stores for `password` (RFC 5802, 4096 iterations, a
 * random salt). Sent instead of the password, so the password itself never reaches the server,
 * its statement log or an error's statement text. The password is ASCII letters and digits,
 * which SASLprep leaves as they are.
 */
function scramVerifier(password: string): string {
  const iterations = 4096;
  const salt = randomBytes(16);
  const salted = pbkdf2Sync(password, salt, iterations, 32, 'sha256');
  const clientKey = createHmac('sha256', salted).update('Client Key').digest();
  const storedKey = createHash('sha256').update(clientKey).digest();
  const serverKey = createHmac('sha256', salted).update('Server Key').digest();
  const b64 = (bytes: Buffer) => bytes.toString('base64');
  return `SCRAM-SHA-256$${String(iterations)}:${b64(salt)}$${b64(storedKey)}:${b64(serverKey)}`;
}

/** One connection on `url`, connecting exactly where it says (`pgConnectionOptions`). */
function onePool(url: string, applicationName: string): postgres.Sql {
  return postgres({
    ...pgConnectionOptions(url, applicationName),
    max: 1,
    connect_timeout: 10,
    idle_timeout: 0,
    onnotice: () => undefined,
  });
}

// ---------- provisioning ----------

export interface ProvisionOptions {
  database: string;
  owner: string;
  /** 32 to 128 ASCII letters and digits. */
  ownerPassword: string;
  app: string;
  /** 32 to 128 ASCII letters and digits. */
  appPassword: string;
}

/** What provisioning made: names only. */
export interface ProvisionResult {
  database: string;
  owner: string;
  app: string;
}

/** Every reason `options` (and the admin URL's host) are refused, each naming no secret. */
export function provisionProblems(adminUrl: string, options: ProvisionOptions): string[] {
  const problems: string[] = [];
  const reading = readDatabaseUrl(adminUrl);
  if (reading.target === null) problems.push(`DATABASE_ADMIN_URL ${reading.problem}`);
  else if (!LOOPBACK_HOSTS.has(reading.target.host.toLowerCase())) {
    problems.push('DATABASE_ADMIN_URL must name this computer (127.0.0.1, ::1 or localhost)');
  }
  const database = databaseNameProblem(options.database);
  if (database !== null) problems.push(`the database name ${database}`);
  for (const [which, name] of [
    ['owner', options.owner],
    ['app', options.app],
  ] as const) {
    const problem = roleNameProblem(name);
    if (problem !== null) problems.push(`the ${which} role name ${problem}`);
  }
  if (options.owner === options.app) problems.push('the owner and the app role must differ');
  for (const [which, password] of [
    ['owner', options.ownerPassword],
    ['app', options.appPassword],
  ] as const) {
    if (!PASSWORD.test(password)) {
      problems.push(`the ${which} role's password must be 32 to 128 letters and digits`);
    }
  }
  return problems;
}

function createRoleStatement(name: string, password: string, app: boolean): string {
  // The name passed roleNameProblem and the verifier is base64 and `$:`, so neither needs
  // escaping beyond its quotes.
  const inherit = app ? ' NOINHERIT' : '';
  return (
    `CREATE ROLE "${name}" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS` +
    `${inherit} PASSWORD '${scramVerifier(password)}'`
  );
}

/**
 * Makes the install's database and its two roles on the server at `adminUrl` (a superuser's URL
 * on this computer): the owner and the app role, both plain LOGIN roles (the app role also
 * NOINHERIT), then the database, owned by the owner, from template0 with UTF8 and locale C. Only
 * the app role may connect besides the owner and superusers, and it may not make temp tables.
 * Refuses, changing nothing, when a name or password breaks the rules, the URL isn't loopback, or
 * the database or either role exists. When a later step fails, what this run made is dropped.
 */
export async function provisionDatabase(
  adminUrl: string,
  options: ProvisionOptions,
): Promise<ProvisionResult> {
  const problems = provisionProblems(adminUrl, options);
  if (problems.length > 0) throw new RoleSetupError(problems.join('; '));
  const { database, owner, app } = options;
  const admin = onePool(adminUrl, 'rampart-provision');
  try {
    const [found] = await admin<{ databases: string[]; roles: string[] }[]>`
      select
        array(select datname::text from pg_database where datname = ${database}) as databases,
        array(select rolname::text from pg_roles where rolname in (${owner}, ${app})
          order by rolname) as roles`;
    const taken = [
      ...(found?.databases ?? []).map((name) => `the database ${name} already exists`),
      ...(found?.roles ?? []).map((name) => `the role ${name} already exists`),
    ];
    if (taken.length > 0) throw new RoleSetupError(taken.join('; '));

    // Both roles or neither: one that exists by now fails its CREATE and rolls the other back.
    await admin.begin(async (tx) => {
      await tx.unsafe(createRoleStatement(owner, options.ownerPassword, false));
      await tx.unsafe(createRoleStatement(app, options.appPassword, true));
    });
    let created = false;
    try {
      // CREATE DATABASE can't run in a transaction, so a failure from here on is undone by hand.
      await admin.unsafe(
        `CREATE DATABASE "${database}" OWNER "${owner}" TEMPLATE template0 ENCODING 'UTF8' ` +
          `LOCALE_PROVIDER libc LOCALE 'C'`,
      );
      created = true;
      await admin.unsafe(`REVOKE ALL ON DATABASE "${database}" FROM PUBLIC`);
      await admin.unsafe(`GRANT CONNECT ON DATABASE "${database}" TO "${app}"`);
    } catch (error) {
      if (created) await admin.unsafe(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
      await admin.unsafe(`DROP ROLE IF EXISTS "${app}"`);
      await admin.unsafe(`DROP ROLE IF EXISTS "${owner}"`);
      throw error;
    }
  } finally {
    await admin.end({ timeout: 5 });
  }
  return { database, owner, app };
}

// ---------- the grant ----------

/** What a grant gave: the role and how many tables it reached. */
export interface GrantResult {
  app: string;
  tables: number;
}

const MATRIX: ReadonlyMap<string, readonly TablePrivilege[]> = new Map(
  Object.entries(APP_ROLE_PRIVILEGES).flatMap(([schema, tables]) =>
    Object.entries(tables).map(([table, privileges]) => [`${schema}.${table}`, privileges]),
  ),
);

/** Every schema and table name here is fixed in the matrix, so quoting is all they need. */
function qualified(name: string): string {
  const [schema, table] = name.split('.');
  return `"${schema ?? ''}"."${table ?? ''}"`;
}

/**
 * Gives the app role exactly APP_ROLE_PRIVILEGES on the database at `ownerUrl` (the owner's URL),
 * in one transaction: first every right it holds on the database, its schemas, tables, sequences
 * and functions is revoked (and CREATE on every schema from PUBLIC), then CONNECT, USAGE on the
 * matrix's schemas and the matrix's table rights are granted. A rerun ends in the same rights.
 * A table that isn't in the matrix, or a matrix table that isn't in the database, refuses the run
 * before anything changes, naming it; so does an app role that is the caller or doesn't exist.
 */
export async function grantAppRole(ownerUrl: string, app: string): Promise<GrantResult> {
  const problem = roleNameProblem(app);
  if (problem !== null) throw new RoleSetupError(`the app role name ${problem}`);
  const owner = onePool(ownerUrl, 'rampart-grant');
  try {
    return await owner.begin(async (tx) => {
      const [who] = await tx<{ me: string; database: string; app_exists: boolean }[]>`
        select current_user::text as me, current_database()::text as database,
          exists(select 1 from pg_roles where rolname = ${app}) as app_exists`;
      if (who === undefined) throw new RoleSetupError('the database did not say who is connected');
      if (who.me === app) {
        throw new RoleSetupError(`the app role ${app} is the role running the grant`);
      }
      if (!who.app_exists) throw new RoleSetupError(`the role ${app} doesn't exist`);

      const schemas = (
        await tx<{ name: string }[]>`
          select nspname::text as name from pg_namespace
          where nspname <> 'information_schema' and nspname not like 'pg\_%'
          order by nspname`
      ).map((row) => row.name);
      const tables = (
        await tx<{ name: string }[]>`
          select n.nspname || '.' || c.relname as name
          from pg_class c join pg_namespace n on n.oid = c.relnamespace
          where c.relkind in ('r', 'p', 'v', 'm', 'f')
            and n.nspname <> 'information_schema' and n.nspname not like 'pg\_%'
          order by 1`
      ).map((row) => row.name);
      const unknown = tables.filter((name) => !MATRIX.has(name));
      const missing = [...MATRIX.keys()].filter((name) => !tables.includes(name));
      const refusals = [
        ...unknown.map((name) => `the table ${name} has no entry in APP_ROLE_PRIVILEGES`),
        ...missing.map((name) => `the table ${name} in APP_ROLE_PRIVILEGES doesn't exist`),
      ];
      if (refusals.length > 0) throw new RoleSetupError(refusals.join('; '));

      const role = `"${app}"`;
      await tx.unsafe(`REVOKE ALL ON DATABASE "${who.database}" FROM ${role}`);
      for (const schema of schemas) {
        // From pg_namespace and not a pg_ schema; quoted with any quote doubled.
        const s = `"${schema.replaceAll('"', '""')}"`;
        await tx.unsafe(`REVOKE ALL ON ALL TABLES IN SCHEMA ${s} FROM ${role}`);
        await tx.unsafe(`REVOKE ALL ON ALL SEQUENCES IN SCHEMA ${s} FROM ${role}`);
        await tx.unsafe(`REVOKE ALL ON ALL FUNCTIONS IN SCHEMA ${s} FROM ${role}`);
        await tx.unsafe(`REVOKE ALL ON SCHEMA ${s} FROM ${role}`);
        await tx.unsafe(`REVOKE CREATE ON SCHEMA ${s} FROM PUBLIC`);
      }
      await tx.unsafe(`GRANT CONNECT ON DATABASE "${who.database}" TO ${role}`);
      for (const schema of Object.keys(APP_ROLE_PRIVILEGES)) {
        await tx.unsafe(`GRANT USAGE ON SCHEMA "${schema}" TO ${role}`);
      }
      for (const [name, privileges] of MATRIX) {
        await tx.unsafe(`GRANT ${privileges.join(', ')} ON TABLE ${qualified(name)} TO ${role}`);
      }
      return { app, tables: MATRIX.size };
    });
  } finally {
    await owner.end({ timeout: 5 });
  }
}

// ---------- the checks installed mode runs at start ----------

/** What the two checks need of a pool: drizzle's `execute`. */
export type RoleCheckDb = Pick<PgAppDb, 'execute'>;

interface RoleFacts extends Record<string, unknown> {
  me: string;
  rolsuper: boolean;
  rolcreaterole: boolean;
  rolcreatedb: boolean;
  rolreplication: boolean;
  rolbypassrls: boolean;
  owns: string[];
  member_of: string[];
  audit_event: boolean;
  audit_update: boolean | null;
  audit_delete: boolean | null;
  audit_truncate: boolean | null;
}

/**
 * Each right the connected role (`current_user`) holds beyond the app role's: a superuser,
 * createrole, createdb, replication or bypassrls attribute, each object it owns in this database
 * (the database included), each role it is a member of, and UPDATE, DELETE or TRUNCATE on
 * `audit_event`. Empty for a role the grant set up.
 */
export async function checkAppRole(db: RoleCheckDb): Promise<string[]> {
  const rows = await db.execute<RoleFacts>(drizzleSql`
    with me as (select * from pg_roles where rolname = current_user),
      here as (select oid from pg_database where datname = current_database()),
      audit as (select to_regclass('public.audit_event') as rel)
    select me.rolname::text as me, me.rolsuper, me.rolcreaterole, me.rolcreatedb,
      me.rolreplication, me.rolbypassrls,
      array(
        select pg_describe_object(d.classid, d.objid, d.objsubid)
        from pg_shdepend d
        where d.refclassid = 'pg_authid'::regclass and d.refobjid = me.oid and d.deptype = 'o'
          and (d.dbid = (select oid from here)
            or (d.dbid = 0 and d.classid = 'pg_database'::regclass
              and d.objid = (select oid from here)))
        order by 1) as owns,
      array(
        select g.rolname::text from pg_auth_members m join pg_roles g on g.oid = m.roleid
        where m.member = me.oid order by 1) as member_of,
      (select rel from audit) is not null as audit_event,
      case when (select rel from audit) is not null
        then has_table_privilege('public.audit_event', 'UPDATE') end as audit_update,
      case when (select rel from audit) is not null
        then has_table_privilege('public.audit_event', 'DELETE') end as audit_delete,
      case when (select rel from audit) is not null
        then has_table_privilege('public.audit_event', 'TRUNCATE') end as audit_truncate
    from me`);
  const facts = rows[0];
  if (facts === undefined) return ['the connected role was not found'];
  const role = facts.me;
  const problems: string[] = [];
  if (facts.rolsuper) problems.push(`${role} is a superuser`);
  if (facts.rolcreaterole) problems.push(`${role} can create roles`);
  if (facts.rolcreatedb) problems.push(`${role} can create databases`);
  if (facts.rolreplication) problems.push(`${role} can start replication`);
  if (facts.rolbypassrls) problems.push(`${role} bypasses row-level security`);
  for (const object of facts.owns) problems.push(`${role} owns ${object}`);
  for (const group of facts.member_of) problems.push(`${role} is a member of ${group}`);
  for (const [privilege, held] of [
    ['UPDATE', facts.audit_update],
    ['DELETE', facts.audit_delete],
    ['TRUNCATE', facts.audit_truncate],
  ] as const) {
    if (held === true) problems.push(`${role} can ${privilege} audit_event`);
  }
  return problems;
}

/** Where a database's migrations stand against the build's. */
export interface SchemaLevel {
  /**
   * `current`: the same migrations, in order. `behind`: a prefix of the build's (none counts).
   * `ahead`: the build's, then more. `changed`: a migration's hash differs from the build's.
   */
  state: 'current' | 'behind' | 'ahead' | 'changed';
  /** How many migrations the database records. */
  applied: number;
  /** How many the build has. */
  expected: number;
}

interface Journal {
  entries?: { tag?: unknown }[];
}

/** The SHA-256 of each migration in `folder`'s journal, in order, as drizzle's migrator hashes. */
function expectedHashes(folder: string): string[] {
  const journal = JSON.parse(
    readFileSync(join(folder, 'meta', '_journal.json'), 'utf8'),
  ) as Journal;
  return (journal.entries ?? []).map((entry) => {
    if (typeof entry.tag !== 'string') throw new Error('a migration journal entry has no tag');
    const query = readFileSync(join(folder, `${entry.tag}.sql`)).toString();
    return createHash('sha256').update(query).digest('hex');
  });
}

/**
 * Compares the migrations the database records (`drizzle.__drizzle_migrations`, by count and
 * hash, in the order they were applied) with those in `migrationsFolder`'s journal. Reads only;
 * a database with no migrations table is `behind` with none applied.
 */
export async function readSchemaLevel(
  db: RoleCheckDb,
  migrationsFolder: string,
): Promise<SchemaLevel> {
  const expected = expectedHashes(migrationsFolder);
  const [table] = await db.execute<{ present: boolean }>(
    drizzleSql`select to_regclass('drizzle.__drizzle_migrations') is not null as present`,
  );
  const applied =
    table?.present === true
      ? (
          await db.execute<{ hash: string }>(
            drizzleSql`select hash from drizzle.__drizzle_migrations order by created_at, id`,
          )
        ).map((row) => row.hash)
      : [];
  const shared = Math.min(applied.length, expected.length);
  const level = { applied: applied.length, expected: expected.length };
  for (let i = 0; i < shared; i += 1) {
    if (applied[i] !== expected[i]) return { state: 'changed', ...level };
  }
  if (applied.length < expected.length) return { state: 'behind', ...level };
  if (applied.length > expected.length) return { state: 'ahead', ...level };
  return { state: 'current', ...level };
}

// ---------- the two commands' arguments ----------

export const PROVISION_USAGE =
  'usage: db:provision [--database <name>] [--owner <role>] [--app <role>] ' +
  '(with DATABASE_ADMIN_URL, RAMPART_DB_OWNER_PASSWORD and RAMPART_DB_APP_PASSWORD set)';

export const MIGRATE_USAGE = 'usage: db:migrate [--app-role <role>] (with DATABASE_URL set)';

/** A command line that isn't the command's: its message is the usage. */
export class UsageError extends Error {
  constructor(usage: string) {
    super(usage);
    this.name = 'UsageError';
  }
}

function parseFlags(
  argv: readonly string[],
  names: readonly string[],
  usage: string,
): Record<string, string | undefined> {
  try {
    const { values } = parseArgs({
      args: [...argv],
      options: Object.fromEntries(names.map((name) => [name, { type: 'string' as const }])),
      strict: true,
      allowPositionals: false,
    });
    return values;
  } catch {
    throw new UsageError(usage);
  }
}

/** `db:provision`'s names, each its default when not given. */
export function parseProvisionArgs(argv: readonly string[]): ProvisionResult {
  const values = parseFlags(argv, ['database', 'owner', 'app'], PROVISION_USAGE);
  return {
    database: values.database ?? DEFAULT_DATABASE,
    owner: values.owner ?? DEFAULT_OWNER_ROLE,
    app: values.app ?? DEFAULT_APP_ROLE,
  };
}

/** `db:migrate`'s one flag: the app role to grant after migrating, or null for none. */
export function parseMigrateArgs(argv: readonly string[]): { appRole: string | null } {
  const values = parseFlags(argv, ['app-role'], MIGRATE_USAGE);
  return { appRole: values['app-role'] ?? null };
}

/** `db:provision`'s settings from its environment, refusing a missing one by its key. */
export function provisionSettingsFrom(env: NodeJS.ProcessEnv): {
  adminUrl: string;
  ownerPassword: string;
  appPassword: string;
} {
  const keys = ['DATABASE_ADMIN_URL', 'RAMPART_DB_OWNER_PASSWORD', 'RAMPART_DB_APP_PASSWORD'];
  const missing = keys.filter((key) => (env[key] ?? '') === '');
  if (missing.length > 0) throw new RoleSetupError(`not set: ${missing.join(', ')}`);
  return {
    adminUrl: env.DATABASE_ADMIN_URL ?? '',
    ownerPassword: env.RAMPART_DB_OWNER_PASSWORD ?? '',
    appPassword: env.RAMPART_DB_APP_PASSWORD ?? '',
  };
}
