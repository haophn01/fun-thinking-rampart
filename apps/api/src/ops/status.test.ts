import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { newBackupLock, newBackupPassword } from '../../ops/backup';
import { loadConfig } from '../config';
import {
  STATUS_CHECKS,
  bannedWordsIn,
  statusResponseSchema,
  type EngineErrorCode,
  type EngineState,
  type OpsSettingKey,
  type OpsSettingValue,
  type StatusCheck,
  type StatusResponse,
  type UpdateResultFile,
} from '../contract';
import { writeTx } from '../db';
import { opsSettings } from '../db/tables';
import {
  ADMIN,
  createHarness,
  type Client,
  type Harness,
  type HarnessOptions,
} from '../testing/harness';
import { RESTORE_RESULT_FILE } from './restore';
import { RESTORE_NOTICE_FILE } from './restore-notice';
import { writeOpsSetting } from './settings';
import { answerFor, createStatusChecks, type OpsMachine } from './status';
import { suiteTempDir } from '../testing/temp-dir';
import { unreadAntivirus } from '../uploads/scan';
import { createFakeScanner } from '../uploads/testing/fake-scanner';

const tempDir = suiteTempDir();

const STATUS = '/api/ops/status';
const FRESH = '/api/ops/status?fresh=true';
const MINUTE = 60_000;

const CARL = {
  email: 'carl@example.com',
  displayName: 'Carl Contributor',
  role: 'contributor',
  password: 'contributor password',
} as const;

const harnesses: Harness[] = [];
let root = '';

