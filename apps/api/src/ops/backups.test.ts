import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { asc } from 'drizzle-orm';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import {
  backupPlaceResponseSchema,
  backupsResponseSchema,
  errorEnvelopeSchema,
  wizardResponseSchema,
  type EngineState,
} from '../contract';
import { writeTx } from '../db';
import { auditEvent } from '../db/tables';
import {
  confirmSheet,
  newBackupLock,
  newBackupPassword,
  newSheetWords,
  startSheet,
  writeLockFile,
} from '../../ops/backup';
import { currentAccountSid } from '../security/key-acl';
import {
  HARNESS_SECRET_KEY,
  createFakeOps,
  createHarness,
  type Client,
  type Harness,
  type HarnessOptions,
} from '../testing/harness';
import type { EngineAnswer } from './runners';
import {
  PLACE_WRITE_TEST_PREFIX,
  createBackupGate,
  placeShape,
  placeWriteTest,
  relockThenBackUp,
} from './backups';
import { writeOpsSetting } from './settings';
import { suiteTempDir } from '../testing/temp-dir';

const tempDir = suiteTempDir();

const PLACE = '/api/ops/backups/place';
const BACKUPS = '/api/ops/backups';
const RUN = '/api/ops/backups/run';
const SAMPLE = fileURLToPath(
  new URL('../../ops/backup/testing/format-1-sample.rampart', import.meta.url),
);
const SAMPLE_NAME = 'Rampart-backup-20261203T000000Z.rampart';
const MASTER = Buffer.from(HARNESS_SECRET_KEY, 'hex');
const LOW_COST = { N: 2 ** 14 };
const isWindows = process.platform === 'win32';

const made: string[] = [];
const harnesses: Harness[] = [];

/** A new empty folder under `base` (the temp folder unless given), removed after the run. */
function tempFolder(base?: string, label = 'a3'): string {
  const folder = tempDir(label, base);
  made.push(folder);
  return folder;
}

const driveOf = (path: string) => /^([A-Za-z]):/.exec(path)?.[1]?.toUpperCase() ?? null;

/**
 * A writable folder on a different drive from the temp folder (where the data folders go), or
 * null: CI's runner has its temp on C: and RUNNER_TEMP on D:, as a shop's backup drive is.
 */
function otherDriveBase(): string | null {
  const dataDrive = driveOf(tmpdir());
  for (const base of [process.env.RUNNER_TEMP, process.cwd()]) {
    if (base === undefined || base === '') continue;
    const drive = driveOf(base);
    if (drive !== null && drive !== dataDrive) return base;
  }
  return null;
}
const OTHER_DRIVE = isWindows ? otherDriveBase() : null;

/** Makes `folder` refuse new files for this account; the returned function undoes it. */
function makeUnwritable(folder: string): () => void {
  if (isWindows) {
    const icacls = win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'icacls.exe');
    const sid = `*${currentAccountSid()}`;
    execFileSync(icacls, [folder, '/deny', `${sid}:(W)`], { stdio: 'ignore' });
    return () => {
      execFileSync(icacls, [folder, '/remove:d', sid], { stdio: 'ignore' });
    };
  }
  chmodSync(folder, 0o555);
  return () => {
    chmodSync(folder, 0o755);
  };
}

const runsAsRoot = typeof process.getuid === 'function' && process.getuid() === 0;

afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.close();
});

afterAll(() => {
  for (const folder of made.splice(0)) rmSync(folder, { recursive: true, force: true });
});

async function harness(options: HarnessOptions = {}): Promise<Harness> {
  const h = await createHarness(options);
  harnesses.push(h);
  return h;
}

/** An installed Rampart on a new data folder, with its backup password file. */
function installedFolder(): string {
  const dataDir = tempFolder();
  mkdirSync(join(dataDir, 'key'));
  writeFileSync(join(dataDir, 'key', 'backup-password'), `${newBackupPassword()}\n`);
  return dataDir;
}

async function world(dataDir: string | null, options: HarnessOptions = {}) {
  const h = await harness({
    ...options,
    ...(dataDir === null ? {} : { env: { INSTALLED: 'true', RAMPART_DATA_DIR: dataDir } }),
  });
  const admin = await h.setupAdmin();
  return { h, admin };
}

const codeOf = (body: string) => errorEnvelopeSchema.parse(JSON.parse(body)).error;

