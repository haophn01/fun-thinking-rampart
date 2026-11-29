import { loadCatalog } from '@rampart/catalog';
import { count, eq } from 'drizzle-orm';
import type { LightMyRequestResponse } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { assessment, auditEvent, serviceProvider } from '../../db/tables';
import {
  CSRF_HEADER,
  auditPageSchema,
  errorEnvelopeSchema,
  providerResponseSchema,
  providersResponseSchema,
  type AuditPage,
  type ServiceProvider,
} from '../../contract';
import { ADMIN, START, createHarness, type Client, type Harness } from '../../testing/harness';
import { loadProviders } from './repository';

const URL = '/api/ssp/providers';
const SECOND = 1000;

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

function providerOf(response: LightMyRequestResponse, status = 200): ServiceProvider {
  expect(response.statusCode, response.body).toBe(status);
  return providerResponseSchema.parse(response.json()).provider;
}

async function listOf(client: Client): Promise<ServiceProvider[]> {
  const response = await client.get(URL);
  expect(response.statusCode, response.body).toBe(200);
  return providersResponseSchema.parse(response.json()).providers;
}

function code(response: LightMyRequestResponse): string {
  return errorEnvelopeSchema.parse(response.json()).error.code;
}

async function events(client: Client): Promise<AuditPage['events']> {
  const response = await client.get('/api/audit?entityType=service_provider');
  return auditPageSchema.parse(response.json()).events;
}

async function activeAssessmentId(h: Harness): Promise<string> {
  const [row] = await h.db.select({ id: assessment.id }).from(assessment).limit(1);
  if (!row) throw new Error('no assessment');
  return row.id;
}

/** A provider's removed_at: null while live, undefined when there is no such row. */
async function removedAt(h: Harness, id: string): Promise<string | null | undefined> {
  const [row] = await h.db
    .select({ removedAt: serviceProvider.removedAt })
    .from(serviceProvider)
    .where(eq(serviceProvider.id, id));
  return row?.removedAt;
}

const REQUIREMENTS = loadCatalog().requirements.map((r) => r.id);

