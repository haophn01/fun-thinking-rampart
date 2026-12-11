import { createServer } from 'node:net';
import { asc, eq } from 'drizzle-orm';
import type { LightMyRequestResponse } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { createOllamaClient, type OllamaClient } from '../ai/ollama';
import { startFakeOllama, type FakeOllama } from '../ai/testing/fake-ollama';
import {
  AI_DEFAULT_MODEL,
  AI_DEFAULT_QUIET_HOURS,
  AI_PREVIEW_URL,
  AI_SETTING_DEFAULT,
  AI_SETTING_URL,
  aiPreviewResponseSchema,
  aiSettingResponseSchema,
  aiStoredSettingSchema,
  errorEnvelopeSchema,
  type AiSettingRead,
} from '../contract';
import { auditEvent, opsSettings } from '../db/tables';
import { AppError } from '../errors';
import { ROUTE_MATRIX } from '../security/route-matrix';
import { createHarness, type Client, type Harness } from '../testing/harness';
import { suiteTempDir } from '../testing/temp-dir';
import {
  checkOllamaReady,
  planAiChange,
  prepareAiChange,
  probeOllama,
  settingMoved,
  storeAiChange,
  viewOf,
} from './ai';

const tempDir = suiteTempDir();

const fakes: FakeOllama[] = [];
const harnesses: Harness[] = [];

afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.close();
  for (const fake of fakes.splice(0)) await fake.close();
});

const MODEL = AI_DEFAULT_MODEL;
const OTHER_MODEL = 'phi4-mini:3.8b';
const REQUIREMENT = 'AC.L2-3.1.1';
const OTHER_REQUIREMENT = 'AC.L2-3.1.2';

/** A fake Ollama on a port the OS picks, closed after the test. */
async function fake(options: Parameters<typeof startFakeOllama>[0] = {}): Promise<FakeOllama> {
  const started = await startFakeOllama(options);
  fakes.push(started);
  return started;
}

/** A fake holding the default model, 2.5 GB. */
function fakeWithModel(): Promise<FakeOllama> {
  return fake({ models: [{ name: MODEL, size: 2_500_000_000 }] });
}

/** A fake that was closed: nothing listens at its address. */
async function closedFake(): Promise<FakeOllama> {
  const closed = await startFakeOllama();
  await closed.close();
  return closed;
}

const clientFor = (target: FakeOllama, shortTimeoutMs?: number): OllamaClient =>
  createOllamaClient({
    baseUrl: target.baseUrl,
    ...(shortTimeoutMs === undefined ? {} : { shortTimeoutMs }),
  });

/** An app with its admin and a contributor; installed by Setup when `installed`. */
async function world(installed: boolean, ollama?: OllamaClient) {
  const env: Record<string, string> = {};
  if (installed) Object.assign(env, { INSTALLED: 'true', RAMPART_DATA_DIR: tempDir('ai') });
  const h = await createHarness({ env, ...(ollama === undefined ? {} : { ollama }) });
  harnesses.push(h);
  const admin = await h.setupAdmin();
  const added = await admin.post('/api/users', {
    email: 'contributor@example.com',
    displayName: 'Contributor',
    role: 'contributor',
    password: 'contributor password 1',
  });
  expect(added.statusCode, added.body).toBe(201);
  const contributor = await h.signIn('contributor@example.com', 'contributor password 1');
  return { h, admin, contributor };
}

const codeOf = (response: LightMyRequestResponse) =>
  errorEnvelopeSchema.parse(JSON.parse(response.body)).error.code;

async function read(client: Client) {
  const response = await client.get(AI_SETTING_URL);
  expect(response.statusCode, response.body).toBe(200);
  return aiSettingResponseSchema.parse(response.json());
}

async function put(client: Client, body: unknown) {
  const response = await client.put(AI_SETTING_URL, body);
  expect(response.statusCode, response.body).toBe(200);
  return aiSettingResponseSchema.parse(response.json());
}