async function events(h: Harness, action: string) {
  const rows = await h.db.select().from(auditEvent).orderBy(asc(auditEvent.id));
  return rows.filter((row) => row.action === action);
}

/** Saves a backup place straight into the settings, as a PUT would after its checks. */
async function seedPlace(h: Harness, admin: Client, path: string) {
  await writeTx(h.db, (tx) =>
    writeOpsSetting(
      tx,
      'backupPlace',
      { kind: 'usb', path, savedAt: h.clock.now().toISOString() },
      'ops.backup_place_changed',
      {
        actorUserId: admin.user?.id ?? '',
        at: h.clock.now(),
        requestId: 'seed',
        log: { warn: () => undefined },
      },
    ),
  );
}

/** An active Recovery Sheet: its lock file and its setting, as a confirm would leave them. */
async function seedSheet(h: Harness, admin: Client, dataDir: string) {
  const lock = await newBackupLock(
    { installId: '22222222-2222-4222-8222-222222222222', password: newBackupPassword() },
    LOW_COST,
  );
  const words = newSheetWords();
  const started = await startSheet(lock, MASTER, words, { cost: LOW_COST });
  const answers = Object.fromEntries(started.confirm.map((at) => [String(at), words[at - 1]]));
  const confirmed = confirmSheet(started.lock, MASTER, started.sheetId, answers as never);
  if (!confirmed.ok) throw new Error('the seeded sheet did not confirm');
  await writeLockFile(join(dataDir, 'key', 'backup-lock.json'), confirmed.lock);
  const at = h.clock.now().toISOString();
  await writeTx(h.db, (tx) =>
    writeOpsSetting(
      tx,
      'recoverySheet',
      { sheetId: started.sheetId, confirmedAt: at, checkedAt: at, helperCopyAt: null },
      'ops.recovery_sheet_confirmed',
      {
        actorUserId: admin.user?.id ?? '',
        at: h.clock.now(),
        requestId: 'seed',
        log: { warn: () => undefined },
      },
    ),
  );
}

