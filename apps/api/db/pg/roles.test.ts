import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { getTableName, is } from 'drizzle-orm';
import { PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import {
  APP_ROLE_PRIVILEGES,
  DEFAULT_APP_ROLE,
  DEFAULT_BACKUP_ROLE,
  DEFAULT_DATABASE,
  DEFAULT_OWNER_ROLE,
  RoleSetupError,
  UsageError,
  backupRoleProblems,
  backupSettingsFrom,
  parseMigrateArgs,
  parseProvisionArgs,
  provisionProblems,
  provisionSettingsFrom,
  roleNameProblem,
  type ProvisionOptions,
  type TablePrivilege,
} from './roles';
import * as pgSchema from './schema';

const apiRoot = join(import.meta.dirname, '..', '..');

// ---------- the write scanner ----------

type Privilege = TablePrivilege | 'TRUNCATE';

interface Write {
  /** The file, relative to apps/api, with forward slashes. */
  file: string;
  table: string;
  privilege: Privilege;
}

/** A call `.insert(x)`, `.update(x)` or `.delete(x)` whose argument isn't one of the tables. */
interface OtherCall {
  file: string;
  call: string;
}

/** Each pg schema export that is a table, by its export name: its SQL name. */
const TABLES: ReadonlyMap<string, string> = new Map(
  Object.entries(pgSchema).flatMap(([name, value]) =>
    is(value, PgTable) ? [[name, getTableName(value)] as const] : [],
  ),
);

/** Where `src/` takes its tables from: the seam's `db/tables`, or the pg schema itself. */
const TABLE_MODULE = /(?:\/db\/tables|\/db\/pg\/schema)$/;

/** The local names a file gives the tables it imports: `{ user }`, `{ user as u }`, `* as s`. */
function tableNames(source: string): { named: Map<string, string>; namespaces: Set<string> } {
  const named = new Map<string, string>();
  const namespaces = new Set<string>();
  for (const match of source.matchAll(/import\s+(?:type\s+)?([^;]*?)\s+from\s+'([^']+)'/g)) {
    const [, clause = '', module = ''] = match;
    if (!TABLE_MODULE.test(module)) continue;
    const namespace = /\*\s+as\s+([\w$]+)/.exec(clause)?.[1];
    if (namespace !== undefined) namespaces.add(namespace);
    const braces = /\{([^}]*)\}/.exec(clause)?.[1] ?? '';
    for (const item of braces.split(',')) {
      const [exported, local = exported] = item
        .trim()
        .replace(/^type\s+/, '')
        .split(/\s+as\s+/);
      const table = exported === undefined ? undefined : TABLES.get(exported);
      if (table !== undefined && local !== undefined) named.set(local, table);
    }
  }
  return { named, namespaces };
}

const BUILDER_CALL = /\.(insert|update|delete)\(\s*([^()]*?)\s*[,)]/g;
const RAW_SQL_WRITE =
  /\b(insert\s+into|update|delete\s+from|truncate(?:\s+table)?)\s+(?:only\s+)?"?([a-z_][a-z0-9_]*)"?(\s+set\b)?/gi;

