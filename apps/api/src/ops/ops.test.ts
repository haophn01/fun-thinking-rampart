import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { asc, eq } from 'drizzle-orm';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  PROJECT_HELP_LINKS,
  WIZARD_STEPS,
  errorEnvelopeSchema,
  helpResponseSchema,
  helperResponseSchema,
  wizardResponseSchema,
  type OpsSettingKey,
  type WizardResponse,
} from '../contract';
import { first, writeTx } from '../db';
import { auditEvent, opsSettings } from '../db/tables';
import { markWizardStep, readOpsSetting, writeOpsSetting } from './settings';
import {
  ADMIN,
  createHarness,
  type Client,
  type Harness,
  type HarnessOptions,
} from '../testing/harness';

const HELP = '/api/ops/help';
const HELPER_URL = '/api/ops/helper';
const WIZARD = '/api/ops/wizard';
const FINISH = '/api/ops/wizard/finish';
const step = (id: string) => `/api/ops/wizard/steps/${id}`;

const DANA = { name: 'Dana Ruiz', phone: '+1 (555) 010-2000', email: 'dana@example.com' };
const CARL = {
  email: 'carl@example.com',
  displayName: 'Carl Contributor',
  role: 'contributor',
  password: 'contributor password',
} as const;

const harnesses: Harness[] = [];
let dataDir = '';

beforeAll(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'rampart-ops-'));
});

afterAll(() => {
  rmSync(dataDir, { recursive: true, force: true });
});

afterEach(async () => {
  for (const made of harnesses.splice(0)) await made.close();
});

async function harness(options: HarnessOptions = {}): Promise<Harness> {
  const made = await createHarness(options);
  harnesses.push(made);
  return made;
}

/** An installed Rampart, as its service runs it (the data folder needs nothing in it here). */
const installed = (): HarnessOptions => ({
  env: { INSTALLED: 'true', RAMPART_DATA_DIR: dataDir },
});

async function world(options: HarnessOptions = {}): Promise<{ h: Harness; admin: Client }> {
  const h = await harness(options);
  const admin = await h.setupAdmin();
  return { h, admin };
}

/** The ops events, oldest first, with before and after parsed. */
async function opsEvents(h: Harness) {
  const rows = await h.db.select().from(auditEvent).orderBy(asc(auditEvent.id));
  return rows
    .filter((row) => row.action.startsWith('ops.'))
    .map((row) => ({
      action: row.action,
      actorUserId: row.actorUserId,
      entityType: row.entityType,
      entityId: row.entityId,
      at: row.at,
      before: JSON.parse(row.before ?? 'null') as unknown,
      after: JSON.parse(row.after ?? 'null') as unknown,
    }));
}

function errorOf(response: LightMyRequestResponse) {
  return errorEnvelopeSchema.parse(response.json()).error;
}

/** The dotted path of each validation issue. */
function fieldsOf(response: LightMyRequestResponse): string[] {
  const issues = errorOf(response).details as { path: (string | number)[] }[];
  return issues.map((issue) => issue.path.join('.'));
}

function wizardOf(response: LightMyRequestResponse): WizardResponse {
  expect(response.statusCode, response.body).toBe(200);
  return wizardResponseSchema.parse(response.json());
}

const doneSteps = (wizard: WizardResponse) =>
  wizard.steps.filter((one) => one.done).map((one) => one.id);

/**
 * Marks a backup step done the way its own route does (A3's place and Recovery Sheet routes):
 * `POST /api/ops/wizard/steps/:step` refuses them.
 */
async function markBackupStep(h: Harness, admin: Client, id: 'backup-place' | 'recovery-sheet') {
  await writeTx(h.db, (tx) =>
    markWizardStep(tx, id, {
      actorUserId: admin.user?.id ?? '',
      at: h.clock.now(),
      requestId: `req-${id}`,
      log: { warn: () => undefined },
    }),
  );
}