describe('service provider routes', () => {
  it('provider lifecycle', async () => {
    const { h, admin } = await world();
    expect(await listOf(admin)).toEqual([]);

    // Create: texts trim, blank optional texts become null, 201.
    const created = providerOf(
      await admin.post(URL, {
        name: '  zeta Cloud  ',
        providerType: 'cloud',
        fedrampStatus: ' FedRAMP Moderate ',
        services: '   ',
      }),
      201,
    );
    expect(created).toEqual({
      id: expect.any(String) as string,
      name: 'zeta Cloud',
      providerType: 'cloud',
      fedrampStatus: 'FedRAMP Moderate',
      services: null,
      agreementReference: null,
      createdAt: START.toISOString(),
      updatedAt: START.toISOString(),
    });

    h.clock.advance(SECOND);
    const alpha = providerOf(
      await admin.post(URL, { name: 'Alpha MSP', providerType: 'msp' }),
      201,
    );
    h.clock.advance(SECOND);
    // Same name as alpha but later: createdAt breaks the tie.
    const alphaTwo = providerOf(
      await admin.post(URL, { name: 'alpha msp', providerType: 'mssp' }),
      201,
    );
    h.clock.advance(SECOND);
    const beta = providerOf(await admin.post(URL, { name: 'Beta', providerType: 'other' }), 201);

    // By name, case-insensitive, then createdAt.
    expect((await listOf(admin)).map((p) => p.id)).toEqual([
      alpha.id,
      alphaTwo.id,
      beta.id,
      created.id,
    ]);
    expect(await loadProviders(h.db, await activeAssessmentId(h))).toEqual(await listOf(admin));

    // Created event: before null, after = every stored field.
    const createdEvent = (await events(admin)).find((e) => e.entityId === created.id);
    expect(createdEvent).toMatchObject({
      action: 'service_provider.created',
      entityType: 'service_provider',
      before: null,
      after: {
        name: 'zeta Cloud',
        providerType: 'cloud',
        fedrampStatus: 'FedRAMP Moderate',
        services: null,
        agreementReference: null,
      },
    });

    // Strict create body, required name, unknown type.
    expect(code(await admin.post(URL, { name: 'X', providerType: 'cloud', extra: 1 }))).toBe(
      'validation_failed',
    );
    expect((await admin.post(URL, { name: '   ', providerType: 'cloud' })).statusCode).toBe(400);
    expect((await admin.post(URL, { name: 'X', providerType: 'isp' })).statusCode).toBe(400);

    // Patch: only changed fields audited; a rename re-sorts.
    h.clock.advance(SECOND);
    const patched = providerOf(
      await admin.patch(`${URL}/${created.id}`, {
        name: 'Aardvark Cloud',
        providerType: 'cloud',
        agreementReference: 'MSA-7',
      }),
    );
    expect(patched).toMatchObject({
      name: 'Aardvark Cloud',
      agreementReference: 'MSA-7',
      createdAt: START.toISOString(),
      updatedAt: new Date(START.getTime() + 4 * SECOND).toISOString(),
    });
    const [updatedEvent] = await events(admin);
    expect(updatedEvent).toMatchObject({
      action: 'service_provider.updated',
      entityId: created.id,
      before: { name: 'zeta Cloud', agreementReference: null },
      after: { name: 'Aardvark Cloud', agreementReference: 'MSA-7' },
    });
    expect((await listOf(admin))[0]?.id).toBe(created.id);

    // A patch that changes nothing: 200, no event, updatedAt stays.
    const before = (await events(admin)).length;
    h.clock.advance(SECOND);
    const same = providerOf(
      await admin.patch(`${URL}/${created.id}`, { name: ' Aardvark Cloud ', services: '' }),
    );
    expect(same).toEqual(patched);
    expect(await events(admin)).toHaveLength(before);

    // Patch validation and 404s.
    expect((await admin.patch(`${URL}/${created.id}`, {})).statusCode).toBe(400);
    expect((await admin.patch(`${URL}/${created.id}`, { nope: 1 })).statusCode).toBe(400);
    expect((await admin.patch(`${URL}/${created.id}`, { name: '' })).statusCode).toBe(400);
    expect(code(await admin.patch(`${URL}/no-such-id`, { name: 'Y' }))).toBe('not_found');
    // A bad body is a 400 even on an unknown id.
    expect((await admin.patch(`${URL}/no-such-id`, {})).statusCode).toBe(400);

    // Remove: 204, a removed event with every stored field, gone from the list.
    const removed = await admin.delete(`${URL}/${beta.id}`);
    expect(removed.statusCode, removed.body).toBe(204);
    const [removedEvent] = await events(admin);
    expect(removedEvent).toMatchObject({
      action: 'service_provider.removed',
      entityId: beta.id,
      before: {
        name: 'Beta',
        providerType: 'other',
        fedrampStatus: null,
        services: null,
        agreementReference: null,
      },
      after: null,
    });
    expect((await listOf(admin)).map((p) => p.id)).not.toContain(beta.id);
    // The row is kept, softly removed.
    const row = await removedAt(h, beta.id);
    expect(row).toBe(new Date(START.getTime() + 5 * SECOND).toISOString());
    // A second delete, a patch, and an unknown id are 404 and write nothing.
    const count = (await events(admin)).length;
    expect(code(await admin.delete(`${URL}/${beta.id}`))).toBe('not_found');
    expect(code(await admin.patch(`${URL}/${beta.id}`, { name: 'Back' }))).toBe('not_found');
    expect(code(await admin.delete(`${URL}/no-such-id`))).toBe('not_found');
    expect(await events(admin)).toHaveLength(count);

    // Signed out → 401; no CSRF header → 403 csrf_failed.
    expect((await h.client().get(URL)).statusCode).toBe(401);
    expect(
      code(
        await admin.post(
          URL,
          { name: 'X', providerType: 'cloud' },
          { headers: { [CSRF_HEADER]: null } },
        ),
      ),
    ).toBe('csrf_failed');

    // No assessment: 404 on reads and writes.
    await h.removeAssessments();
    expect(code(await admin.get(URL))).toBe('not_found');
    expect(code(await admin.post(URL, { name: 'X', providerType: 'cloud' }))).toBe('not_found');
  });

  it('a contributor manages providers too', async () => {
    const { h, admin } = await world();
    const made = await admin.post('/api/users', {
      email: 'carl@example.com',
      displayName: 'Carl Contributor',
      role: 'contributor',
      password: 'a long enough password',
    });
    expect(made.statusCode, made.body).toBe(201);
    const carl = await h.signIn('carl@example.com', 'a long enough password');
    const p = providerOf(await carl.post(URL, { name: 'Carl Co', providerType: 'msp' }), 201);
    providerOf(await carl.patch(`${URL}/${p.id}`, { name: 'Carl Co 2' }));
    expect((await carl.delete(`${URL}/${p.id}`)).statusCode).toBe(204);
  });

  it('survives a restart', async () => {
    const { h, admin } = await world();
    const kept = providerOf(
      await admin.post(URL, { name: 'Durable', providerType: 'cloud', services: 'Email' }),
      201,
    );
    const gone = providerOf(await admin.post(URL, { name: 'Gone', providerType: 'msp' }), 201);
    expect((await admin.delete(`${URL}/${gone.id}`)).statusCode).toBe(204);

    // A restart: a new app on the same database; sign in again.
    const again = await h.reopen();
    harnesses.push(again);
    const client = await again.signIn(ADMIN.email, ADMIN.password);
    expect(await listOf(client)).toEqual([kept]);
    // The removal is soft: the row is still stored.
    expect(await removedAt(again, gone.id)).toBe(START.toISOString());
  });
});