beforeAll(() => {
  root = tempDir('status');
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

afterEach(async () => {
  vi.useRealTimers();
  for (const made of harnesses.splice(0)) await made.close();
});

/** What the PC probe prints for these answers (see probes.ts). */
function pcSays(bitlocker: string | null, categories: string[]): string {
  return JSON.stringify({
    bitlocker,
    bitlockerError: null,
    profiles: categories.map((category, i) => ({ alias: `Adapter ${String(i)}`, category })),
    profilesError: null,
  });
}

type Answer = string | (() => Promise<string>);

/**
 * A fake PC: its probe prints `answer` (or what it gives), which a test may change between runs;
 * it keeps each call.
 */
interface FakePc {
  answer: Answer;
  calls: { dataDir: string; signal: AbortSignal }[];
  machine: OpsMachine;
}

function fakePc(first: Answer, platform: NodeJS.Platform = 'win32'): FakePc {
  const calls: FakePc['calls'] = [];
  const pc: FakePc = {
    answer: first,
    calls,
    machine: {
      platform,
      runProbe: (dataDir, signal) => {
        calls.push({ dataDir, signal });
        const { answer } = pc;
        return typeof answer === 'string' ? Promise.resolve(answer) : answer();
      },
    },
  };
  return pc;
}

/** The status once the PC answers `answer`: 10 s on, so `fresh` runs the probe again. */
async function after(h: Harness, admin: Client, pc: FakePc, answer: Answer) {
  pc.answer = answer;
  h.clock.advance(10_000);
  return statusOf(await admin.get(FRESH));
}

let folders = 0;
/** A data folder with an install.json as Setup writes it. */
function dataFolder(record: Record<string, unknown> = {}): string {
  folders += 1;
  const dir = join(root, `data-${String(folders)}`);
  mkdirSync(join(dir, 'config'), { recursive: true });
  writeFileSync(
    join(dir, 'config', 'install.json'),
    JSON.stringify({
      schema: 1,
      dataDir: dir,
      version: '1.0.0',
      ports: { https: 443, app: 41080, postgres: 41180 },
      serverNames: ['SHOP-PC', 'shop-pc.local', '192.168.1.20'],
      database: { name: 'rampart', owner: 'rampart_owner', app: 'rampart_app' },
      ...record,
    }),
  );
  return dir;
}

const installedEnv = (dir: string) => ({ INSTALLED: 'true', RAMPART_DATA_DIR: dir });

async function world(
  machine: OpsMachine,
  options: HarnessOptions = {},
): Promise<{ h: Harness; admin: Client }> {
  const h = await createHarness({ ...options, machine });
  harnesses.push(h);
  const admin = await h.setupAdmin();
  return { h, admin };
}

function statusOf(response: LightMyRequestResponse): StatusResponse {
  expect(response.statusCode, response.body).toBe(200);
  return statusResponseSchema.parse(response.json());
}

const checkOf = (status: StatusResponse, id: StatusCheck['id']) => {
  const check = status.checks.find((one) => one.id === id);
  if (check === undefined) throw new Error(`no ${id} check`);
  return check;
};

const statesOf = (status: StatusResponse) =>
  Object.fromEntries(status.checks.map((check) => [check.id, check.state]));

/** The backup and update checks of a Rampart with nothing to say about them: all —. */
const NOT_CHECKED = {
  backup: 'na',
  'backup-test': 'na',
  'recovery-sheet': 'na',
  updates: 'na',
} as const;

/** The backup and update checks of an installed Rampart whose backups are all in order. */
const BACKED_UP = {
  backup: 'go',
  'backup-test': 'go',
  'recovery-sheet': 'go',
  updates: 'go',
} as const;

/**
 * The two virus checks with nothing to say (sprint scan): no re-check yet (—), and on Windows the
 * harness's fake antivirus answers clean (GO); elsewhere uploads aren't checked (—). Their own
 * suite is status-virus.test.ts.
 */
const VIRUS_ON_WINDOWS = { 'stored-files': 'na', antivirus: 'go' } as const;
const VIRUS_OFF_WINDOWS = { 'stored-files': 'na', antivirus: 'na' } as const;

const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const check = (id: StatusCheck['id'], state: StatusCheck['state']): StatusCheck => ({
  id,
  state,
  line: 'a line',
  details: [],
});

/** The ISO time `ms` before the harness clock. */
const before = (h: Harness, ms: number) => new Date(h.clock.now().getTime() - ms).toISOString();

const QUIET_LOG = { warn: () => undefined };

/** Stores `value` under `key` as the admin would, through the settings writer. */
async function setSetting<K extends OpsSettingKey>(
  h: Harness,
  admin: Client,
  key: K,
  value: OpsSettingValue<K>,
): Promise<void> {
  const actorUserId = admin.user?.id;
  if (actorUserId === undefined) throw new Error('the admin has no user');
  await writeTx(h.db, (tx) =>
    writeOpsSetting(tx, key, value, 'ops.backup_place_changed', {
      actorUserId,
      at: h.clock.now(),
      requestId: 'status-test',
      log: QUIET_LOG,
    }),
  );
}

/** Writes `<dir>\backup\state.json` as the engine would (or any text, for a damaged one). */
function writeState(dir: string, state: EngineState | string): void {
  mkdirSync(join(dir, 'backup'), { recursive: true });
  const text = typeof state === 'string' ? state : JSON.stringify(state);
  writeFileSync(join(dir, 'backup', 'state.json'), text);
}

/** Writes `<dir>\config\update-result.json` as Setup's update step would. */
function writeUpdateResult(dir: string, result: UpdateResultFile | string): void {
  const text = typeof result === 'string' ? result : JSON.stringify(result);
  writeFileSync(join(dir, 'config', 'update-result.json'), text);
}

const BACKUP_ID = 'b0b0b0b0-0000-4000-8000-000000000001';
const FILE = 'Rampart-backup-20261201T020000Z.rampart';
const SHEET_ID = 'c0c0c0c0-0000-4000-8000-000000000001';
const PLACE = 'E:\\Rampart backups';

/** An engine state with nothing in it yet; `parts` fill it in. */
const engineState = (parts: Partial<EngineState> = {}): EngineState => ({
  schema: 1,
  lastBackup: null,
  lastGood: null,
  lastTest: null,
  lastGoodTest: null,
  relock: null,
  ...parts,
});

const goodBackup = (at: string): Partial<EngineState> => ({
  lastBackup: {
    at,
    outcome: 'ok',
    kind: 'daily',
    file: FILE,
    bytes: 2048,
    code: null,
    message: null,
  },
  lastGood: { at, file: FILE, backupId: BACKUP_ID },
});

const failedBackup = (code: EngineErrorCode, at: string): EngineState['lastBackup'] => ({
  at,
  outcome: 'failed',
  kind: 'daily',
  file: null,
  bytes: null,
  code,
  message: 'Rampart couldn’t make this backup.',
});

const goodTest = (at: string): Partial<EngineState> => ({
  lastTest: { at, outcome: 'ok', backupId: BACKUP_ID, code: null, message: null },
  lastGoodTest: { at, backupId: BACKUP_ID },
});

/** A place, a checked Recovery Sheet, a fresh backup and test, and an update check that found nothing. */
async function backedUp(h: Harness, admin: Client, dir: string): Promise<void> {
  const now = h.clock.now().toISOString();
  await setSetting(h, admin, 'backupPlace', { kind: 'usb', path: PLACE, savedAt: now });
  await setSetting(h, admin, 'recoverySheet', {
    sheetId: SHEET_ID,
    confirmedAt: now,
    checkedAt: now,
    helperCopyAt: null,
  });
  await setSetting(h, admin, 'updateCheck', {
    checkedAt: now,
    state: 'up-to-date',
    latest: '1.0.0',
    url: null,
  });
  writeState(dir, engineState({ ...goodBackup(now), ...goodTest(now) }));
}

/** Every line, title, text and label the answer and its checks show. */
function wordsOf(status: StatusResponse): string[] {
  const words = status.checks.map((one) => one.line);
  if (status.answer.kind === 'todo') {
    words.push(status.answer.title, status.answer.text, status.answer.action.label);
  }
  return words;
}

describe('the status checks', () => {
  it('the top answer is the first NO GO, or All OK', async () => {
    // Every combination of the three states over every check but `running`: the answer is the
    // first NO GO in check order, and no NO GO is ever skipped.
    const states = ['go', 'nogo', 'na'] as const;
    const ids = STATUS_CHECKS.filter((id) => id !== 'running');
    for (let n = 0; n < states.length ** ids.length; n += 1) {
      const checks = [
        check('running', 'go'),
        ...ids.map((id, i) => check(id, states[Math.floor(n / states.length ** i) % 3] ?? 'go')),
      ];
      const name = checks.map((one) => `${one.id}:${one.state}`).join(' ');
      const answer = answerFor(checks);
      const firstNoGo = checks.find((one) => one.state === 'nogo');
      if (firstNoGo === undefined) expect(answer, name).toEqual({ kind: 'ok' });
      else {
        expect(answer.kind, name).toBe('todo');
        if (answer.kind === 'todo') expect(answer.check, name).toBe(firstNoGo.id);
      }
    }

    // Through the route: a Public network comes before an unencrypted disk.
    const pc = fakePc(pcSays('2', ['Public']));
    const dir = dataFolder();
    const { h, admin } = await world(pc.machine, { env: installedEnv(dir) });
    await backedUp(h, admin, dir);
    const todo = statusOf(await admin.get(STATUS));
    expect(todo.checks.map((one) => one.id)).toEqual([...STATUS_CHECKS]);
    expect(statesOf(todo)).toMatchObject(BACKED_UP);
    expect(todo.answer).toMatchObject({
      kind: 'todo',
      check: 'network',
      action: { kind: 'steps', steps: 'network-private' },
    });

    expect((await after(h, admin, pc, pcSays('2', ['Private']))).answer).toMatchObject({
      kind: 'todo',
      check: 'disk-encrypted',
      action: { kind: 'steps', steps: 'bitlocker-on' },
    });

    const ok = await after(h, admin, pc, pcSays('1', ['Private', 'DomainAuthenticated']));
    expect(ok.answer).toEqual({ kind: 'ok' });
    expect(statesOf(ok)).toEqual({
      ...BACKED_UP,
      ...VIRUS_ON_WINDOWS,
      running: 'go',
      network: 'go',
      'disk-encrypted': 'go',
    });

    // A — is never the answer, even when nothing else is wrong.
    const unsure = await after(h, admin, pc, pcSays('0', []));
    expect(statesOf(unsure)).toEqual({
      ...BACKED_UP,
      ...VIRUS_ON_WINDOWS,
      running: 'go',
      network: 'na',
      'disk-encrypted': 'na',
    });
    expect(unsure.answer).toEqual({ kind: 'ok' });

    // A backup NO GO comes before both computer checks.
    writeState(dir, engineState({ ...goodBackup(before(h, 3 * DAY)), ...goodTest(before(h, 0)) }));
    expect((await after(h, admin, pc, pcSays('2', ['Public']))).answer).toMatchObject({
      kind: 'todo',
      check: 'backup',
    });

    // Any signed-in user reads it, not only an admin.
    await admin.post('/api/users', CARL);
    const carl = await h.signIn(CARL.email, CARL.password);
    expect(statusOf(await carl.get(STATUS)).answer).toMatchObject({
      kind: 'todo',
      check: 'backup',
    });
  });

  it('only an installed Rampart on Windows checks the PC', async () => {
    const dir = dataFolder();
    const cases: { name: string; platform: NodeJS.Platform; env: Record<string, string> }[] = [
      { name: 'local on Windows', platform: 'win32', env: {} },
      { name: 'hosted on Windows', platform: 'win32', env: { HOSTED: 'true' } },
      { name: 'installed on Linux', platform: 'linux', env: installedEnv(dir) },
    ];
    for (const { name, platform, env } of cases) {
      const pc = fakePc(pcSays('2', ['Public']), platform);
      const { h, admin } = await world(pc.machine, { env });
      // Installed on Linux still keeps backups, so they are checked there: in order here.
      const installed = env.INSTALLED === 'true';
      if (installed) await backedUp(h, admin, dir);
      const status = statusOf(await admin.get(FRESH));
      expect(statesOf(status), name).toEqual({
        ...(installed ? BACKED_UP : NOT_CHECKED),
        ...(platform === 'win32' ? VIRUS_ON_WINDOWS : VIRUS_OFF_WINDOWS),
        running: 'go',
        network: 'na',
        'disk-encrypted': 'na',
      });
      expect(status.answer, name).toEqual({ kind: 'ok' });
      expect(pc.calls, `${name} never runs the probe`).toHaveLength(0);
      const unchecked = [
        'network',
        'disk-encrypted',
        ...(installed ? [] : Object.keys(NOT_CHECKED)),
      ];
      for (const id of unchecked as StatusCheck['id'][]) {
        // An — says why, in words.
        expect(checkOf(status, id).line.length, name).toBeGreaterThan(0);
        expect(checkOf(status, id).line, name).not.toBe('—');
      }
      // Outside an installed Rampart, the backup and update checks say why they are —, and the
      // engine and the update feed are never asked.
      if (!installed) {
        for (const id of Object.keys(NOT_CHECKED) as StatusCheck['id'][]) {
          expect(checkOf(status, id).line, `${name} ${id}`).toMatch(/^Not checked: /);
        }
      }
      expect(h.ops.engineCalls, name).toEqual([]);
      expect(h.ops.feedChecks, name).toEqual([]);
      // Each case's app and database go now, not at the end, so a busy run has room.
      await h.close();
    }

    // Installed on Windows, the probe runs for the data folder.
    const pc = fakePc(pcSays('1', ['Private']));
    const { h, admin } = await world(pc.machine, { env: installedEnv(dir) });
    await backedUp(h, admin, dir);
    const status = statusOf(await admin.get(STATUS));
    expect(statesOf(status)).toEqual({
      ...BACKED_UP,
      ...VIRUS_ON_WINDOWS,
      running: 'go',
      network: 'go',
      'disk-encrypted': 'go',
    });
    expect(pc.calls.map((call) => call.dataDir)).toEqual([loadConfig(installedEnv(dir)).dataDir]);

    // A probe that can't run is — for both, with plain words and no stack trace.
    const down = await after(h, admin, pc, () =>
      Promise.reject(new Error('spawn powershell.exe ENOENT')),
    );
    expect(statesOf(down)).toEqual({
      ...BACKED_UP,
      ...VIRUS_ON_WINDOWS,
      running: 'go',
      network: 'na',
      'disk-encrypted': 'na',
    });
    for (const id of ['network', 'disk-encrypted'] as const) {
      expect(checkOf(down, id).line).toMatch(/^Couldn.t check/);
      expect(checkOf(down, id).details.join('\n')).not.toMatch(/\n\s+at /);
    }
  });

  it('the checks are cached, and a slow probe never holds the page', async () => {
    const dir = dataFolder();
    const pc = fakePc(pcSays('1', ['Private']));
    const { h, admin } = await world(pc.machine, { env: installedEnv(dir) });

    // Cached for 5 minutes.
    statusOf(await admin.get(STATUS));
    expect(pc.calls).toHaveLength(1);
    h.clock.advance(5 * MINUTE - 1);
    statusOf(await admin.get(STATUS));
    expect(pc.calls).toHaveLength(1);
    h.clock.advance(1);
    statusOf(await admin.get(STATUS));
    expect(pc.calls).toHaveLength(2);

    // `fresh` runs it again, but at most once every 10 s.
    statusOf(await admin.get(FRESH));
    expect(pc.calls).toHaveLength(2);
    h.clock.advance(10_000 - 1);
    statusOf(await admin.get(FRESH));
    expect(pc.calls).toHaveLength(2);
    h.clock.advance(1);
    statusOf(await admin.get(FRESH));
    expect(pc.calls).toHaveLength(3);

    // A clock moved back reads as stale, so the checks never stay stuck.
    h.clock.advance(-MINUTE);
    statusOf(await admin.get(STATUS));
    expect(pc.calls).toHaveLength(4);

    // Concurrent requests, fresh or not, share one run.
    let release: (stdout: string) => void = () => undefined;
    pc.answer = () =>
      new Promise<string>((resolve) => {
        release = resolve;
      });
    h.clock.advance(5 * MINUTE);
    const pending = [admin.get(STATUS), admin.get(FRESH), admin.get(STATUS)];
    await vi.waitFor(() => {
      expect(pc.calls).toHaveLength(5);
    });
    release(pcSays('2', ['Private']));
    const answers = (await Promise.all(pending)).map(statusOf);
    expect(pc.calls).toHaveLength(5);
    for (const answer of answers) expect(checkOf(answer, 'disk-encrypted').state).toBe('nogo');

    // A probe past 15 s is killed, and its checks are —. Timed on the timers, not the app clock.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const signals: AbortSignal[] = [];
    // A probe that never answers on its own, and ignores the kill: the page still gets its answer.
    const machine: OpsMachine = {
      platform: 'win32',
      runProbe: (_dataDir, signal) => {
        signals.push(signal);
        return new Promise<string>(() => undefined);
      },
    };
    const slowDir = dataFolder();
    let at = new Date('2026-11-23T09:00:00.000Z');
    const checks = createStatusChecks({
      config: loadConfig({ ...installedEnv(slowDir), DATABASE_URL: 'postgres://u@127.0.0.1:1/x' }),
      machine,
      now: () => at,
      scanner: createFakeScanner(),
      antivirus: unreadAntivirus(() => at),
    });
    const log = { warn: vi.fn() };
    let settled: StatusResponse | null = null;
    void checks.read({ fresh: false, log }).then((status) => {
      settled = status;
    });
    await vi.advanceTimersByTimeAsync(15_000 - 1);
    expect(settled).toBeNull();
    expect(signals[0]?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(signals[0]?.aborted).toBe(true);
    const status = settled as StatusResponse | null;
    if (status === null) throw new Error('the status did not answer at 15 s');
    // With no settings to read (no database here), the backup and update checks are — too.
    expect(statesOf(status)).toEqual({
      ...NOT_CHECKED,
      ...VIRUS_ON_WINDOWS,
      running: 'go',
      network: 'na',
      'disk-encrypted': 'na',
    });
    for (const id of ['network', 'disk-encrypted'] as const) {
      expect(checkOf(status, id).line).toMatch(/^Couldn.t check/);
      expect(checkOf(status, id).details.join('\n')).toMatch(/15 s/);
    }
    expect(log.warn).toHaveBeenCalled();

    // The timed-out run is cached like any other, and `fresh` 10 s later starts a new one.
    at = new Date(at.getTime() + 10_000 - 1);
    await checks.read({ fresh: true, log });
    expect(signals).toHaveLength(1);
    at = new Date(at.getTime() + 1);
    const next = checks.read({ fresh: true, log });
    await vi.advanceTimersByTimeAsync(0);
    expect(signals).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(15_000);
    await next;
  });

  it('status speaks plain words and keeps detail for the helper', async () => {
    const dir = dataFolder();
    const answers: StatusResponse[] = [];
    const outputs = [
      pcSays('1', ['Private']),
      pcSays('2', ['Public']),
      pcSays('2', ['Private']),
      pcSays('7', []),
      pcSays(null, ['Weird']),
      JSON.stringify({ bitlocker: null, bitlockerError: 'x', profiles: null, profilesError: 'y' }),
      'garbled',
    ];
    const pc = fakePc(pcSays('1', ['Private']));
    const { h, admin } = await world(pc.machine, { env: installedEnv(dir) });
    await backedUp(h, admin, dir);
    const databaseUrl = h.url;
    answers.push(statusOf(await admin.get(STATUS)));
    for (const stdout of outputs) answers.push(await after(h, admin, pc, stdout));
    answers.push(await after(h, admin, pc, () => Promise.reject(new Error('exit 1'))));
    for (const env of [{}, { HOSTED: 'true' }]) {
      const { admin } = await world(fakePc(pcSays('1', ['Private'])).machine, { env });
      answers.push(statusOf(await admin.get(STATUS)));
    }

    // Every todo and every kind of check showed up, and none of their words is technical.
    const kinds = new Set(answers.flatMap((one) => one.checks.map((c) => `${c.id}:${c.state}`)));
    for (const id of ['network', 'disk-encrypted']) {
      for (const state of ['go', 'nogo', 'na']) expect(kinds).toContain(`${id}:${state}`);
    }
    const todos = new Set(
      answers.map((one) => (one.answer.kind === 'todo' ? one.answer.check : 'ok')),
    );
    expect(todos).toEqual(new Set(['ok', 'network', 'disk-encrypted']));
    for (const answer of answers) {
      for (const text of wordsOf(answer)) expect(bannedWordsIn(text), text).toEqual([]);
    }

    // The IT details hold the version, the mode, the ports, the names and the data folder.
    const installed = answers[0];
    if (installed === undefined) throw new Error('no installed answer');
    const details = installed.details.join('\n');
    for (const part of ['1.0.0', 'installed', '443', '41080', '41180', 'SHOP-PC', '192.168.1.20']) {
      expect(details).toContain(part);
    }
    expect(details).toContain(dir);
    // And never a password or a URL holding one (the harness's database URL has both).
    const { password } = new URL(databaseUrl);
    expect(password.length).toBeGreaterThan(0);
    for (const answer of answers) {
      const text = JSON.stringify(answer);
      expect(text).not.toContain(databaseUrl);
      expect(text).not.toContain(`:${password}@`);
      expect(text).not.toMatch(/postgres(?:ql)?:\/\//);
    }
  });

  it('backups, the test, the Recovery Sheet and updates read as GO, NO GO or —', async () => {
    // The computer's own checks are both GO, so every todo here is one of the four.
    const pc = fakePc(pcSays('1', ['Private']));
    const dir = dataFolder();
    const made = await world(pc.machine, { env: installedEnv(dir) });
    const { h } = made;
    let { admin } = made;
    const seen: StatusResponse[] = [];
    const read = async () => {
      const status = statusOf(await admin.get(STATUS));
      seen.push(status);
      return status;
    };
    const sheet = (checkedAt: string) =>
      setSetting(h, admin, 'recoverySheet', {
        sheetId: SHEET_ID,
        confirmedAt: before(h, 400 * DAY),
        checkedAt,
        helperCopyAt: null,
      });

    // Nothing set up: backups and the sheet are NO GO, the test and updates —, backups first.
    let status = await read();
    expect(statesOf(status)).toMatchObject({
      backup: 'nogo',
      'backup-test': 'na',
      'recovery-sheet': 'nogo',
      updates: 'na',
    });
    expect(status.answer).toMatchObject({
      kind: 'todo',
      check: 'backup',
      action: { kind: 'link', to: '/backups' },
    });

    // A place but no sheet is still not set up; the sheet's own todo opens the sheet's page.
    const setUpAt = h.clock.now().toISOString();
    await setSetting(h, admin, 'backupPlace', { kind: 'usb', path: PLACE, savedAt: setUpAt });
    status = await read();
    expect(checkOf(status, 'backup').state).toBe('nogo');
    expect(checkOf(status, 'recovery-sheet').state).toBe('nogo');

    // With the sheet confirmed, the first backup is on its way (—) for 48 hours, then NO GO.
    await setSetting(h, admin, 'recoverySheet', {
      sheetId: SHEET_ID,
      confirmedAt: setUpAt,
      checkedAt: setUpAt,
      helperCopyAt: null,
    });
    status = await read();
    expect(checkOf(status, 'backup')).toMatchObject({
      state: 'na',
      line: 'The first backup is on its way',
    });
    expect(checkOf(status, 'recovery-sheet').state).toBe('go');
    expect(status.answer).toEqual({ kind: 'ok' });
    h.clock.advance(48 * HOUR);
    // A new session: the last one ended while the clock moved on.
    admin = await h.signIn(ADMIN.email, ADMIN.password);
    expect(checkOf(await read(), 'backup').state).toBe('na');
    h.clock.advance(1);
    status = await read();
    expect(checkOf(status, 'backup').state).toBe('nogo');
    expect(status.answer).toMatchObject({ check: 'backup', action: { to: '/backups' } });

    // A failed attempt with no good backup: the drive's two problems open the drive steps, any
    // other opens Backups.
    const drive = { kind: 'steps', steps: 'backup-drive' };
    const backups = { kind: 'link', to: '/backups' };
    for (const [code, action] of [
      ['place_unreachable', drive],
      ['place_full', drive],
      ['database_unreachable', backups],
      ['internal', backups],
    ] as const) {
      writeState(dir, engineState({ lastBackup: failedBackup(code, before(h, HOUR)) }));
      status = await read();
      expect(checkOf(status, 'backup').state, code).toBe('nogo');
      expect(status.answer, code).toMatchObject({ kind: 'todo', check: 'backup', action });
    }

    // The last good backup is GO up to 48 hours old, even after a failed attempt; NO GO after.
    writeState(dir, engineState(goodBackup(before(h, 48 * HOUR))));
    expect(checkOf(await read(), 'backup').state).toBe('go');
    writeState(
      dir,
      engineState({
        ...goodBackup(before(h, 48 * HOUR)),
        lastBackup: failedBackup('place_full', before(h, HOUR)),
      }),
    );
    expect(checkOf(await read(), 'backup').state).toBe('go');
    writeState(dir, engineState(goodBackup(before(h, 48 * HOUR + 1))));
    status = await read();
    expect(checkOf(status, 'backup').state).toBe('nogo');
    expect(status.answer).toMatchObject({ check: 'backup', action: backups });
    writeState(
      dir,
      engineState({
        ...goodBackup(before(h, 48 * HOUR + 1)),
        lastBackup: failedBackup('place_unreachable', before(h, HOUR)),
      }),
    );
    expect((await read()).answer).toMatchObject({ check: 'backup', action: drive });

    // The test: — until one ran, GO up to 8 days after the last good one, NO GO after that or
    // when the last one failed.
    const fresh = goodBackup(before(h, HOUR));
    writeState(dir, engineState(fresh));
    status = await read();
    expect(checkOf(status, 'backup-test')).toMatchObject({ state: 'na' });
    expect(status.answer).toEqual({ kind: 'ok' });
    writeState(dir, engineState({ ...fresh, ...goodTest(before(h, 8 * DAY)) }));
    expect(checkOf(await read(), 'backup-test').state).toBe('go');
    writeState(dir, engineState({ ...fresh, ...goodTest(before(h, 8 * DAY + 1)) }));
    status = await read();
    expect(checkOf(status, 'backup-test').state).toBe('nogo');
    expect(status.answer).toMatchObject({ check: 'backup-test', action: backups });
    writeState(
      dir,
      engineState({
        ...fresh,
        ...goodTest(before(h, DAY)),
        lastTest: {
          at: before(h, HOUR),
          outcome: 'failed',
          backupId: BACKUP_ID,
          code: 'backup_damaged',
          message: 'This backup is damaged.',
        },
      }),
    );
    status = await read();
    expect(checkOf(status, 'backup-test').state).toBe('nogo');
    expect(status.answer).toMatchObject({ check: 'backup-test', action: backups });

    // The sheet: GO up to 365 days after its last check, then NO GO, opening the check. The
    // test's NO GO above comes before it.
    await sheet(before(h, 365 * DAY));
    expect(checkOf(await read(), 'recovery-sheet').state).toBe('go');
    await sheet(before(h, 365 * DAY + 1));
    status = await read();
    expect(checkOf(status, 'recovery-sheet').state).toBe('nogo');
    expect(status.answer).toMatchObject({ check: 'backup-test' });
    writeState(dir, engineState({ ...fresh, ...goodTest(before(h, HOUR)) }));
    status = await read();
    expect(status.answer).toMatchObject({
      check: 'recovery-sheet',
      action: { kind: 'link', to: '/backups/check' },
    });
    await sheet(before(h, 0));

    // Updates: — until checked, GO when up to date, NO GO for a newer version than install.json's.
    status = await read();
    expect(checkOf(status, 'updates').state).toBe('na');
    expect(status.answer).toEqual({ kind: 'ok' });
    const checked = (state: 'up-to-date' | 'available', latest: string) =>
      setSetting(h, admin, 'updateCheck', {
        checkedAt: before(h, 0),
        state,
        latest,
        url: 'https://example.com/releases/latest',
      });
    await checked('up-to-date', '1.0.0');
    expect(checkOf(await read(), 'updates').state).toBe('go');
    await checked('available', '1.1.0');
    status = await read();
    expect(checkOf(status, 'updates').state).toBe('nogo');
    expect(checkOf(status, 'updates').line).toContain('1.1.0');
    expect(status.answer).toMatchObject({
      check: 'updates',
      action: { kind: 'steps', steps: 'update-install' },
    });
    // A newer version found before this one was installed is no longer news.
    await checked('available', '1.0.0');
    expect(checkOf(await read(), 'updates').state).toBe('go');

    // Every line, title, text and label shown on the way is in plain words.
    for (const one of seen) {
      for (const text of wordsOf(one)) expect(bannedWordsIn(text), text).toEqual([]);
    }
    expect(h.ops.engineCalls).toEqual([]);
    expect(h.ops.feedChecks).toEqual([]);
  });

  it('the sheet tile follows the backup lock, as after a restore opened with the password', async () => {
    const pc = fakePc(pcSays('1', ['Private']));
    const dir = dataFolder();
    const { h, admin } = await world(pc.machine, { env: installedEnv(dir) });
    const now = h.clock.now().toISOString();
    await setSetting(h, admin, 'backupPlace', { kind: 'usb', path: PLACE, savedAt: now });
    // The restored database still holds the old sheet's setting, checked just now.
    await setSetting(h, admin, 'recoverySheet', {
      sheetId: SHEET_ID,
      confirmedAt: now,
      checkedAt: now,
      helperCopyAt: null,
    });
    const read = async () => checkOf(statusOf(await admin.get(STATUS)), 'recovery-sheet');
    const lock = await newBackupLock(
      { installId: randomUUID(), password: newBackupPassword() },
      { N: 2 ** 14 },
    );
    const sheetOf = (id: string) => ({
      id,
      createdAt: now,
      kdf: lock.password.kdf,
      kek: lock.password.kek,
      checks: Array.from({ length: 6 }, () => '0'.repeat(64)),
    });
    mkdirSync(join(dir, 'key'), { recursive: true });
    const writeLock = (sheet: ReturnType<typeof sheetOf> | null) => {
      writeFileSync(join(dir, 'key', 'backup-lock.json'), JSON.stringify({ ...lock, sheet }));
    };

    // No lock file (or one that can't be read): the setting alone speaks, as before.
    expect((await read()).state).toBe('go');

    // A lock with no sheet, as a restore opened with the backup password leaves it: backups wait
    // for a new sheet, whatever the restored setting says, and the todo makes one.
    writeLock(null);
    expect(await read()).toMatchObject({
      state: 'nogo',
      line: 'Backups are waiting for a new Recovery Sheet',
    });
    const status = statusOf(await admin.get(STATUS));
    expect(status.answer).toMatchObject({
      check: 'recovery-sheet',
      action: { kind: 'link', to: '/backups/recovery-sheet' },
    });

    // A lock whose sheet the setting doesn't name: that sheet was never checked here.
    writeLock(sheetOf(randomUUID()));
    expect(await read()).toMatchObject({
      state: 'nogo',
      line: 'Your Recovery Sheet is due for its yearly check',
    });

    // The lock's sheet is the setting's: GO, as before.
    writeLock(sheetOf(SHEET_ID));
    expect((await read()).state).toBe('go');
  });

  it('a restore cut short shows on the status for seven days', async () => {
    // The file the restore route reads.
    expect(RESTORE_NOTICE_FILE).toEqual(RESTORE_RESULT_FILE);
    const pc = fakePc(pcSays('1', ['Private']));
    const dir = dataFolder();
    const { h, admin } = await world(pc.machine, { env: installedEnv(dir) });
    const PUT_BACK =
      'A restore was cut short before it finished, so Rampart put your data back as it was before the restore.';
    const writeResult = (text: string) => {
      mkdirSync(join(dir, 'restore'), { recursive: true });
      writeFileSync(join(dir, 'restore', 'result.json'), text);
    };
    /** `result.json` as the restore task writes it after a recovery, at `at`. */
    const recovered = (at: string, parts: Record<string, unknown> = {}) =>
      JSON.stringify({
        schema: 1,
        outcome: 'rolled-back',
        backupId: BACKUP_ID,
        at,
        message: PUT_BACK,
        cutShort: true,
        ...parts,
      });
    const noticeOf = async (client: Client = admin) =>
      statusOf(await client.get(STATUS)).restoreNotice;

    // No file: nothing to say.
    expect(await noticeOf()).toBeNull();

    // A garbled file, one of another shape, and one with a cutShort that isn't true: nothing.
    for (const text of [
      '{ "schema": 1, "outcome": ',
      JSON.stringify({ schema: 1, outcome: 'half' }),
      recovered(before(h, MINUTE), { cutShort: false }),
      recovered(before(h, MINUTE), { at: 'yesterday' }),
    ]) {
      writeResult(text);
      expect(await noticeOf(), text).toBeNull();
    }

    // A restore that wasn't cut short says nothing here: Backups tells that story.
    writeResult(recovered(before(h, MINUTE), { cutShort: undefined }));
    expect(await noticeOf()).toBeNull();

    // Cut short a minute ago: the outcome, when, and the task's own sentence, for each outcome.
    for (const outcome of ['restored', 'rolled-back', 'refused'] as const) {
      const at = before(h, MINUTE);
      writeResult(recovered(at, { outcome }));
      expect(await noticeOf(), outcome).toEqual({ outcome, at, message: PUT_BACK });
    }
    // Every signed-in user sees it, as they see the page.
    await admin.post('/api/users', CARL);
    const carl = await h.signIn(CARL.email, CARL.password);
    expect(await noticeOf(carl)).not.toBeNull();

    // Seven days: shown until the last second, gone at seven days and after.
    const SECOND = 1_000;
    const shown: [string, number][] = [
      ['7 days less 1 s', 7 * DAY - SECOND],
      ['7 days', 7 * DAY],
      ['7 days and 1 s', 7 * DAY + SECOND],
      ['30 days', 30 * DAY],
    ];
    for (const [label, age] of shown) {
      writeResult(recovered(before(h, age)));
      const notice = await noticeOf();
      if (age < 7 * DAY) expect(notice, label).not.toBeNull();
      else expect(notice, label).toBeNull();
    }

    // A time ahead of this computer's clock (a clock put back since) counts as new.
    writeResult(recovered(before(h, -HOUR)));
    expect(await noticeOf()).toEqual({
      outcome: 'rolled-back',
      at: before(h, -HOUR),
      message: PUT_BACK,
    });

    // A Rampart that isn't installed says nothing, even with that folder set and a fresh file.
    writeResult(recovered(before(h, MINUTE)));
    for (const env of [{}, { RAMPART_DATA_DIR: dir }]) {
      const local = await world(fakePc(pcSays('1', ['Private'])).machine, { env });
      expect(statusOf(await local.admin.get(STATUS)).restoreNotice, JSON.stringify(env)).toBeNull();
    }

    // Installed on a PC that isn't Windows (no probe): still shown, as installed mode decides.
    const elsewhere = dataFolder();
    mkdirSync(join(elsewhere, 'restore'));
    writeFileSync(join(elsewhere, 'restore', 'result.json'), recovered(new Date().toISOString()));
    const linux = await world(fakePc(pcSays('1', ['Private']), 'linux').machine, {
      env: installedEnv(elsewhere),
    });
    expect(statusOf(await linux.admin.get(STATUS)).restoreNotice).not.toBeNull();
  });

  it('a missing or unreadable result file reads as nothing yet', async () => {
    const pc = fakePc(pcSays('1', ['Private']));
    const dir = dataFolder();
    const { h, admin } = await world(pc.machine, { env: installedEnv(dir) });
    const now = h.clock.now().toISOString();
    await setSetting(h, admin, 'backupPlace', { kind: 'usb', path: PLACE, savedAt: now });
    await setSetting(h, admin, 'recoverySheet', {
      sheetId: SHEET_ID,
      confirmedAt: now,
      checkedAt: now,
      helperCopyAt: null,
    });
    /** The warnings logged while `run` ran. */
    const warnings = async <T>(run: () => Promise<T>) => {
      const from = h.logs.length;
      const result = await run();
      return { result, logged: h.logs.slice(from).filter((line) => line.level === 40) };
    };
    const read = async () => statusOf(await admin.get(STATUS));

    // No state file and no update result: nothing yet, and nothing to warn about.
    const quiet = await warnings(read);
    expect(statesOf(quiet.result)).toMatchObject({
      backup: 'na',
      'backup-test': 'na',
      updates: 'na',
    });
    expect(quiet.logged).toEqual([]);

    // A garbled state file, a newer one, or one with a bad field: nothing yet, logged by name,
    // and never with what the file holds.
    const unreadable = [
      'garbled {',
      JSON.stringify({ ...engineState(), schema: 2 }),
      JSON.stringify(
        engineState({ lastGood: { at: 'yesterday', file: FILE, backupId: BACKUP_ID } }),
      ),
    ];
    for (const text of unreadable) {
      writeState(dir, text);
      const { result, logged } = await warnings(read);
      expect(statesOf(result), text).toMatchObject({ backup: 'na', 'backup-test': 'na' });
      expect(checkOf(result, 'backup').line, text).toBe('The first backup is on its way');
      expect(
        logged.map((line) => line.file),
        text,
      ).toContain('state.json');
      expect(JSON.stringify(logged), text).not.toContain('yesterday');
      expect(JSON.stringify(logged), text).not.toContain('garbled');
    }

    // The same for the update result: a garbled one reads as no update yet.
    writeState(dir, engineState(goodBackup(now)));
    for (const text of ['{"schema":1,"outcome":"exploded"}', 'nope']) {
      writeUpdateResult(dir, text);
      const { result, logged } = await warnings(read);
      expect(checkOf(result, 'updates').state, text).toBe('na');
      expect(
        logged.map((line) => line.file),
        text,
      ).toContain('update-result.json');
    }

    // And for the restore result, which anyone may read: idle, logged by name.
    mkdirSync(join(dir, 'restore'), { recursive: true });
    writeFileSync(join(dir, 'restore', 'result.json'), '{"schema":1,"outcome":"half"}');
    const restore = await warnings(() => h.client().get('/api/ops/restore/result'));
    expect(restore.result.statusCode, restore.result.body).toBe(200);
    expect(restore.result.json()).toEqual({ state: 'idle', at: null, message: null });
    expect(restore.logged.map((line) => line.file)).toContain('result.json');

    // A stored setting that can't be read is unset: backups aren't set up, logged by its key.
    await h.db
      .update(opsSettings)
      .set({ value: 'not json' })
      .where(eq(opsSettings.key, 'backupPlace'));
    const unset = await warnings(read);
    expect(checkOf(unset.result, 'backup').state).toBe('nogo');
    expect(unset.logged.map((line) => line.key)).toContain('backupPlace');
  });
});