describe('the helper', () => {
  it("the helper's name, phone and email are checked", async () => {
    const { h, admin } = await world();

    // Blanks are trimmed, a decomposed name is stored composed (NFC), and blank fields are null.
    const saved = await admin.put(HELPER_URL, {
      name: '  José Ortiz\t',
      phone: ' 555-0100 ',
      email: '   ',
    });
    expect(saved.statusCode, saved.body).toBe(200);
    expect(helperResponseSchema.parse(saved.json())).toEqual({
      helper: { name: 'José Ortiz', phone: '555-0100', email: null },
    });

    // All null (or all blank) clears the helper.
    const cleared = await admin.put(HELPER_URL, { name: ' ', phone: '', email: null });
    expect(cleared.statusCode, cleared.body).toBe(200);
    expect(cleared.json()).toEqual({ helper: null });
    expect((await h.client().get(HELP)).json()).toMatchObject({ helper: null });

    // A phone or an email alone is enough; the edges of each field pass.
    for (const helper of [
      { name: null, phone: '911', email: null },
      { name: null, phone: null, email: 'a@b' },
      { name: 'A', phone: null, email: `${'x'.repeat(242)}@example.com` },
      { name: 'N'.repeat(100), phone: '1'.repeat(40), email: null },
      { name: 'Dana', phone: '+44 (20) 7946.0000', email: null },
    ]) {
      const response = await admin.put(HELPER_URL, helper);
      expect(response.statusCode, JSON.stringify(helper)).toBe(200);
      expect(response.json(), JSON.stringify(helper)).toEqual({ helper });
    }

    // Each refusal is a 400 naming the field, and changes nothing.
    const before = first(
      await h.db.select().from(opsSettings).where(eq(opsSettings.key, 'helper')),
    );
    const refusals: [Record<string, unknown>, string][] = [
      [{ name: 'Dana', phone: null, email: null }, 'phone'],
      [{ name: 'Dana', phone: '  ', email: '' }, 'phone'],
      [{ ...DANA, phone: '12' }, 'phone'],
      [{ ...DANA, phone: '1'.repeat(41) }, 'phone'],
      [{ ...DANA, phone: '+() -.' }, 'phone'],
      [{ ...DANA, phone: '555 0100 ext 2' }, 'phone'],
      [{ ...DANA, email: 'dana.example.com' }, 'email'],
      [{ ...DANA, email: 'dana@' }, 'email'],
      [{ ...DANA, email: 'dana ruiz@example.com' }, 'email'],
      [{ ...DANA, email: `${'x'.repeat(243)}@example.com` }, 'email'],
      [{ ...DANA, name: 'N'.repeat(101) }, 'name'],
      [{ ...DANA, name: 'Dana\u0007 Ruiz' }, 'name'],
      [{ ...DANA, name: 'Dana\u0000' }, 'name'],
      [{ ...DANA, name: 'Dana\u0085Ruiz' }, 'name'],
      [{ ...DANA, email: 'dana@exam\u0001ple.com' }, 'email'],
      [{ ...DANA, name: 42 }, 'name'],
      [{ name: 'Dana', phone: '555 0100' }, 'email'],
    ];
    for (const [body, field] of refusals) {
      const response = await admin.put(HELPER_URL, body);
      expect(response.statusCode, JSON.stringify(body)).toBe(400);
      expect(errorOf(response).code).toBe('validation_failed');
      expect(fieldsOf(response), JSON.stringify(body)).toContain(field);
    }
    const unknown = await admin.put(HELPER_URL, { ...DANA, title: 'IT' });
    expect(unknown.statusCode).toBe(400);
    expect(
      first(await h.db.select().from(opsSettings).where(eq(opsSettings.key, 'helper'))),
    ).toEqual(before);

    // Only an admin saves the helper.
    const contributor = await admin.post('/api/users', CARL);
    expect(contributor.statusCode, contributor.body).toBe(201);
    const carl = await h.signIn(CARL.email, CARL.password);
    expect(errorOf(await carl.put(HELPER_URL, DANA)).code).toBe('forbidden');
  });

  it('saving the helper is audited once per change', async () => {
    const { h, admin } = await world();
    const actor = admin.user?.id;

    // The first save: the helper (before null), and the wizard's helper step with it.
    h.clock.advance(60_000);
    const savedAt = h.clock.now().toISOString();
    expect((await admin.put(HELPER_URL, DANA)).statusCode).toBe(200);
    // The same helper again, after trimming, writes nothing more.
    h.clock.advance(60_000);
    const again = await admin.put(HELPER_URL, { ...DANA, name: ` ${DANA.name} ` });
    expect(again.statusCode).toBe(200);
    expect(again.json()).toEqual({ helper: DANA });
    const afterTwo = await opsEvents(h);
    expect(afterTwo.filter((event) => event.action === 'ops.helper_updated')).toEqual([
      {
        action: 'ops.helper_updated',
        actorUserId: actor,
        entityType: 'ops_settings',
        entityId: 'helper',
        at: savedAt,
        before: null,
        after: DANA,
      },
    ]);
    expect(afterTwo.map((event) => event.action)).toEqual([
      'ops.helper_updated',
      'ops.wizard_step_done',
    ]);
    expect(afterTwo[1]).toMatchObject({
      entityType: 'ops_settings',
      entityId: 'wizard',
      before: null,
      after: { done: ['helper'], finishedAt: null },
    });

    // A change is audited with before and after; clearing it too.
    const moved = { ...DANA, phone: '555 0199' };
    await admin.put(HELPER_URL, moved);
    await admin.put(HELPER_URL, { name: null, phone: null, email: null });
    const helperEvents = (await opsEvents(h)).filter((e) => e.action === 'ops.helper_updated');
    expect(helperEvents.map((event) => [event.before, event.after])).toEqual([
      [null, DANA],
      [DANA, moved],
      [moved, null],
    ]);
    // The wizard's step was already done: no second step event.
    expect((await opsEvents(h)).filter((e) => e.action === 'ops.wizard_step_done')).toHaveLength(1);

    // Saved for good: a restart reads the same, and the row names who saved it, and when.
    await admin.put(HELPER_URL, DANA);
    const restarted = await h.reopen();
    harnesses.push(restarted);
    expect((await restarted.client().get(HELP)).json()).toMatchObject({ helper: DANA });
    const row = first(await h.db.select().from(opsSettings).where(eq(opsSettings.key, 'helper')));
    expect(row).toMatchObject({ updatedBy: actor, updatedAt: h.clock.now().toISOString() });
    expect(JSON.parse(row?.value ?? '')).toEqual(DANA);

    // Clearing a helper that was never set writes no helper event: only the wizard's step, as
    // "No one yet" is an answer too.
    const fresh = await world();
    const none = await fresh.admin.put(HELPER_URL, { name: null, phone: null, email: null });
    expect(none.json()).toEqual({ helper: null });
    expect((await opsEvents(fresh.h)).map((event) => [event.action, event.entityId])).toEqual([
      ['ops.wizard_step_done', 'wizard'],
    ]);
    expect(
      first(await fresh.h.db.select().from(opsSettings).where(eq(opsSettings.key, 'helper'))),
    ).toBeUndefined();
  });

  it('Get help answers signed out', async () => {
    const h = await harness();
    // Before setup, and with no helper: null, with the project's links.
    const empty = await h.client().get(HELP);
    expect(empty.statusCode, empty.body).toBe(200);
    expect(helpResponseSchema.parse(empty.json())).toEqual({
      helper: null,
      links: [...PROJECT_HELP_LINKS],
    });

    const admin = await h.setupAdmin();
    expect((await admin.put(HELPER_URL, DANA)).statusCode).toBe(200);
    for (const client of [h.client(), admin]) {
      const answer = await client.get(HELP);
      expect(answer.statusCode).toBe(200);
      expect(answer.json()).toEqual({ helper: DANA, links: [...PROJECT_HELP_LINKS] });
    }
    // A locked session still gets help: the route is public.
    expect((await admin.post('/api/session/lock')).statusCode).toBe(204);
    expect((await admin.get(HELP)).json()).toMatchObject({ helper: DANA });
  });

  it('an unreadable setting reads as unset', async () => {
    const { h, admin } = await world(installed());
    const plant = async (key: string, value: string) => {
      await h.db
        .insert(opsSettings)
        .values({ key, value, updatedBy: null, updatedAt: h.clock.now().toISOString() })
        .onConflictDoUpdate({ target: opsSettings.key, set: { value } });
    };
    const secretValues = ['Secret Sam', 'Not JSON at all', 'Bad Wizard Steps'];

    // A value that isn't the helper's shape, and one that isn't JSON.
    await plant('helper', JSON.stringify({ name: secretValues[0], phone: 7 }));
    expect((await h.client().get(HELP)).json()).toEqual({ helper: null, links: [] });
    await plant('helper', `{${secretValues[1] ?? ''}`);
    expect((await h.client().get(HELP)).json()).toEqual({ helper: null, links: [] });

    // A wizard with a step it doesn't know: unset, so the wizard starts again.
    await plant('wizard', JSON.stringify({ done: [secretValues[2]], finishedAt: null }));
    expect(doneSteps(wizardOf(await admin.get(WIZARD)))).toEqual(['account', 'two-step']);

    // Each read logged the key, and no log line holds the value.
    const unreadable = h.logs.filter(
      (line) => line.msg === 'ops setting unreadable, read as unset',
    );
    expect(unreadable.map((line) => line.key)).toEqual(['helper', 'helper', 'wizard']);
    expect(unreadable.every((line) => line.level === 40)).toBe(true);
    const all = JSON.stringify(h.logs);
    for (const value of secretValues) expect(all).not.toContain(value);

    // Saving over it works, and its before is unset.
    expect((await admin.put(HELPER_URL, DANA)).statusCode).toBe(200);
    expect((await h.client().get(HELP)).json()).toMatchObject({ helper: DANA });
    expect((await opsEvents(h)).find((e) => e.entityId === 'helper')?.before).toBeNull();
  });
});