async function changes(h: Harness) {
  const rows = await h.db.select().from(auditEvent).orderBy(asc(auditEvent.id));
  return rows.filter((row) => row.action === 'ops.ai_changed');
}

async function settingRows(h: Harness) {
  return h.db.select().from(opsSettings).where(eq(opsSettings.key, 'ai'));
}

/** Stores the setting as a row, past the api (a row kept from an install, say). */
async function storeSetting(h: Harness, value: unknown, by: string) {
  await h.db.insert(opsSettings).values({
    key: 'ai',
    value: JSON.stringify(value),
    updatedBy: by,
    updatedAt: h.clock.now().toISOString(),
  });
}

const OFF_VIEW = {
  on: false,
  quietHours: AI_DEFAULT_QUIET_HOURS,
  model: MODEL,
  changedAt: null,
  ollama: { state: 'not_checked' },
};

// ---------- the parts, without a database ----------

describe('the Ollama probe', () => {
  it('reads the version and whether the model is there, with its size', async () => {
    const target = await fake({
      version: '0.12.3',
      models: [
        { name: MODEL, size: 2_500_000_000 },
        { name: 'llama3.2:latest', size: 2_000_000_000 },
      ],
    });
    const client = clientFor(target);
    expect(await probeOllama(client, MODEL)).toEqual({
      state: 'running',
      version: '0.12.3',
      model: { present: true, sizeBytes: 2_500_000_000 },
    });
    // A tag without its own `:` is `:latest`, as Ollama reads it.
    expect(await probeOllama(client, 'llama3.2')).toEqual({
      state: 'running',
      version: '0.12.3',
      model: { present: true, sizeBytes: 2_000_000_000 },
    });
    expect(await probeOllama(client, OTHER_MODEL)).toEqual({
      state: 'running',
      version: '0.12.3',
      model: { present: false, sizeBytes: null },
    });
    // Only the two short reads: never a generate.
    expect(target.requests.map((seen) => `${seen.method} ${seen.path}`)).toEqual([
      'GET /api/version',
      'GET /api/tags',
      'GET /api/version',
      'GET /api/tags',
      'GET /api/version',
      'GET /api/tags',
    ]);
  });

  it('says not running when nothing answers, or nothing answers in time', async () => {
    expect(await probeOllama(clientFor(await closedFake()), MODEL)).toEqual({
      state: 'not_running',
    });
    const hanging = await fakeWithModel();
    hanging.hang = true;
    expect(await probeOllama(clientFor(hanging, 100), MODEL)).toEqual({ state: 'not_running' });
  });

  it("says unexpected for an answer that isn't Ollama's", async () => {
    const target = await fakeWithModel();
    const client = clientFor(target);
    // The version isn't JSON.
    target.nextAnswers.push({ status: 200, body: '<html>hello</html>', contentType: 'text/html' });
    expect(await probeOllama(client, MODEL)).toEqual({ state: 'unexpected' });
    // The version is fine, the listing isn't.
    target.nextAnswers.push({ status: 200, body: '{"version":"0.12.3"}' });
    target.nextAnswers.push({ status: 500, body: 'oops', contentType: 'text/plain' });
    expect(await probeOllama(client, MODEL)).toEqual({ state: 'unexpected' });
    // A version the answer can't carry: empty, or over 100 characters.
    for (const version of ['', 'v'.repeat(101)]) {
      target.nextAnswers.push({ status: 200, body: JSON.stringify({ version }) });
      expect(await probeOllama(client, MODEL), JSON.stringify(version)).toEqual({
        state: 'unexpected',
      });
    }
    // A 100-character version is fine.
    target.version = 'v'.repeat(100);
    expect(await probeOllama(client, MODEL)).toMatchObject({ version: 'v'.repeat(100) });
  });

  it("reads a size that isn't a whole number of bytes as unknown", async () => {
    const target = await fake({ models: [{ name: MODEL, size: 1.5 }] });
    expect(await probeOllama(clientFor(target), MODEL)).toMatchObject({
      model: { present: true, sizeBytes: null },
    });
    target.models = [{ name: MODEL, size: -1 }];
    expect(await probeOllama(clientFor(target), MODEL)).toMatchObject({
      model: { present: true, sizeBytes: null },
    });
  });

  it('the fake listens on a port it is given', async () => {
    const port = await new Promise<number>((resolve) => {
      const probe = createServer();
      probe.listen(0, '127.0.0.1', () => {
        const address = probe.address();
        probe.close(() => {
          resolve(typeof address === 'object' && address !== null ? address.port : 0);
        });
      });
    });
    const target = await fake({ port });
    expect(target.baseUrl).toBe(`http://127.0.0.1:${String(port)}`);
    expect(await probeOllama(clientFor(target), MODEL)).toMatchObject({ state: 'running' });
    // A port something already listens on is refused, never shared.
    await expect(startFakeOllama({ port })).rejects.toThrow(/EADDRINUSE/);
  });
});

