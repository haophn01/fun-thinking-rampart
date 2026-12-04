import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { asc } from 'drizzle-orm';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import {
  errorEnvelopeSchema,
  recoverySheetCreatedSchema,
  recoverySheetStateSchema,
  wizardResponseSchema,
  type RecoverySheetCreated,
} from '../contract';
import { writeTx } from '../db';
import { auditEvent } from '../db/tables';
import * as backup from '../../ops/backup';
import { loadWordlist, newBackupPassword, readLockFile } from '../../ops/backup';
import {
  ADMIN,
  createFakeOps,
  createHarness,
  type Client,
  type Harness,
  type HarnessOptions,
} from '../testing/harness';
import { readOpsSetting, writeOpsSetting } from './settings';

const SHEET = '/api/ops/recovery-sheet';
const CONFIRM = '/api/ops/recovery-sheet/confirm';
const CHECK = '/api/ops/recovery-sheet/check';
const HELPER_COPY = '/api/ops/recovery-sheet/helper-copy';
const DAY = 86_400_000;

// The sheet's words are drawn for real, except where a test looks for them in text: there the
// next sheet gets the list's six longest words, which no log line or file key could hold by chance
// ("pending", "error" and "request" are list words too).
vi.mock('../../ops/backup', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../ops/backup')>();
  return { ...actual, newSheetWords: vi.fn(actual.newSheetWords) };
});

/** Makes the next sheet's words six that can't turn up anywhere by chance, and returns them. */
function rareWordsNext(): string[] {
  const words = [...loadWordlist()].sort((a, b) => b.length - a.length).slice(0, 6);
  vi.mocked(backup.newSheetWords).mockReturnValueOnce([...words]);
  return words;
}

const made: string[] = [];
const harnesses: Harness[] = [];

afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.close();
});

afterAll(() => {
  for (const folder of made.splice(0)) rmSync(folder, { recursive: true, force: true });
});

/** A new data folder with the backup password file Setup makes. */
function dataFolder(withPassword = true): string {
  const dataDir = mkdtempSync(join(tmpdir(), 'rampart-a3-sheet-'));
  made.push(dataDir);
  mkdirSync(join(dataDir, 'key'));
  if (withPassword) {
    writeFileSync(join(dataDir, 'key', 'backup-password'), `${newBackupPassword()}\r\n`);
  }
  return dataDir;
}

async function world(dataDir: string | null, options: HarnessOptions = {}) {
  const h = await createHarness({
    ...options,
    ...(dataDir === null ? {} : { env: { INSTALLED: 'true', RAMPART_DATA_DIR: dataDir } }),
  });
  harnesses.push(h);
  const admin = await h.setupAdmin();
  return { h, admin };
}

const lockPath = (dataDir: string) => join(dataDir, 'key', 'backup-lock.json');
const errorOf = (body: string) => errorEnvelopeSchema.parse(JSON.parse(body)).error;

async function events(h: Harness, action: string) {
  const rows = await h.db.select().from(auditEvent).orderBy(asc(auditEvent.id));
  return rows.filter((row) => row.action === action);
}

/** The typed answers for `sheet`'s two confirm positions, as a shop might type them. */
function answers(sheet: RecoverySheetCreated, wrongAt?: number): Record<string, string> {
  return Object.fromEntries(
    sheet.confirm.map((at) => {
      const word = sheet.words[at - 1] ?? '';
      const typed =
        at === wrongAt
          ? word === 'zebra'
            ? 'zoom'
            : 'zebra'
          : ` ${String(at)}. ${word.toUpperCase()},`;
      return [String(at), typed];
    }),
  );
}

/** Moves the clock on by `ms`, and signs the admin in again (the old session has timed out). */
async function later(h: Harness, ms: number): Promise<Client> {
  h.clock.advance(ms);
  return h.signIn(ADMIN.email, ADMIN.password);
}

