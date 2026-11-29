import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyRequest } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { assessment } from '../db/tables';
import { AppError } from '../errors';
import type { ApiDeps } from '../routes';
import { createHarness, type Harness } from '../testing/harness';
import { actorOf, changedFields, newId, requireAssessmentId, utcDate } from './common';

const open: Harness[] = [];

afterEach(async () => {
  for (const h of open.splice(0)) await h.close();
});

async function harness(): Promise<Harness> {
  const h = await createHarness();
  open.push(h);
  return h;
}

const SRC = fileURLToPath(new URL('..', import.meta.url));

/** Every .ts file under a folder of src/, as paths relative to src/. */
function sourceFiles(folder: string): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith('.ts')) out.push(relative(SRC, path).split(sep).join('/'));
    }
  };
  walk(join(SRC, folder));
  return out;
}

describe('ssp-data common', () => {
  it('shared helpers', async () => {
    // utcDate: the UTC day, whatever the offset the instant was written with.
    expect(utcDate(new Date('2026-11-25T23:59:59.999Z'))).toBe('2026-11-25');
    expect(utcDate(new Date('2026-11-26T00:00:00.000Z'))).toBe('2026-11-26');
    expect(utcDate(new Date('2026-11-25T16:30:00.000-08:00'))).toBe('2026-11-26');
    expect(utcDate(new Date('2026-11-26T00:30:00.000+01:00'))).toBe('2026-11-25');
    expect(utcDate(new Date('2028-02-29T12:00:00.000Z'))).toBe('2028-02-29');

    // requireAssessmentId: not_found with no assessment, else the earliest-created one.
    const h = await harness();
    let thrown: unknown;
    try {
      await requireAssessmentId(h.db);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(AppError);
    expect((thrown as AppError).code).toBe('not_found');
    expect((thrown as AppError).statusCode).toBe(404);
    const add = (id: string, at: string) =>
      h.db.insert(assessment).values({ id, catalogVersion: 'v', createdAt: at, updatedAt: at });
    await add('later', '2026-11-25T00:00:00.001Z');
    await add('first', '2026-11-25T00:00:00.000Z');
    expect(await requireAssessmentId(h.db)).toBe('first');

    // changedFields: undefined means "not sent", equal values are no change, null is a value.
    const current = { name: 'Server', owner: null as string | null, count: 2, kept: 'x' };
    expect(
      changedFields(current, { name: 'Server', owner: undefined, count: 2 }, [
        'name',
        'owner',
        'count',
        'kept',
      ]),
    ).toEqual({ before: {}, after: {} });
    expect(
      changedFields(current, { name: 'File server', owner: 'Pat', count: 0, kept: 'x' }, [
        'name',
        'owner',
        'count',
        'kept',
      ]),
    ).toEqual({
      before: { name: 'Server', owner: null, count: 2 },
      after: { name: 'File server', owner: 'Pat', count: 0 },
    });
    const owned: typeof current = { ...current, owner: 'Pat' };
    expect(changedFields(owned, { owner: null }, ['owner'])).toEqual({
      before: { owner: 'Pat' },
      after: { owner: null },
    });
    // Only the keys asked for are compared.
    expect(changedFields(current, { name: 'Other' }, ['owner'])).toEqual({ before: {}, after: {} });

    // newId: a fresh v4 UUID each call.
    const ids = new Set(Array.from({ length: 50 }, () => newId()));
    expect(ids.size).toBe(50);
    for (const id of ids) {
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    }
  });

  it('actorOf', () => {
    const at = new Date('2026-11-25T23:59:00.000Z');
    let ticks = 0;
    const deps = {
      now: () => {
        ticks += 1;
        return at;
      },
    } as unknown as ApiDeps;
    const user = { id: 'u-1', email: 'a@example.com', displayName: 'Ada', role: 'admin' };
    const signedIn = {
      id: 'req-7',
      auth: { id: 's', csrfToken: 't', user },
    } as unknown as FastifyRequest;
    expect(actorOf(signedIn, deps)).toEqual({ userId: 'u-1', now: at, requestId: 'req-7' });
    expect(ticks).toBe(1);

    // Without a session: unauthenticated (401), and the clock is not read.
    const signedOut = { id: 'req-8', auth: null } as unknown as FastifyRequest;
    let thrown: unknown;
    try {
      actorOf(signedOut, deps);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(AppError);
    expect((thrown as AppError).code).toBe('unauthenticated');
    expect((thrown as AppError).statusCode).toBe(401);
    expect(ticks).toBe(1);
  });
});

describe('ssp-data routes', () => {
  it('actorOf is shared', () => {
    const routes = sourceFiles('ssp-data').filter(
      (file) => file.endsWith('/routes.ts') && file.split('/').length === 3,
    );
    // Every folder's routes.ts, and the SSP export's.
    expect(routes.length).toBeGreaterThanOrEqual(7);
    for (const file of [...routes, 'ssp/routes.ts']) {
      const text = readFileSync(join(SRC, file), 'utf8');
      expect(text, `${file} gets actorOf from common`).toMatch(
        /import \{[^}]*\bactorOf\b[^}]*\} from '(\.\.\/)+(ssp-data\/)?common'/,
      );
      expect(text, `${file} has no copy of actorOf`).not.toMatch(/function actorOf/);
    }
  });
});

describe('the pg-port marker', () => {
  it('no ssp-data, ssp or route matrix file carries it', () => {
    const files = [
      ...sourceFiles('ssp-data'),
      ...sourceFiles('ssp'),
      'security/route-matrix.ts',
      'security/route-matrix.test.ts',
    ];
    expect(files.length).toBeGreaterThan(20);
    const marked = files.filter((file) =>
      readFileSync(join(SRC, file), 'utf8').startsWith('// pg-port: sqlite-sync'),
    );
    expect(marked).toEqual([]);
  });
});

describe('SSP collections have a total order', () => {
  it('lists rows created at the same instant in id order', async () => {
    const h = await harness();
    const admin = await h.setupAdmin();
    const item = await admin.post('/api/evidence', {
      title: 'Diagram source',
      description: null,
      containsCui: false,
    });
    expect(item.statusCode, item.body).toBe(201);
    const evidenceId = item.json<{ item: { id: string } }>().item.id;
    // Same name, same instant (the clock does not move): only the id is left to order them.
    // Random v4 ids make an unordered read all but certain to differ from id order with eight rows.
    const bodies: Record<string, unknown> = {
      roles: { title: 'Operator', userCount: 1, privileged: false },
      assets: { name: 'Laptop', category: 'cui' },
      diagrams: { evidenceId, kind: 'network', caption: 'Network', version: null },
      providers: { name: 'Cloud', providerType: 'cloud' },
    };
    for (const [collection, body] of Object.entries(bodies)) {
      for (let i = 0; i < 8; i += 1) {
        const created = await admin.post(`/api/ssp/${collection}`, body);
        expect(created.statusCode, `${collection}: ${created.body}`).toBe(201);
      }
      const listed = await admin.get(`/api/ssp/${collection}`);
      expect(listed.statusCode, listed.body).toBe(200);
      const rows = listed.json<Record<string, { id: string }[]>>()[collection] ?? [];
      const ids = rows.map((row) => row.id);
      expect(ids, collection).toHaveLength(8);
      expect(ids, `${collection} in id order`).toEqual([...ids].sort());
    }
  });
});