describe('checking Ollama before AI goes on', () => {
  async function refusal(promise: Promise<unknown>): Promise<string> {
    const error: unknown = await promise.then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(AppError);
    return (error as AppError).code;
  }

  it('refuses in plain words when Ollama is not running, or the model is missing', async () => {
    expect(await refusal(checkOllamaReady(clientFor(await closedFake()), MODEL))).toBe(
      'ai_ollama_not_running',
    );
    const target = await fakeWithModel();
    expect(await refusal(checkOllamaReady(clientFor(target), OTHER_MODEL))).toBe(
      'ai_model_missing',
    );
    target.nextAnswers.push({ status: 200, body: 'not json', contentType: 'text/plain' });
    expect(await refusal(checkOllamaReady(clientFor(target), MODEL))).toBe('ai_ollama_not_running');
    target.nextAnswers.push({ status: 200, body: '{"version":"0.12.3"}' });
    target.nextAnswers.push({ status: 200, body: '{"nothing":true}' });
    expect(await refusal(checkOllamaReady(clientFor(target), MODEL))).toBe('ai_ollama_not_running');
    expect(await checkOllamaReady(clientFor(target), MODEL)).toEqual({
      state: 'running',
      version: target.version,
      model: { present: true, sizeBytes: 2_500_000_000 },
    });
  });
});

describe('the view of the setting', () => {
  const stored: AiSettingRead = {
    on: true,
    quietHours: { startHour: 21, endHour: 5 },
    model: MODEL,
    changedAt: '2026-12-01T00:00:00.000Z',
  };

  it('asks Ollama only while AI is effectively on', async () => {
    const target = await fakeWithModel();
    const ollama = clientFor(target);
    // Stored on, not installed: off, and no request.
    expect(await viewOf({ ollama, installed: false }, stored)).toEqual({
      available: false,
      on: false,
      quietHours: stored.quietHours,
      model: MODEL,
      changedAt: stored.changedAt,
      ollama: { state: 'not_checked' },
    });
    // Installed, stored off: off, and no request.
    expect(await viewOf({ ollama, installed: true }, { ...stored, on: false })).toMatchObject({
      available: true,
      on: false,
      ollama: { state: 'not_checked' },
    });
    expect(target.requests).toEqual([]);
    // Installed and on: asked.
    expect(await viewOf({ ollama, installed: true }, stored)).toMatchObject({
      available: true,
      on: true,
      ollama: { state: 'running', model: { present: true } },
    });
    expect(target.requests).toHaveLength(2);
  });
});

