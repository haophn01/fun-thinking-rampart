import { afterEach, describe, expect, it } from 'vitest';
import { findActiveAssessment } from '../assessment/repository';
import { AppError } from '../errors';
import { createHarness, type Client, type Harness } from '../testing/harness';
import { buildPrompt, LIVE_PROMPT_VERSION, selectPromptInput } from './prompt';
import { loadDraftWorkspace, promptFor } from './workspace';

const harnesses: Harness[] = [];

afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.close();
});

const REQUIREMENT = 'AC.L2-3.1.1';

/** What the shop's records hold that a prompt must never carry. */
const SECRETS = {
  email: 'holder.private@example.com',
  person: 'Priya Holder-Private',
  evidenceNote: 'Badge logs live in the locked cabinet by the loading dock',
  objectiveNote: 'Checked by Priya on the night shift',
  policyTitle: 'Confidential Access Policy Volume Seven',
  removedRole: 'Retired Night Watch',
  providerServices: 'Private backup vault contract 77',
  responsibilityNote: 'Split per the 2019 handshake deal',
  officer: 'Officer Hidden-Name',
};

async function ok(response: Promise<{ statusCode: number; body: string }>, status = 200) {
  const answer = await response;
  expect(answer.statusCode, answer.body).toBe(status);
  return (answer.body === '' ? {} : JSON.parse(answer.body)) as Record<string, unknown>;
}

/** A shop's records, through the api: what may reach the prompt and what may not. */
async function seed(h: Harness, admin: Client) {
  await ok(
    admin.post('/api/users', {
      email: SECRETS.email,
      displayName: 'Holder Private',
      role: 'contributor',
      password: 'contributor password 1',
    }),
    201,
  );
  await ok(
    admin.patch('/api/system-profile', {
      systemName: 'Shop Floor Network',
      securityContact: SECRETS.officer,
      securityContactEmail: SECRETS.email,
    }),
  );
  await ok(
    admin.post('/api/ssp/roles', {
      title: 'IT Lead',
      person: SECRETS.person,
      userCount: 1,
      privileged: true,
    }),
    201,
  );
  const removed = (await ok(
    admin.post('/api/ssp/roles', { title: SECRETS.removedRole, userCount: 2, privileged: false }),
    201,
  )) as { role: { id: string } };
  await ok(admin.delete(`/api/ssp/roles/${removed.role.id}`), 204);
  await ok(admin.post('/api/ssp/assets', { name: 'Front desk PC', category: 'cui' }), 201);
  await ok(admin.post('/api/ssp/assets', { name: 'Badge reader', category: 'spa' }), 201);
  const provider = (await ok(
    admin.post('/api/ssp/providers', {
      name: 'Acme Cloud',
      providerType: 'cloud',
      services: SECRETS.providerServices,
    }),
    201,
  )) as { provider: { id: string } };
  await ok(
    admin.put(`/api/ssp/responsibilities/${REQUIREMENT}`, {
      party: 'shared',
      providerId: provider.provider.id,
      note: SECRETS.responsibilityNote,
    }),
  );
  await ok(
    admin.put(`/api/assessment/objectives/${encodeURIComponent('3.1.1[a]')}`, {
      status: 'met',
      note: SECRETS.objectiveNote,
    }),
  );
  await ok(
    admin.post('/api/evidence', {
      title: 'Badge logs',
      description: SECRETS.evidenceNote,
      containsCui: false,
    }),
    201,
  );
  await ok(admin.post('/api/policies', { title: SECRETS.policyTitle, description: null }), 201);
  const active = await findActiveAssessment(h.db);
  if (active === undefined) throw new Error('no assessment');
  return active.id;
}

