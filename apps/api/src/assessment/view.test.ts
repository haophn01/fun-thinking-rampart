import { randomUUID } from 'node:crypto';
import { catalogKey, loadCatalog } from '@rampart/catalog';
import { evaluateAssessment, type AssessmentInput, type ImplementationLevel } from '@rampart/rules';
import { REGULATION } from '@rampart/rules/poam';
import { afterEach, describe, expect, it } from 'vitest';
import { assessment, objectiveResult, poamItem, requirementState } from '../db/tables';
import { assessmentViewSchema, errorEnvelopeSchema, type AssessmentView } from '../contract';
import { createHarness, type Harness } from '../testing/harness';

const harnesses: Harness[] = [];
afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.close();
});

const catalog = loadCatalog();

function view(body: string): AssessmentView {
  return assessmentViewSchema.parse(JSON.parse(body));
}

/** The rules input built straight from the stored rows, without the api. */
async function storedInput(h: Harness): Promise<AssessmentInput> {
  const results = await h.db.select().from(objectiveResult);
  const states = await h.db.select().from(requirementState);
  const implementationLevels: Record<string, ImplementationLevel> = {};
  for (const state of states) {
    if (state.implementationLevel !== null) {
      implementationLevels[state.requirementId] = state.implementationLevel;
    }
  }
  const order = catalog.requirements.map((r) => r.id);
  const openPoamRequirementIds = (await h.db.select().from(poamItem))
    .filter((item) => item.status === 'open')
    .map((item) => item.requirementId)
    .sort((a, b) => order.indexOf(a) - order.indexOf(b));
  return {
    objectiveResults: results.map((r) => ({ objectiveId: r.objectiveId, status: r.status })),
    implementationLevels,
    openPoamRequirementIds,
  };
}

const objective = (id: string) => `/api/assessment/objectives/${encodeURIComponent(id)}`;
const requirement = (id: string) => `/api/assessment/requirements/${encodeURIComponent(id)}`;

