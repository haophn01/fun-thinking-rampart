import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import postgres from 'postgres';
import { afterEach, describe, expect, it } from 'vitest';
import { describePg, pgTestUrl } from '../src/testing/pg/env';
import { testDatabasePrefix } from '../src/testing/pg/scratch';

const apiRoot = join(import.meta.dirname, '..');
const adminUrl = (): string => pgTestUrl() ?? '';

const made: { database: string; roles: string[] }[] = [];
afterEach(async () => {
  const admin = postgres(adminUrl(), { max: 1, onnotice: () => undefined });
  try {
    for (const { database, roles } of made.splice(0)) {
      await admin.unsafe(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
      for (const role of roles) await admin.unsafe(`DROP ROLE IF EXISTS "${role}"`);
    }
  } finally {
    await admin.end({ timeout: 5 });
  }
});

/** Runs `db:provision` as the installer would, with only the environment it needs. */
function provision(
  args: string[],
  env: Record<string, string>,
): { status: number | null; output: string } {
  const result = spawnSync(process.execPath, ['--import', 'tsx', 'db/provision.ts', ...args], {
    cwd: apiRoot,
    env: { PATH: process.env.PATH ?? '', SYSTEMROOT: process.env.SYSTEMROOT ?? '', ...env },
    encoding: 'utf8',
    timeout: 100_000,
  });
  return {
    status: result.status,
    output: `${result.stdout}${result.stderr}${result.error ? String(result.error) : ''}`,
  };
}

interface LeakCheck {
  /** Never in the output at all: the generated passwords, the admin URL, any Postgres URL. */
  secrets: string[];
  /** The admin URL's password, which may be short and an ordinary word (CI's is `rampart`). */
  adminPassword: string;
  /** What the command is meant to print, taken out of the output first. */
  names: string[];
}

/**
 * Where a leak would show `password`: in a URL (`:<pw>@`), as a password setting's value
 * (`password=<pw>`, `"password":"<pw>"`, `PGPASSWORD=<pw>`), or as a whole JSON string value
 * (`"admin":"<pw>"`). A short password that is only part of a word (CI's `rampart`, in the repo's
 * path `fun-thinking-rampart`) is not one of these, nor is it quoted inside a message (CI's admin
 * database is `rampart` too, and an error may name it).
 */
function adminPasswordShapes(password: string): RegExp[] {
  const pw = password.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return [
    new RegExp(`:${pw}@`),
    new RegExp(`password["']?\\s*[=:]\\s*\\\\?["']?${pw}(?![\\w-])`, 'i'),
    new RegExp(`[:,[]\\s*"${pw}"`),
  ];
}

/** Each secret `output` leaks, by what it is; empty when it leaks none. */
function leaks(output: string, { secrets, adminPassword, names }: LeakCheck): string[] {
  const text = names.reduce((rest, name) => rest.replaceAll(name, '<name>'), output);
  const found = secrets.filter((secret) => text.includes(secret));
  if (adminPassword !== '' && adminPasswordShapes(adminPassword).some((at) => at.test(text))) {
    found.push('the admin password');
  }
  return found;
}

describe('the db:provision leak check', () => {
  const check = (output: string) =>
    leaks(output, {
      secrets: ['postgres://'],
      adminPassword: 'rampart',
      names: ['rampart_t_1_cli'],
    });

  it('a short admin password that is part of a path or a name is not a leak', () => {
    // CI's refusal, logged with its stack: the repo is named fun-thinking-rampart.
    const stack = (root: string, sep: string) =>
      [root, 'apps', 'api', 'db', 'pg', 'roles.ts:214:33'].join(sep);
    for (const root of [
      '/home/runner/work/fun-thinking-rampart/fun-thinking-rampart',
      'D:\\a\\fun-thinking-rampart\\fun-thinking-rampart',
    ]) {
      const sep = root.startsWith('/') ? '/' : '\\';
      const line = JSON.stringify({
        level: 60,
        err: {
          type: 'RoleSetupError',
          message: 'the database rampart_t_1_cli already exists',
          stack: `RoleSetupError: the database rampart_t_1_cli already exists\n    at provisionDatabase (${stack(root, sep)})`,
        },
        msg: 'provisioning failed',
      });
      expect(line).toContain('fun-thinking-rampart');
      expect(check(line), line).toEqual([]);
    }
    expect(check('{"msg":"database provisioned","owner":"rampart_owner"}')).toEqual([]);
    expect(check('{"msg":"refused","reason":"the database \\"rampart\\" is busy"}')).toEqual([]);
  });

  it('the admin password is a leak wherever a leak would show it', () => {
    for (const output of [
      'connecting to admin:rampart@127.0.0.1:5432',
      'password=rampart host=127.0.0.1',
      'PGPASSWORD=rampart',
      '{"msg":"connecting","password":"rampart"}',
      "{ password: 'rampart' }",
      '{"msg":"refused","value":"rampart"}',
      '{"msg":"connecting","args":["-U","admin","rampart"]}',
    ]) {
      expect(check(output), output).toEqual(['the admin password']);
    }
    expect(check('see postgres://admin@host')).toEqual(['postgres://']);
  });
});

describePg('the db:provision command', () => {
  // Spawns tsx; Windows CI needs far more than vitest's 5 s.
  it('db:provision prints no password', { timeout: 120_000 }, async () => {
    const prefix = testDatabasePrefix();
    const names = { database: `${prefix}_cli`, owner: `${prefix}_owner`, app: `${prefix}_app` };
    made.push({ database: names.database, roles: [names.app, names.owner] });
    const ownerPassword = randomBytes(24).toString('hex');
    const appPassword = randomBytes(24).toString('hex');
    const env = {
      DATABASE_ADMIN_URL: adminUrl(),
      RAMPART_DB_OWNER_PASSWORD: ownerPassword,
      RAMPART_DB_APP_PASSWORD: appPassword,
    };
    const args = ['--database', names.database, '--owner', names.owner, '--app', names.app];
    const adminPassword = decodeURIComponent(new URL(adminUrl()).password);
    const secrets = [ownerPassword, appPassword, adminUrl(), 'postgres://', 'postgresql://'];
    const expectNoSecret = (output: string, label: string) => {
      expect(
        leaks(output, { secrets, adminPassword, names: Object.values(names) }),
        `${label}: ${output}`,
      ).toEqual([]);
    };

    const first = provision(args, env);
    expect(first.status, first.output).toBe(0);
    const lines = first.output
      .split(/\r?\n/)
      .filter((line) => line.startsWith('{'))
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(
      lines.find((line) => line.msg === 'database provisioned'),
      first.output,
    ).toMatchObject(names);
    expectNoSecret(first.output, 'provisioned');
    const admin = postgres(adminUrl(), { max: 1, onnotice: () => undefined });
    try {
      expect(
        await admin`select (select count(*)::int from pg_database where datname = ${names.database})
          as databases,
          (select count(*)::int from pg_roles where rolname in (${names.owner}, ${names.app}))
          as roles`,
      ).toEqual([{ databases: 1, roles: 2 }]);
    } finally {
      await admin.end({ timeout: 5 });
    }

    // A refusal exits 1, says why, and still prints no secret: it all exists already.
    const again = provision(args, env);
    expect(again.status, again.output).toBe(1);
    expect(again.output).toContain(`the database ${names.database} already exists`);
    expectNoSecret(again.output, 'already exists');

    // A bad password is refused without being printed; so is a missing setting.
    const shortPassword = 'Ab3'.repeat(5);
    secrets.push(shortPassword);
    const bad = provision(args, { ...env, RAMPART_DB_APP_PASSWORD: shortPassword });
    expect(bad.status, bad.output).toBe(1);
    expect(bad.output).toContain("the app role's password must be 32 to 128 letters and digits");
    expectNoSecret(bad.output, 'bad password');
    const missing = provision(args, { ...env, RAMPART_DB_OWNER_PASSWORD: '' });
    expect(missing.status, missing.output).toBe(1);
    expect(missing.output).toContain('not set: RAMPART_DB_OWNER_PASSWORD');
    expectNoSecret(missing.output, 'missing setting');

    // An unknown flag exits 1 with the usage, before anything connects.
    const unknown = provision(['--bogus'], env);
    expect(unknown.status, unknown.output).toBe(1);
    expect(unknown.output).toContain('usage: db:provision');
    expectNoSecret(unknown.output, 'unknown flag');
  });

  it('db:provision --backup-role prints names only', { timeout: 180_000 }, async () => {
    const prefix = testDatabasePrefix();
    const names = {
      database: `${prefix}_bk`,
      owner: `${prefix}_owner`,
      app: `${prefix}_app`,
      backup: `${prefix}_backup`,
    };
    // The backup role is dropped last: its CONNECT goes with the database.
    made.push({ database: names.database, roles: [names.app, names.owner, names.backup] });
    const ownerPassword = randomBytes(24).toString('hex');
    const appPassword = randomBytes(24).toString('hex');
    const backupPassword = randomBytes(24).toString('hex');
    const args = ['--database', names.database, '--owner', names.owner, '--app', names.app];
    args.push('--backup-role', names.backup);
    const adminPassword = decodeURIComponent(new URL(adminUrl()).password);
    const secrets = [
      ownerPassword,
      appPassword,
      backupPassword,
      adminUrl(),
      'postgres://',
      'postgresql://',
    ];
    const expectNoSecret = (output: string, label: string) => {
      expect(
        leaks(output, { secrets, adminPassword, names: Object.values(names) }),
        `${label}: ${output}`,
      ).toEqual([]);
    };
    const logged = (output: string) =>
      output
        .split(/\r?\n/)
        .filter((line) => line.startsWith('{'))
        .map((line) => JSON.parse(line) as Record<string, unknown>);
    const facts = async () => {
      const admin = postgres(adminUrl(), { max: 1, onnotice: () => undefined });
      try {
        const [row] = await admin<Record<string, unknown>[]>`
          select (select count(*)::int from pg_database where datname = ${names.database})
              as databases,
            (select string_agg(rolname || ' ' || rolpassword, ',' order by rolname)
              from pg_authid where rolname in (${names.owner}, ${names.app}, ${names.backup}))
              as roles,
            (select has_database_privilege(${names.backup}, ${names.database}, 'CONNECT')
              where exists(select 1 from pg_roles where rolname = ${names.backup})) as connect`;
        return row;
      } finally {
        await admin.end({ timeout: 5 });
      }
    };

    // A new install: the database, its two roles and the backup role, in one run.
    const env = {
      DATABASE_ADMIN_URL: adminUrl(),
      RAMPART_DB_OWNER_PASSWORD: ownerPassword,
      RAMPART_DB_APP_PASSWORD: appPassword,
      RAMPART_DB_BACKUP_PASSWORD: backupPassword,
    };
    const first = provision(args, env);
    expect(first.status, first.output).toBe(0);
    expectNoSecret(first.output, 'new install');
    const lines = logged(first.output);
    expect(lines.find((line) => line.msg === 'database provisioned')).toMatchObject({
      database: names.database,
      owner: names.owner,
      app: names.app,
    });
    expect(lines.find((line) => line.msg === 'backup role ready')).toMatchObject({
      database: names.database,
      backup: names.backup,
      created: true,
      passwordSet: true,
    });
    const after = await facts();
    expect(after).toMatchObject({ databases: 1, connect: true });

    // An existing install needs only the admin URL and the backup role's password, and a rerun
    // changes nothing.
    const existing = {
      DATABASE_ADMIN_URL: adminUrl(),
      RAMPART_DB_BACKUP_PASSWORD: backupPassword,
    };
    const again = provision(args, existing);
    expect(again.status, again.output).toBe(0);
    expectNoSecret(again.output, 'existing install');
    expect(logged(again.output).find((line) => line.msg === 'database provisioned')).toBe(
      undefined,
    );
    expect(logged(again.output).find((line) => line.msg === 'backup role ready')).toMatchObject({
      created: false,
      passwordSet: false,
      repaired: [],
    });
    expect(await facts()).toEqual(after);

    // Without its password the backup role is refused by name, before anything connects.
    const missing = provision(args, { DATABASE_ADMIN_URL: adminUrl() });
    expect(missing.status, missing.output).toBe(1);
    expect(missing.output).toContain('not set: RAMPART_DB_BACKUP_PASSWORD');
    expectNoSecret(missing.output, 'missing backup password');
    expect(await facts()).toEqual(after);
  });
});