describe('where backups go is checked before it is saved', () => {
  const DATA = 'C:\\ProgramData\\Rampart';

  it('gives each refusal reason for its path', () => {
    const refused = (path: string) => {
      const shape = placeShape(path, DATA);
      return shape.ok ? 'ok' : shape.reason;
    };
    for (const path of [
      '',
      'Backups',
      'relative\\folder',
      'D:',
      'D:folder',
      'D:/Backups',
      '/mnt/backups',
      '\\\\?\\D:\\Backups',
      '\\\\.\\pipe\\x',
      '\\\\?\\UNC\\server\\share',
      'D:\\Backups\\..\\Other',
      'D:\\.\\Backups',
      'D:\\CON',
      'D:\\Backups\\nul.txt',
      'D:\\Backups\\com1',
      'D:\\Backups\\LPT9.log',
      'D:\\Back<ups',
      'D:\\Back|ups',
      'D:\\Back*ups',
      'D:\\Back:ups',
      'D:\\Backups\\\\Rampart',
      'D:\\Backups \\Rampart',
      'D:\\Backups.',
      'D:\\Back\u0001ups',
      '\\\\server',
      '\\\\server\\',
      '\\\\\\share\\x',
      '1:\\Backups',
    ]) {
      expect(refused(path), JSON.stringify(path)).toBe('invalid');
    }
    expect(refused(`D:\\${'a'.repeat(198)}`)).toBe('too_long');
    expect(refused(`D:\\${'a'.repeat(197)}`)).toBe('ok');
    expect(refused(`\\\\nas\\${'b'.repeat(300)}`)).toBe('too_long');
    for (const path of [
      DATA,
      `${DATA}\\`,
      'c:\\programdata\\rampart',
      `${DATA}\\backup`,
      'C:\\PROGRAMDATA\\RAMPART\\files\\x',
    ]) {
      expect(refused(path), path).toBe('inside_rampart');
    }
    for (const path of ['C:\\Backups', 'c:\\', 'C:\\ProgramData\\Rampart-old', 'C:\\ProgramData']) {
      expect(refused(path), path).toBe('same_disk');
    }
  });

  it('keeps a usable place in one spelling', () => {
    expect(placeShape('D:\\Rampart backups\\', DATA)).toEqual({
      ok: true,
      path: 'D:\\Rampart backups',
    });
    expect(placeShape('e:\\', DATA)).toEqual({ ok: true, path: 'E:\\' });
    expect(placeShape('E:', DATA)).toEqual({ ok: false, reason: 'invalid' });
    expect(placeShape('\\\\NAS-1\\shop share\\Rampart', DATA)).toEqual({
      ok: true,
      path: '\\\\NAS-1\\shop share\\Rampart',
    });
    expect(placeShape('\\\\nas\\share\\', DATA)).toEqual({ ok: true, path: '\\\\nas\\share' });
  });

  it('write-tests a folder and leaves no file', async () => {
    const parent = tempFolder();
    const place = join(parent, 'Rampart backups');
    expect(await placeWriteTest(place)).toBe('ok');
    // The folder was made, since its parent exists, and nothing is left in it.
    expect(existsSync(place)).toBe(true);
    expect(readdirSync(place)).toEqual([]);
    expect(await placeWriteTest(place)).toBe('ok');
    expect(readdirSync(place)).toEqual([]);
    expect(readdirSync(parent)).toEqual(['Rampart backups']);
  });

  it('is not_found when neither the folder nor its parent exists', async () => {
    const parent = tempFolder();
    const place = join(parent, 'missing', 'Rampart backups');
    expect(await placeWriteTest(place)).toBe('not_found');
    expect(readdirSync(parent)).toEqual([]);
    // A file where the folder should be is no folder either.
    writeFileSync(join(parent, 'a-file'), 'x');
    expect(await placeWriteTest(join(parent, 'a-file'))).toBe('not_found');
  });

  it.skipIf(runsAsRoot)('is not_writable when this account can’t write there', async () => {
    const place = tempFolder();
    const undo = makeUnwritable(place);
    try {
      expect(await placeWriteTest(place)).toBe('not_writable');
    } finally {
      undo();
    }
    expect(readdirSync(place)).toEqual([]);
    // A new folder under a parent this account can't write in is not made.
    const parent = tempFolder();
    const undoParent = makeUnwritable(parent);
    try {
      expect(await placeWriteTest(join(parent, 'Rampart backups'))).toBe('not_writable');
    } finally {
      undoParent();
    }
    expect(readdirSync(parent)).toEqual([]);
    expect(PLACE_WRITE_TEST_PREFIX).toBe('rampart-write-test-');
  });

  it('refuses outside an installed Rampart', async () => {
    const { h, admin } = await world(null);
    const response = await admin.put(PLACE, { kind: 'usb', path: 'E:\\Backups' });
    expect(response.statusCode).toBe(409);
    expect(codeOf(response.body).code).toBe('backups_not_ready');
    expect(await events(h, 'ops.backup_place_changed')).toEqual([]);
  });

  it.runIf(isWindows)('refuses each reason on its path, saving nothing', async () => {
    const dataDir = installedFolder();
    const { h, admin } = await world(dataDir);
    const other = OTHER_DRIVE === null ? null : tempFolder(OTHER_DRIVE, 'a3-place');
    const cases: [string, string][] = [
      ['Backups', 'invalid'],
      [`D:\\${'a'.repeat(250)}`, 'too_long'],
      [join(dataDir, 'backup'), 'inside_rampart'],
      [join(tmpdir(), 'rampart-backups'), 'same_disk'],
    ];
    if (other !== null) cases.push([join(other, 'no', 'such', 'folder'), 'not_found']);
    for (const [path, reason] of cases) {
      const response = await admin.put(PLACE, { kind: 'folder', path });
      expect(response.statusCode, path).toBe(400);
      const error = codeOf(response.body);
      expect(error.code, path).toBe('backup_place_unusable');
      expect(error.details, path).toEqual({ reason });
    }
    if (other !== null && !runsAsRoot) {
      const locked = join(other, 'locked');
      mkdirSync(locked);
      const undo = makeUnwritable(locked);
      try {
        const response = await admin.put(PLACE, { kind: 'usb', path: locked });
        expect(codeOf(response.body).details).toEqual({ reason: 'not_writable' });
      } finally {
        undo();
      }
      expect(readdirSync(locked)).toEqual([]);
    }
    expect(await events(h, 'ops.backup_place_changed')).toEqual([]);
    const wizard = wizardResponseSchema.parse((await admin.get('/api/ops/wizard')).json());
    expect(wizard.steps.find((step) => step.id === 'backup-place')?.done ?? false).toBe(false);
    expect(backupsResponseSchema.parse((await admin.get(BACKUPS)).json())).toMatchObject({
      available: true,
      place: null,
    });
  });

  it.runIf(OTHER_DRIVE !== null)(
    'saves a usable place once per change, audited, and marks its wizard step',
    async () => {
      const dataDir = installedFolder();
      const { h, admin } = await world(dataDir);
      const other = tempFolder(OTHER_DRIVE ?? '', 'a3-place');
      const place = join(other, 'Rampart backups');

      const saved = await admin.put(PLACE, { kind: 'usb', path: `${place}\\` });
      expect(saved.statusCode, saved.body).toBe(200);
      expect(backupPlaceResponseSchema.parse(saved.json())).toEqual({
        place: { kind: 'usb', path: place, savedAt: h.clock.now().toISOString() },
      });
      // The write test made the folder and left nothing in it.
      expect(readdirSync(place)).toEqual([]);
      const changed = await events(h, 'ops.backup_place_changed');
      expect(changed).toHaveLength(1);
      expect(changed[0]).toMatchObject({ entityType: 'ops_settings', entityId: 'backupPlace' });
      expect(JSON.parse(changed[0]?.after ?? 'null')).toMatchObject({ kind: 'usb', path: place });

      // The same place again changes nothing and isn't audited again.
      h.clock.advance(60_000);
      expect((await admin.put(PLACE, { kind: 'usb', path: place })).statusCode).toBe(200);
      expect(await events(h, 'ops.backup_place_changed')).toHaveLength(1);
      // Another place is a change.
      expect((await admin.put(PLACE, { kind: 'folder', path: other })).statusCode).toBe(200);
      expect(await events(h, 'ops.backup_place_changed')).toHaveLength(2);

      const wizard = wizardResponseSchema.parse((await admin.get('/api/ops/wizard')).json());
      expect(wizard.steps.find((step) => step.id === 'backup-place')?.done ?? true).toBe(true);
      const view = backupsResponseSchema.parse((await admin.get(BACKUPS)).json());
      expect(view).toMatchObject({
        available: true,
        place: { kind: 'folder', path: other },
        placeReachable: true,
      });
    },
  );
});

