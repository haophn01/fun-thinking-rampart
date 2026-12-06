import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, win32 } from 'node:path';
import postgres from 'postgres';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { provisionDatabase, type ProvisionOptions } from '../../db/pg/roles';
import { base32Decode } from '../auth/mfa/base32';
import { totpAt, totpStep } from '../auth/mfa/totp';
import {
  CSRF_HEADER,
  FILE_NAME_HEADER,
  TOTP_PERIOD_SECONDS,
  auditVerifyResponseSchema,
  mfaEnrolledResponseSchema,
  mfaEnrollmentResponseSchema,
  sessionResponseSchema,
  userResponseSchema,
} from '../contract';
import { describePg, pgTestUrl } from '../testing/pg/env';
import { testDatabasePrefix, withDatabase } from '../testing/pg/scratch';
import { samplePdf } from '../uploads/testing/samples';
import { checkKeyFileLocked, lockKeyFile } from './key-acl';
import { loadSecretKey } from './secret-key';
import { suiteTempDir } from '../testing/temp-dir';

const tempDir = suiteTempDir();

// The installed start, end to end: a database provisioned with D1's functions on
// TEST_DATABASE_URL and migrated by `db:migrate --app-role` as its owner, as the installer does;
// an install.json and the database password file in a temp data folder; and the real
// `src/server.ts` in installed mode on the app's limited role, on ports 3222–3228 (sprint
// installer's S2 range, 3220–3229).

const apiRoot = resolve(import.meta.dirname, '..', '..');
const adminUrl = (): string => pgTestUrl() ?? '';
const onWindows = process.platform === 'win32';
const USERS_SID = 'S-1-5-32-545';

/** How a spawned server ended. */
interface ServerExit {
  status: number | null;
  signal: NodeJS.Signals | null;
  error?: Error | undefined;
}

function exitReport(exit: ServerExit, output: string): string {
  const error = exit.error === undefined ? 'none' : `${exit.error.name}: ${exit.error.message}`;
  return `status ${String(exit.status)}, signal ${String(exit.signal)}, error ${error}\n${output}`;
}

interface Install {
  options: ProvisionOptions;
  /** The admin's URL on the install's database. */
  adminDbUrl: string;
  ownerUrl: string;
  /** A role with the test admin's powers (superuser, or CREATEDB), signing in by password. */
  admin: { role: string; password: string; superuser: boolean };
}

let install: Install;
/** Whether `install` was made, so the cleanup knows what to drop. */
let provisioned = false;
/** Whether `install.admin.role` was made, so the cleanup knows to drop it. */
let adminRoleMade = false;
let webDist = '';
const dirs: string[] = [];

function roleUrl(database: string, role: string, password: string): string {
  const url = new URL(withDatabase(adminUrl(), database));
  url.username = role;
  url.password = password;
  return url.toString();
}

/** What the spawned tools and servers get from this process's environment, and nothing else. */
function baseEnv(): Record<string, string> {
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? '',
    SYSTEMROOT: process.env.SYSTEMROOT ?? '',
  };
  // The key's lock reads its ACL through a scratch file in the temp folder (`icacls /save`).
  for (const name of ['TEMP', 'TMP', 'TMPDIR']) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  return env;
}