describe('the draft workspace', () => {
  it('the prompt holds only the named fields', async () => {
    const h = await createHarness();
    harnesses.push(h);
    const admin = await h.setupAdmin();
    const assessmentId = await seed(h, admin);

    const workspace = await loadDraftWorkspace(h.db, assessmentId);
    // The workspace itself holds none of it: it is narrowed as it is read.
    const held = JSON.stringify(workspace);
    for (const [what, secret] of Object.entries(SECRETS)) {
      expect(held.includes(secret), `the workspace holds the ${what}`).toBe(false);
    }
    expect(workspace.roles).toEqual([{ title: 'IT Lead' }]);
    expect(workspace.profile).toEqual({ systemName: 'Shop Floor Network' });

    const { result, objectives } = await promptFor(h.db, assessmentId, REQUIREMENT);
    expect(result.kind).toBe('prompt');
    const text = result.kind === 'prompt' ? result.text : '';
    expect(result).toMatchObject({ version: LIVE_PROMPT_VERSION });
    for (const [what, secret] of Object.entries(SECRETS)) {
      expect(text.includes(secret), `the prompt holds the ${what}`).toBe(false);
    }
    // What it may say: the system, the role titles, the categories, the providers and the row.
    expect(text).toContain('Shop Floor Network');
    expect(text).toContain('Roles: IT Lead');
    expect(text).not.toContain(SECRETS.removedRole);
    expect(text).toMatch(/Asset types: .+, .+/);
    expect(text).toContain('Acme Cloud (');
    expect(text).toMatch(/Responsibility for this requirement: .*Acme Cloud/);
    // The objectives with their statuses, in the requirement's order.
    expect(objectives).toEqual([
      { id: '3.1.1[a]', status: 'met' },
      { id: '3.1.1[b]', status: 'not_assessed' },
      { id: '3.1.1[c]', status: 'not_assessed' },
      { id: '3.1.1[d]', status: 'not_assessed' },
      { id: '3.1.1[e]', status: 'not_assessed' },
      { id: '3.1.1[f]', status: 'not_assessed' },
    ]);

    // Nothing Met and no statement elsewhere: nothing to say. An unknown requirement: not found.
    expect((await promptFor(h.db, assessmentId, 'AC.L2-3.1.2')).result).toEqual({
      kind: 'nothing-to-say',
    });
    const unknown = await promptFor(h.db, assessmentId, 'AC.L2-3.1.99').then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(unknown).toBeInstanceOf(AppError);
    expect((unknown as AppError).code).toBe('not_found');
  });

  it('promptFor builds the live version', async () => {
    const h = await createHarness();
    harnesses.push(h);
    const admin = await h.setupAdmin();
    const assessmentId = await seed(h, admin);

    const { result } = await promptFor(h.db, assessmentId, REQUIREMENT);
    expect(result).toMatchObject({ kind: 'prompt', version: LIVE_PROMPT_VERSION });
    // Byte for byte the live version built from the same workspace, with no version named.
    const input = selectPromptInput(await loadDraftWorkspace(h.db, assessmentId), REQUIREMENT);
    expect(input.help).not.toBeNull();
    expect(result).toEqual(buildPrompt(input));
    expect(result).toEqual(buildPrompt(input, LIVE_PROMPT_VERSION));
  });

  it("a removed provider names no one, and another assessment's records stay out", async () => {
    const h = await createHarness();
    harnesses.push(h);
    const admin = await h.setupAdmin();
    const assessmentId = await seed(h, admin);
    const providers = (await ok(admin.get('/api/ssp/providers'))) as {
      providers: { id: string }[];
    };
    // A provider in use can't be removed through the api; take it off the row first.
    await ok(
      admin.put(`/api/ssp/responsibilities/${REQUIREMENT}`, {
        party: 'organization',
        providerId: null,
        note: null,
      }),
    );
    for (const provider of providers.providers) {
      await ok(admin.delete(`/api/ssp/providers/${provider.id}`), 204);
    }
    const workspace = await loadDraftWorkspace(h.db, assessmentId);
    expect(workspace.providers).toEqual([]);
    const { result } = await promptFor(h.db, assessmentId, REQUIREMENT);
    const text = result.kind === 'prompt' ? result.text : '';
    expect(text).not.toContain('Acme Cloud');

    // A made-up assessment id holds nothing.
    const empty = await loadDraftWorkspace(h.db, '00000000-0000-4000-8000-000000000000');
    expect(empty).toMatchObject({
      profile: { systemName: null },
      roles: [],
      assets: [],
      providers: [],
      objectiveStatuses: {},
      statements: {},
    });
  });
});
