import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import postgres from 'postgres';
import { afterEach, expect, it } from 'vitest';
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
    if (adminPassword !== '') secrets.push(adminPassword);
    // The names are meant to be printed, and a short admin password (CI's is `rampart`) can be
    // part of them; so they are taken out first, and any secret left in the output is a leak.
    const expectNoSecret = (output: string, label: string) => {
      const withoutNames = Object.values(names).reduce(
        (text, name) => text.replaceAll(name, '<name>'),
        output,
      );
      for (const secret of secrets) {
        expect(withoutNames.includes(secret), `${label}: ${output}`).toBe(false);
      }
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
});