/** Waits (up to 2 s) until `done` holds: the confirm's engine work runs after its answer. */
async function waitUntil(done: () => boolean) {
  for (let i = 0; i < 200 && !done(); i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** Waits until the fake engine has run `count` commands. */
const engineRan = (h: Harness, count: number) => waitUntil(() => h.ops.engineCalls.length >= count);

describe('a new Recovery Sheet’s words are shown once', () => {
  it('answers six list words with a QR code, never cached, and GET never shows them', async () => {
    const dataDir = dataFolder();
    const { h, admin } = await world(dataDir);
    const rare = rareWordsNext();
    const created = await admin.post(SHEET);
    expect(created.statusCode, created.body).toBe(201);
    expect(created.headers['cache-control']).toBe('no-store');
    const sheet = recoverySheetCreatedSchema.parse(created.json());
    const list = new Set(loadWordlist());
    expect(sheet.words).toHaveLength(6);
    for (const word of sheet.words) expect(list.has(word)).toBe(true);
    expect(sheet.qr.size).toBeGreaterThanOrEqual(21);
    expect(sheet.qr.path).toMatch(/^M\d/);
    expect(sheet.confirm[0]).toBeLessThan(sheet.confirm[1]);

    const view = await admin.get(SHEET);
    expect(view.statusCode).toBe(200);
    expect(recoverySheetStateSchema.parse(view.json())).toEqual({
      state: 'pending',
      activeSince: null,
      checkedAt: null,
      checkDue: false,
      checkPosition: null,
      helperCopyAt: null,
    });
    for (const word of rare) expect(view.body).not.toContain(word);

    // The lock file holds the pending sheet's key and checks, never its words.
    const lock = await readLockFile(lockPath(dataDir));
    expect(lock?.pending?.id).toBe(sheet.sheetId);
    expect(lock?.pending?.confirm).toEqual(sheet.confirm);
    expect(lock?.sheet).toBeNull();
    const lockText = readFileSync(lockPath(dataDir), 'utf8');
    expect(sheet.words).toEqual(rare);
    for (const word of rare) expect(lockText).not.toContain(word);

    const started = await events(h, 'ops.recovery_sheet_started');
    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({ entityType: 'ops_settings', entityId: 'recoverySheet' });
  });

  it('replaces the pending sheet on a second create', async () => {
    const dataDir = dataFolder();
    const { h, admin } = await world(dataDir);
    const first = recoverySheetCreatedSchema.parse((await admin.post(SHEET)).json());
    const installId = (await readLockFile(lockPath(dataDir)))?.installId;
    const second = recoverySheetCreatedSchema.parse((await admin.post(SHEET)).json());
    expect(second.sheetId).not.toBe(first.sheetId);
    const lock = await readLockFile(lockPath(dataDir));
    expect(lock?.pending?.id).toBe(second.sheetId);
    // The same install and backup password: only the pending sheet changed.
    expect(lock?.installId).toBe(installId);

    const stale = await admin.post(CONFIRM, { sheetId: first.sheetId, words: answers(first) });
    expect(stale.statusCode).toBe(409);
    expect(errorOf(stale.body).code).toBe('recovery_sheet_not_pending');
    expect(await events(h, 'ops.recovery_sheet_started')).toHaveLength(2);
  });

  it('puts no word in any log line', async () => {
    const dataDir = dataFolder();
    const { h, admin } = await world(dataDir);
    const rare = rareWordsNext();
    const sheet = recoverySheetCreatedSchema.parse((await admin.post(SHEET)).json());
    expect(sheet.words).toEqual(rare);
    await admin.post(CONFIRM, { sheetId: sheet.sheetId, words: answers(sheet, sheet.confirm[0]) });
    await admin.post(CONFIRM, { sheetId: sheet.sheetId, words: answers(sheet) });
    await engineRan(h, 2);
    const at = 1;
    await admin.post(CHECK, { position: at, word: sheet.words[at - 1] });
    await admin.post(CHECK, { position: at, word: 'zzzz' });
    expect(h.logs.length).toBeGreaterThan(0);
    const logs = JSON.stringify(h.logs).toLowerCase();
    for (const word of rare) expect(logs).not.toContain(word);
  });

  it('refuses outside an installed Rampart, and without the backup password', async () => {
    const local = await world(null);
    const view = await local.admin.get(SHEET);
    expect(view.statusCode).toBe(200);
    expect(recoverySheetStateSchema.parse(view.json())).toMatchObject({ state: 'none' });
    const refused = await local.admin.post(SHEET);
    expect(refused.statusCode).toBe(409);
    expect(errorOf(refused.body).code).toBe('backups_not_ready');

    const dataDir = dataFolder(false);
    const { h, admin } = await world(dataDir);
    const noPassword = await admin.post(SHEET);
    expect(noPassword.statusCode).toBe(409);
    expect(errorOf(noPassword.body).code).toBe('backups_not_ready');
    expect(await readLockFile(lockPath(dataDir))).toBeNull();
    expect(await events(h, 'ops.recovery_sheet_started')).toEqual([]);
  });
});

describe('the sheet counts only once its words are typed back', () => {
  it('names a wrong word’s position and changes nothing', async () => {
    const dataDir = dataFolder();
    const { h, admin } = await world(dataDir);
    const sheet = recoverySheetCreatedSchema.parse((await admin.post(SHEET)).json());
    const before = readFileSync(lockPath(dataDir));
    const wrongAt = sheet.confirm[1];
    const response = await admin.post(CONFIRM, {
      sheetId: sheet.sheetId,
      words: answers(sheet, wrongAt),
    });
    expect(response.statusCode).toBe(400);
    const error = errorOf(response.body);
    expect(error.code).toBe('recovery_words_wrong');
    expect(error.details).toEqual({ positions: [wrongAt] });
    // Positions that aren't the asked ones count as wrong too.
    const others = [1, 2, 3, 4, 5, 6].filter((at) => !sheet.confirm.includes(at)).slice(0, 2);
    const elsewhere = await admin.post(CONFIRM, {
      sheetId: sheet.sheetId,
      words: Object.fromEntries(others.map((at) => [String(at), sheet.words[at - 1] ?? ''])),
    });
    expect(errorOf(elsewhere.body).details).toEqual({ positions: sheet.confirm });

    expect(readFileSync(lockPath(dataDir)).equals(before)).toBe(true);
    expect(await readOpsSetting(h.db, 'recoverySheet', { warn: () => undefined })).toBeNull();
    expect(await events(h, 'ops.recovery_sheet_confirmed')).toEqual([]);
    expect(h.ops.engineCalls).toEqual([]);
    const wizard = wizardResponseSchema.parse((await admin.get('/api/ops/wizard')).json());
    expect(wizard.steps.find((step) => step.id === 'recovery-sheet')?.done ?? false).toBe(false);
  });

  it('activates on the right two, drops the old sheet, audits once, then re-locks and backs up', async () => {
    const dataDir = dataFolder();
    const w = await world(dataDir);
    const { h } = w;
    let { admin } = w;
    const first = recoverySheetCreatedSchema.parse((await admin.post(SHEET)).json());
    const confirmed = await admin.post(CONFIRM, { sheetId: first.sheetId, words: answers(first) });
    expect(confirmed.statusCode, confirmed.body).toBe(200);
    const at = h.clock.now().toISOString();
    expect(recoverySheetStateSchema.parse(confirmed.json())).toMatchObject({
      state: 'active',
      activeSince: at,
      checkedAt: at,
      checkDue: false,
      helperCopyAt: null,
    });
    let lock = await readLockFile(lockPath(dataDir));
    expect(lock?.sheet?.id).toBe(first.sheetId);
    expect(lock?.pending).toBeNull();
    expect(await readOpsSetting(h.db, 'recoverySheet', { warn: () => undefined })).toEqual({
      sheetId: first.sheetId,
      confirmedAt: at,
      checkedAt: at,
      helperCopyAt: null,
    });
    await engineRan(h, 2);
    // The first backup with the sheet starts the daily schedule: it is `daily`, never `manual`.
    expect(h.ops.engineCalls).toEqual([
      { command: 'relock' },
      { command: 'run', reason: 'daily' },
    ]);
    // The harness's engine answers not_set_up: the log says so, by its code, for the IT helper.
    await waitUntil(() => h.logs.some((line) => line.msg === 'backup with the new sheet not made'));
    expect(h.logs.filter((line) => String(line.msg).includes('new sheet'))).toMatchObject([
      { msg: 'backups not re-locked to the new sheet yet', engineCode: 'not_set_up' },
      { msg: 'backup with the new sheet not made', engineCode: 'not_set_up' },
    ]);
    expect(await events(h, 'ops.recovery_sheet_confirmed')).toHaveLength(1);
    const wizard = wizardResponseSchema.parse((await admin.get('/api/ops/wizard')).json());
    expect(wizard.steps.find((step) => step.id === 'recovery-sheet')?.done ?? true).toBe(true);

    // Confirming again is refused: nothing is pending any more.
    const again = await admin.post(CONFIRM, { sheetId: first.sheetId, words: answers(first) });
    expect(errorOf(again.body).code).toBe('recovery_sheet_not_pending');

    // A new sheet replaces the active one only once it is confirmed.
    admin = await later(h, DAY);
    const second = recoverySheetCreatedSchema.parse((await admin.post(SHEET)).json());
    expect(recoverySheetStateSchema.parse((await admin.get(SHEET)).json()).state).toBe('active');
    expect((await readLockFile(lockPath(dataDir)))?.sheet?.id).toBe(first.sheetId);
    await admin.post(CONFIRM, { sheetId: second.sheetId, words: answers(second) });
    lock = await readLockFile(lockPath(dataDir));
    expect(lock?.sheet?.id).toBe(second.sheetId);
    expect(lock?.pending).toBeNull();
    expect(await events(h, 'ops.recovery_sheet_confirmed')).toHaveLength(2);
    await engineRan(h, 4);
    expect(h.ops.engineCalls.map((call) => call.command)).toEqual([
      'relock',
      'run',
      'relock',
      'run',
    ]);
  });
});

describe('the yearly check asks for one word', () => {
  it('passes the right word, refuses a wrong one, and is due 365 days after the last', async () => {
    const dataDir = dataFolder();
    const ops = createFakeOps();
    const w = await world(dataDir, { ops });
    const { h } = w;
    let { admin } = w;
    const sheet = recoverySheetCreatedSchema.parse((await admin.post(SHEET)).json());
    await admin.post(CONFIRM, { sheetId: sheet.sheetId, words: answers(sheet) });
    const confirmedAt = h.clock.now().toISOString();

    const view = recoverySheetStateSchema.parse((await admin.get(SHEET)).json());
    expect(view.checkPosition).toBeGreaterThanOrEqual(1);
    expect(view.checkPosition).toBeLessThanOrEqual(6);
    expect(view.checkDue).toBe(false);
    // The position is picked again on each read: over many reads, more than one comes up.
    const seen = new Set<number | null>();
    for (let i = 0; i < 30; i++) {
      seen.add(recoverySheetStateSchema.parse((await admin.get(SHEET)).json()).checkPosition);
    }
    expect(seen.size).toBeGreaterThan(1);

    admin = await later(h, 365 * DAY - 1);
    expect(recoverySheetStateSchema.parse((await admin.get(SHEET)).json()).checkDue).toBe(false);
    admin = await later(h, 1);
    expect(recoverySheetStateSchema.parse((await admin.get(SHEET)).json()).checkDue).toBe(true);

    const wrong = await admin.post(CHECK, { position: 3, word: sheet.words[3] ?? 'abacus' });
    expect(wrong.statusCode).toBe(400);
    expect(errorOf(wrong.body)).toMatchObject({
      code: 'recovery_words_wrong',
      details: { positions: [3] },
    });
    expect(await events(h, 'ops.recovery_sheet_checked')).toEqual([]);
    expect(
      (await readOpsSetting(h.db, 'recoverySheet', { warn: () => undefined }))?.checkedAt,
    ).toBe(confirmedAt);

    const right = await admin.post(CHECK, { position: 3, word: `3) ${sheet.words[2] ?? ''}` });
    expect(right.statusCode, right.body).toBe(200);
    const now = h.clock.now().toISOString();
    expect(recoverySheetStateSchema.parse(right.json())).toMatchObject({
      state: 'active',
      activeSince: confirmedAt,
      checkedAt: now,
      checkDue: false,
    });
    const checked = await events(h, 'ops.recovery_sheet_checked');
    expect(checked).toHaveLength(1);
    expect(checked[0]).toMatchObject({ entityType: 'ops_settings', entityId: 'recoverySheet' });
  });

  it('records the helper’s copy, audited', async () => {
    const dataDir = dataFolder();
    const w = await world(dataDir);
    const { h } = w;
    let { admin } = w;
    const sheet = recoverySheetCreatedSchema.parse((await admin.post(SHEET)).json());
    await admin.post(CONFIRM, { sheetId: sheet.sheetId, words: answers(sheet) });
    admin = await later(h, DAY);
    const response = await admin.post(HELPER_COPY);
    expect(response.statusCode, response.body).toBe(200);
    const at = h.clock.now().toISOString();
    expect(recoverySheetStateSchema.parse(response.json())).toMatchObject({ helperCopyAt: at });
    expect(recoverySheetStateSchema.parse((await admin.get(SHEET)).json()).helperCopyAt).toBe(at);
    const printed = await events(h, 'ops.recovery_sheet_helper_copy');
    expect(printed).toHaveLength(1);
    expect(printed[0]).toMatchObject({ entityType: 'ops_settings', entityId: 'recoverySheet' });
  });

  it('needs an active sheet to check or to print a helper’s copy', async () => {
    const dataDir = dataFolder();
    const { h, admin } = await world(dataDir);
    await admin.post(SHEET);
    for (const [url, body] of [
      [CHECK, { position: 1, word: 'abacus' }],
      [HELPER_COPY, undefined],
    ] as const) {
      const response = await admin.post(url, body);
      expect(response.statusCode, url).toBe(409);
      expect(errorOf(response.body).code, url).toBe('backups_not_ready');
    }
    expect(await events(h, 'ops.recovery_sheet_checked')).toEqual([]);
    expect(await events(h, 'ops.recovery_sheet_helper_copy')).toEqual([]);
  });
});

describe('the lock file’s sheet is the active one, whatever the setting says', () => {
  /** Stores `value` as the `recoverySheet` setting, as a restored database could hold it. */
  async function storeSetting(h: Harness, admin: Client, value: Record<string, string | null>) {
    await writeTx(h.db, (tx) =>
      writeOpsSetting(tx, 'recoverySheet', value as never, 'ops.recovery_sheet_confirmed', {
        actorUserId: admin.user?.id ?? '',
        at: h.clock.now(),
        requestId: 'restore',
        log: { warn: () => undefined },
      }),
    );
  }

  it('asks for the check when the setting names another sheet, and the check sets it right', async () => {
    const dataDir = dataFolder();
    const { h, admin } = await world(dataDir);
    const sheet = recoverySheetCreatedSchema.parse((await admin.post(SHEET)).json());
    await admin.post(CONFIRM, { sheetId: sheet.sheetId, words: answers(sheet) });
    const at = h.clock.now().toISOString();
    // A restore brought a database whose setting names the other install's sheet.
    const other = '44444444-4444-4444-8444-444444444444';
    await storeSetting(h, admin, {
      sheetId: other,
      confirmedAt: at,
      checkedAt: at,
      helperCopyAt: at,
    });
    expect(recoverySheetStateSchema.parse((await admin.get(SHEET)).json())).toMatchObject({
      state: 'active',
      checkedAt: null,
      checkDue: true,
      helperCopyAt: null,
    });
    const checked = await admin.post(CHECK, { position: 2, word: sheet.words[1] ?? '' });
    expect(checked.statusCode, checked.body).toBe(200);
    expect(await readOpsSetting(h.db, 'recoverySheet', { warn: () => undefined })).toMatchObject({
      sheetId: sheet.sheetId,
      checkedAt: h.clock.now().toISOString(),
      helperCopyAt: null,
    });

    // Back up now needs the place and the lock's sheet, not the setting's.
    const place = mkdtempSync(join(tmpdir(), 'rampart-a3-place-'));
    made.push(place);
    await writeTx(h.db, (tx) =>
      writeOpsSetting(
        tx,
        'backupPlace',
        { kind: 'usb', path: place, savedAt: at },
        'ops.backup_place_changed',
        {
          actorUserId: admin.user?.id ?? '',
          at: h.clock.now(),
          requestId: 'seed',
          log: { warn: () => undefined },
        },
      ),
    );
    await storeSetting(h, admin, {
      sheetId: other,
      confirmedAt: at,
      checkedAt: at,
      helperCopyAt: null,
    });
    await engineRan(h, 2);
    const run = await admin.post('/api/ops/backups/run');
    expect(run.statusCode, run.body).toBe(202);
  });

  it('asks for the check when the last one is dated ahead of the clock', async () => {
    const dataDir = dataFolder();
    const { h, admin } = await world(dataDir);
    const sheet = recoverySheetCreatedSchema.parse((await admin.post(SHEET)).json());
    await admin.post(CONFIRM, { sheetId: sheet.sheetId, words: answers(sheet) });
    const at = h.clock.now().toISOString();
    const ahead = new Date(h.clock.now().getTime() + 30 * DAY).toISOString();
    await storeSetting(h, admin, {
      sheetId: sheet.sheetId,
      confirmedAt: at,
      checkedAt: ahead,
      helperCopyAt: null,
    });
    expect(recoverySheetStateSchema.parse((await admin.get(SHEET)).json())).toMatchObject({
      state: 'active',
      checkedAt: ahead,
      checkDue: true,
    });
  });
});
