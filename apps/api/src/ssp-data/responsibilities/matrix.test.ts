import { loadCatalog } from '@rampart/catalog';
import { count } from 'drizzle-orm';
import type { LightMyRequestResponse } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { assessment, responsibility } from '../../db/tables';
import {
  CSRF_HEADER,
  auditPageSchema,
  errorEnvelopeSchema,
  providerResponseSchema,
  responsibilityMatrixSchema,
  responsibilityRowResponseSchema,
  type AuditPage,
  type ResponsibilityRow,
  type ServiceProvider,
} from '../../contract';
import { ADMIN, START, createHarness, type Client, type Harness } from '../../testing/harness';
import { loadResponsibilityMatrix } from './repository';

const URL = '/api/ssp/responsibilities';
const PROVIDERS = '/api/ssp/providers';
const SECOND = 1000;
const REQUIREMENTS = loadCatalog().requirements.map((r) => r.id);
const FIRST = REQUIREMENTS[0] ?? '';
const SECOND_REQ = REQUIREMENTS[1] ?? '';

const harnesses: Harness[] = [];
afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.close();
});

async function world(): Promise<{ h: Harness; admin: Client }> {
  const h = await createHarness();
  harnesses.push(h);
  const admin = await h.setupAdmin();
  return { h, admin };
}

async function addProvider(client: Client, name: string): Promise<ServiceProvider> {
  const response = await client.post(PROVIDERS, { name, providerType: 'cloud' });
  expect(response.statusCode, response.body).toBe(201);
  return providerResponseSchema.parse(response.json()).provider;
}

async function matrixOf(client: Client): Promise<ResponsibilityRow[]> {
  const response = await client.get(URL);
  expect(response.statusCode, response.body).toBe(200);
  return responsibilityMatrixSchema.parse(response.json()).rows;
}

function rowOf(response: LightMyRequestResponse): ResponsibilityRow {
  expect(response.statusCode, response.body).toBe(200);
  return responsibilityRowResponseSchema.parse(response.json()).row;
}

function code(response: LightMyRequestResponse): string {
  return errorEnvelopeSchema.parse(response.json()).error.code;
}

async function events(client: Client): Promise<AuditPage['events']> {
  const response = await client.get('/api/audit?entityType=responsibility');
  return auditPageSchema.parse(response.json()).events;
}

async function storedRows(h: Harness): Promise<number> {
  return (await h.db.select({ n: count() }).from(responsibility))[0]?.n ?? 0;
}

async function activeAssessmentId(h: Harness): Promise<string> {
  const [row] = await h.db.select({ id: assessment.id }).from(assessment).limit(1);
  if (!row) throw new Error('no assessment');
  return row.id;
}

const empty = (requirementId: string): ResponsibilityRow => ({
  requirementId,
  party: null,
  provider: null,
  note: null,
  updatedAt: null,
});