describe('the wizard', () => {
  it('the wizard is required only on an unfinished installed Rampart', async () => {
    // Installed and not finished: required, with account and two-step done.
    const { h, admin } = await world(installed());
    expect(h.config.installed).toBe(true);
    const wizard = wizardOf(await admin.get(WIZARD));
    expect(wizard).toEqual({
      required: true,
      steps: WIZARD_STEPS.map((id) => ({ id, done: id === 'account' || id === 'two-step' })),
      finishedAt: null,
    });

    // A contributor is refused, and so is a signed-out caller.
    expect((await admin.post('/api/users', CARL)).statusCode).toBe(201);
    const carl = await h.signIn(CARL.email, CARL.password);
    for (const [url, send] of [
      [WIZARD, () => carl.get(WIZARD)],
      [step('helper'), () => carl.post(step('helper'))],
      [FINISH, () => carl.post(FINISH)],
    ] as const) {
      const refused = await send();
      expect(refused.statusCode, url).toBe(403);
      expect(errorOf(refused).code, url).toBe('forbidden');
    }
    expect(errorOf(await h.client().get(WIZARD)).code).toBe('unauthenticated');
    // An admin still at two-step sign-in is held there.
    const pending = await h.signIn(ADMIN.email, ADMIN.password, { mfa: 'as_stored' });
    expect(errorOf(await pending.get(WIZARD)).code).toBe('mfa_required');

    // Finished: no longer required, once all six steps are done.
    await admin.post(step('helper'));
    await markBackupStep(h, admin, 'backup-place');
    await markBackupStep(h, admin, 'recovery-sheet');
    await admin.post(step('trust'));
    expect(wizardOf(await admin.post(FINISH)).required).toBe(false);
    expect(wizardOf(await admin.get(WIZARD)).required).toBe(false);

    // Not installed (local, as a developer runs it): never required, finished or not.
    const local = await world();
    expect(local.h.config.installed).toBe(false);
    expect(wizardOf(await local.admin.get(WIZARD))).toMatchObject({
      required: false,
      finishedAt: null,
    });
  });

  it('the wizard finishes once, after its steps', async () => {
    const { h, admin } = await world(installed());

    // Finishing early is 409, naming the steps left, in order, and writes nothing.
    const early = await admin.post(FINISH);
    expect(early.statusCode).toBe(409);
    expect(errorOf(early)).toMatchObject({
      code: 'wizard_incomplete',
      details: { steps: ['helper', 'backup-place', 'recovery-sheet', 'trust'] },
    });
    // The wizard shows six steps, by id, with the two backup steps before trust.
    expect(wizardOf(await admin.get(WIZARD)).steps.map((one) => one.id)).toEqual([
      'account',
      'two-step',
      'helper',
      'backup-place',
      'recovery-sheet',
      'trust',
    ]);
    expect(await opsEvents(h)).toEqual([]);

    // Marking a step twice changes nothing the second time.
    h.clock.advance(1_000);
    expect(doneSteps(wizardOf(await admin.post(step('trust'))))).toEqual([
      'account',
      'two-step',
      'trust',
    ]);
    h.clock.advance(1_000);
    expect(doneSteps(wizardOf(await admin.post(step('trust'))))).toEqual([
      'account',
      'two-step',
      'trust',
    ]);
    expect(await opsEvents(h)).toMatchObject([
      {
        action: 'ops.wizard_step_done',
        entityType: 'ops_settings',
        entityId: 'wizard',
        before: null,
        after: { done: ['trust'], finishedAt: null },
      },
    ]);
    expect(errorOf(await admin.post(FINISH)).details).toEqual({
      steps: ['helper', 'backup-place', 'recovery-sheet'],
    });

    // Only helper and trust can be marked; anything else is a 400 and changes nothing.
    for (const id of ['account', 'two-step', 'backup', 'HELPER', '%20']) {
      const refused = await admin.post(step(id));
      expect(refused.statusCode, id).toBe(400);
      expect(errorOf(refused).code, id).toBe('validation_failed');
    }

    // Finishing needs both backup steps: the helper and trust alone aren't enough.
    await admin.post(step('helper'));
    expect(errorOf(await admin.post(FINISH)).details).toEqual({
      steps: ['backup-place', 'recovery-sheet'],
    });
    await markBackupStep(h, admin, 'recovery-sheet');
    expect(errorOf(await admin.post(FINISH)).details).toEqual({ steps: ['backup-place'] });
    await markBackupStep(h, admin, 'backup-place');

    // Steps are stored in wizard order, whatever order they were marked in.
    const all = ['helper', 'backup-place', 'recovery-sheet', 'trust'];
    const row = first(await h.db.select().from(opsSettings).where(eq(opsSettings.key, 'wizard')));
    expect(JSON.parse(row?.value ?? '')).toEqual({ done: all, finishedAt: null });

    // Finishing: two at once, then again later, write one event and keep the first time.
    h.clock.advance(60_000);
    const finishedAt = h.clock.now().toISOString();
    const [one, two] = await Promise.all([admin.post(FINISH), admin.post(FINISH)]);
    for (const response of [one, two]) {
      expect(wizardOf(response)).toEqual({
        required: false,
        steps: WIZARD_STEPS.map((id) => ({ id, done: true })),
        finishedAt,
      });
    }
    h.clock.advance(60_000);
    expect(wizardOf(await admin.post(FINISH)).finishedAt).toBe(finishedAt);
    // A step marked after the finish changes nothing either.
    expect(wizardOf(await admin.post(step('helper'))).finishedAt).toBe(finishedAt);
    const finished = (await opsEvents(h)).filter((e) => e.action === 'ops.wizard_finished');
    expect(finished).toEqual([
      {
        action: 'ops.wizard_finished',
        actorUserId: admin.user?.id,
        entityType: 'ops_settings',
        entityId: 'wizard',
        at: finishedAt,
        before: { done: all, finishedAt: null },
        after: { done: all, finishedAt },
      },
    ]);

    // A restart finds it finished.
    const restarted = await h.reopen();
    harnesses.push(restarted);
    const again = await restarted.signIn(ADMIN.email, ADMIN.password);
    expect(wizardOf(await again.get(WIZARD))).toMatchObject({ required: false, finishedAt });
  });
});