describePg('the installed start', () => {
  beforeAll(async () => {
    const prefix = testDatabasePrefix();
    const options: ProvisionOptions = {
      database: `${prefix}_inst`,
      owner: `${prefix}_owner`,
      ownerPassword: randomBytes(20).toString('hex'),
      app: `${prefix}_app`,
      appPassword: randomBytes(20).toString('hex'),
    };
    await provisionDatabase(adminUrl(), options);
    provisioned = true;
    // The test admin's own password may be anything (CI's is its user name), and an installed
    // start takes only a password file of 32 to 128 letters and digits: a role of its own
    // stands in for it.
    const admin = {
      role: `${prefix}_admin`,
      password: randomBytes(20).toString('hex'),
      superuser: false,
    };
    const adminSql = postgres(adminUrl(), { max: 1, onnotice: () => undefined });
    try {
      const [me] = await adminSql<{ rolsuper: boolean }[]>`select rolsuper from pg_roles
        where rolname = current_user`;
      admin.superuser = me?.rolsuper === true;
      await adminSql.unsafe(
        `CREATE ROLE "${admin.role}" LOGIN ${admin.superuser ? 'SUPERUSER' : 'CREATEDB'} ` +
          `PASSWORD '${admin.password}'`,
      );
      adminRoleMade = true;
    } finally {
      await adminSql.end({ timeout: 5 });
    }
    install = {
      options,
      adminDbUrl: withDatabase(adminUrl(), options.database),
      ownerUrl: roleUrl(options.database, options.owner, options.ownerPassword),
      admin,
    };
    // As the installer: migrate as the owner, then grant the app role its rights.
    const migrated = spawnSync(
      process.execPath,
      ['--import', 'tsx', 'db/migrate.ts', '--app-role', options.app],
      {
        cwd: apiRoot,
        env: { ...baseEnv(), DATABASE_URL: install.ownerUrl },
        encoding: 'utf8',
        timeout: 100_000,
      },
    );
    expect(migrated.status, exitReport(migrated, `${migrated.stdout}${migrated.stderr}`)).toBe(0);

    // SERVE_WEB serves a built web app, so the servers get one with just an index.html.
    webDist = tempDir('installed-start-web');
    writeFileSync(join(webDist, 'index.html'), '<!doctype html><title>Rampart</title>');
  }, 120_000);

  afterAll(async () => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
    if (webDist !== '') rmSync(webDist, { recursive: true, force: true });
    if (!provisioned) return;
    const admin = postgres(adminUrl(), { max: 1, onnotice: () => undefined });
    try {
      await admin.unsafe(`DROP DATABASE IF EXISTS "${install.options.database}" WITH (FORCE)`);
      const roles = [install.options.app, install.options.owner];
      if (adminRoleMade) roles.push(install.admin.role);
      for (const role of roles) {
        await admin.unsafe(`DROP ROLE IF EXISTS "${role}"`);
      }
    } finally {
      await admin.end({ timeout: 5 });
    }
  });

  /** A pool on the install's database as the admin, closed after `fn`. */
  async function asAdmin<T>(fn: (sql: postgres.Sql) => Promise<T>, url = install.adminDbUrl) {
    const sql = postgres(url, { max: 1, onnotice: () => undefined });
    try {
      return await fn(sql);
    } finally {
      await sql.end({ timeout: 5 });
    }
  }

  /** What a start must leave as it found it: the migrations, the tables and their grants. */
  function schemaSnapshot() {
    return asAdmin(async (sql) => ({
      migrations: await sql`select id, hash, created_at::text from drizzle.__drizzle_migrations
        order by id`,
      tables: await sql`select n.nspname || '.' || c.relname as name, c.relacl::text as acl
        from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname in ('public', 'drizzle') order by 1`,
      audit: await sql`select count(*)::int as n from audit_event`,
    }));
  }

  /**
   * A new data folder as the installer leaves it: install.json, and the database password file
   * holding `password` (the app role's by default). Neither when `write` is false.
   */
  function dataFolder(write = true, password = install.options.appPassword): string {
    const dataDir = tempDir('installed-data');
    dirs.push(dataDir);
    if (write) {
      mkdirSync(join(dataDir, 'config'));
      writeFileSync(
        join(dataDir, 'config', 'install.json'),
        JSON.stringify({ schema: 1, dataDir }, null, 2),
      );
      writePasswordFile(dataDir, password);
    }
    return dataDir;
  }

  /** `<dataDir>/key/database-password`, made as Setup makes it: empty, locked, then written. */
  function writePasswordFile(dataDir: string, password: string): string {
    const path = join(dataDir, 'key', 'database-password');
    mkdirSync(join(dataDir, 'key'), { recursive: true });
    rmSync(path, { force: true });
    closeSync(openSync(path, 'wx'));
    lockKeyFile(path);
    writeFileSync(path, `${password}\n`);
    return path;
  }

  /**
   * What the installer's service sets: installed mode on the data folder, as `role` (the app
   * role by default) with no password in DATABASE_URL.
   */
  function installedEnv(dataDir: string, port: number, role = install.options.app) {
    return {
      ...baseEnv(),
      INSTALLED: 'true',
      RAMPART_DATA_DIR: dataDir,
      SERVE_WEB: 'true',
      WEB_DIST_PATH: webDist,
      API_PORT: String(port),
      DATABASE_URL: roleUrl(install.options.database, role, ''),
    };
  }

  /** Runs the real entry file until it exits; one that wrongly starts is killed after a minute. */
  function runToExit(env: Record<string, string>) {
    const result = spawnSync(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
      cwd: apiRoot,
      env,
      encoding: 'utf8',
      timeout: 60_000,
    });
    return { ...result, output: `${result.stdout}${result.stderr}` };
  }

  /** The real entry file, running until `stop()`; resolves once it listens, or rejects. */
  async function startServer(env: Record<string, string>) {
    const child = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
      cwd: apiRoot,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const chunks: string[] = [];
    const exited = new Promise<ServerExit>((done) => {
      child.once('error', (error) => {
        done({ status: null, signal: null, error });
      });
      child.once('close', (status, signal) => {
        done({ status, signal });
      });
    });
    const output = () => chunks.join('');
    await new Promise<void>((ready, failed) => {
      const timer = setTimeout(() => {
        failed(new Error(`the server did not listen within 60 s\n${output()}`));
      }, 60_000);
      const seen = (chunk: Buffer) => {
        chunks.push(chunk.toString());
        if (output().includes('Server listening')) {
          clearTimeout(timer);
          ready();
        }
      };
      child.stdout.on('data', seen);
      child.stderr.on('data', (chunk: Buffer) => chunks.push(chunk.toString()));
      void exited.then((exit) => {
        clearTimeout(timer);
        failed(new Error(`the server exited before it listened: ${exitReport(exit, output())}`));
      });
    });
    return {
      output,
      stop: async () => {
        child.kill();
        await exited;
      },
    };
  }

  /** The JSON log lines a server printed. */
  function logLines(output: string): Record<string, unknown>[] {
    return output
      .split(/\r?\n/)
      .filter((line) => line.startsWith('{'))
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  }

  /** The one fatal line a refused start prints, checked to name `rule` and hold no secret. */
  function expectRefusal(result: ReturnType<typeof runToExit>, rule: string, dataDir: string) {
    expect(result.status, exitReport(result, result.output)).toBe(1);
    const fatal = logLines(result.output).filter((line) => line.level === 60);
    expect(fatal, result.output).toHaveLength(1);
    expect(fatal[0]?.msg).toBe('api failed to start');
    expect(JSON.stringify(fatal[0])).toContain(`${rule}: `);
    for (const secret of [
      install.options.appPassword,
      install.options.ownerPassword,
      install.admin.password,
    ]) {
      expect(result.output).not.toContain(secret);
    }
    expect(result.output).not.toContain('database ready');
    return { fatal: JSON.stringify(fatal[0]), dataDir };
  }

  it('an installed server starts on its limited role', { timeout: 120_000 }, async () => {
    const PORT = 3222;
    const before = await schemaSnapshot();
    const dataDir = dataFolder();
    const server = await startServer(installedEnv(dataDir, PORT));
    try {
      const health = await fetch(`http://127.0.0.1:${String(PORT)}/api/health`);
      expect(health.status).toBe(200);
      // Every connection the server holds is the app role's.
      const roles = await asAdmin(
        (sql) => sql<{ role: string }[]>`select distinct usename::text as role from pg_stat_activity
          where datname = ${install.options.database} and pid <> pg_backend_pid()`,
      );
      expect(roles.map((row) => row.role)).toEqual([install.options.app]);
    } finally {
      await server.stop();
    }
    const lines = logLines(server.output());
    const ready = lines.find((line) => line.msg === 'database ready');
    expect(ready, server.output()).toMatchObject({ mode: 'installed', tls: false });
    expect(lines.find((line) => line.msg === 'file store opened')).toMatchObject({
      store: 'folder',
      path: join(dataDir, 'files'),
    });
    // It migrated nothing, chained nothing and granted nothing.
    expect(server.output()).not.toContain('migrations applied');
    expect(await schemaSnapshot()).toEqual(before);
    // The key was made under the data folder, locked.
    const keyPath = join(dataDir, 'key', 'rampart-secret.key');
    expect(checkKeyFileLocked(keyPath)).toEqual({ ok: true });
    const key = readFileSync(keyPath, 'utf8');
    for (const secret of [install.options.appPassword, install.options.ownerPassword]) {
      expect(server.output()).not.toContain(secret);
    }

    // The next start (a reboot) reads that key, passes its lock check and changes nothing.
    const again = await startServer(installedEnv(dataDir, PORT));
    await again.stop();
    expect(again.output()).toContain('database ready');
    expect(again.output()).not.toContain('created the secret key file');
    expect(readFileSync(keyPath, 'utf8')).toBe(key);
    expect(await schemaSnapshot()).toEqual(before);
  });

  it('every flow works on the limited role', { timeout: 120_000 }, async () => {
    const dataDir = dataFolder();
    const server = await startServer(installedEnv(dataDir, 3223));
    try {
      await everyFlow('http://127.0.0.1:3223');
    } catch (error) {
      throw new Error(`${String(error)}\n--- server output ---\n${server.output()}`, {
        cause: error,
      });
    } finally {
      await server.stop();
    }
    // The uploads went to the data folder.
    expect(readdirSync(join(dataDir, 'files')).length).toBeGreaterThan(0);
  });

  it(
    'an installed server starts with its password from the file',
    { timeout: 120_000 },
    async () => {
      const PORT = 3228;
      const dataDir = dataFolder();
      const env = installedEnv(dataDir, PORT);
      // The service's settings name the app role with no password, and nothing else hands it
      // one: no PGPASSWORD, no password file of libpq's.
      expect(new URL(env.DATABASE_URL).password).toBe('');
      expect(Object.keys(env).filter((name) => name.startsWith('PG'))).toEqual([]);
      const server = await startServer(env);
      try {
        const health = await fetch(`http://127.0.0.1:${String(PORT)}/api/health`);
        expect(health.status).toBe(200);
        const roles = await asAdmin(
          (sql) => sql<{ role: string }[]>`select distinct usename::text as role
            from pg_stat_activity
            where datname = ${install.options.database} and pid <> pg_backend_pid()`,
        );
        expect(roles.map((row) => row.role)).toEqual([install.options.app]);
      } finally {
        await server.stop();
      }
      const output = server.output();
      expect(logLines(output).find((line) => line.msg === 'database ready')).toMatchObject({
        mode: 'installed',
      });
      // No log line holds the password, whole or URL-encoded.
      expect(output).not.toContain(install.options.appPassword);
      expect(output).not.toContain(encodeURIComponent(install.options.appPassword));

      // A well-formed password the database refuses (28P01) stops the start at once, with no
      // wait, wherever the test server checks passwords (a trust-only server can't refuse one).
      const wrong = randomBytes(20).toString('hex');
      const probe = postgres(roleUrl(install.options.database, install.options.app, wrong), {
        max: 1,
        onnotice: () => undefined,
      });
      const refusesWrongPassword = await probe`select 1`.then(
        () => false,
        (error: unknown) => (error as { code?: unknown }).code === '28P01',
      );
      await probe.end({ timeout: 5 });
      if (refusesWrongPassword) {
        const refusedDir = dataFolder(true, wrong);
        const startedAt = Date.now();
        const result = runToExit(installedEnv(refusedDir, PORT));
        const { fatal } = expectRefusal(result, 'installed-database-password', refusedDir);
        expect(fatal).toContain('28P01');
        expect(fatal).toContain('run Setup again and choose Repair');
        expect(result.output).not.toContain('waiting for the database');
        expect(result.output).not.toContain(wrong);
        expect(Date.now() - startedAt).toBeLessThan(30_000);
      }
    },
  );

  it(
    'installed-data-dir refuses a folder Rampart wasn’t installed in',
    { timeout: 120_000 },
    () => {
      const cases: [string, (dataDir: string) => void][] = [
        ['missing', () => undefined],
        [
          'unreadable',
          (dataDir) => {
            // A folder where the file belongs can't be read as one, on every OS and account.
            mkdirSync(join(dataDir, 'config', 'install.json'), { recursive: true });
          },
        ],
        [
          'schema 2',
          (dataDir) => {
            mkdirSync(join(dataDir, 'config'));
            writeFileSync(
              join(dataDir, 'config', 'install.json'),
              JSON.stringify({ schema: 2, dataDir }),
            );
          },
        ],
        [
          'another folder',
          (dataDir) => {
            mkdirSync(join(dataDir, 'config'));
            writeFileSync(
              join(dataDir, 'config', 'install.json'),
              JSON.stringify({ schema: 1, dataDir: join(tmpdir(), 'rampart-somewhere-else') }),
            );
          },
        ],
      ];
      for (const [label, prepare] of cases) {
        const dataDir = dataFolder(false);
        prepare(dataDir);
        const result = runToExit(installedEnv(dataDir, 3224));
        const { fatal } = expectRefusal(result, 'installed-data-dir', dataDir);
        expect(fatal, label).toContain('run Setup again and choose Repair');
        // No key file, and nothing else, was made.
        expect(existsSync(join(dataDir, 'key')), label).toBe(false);
        expect(
          readdirSync(dataDir).filter((name) => name !== 'config'),
          label,
        ).toEqual([]);
      }
    },
  );

  /**
   * Whether this computer has a restore task the real starter could start: Setup's, on a PC it
   * installed. Read only (`schtasks /query`); off Windows there is no task to start.
   */
  function restoreTaskExists(): boolean {
    if (!onWindows) return false;
    const schtasks = win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'schtasks');
    const query = spawnSync(`${schtasks}.exe`, ['/query', '/tn', '\\Rampart\\Rampart restore'], {
      windowsHide: true,
      timeout: 30_000,
    });
    return query.status === 0;
  }

  it('installed-restore-unfinished holds the start', { timeout: 120_000 }, (context) => {
    // The real starter runs `schtasks /run` on the restore task: only where there is no such
    // task (every CI runner of this suite, a developer's PC), so nothing is ever started. Where
    // Setup made one, this test skips and the unit suite covers the rule.
    if (restoreTaskExists()) {
      context.skip('this computer has a Rampart restore task, which this test must not start');
    }
    // A restore cut short at `keys`, as the restore task's journal records it: the start is
    // held, naming the task it couldn't start.
    const dataDir = dataFolder();
    mkdirSync(join(dataDir, 'restore-journal'));
    writeFileSync(
      join(dataDir, 'restore-journal', 'journal.json'),
      JSON.stringify({
        schema: 1,
        backupId: '6f1c1e2a-3b4c-4d5e-8f60-718293a4b5c6',
        startedAt: '2026-12-05T10:00:00.000Z',
        at: '2026-12-05T10:01:00.000Z',
        step: 'keys',
        added: [],
        keys: [{ name: 'rampart-secret.key', kept: false }],
      }),
    );
    const result = runToExit(installedEnv(dataDir, 3229));
    const { fatal } = expectRefusal(result, 'installed-restore-unfinished', dataDir);
    expect(fatal).toContain('cut short');
    expect(fatal).toContain('Rampart restore');
    // The key was neither read nor made: the journal is read before it.
    expect(readdirSync(join(dataDir, 'key'))).toEqual(['database-password']);
  });

  it('installed-key-not-locked', { timeout: 120_000 }, () => {
    const dataDir = dataFolder();
    const keyPath = join(dataDir, 'key', 'rampart-secret.key');
    // A key made locked, as a first start makes it, then opened to another account.
    loadSecretKey({ hosted: false, secretKeyHex: null, secretKeyPath: keyPath });
    if (onWindows) {
      const icacls = win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'icacls.exe');
      const granted = spawnSync(icacls, [keyPath, '/grant', `*${USERS_SID}:(R)`], {
        encoding: 'utf8',
      });
      expect(granted.status, granted.stdout).toBe(0);
    } else {
      chmodSync(keyPath, 0o644);
    }
    const result = runToExit(installedEnv(dataDir, 3225));
    const { fatal } = expectRefusal(result, 'installed-key-not-locked', dataDir);
    expect(fatal).toContain(onWindows ? USERS_SID : 'mode 0644');
    expect(fatal).toContain(JSON.stringify(keyPath).slice(1, -1));
    // It stopped before the file store and the database, and left the file as it found it:
    // an existing key is never re-locked.
    expect(result.output).not.toContain('file store opened');
    expect(checkKeyFileLocked(keyPath).ok).toBe(false);
  });

  it('installed-limited-role refuses the owner and a superuser', { timeout: 120_000 }, () => {
    const { admin } = install;
    const logins: [string, string, string, string][] = [
      ['the owner', install.options.owner, install.options.ownerPassword, `owns`],
      [
        'an admin',
        admin.role,
        admin.password,
        admin.superuser ? 'is a superuser' : 'can create databases',
      ],
    ];
    for (const [label, role, password, says] of logins) {
      const dataDir = dataFolder(true, password);
      const result = runToExit(installedEnv(dataDir, 3226, role));
      const { fatal } = expectRefusal(result, 'installed-limited-role', dataDir);
      expect(fatal, label).toContain(`${role} ${says}`);
      expect(result.output, label).toContain('file store opened');
      if (label === 'the owner') expect(fatal).toMatch(/and \d+ more objects it owns/);
    }
  });

  it('installed-schema-not-current', { timeout: 120_000 }, async () => {
    const [newest] = await asAdmin(
      (sql) => sql<{ id: number; hash: string; created_at: string }[]>`
        select id, hash, created_at::text from drizzle.__drizzle_migrations
        order by id desc limit 1`,
      install.ownerUrl,
    );
    if (newest === undefined) return expect.unreachable('the install has no migrations');
    const cases: [string, string, () => Promise<unknown>, () => Promise<unknown>][] = [
      [
        'behind',
        'is behind',
        () =>
          asAdmin(
            (sql) => sql`delete from drizzle.__drizzle_migrations where id = ${newest.id}`,
            install.ownerUrl,
          ),
        () =>
          asAdmin(
            (sql) => sql`insert into drizzle.__drizzle_migrations (id, hash, created_at)
              values (${newest.id}, ${newest.hash}, ${newest.created_at})`,
            install.ownerUrl,
          ),
      ],
      [
        'ahead',
        'is ahead',
        () =>
          asAdmin(
            (sql) => sql`insert into drizzle.__drizzle_migrations (hash, created_at)
              values (${'f'.repeat(64)}, ${String(Date.now() + 86_400_000)})`,
            install.ownerUrl,
          ),
        () =>
          asAdmin(
            (sql) => sql`delete from drizzle.__drizzle_migrations where hash = ${'f'.repeat(64)}`,
            install.ownerUrl,
          ),
      ],
    ];
    for (const [label, says, tamper, restore] of cases) {
      await tamper();
      try {
        const before = await schemaSnapshot();
        const dataDir = dataFolder();
        const result = runToExit(installedEnv(dataDir, 3227));
        const { fatal } = expectRefusal(result, 'installed-schema-not-current', dataDir);
        expect(fatal, label).toContain(says);
        // Nothing migrated: the database is exactly as the start found it.
        expect(await schemaSnapshot(), label).toEqual(before);
      } finally {
        await restore();
      }
    }
  });
});