describe('a setting that moved under a change', () => {
  const read: AiSettingRead = {
    on: true,
    quietHours: { startHour: 19, endHour: 6 },
    model: MODEL,
    changedAt: '2026-12-01T00:00:00.000Z',
  };

  it('is any difference from the setting the plan was made from', () => {
    expect(settingMoved(read, { ...read, quietHours: { startHour: 19, endHour: 6 } })).toBe(false);
    expect(settingMoved({ ...AI_SETTING_DEFAULT }, { ...AI_SETTING_DEFAULT })).toBe(false);
    expect(settingMoved(read, { ...read, on: false })).toBe(true);
    expect(settingMoved(read, { ...read, model: OTHER_MODEL })).toBe(true);
    expect(settingMoved(read, { ...read, quietHours: { startHour: 19, endHour: 5 } })).toBe(true);
    // The same values saved again later still moved: someone else wrote in between.
    expect(settingMoved(read, { ...read, changedAt: '2026-12-02T00:00:00.000Z' })).toBe(true);
    expect(settingMoved({ ...AI_SETTING_DEFAULT }, read)).toBe(true);
  });
});

describe('planning a change to the AI setting', () => {
  const off: AiSettingRead = { ...AI_SETTING_DEFAULT };
  const on: AiSettingRead = {
    ...AI_SETTING_DEFAULT,
    on: true,
    changedAt: '2026-12-01T00:00:00.000Z',
  };
  const hours = { startHour: 20, endHour: 5 };

  it('checks Ollama only when AI goes on, or its model changes while on', () => {
    expect(planAiChange(off, { on: true })).toEqual({
      next: { on: true, quietHours: AI_DEFAULT_QUIET_HOURS, model: MODEL },
      changed: true,
      checkOllama: true,
    });
    expect(planAiChange(off, { on: true, model: OTHER_MODEL })).toMatchObject({
      next: { on: true, model: OTHER_MODEL },
      checkOllama: true,
    });
    expect(planAiChange(on, { model: OTHER_MODEL })).toMatchObject({
      next: { on: true, model: OTHER_MODEL },
      changed: true,
      checkOllama: true,
    });
    // On already: nothing turns on, nothing changes, nothing to check.
    expect(planAiChange(on, { on: true })).toMatchObject({ changed: false, checkOllama: false });
    expect(planAiChange(on, { on: true, model: MODEL })).toMatchObject({
      changed: false,
      checkOllama: false,
    });
    // The hours while on: no check.
    expect(planAiChange(on, { quietHours: hours })).toEqual({
      next: { on: true, quietHours: hours, model: MODEL },
      changed: true,
      checkOllama: false,
    });
    // Off, or anything while off, never checks.
    expect(planAiChange(on, { on: false })).toMatchObject({ changed: true, checkOllama: false });
    expect(planAiChange(on, { on: false, model: OTHER_MODEL })).toMatchObject({
      next: { on: false, model: OTHER_MODEL },
      checkOllama: false,
    });
    expect(planAiChange(off, { model: OTHER_MODEL })).toMatchObject({
      changed: true,
      checkOllama: false,
    });
    expect(planAiChange(off, { on: false })).toMatchObject({ changed: false, checkOllama: false });
    expect(planAiChange(off, { quietHours: { ...AI_DEFAULT_QUIET_HOURS } })).toMatchObject({
      changed: false,
      checkOllama: false,
    });
  });
});

// ---------- the routes (Postgres) ----------