describe('the backup settings', () => {
  it('the backup settings read safely and the wizard keeps its four steps', async () => {
    const { h, admin } = await world(installed());
    const warned: { key: string }[] = [];
    const log = { warn: (fields: { key: OpsSettingKey }) => warned.push(fields) };
    const context = () => ({
      actorUserId: admin.user?.id ?? '',
      at: h.clock.now(),
      requestId: 'req-backup-settings',
      log,
    });
    const plant = async (key: string, value: string) => {
      await h.db
        .insert(opsSettings)
        .values({ key, value, updatedBy: null, updatedAt: h.clock.now().toISOString() })
        .onConflictDoUpdate({ target: opsSettings.key, set: { value } });
    };
    const place = {
      kind: 'usb' as const,
      path: 'E:\\Rampart backups',
      savedAt: h.clock.now().toISOString(),
    };

    // Unset reads as null, and so does a stored value that fails its schema, naming only the key.
    expect(await readOpsSetting(h.db, 'backupPlace', log)).toBeNull();
    const secret = 'Z:\\Secret Folder Name';
    await plant('backupPlace', JSON.stringify({ kind: 'cloud', path: secret, savedAt: 'today' }));
    expect(await readOpsSetting(h.db, 'backupPlace', log)).toBeNull();
    await plant('recoverySheet', '{"sheetId": "not json');
    expect(await readOpsSetting(h.db, 'recoverySheet', log)).toBeNull();
    await plant('recoverySheet', JSON.stringify({ sheetId: 'x', confirmedAt: null }));
    expect(await readOpsSetting(h.db, 'recoverySheet', log)).toBeNull();
    expect(warned).toEqual([
      { key: 'backupPlace' },
      { key: 'recoverySheet' },
      { key: 'recoverySheet' },
    ]);
    expect(JSON.stringify(warned)).not.toContain('Secret');

    // A good value is written with its audit event once, and reads back.
    expect(
      await writeTx(h.db, (tx) =>
        writeOpsSetting(tx, 'backupPlace', place, 'ops.backup_place_changed', context()),
      ),
    ).toBe(true);
    expect(
      await writeTx(h.db, (tx) =>
        writeOpsSetting(tx, 'backupPlace', place, 'ops.backup_place_changed', context()),
      ),
    ).toBe(false);
    expect(await readOpsSetting(h.db, 'backupPlace', log)).toEqual(place);
    expect(await opsEvents(h)).toMatchObject([
      {
        action: 'ops.backup_place_changed',
        entityType: 'ops_settings',
        entityId: 'backupPlace',
        before: null,
        after: place,
      },
    ]);

    // The backup steps can be marked done, and are stored in wizard order.
    await writeTx(h.db, (tx) => markWizardStep(tx, 'recovery-sheet', context()));
    await writeTx(h.db, (tx) => markWizardStep(tx, 'backup-place', context()));
    await admin.post(step('helper'));
    const row = first(await h.db.select().from(opsSettings).where(eq(opsSettings.key, 'wizard')));
    expect(JSON.parse(row?.value ?? '')).toEqual({
      done: ['helper', 'backup-place', 'recovery-sheet'],
      finishedAt: null,
    });
    // Only by their own routes: the wizard's step route still refuses them.
    for (const id of ['backup-place', 'recovery-sheet']) {
      expect((await admin.post(step(id))).statusCode, id).toBe(400);
    }

    // The wizard shows all six steps, and finishes once those are done.
    const wizard = wizardOf(await admin.get(WIZARD));
    expect(wizard.steps.map((one) => one.id)).toEqual([...WIZARD_STEPS]);
    expect(WIZARD_STEPS).toHaveLength(6);
    expect(errorOf(await admin.post(FINISH)).details).toEqual({ steps: ['trust'] });
    await admin.post(step('trust'));
    const finished = wizardOf(await admin.post(FINISH));
    expect(finished.required).toBe(false);
    expect(finished.steps.every((one) => one.done)).toBe(true);
  });
});