describe('Back up now starts one backup', () => {
  it('is available: false outside installed mode, and refuses there', async () => {
    const { h, admin } = await world(null);
    const view = await admin.get(BACKUPS);
    expect(view.statusCode).toBe(200);
    expect(view.json()).toEqual({ available: false });
    const run = await admin.post(RUN);
    expect(run.statusCode).toBe(409);
    expect(codeOf(run.body).code).toBe('backups_not_ready');
    expect(h.ops.engineCalls).toEqual([]);
  });

  it('is backups_not_ready with no place or no sheet', async () => {
    const dataDir = installedFolder();
    const { h, admin } = await world(dataDir);
    const place = tempFolder();
    for (const step of ['nothing', 'place only'] as const) {
      if (step === 'place only') await seedPlace(h, admin, place);
      const response = await admin.post(RUN);
      expect(response.statusCode, step).toBe(409);
      expect(codeOf(response.body).code, step).toBe('backups_not_ready');
    }
    expect(h.ops.engineCalls).toEqual([]);
    expect(await events(h, 'ops.backup_started')).toEqual([]);
  });

  it('answers 202, then backup_busy while it runs, audited once', async () => {
    const dataDir = installedFolder();
    const ops = createFakeOps();
    let finish: (answer: EngineAnswer) => void = () => undefined;
    ops.answerEngine(
      () =>
        new Promise<EngineAnswer>((resolve) => {
          finish = resolve;
        }),
    );
    const { h, admin } = await world(dataDir, { ops });
    const place = tempFolder();
    await seedPlace(h, admin, place);
    await seedSheet(h, admin, dataDir);

    const started = await admin.post(RUN);
    expect(started.statusCode, started.body).toBe(202);
    expect(started.json()).toEqual({ running: 'run' });
    expect(h.ops.engineCalls).toEqual([{ command: 'run', reason: 'manual' }]);

    const again = await admin.post(RUN);
    expect(again.statusCode).toBe(409);
    expect(codeOf(again.body).code).toBe('backup_busy');
    expect(h.ops.engineCalls).toHaveLength(1);
    const running = backupsResponseSchema.parse((await admin.get(BACKUPS)).json());
    expect(running).toMatchObject({ available: true, running: 'run' });

    const audited = await events(h, 'ops.backup_started');
    expect(audited).toHaveLength(1);
    expect(audited[0]).toMatchObject({ entityType: 'ops_settings', entityId: 'backupPlace' });

    finish({
      ok: true,
      command: 'run',
      result: {
        file: 'Rampart-backup-20261201T000000Z.rampart',
        backupId: '33333333-3333-4333-8333-333333333333',
        bytes: 5000,
      },
    });
    await new Promise((resolve) => setImmediate(resolve));
    const done = backupsResponseSchema.parse((await admin.get(BACKUPS)).json());
    expect(done).toMatchObject({ available: true, running: null });
    expect(await events(h, 'ops.backup_started')).toHaveLength(1);
  });

  it('shows the place, the engine’s state and the backups in the place', async () => {
    const dataDir = installedFolder();
    const { h, admin } = await world(dataDir);
    const place = tempFolder();
    copyFileSync(SAMPLE, join(place, SAMPLE_NAME));
    writeFileSync(join(place, 'Rampart-backup-20261202T000000Z.rampart'), 'not a backup');
    writeFileSync(join(place, 'notes.txt'), 'not listed');
    await seedPlace(h, admin, place);
    const state: EngineState = {
      schema: 1,
      lastBackup: {
        at: '2026-12-02T00:00:00.000Z',
        outcome: 'failed',
        kind: 'daily',
        file: null,
        bytes: null,
        code: 'place_full',
        message: 'The backup drive is full.',
      },
      lastGood: {
        at: '2026-12-01T00:00:00.000Z',
        file: SAMPLE_NAME,
        backupId: 'a0a0a0a0-0000-4000-8000-000000000002',
      },
      lastTest: null,
      lastGoodTest: null,
      relock: null,
    };
    mkdirSync(join(dataDir, 'backup'));
    writeFileSync(join(dataDir, 'backup', 'state.json'), JSON.stringify(state));

    const view = backupsResponseSchema.parse((await admin.get(BACKUPS)).json());
    if (!view.available) throw new Error('not available');
    expect(view.place?.path).toBe(place);
    expect(view.placeReachable).toBe(true);
    expect(view.running).toBeNull();
    expect(view.lastBackup).toEqual(state.lastBackup);
    expect(view.lastGood).toEqual(state.lastGood);
    expect(view.lastTest).toBeNull();
    expect(view.backups.map((one) => [one.fileName, one.damaged, one.opensHere])).toEqual([
      ['Rampart-backup-20261203T000000Z.rampart', false, false],
      ['Rampart-backup-20261202T000000Z.rampart', true, false],
    ]);
    expect(view.backups[0]).toMatchObject({
      backupId: 'a0a0a0a0-0000-4000-8000-000000000002',
      installId: 'a0a0a0a0-0000-4000-8000-000000000003',
      kind: 'manual',
    });

    // A garbled state file reads as nothing yet, named in the log.
    writeFileSync(join(dataDir, 'backup', 'state.json'), '{ not json');
    const garbled = backupsResponseSchema.parse((await admin.get(BACKUPS)).json());
    expect(garbled).toMatchObject({ lastBackup: null, lastGood: null, lastTest: null });
    expect(JSON.stringify(h.logs)).toContain('state.json');

    // A place that is gone is unreachable, with nothing listed.
    rmSync(place, { recursive: true, force: true });
    const gone = backupsResponseSchema.parse((await admin.get(BACKUPS)).json());
    expect(gone).toMatchObject({ placeReachable: false, backups: [] });
  });

  it('never reads backup headers while a re-lock runs', async () => {
    const dataDir = installedFolder();
    const ops = createFakeOps();
    let finish: (answer: EngineAnswer) => void = () => undefined;
    ops.answerEngine(
      (request) =>
        new Promise<EngineAnswer>((resolve) => {
          finish = resolve;
          if (request.command !== 'relock') throw new Error('only a re-lock here');
        }),
    );
    const { h, admin } = await world(dataDir, { ops });
    const place = tempFolder();
    copyFileSync(SAMPLE, join(place, SAMPLE_NAME));
    await seedPlace(h, admin, place);
    await seedSheet(h, admin, dataDir);
    const first = backupsResponseSchema.parse((await admin.get(BACKUPS)).json());
    expect(first.available && first.backups.map((one) => one.fileName)).toEqual([SAMPLE_NAME]);

    // A re-lock runs (the engine's own one-at-a-time state says so); the test holds it.
    const relock = ops.runners.engine.run({ command: 'relock' });
    copyFileSync(SAMPLE, join(place, 'Rampart-backup-20261204T000000Z.rampart'));
    const during = backupsResponseSchema.parse((await admin.get(BACKUPS)).json());
    // The last listing, not a new one: no header was read while the re-lock ran.
    expect(during.available && during.backups.map((one) => one.fileName)).toEqual([SAMPLE_NAME]);
    expect(during).toMatchObject({ running: 'relock' });
    finish({ ok: true, command: 'relock', result: { relocked: 0, current: 1, pending: 0 } });
    await relock;
    const after = backupsResponseSchema.parse((await admin.get(BACKUPS)).json());
    expect(after.available && after.backups).toHaveLength(2);
  });
});