describe('view uses the shared evaluation', () => {
  it('shows a fresh assessment with every requirement not assessed and the score incomplete', async () => {
    const h = await createHarness();
    harnesses.push(h);
    const admin = await h.setupAdmin();

    const response = await admin.get('/api/assessment');
    expect(response.statusCode).toBe(200);
    const body = view(response.body);

    expect(body.assessment).toMatchObject({
      type: 'self',
      conditionalStatusDate: null,
      catalogVersion: catalogKey(catalog),
    });
    expect(body.objectiveResults).toEqual([]);
    expect(body.requirementStates).toEqual([]);
    expect(body.closeout).toBeNull();
    expect(body.evaluation.outcomes).toHaveLength(catalog.requirements.length);
    expect(body.evaluation.outcomes.map((o) => o.requirementId)).toEqual(
      catalog.requirements.map((r) => r.id),
    );
    expect(body.evaluation.outcomes.every((o) => o.status === 'not_assessed')).toBe(true);
    expect(body.evaluation.score.kind).toBe('incomplete');
    expect(body.evaluation.conditional.status).toBe('incomplete');
    expect(body.openPoamRequirementIds).toEqual([]);
    expect(body.evaluation).toEqual(
      evaluateAssessment(
        catalog,
        { objectiveResults: [], implementationLevels: {}, openPoamRequirementIds: [] },
        REGULATION,
      ),
    );
  });

  it('after writes, deep-equals evaluateAssessment over the stored rows, lists in catalog order', async () => {
    const h = await createHarness();
    harnesses.push(h);
    const admin = await h.setupAdmin();

    // Written out of catalog order on purpose.
    const writes: [string, string][] = [
      ['3.13.11[a]', 'not_met'],
      ['3.12.4[a]', 'met'],
      ['3.1.1[b]', 'na'],
      ['3.1.1[a]', 'met'],
      ['3.5.3[a]', 'not_met'],
      ['3.1.2[a]', 'not_assessed'],
    ];
    for (const [id, status] of writes) {
      expect((await admin.put(objective(id), { status, note: null })).statusCode, id).toBe(200);
    }
    for (const [id, body] of [
      ['SC.L2-3.13.11', { implementationLevel: 'partial' }],
      ['AC.L2-3.1.1', { implementationStatement: 'We use SSO.' }],
      ['IA.L2-3.5.3', { implementationLevel: 'none' }],
    ] as const) {
      expect((await admin.patch(requirement(id), body)).statusCode, id).toBe(200);
    }

    const body = view((await admin.get('/api/assessment')).body);
    expect(body.evaluation).toEqual(evaluateAssessment(catalog, await storedInput(h), REGULATION));
    // 3.13.11 Not Met at partial is POA&M-eligible and has no open item; 3.5.3 at none is not.
    expect(body.openPoamRequirementIds).toEqual([]);
    expect(body.evaluation.conditional.blockers.filter((b) => b.code === 'poam_missing')).toEqual([
      {
        code: 'poam_missing',
        requirementId: 'SC.L2-3.13.11',
        citation: REGULATION.poamRequiredForNotMet.citation,
      },
    ]);

    const catalogObjectives = catalog.requirements.flatMap((r) => r.objectives.map((o) => o.id));
    const listed = body.objectiveResults.map((r) => r.objectiveId);
    expect(listed).toEqual(catalogObjectives.filter((id) => listed.includes(id)));
    expect(new Set(listed)).toEqual(new Set(writes.map(([id]) => id)));

    const catalogRequirements = catalog.requirements.map((r) => r.id);
    const states = body.requirementStates.map((s) => s.requirementId);
    expect(states).toEqual(['AC.L2-3.1.1', 'IA.L2-3.5.3', 'SC.L2-3.13.11']);
    expect(states).toEqual(catalogRequirements.filter((id) => states.includes(id)));

    const encryption = body.evaluation.outcomes.find((o) => o.requirementId === 'SC.L2-3.13.11');
    expect(encryption?.implementationLevel).toBe('partial');
    expect(body.objectiveResults[0]).toMatchObject({
      objectiveId: '3.1.1[a]',
      status: 'met',
      note: null,
      updatedBy: { id: admin.user?.id, displayName: 'Ada Admin' },
    });
  });

  it('gives 404 when there is no assessment row', async () => {
    const h = await createHarness();
    harnesses.push(h);
    const admin = await h.setupAdmin();
    expect((await admin.get('/api/assessment')).statusCode).toBe(200);
    // Setup always creates the assessment; remove it to reach the state the route guards against.
    await h.removeAssessments();

    const response = await admin.get('/api/assessment');
    expect(response.statusCode).toBe(404);
    expect(errorEnvelopeSchema.parse(response.json()).error.code).toBe('not_found');

    // Writes have nothing to write to either.
    const put = await admin.put(objective('3.1.1[a]'), { status: 'met', note: null });
    expect(put.statusCode).toBe(404);
    const patch = await admin.patch(requirement('AC.L2-3.1.1'), { implementationStatement: 'x' });
    expect(patch.statusCode).toBe(404);
    const settings = await admin.patch('/api/assessment', { type: 'c3pao' });
    expect(settings.statusCode).toBe(404);
  });

  it('the active assessment is the earliest created, then the smallest id', async () => {
    const h = await createHarness();
    harnesses.push(h);
    const admin = await h.setupAdmin();
    const first = view((await admin.get('/api/assessment')).body).assessment;
    const active = async () => view((await admin.get('/api/assessment')).body).assessment.id;
    const [row] = await h.db.select().from(assessment);
    if (!row) throw new Error('no assessment');
    const extra = (id: string, createdAt: string) => ({
      id,
      type: 'c3pao' as const,
      catalogVersion: first.catalogVersion,
      createdAt,
      updatedAt: createdAt,
    });

    // Created later: never the active one.
    await h.db.insert(assessment).values(extra(randomUUID(), '2999-01-01T00:00:00.000Z'));
    expect(await active()).toBe(first.id);

    // Created at the same instant: the smaller id, though it was inserted after.
    await h.db.insert(assessment).values(extra('!', row.createdAt));
    expect(await active()).toBe('!');
    // A larger id at the same instant does not take over.
    await h.db.insert(assessment).values(extra('~', row.createdAt));
    expect(await active()).toBe('!');

    // One millisecond earlier wins whatever its id.
    const earlier = new Date(Date.parse(row.createdAt) - 1).toISOString();
    await h.db.insert(assessment).values(extra('~~', earlier));
    expect(await active()).toBe('~~');
  });

  it('needs a session', async () => {
    const h = await createHarness();
    harnesses.push(h);
    await h.setupAdmin();
    const response = await h.client().get('/api/assessment');
    expect(response.statusCode).toBe(401);
  });
});

describe('requirement fields', () => {
  it('requirement fields always sent: both keys on the view and the write response, null when unset', async () => {
    const h = await createHarness();
    harnesses.push(h);
    const admin = await h.setupAdmin();

    const statement = await admin.patch(requirement('AC.L2-3.1.1'), {
      implementationStatement: 'We use SSO.',
    });
    expect(statement.statusCode, statement.body).toBe(200);
    const written = JSON.parse(statement.body) as { requirementState: Record<string, unknown> };
    expect(written.requirementState).toHaveProperty('plannedImplementation', null);
    expect(written.requirementState).toHaveProperty('naRationale', null);

    const planned = await admin.patch(requirement('AC.L2-3.1.2'), {
      plannedImplementation: 'Soon',
    });
    expect(planned.statusCode, planned.body).toBe(200);

    // A no-op on a requirement with no row still answers with both keys.
    const noop = await admin.patch(requirement('AC.L2-3.1.3'), { implementationStatement: '  ' });
    const noopState = (JSON.parse(noop.body) as { requirementState: Record<string, unknown> })
      .requirementState;
    expect(noopState).toHaveProperty('plannedImplementation', null);
    expect(noopState).toHaveProperty('naRationale', null);

    const raw = JSON.parse((await admin.get('/api/assessment')).body) as {
      requirementStates: Record<string, unknown>[];
    };
    expect(raw.requirementStates).toHaveLength(2);
    expect(raw.requirementStates[0]).toMatchObject({
      plannedImplementation: null,
      naRationale: null,
    });
    expect(raw.requirementStates[1]).toMatchObject({
      plannedImplementation: 'Soon',
      naRationale: null,
    });
  });
});
