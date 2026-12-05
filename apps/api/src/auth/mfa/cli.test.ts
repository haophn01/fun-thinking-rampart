import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { asc, sql } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { runPgMigrations } from '../../../db/pg/migrate';
import { openPgDb, type AppDb } from '../../db';
import { auditEvent, mfaRecoveryCode, session, user } from '../../db/tables';
import { verifyAuditChain } from '../../audit/chain';
import { leaseDatabase, type Lease } from '../../testing/pg/databases';
import { requireTestDatabaseUrl } from '../../testing/pg/env';
import {
  createScratchDatabase,
  withDatabase,
  type ScratchDatabase,
} from '../../testing/pg/scratch';

const apiRoot = resolve(import.meta.dirname, '..', '..', '..');
const repoRoot = resolve(apiRoot, '..', '..');
const SEALED = 'v1.sealed-secret-not-real';
const NOW = '2026-11-23T09:00:00.000Z';

const leases: Lease[] = [];
const scratches: ScratchDatabase[] = [];
afterEach(async () => {
  for (const lease of leases.splice(0)) await lease.release();
  for (const scratch of scratches.splice(0)) await scratch.drop();
});

function runCli(databaseUrl: string | null, args: string[]) {
  const result = spawnSync(process.execPath, ['--import', 'tsx', 'src/auth/mfa/cli.ts', ...args], {
    cwd: apiRoot,
    env: {
      PATH: process.env.PATH ?? '',
      SYSTEMROOT: process.env.SYSTEMROOT ?? '',
      ...(databaseUrl === null ? {} : { DATABASE_URL: databaseUrl }),
    },
    encoding: 'utf8',
    timeout: 60_000,
  });
  return { status: result.status, out: `${result.stdout}${result.stderr}` };
}

interface Seed {
  url: string;
  ada: string;
  bob: string;
  cy: string;
}

/** A migrated DB: Ada and Bob enrolled with codes and a session each; Cy has nothing stored. */
async function seededDb(): Promise<Seed> {
  const lease = await leaseDatabase();
  leases.push(lease);
  const { db } = lease.handle;
  const ids = { ada: crypto.randomUUID(), bob: crypto.randomUUID(), cy: crypto.randomUUID() };
  const base = {
    role: 'contributor',
    passwordHash: 'x',
    createdAt: NOW,
    updatedAt: NOW,
  } as const;
  await db.insert(user).values([
    {
      ...base,
      id: ids.ada,
      email: 'ada@example.com',
      displayName: 'Ada',
      mfaSecretEnc: SEALED,
      mfaLastStep: 7,
      mfaEnrolledAt: NOW,
    },
    {
      ...base,
      id: ids.bob,
      email: 'bob@example.com',
      displayName: 'Bob',
      mfaSecretEnc: SEALED,
      mfaLastStep: 9,
      mfaEnrolledAt: NOW,
    },
    { ...base, id: ids.cy, email: 'cy@example.com', displayName: 'Cy' },
  ]);
  for (const id of [ids.ada, ids.bob]) {
    await db
      .insert(session)
      .values({ id: `s-${id}`, userId: id, csrfToken: 'c', createdAt: NOW, lastSeenAt: NOW });
    await db.insert(mfaRecoveryCode).values([
      { userId: id, codeHash: 'h1', createdAt: NOW },
      { userId: id, codeHash: 'h2', createdAt: NOW },
    ]);
  }
  return { url: lease.url, ...ids };
}

/** Reads the database at `url` on a pool of its own, closed after. */
async function inspect<T>(url: string, read: (db: AppDb) => Promise<T>): Promise<T> {
  const handle = openPgDb(url, { max: 1 });
  try {
    return await read(handle.db);
  } finally {
    await handle.close();
  }
}

const resets = async (url: string) =>
  (await inspect(url, (db) => db.select().from(auditEvent).orderBy(asc(auditEvent.id)))).filter(
    (event) => event.action === 'user.mfa_reset',
  );