describe('responsibility matrix', () => {
  it('full matrix', async () => {
    const { h, admin } = await world();
    const rows = await matrixOf(admin);
    expect(REQUIREMENTS).toHaveLength(110);
    expect(rows).toEqual(REQUIREMENTS.map(empty));
    // Reading stores nothing.
    expect(await storedRows(h)).toBe(0);
    expect(await loadResponsibilityMatrix(h.db, await activeAssessmentId(h))).toEqual({ rows });

    // A stored row sits at its catalog position; the rest still read null.
    const provider = await addProvider(admin, 'Cloudy');
    const last = REQUIREMENTS[109] ?? '';
    rowOf(
      await admin.put(`${URL}/${last}`, { party: 'shared', providerId: provider.id, note: 'x' }),
    );
    const after = await matrixOf(admin);
    expect(after.map((r) => r.requirementId)).toEqual(REQUIREMENTS);
    expect(after[109]).toEqual({
      requirementId: last,
      party: 'shared',
      provider: { id: provider.id, name: 'Cloudy' },
      note: 'x',
      updatedAt: START.toISOString(),
    });
    expect(after.slice(0, 109)).toEqual(REQUIREMENTS.slice(0, 109).map(empty));

    // Signed out → 401; no assessment → 404.
    expect((await h.client().get(URL)).statusCode).toBe(401);
    await h.removeAssessments();
    expect(code(await admin.get(URL))).toBe('not_found');
    expect(
      code(await admin.put(`${URL}/${FIRST}`, { party: null, providerId: null, note: null })),
    ).toBe('not_found');
  });

  it('put edges', async () => {
    const { h, admin } = await world();
    const provider = await addProvider(admin, 'Cloudy');
    const other = await addProvider(admin, 'Other');

    // First PUT that sets anything stores the row, before: null.
    h.clock.advance(SECOND);
    const stored = rowOf(
      await admin.put(`${URL}/${FIRST}`, {
        party: 'esp',
        providerId: provider.id,
        note: ' Hosted ',
      }),
    );
    const at1 = new Date(START.getTime() + SECOND).toISOString();
    expect(stored).toEqual({
      requirementId: FIRST,
      party: 'esp',
      provider: { id: provider.id, name: 'Cloudy' },
      note: 'Hosted',
      updatedAt: at1,
    });
    const [created] = await events(admin);
    expect(created).toMatchObject({
      action: 'responsibility.updated',
      entityType: 'responsibility',
      entityId: FIRST,
      before: null,
      after: { party: 'esp', providerId: provider.id, note: 'Hosted' },
    });
    expect(await storedRows(h)).toBe(1);

    // A repeat writes nothing: no event, updatedAt stays.
    h.clock.advance(SECOND);
    const repeat = rowOf(
      await admin.put(`${URL}/${FIRST}`, { party: 'esp', providerId: provider.id, note: 'Hosted' }),
    );
    expect(repeat).toEqual(stored);
    expect(await events(admin)).toHaveLength(1);

    // A change audits only the changed fields.
    h.clock.advance(SECOND);
    const moved = rowOf(
      await admin.put(`${URL}/${FIRST}`, { party: 'shared', providerId: other.id, note: 'Hosted' }),
    );
    expect(moved).toMatchObject({ party: 'shared', provider: { id: other.id, name: 'Other' } });
    expect(moved.updatedAt).toBe(new Date(START.getTime() + 3 * SECOND).toISOString());
    const [changed] = await events(admin);
    expect(changed).toMatchObject({
      before: { party: 'esp', providerId: provider.id },
      after: { party: 'shared', providerId: other.id },
    });
    expect(changed?.before).not.toHaveProperty('note');

    // An all-null PUT on a requirement with no row stores nothing.
    const nothing = rowOf(
      await admin.put(`${URL}/${SECOND_REQ}`, { party: null, providerId: null, note: '  ' }),
    );
    expect(nothing).toEqual(empty(SECOND_REQ));
    expect(await storedRows(h)).toBe(1);
    expect(await events(admin)).toHaveLength(2);

    // An all-null PUT on a stored row clears it (kept as a row, audited).
    h.clock.advance(SECOND);
    const cleared = rowOf(
      await admin.put(`${URL}/${FIRST}`, { party: null, providerId: null, note: null }),
    );
    expect(cleared).toEqual({
      ...empty(FIRST),
      updatedAt: new Date(START.getTime() + 4 * SECOND).toISOString(),
    });
    const [clearedEvent] = await events(admin);
    expect(clearedEvent).toMatchObject({
      before: { party: 'shared', providerId: other.id, note: 'Hosted' },
      after: { party: null, providerId: null, note: null },
    });

    // Organization with a note and no provider.
    const org = rowOf(
      await admin.put(`${URL}/${SECOND_REQ}`, {
        party: 'organization',
        providerId: null,
        note: 'In house',
      }),
    );
    expect(org).toMatchObject({ party: 'organization', provider: null, note: 'In house' });
  });

  it('validation order', async () => {
    const { h, admin } = await world();
    const provider = await addProvider(admin, 'Cloudy');
    const removed = await addProvider(admin, 'Removed');
    expect((await admin.delete(`${PROVIDERS}/${removed.id}`)).statusCode).toBe(204);
    const unknownId = '00000000-0000-4000-8000-000000000000';

    async function expect400(url: string, body: unknown, path?: unknown[]) {
      const response = await admin.put(url, body);
      expect(response.statusCode, response.body).toBe(400);
      const envelope = errorEnvelopeSchema.parse(response.json());
      expect(envelope.error.code).toBe('validation_failed');
      if (path) {
        expect(envelope.error.details).toEqual(
          expect.arrayContaining([expect.objectContaining({ path })]),
        );
      }
    }

    // Unknown or removed provider: 400 on providerId.
    await expect400(`${URL}/${FIRST}`, { party: 'esp', providerId: unknownId, note: null }, [
      'providerId',
    ]);
    await expect400(`${URL}/${FIRST}`, { party: 'shared', providerId: removed.id, note: null }, [
      'providerId',
    ]);
    // Schema edges: missing keys, extra keys, a party without its provider, a provider without one.
    await expect400(`${URL}/${FIRST}`, { party: 'esp', providerId: provider.id });
    await expect400(`${URL}/${FIRST}`, { party: null, providerId: null, note: null, extra: 1 });
    await expect400(`${URL}/${FIRST}`, { party: 'esp', providerId: null, note: null });
    await expect400(`${URL}/${FIRST}`, {
      party: 'organization',
      providerId: provider.id,
      note: null,
    });
    await expect400(`${URL}/${FIRST}`, { party: 'vendor', providerId: null, note: null });

    // Unknown requirement: 404, but only once the body is good.
    const unknownReq = await admin.put(`${URL}/XX.L2-9.9.9`, {
      party: 'esp',
      providerId: provider.id,
      note: null,
    });
    expect(unknownReq.statusCode).toBe(404);
    expect(code(unknownReq)).toBe('not_found');
    await expect400(`${URL}/XX.L2-9.9.9`, { party: 'esp', providerId: null, note: null });
    await expect400(`${URL}/XX.L2-9.9.9`, { party: 'esp', providerId: unknownId, note: null }, [
      'providerId',
    ]);
    // Requirement IDs match exactly.
    expect(
      (
        await admin.put(`${URL}/${FIRST.toLowerCase()}`, {
          party: null,
          providerId: null,
          note: null,
        })
      ).statusCode,
    ).toBe(404);

    // CSRF before body.
    const noCsrf = await admin.put(
      `${URL}/${FIRST}`,
      { party: 'vendor' },
      { headers: { [CSRF_HEADER]: null } },
    );
    expect(code(noCsrf)).toBe('csrf_failed');
    expect((await h.client().put(`${URL}/${FIRST}`, { party: 'vendor' })).statusCode).toBe(401);

    // Nothing was stored or audited.
    expect(await storedRows(h)).toBe(0);
    expect(await events(admin)).toHaveLength(0);
  });

  it('reads follow providers', async () => {
    const { h, admin } = await world();
    const provider = await addProvider(admin, 'Old Name');
    rowOf(
      await admin.put(`${URL}/${SECOND_REQ}`, {
        party: 'esp',
        providerId: provider.id,
        note: 'Managed',
      }),
    );
    // A rename shows in the matrix at once.
    const renamed = await admin.patch(`${PROVIDERS}/${provider.id}`, { name: 'New Name' });
    expect(renamed.statusCode, renamed.body).toBe(200);
    const rows1 = await matrixOf(admin);
    expect(rows1[1]?.provider).toEqual({ id: provider.id, name: 'New Name' });

    // After a restart (a new app on the same database) the rows are still there.
    const again = await h.reopen();
    harnesses.push(again);
    const client = await again.signIn(ADMIN.email, ADMIN.password);
    const rows2 = await matrixOf(client);
    expect(rows2).toEqual(rows1);
    expect(rows2[1]).toEqual({
      requirementId: SECOND_REQ,
      party: 'esp',
      provider: { id: provider.id, name: 'New Name' },
      note: 'Managed',
      updatedAt: START.toISOString(),
    });
  });
});