describe('provider in use', () => {
  it('provider in use', async () => {
    const { h, admin } = await world();
    const used = providerOf(await admin.post(URL, { name: 'Used', providerType: 'cloud' }), 201);
    const spare = providerOf(await admin.post(URL, { name: 'Spare', providerType: 'msp' }), 201);
    const last = REQUIREMENTS[REQUIREMENTS.length - 1] ?? '';
    const first = REQUIREMENTS[0] ?? '';
    const middle = REQUIREMENTS[50] ?? '';
    // Named out of catalog order; the error lists them in catalog order.
    for (const [requirementId, party] of [
      [last, 'esp'],
      [first, 'shared'],
      [middle, 'esp'],
    ] as const) {
      const put = await admin.put(`/api/ssp/responsibilities/${requirementId}`, {
        party,
        providerId: used.id,
        note: null,
      });
      expect(put.statusCode, put.body).toBe(200);
    }
    const auditCount = async () => (await h.db.select({ n: count() }).from(auditEvent))[0]?.n ?? 0;
    const eventsBefore = await auditCount();

    const refused = await admin.delete(`${URL}/${used.id}`);
    expect(refused.statusCode, refused.body).toBe(409);
    const envelope = errorEnvelopeSchema.parse(refused.json());
    expect(envelope.error.code).toBe('provider_in_use');
    expect(envelope.error.details).toEqual({ requirementIds: [first, middle, last] });
    // Nothing changed.
    expect(await auditCount()).toBe(eventsBefore);
    expect((await listOf(admin)).map((p) => p.id)).toContain(used.id);
    expect(await removedAt(h, used.id)).toBeNull();

    // Re-point two rows to the spare, clear the third: removal now works.
    for (const requirementId of [first, middle]) {
      const put = await admin.put(`/api/ssp/responsibilities/${requirementId}`, {
        party: 'esp',
        providerId: spare.id,
        note: null,
      });
      expect(put.statusCode, put.body).toBe(200);
    }
    expect(code(await admin.delete(`${URL}/${used.id}`))).toBe('provider_in_use');
    const cleared = await admin.put(`/api/ssp/responsibilities/${last}`, {
      party: 'organization',
      providerId: null,
      note: null,
    });
    expect(cleared.statusCode, cleared.body).toBe(200);
    expect((await admin.delete(`${URL}/${used.id}`)).statusCode).toBe(204);
    expect((await listOf(admin)).map((p) => p.id)).toEqual([spare.id]);
    // The spare is still named, so it stays.
    const spareRefused = await admin.delete(`${URL}/${spare.id}`);
    expect(errorEnvelopeSchema.parse(spareRefused.json()).error.details).toEqual({
      requirementIds: [first, middle],
    });
  });
});