describe('the gate keeps header reads and re-locks apart', () => {
  it('waits for a header read before a re-lock, and reads nothing while one waits or runs', async () => {
    const ops = createFakeOps();
    let finish: (answer: EngineAnswer) => void = () => undefined;
    ops.answerEngine(
      () =>
        new Promise<EngineAnswer>((resolve) => {
          finish = resolve;
        }),
    );
    const gate = createBackupGate(ops.runners.engine);
    let endRead: (value: string) => void = () => undefined;
    const reading = gate.readHeaders(
      () =>
        new Promise<string>((resolve) => {
          endRead = resolve;
        }),
    );
    const relock = gate.relock();
    await new Promise((resolve) => setImmediate(resolve));
    // The re-lock waits for the read in progress, and no new read starts meanwhile.
    expect(ops.engineCalls).toEqual([]);
    expect(await gate.readHeaders(() => Promise.resolve('new read'))).toBeNull();
    endRead('first read');
    expect(await reading).toBe('first read');
    await new Promise((resolve) => setImmediate(resolve));
    expect(ops.engineCalls).toEqual([{ command: 'relock' }]);
    expect(gate.running()).toBe('relock');
    expect(await gate.readHeaders(() => Promise.resolve('during'))).toBeNull();
    finish({ ok: true, command: 'relock', result: { relocked: 1, current: 0, pending: 0 } });
    expect(await relock).toMatchObject({ ok: true, command: 'relock' });
    expect(await gate.readHeaders(() => Promise.resolve('after'))).toBe('after');
  });

  it('claims the engine at once to back up, or says it is busy', async () => {
    const ops = createFakeOps();
    let finish: (answer: EngineAnswer) => void = () => undefined;
    ops.answerEngine(
      () =>
        new Promise<EngineAnswer>((resolve) => {
          finish = resolve;
        }),
    );
    const gate = createBackupGate(ops.runners.engine);
    const started = gate.start({ command: 'run', reason: 'manual' });
    expect(started).not.toBeNull();
    expect(gate.running()).toBe('run');
    expect(gate.start({ command: 'run', reason: 'manual' })).toBeNull();
    finish({
      ok: false,
      command: 'run',
      code: 'place_unreachable',
      message: 'The backup drive isn’t there.',
    });
    expect(await started).toMatchObject({ ok: false, code: 'place_unreachable' });
    expect(gate.running()).toBeNull();
  });
});

describe('a confirmed sheet re-locks, then backs up', () => {
  // The backup a confirmed sheet starts is the daily schedule's first, not a click on Back up now:
  // the Backups page must not call it "Made with Back up now".
  it('runs relock, then run --reason daily, even when the re-lock fails', async () => {
    const ops = createFakeOps();
    ops.answerEngine((request) =>
      request.command === 'relock'
        ? { ok: false, command: 'relock', code: 'place_unreachable', message: 'gone' }
        : {
            ok: true,
            command: 'run',
            result: {
              file: 'Rampart-backup-20261201T000000Z.rampart',
              backupId: '33333333-3333-4333-8333-333333333333',
              bytes: 1,
            },
          },
    );
    const gate = createBackupGate(ops.runners.engine);
    await relockThenBackUp(gate, { info: () => undefined, warn: () => undefined });
    expect(ops.engineCalls).toEqual([{ command: 'relock' }, { command: 'run', reason: 'daily' }]);
  });
});
