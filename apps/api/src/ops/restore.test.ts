import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { asc } from 'drizzle-orm';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { listBackups } from '../../ops/backup/folder';
import {
  errorEnvelopeSchema,
  restoreListResponseSchema,
  restoreStateResponseSchema,
  setupRestoreResponseSchema,
  type BackupDrive,
  type EngineErrorCode,
  type EngineSecret,
  type RestoreStateResponse,
} from '../contract';
import { writeTx } from '../db';
import { auditEvent } from '../db/tables';
import {
  ADMIN,
  createHarness,
  type Client,
  type FakeEngineHandler,
  type Harness,
  type HarnessOptions,
} from '../testing/harness';
import { listDrives } from './places-probe';
import { restorePlaceProblem } from './restore';
import { writeOpsSetting } from './settings';
import { suiteTempDir } from '../testing/temp-dir';

const tempDir = suiteTempDir();

// This PC's drive list runs a PowerShell script: a test that needs drives says which, here. The
// rest get the real list, which is empty off Windows (the harness's PC).
vi.mock('./places-probe', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./places-probe')>();
  return { ...actual, listDrives: vi.fn(actual.listDrives) };
});

// Reading a place is watched, so a test can tell a place that was refused unread; a test about a
// drive that isn't in the harness's PC (a USB stick) says what it holds. The rest read for real.
vi.mock('../../ops/backup/folder', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../ops/backup/folder')>();
  return { ...actual, listBackups: vi.fn(actual.listBackups) };
});

// This PC's network interfaces: a test that needs an address of its own says which.
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>();
  return { ...actual, networkInterfaces: vi.fn(actual.networkInterfaces) };
});

afterEach(() => {
  vi.mocked(listDrives).mockReset();
  vi.mocked(listBackups).mockReset();
  vi.mocked(networkInterfaces).mockReset();
});

/** Another computer on the shop's network (TEST-NET-3), and an address of this PC's (TEST-NET-2). */
const ELSEWHERE = '203.0.113.7';
const OWN = '198.51.100.20';

const RESTORE_HERE_ONLY =
  'Restoring before the first admin works only on the computer Rampart is installed on.';
const LOCAL_DRIVES_ONLY =
  'Before the first admin exists, Rampart restores only from a drive in this computer or plugged into it.';

/** The drives a shop's PC might report: a USB stick, its own disk, and a mapped network drive. */
const STICK: BackupDrive = {
  root: 'E:\\',
  label: 'BACKUP',
  kind: 'usb',
  freeBytes: 58e9,
  totalBytes: 64e9,
};
const DISK: BackupDrive = {
  root: 'C:\\',
  label: 'Windows',
  kind: 'disk',
  freeBytes: 1e11,
  totalBytes: 5e11,
};
const MAPPED: BackupDrive = {
  root: 'Z:\\',
  label: 'NAS',
  kind: 'network',
  freeBytes: null,
  totalBytes: null,
};
const STICK_PLACE = 'E:\\Rampart backups';

const RESTORE = '/api/ops/restore';
const RESULT = '/api/ops/restore/result';
const SETUP = '/api/setup/restore';

/** E1's pinned sample backup, copied into a place under a backup's name. */
const SAMPLE = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  'ops',
  'backup',
  'testing',
  'format-1-sample.rampart',
);
const SAMPLE_INFO = JSON.parse(readFileSync(SAMPLE.replace(/\.rampart$/, '.json'), 'utf8')) as {
  words: string[];
  passwordGroups: string[];
  fixed: { backupId: string };
};
const SAMPLE_FILE = 'Rampart-backup-20261203T000000Z.rampart';
const SAMPLE_ID = SAMPLE_INFO.fixed.backupId;

const WORDS: EngineSecret = { method: 'sheet', words: SAMPLE_INFO.words };
const PASSWORD: EngineSecret = {
  method: 'password',
  password: SAMPLE_INFO.passwordGroups.join('-'),
};

const harnesses: Harness[] = [];
let root = '';

