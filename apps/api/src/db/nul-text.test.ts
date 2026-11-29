// Not `nul.test.ts`: NUL is a reserved device name on Windows, and git refuses that path there.
import { loadCatalog } from '@rampart/catalog';
import { count } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { errorEnvelopeSchema } from '../contract';
import { createHarness, type Harness } from '../testing/harness';
import { auditEvent, evidenceItem, poamItem } from './tables';

const harnesses: Harness[] = [];
afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.close();
});

const NUL = String.fromCharCode(0);

async function rows(h: Harness, table: typeof poamItem | typeof auditEvent | typeof evidenceItem) {
  const [row] = await h.db.select({ n: count() }).from(table);
  return row?.n ?? 0;
}

describe('text with a NUL byte', () => {
  it('NUL text is a 400, never a 500', async () => {
    const h = await createHarness({ logLevel: 'silent' });
    harnesses.push(h);
    const admin = await h.setupAdmin();
    // A POA&M item needs a not-met requirement: mark one of its objectives not met.
    const objective = loadCatalog().requirements.find((r) => r.id === 'AC.L2-3.1.3')?.objectives[0];
    if (objective === undefined) throw new Error('no AC.L2-3.1.3 objective');
    const marked = await admin.put(
      `/api/assessment/objectives/${encodeURIComponent(objective.id)}`,
      { status: 'not_met', note: null },
    );
    expect(marked.statusCode, marked.body).toBe(200);
    const poamBefore = await rows(h, poamItem);
    const eventsBefore = await rows(h, auditEvent);

    // Postgres text can't hold U+0000: the write is refused as invalid input, and nothing stays.
    const created = await admin.post('/api/poam', {
      requirementId: 'AC.L2-3.1.3',
      plan: `Fix${NUL}it`,
      due: '2026-12-31',
    });
    expect(created.statusCode, created.body).toBe(400);
    const body = errorEnvelopeSchema.parse(created.json());
    expect(body.error.code).toBe('validation_failed');
    expect(body.error.requestId).toBe(created.headers['x-request-id']);
    expect(await rows(h, poamItem)).toBe(poamBefore);
    expect(await rows(h, auditEvent)).toBe(eventsBefore);

    // A NUL in a path parameter that reaches a query is a 400 too.
    const file = await admin.get('/api/evidence/%00/versions/1/file');
    expect(file.statusCode, file.body).toBe(400);
    expect(errorEnvelopeSchema.parse(file.json()).error.code).toBe('validation_failed');
    // There is no `GET /api/evidence/:id`: that path is a plain unknown route, never a 500.
    const unknown = await admin.get('/api/evidence/%00');
    expect(unknown.statusCode, unknown.body).toBeLessThan(500);

    // The same request without the NUL still works: the refusal was about the byte alone.
    const fine = await admin.post('/api/poam', {
      requirementId: 'AC.L2-3.1.3',
      plan: 'Fix it',
      due: '2026-12-31',
    });
    expect(fine.statusCode, fine.body).toBe(201);
    expect(await rows(h, poamItem)).toBe(poamBefore + 1);
  });
});