/** Every table write in `source` (a file at `file`), and every other `.insert/.update/.delete`. */
export function scanWrites(file: string, source: string): { writes: Write[]; others: OtherCall[] } {
  const { named, namespaces } = tableNames(source);
  const writes: Write[] = [];
  const others: OtherCall[] = [];
  for (const match of source.matchAll(BUILDER_CALL)) {
    const [, method = '', argument = ''] = match;
    const dotted = /^([\w$]+)\.([\w$]+)$/.exec(argument);
    const table =
      named.get(argument) ??
      (dotted !== null && namespaces.has(dotted[1] ?? '')
        ? TABLES.get(dotted[2] ?? '')
        : undefined);
    if (table === undefined) {
      others.push({ file, call: `${method}(${argument})` });
      continue;
    }
    writes.push({ file, table, privilege: method.toUpperCase() as TablePrivilege });
    // The rest of the statement: an upsert needs UPDATE, and a locking read needs UPDATE too.
    const end = source.indexOf(';', match.index);
    const statement = source.slice(match.index, end === -1 ? undefined : end);
    if (method === 'insert' && statement.includes('onConflictDoUpdate')) {
      writes.push({ file, table, privilege: 'UPDATE' });
    }
  }
  for (const match of source.matchAll(/\.for\(\s*'(?:no key )?update'/g)) {
    // A locking read of whatever the statement selects from: named by the next .from(x).
    const from = /\.from\(\s*([\w$]+)\s*\)/.exec(
      source.slice(0, match.index).split(';').at(-1) ?? '',
    );
    const table = from === null ? undefined : named.get(from[1] ?? '');
    writes.push({ file, table: table ?? '(unknown)', privilege: 'UPDATE' });
  }
  // Raw SQL, in the code only: comments describe writes, they don't make them.
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
  for (const match of code.matchAll(RAW_SQL_WRITE)) {
    const [, verb = '', table = '', set] = match;
    const lower = verb.toLowerCase();
    if (lower === 'update' && set === undefined) continue;
    if (!TABLES.has(table) && ![...TABLES.values()].includes(table)) continue;
    const privilege: Privilege = lower.startsWith('insert')
      ? 'INSERT'
      : lower === 'update'
        ? 'UPDATE'
        : lower.startsWith('delete')
          ? 'DELETE'
          : 'TRUNCATE';
    writes.push({ file, table: TABLES.get(table) ?? table, privilege });
  }
  return { writes, others };
}

/** The app's own files under `src/`: no test, and nothing in a `testing` folder. */
function appFiles(dir = join(apiRoot, 'src')): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'testing' ? [] : appFiles(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

function scanApp(): { writes: Write[]; others: OtherCall[] } {
  const writes: Write[] = [];
  const others: OtherCall[] = [];
  for (const path of appFiles()) {
    const file = relative(apiRoot, path).split(sep).join('/');
    const found = scanWrites(file, readFileSync(path, 'utf8'));
    writes.push(...found.writes);
    others.push(...found.others);
  }
  return { writes, others };
}

/**
 * Writes the app role never makes, because only the owner runs them: the one-time hash backfill
 * of audit events written before the chain, run by `prepareDatabase` from `db:migrate` (the
 * installer runs it with the owner's URL; installed mode never migrates or backfills at start).
 */
const OWNER_ONLY_WRITES: readonly Write[] = [
  { file: 'src/audit/chain.ts', table: 'audit_event', privilege: 'UPDATE' },
];

/**
 * `.insert(…)`, `.update(…)` and `.delete(…)` calls that aren't the database's: a hash, an HMAC
 * or a cipher's `update`, a Map's `delete`, and Fastify's `app.delete(route)`. A new call the
 * scanner can't place fails the test until it is listed here or reaches a table.
 */
const NOT_THE_DATABASE: readonly string[] = [
  'src/audit/chain.ts update(form)',
  'src/auth/mfa/recovery-codes.ts update(`recovery-code:v1:${normalized}`)',
  'src/auth/mfa/totp.ts update(message)',
  "src/auth/routes.ts delete('/api/session')",
  'src/auth/sessions.ts update(token)',
  'src/security/rate-limit.ts delete(key)',
  'src/security/secrets.ts update(ciphertext)',
  'src/security/secrets.ts update(plaintext)',
  'src/settings/repository.ts update(text)',
  'src/ssp-data/assets/routes.ts delete(`${URL}/:id`)',
  'src/ssp-data/diagrams/embeddable.ts delete(oldest.value)',
  'src/ssp-data/diagrams/routes.ts delete(`${URL}/:id`)',
  "src/ssp-data/document-control/routes.ts delete('/api/ssp/approvals/:id')",
  "src/ssp-data/providers/routes.ts delete('/api/ssp/providers/:id')",
  "src/ssp-data/roles/routes.ts delete('/api/ssp/roles/:id')",
];

function granted(table: string): readonly string[] {
  const tables: Record<string, readonly string[]> = APP_ROLE_PRIVILEGES.public;
  return tables[table] ?? [];
}

describe('the app role privilege matrix', () => {
  it('every write the app makes is granted', () => {
    const publicTables = Object.keys(APP_ROLE_PRIVILEGES.public).sort();
    // Every table in the schema has an entry, and the matrix names no other table.
    expect(publicTables).toEqual([...TABLES.values()].sort());
    expect(publicTables).toHaveLength(29);
    expect(Object.keys(APP_ROLE_PRIVILEGES).sort()).toEqual(['drizzle', 'public']);
    expect(APP_ROLE_PRIVILEGES.drizzle).toEqual({ __drizzle_migrations: ['SELECT'] });
    // The app reads every table, and audit_event is append-only.
    for (const table of publicTables) expect(granted(table), table).toContain('SELECT');
    expect(granted('audit_event')).toEqual(['SELECT', 'INSERT']);

    const { writes, others } = scanApp();
    // The scanner finds the writes it must: recordAudit's insert and saveSettings's upsert.
    expect(writes).toContainEqual({
      file: 'src/audit/record.ts',
      table: 'audit_event',
      privilege: 'INSERT',
    });
    expect(writes).toContainEqual({
      file: 'src/settings/repository.ts',
      table: 'settings',
      privilege: 'UPDATE',
    });
    expect(writes.length).toBeGreaterThan(50);

    const ownerOnly = (write: Write) =>
      OWNER_ONLY_WRITES.some(
        (other) =>
          other.file === write.file &&
          other.table === write.table &&
          other.privilege === write.privilege,
      );
    const appWrites = writes.filter((write) => !ownerOnly(write));
    const refused = appWrites.filter((write) => !granted(write.table).includes(write.privilege));
    expect(refused).toEqual([]);
    // Each owner-only write really is refused to the app role.
    for (const write of OWNER_ONLY_WRITES) {
      expect(writes, write.file).toContainEqual(write);
      expect(granted(write.table)).not.toContain(write.privilege);
    }

    // Least privilege: each right beyond SELECT is one some app write needs.
    const needed = new Set(appWrites.map((write) => `${write.table} ${write.privilege}`));
    const unused = publicTables.flatMap((table) =>
      granted(table)
        .filter((privilege) => privilege !== 'SELECT')
        .map((privilege) => `${table} ${privilege}`)
        .filter((right) => !needed.has(right)),
    );
    expect(unused).toEqual([]);

    // Every other call is one the scanner was told isn't the database.
    const unplaced = others
      .map((other) => `${other.file} ${other.call}`)
      .filter((call) => !NOT_THE_DATABASE.includes(call));
    expect(unplaced).toEqual([]);
  });

  it('ops_settings is granted select, insert and update only', () => {
    expect(granted('ops_settings')).toEqual(['SELECT', 'INSERT', 'UPDATE']);
    // Its one writer upserts (INSERT, then UPDATE on conflict) and never deletes: clearing the
    // helper stores null. It also locks a row (SELECT … FOR UPDATE, which needs UPDATE) so the AI
    // setting isn't changed between its read and its write.
    const writes = scanApp().writes.filter((write) => write.table === 'ops_settings');
    expect([...new Set(writes.map((write) => write.file))]).toEqual(['src/ops/settings.ts']);
    expect([...new Set(writes.map((write) => write.privilege))].sort()).toEqual([
      'INSERT',
      'UPDATE',
    ]);
  });

  it('ssp_ai_draft is granted what the queue needs', () => {
    expect(granted('ssp_ai_draft')).toEqual(['SELECT', 'INSERT', 'UPDATE', 'DELETE']);
    // The draft store is its one writer: it queues (INSERT), moves each row on (UPDATE) and
    // purges discarded drafts (DELETE, once, and nowhere else).
    const writes = scanApp().writes.filter((write) => write.table === 'ssp_ai_draft');
    expect([...new Set(writes.map((write) => write.file))]).toEqual(['src/ai/store.ts']);
    expect([...new Set(writes.map((write) => write.privilege))].sort()).toEqual([
      'DELETE',
      'INSERT',
      'UPDATE',
    ]);
    expect(writes.filter((write) => write.privilege === 'DELETE')).toHaveLength(1);
  });

  it('the virus check tables are granted no delete', () => {
    // A scan record and a refused upload are kept: the app reads, adds and updates them only.
    expect(granted('file_scan')).toEqual(['SELECT', 'INSERT', 'UPDATE']);
    expect(granted('refused_upload')).toEqual(['SELECT', 'INSERT', 'UPDATE']);
    // The store is their one writer: a scan record is upserted (INSERT, then UPDATE on
    // conflict), a refusal is added and later marked reviewed. Nothing deletes either.
    const writes = scanApp().writes.filter(
      (write) => write.table === 'file_scan' || write.table === 'refused_upload',
    );
    expect([...new Set(writes.map((write) => write.file))]).toEqual(['src/uploads/scan-store.ts']);
    for (const table of ['file_scan', 'refused_upload']) {
      expect(
        [
          ...new Set(
            writes.filter((write) => write.table === table).map((write) => write.privilege),
          ),
        ].sort(),
        table,
      ).toEqual(['INSERT', 'UPDATE']);
    }
  });

  it('the scanner sees aliases, namespaces, upserts, locking reads and raw SQL', () => {
    const source = [
      "import { user as people, auditEvent } from '../db/tables';",
      "import * as schema from '../../db/tables';",
      'await tx.insert(people).values(row).onConflictDoUpdate({ target: people.id, set: row });',
      'await tx',
      '  .delete(schema.session)',
      '  .where(eq(schema.session.id, id));',
      "await tx.select().from(auditEvent).for('update');",
      'await tx.execute(sql`delete from policy_link where id = ${id}`);',
      'await tx.execute(sql`truncate table "audit_event"`);',
      '// update user set name = 1 (a comment, not a write)',
      'hash.update(text);',
    ].join('\n');
    const { writes, others } = scanWrites('src/x.ts', source);
    expect(writes.map((write) => `${write.table} ${write.privilege}`)).toEqual([
      'user INSERT',
      'user UPDATE',
      'session DELETE',
      'audit_event UPDATE',
      'policy_link DELETE',
      'audit_event TRUNCATE',
    ]);
    expect(others).toEqual([{ file: 'src/x.ts', call: 'update(text)' }]);
  });
});

// ---------- names, passwords and the command lines ----------

const OWNER_PASSWORD = 'A'.repeat(32); // gitleaks:allow
const APP_PASSWORD = 'b1'.repeat(16); // gitleaks:allow
const LOCAL = 'postgres://postgres:pw@127.0.0.1:5432/postgres'; // gitleaks:allow

function options(change: Partial<ProvisionOptions> = {}): ProvisionOptions {
  return {
    database: 'rampart',
    owner: 'rampart_owner',
    ownerPassword: OWNER_PASSWORD,
    app: 'rampart_app',
    appPassword: APP_PASSWORD,
    ...change,
  };
}

describe('provisioning rules', () => {
  it('role names follow the rule, and postgres and pg_ names are refused', () => {
    for (const name of ['rampart_app', '_x', 'a', 'a'.repeat(63), 'r2_d2']) {
      expect(roleNameProblem(name), name).toBeNull();
    }
    for (const name of ['', '1abc', 'Rampart', 'a-b', 'a b', 'a"b', 'a'.repeat(64), 'postgres']) {
      expect(roleNameProblem(name), name).not.toBeNull();
    }
    expect(roleNameProblem('pg_monitor')).toMatch(/pg_/);
  });

  it('a valid request has no problems, and each bad part is named without its value', () => {
    expect(provisionProblems(LOCAL, options())).toEqual([]);
    for (const host of ['localhost', 'LOCALHOST', '[::1]']) {
      expect(provisionProblems(`postgres://p:pw@${host}:5432/postgres`, options()), host).toEqual(
        [],
      );
    }
    const cases: [string, Partial<ProvisionOptions>, RegExp][] = [
      ['database', { database: 'Rampart' }, /database name/],
      ['template1', { database: 'template1' }, /database name must not be template1/],
      ['postgres db', { database: 'postgres' }, /database name must not be postgres/],
      ['owner', { owner: 'pg_owner' }, /owner role name/],
      ['app', { app: 'postgres' }, /app role name/],
      ['same', { app: 'rampart_owner' }, /must differ/],
      ['short', { ownerPassword: 'A'.repeat(31) }, /owner role's password/],
      ['long', { appPassword: 'A'.repeat(129) }, /app role's password/],
      ['symbol', { appPassword: `${'A'.repeat(31)}!` }, /app role's password/],
      ['quote', { ownerPassword: `${'A'.repeat(31)}'` }, /owner role's password/],
    ];
    for (const [label, change, expected] of cases) {
      const problems = provisionProblems(LOCAL, options(change));
      expect(problems.join('; '), label).toMatch(expected);
      for (const value of [change.ownerPassword, change.appPassword]) {
        if (value !== undefined) expect(problems.join('; '), label).not.toContain(value);
      }
    }
    for (const host of ['10.0.0.5', 'db.example.com', '127.0.0.2', 'localhost.']) {
      const problems = provisionProblems(`postgres://p:secretpw@${host}:5432/postgres`, options());
      expect(problems.join('; '), host).toMatch(/must name this computer/);
      expect(problems.join('; '), host).not.toContain('secretpw');
    }
  });

  it('db:provision takes three names, each with its default, and nothing else', () => {
    expect(parseProvisionArgs([])).toEqual({
      database: DEFAULT_DATABASE,
      owner: DEFAULT_OWNER_ROLE,
      app: DEFAULT_APP_ROLE,
    });
    expect(DEFAULT_DATABASE).toBe('rampart');
    expect(DEFAULT_OWNER_ROLE).toBe('rampart_owner');
    expect(DEFAULT_APP_ROLE).toBe('rampart_app');
    expect(parseProvisionArgs(['--database', 'd', '--owner', 'o', '--app', 'a'])).toEqual({
      database: 'd',
      owner: 'o',
      app: 'a',
    });
    for (const argv of [['--bogus'], ['--database'], ['extra'], ['--app-role', 'x']]) {
      expect(() => parseProvisionArgs(argv), argv.join(' ')).toThrow(UsageError);
    }
  });

  it('db:migrate takes only --app-role', () => {
    expect(parseMigrateArgs([])).toEqual({ appRole: null });
    expect(parseMigrateArgs(['--app-role', 'rampart_app'])).toEqual({ appRole: 'rampart_app' });
    for (const argv of [['--app-role'], ['--approle', 'x'], ['x'], ['--app', 'x']]) {
      expect(() => parseMigrateArgs(argv), argv.join(' ')).toThrow(UsageError);
    }
  });

  it('db:provision needs its three settings and names each missing one', () => {
    const env = {
      DATABASE_ADMIN_URL: LOCAL,
      RAMPART_DB_OWNER_PASSWORD: OWNER_PASSWORD,
      RAMPART_DB_APP_PASSWORD: APP_PASSWORD,
    };
    expect(provisionSettingsFrom(env)).toEqual({
      adminUrl: LOCAL,
      ownerPassword: OWNER_PASSWORD,
      appPassword: APP_PASSWORD,
    });
    expect(() => provisionSettingsFrom({})).toThrow(
      new RoleSetupError(
        'not set: DATABASE_ADMIN_URL, RAMPART_DB_OWNER_PASSWORD, RAMPART_DB_APP_PASSWORD',
      ),
    );
    expect(() => provisionSettingsFrom({ ...env, RAMPART_DB_APP_PASSWORD: '' })).toThrow(
      'not set: RAMPART_DB_APP_PASSWORD',
    );
  });
});

const BACKUP_PASSWORD = 'C3'.repeat(16); // gitleaks:allow

describe('the backup role rules', () => {
  it('db:provision takes --backup-role, and only with a name', () => {
    expect(DEFAULT_BACKUP_ROLE).toBe('rampart_backup');
    expect(parseProvisionArgs(['--backup-role', 'rampart_backup'])).toEqual({
      database: DEFAULT_DATABASE,
      owner: DEFAULT_OWNER_ROLE,
      app: DEFAULT_APP_ROLE,
      backup: 'rampart_backup',
    });
    expect(parseProvisionArgs([])).not.toHaveProperty('backup');
    for (const argv of [['--backup-role'], ['--backup', 'x'], ['--backup-role', 'a', 'b']]) {
      expect(() => parseProvisionArgs(argv), argv.join(' ')).toThrow(UsageError);
    }
  });

  it('a backup role is named apart from the others, and its password follows the rule', () => {
    const good = {
      database: 'rampart',
      backup: 'rampart_backup',
      backupPassword: BACKUP_PASSWORD,
      owner: 'rampart_owner',
      app: 'rampart_app',
    };
    expect(backupRoleProblems(LOCAL, good)).toEqual([]);
    const cases: [string, Partial<typeof good>, RegExp][] = [
      ['name', { backup: 'Backup' }, /backup role name/],
      ['pg_', { backup: 'pg_read_all_data' }, /backup role name must not start with pg_/],
      ['postgres', { backup: 'postgres' }, /backup role name/],
      ['owner', { backup: 'rampart_owner' }, /backup role must differ/],
      ['app', { backup: 'rampart_app' }, /backup role must differ/],
      ['database', { database: 'template0' }, /database name/],
      ['short', { backupPassword: 'A'.repeat(31) }, /backup role's password/],
      ['symbol', { backupPassword: `${'A'.repeat(31)}'` }, /backup role's password/],
    ];
    for (const [label, change, expected] of cases) {
      const problems = backupRoleProblems(LOCAL, { ...good, ...change }).join('; ');
      expect(problems, label).toMatch(expected);
      if (change.backupPassword !== undefined) {
        expect(problems, label).not.toContain(change.backupPassword);
      }
    }
    const remote = backupRoleProblems('postgres://p:secretpw@10.0.0.5:5432/postgres', good);
    expect(remote.join('; ')).toMatch(/must name this computer/);
    expect(remote.join('; ')).not.toContain('secretpw');
  });

  it('the backup role needs the admin URL and its own password, named when missing', () => {
    expect(
      backupSettingsFrom({
        DATABASE_ADMIN_URL: LOCAL,
        RAMPART_DB_BACKUP_PASSWORD: BACKUP_PASSWORD,
      }),
    ).toEqual({ adminUrl: LOCAL, backupPassword: BACKUP_PASSWORD });
    expect(() => backupSettingsFrom({})).toThrow(
      new RoleSetupError('not set: DATABASE_ADMIN_URL, RAMPART_DB_BACKUP_PASSWORD'),
    );
    expect(() =>
      backupSettingsFrom({ DATABASE_ADMIN_URL: LOCAL, RAMPART_DB_BACKUP_PASSWORD: '' }),
    ).toThrow('not set: RAMPART_DB_BACKUP_PASSWORD');
  });
});