// ---------- the flows, over HTTP, as a browser would send them ----------

interface Answer {
  status: number;
  body: unknown;
  text: string;
}

/** One browser: its cookies and its session's CSRF token. */
class Browser {
  private readonly cookies = new Map<string, string>();
  csrf = '';

  constructor(private readonly origin: string) {}

  cookieNames(): string[] {
    return [...this.cookies.keys()];
  }

  async send(
    method: string,
    path: string,
    body?: unknown,
    upload?: { bytes: Uint8Array; fileName: string },
  ): Promise<Answer> {
    const headers: Record<string, string> = {};
    if (this.cookies.size > 0) {
      headers.cookie = [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ');
    }
    if (method !== 'GET' && this.csrf !== '') headers[CSRF_HEADER] = this.csrf;
    let payload: string | Buffer | undefined;
    if (upload !== undefined) {
      headers['content-type'] = 'application/octet-stream';
      headers[FILE_NAME_HEADER] = encodeURIComponent(upload.fileName);
      payload = Buffer.from(upload.bytes);
    } else if (body !== undefined) {
      headers['content-type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const response = await fetch(`${this.origin}${path}`, {
      method,
      headers,
      ...(payload === undefined ? {} : { body: payload }),
    });
    for (const line of response.headers.getSetCookie()) {
      const [pair = ''] = line.split(';');
      const at = pair.indexOf('=');
      const name = pair.slice(0, at).trim();
      const value = pair.slice(at + 1).trim();
      if (value === '' || /max-age=0/i.test(line)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    const text = await response.text();
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
    return { status: response.status, body: parsed, text };
  }

  /** A request that must answer `status`, failing with what it answered instead. */
  async expect(
    status: number,
    method: string,
    path: string,
    body?: unknown,
    upload?: { bytes: Uint8Array; fileName: string },
  ): Promise<unknown> {
    const answer = await this.send(method, path, body, upload);
    if (answer.status !== status) {
      throw new Error(
        `${method} ${path} answered ${String(answer.status)}, not ${String(status)}: ${answer.text}`,
      );
    }
    return answer.body;
  }

  /** Takes the session's CSRF token from a session answer. */
  session(body: unknown) {
    const session = sessionResponseSchema.parse(body);
    this.csrf = session.csrfToken ?? '';
    return session;
  }
}

const STEP_MS = TOTP_PERIOD_SECONDS * 1000;
const usedSteps = new Map<string, number>();

/** A code for `secret` no earlier call used: each step is accepted once per user. */
async function nextCode(secret: string): Promise<string> {
  const key = base32Decode(secret);
  for (;;) {
    const now = new Date();
    const step = totpStep(now);
    const last = usedSteps.get(secret) ?? -1;
    const use = step > last ? step : step + 1 > last ? step + 1 : null;
    if (use !== null) {
      usedSteps.set(secret, use);
      return totpAt(key, new Date(use * STEP_MS));
    }
    await new Promise((done) => setTimeout(done, STEP_MS - (now.getTime() % STEP_MS) + 50));
  }
}

/** Enrolls the browser's session in two-step sign-in; returns the secret. */
async function enroll(browser: Browser): Promise<string> {
  const { secret } = mfaEnrollmentResponseSchema.parse(
    await browser.expect(200, 'POST', '/api/session/mfa/enroll'),
  );
  const enrolled = mfaEnrolledResponseSchema.parse(
    await browser.expect(200, 'POST', '/api/session/mfa/enroll/confirm', {
      code: await nextCode(secret),
    }),
  );
  browser.csrf = enrolled.csrfToken ?? browser.csrf;
  expect(enrolled.mfa).toBe('none');
  return secret;
}

/** The date `days` from today, as the api's date fields take it. */
function inDays(days: number): string {
  return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
}

/**
 * Every flow a shop uses, on an installed server: each write goes through the limited role, so a
 * right the matrix lacks answers 500 here.
 */
async function everyFlow(origin: string): Promise<void> {
  const admin = new Browser(origin);
  const email = 'owner@shop.example';
  // nosemgrep: generic.secrets.security.detected-generic-secret.detected-generic-secret — a made-up test value, not a secret
  const password = 'installed flow password 9'; // gitleaks:allow

  // Setup and MFA enrolment, on the __Host- Secure cookie installed mode sends.
  expect(admin.session(await admin.expect(200, 'GET', '/api/session')).setupRequired).toBe(true);
  const setUp = admin.session(
    await admin.expect(201, 'POST', '/api/setup', { email, displayName: 'Owner', password }),
  );
  expect(setUp.mfa).toBe('enroll');
  expect(admin.cookieNames()).toEqual(['__Host-rampart_session']);
  const adminSecret = await enroll(admin);

  // An assessment write, then a POA&M item on the requirement it left not met.
  await admin.expect(200, 'PUT', `/api/assessment/objectives/${encodeURIComponent('3.1.3[a]')}`, {
    status: 'not_met',
    note: null,
  });
  await admin.expect(201, 'POST', '/api/poam', {
    requirementId: 'AC.L2-3.1.3',
    plan: 'Control the flow of CUI with the firewall rules.',
    due: inDays(60),
  });

  // An evidence and a policy upload, each read back.
  const evidence = (await admin.expect(201, 'POST', '/api/evidence', {
    title: 'Firewall export',
    description: null,
    containsCui: false,
  })) as { item: { id: string } };
  const pdf = samplePdf();
  await admin.expect(201, 'POST', `/api/evidence/${evidence.item.id}/versions`, undefined, {
    bytes: pdf,
    fileName: 'firewall.pdf',
  });
  await admin.expect(200, 'GET', `/api/evidence/${evidence.item.id}/versions/1/file`);
  const policy = (await admin.expect(201, 'POST', '/api/policies', {
    title: 'Access control policy',
    description: null,
  })) as { item: { id: string } };
  await admin.expect(201, 'POST', `/api/policies/${policy.item.id}/versions`, undefined, {
    bytes: pdf,
    fileName: 'access-control.pdf',
  });
  await admin.expect(200, 'GET', `/api/policies/${policy.item.id}/versions/1/file`);

  // An SSP role.
  await admin.expect(201, 'POST', '/api/ssp/roles', {
    title: 'Machinist',
    userCount: 4,
    privileged: false,
  });

  // The sign-in notice.
  await admin.expect(200, 'PUT', '/api/settings/sign-in-notice', {
    text: 'This system is for authorized use only.',
  });

  // Lock and unlock.
  await admin.expect(204, 'POST', '/api/session/lock');
  await admin.expect(423, 'GET', '/api/assessment');
  admin.session(await admin.expect(200, 'POST', '/api/session/unlock', { password }));
  await admin.expect(200, 'GET', '/api/assessment');

  // A second user, enrolled, whose two-step sign-in the admin resets.
  const worker = new Browser(origin);
  const workerEmail = 'machinist@shop.example';
  // nosemgrep: generic.secrets.security.detected-generic-secret.detected-generic-secret — a made-up test value, not a secret
  const workerPassword = 'temporary machinist pw 4'; // gitleaks:allow
  const created = userResponseSchema.parse(
    await admin.expect(201, 'POST', '/api/users', {
      email: workerEmail,
      displayName: 'Machinist',
      role: 'contributor',
      password: workerPassword,
    }),
  );
  const notice = worker.session(await worker.expect(200, 'GET', '/api/session')).signInNotice;
  expect(notice).not.toBeNull();
  const workerIn = worker.session(
    await worker.expect(200, 'POST', '/api/session', {
      email: workerEmail,
      password: workerPassword,
      noticeDigest: notice?.digest,
    }),
  );
  expect(workerIn.mfa).toBe('enroll');
  await enroll(worker);
  const reset = userResponseSchema.parse(
    await admin.expect(200, 'POST', `/api/users/${created.user.id}/mfa/reset`),
  );
  expect(reset.user.mfaEnrolled).toBe(false);
  // The reset ended the worker's sessions.
  expect(worker.session(await worker.expect(200, 'GET', '/api/session')).user).toBeNull();

  // Sign-out, then signing in again through the notice and the code.
  await admin.expect(204, 'DELETE', '/api/session');
  expect(admin.cookieNames()).toEqual([]);
  const signedOut = admin.session(await admin.expect(200, 'GET', '/api/session'));
  expect(signedOut.user).toBeNull();
  const again = admin.session(
    await admin.expect(200, 'POST', '/api/session', {
      email,
      password,
      noticeDigest: signedOut.signInNotice?.digest,
    }),
  );
  expect(again.mfa).toBe('challenge');
  admin.session(
    await admin.expect(200, 'POST', '/api/session/mfa/verify', {
      code: await nextCode(adminSecret),
    }),
  );

  // Verify: every event those flows wrote is in the chain.
  const verified = auditVerifyResponseSchema.parse(
    await admin.expect(200, 'GET', '/api/audit/verify'),
  );
  expect(verified).toMatchObject({ ok: true, firstBroken: null });
  expect(verified.checked).toBeGreaterThan(10);
}