describe('the AI setting api', () => {
  it('AI turns on only on an installed Rampart, by an admin', async () => {
    // Not installed: anyone signed in reads it as off and not available, even with a stored on
    // row (one kept from somewhere else), and nobody can change it.
    const target = await fakeWithModel();
    const local = await world(false, clientFor(target));
    await storeSetting(
      local.h,
      {
        on: true,
        quietHours: AI_DEFAULT_QUIET_HOURS,
        model: MODEL,
        changedAt: '2026-12-01T00:00:00.000Z',
        changedBy: local.admin.user?.id ?? '',
      },
      local.admin.user?.id ?? '',
    );
    for (const client of [local.admin, local.contributor]) {
      expect(await read(client)).toEqual({
        available: false,
        ...OFF_VIEW,
        changedAt: '2026-12-01T00:00:00.000Z',
      });
    }
    const refused = await local.admin.put(AI_SETTING_URL, { on: true });
    expect(refused.statusCode, refused.body).toBe(404);
    expect(codeOf(refused)).toBe('ai_unavailable');
    // A bad body is a 400 there too: the body is checked before the install.
    const badLocal = await local.admin.put(AI_SETTING_URL, {});
    expect(badLocal.statusCode).toBe(400);
    expect(codeOf(badLocal)).toBe('validation_failed');
    // And a contributor is refused before either.
    const contributorLocal = await local.contributor.put(AI_SETTING_URL, {});
    expect(contributorLocal.statusCode).toBe(403);
    expect(codeOf(contributorLocal)).toBe('forbidden');
    expect(await changes(local.h)).toEqual([]);
    expect(target.requests).toEqual([]);

    // Installed: available, off until an admin turns it on.
    const { h, admin, contributor } = await world(true, clientFor(target));
    expect(await read(admin)).toEqual({ available: true, ...OFF_VIEW });
    expect(await read(contributor)).toEqual({ available: true, ...OFF_VIEW });

    const fromContributor = await contributor.put(AI_SETTING_URL, { on: true });
    expect(fromContributor.statusCode).toBe(403);
    expect(codeOf(fromContributor)).toBe('forbidden');

    for (const body of [
      {},
      { on: 'true' },
      { on: true, by: 'someone' },
      { quietHours: { startHour: 24, endHour: 6 } },
      { quietHours: { startHour: 6, endHour: 6 } },
      { model: 'has a space' },
      { model: 'm'.repeat(101) },
    ]) {
      const response = await admin.put(AI_SETTING_URL, body);
      expect(response.statusCode, JSON.stringify(body)).toBe(400);
      expect(codeOf(response)).toBe('validation_failed');
    }
    expect(await changes(h)).toEqual([]);
    expect(await settingRows(h)).toEqual([]);
    expect(target.requests).toEqual([]);
  });

  it('turning AI on checks Ollama first', async () => {
    // Nothing listens: refused, nothing stored, nothing audited.
    const closed = await closedFake();
    const down = await world(true, clientFor(closed));
    const notRunning = await down.admin.put(AI_SETTING_URL, { on: true });
    expect(notRunning.statusCode, notRunning.body).toBe(409);
    expect(codeOf(notRunning)).toBe('ai_ollama_not_running');
    expect(await settingRows(down.h)).toEqual([]);
    expect(await changes(down.h)).toEqual([]);

    // Ollama runs without the model: refused, nothing stored, nothing audited.
    const target = await fake({ models: [{ name: OTHER_MODEL, size: 2_000_000_000 }] });
    const { h, admin } = await world(true, clientFor(target));
    const missing = await admin.put(AI_SETTING_URL, { on: true });
    expect(missing.statusCode, missing.body).toBe(409);
    expect(codeOf(missing)).toBe('ai_model_missing');
    expect(await settingRows(h)).toEqual([]);
    expect(await changes(h)).toEqual([]);

    // With the model: on, one event holding before and after.
    target.models.push({ name: MODEL, size: 2_500_000_000 });
    const at = h.clock.now().toISOString();
    const turnedOn = await put(admin, { on: true });
    expect(turnedOn).toEqual({
      available: true,
      on: true,
      quietHours: AI_DEFAULT_QUIET_HOURS,
      model: MODEL,
      changedAt: at,
      ollama: {
        state: 'running',
        version: target.version,
        model: { present: true, sizeBytes: 2_500_000_000 },
      },
    });
    const stored = aiStoredSettingSchema.parse(JSON.parse((await settingRows(h))[0]?.value ?? ''));
    expect(stored).toEqual({
      on: true,
      quietHours: AI_DEFAULT_QUIET_HOURS,
      model: MODEL,
      changedAt: at,
      changedBy: admin.user?.id,
    });
    const events = await changes(h);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ entityType: 'ops_settings', entityId: 'ai' });
    expect(events[0]?.before).toBeNull();
    expect(JSON.parse(events[0]?.after ?? 'null')).toEqual(stored);

    // A repeat changes nothing and writes no event.
    h.clock.advance(60_000);
    expect(await put(admin, { on: true })).toMatchObject({ on: true, changedAt: at });
    expect(await changes(h)).toHaveLength(1);

    // A model change while on is checked too: a missing one is refused and nothing changes.
    const otherMissing = await admin.put(AI_SETTING_URL, { model: 'granite4:3b' });
    expect(codeOf(otherMissing)).toBe('ai_model_missing');
    expect(await changes(h)).toHaveLength(1);
    expect(await put(admin, { model: OTHER_MODEL })).toMatchObject({
      on: true,
      model: OTHER_MODEL,
      ollama: { state: 'running', model: { present: true, sizeBytes: 2_000_000_000 } },
    });
    expect(await changes(h)).toHaveLength(2);

    // Off makes no request at all, and is stored with its event.
    const seen = target.requests.length;
    expect(await put(admin, { on: false })).toMatchObject({
      on: false,
      model: OTHER_MODEL,
      ollama: { state: 'not_checked' },
    });
    expect(target.requests).toHaveLength(seen);
    const afterOff = await changes(h);
    expect(afterOff).toHaveLength(3);
    expect(JSON.parse(afterOff[2]?.after ?? 'null')).toMatchObject({ on: false });

    // While off, the hours and the model change with no request either.
    const hours = { startHour: 22, endHour: 4 };
    expect(await put(admin, { quietHours: hours, model: 'granite4:3b' })).toMatchObject({
      on: false,
      quietHours: hours,
      model: 'granite4:3b',
      ollama: { state: 'not_checked' },
    });
    expect(target.requests).toHaveLength(seen);
    expect(await changes(h)).toHaveLength(4);

    // Ollama stops: turning on is refused again, and the stored setting stays off.
    await target.close();
    const stopped = await admin.put(AI_SETTING_URL, { on: true });
    expect(codeOf(stopped)).toBe('ai_ollama_not_running');
    expect(await read(admin)).toMatchObject({ on: false });
    expect(await changes(h)).toHaveLength(4);
    // Audit log stays intact.
    const verify = await admin.get('/api/audit/verify');
    expect(verify.json()).toMatchObject({ ok: true });
  });

  it('what the setting says about Ollama', async () => {
    const target = await fakeWithModel();
    const { h, admin, contributor } = await world(true, clientFor(target));
    // Off: not checked, and no request.
    expect((await read(contributor)).ollama).toEqual({ state: 'not_checked' });
    expect(target.requests).toEqual([]);

    await put(admin, { on: true });
    expect((await read(contributor)).ollama).toEqual({
      state: 'running',
      version: target.version,
      model: { present: true, sizeBytes: 2_500_000_000 },
    });

    // The model goes away from Ollama: still running, the model missing.
    target.models = [];
    expect((await read(admin)).ollama).toEqual({
      state: 'running',
      version: target.version,
      model: { present: false, sizeBytes: null },
    });

    // A non-JSON answer: unexpected.
    target.nextAnswers.push({ status: 200, body: '<html></html>', contentType: 'text/html' });
    expect((await read(admin)).ollama).toEqual({ state: 'unexpected' });

    // The hours change while on: the answer still says how Ollama is.
    target.models = [{ name: MODEL, size: 2_500_000_000 }];
    expect(await put(admin, { quietHours: { startHour: 1, endHour: 5 } })).toMatchObject({
      on: true,
      ollama: { state: 'running' },
    });

    // Ollama stops: not running, and the setting stays on.
    await target.close();
    expect(await read(admin)).toMatchObject({ on: true, ollama: { state: 'not_running' } });

    // An unreadable stored row reads as off, with no request.
    const seen = target.requests.length;
    const stored = (await settingRows(h))[0]?.value ?? '';
    await h.db.update(opsSettings).set({ value: '{"on":"yes"}' }).where(eq(opsSettings.key, 'ai'));
    expect(await read(admin)).toEqual({ available: true, ...OFF_VIEW });
    expect(target.requests).toHaveLength(seen);
    // Turning on over it reads it as off, checks, and stores a whole setting again.
    await h.db.update(opsSettings).set({ value: stored }).where(eq(opsSettings.key, 'ai'));
    expect(await read(admin)).toMatchObject({ on: true });
  });

  it('with AI off nothing reaches Ollama', async () => {
    // Installed, off, on the harness's own client: every route's sample, the GET and the preview.
    const { h, admin } = await world(true);
    const samples = Object.entries(ROUTE_MATRIX)
      // The ones that end the session go last, so every other one runs signed in.
      .sort(([a], [b]) => Number(endsSession(a)) - Number(endsSession(b)));
    for (const [key, entry] of samples) {
      const method = key.split(' ')[0] as 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
      const { upload, body } = entry.sample;
      if (upload !== undefined) {
        await admin.upload(entry.sample.url, upload.bytes, upload.fileName);
      } else {
        await admin.request(method, entry.sample.url, body === undefined ? {} : { body });
      }
    }
    expect(h.ollamaCalls).toEqual([]);

    // A fake behind the app, AI off: the GET, the preview and turning off make no request.
    const target = await fakeWithModel();
    const other = await world(true, clientFor(target));
    expect((await read(other.admin)).ollama).toEqual({ state: 'not_checked' });
    const preview = await other.admin.get(`${AI_PREVIEW_URL}/${REQUIREMENT}`);
    expect(preview.statusCode, preview.body).toBe(200);
    expect(await put(other.admin, { on: false })).toMatchObject({ on: false });
    expect(target.requests).toEqual([]);
    expect(other.h.ollamaCalls).toEqual([]);
  });

  it('a change made while Ollama was checked is refused, and stores nothing', async () => {
    const target = await fake({
      models: [
        { name: MODEL, size: 2_500_000_000 },
        { name: OTHER_MODEL, size: 2_000_000_000 },
      ],
    });
    const { h, admin } = await world(true, clientFor(target));
    const adminId = admin.user?.id ?? '';
    const context = () => ({
      actorUserId: adminId,
      at: h.clock.now(),
      requestId: 'race-test',
      log: { warn: () => undefined },
    });
    const deps = { db: h.db, ollama: clientFor(target), installed: true };

    // One admin turns AI on: the plan is made and Ollama checked...
    const prepared = await prepareAiChange(deps, { on: true }, context());
    expect(prepared.plan.checkOllama).toBe(true);
    // ...while another admin changes the model (AI still off, so no check for it).
    h.clock.advance(1_000);
    expect(await put(admin, { model: 'granite4:3b' })).toMatchObject({ model: 'granite4:3b' });
    const between = await settingRows(h);
    const eventsBetween = await changes(h);
    expect(eventsBetween).toHaveLength(1);

    // The first write is refused: AI would go on with a model nobody checked.
    const refused: unknown = await storeAiChange(deps, prepared, context()).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(AppError);
    expect((refused as AppError).statusCode).toBe(409);
    expect((refused as AppError).code).toBe('ai_ollama_not_running');
    expect(await settingRows(h)).toEqual(between);
    expect(await changes(h)).toHaveLength(1);
    expect(await read(admin)).toMatchObject({ on: false, model: 'granite4:3b' });

    // Asked again, the plan is made from what is stored now, and is checked for that model.
    const again = await admin.put(AI_SETTING_URL, { on: true });
    expect(codeOf(again)).toBe('ai_model_missing');
    expect(await put(admin, { on: true, model: MODEL })).toMatchObject({ on: true, model: MODEL });
    expect(await changes(h)).toHaveLength(2);
  });

  it('the harness client records each address and answers not running', async () => {
    const { h, admin } = await world(true);
    const refused = await admin.put(AI_SETTING_URL, { on: true });
    expect(codeOf(refused)).toBe('ai_ollama_not_running');
    expect(h.ollamaCalls).toHaveLength(1);
    expect(h.ollamaCalls[0]).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/api\/version$/);
  });
});