describe('what the ops api runs outside itself', () => {
  it('the harness runs nothing outside the app, and records what the app asks for', async () => {
    const h = await harness();
    const { runners } = h.ops;
    expect(runners.scheduler).toBe(false);

    // The engine: not set up by default, one command at a time, each recorded.
    expect(await runners.engine.run({ command: 'run', reason: 'manual' })).toMatchObject({
      ok: false,
      command: 'run',
      code: 'not_set_up',
    });
    let release = () => {};
    h.ops.answerEngine(
      (request) =>
        new Promise((resolve) => {
          release = () => {
            resolve({
              ok: true,
              command: request.command,
              result: { relocked: 0, current: 1, pending: 0 },
            });
          };
        }),
    );
    const held = runners.engine.run({ command: 'relock' });
    expect(runners.engine.running()).toBe('relock');
    expect(await runners.engine.run({ command: 'test' })).toMatchObject({
      ok: false,
      code: 'busy',
    });
    release();
    expect(await held).toMatchObject({ ok: true, command: 'relock' });
    expect(runners.engine.running()).toBeNull();
    expect(h.ops.engineCalls).toEqual([
      { command: 'run', reason: 'manual' },
      { command: 'relock' },
    ]);

    // The restore task starts by default, and can be told to fail; the feed is unavailable.
    expect(await runners.restoreTask.start()).toEqual({ ok: true });
    h.ops.answerRestoreTask({ ok: false, code: 'restore_task_failed', message: 'No.' });
    expect(await runners.restoreTask.start()).toMatchObject({ ok: false });
    expect(h.ops.restoreTaskStarts).toBe(2);
    expect(await runners.updateFeed.check('1.0.0')).toEqual({
      state: 'unavailable',
      latest: null,
      url: null,
    });
    expect(h.ops.feedChecks).toEqual(['1.0.0']);

    // A restart keeps the same fakes.
    const restarted = await h.reopen();
    harnesses.push(restarted);
    expect(restarted.ops).toBe(h.ops);
  });
});