/** Whether a database named `name` exists on the test server. */
async function databaseExists(name: string): Promise<boolean> {
  return inspect(requireTestDatabaseUrl(process.env), async (db) => {
    const rows = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from pg_database where datname = ${name}`,
    );
    return rows[0]?.n === 1;
  });
}

describe("resets one user's MFA", () => {
  // Each test spawns the CLI (tsx) one or more times; Windows CI needs more than vitest's 5 s.
  it("resets one user's MFA", { timeout: 120_000 }, async () => {
    const ids = await seededDb();
    const result = runCli(ids.url, ['ada@example.com']);
    expect(result.status, result.out).toBe(0);
    expect(result.out).toContain(
      'Two-step sign-in reset for ada@example.com. They set it up again at their next sign-in, and all their sessions have ended.',
    );
    const { users, codes, sessions } = await inspect(ids.url, async (db) => ({
      users: await db.select().from(user),
      codes: await db.select().from(mfaRecoveryCode).orderBy(asc(mfaRecoveryCode.id)),
      sessions: await db.select().from(session),
    }));
    const ada = users.find((row) => row.id === ids.ada);
    const bob = users.find((row) => row.id === ids.bob);
    expect(ada).toMatchObject({ mfaSecretEnc: null, mfaLastStep: null, mfaEnrolledAt: null });
    expect(bob).toMatchObject({ mfaSecretEnc: SEALED, mfaLastStep: 9, mfaEnrolledAt: NOW });
    expect(codes.map((code) => code.userId)).toEqual([ids.bob, ids.bob]);
    expect(sessions.map((row) => row.userId)).toEqual([ids.bob]);
    const events = await resets(ids.url);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      actorUserId: null,
      requestId: null,
      entityType: 'user',
      entityId: ids.ada,
    });
    expect(result.out).not.toContain(SEALED);
  });
});

describe('argument and user edges', () => {
  // Each test spawns the CLI (tsx) one or more times; Windows CI needs more than vitest's 5 s.
  it(
    'matches the email trimmed and case-folded; refuses unknown users and bad arguments',
    { timeout: 120_000 },
    async () => {
      const ids = await seededDb();

      const folded = runCli(ids.url, [' Ada@Example.COM ']);
      expect(folded.status, folded.out).toBe(0);
      expect((await resets(ids.url)).map((event) => event.entityId)).toEqual([ids.ada]);

      const unknown = runCli(ids.url, ['nobody@example.com']);
      expect(unknown.status).toBe(1);
      expect(unknown.out).toContain('nobody@example.com');
      expect(await resets(ids.url)).toHaveLength(1);

      for (const args of [[], ['a@example.com', 'b@example.com']]) {
        const bad = runCli(ids.url, args);
        expect(bad.status, args.join(' ')).toBe(2);
        expect(bad.out).toContain('Usage: pnpm admin:reset-mfa <email>');
      }

      const nothing = runCli(ids.url, ['cy@example.com']);
      expect(nothing.status, nothing.out).toBe(0);
      expect(nothing.out).toContain(
        'cy@example.com has no two-step sign-in set up. Nothing changed.',
      );
      expect(await resets(ids.url)).toHaveLength(1);
    },
  );
});

describe('never creates or migrates a database', () => {
  // Each test spawns the CLI (tsx) one or more times; Windows CI needs more than vitest's 5 s.
  // On Postgres the "path" is DATABASE_URL: unset, or naming a database that doesn't exist.
  it('a missing path exits 1 without creating a file', { timeout: 120_000 }, async () => {
    const unset = runCli(null, ['ada@example.com']);
    expect(unset.status, unset.out).toBe(1);
    expect(unset.out).toContain('DATABASE_URL is not set');

    const name = `rampart_t_${String(Math.floor(Date.now() / 1000))}_00000000_s_climissing`;
    const url = withDatabase(requireTestDatabaseUrl(process.env), name);
    const result = runCli(url, ['ada@example.com']);
    expect(result.status, result.out).toBe(1);
    expect(result.out).toContain('Could not reach the database');
    expect(result.out).toContain(name);
    // The server's message is dropped by the logger's rule; its code says it in plain words.
    expect(result.out).toContain("database error 3D000: the database doesn't exist");
    expect(await databaseExists(name)).toBe(false);
  });

  // Each test spawns the CLI (tsx) one or more times; Windows CI needs more than vitest's 5 s.
  // Postgres has one baseline migration, so the database from before it is an empty one here.
  it('a database at migration 0005 exits 1 and stays at 0005', { timeout: 120_000 }, async () => {
    const scratch = await createScratchDatabase(requireTestDatabaseUrl(process.env), 'cliempty');
    scratches.push(scratch);
    const schemaObjects = () =>
      inspect(scratch.url, async (db) => {
        const rows = await db.execute<{ n: number }>(sql`
          select count(*)::int as n from pg_class c join pg_namespace s on s.oid = c.relnamespace
          where s.nspname in ('public', 'drizzle')`);
        return rows[0]?.n;
      });
    expect(await schemaObjects()).toBe(0);
    const result = runCli(scratch.url, ['ada@example.com']);
    expect(result.status, result.out).toBe(1);
    expect(result.out).toContain('Start Rampart once to update the database, then run this again.');
    expect(await schemaObjects()).toBe(0);
  });

  // Spawns the CLI (tsx); Windows CI needs more than vitest's 5 s.
  it('an unreachable database never prints the password', { timeout: 120_000 }, () => {
    // nosemgrep: generic.secrets.security.detected-generic-secret.detected-generic-secret — a made-up test value, not a secret
    const password = 'cliOnlyPw7731'; // gitleaks:allow
    const url = `postgres://rampart:${password}@127.0.0.1:5999/rampart`;
    const result = runCli(url, ['ada@example.com']);
    expect(result.status, result.out).toBe(1);
    expect(result.out).toContain('Could not reach the database at 127.0.0.1:5999/rampart');
    expect(result.out).not.toContain(password);
  });
});

