import { inspect } from 'node:util';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pgTestUrl, describePg } from '../../src/testing/pg/env';
import { createScratchDatabase, type ScratchDatabase } from '../../src/testing/pg/scratch';
import { openPgDb } from './client';
import { runPgMigrations } from './migrate';
import { assessment, user } from './schema';

const ISO_MS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

describePg('openPgDb', () => {
  let scratch: ScratchDatabase;

  beforeAll(async () => {
    scratch = await createScratchDatabase(pgTestUrl() ?? '', 'client');
    await runPgMigrations(scratch.url);
  });

  afterAll(async () => {
    await scratch.drop();
  });

  it('connects, reads and writes, closes once', async () => {
    const handle = openPgDb(scratch.url);
    try {
      await handle.db.insert(assessment).values({ id: 'a1', catalogVersion: 'nist-800-171-r2@1' });
      const [row] = await handle.db.select().from(assessment).where(eq(assessment.id, 'a1'));
      expect(row).toMatchObject({
        id: 'a1',
        type: 'self',
        conditionalStatusDate: null,
        catalogVersion: 'nist-800-171-r2@1',
      });
      // The isoNow default writes the SQLite format, within a few seconds of the server clock.
      expect(row?.createdAt).toMatch(ISO_MS);
      expect(row?.updatedAt).toMatch(ISO_MS);
      const [clock] = await handle.sql<{ ms: number }[]>`
        select (extract(epoch from now()) * 1000)::float8 as ms`;
      expect(Math.abs(Date.parse(row?.createdAt ?? '') - (clock?.ms ?? 0))).toBeLessThan(5_000);

      // Booleans round-trip as booleans, with the SQLite defaults; email compares without case.
      await handle.db.insert(user).values({
        id: 'u1',
        email: 'admin@example.com',
        displayName: 'Admin',
        role: 'admin',
        passwordHash: '$argon2id$not-a-real-hash',
      });
      const [stored] = await handle.db
        .select()
        .from(user)
        .where(eq(user.email, 'ADMIN@Example.com'));
      expect(stored).toMatchObject({
        id: 'u1',
        active: true,
        mustChangePassword: false,
        failedSignIns: 0,
        mfaLastStep: null,
      });

      const [settings] = await handle.sql<{ app: string }[]>`
        select current_setting('application_name') as app`;
      expect(settings?.app).toBe('rampart');
    } finally {
      await handle.close();
    }
    await expect(handle.close()).resolves.toBeUndefined();
    await expect(handle.sql`select 1`).rejects.toThrow();
  });
});

describe('openPgDb without a server', () => {
  it(
    'an unreachable database fails fast without leaking the password',
    { timeout: 30_000 },
    async () => {
      // nosemgrep: generic.secrets.security.detected-generic-secret — fake password of a closed port
      const url = 'postgres://rampart:s3cr3t-pw@127.0.0.1:5449/rampart';
      // It connects lazily: opening and closing an unused handle never touches the network.
      const unused = openPgDb(url);
      await unused.close();

      const handle = openPgDb(url);
      const started = Date.now();
      try {
        const error: unknown = await handle.db
          .select()
          .from(assessment)
          .then(
            () => null,
            (caught: unknown) => caught,
          );
        expect(Date.now() - started).toBeLessThan(15_000);
        expect(error).toBeInstanceOf(Error);
        const text = [String(error), (error as Error).stack, inspect(error, { depth: 10 })].join(
          '\n',
        );
        expect(text).not.toContain('s3cr3t-pw');
        expect(text).not.toContain('s3cr3t');
      } finally {
        await handle.close();
      }
    },
  );
});