function endsSession(key: string): boolean {
  return key === 'DELETE /api/session' || key === 'POST /api/session/lock';
}

describe('the preview', () => {
  it('the preview', async () => {
    const { h, admin, contributor } = await world(false);
    // Nothing Met and no statement: nothing to say yet.
    const nothing = await contributor.get(`${AI_PREVIEW_URL}/${REQUIREMENT}`);
    expect(nothing.statusCode, nothing.body).toBe(200);
    expect(aiPreviewResponseSchema.parse(nothing.json())).toEqual({ kind: 'nothing-to-say' });

    // One objective Met: the prompt, as the builder writes it.
    const met = await admin.put(`/api/assessment/objectives/${encodeURIComponent('3.1.1[a]')}`, {
      status: 'met',
      note: null,
    });
    expect(met.statusCode, met.body).toBe(200);
    const named = await admin.patch('/api/system-profile', { systemName: 'Shop Floor Network' });
    expect(named.statusCode, named.body).toBe(200);
    const preview = await contributor.get(`${AI_PREVIEW_URL}/${REQUIREMENT}`);
    expect(preview.statusCode, preview.body).toBe(200);
    const answer = aiPreviewResponseSchema.parse(preview.json());
    expect(answer).toMatchObject({ kind: 'prompt', version: 'ssp-draft-2' });
    const text = answer.kind === 'prompt' ? answer.text : '';
    expect(text).toContain(`${REQUIREMENT}: `);
    expect(text).toContain('Shop Floor Network');
    expect(text).toContain('[a]');

    // Another requirement with a statement but nothing Met still has something to say.
    const stated = await admin.patch(`/api/assessment/requirements/${OTHER_REQUIREMENT}`, {
      implementationStatement: 'Users may run only the functions their job needs.',
    });
    expect(stated.statusCode, stated.body).toBe(200);
    const fromStatement = await admin.get(`${AI_PREVIEW_URL}/${OTHER_REQUIREMENT}`);
    expect(aiPreviewResponseSchema.parse(fromStatement.json())).toMatchObject({ kind: 'prompt' });

    // An unknown requirement, a too-long one, and no assessment at all.
    const unknown = await admin.get(`${AI_PREVIEW_URL}/AC.L2-3.1.99`);
    expect(unknown.statusCode).toBe(404);
    expect(codeOf(unknown)).toBe('not_found');
    const tooLong = await admin.get(`${AI_PREVIEW_URL}/${'A'.repeat(33)}`);
    expect(tooLong.statusCode).toBe(400);
    expect(codeOf(tooLong)).toBe('validation_failed');
    await h.removeAssessments();
    const none = await admin.get(`${AI_PREVIEW_URL}/${REQUIREMENT}`);
    expect(none.statusCode).toBe(404);
    expect(codeOf(none)).toBe('not_found');

    // Signed out: 401. The preview never reached Ollama: AI is off (not installed).
    const signedOut = await h.client().get(`${AI_PREVIEW_URL}/${REQUIREMENT}`);
    expect(signedOut.statusCode).toBe(401);
    expect(h.ollamaCalls).toEqual([]);
  });

  it('the preview reads the same prompt while AI is on', async () => {
    const target = await fakeWithModel();
    const { admin } = await world(true, clientFor(target));
    await admin.put(`/api/assessment/objectives/${encodeURIComponent('3.1.1[a]')}`, {
      status: 'met',
      note: null,
    });
    const before = (await admin.get(`${AI_PREVIEW_URL}/${REQUIREMENT}`)).body;
    await put(admin, { on: true });
    const seen = target.requests.length;
    const after = await admin.get(`${AI_PREVIEW_URL}/${REQUIREMENT}`);
    expect(after.statusCode, after.body).toBe(200);
    expect(after.body).toBe(before);
    // The preview itself never reaches Ollama.
    expect(target.requests).toHaveLength(seen);
  });
});