describe('works while the app runs', () => {
  // Each test spawns the CLI (tsx) one or more times; Windows CI needs more than vitest's 5 s.
  it(
    'succeeds while another connection holds the WAL database open',
    { timeout: 120_000 },
    async () => {
      const ids = await seededDb();
      const app = openPgDb(ids.url, { max: 1 });
      const reader = await app.sql.reserve();
      try {
        // Another connection is reading mid-transaction, as a request would be.
        await reader`begin`;
        await reader`select count(*)::int from "user"`;
        const result = runCli(ids.url, ['ada@example.com']);
        expect(result.status, result.out).toBe(0);
        await reader`commit`;
      } finally {
        reader.release();
        await app.close();
      }
      const rows = await inspect(ids.url, (db) => db.select().from(user));
      expect(rows.find((r) => r.id === ids.ada)?.mfaEnrolledAt).toBeNull();
    },
  );
});

describe('keeps the audit chain', () => {
  // Each test spawns the CLI (tsx) one or more times; Windows CI needs more than vitest's 5 s.
  it('chains a legacy log before it writes', { timeout: 120_000 }, async () => {
    const ids = await seededDb();
    // Events the code before the chain wrote: no prev_hash, no hash (the trigger allows inserts).
    await inspect(ids.url, async (db) => {
      for (const id of [ids.ada, ids.bob, ids.cy]) {
        await db.insert(auditEvent).values({
          at: NOW,
          actorUserId: id,
          action: 'user.created',
          entityType: 'user',
          entityId: id,
          after: '{}',
        });
      }
    });

    const result = runCli(ids.url, ['ada@example.com']);
    expect(result.status, result.out).toBe(0);

    const { events, check } = await inspect(ids.url, async (db) => ({
      events: await db.select().from(auditEvent).orderBy(asc(auditEvent.id)),
      check: await verifyAuditChain(db, new Date(NOW)),
    }));
    expect(events.map((event) => event.action)).toEqual([
      'user.created',
      'user.created',
      'user.created',
      'user.mfa_reset',
    ]);
    expect(events[0]?.prevHash).toBeNull();
    for (const [index, event] of events.entries()) {
      expect(event.hash, `event ${String(event.id)}`).not.toBeNull();
      if (index > 0) expect(event.prevHash).toBe(events[index - 1]?.hash);
    }
    expect(check).toMatchObject({ ok: true, checked: 4, total: 4, headHash: events[3]?.hash });
  });
});