beforeAll(() => {
  root = tempDir('restore');
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

afterEach(async () => {
  for (const made of harnesses.splice(0)) await made.close();
});

async function harness(options: HarnessOptions = {}): Promise<Harness> {
  const made = await createHarness(options);
  harnesses.push(made);
  return made;
}

let folders = 0;
/** A new empty folder under the test's root. */
function folder(name: string): string {
  folders += 1;
  const dir = join(root, `${name}-${String(folders)}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** A data folder with an install.json as Setup writes it. */
function dataFolder(): string {
  const dir = folder('data');
  mkdirSync(join(dir, 'config'), { recursive: true });
  writeFileSync(
    join(dir, 'config', 'install.json'),
    JSON.stringify({ schema: 1, dataDir: dir, version: '1.0.0' }),
  );
  return dir;
}

/** A backup place holding the sample backup. */
function placeWithSample(): string {
  const place = folder('place');
  copyFileSync(SAMPLE, join(place, SAMPLE_FILE));
  return place;
}

const installedEnv = (dir: string) => ({ INSTALLED: 'true', RAMPART_DATA_DIR: dir });
const stagedDir = (dir: string) => join(dir, 'restore', 'staged');

/** `status code` of a response, so a mismatch names both. */
function outcome(response: LightMyRequestResponse): string {
  let code = '-';
  try {
    code = errorEnvelopeSchema.parse(response.json()).error.code;
  } catch {
    // Not an error envelope.
  }
  return `${String(response.statusCode)} ${code}`;
}

async function stateOf(client: Client): Promise<RestoreStateResponse> {
  const response = await client.get(RESULT);
  expect(response.statusCode, response.body).toBe(200);
  return restoreStateResponseSchema.parse(response.json());
}

/** The restore events, oldest first. */
async function restoreEvents(h: Harness) {
  const rows = await h.db.select().from(auditEvent).orderBy(asc(auditEvent.id));
  return rows
    .filter((row) => row.action === 'ops.restore_started')
    .map((row) => ({
      actorUserId: row.actorUserId,
      entityType: row.entityType,
      entityId: row.entityId,
      before: JSON.parse(row.before ?? 'null') as unknown,
      after: JSON.parse(row.after ?? 'null') as unknown,
    }));
}

/**
 * An engine that stages as E2's does: it says `unlocked` (unless told not to), writes the staged
 * folder, and finishes when `release` is called (at once with `wait: false`).
 */
function stagingEngine(dir: string, { unlock = true, wait = true } = {}) {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const handler: FakeEngineHandler = async (request, options) => {
    if (request.command !== 'stage-restore') {
      return { ok: false, command: request.command, code: 'not_set_up', message: 'No backups.' };
    }
    if (unlock) options.onLine?.({ phase: 'unlocked' });
    mkdirSync(stagedDir(dir), { recursive: true });
    writeFileSync(join(stagedDir(dir), 'staged.json'), '{}');
    if (wait) await gate;
    return {
      ok: true,
      command: 'stage-restore',
      result: { backupId: SAMPLE_ID, rampartVersion: '1.0.0', stagedAt: new Date(0).toISOString() },
    };
  };
  return { handler, release };
}

/** An engine that refuses every command with `code`. */
const refusing =
  (code: EngineErrorCode): FakeEngineHandler =>
  (request) => ({ ok: false, command: request.command, code, message: 'Words for the shop.' });

async function savePlace(h: Harness, admin: Client, path: string): Promise<void> {
  const actorUserId = admin.user?.id;
  if (actorUserId === undefined) throw new Error('the admin has no user');
  await writeTx(h.db, (tx) =>
    writeOpsSetting(
      tx,
      'backupPlace',
      { kind: 'usb', path, savedAt: h.clock.now().toISOString() },
      'ops.backup_place_changed',
      { actorUserId, at: h.clock.now(), requestId: 'restore-test', log: { warn: () => undefined } },
    ),
  );
}

describe('restore', () => {
  it('a restore unlocks, stages, then hands over to the restore task', async () => {
    const dir = dataFolder();
    const place = placeWithSample();
    let h = await harness({ env: installedEnv(dir) });
    let admin = await h.setupAdmin();
    const anyone = h.client();

    // A place's backups, read from their headers alone; with no place given, the saved one.
    const listed = await admin.get(`${RESTORE}?place=${encodeURIComponent(place)}`);
    expect(listed.statusCode, listed.body).toBe(200);
    expect(restoreListResponseSchema.parse(listed.json())).toMatchObject({
      available: true,
      place,
      backups: [{ fileName: SAMPLE_FILE, backupId: SAMPLE_ID, damaged: false, opensHere: false }],
    });
    expect((await admin.get(RESTORE)).json()).toEqual({
      available: true,
      place: null,
      backups: [],
    });
    await savePlace(h, admin, place);
    expect((await admin.get(RESTORE)).json()).toMatchObject({
      place,
      backups: [{ fileName: SAMPLE_FILE }],
    });
    // A folder that isn't there.
    const gone = join(place, 'not-here');
    expect(outcome(await admin.get(`${RESTORE}?place=${encodeURIComponent(gone)}`))).toBe(
      '404 backup_not_found',
    );

    // Each refusal from the engine has its answer, starts no task and writes no event.
    for (const [code, expected] of [
      ['unlock_failed', '400 restore_unlock_failed'],
      ['newer_version', '409 restore_newer_version'],
      ['busy', '409 backup_busy'],
      ['not_found', '404 backup_not_found'],
      // The contract names no code for these: the nearest one, or the engine's own words.
      ['place_unreachable', '404 backup_not_found'],
      ['backup_damaged', '404 backup_not_found'],
      ['not_set_up', '404 restore_unavailable'],
      ['database_unreachable', '500 internal_error'],
      ['internal', '500 internal_error'],
    ] as const) {
      h.ops.answerEngine(refusing(code));
      expect(outcome(await admin.post(RESTORE, { file: SAMPLE_FILE, unlock: WORDS })), code).toBe(
        expected,
      );
    }
    expect(h.ops.restoreTaskStarts).toBe(0);
    expect(await restoreEvents(h)).toEqual([]);
    expect((await stateOf(anyone)).state).toBe('idle');

    // A good one answers 202 as soon as the backup is unlocked, while staging goes on.
    const first = stagingEngine(dir);
    h.ops.answerEngine(first.handler);
    const started = await admin.post(RESTORE, { file: SAMPLE_FILE, unlock: WORDS });
    expect(started.statusCode, started.body).toBe(202);
    expect(started.json()).toEqual({ state: 'staging' });
    expect(h.ops.engineCalls.at(-1)).toEqual({
      command: 'stage-restore',
      file: join(place, SAMPLE_FILE),
      secret: WORDS,
    });
    expect((await stateOf(anyone)).state).toBe('staging');
    expect(h.ops.restoreTaskStarts).toBe(0);
    // One event, naming the backup and how it was opened, never the words.
    const events = await restoreEvents(h);
    expect(events).toEqual([
      {
        actorUserId: admin.user?.id,
        entityType: 'ops_settings',
        entityId: 'backupPlace',
        before: null,
        after: { file: SAMPLE_FILE, place, unlockedWith: 'sheet' },
      },
    ]);
    // While it stages, another restore is busy.
    expect(outcome(await admin.post(RESTORE, { file: SAMPLE_FILE, unlock: PASSWORD }))).toBe(
      '409 backup_busy',
    );

    // Staged: the task starts, and the restore is applying until the task writes its result.
    first.release();
    await vi.waitFor(() => {
      expect(h.ops.restoreTaskStarts).toBe(1);
    });
    expect((await stateOf(anyone)).state).toBe('applying');
    // While it applies, a new restore is refused before the engine is asked.
    const calls = h.ops.engineCalls.length;
    expect(outcome(await admin.post(RESTORE, { file: SAMPLE_FILE, unlock: PASSWORD }))).toBe(
      '409 backup_busy',
    );
    expect(h.ops.engineCalls).toHaveLength(calls);
    expect(await restoreEvents(h)).toHaveLength(1);

    // The task stops Rampart, swaps the data, writes its result and starts Rampart again.
    rmSync(stagedDir(dir), { recursive: true, force: true });
    const restoredAt = h.clock.now().toISOString();
    const restored = { state: 'restored', at: restoredAt, message: 'Rampart is back as it was.' };
    writeFileSync(
      join(dir, 'restore', 'result.json'),
      JSON.stringify({
        schema: 1,
        outcome: 'restored',
        backupId: SAMPLE_ID,
        at: restoredAt,
        message: restored.message,
      }),
    );
    h = await h.reopen();
    harnesses.push(h);
    expect(await stateOf(h.client())).toEqual(restored);
    // A rollback whose own undo failed: R1's words, as they are.
    const rolledBack =
      'Rampart couldn’t restore this backup, and couldn’t put everything back as it was. Ask your IT helper before using Rampart.';
    writeFileSync(
      join(dir, 'restore', 'result.json'),
      JSON.stringify({
        schema: 1,
        outcome: 'rolled-back',
        backupId: SAMPLE_ID,
        at: restoredAt,
        message: rolledBack,
      }),
    );
    expect(await stateOf(h.client())).toEqual({
      state: 'rolled-back',
      at: restoredAt,
      message: rolledBack,
    });
    // The same, from a restore task that records it as its own outcome: the screens show it as
    // an error.
    writeFileSync(
      join(dir, 'restore', 'result.json'),
      JSON.stringify({
        schema: 1,
        outcome: 'not-put-back',
        backupId: SAMPLE_ID,
        at: restoredAt,
        message: rolledBack,
      }),
    );
    expect(await stateOf(h.client())).toEqual({
      state: 'not-put-back',
      at: restoredAt,
      message: rolledBack,
    });

    // A task that won't start: 202 was already sent, so the staged files go and the restore
    // reads as failed, in plain words.
    admin = await h.signIn(ADMIN.email, ADMIN.password);
    h.ops.answerRestoreTask({
      ok: false,
      code: 'restore_task_failed',
      message: 'Rampart couldn’t start the restore. Nothing was changed.',
    });
    const second = stagingEngine(dir);
    h.ops.answerEngine(second.handler);
    expect((await admin.post(RESTORE, { file: SAMPLE_FILE, unlock: PASSWORD })).statusCode).toBe(
      202,
    );
    second.release();
    await vi.waitFor(async () => {
      expect((await stateOf(h.client())).state).toBe('failed');
    });
    expect(await stateOf(h.client())).toMatchObject({
      message: 'Rampart couldn’t start the restore. Nothing was changed.',
    });
    expect(existsSync(stagedDir(dir))).toBe(false);
    expect(h.ops.restoreTaskStarts).toBe(2);
    // The log names the task's code for the IT helper, past the log guard (it hides any `code`).
    expect(h.logs).toContainEqual(
      expect.objectContaining({
        msg: 'restore task did not start',
        taskCode: 'restore_task_failed',
      }),
    );

    // Staged before any `unlocked` line: the answer waits for the task, so its failure is a 500.
    h.ops.answerEngine(stagingEngine(dir, { unlock: false, wait: false }).handler);
    expect(outcome(await admin.post(RESTORE, { file: SAMPLE_FILE, unlock: PASSWORD }))).toBe(
      '500 restore_task_failed',
    );
    expect(existsSync(stagedDir(dir))).toBe(false);
    expect(h.ops.restoreTaskStarts).toBe(3);

    // An event that can't be written stops the restore: staging ends, nothing is handed over.
    h.ops.answerRestoreTask({ ok: true });
    const third = stagingEngine(dir);
    h.ops.answerEngine(third.handler);
    const undo = await h.failAuditInsert('audit is down');
    expect((await admin.post(RESTORE, { file: SAMPLE_FILE, unlock: PASSWORD })).statusCode).toBe(
      500,
    );
    await undo();
    third.release();
    await vi.waitFor(async () => {
      expect((await stateOf(h.client())).state).toBe('failed');
    });
    expect(existsSync(stagedDir(dir))).toBe(false);
    expect(h.ops.restoreTaskStarts).toBe(3);

    // Unlocked, then damaged halfway through unpacking: the staged files go, nothing is handed
    // over, and the result says so in the engine's words.
    h.ops.answerEngine((request, options) => {
      options.onLine?.({ phase: 'unlocked' });
      mkdirSync(stagedDir(dir), { recursive: true });
      return {
        ok: false,
        command: request.command,
        code: 'backup_damaged',
        message: 'This backup is damaged past its first part.',
      };
    });
    expect((await admin.post(RESTORE, { file: SAMPLE_FILE, unlock: PASSWORD })).statusCode).toBe(
      202,
    );
    await vi.waitFor(async () => {
      expect(await stateOf(h.client())).toMatchObject({
        state: 'failed',
        message: 'This backup is damaged past its first part.',
      });
    });
    expect(existsSync(stagedDir(dir))).toBe(false);
    expect(h.ops.restoreTaskStarts).toBe(3);
    expect(h.logs).toContainEqual(
      expect.objectContaining({
        msg: 'restore staging failed after unlocking',
        engineCode: 'backup_damaged',
      }),
    );

    // Each restore that got past unlocking was audited once (the one applied, the two whose task
    // wouldn't start, the damaged one); the one whose event failed has none. Nothing logged held
    // a secret.
    expect(await restoreEvents(h)).toHaveLength(4);
    const logged = JSON.stringify(h.logs);
    for (const word of SAMPLE_INFO.words) expect(logged).not.toContain(word);
    expect(logged).not.toContain(SAMPLE_INFO.passwordGroups.join('-'));
  });

  it('before the first admin, anyone at the shop can restore, and only then', async () => {
    const dir = dataFolder();
    const place = STICK_PLACE;
    const h = await harness({ env: installedEnv(dir) });
    // At the PC Rampart is installed on (the harness's requests come from loopback).
    const anyone = h.client();
    const setupList = async (url: string) => {
      const response = await anyone.get(url);
      expect(response.statusCode, response.body).toBe(200);
      return setupRestoreResponseSchema.parse(response.json());
    };
    vi.mocked(listDrives).mockResolvedValue([STICK]);

    // Before the first admin: the drives and a place's backups (the stick's, as it holds them).
    expect(await setupList(SETUP)).toEqual({ available: true, drives: [STICK], backups: [] });
    vi.mocked(listBackups).mockResolvedValueOnce([
      {
        fileName: SAMPLE_FILE,
        backupId: SAMPLE_ID,
        installId: null,
        createdAt: null,
        kind: null,
        rampartVersion: null,
        bytes: 1,
        sheetCurrent: false,
        opensHere: false,
        damaged: false,
      },
    ]);
    expect(await setupList(`${SETUP}?place=${encodeURIComponent(place)}`)).toMatchObject({
      available: true,
      backups: [{ fileName: SAMPLE_FILE, backupId: SAMPLE_ID }],
    });
    // A place that can't be one is refused with its reason.
    const refusal = async (path: string) => {
      const response = await anyone.get(`${SETUP}?place=${encodeURIComponent(path)}`);
      return `${outcome(response)} ${JSON.stringify(errorEnvelopeSchema.parse(response.json()).error.details ?? null)}`;
    };
    expect(await refusal('backups')).toBe('404 restore_unavailable null');
    expect(await refusal(`E:\\${'x'.repeat(300)}`)).toBe(
      '400 backup_place_unusable {"reason":"too_long"}',
    );
    expect(await refusal('E:\\a\\..\\b')).toBe('400 backup_place_unusable {"reason":"invalid"}');

    // A restore with no session and no CSRF token: staged and handed over, with no event (no
    // one is signed in to name).
    const engine = stagingEngine(dir, { wait: false });
    h.ops.answerEngine(engine.handler);
    const started = await anyone.post(SETUP, { place, file: SAMPLE_FILE, unlock: WORDS });
    expect(started.statusCode, started.body).toBe(202);
    await vi.waitFor(() => {
      expect(h.ops.restoreTaskStarts).toBe(1);
    });
    expect(h.ops.engineCalls).toEqual([
      { command: 'stage-restore', file: join(place, SAMPLE_FILE), secret: WORDS },
    ]);
    const all = await h.db.select().from(auditEvent);
    expect(all).toEqual([]);
    // The result is public.
    expect((await stateOf(anyone)).state).toBe('applying');
    // A setup restore needs the place it lists.
    expect(outcome(await anyone.post(SETUP, { file: SAMPLE_FILE, unlock: WORDS }))).toBe(
      '404 backup_not_found',
    );

    // Once the first admin exists, both setup routes are gone, for everyone.
    rmSync(stagedDir(dir), { recursive: true, force: true });
    const admin = await h.setupAdmin();
    for (const client of [anyone, admin]) {
      expect(outcome(await client.get(SETUP))).toBe('404 restore_unavailable');
      expect(outcome(await client.post(SETUP, { place, file: SAMPLE_FILE, unlock: WORDS }))).toBe(
        '404 restore_unavailable',
      );
    }
    expect(h.ops.engineCalls).toHaveLength(1);
    expect(h.ops.restoreTaskStarts).toBe(1);

    // Outside an installed Rampart, the list says so and a restore is refused, before and after
    // the first admin; the result is idle.
    const local = await harness();
    const stranger = local.client();
    expect((await stranger.get(SETUP)).json()).toEqual({
      available: false,
      drives: [],
      backups: [],
    });
    expect(outcome(await stranger.post(SETUP, { place, file: SAMPLE_FILE, unlock: WORDS }))).toBe(
      '404 restore_unavailable',
    );
    expect((await stateOf(stranger)).state).toBe('idle');
    const localAdmin = await local.setupAdmin();
    expect((await localAdmin.get(RESTORE)).json()).toEqual({ available: false });
    expect(
      outcome(await localAdmin.post(RESTORE, { place, file: SAMPLE_FILE, unlock: WORDS })),
    ).toBe('404 restore_unavailable');
    expect(local.ops.engineCalls).toEqual([]);
  });

  it("a new computer's restore lists this PC's drives", async () => {
    const dir = dataFolder();
    // A Windows PC (no probe runs here); the drive list is this PC's, faked at its script.
    const h = await harness({
      env: installedEnv(dir),
      machine: {
        platform: 'win32',
        runProbe: () => Promise.reject(new Error('no probe in this test')),
      },
    });
    const anyone = h.client();
    const drives: BackupDrive[] = [
      { root: 'E:\\', label: 'BACKUP', kind: 'usb', freeBytes: 58e9, totalBytes: 64e9 },
      { root: 'F:\\', label: '', kind: 'usb', freeBytes: null, totalBytes: null },
    ];
    vi.mocked(listDrives).mockClear();
    vi.mocked(listDrives).mockResolvedValueOnce(drives);
    const response = await anyone.get(SETUP);
    expect(response.statusCode, response.body).toBe(200);
    expect(setupRestoreResponseSchema.parse(response.json())).toEqual({
      available: true,
      drives,
      backups: [],
    });
    // Asked once, for this PC's OS.
    expect(vi.mocked(listDrives).mock.calls.map(([options]) => options.platform)).toEqual([
      'win32',
    ]);

    // A list that couldn't be made is empty: choosing a place is then typing a folder.
    vi.mocked(listDrives).mockResolvedValueOnce([]);
    expect(setupRestoreResponseSchema.parse((await anyone.get(SETUP)).json()).drives).toEqual([]);

    // Once the first admin exists the route is gone, and the drives aren't looked for.
    await h.setupAdmin();
    vi.mocked(listDrives).mockClear();
    expect(outcome(await anyone.get(SETUP))).toBe('404 restore_unavailable');
    expect(listDrives).not.toHaveBeenCalled();
  });

  it('before the first admin, only this computer can restore', async () => {
    const dir = dataFolder();
    const place = placeWithSample();
    const h = await harness({ env: installedEnv(dir) });
    h.ops.answerEngine(stagingEngine(dir, { wait: false }).handler);
    // Drives that would pass, and this PC's own address, had anyone asked.
    vi.mocked(listDrives).mockResolvedValue([STICK, DISK]);
    vi.mocked(networkInterfaces).mockReturnValue({
      Ethernet: [
        {
          address: OWN,
          netmask: '255.255.255.0',
          family: 'IPv4',
          mac: '00:00:00:00:00:00',
          internal: false,
          cidr: `${OWN}/24`,
        },
      ],
    });
    const from = (
      remoteAddress: string,
      forwardedFor: string | undefined,
      method: 'GET' | 'POST',
      url: string,
      body?: unknown,
    ) =>
      h.app.inject({
        method,
        url,
        remoteAddress,
        headers: forwardedFor === undefined ? {} : { 'x-forwarded-for': forwardedFor },
        ...(body === undefined ? {} : { payload: body as Record<string, unknown> }),
      });
    const good = { place: STICK_PLACE, file: SAMPLE_FILE, unlock: WORDS };

    // Another computer, directly or through Caddy, and one claiming to be this PC.
    for (const [address, forwarded] of [
      [ELSEWHERE, undefined],
      [`::ffff:${ELSEWHERE}`, undefined],
      ['2001:db8::7', undefined],
      ['127.0.0.1', ELSEWHERE],
      [ELSEWHERE, '127.0.0.1'],
    ] as const) {
      const label = `${address} ${String(forwarded)}`;
      for (const response of [
        await from(address, forwarded, 'GET', SETUP),
        await from(address, forwarded, 'GET', `${SETUP}?place=${encodeURIComponent(place)}`),
        await from(address, forwarded, 'GET', `${SETUP}?place=${encodeURIComponent(STICK_PLACE)}`),
        await from(address, forwarded, 'POST', SETUP, good),
        await from(address, forwarded, 'POST', SETUP, { place: 'not a body' }),
      ]) {
        expect(outcome(response), label).toBe('404 restore_unavailable');
        expect(errorEnvelopeSchema.parse(response.json()).error.message, label).toBe(
          RESTORE_HERE_ONLY,
        );
        expect(response.body, label).not.toContain(SAMPLE_FILE);
      }
    }
    // No drive was listed, no place read, nothing staged or handed over.
    expect(listDrives).not.toHaveBeenCalled();
    expect(listBackups).not.toHaveBeenCalled();
    expect(h.ops.engineCalls).toEqual([]);
    expect(h.ops.restoreTaskStarts).toBe(0);
    expect(existsSync(stagedDir(dir))).toBe(false);

    // This computer: its own address, or through Caddy from loopback, sees the drives.
    for (const [address, forwarded] of [
      [OWN, undefined],
      ['127.0.0.1', '127.0.0.1'],
      ['127.0.0.1', OWN],
      ['::1', undefined],
    ] as const) {
      const response = await from(address, forwarded, 'GET', SETUP);
      expect(response.statusCode, `${address} ${String(forwarded)}: ${response.body}`).toBe(200);
      expect(setupRestoreResponseSchema.parse(response.json()).drives).toEqual([STICK, DISK]);
    }
    // And restores.
    const started = await from(OWN, undefined, 'POST', SETUP, good);
    expect(started.statusCode, started.body).toBe(202);
    await vi.waitFor(() => {
      expect(h.ops.restoreTaskStarts).toBe(1);
    });
    expect(h.ops.engineCalls).toEqual([
      { command: 'stage-restore', file: join(STICK_PLACE, SAMPLE_FILE), secret: WORDS },
    ]);

    // Once the first admin exists the routes are gone for everyone, with the words they had.
    rmSync(stagedDir(dir), { recursive: true, force: true });
    await h.setupAdmin();
    for (const response of [
      await from(ELSEWHERE, undefined, 'GET', SETUP),
      await from(ELSEWHERE, undefined, 'POST', SETUP, good),
    ]) {
      expect(outcome(response)).toBe('404 restore_unavailable');
      expect(errorEnvelopeSchema.parse(response.json()).error.message).toBe(
        'Rampart is already set up here. Sign in, and an admin can restore from Backups.',
      );
    }

    // A Rampart that isn't installed answers another computer as it always did.
    const local = await harness();
    const stranger = await local.app.inject({
      method: 'GET',
      url: SETUP,
      remoteAddress: ELSEWHERE,
    });
    expect(stranger.json()).toEqual({ available: false, drives: [], backups: [] });
    const refused = await local.app.inject({
      method: 'POST',
      url: SETUP,
      remoteAddress: ELSEWHERE,
      payload: good,
    });
    expect(outcome(refused)).toBe('404 restore_unavailable');
    expect(errorEnvelopeSchema.parse(refused.json()).error.message).toBe(
      'Restoring works only on Rampart installed by Setup.',
    );
    expect(local.ops.engineCalls).toEqual([]);
  });

  it("before the first admin, a restore reads only this computer's own drives", async () => {
    const dir = dataFolder();
    const h = await harness({ env: installedEnv(dir) });
    const anyone = h.client();
    h.ops.answerEngine(stagingEngine(dir, { wait: false }).handler);
    vi.mocked(listDrives).mockResolvedValue([STICK, DISK, MAPPED]);
    const list = (path: string) => anyone.get(`${SETUP}?place=${encodeURIComponent(path)}`);
    const restore = (path: string) =>
      anyone.post(SETUP, { place: path, file: SAMPLE_FILE, unlock: WORDS });

    // Not a drive in this computer or plugged into it: refused before anything reads it.
    for (const path of [
      '\\\\nas\\backups',
      '\\\\NAS\\Backups\\Rampart',
      '\\\\192.168.1.5\\backups',
      '\\\\?\\E:\\Rampart backups',
      '\\\\.\\E:\\Rampart backups',
      '\\\\?\\UNC\\nas\\backups',
      'Z:\\backups',
      'z:\\Rampart backups',
      'Q:\\backups',
      'backups',
      'E:',
      'E:Rampart backups',
      'E:/Rampart backups',
      '/var/backups',
      '\\backups',
    ]) {
      for (const response of [await list(path), await restore(path)]) {
        expect(outcome(response), path).toBe('404 restore_unavailable');
        expect(errorEnvelopeSchema.parse(response.json()).error.message, path).toBe(
          LOCAL_DRIVES_ONLY,
        );
      }
    }
    expect(listBackups).not.toHaveBeenCalled();
    expect(h.ops.engineCalls).toEqual([]);

    // On a reported USB stick or disk: the place is read, and the restore goes ahead.
    for (const path of [STICK_PLACE, 'e:\\Rampart backups', 'C:\\Backups', 'C:\\', 'E:\\']) {
      vi.mocked(listBackups).mockClear();
      vi.mocked(listBackups).mockResolvedValueOnce([]);
      const listed = await list(path);
      expect(listed.statusCode, `${path}: ${listed.body}`).toBe(200);
      expect(setupRestoreResponseSchema.parse(listed.json())).toEqual({
        available: true,
        drives: [STICK, DISK, MAPPED],
        backups: [],
      });
      expect(vi.mocked(listBackups).mock.calls.map(([folder]) => folder)).toEqual([path]);

      const calls = h.ops.engineCalls.length;
      const started = await restore(path);
      expect(started.statusCode, `${path}: ${started.body}`).toBe(202);
      await vi.waitFor(() => {
        expect(h.ops.restoreTaskStarts).toBe(calls + 1);
      });
      expect(h.ops.engineCalls.at(-1)).toEqual({
        command: 'stage-restore',
        file: join(path, SAMPLE_FILE),
        secret: WORDS,
      });
      rmSync(stagedDir(dir), { recursive: true, force: true });
    }

    // On a local drive but not a folder name Windows takes: refused with its reason, unread.
    vi.mocked(listBackups).mockClear();
    const calls = h.ops.engineCalls.length;
    for (const [path, reason] of [
      ['E:\\a\\..\\b', 'invalid'],
      ['E:\\CON\\x', 'invalid'],
      ['C:\\a<b', 'invalid'],
      [`E:\\${'x'.repeat(198)}`, 'too_long'],
    ] as const) {
      for (const response of [await list(path), await restore(path)]) {
        expect(outcome(response), path).toBe('400 backup_place_unusable');
        expect(errorEnvelopeSchema.parse(response.json()).error.details, path).toEqual({ reason });
      }
    }
    expect(listBackups).not.toHaveBeenCalled();
    expect(h.ops.engineCalls).toHaveLength(calls);

    // The drives are asked each time: a stick pulled out since the list, or a list that couldn't
    // be made, refuses the place.
    for (const drives of [[DISK], []]) {
      vi.mocked(listDrives).mockResolvedValue(drives);
      for (const response of [await list(STICK_PLACE), await restore(STICK_PLACE)]) {
        expect(outcome(response), JSON.stringify(drives)).toBe('404 restore_unavailable');
      }
    }
    expect(listBackups).not.toHaveBeenCalled();
    expect(h.ops.engineCalls).toHaveLength(calls);
  });

  // A real folder on a lettered drive: only a Windows PC has one (CI's windows job, the dev PC).
  it.runIf(process.platform === 'win32')(
    "before the first admin, a backup on this computer's own drive lists",
    async () => {
      const dir = dataFolder();
      const place = placeWithSample();
      const h = await harness({ env: installedEnv(dir) });
      const anyone = h.client();
      const letter = /^([A-Za-z]):\\/.exec(place)?.[1]?.toUpperCase() ?? 'C';
      vi.mocked(listDrives).mockResolvedValue([{ ...DISK, root: `${letter}:\\` }]);
      const listed = await anyone.get(`${SETUP}?place=${encodeURIComponent(place)}`);
      expect(listed.statusCode, listed.body).toBe(200);
      expect(setupRestoreResponseSchema.parse(listed.json())).toMatchObject({
        available: true,
        backups: [{ fileName: SAMPLE_FILE, backupId: SAMPLE_ID }],
      });
      // A folder that isn't there isn't found.
      expect(
        outcome(await anyone.get(`${SETUP}?place=${encodeURIComponent(join(place, 'gone'))}`)),
      ).toBe('404 backup_not_found');
    },
  );

  it("an admin's restore still reads a network place", async () => {
    const dir = dataFolder();
    const h = await harness({ env: installedEnv(dir) });
    const admin = await h.setupAdmin();
    h.ops.answerEngine(stagingEngine(dir, { wait: false }).handler);
    // No local drive at all: an admin's restore never asks.
    vi.mocked(listDrives).mockResolvedValue([]);
    // A shared folder as this PC's OS writes one.
    const shared = process.platform === 'win32' ? '\\\\nas\\backups' : '/mnt/nas/backups';

    vi.mocked(listBackups).mockResolvedValueOnce([]);
    const listed = await admin.get(`${RESTORE}?place=${encodeURIComponent(shared)}`);
    expect(listed.statusCode, listed.body).toBe(200);
    expect(restoreListResponseSchema.parse(listed.json())).toEqual({
      available: true,
      place: shared,
      backups: [],
    });
    expect(vi.mocked(listBackups).mock.calls.map(([folder]) => folder)).toEqual([shared]);

    // The saved place, a network one, is read too.
    const actorUserId = admin.user?.id ?? '';
    await writeTx(h.db, (tx) =>
      writeOpsSetting(
        tx,
        'backupPlace',
        { kind: 'network', path: shared, savedAt: h.clock.now().toISOString() },
        'ops.backup_place_changed',
        {
          actorUserId,
          at: h.clock.now(),
          requestId: 'restore-test',
          log: { warn: () => undefined },
        },
      ),
    );
    vi.mocked(listBackups).mockResolvedValueOnce([]);
    expect((await admin.get(RESTORE)).json()).toEqual({
      available: true,
      place: shared,
      backups: [],
    });

    const started = await admin.post(RESTORE, { place: shared, file: SAMPLE_FILE, unlock: WORDS });
    expect(started.statusCode, started.body).toBe(202);
    await vi.waitFor(() => {
      expect(h.ops.restoreTaskStarts).toBe(1);
    });
    expect(h.ops.engineCalls).toEqual([
      { command: 'stage-restore', file: join(shared, SAMPLE_FILE), secret: WORDS },
    ]);
    expect(listDrives).not.toHaveBeenCalled();
  });

  it('a backup place is checked before anything reads it', () => {
    // The contract's rules on Windows: `X:\…` or `\\server\share\…`, at most 200 characters,
    // no `..`, no device name, no `\\?\` or `\\.\`.
    const win = (path: string) => restorePlaceProblem(path, 'win32');
    expect(win('E:\\Rampart backups')).toBeNull();
    expect(win('E:\\')).toBeNull();
    expect(win('\\\\nas\\backups\\Rampart')).toBeNull();
    for (const bad of [
      '',
      'backups',
      'E:',
      'E:backups',
      '\\backups',
      'E:\\a\\..\\b',
      'E:\\..',
      '\\\\?\\E:\\backups',
      '\\\\.\\E:\\backups',
      '\\\\nas',
      '\\\\nas\\',
      'E:\\CON\\x',
      'E:\\nul.txt',
      'E:\\com1',
      'E:\\a\u0000b',
      'E:\\a<b',
    ]) {
      expect(win(bad), JSON.stringify(bad)).toBe('invalid');
    }
    expect(win(`E:\\${'x'.repeat(197)}`)).toBeNull();
    expect(win(`E:\\${'x'.repeat(198)}`)).toBe('too_long');
    // Elsewhere (a source run), any absolute path without `..`.
    const posix = (path: string) => restorePlaceProblem(path, 'linux');
    expect(posix('/var/backups')).toBeNull();
    expect(posix('backups')).toBe('invalid');
    expect(posix('/var/../etc')).toBe('invalid');
  });
});