describe('a database error prints its code, never its values', () => {
  // Spawns the CLI (tsx); Windows CI needs more than vitest's 5 s.
  it('a database error prints its code, never its values', { timeout: 120_000 }, async () => {
    // A scratch database of its own: the trigger below must never reach a reused lease.
    const scratch = await createScratchDatabase(requireTestDatabaseUrl(process.env), 'clidberror');
    scratches.push(scratch);
    await runPgMigrations(scratch.url);
    const id = crypto.randomUUID();
    await inspect(scratch.url, async (db) => {
      await db.insert(user).values({
        id,
        email: 'ada@example.com',
        displayName: 'Ada',
        role: 'contributor',
        passwordHash: 'x',
        createdAt: NOW,
        updatedAt: NOW,
        mfaSecretEnc: SEALED,
        mfaLastStep: 7,
        mfaEnrolledAt: NOW,
      });
      await db.insert(mfaRecoveryCode).values({ userId: id, codeHash: 'h1', createdAt: NOW });
      // The reset's first write fails, and the server's message carries a stored value, as
      // `invalid input syntax` and friends do; drizzle's error adds the statement's parameters.
      await db.execute(sql`
        create function p1_refuse() returns trigger language plpgsql as $$
        begin raise exception 'refused while % was set', old.mfa_secret_enc; end $$`);
      await db.execute(sql`
        create trigger p1_refuse before update on "user"
        for each row execute function p1_refuse()`);
    });

    const result = runCli(scratch.url, ['ada@example.com']);
    expect(result.status, result.out).toBe(1);
    // P0001 is plpgsql's raise_exception.
    expect(result.out).toContain('P0001');
    expect(result.out).not.toContain(SEALED);
    expect(result.out).not.toContain(id);
    expect(result.out).not.toContain(NOW);
    expect(result.out).not.toContain('Failed query');
    // Nothing changed: the reset's transaction rolled back.
    const stored = await inspect(scratch.url, async (db) => ({
      users: await db.select().from(user),
      codes: await db.select().from(mfaRecoveryCode),
    }));
    expect(stored.users[0]).toMatchObject({ mfaSecretEnc: SEALED, mfaEnrolledAt: NOW });
    expect(stored.codes).toHaveLength(1);
  });
});

describe('a database error prints by its code', () => {
  // Spawns the CLI (tsx); Windows CI needs more than vitest's 5 s.
  it('a database error prints by its code, never its values', { timeout: 120_000 }, async () => {
    // A role of its own on the test server, which refuses the password the CLI is given: the
    // server's 28P01, which the CLI prints by its code and plain words, never its password.
    const role = `g1_cli_${String(process.pid)}`;
    const right = 'G1rightPasswordForTheCliRole0123'; // gitleaks:allow (made up for the test)
    const wrong = 'G1wrongPasswordTheCliIsGiven4567'; // gitleaks:allow (made up for the test)
    const admin = requireTestDatabaseUrl(process.env);
    await inspect(admin, async (db) => {
      await db.execute(sql.raw(`drop role if exists ${role}`));
      await db.execute(sql.raw(`create role ${role} login password '${right}'`));
    });
    try {
      const url = new URL(admin);
      url.username = role;
      url.password = wrong;
      // The server must check passwords for the CLI to see 28P01: one that lets any password in
      // (`trust` in pg_hba.conf, as a quick initdb -A trust makes) would sign the CLI in, and it
      // would stop later, at the schema check. Say that, rather than fail on the CLI's words.
      const signedIn = await inspect(url.toString(), (db) => db.execute(sql`select 1`)).then(
        () => true,
        () => false,
      );
      expect(
        signedIn,
        "TEST_DATABASE_URL's server let a wrong password in: this test needs one that checks passwords (not trust)",
      ).toBe(false);
      const result = runCli(url.toString(), ['ada@example.com']);
      expect(result.status, result.out).toBe(1);
      expect(result.out).toContain('Could not reach the database at');
      expect(result.out).toContain('database error 28P01: the password was refused');
      // Nor drizzle's message: the statement and its parameters.
      for (const value of [wrong, right, 'authentication failed', 'Failed query', 'params:']) {
        expect(result.out).not.toContain(value);
      }
    } finally {
      await inspect(admin, async (db) => {
        await db.execute(sql.raw(`drop role if exists ${role}`));
      });
    }
  });
});

describe('scripts are wired', () => {
  // Each test spawns the CLI (tsx) one or more times; Windows CI needs more than vitest's 5 s.
  it('the root script calls the api script, which runs the cli', { timeout: 120_000 }, () => {
    const read = (dir: string) =>
      (
        JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as {
          scripts: Record<string, string>;
        }
      ).scripts;
    // corepack itself, so it runs where no pnpm shim is on PATH (tests/repo/tooling.test.ts).
    expect(read(repoRoot)['admin:reset-mfa']).toBe(
      'corepack pnpm --filter @rampart/api admin:reset-mfa',
    );
    expect(read(apiRoot)['admin:reset-mfa']).toBe('tsx src/auth/mfa/cli.ts');
  });
});
