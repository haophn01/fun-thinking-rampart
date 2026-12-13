import { createHash } from 'node:crypto';
import { rmSync } from 'node:fs';
import { asc, eq } from 'drizzle-orm';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { createMemoryStore, StorageError, type MemoryFileStore } from '../../storage';
import {
  CUI_FILES_URL,
  FILE_CHECK_URL,
  errorEnvelopeSchema,
  evidenceItemResponseSchema,
  fileCheckStateSchema,
  policyResponseSchema,
  type FileCheckState,
} from '../contract';
import { writeTx } from '../db';
import { auditEvent, evidenceVersion, fileScan, opsSettings, policyVersion } from '../db/tables';
import { createHarness, type Client, type Harness } from '../testing/harness';
import { suiteTempDir } from '../testing/temp-dir';
import type { AntivirusFacts, ScanResult, Scanner } from '../uploads/scan';
import { recordScan } from '../uploads/scan-store';
import { samplePdf } from '../uploads/testing/samples';
import {
  RECHECK_EVERY_MS,
  RECHECK_ROUND_EVERY_MS,
  UNANSWERED_LIMIT,
  createRecheck,
  type RecheckOptions,
} from './recheck';

const tempDir = suiteTempDir();
const made: string[] = [];
const harnesses: Harness[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const h of harnesses.splice(0)) await h.close();
});

afterAll(() => {
  for (const folder of made.splice(0)) rmSync(folder, { recursive: true, force: true });
});

const DAY_MS = 24 * 3_600_000;
const text = (words: string) => new TextEncoder().encode(words);
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const codeOf = (body: string) => errorEnvelopeSchema.parse(JSON.parse(body)).error.code;

const PLAIN = text('Firewall rule export, nothing controlled.\n');
const CUI = text('CUI//SP-CTI\nPart 4471-B bracket notes.\n'.repeat(10));
const PDF = samplePdf();

const NORTON: AntivirusFacts = {
  products: [{ name: 'Norton Antivirus', on: true }],
  productsError: null,
  defender: { active: false, sampleConsent: null, error: null },
  checkedAt: '2026-12-01T00:00:00.000Z',
};
/** Windows says, for certain, that no antivirus is on. */
const NONE_ON: AntivirusFacts = {
  products: [{ name: 'Norton Antivirus', on: false }],
  productsError: null,
  defender: { active: false, sampleConsent: null, error: null },
  checkedAt: '2026-12-01T00:00:00.000Z',
};

/** A memory store that can lose a file, as a disk or a bucket can. */
function losingStore(): MemoryFileStore & { lose(key: string): void } {
  const inner = createMemoryStore();
  const lost = new Set<string>();
  return {
    ...inner,
    get(key, hash) {
      if (lost.has(key)) return Promise.reject(new StorageError('missing', 'gone'));
      return inner.get(key, hash);
    },
    lose(key) {
      lost.add(key);
    },
  };
}

type Answer = (bytes: Uint8Array, index: number) => ScanResult | Promise<ScanResult>;

/** A scanner that answers by the bytes it is given, recording each call. */
function scripted(answer: Answer = () => ({ kind: 'clean' })) {
  const calls: { bytes: Uint8Array; contentName: string }[] = [];
  let current = answer;
  const scanner: Scanner & {
    calls: typeof calls;
    answer(next: Answer): void;
  } = {
    calls,
    async scan(bytes, contentName) {
      calls.push({ bytes, contentName });
      return current(bytes, calls.length - 1);
    },
    answer(next) {
      current = next;
    },
  };
  return scanner;
}

/** Answers `byHash[sha256]`, clean for any other file. */
const byHash =
  (answers: Record<string, ScanResult>): Answer =>
  (bytes) =>
    answers[sha256(bytes)] ?? { kind: 'clean' };

interface World {
  h: Harness;
  admin: Client;
  contributor: Client;
  store: ReturnType<typeof losingStore>;
}

/** An app (installed when asked, so CUI files can be on) with its admin and a contributor. */
async function world(installed = false): Promise<World> {
  const env: Record<string, string> = {};
  if (installed) {
    const dataDir = tempDir('r1');
    made.push(dataDir);
    Object.assign(env, { INSTALLED: 'true', RAMPART_DATA_DIR: dataDir });
  }
  const store = losingStore();
  const h = await createHarness({ env, store });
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
  return { h, admin, contributor, store };
}

/** A new evidence item holding `bytes` as its first version; answers the item's id. */
async function evidenceWith(
  client: Client,
  bytes: Uint8Array,
  fileName: string,
  containsCui = false,
): Promise<string> {
  const created = await client.post('/api/evidence', {
    title: `Evidence ${fileName}`,
    description: null,
    containsCui,
  });
  expect(created.statusCode, created.body).toBe(201);
  const { id } = evidenceItemResponseSchema.parse(created.json()).item;
  const uploaded = await client.upload(`/api/evidence/${id}/versions`, bytes, fileName);
  expect(uploaded.statusCode, uploaded.body).toBe(201);
  return id;
}

async function policyWith(client: Client, bytes: Uint8Array, fileName: string): Promise<string> {
  const created = await client.post('/api/policies', {
    title: `Policy ${fileName}`,
    description: null,
  });
  expect(created.statusCode, created.body).toBe(201);
  const { id } = policyResponseSchema.parse(created.json()).item;
  const uploaded = await client.upload(`/api/policies/${id}/versions`, bytes, fileName);
  expect(uploaded.statusCode, uploaded.body).toBe(201);
  return id;
}

function logsInto(lines: { level: string; fields: Record<string, unknown>; message: string }[]) {
  return {
    info: (fields: Record<string, unknown>, message: string) =>
      lines.push({ level: 'info', fields, message }),
    warn: (fields: Record<string, unknown>, message: string) =>
      lines.push({ level: 'warn', fields, message }),
  };
}

/** The re-check on `h`'s database, store, keys and clock, with `scanner`. */
function recheckOn(h: Harness, scanner: Scanner, extra: Partial<RecheckOptions> = {}) {
  const lines: { level: string; fields: Record<string, unknown>; message: string }[] = [];
  const recheck = createRecheck({
    db: h.db,
    store: h.store,
    keys: h.keys,
    scanner,
    antivirus: h.antivirus,
    installed: false,
    now: () => h.clock.now(),
    log: logsInto(lines),
    ...extra,
  });
  return { recheck, lines };
}

async function events(h: Harness, action: string) {
  const rows = await h.db
    .select()
    .from(auditEvent)
    .where(eq(auditEvent.action, action))
    .orderBy(asc(auditEvent.id));
  return rows.map((row) => ({
    ...row,
    before: row.before === null ? null : (JSON.parse(row.before) as unknown),
    after: row.after === null ? null : (JSON.parse(row.after) as unknown),
  }));
}

async function scanRow(h: Harness, hash: string) {
  const [row] = await h.db.select().from(fileScan).where(eq(fileScan.sha256, hash));
  return row;
}

async function storedLastPass(h: Harness) {
  const [row] = await h.db.select().from(opsSettings).where(eq(opsSettings.key, 'fileCheck'));
  return row === undefined ? null : (JSON.parse(row.value) as { lastPass: unknown }).lastPass;
}

/** Everything a pass must leave in place: the version rows, the scan records, the stored keys. */
async function everything(h: Harness) {
  return {
    evidence: await h.db
      .select()
      .from(evidenceVersion)
      .orderBy(asc(evidenceVersion.evidenceId), asc(evidenceVersion.version)),
    policies: await h.db
      .select()
      .from(policyVersion)
      .orderBy(asc(policyVersion.policyId), asc(policyVersion.version)),
    keys: h.store.keys().sort(),
  };
}

async function recordThreat(h: Harness, hash: string, threat: string) {
  await writeTx(h.db, (tx) =>
    recordScan(tx, {
      sha256: hash,
      state: 'threat',
      antivirus: 'Norton Antivirus',
      threat,
      at: h.clock.now(),
    }),
  );
}

async function readState(client: Client): Promise<FileCheckState> {
  const response = await client.get(FILE_CHECK_URL);
  expect(response.statusCode, response.body).toBe(200);
  return fileCheckStateSchema.parse(response.json());
}

describe('the re-check of stored files', () => {
  it('a pass records what the antivirus says now', async () => {
    const { h, admin } = await world(true);
    const on = await admin.put(CUI_FILES_URL, { on: true, understood: true });
    expect(on.statusCode, on.body).toBe(200);
    h.antivirus.set(NORTON);

    // A plain file used twice (evidence and a policy), a sealed CUI file and a policy's PDF.
    const plainItem = await evidenceWith(admin, PLAIN, 'firewall.txt');
    const plainPolicy = await policyWith(admin, PLAIN, 'firewall copy.txt');
    const cuiItem = await evidenceWith(admin, CUI, 'bracket notes.txt', true);
    await policyWith(admin, PDF, 'access policy.pdf');
    const [sealedRow] = await h.db
      .select()
      .from(evidenceVersion)
      .where(eq(evidenceVersion.evidenceId, cuiItem));
    expect(sealedRow?.storageKey).not.toBe(sha256(CUI));

    const scanner = scripted(
      byHash({ [sha256(CUI)]: { kind: 'threat', threat: 'Malware found' } }),
    );
    const { recheck } = recheckOn(h, scanner);
    const adminId = admin.user?.id ?? '';

    // Pass 1: each stored file once, the CUI file as its plaintext, by its file name.
    const first = await recheck.runNow(adminId, 'req-1');
    expect(scanner.calls).toHaveLength(3);
    const scanned = scanner.calls.map((call) => sha256(call.bytes)).sort();
    expect(scanned).toEqual([sha256(PLAIN), sha256(CUI), sha256(PDF)].sort());
    const cuiCall = scanner.calls.find((call) => sha256(call.bytes) === sha256(CUI));
    expect(Buffer.from(cuiCall?.bytes ?? []).equals(Buffer.from(CUI))).toBe(true);
    expect(cuiCall?.contentName).toBe('bracket notes.txt');
    expect(first).toMatchObject({ checked: 3, clean: 2, threats: 1, notChecked: 0, missing: 0 });

    expect(await scanRow(h, sha256(CUI))).toMatchObject({
      state: 'threat',
      threat: 'Malware found',
      antivirus: 'Norton Antivirus',
    });
    expect(await scanRow(h, sha256(PLAIN))).toMatchObject({
      state: 'clean',
      antivirus: 'Norton Antivirus',
      threat: null,
    });
    const found = await events(h, 'file.threat_found');
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      entityType: 'stored_file',
      entityId: sha256(CUI),
      actorUserId: adminId,
      requestId: 'req-1',
      // The upload recorded a clean scan, so the threat is found over that.
      before: { state: 'clean' },
      after: {
        state: 'threat',
        threat: 'Malware found',
        antivirus: 'Norton Antivirus',
        uses: [
          {
            place: 'evidence',
            itemId: cuiItem,
            itemTitle: 'Evidence bracket notes.txt',
            version: 1,
            fileName: 'bracket notes.txt',
          },
        ],
      },
    });
    // The plain file is one file with both its uses; a clean answer records no event.
    expect(found[0]?.entityId).not.toBe(sha256(PLAIN));
    expect([plainItem, plainPolicy]).toHaveLength(2);

    // Pass 2: still a threat, so no second event.
    await recheck.runNow(adminId);
    expect(await events(h, 'file.threat_found')).toHaveLength(1);
    expect(await events(h, 'file.threat_cleared')).toHaveLength(0);

    // Pass 3: clean now: the record says so and one event says it was cleared.
    scanner.answer(() => ({ kind: 'clean' }));
    const third = await recheck.runNow(adminId);
    expect(third).toMatchObject({ checked: 3, clean: 3, threats: 0 });
    expect(await scanRow(h, sha256(CUI))).toMatchObject({ state: 'clean', threat: null });
    const cleared = await events(h, 'file.threat_cleared');
    expect(cleared).toHaveLength(1);
    expect(cleared[0]).toMatchObject({
      entityType: 'stored_file',
      entityId: sha256(CUI),
      actorUserId: adminId,
      before: { state: 'threat', threat: 'Malware found', antivirus: 'Norton Antivirus' },
    });
    // The same shapes as the upload path records (U1).
    expect(Object.keys(found[0]?.after as object).sort()).toEqual([
      'antivirus',
      'state',
      'threat',
      'uses',
    ]);
    expect(cleared[0]?.after).toEqual({ state: 'clean', antivirus: 'Norton Antivirus' });
    expect(await events(h, 'file.threat_found')).toHaveLength(1);

    // Found again later: a new event, as the file was clean in between.
    scanner.answer(byHash({ [sha256(CUI)]: { kind: 'threat', threat: 'Malware found' } }));
    await recheck.runNow(adminId);
    const again = await events(h, 'file.threat_found');
    expect(again).toHaveLength(2);
    expect(again[1]?.before).toEqual({ state: 'clean' });
  });

  it('a clean answer while Windows says no antivirus is on clears nothing', async () => {
    const { h, admin } = await world();
    await evidenceWith(admin, PLAIN, 'firewall.txt');
    await recordThreat(h, sha256(PLAIN), 'Malware found');
    h.antivirus.set(NONE_ON);
    const { recheck } = recheckOn(h, scripted());

    const pass = await recheck.runNow(admin.user?.id ?? '');
    expect(pass).toMatchObject({ checked: 1, clean: 0, threats: 0, notChecked: 1 });
    expect(await scanRow(h, sha256(PLAIN))).toMatchObject({ state: 'threat' });
    expect(await events(h, 'file.threat_cleared')).toHaveLength(0);
  });

  it('a pass deletes nothing', async () => {
    const { h, admin, store } = await world();
    h.antivirus.set(NORTON);
    const unanswered = text('Unanswered file\n');
    const lost = text('Lost file\n');
    const changed = text('Changed file\n');
    await evidenceWith(admin, unanswered, 'unanswered.txt');
    await evidenceWith(admin, lost, 'lost.txt');
    await evidenceWith(admin, changed, 'changed.txt');
    await policyWith(admin, PLAIN, 'fine.txt');
    // A threat no antivirus answers about now stays a threat.
    await recordThreat(h, sha256(unanswered), 'Malware found');
    store.lose(sha256(lost));
    store.corrupt(sha256(changed));
    const before = await everything(h);
    const scansBefore = await h.db.select().from(fileScan).orderBy(asc(fileScan.sha256));

    const scanner = scripted(
      byHash({ [sha256(unanswered)]: { kind: 'unavailable', reason: 'not Windows' } }),
    );
    const { recheck, lines } = recheckOn(h, scanner);
    const pass = await recheck.runNow(admin.user?.id ?? '');

    expect(pass).toMatchObject({ checked: 4, clean: 1, threats: 0, notChecked: 1, missing: 2 });
    // A missing or changed file isn't scanned; it is logged by its SHA-256.
    expect(scanner.calls.map((call) => sha256(call.bytes)).sort()).toEqual(
      [sha256(unanswered), sha256(PLAIN)].sort(),
    );
    const missingLogged = lines
      .filter((line) => line.level === 'warn')
      .map((line) => line.fields.sha256);
    expect(missingLogged).toEqual(expect.arrayContaining([sha256(lost), sha256(changed)]));
    expect(await everything(h)).toEqual(before);
    const scansAfter = await h.db.select().from(fileScan).orderBy(asc(fileScan.sha256));
    // Every upload recorded its scan: one row a file, and the pass removed none.
    expect(scansBefore.map((row) => row.sha256).sort()).toEqual(
      [sha256(unanswered), sha256(lost), sha256(changed), sha256(PLAIN)].sort(),
    );
    expect(scansAfter.map((row) => row.sha256)).toEqual(scansBefore.map((row) => row.sha256));
    // The unanswered file's threat and the missing and changed files' upload answers, unchanged;
    // only the fine file's answer is new.
    const notPlain = (row: { sha256: string }) => row.sha256 !== sha256(PLAIN);
    expect(scansAfter.filter(notPlain)).toEqual(scansBefore.filter(notPlain));
    expect(await scanRow(h, sha256(unanswered))).toMatchObject({ state: 'threat' });
    expect(await scanRow(h, sha256(PLAIN))).toMatchObject({
      state: 'clean',
      antivirus: 'Norton Antivirus',
    });
    expect(await events(h, 'file.threat_cleared')).toHaveLength(0);
  });

  it(`after ${String(UNANSWERED_LIMIT)} unanswered files in a row a pass stops asking, and says so`, async () => {
    const { h, admin } = await world();
    for (let index = 0; index < 7; index += 1) {
      await evidenceWith(
        admin,
        text(`File number ${String(index)}\n`),
        `file ${String(index)}.txt`,
      );
    }
    // Unanswered, unanswered, clean (the run starts over), then unanswered from there on.
    const scanner = scripted((_bytes, index) =>
      index === 2 ? { kind: 'clean' } : { kind: 'unavailable', reason: 'not Windows' },
    );
    const { recheck, lines } = recheckOn(h, scanner);
    const pass = await recheck.runNow(admin.user?.id ?? '');

    // Asked about files 1–6; the 7th comes after three unanswered in a row and isn't asked.
    expect(scanner.calls).toHaveLength(6);
    expect(pass).toMatchObject({ checked: 7, clean: 1, notChecked: 6, missing: 0 });
    expect(lines.filter((line) => line.message.includes('stops asking'))).toHaveLength(1);
  });

  it('the pass is recorded', async () => {
    const { h, admin } = await world(true);
    const adminId = admin.user?.id ?? '';
    const start = h.clock.now();

    // With nothing stored, a pass is still a pass: all zero.
    const hour = { now: 2 };
    const scanner = scripted();
    const { recheck } = recheckOn(h, scanner, { installed: true, hourOf: () => hour.now });
    const empty = await recheck.runNow(adminId, 'req-empty');
    expect(empty).toEqual({
      startedAt: start.toISOString(),
      finishedAt: start.toISOString(),
      checked: 0,
      clean: 0,
      threats: 0,
      notChecked: 0,
      missing: 0,
      by: adminId,
    });
    expect(await storedLastPass(h)).toEqual(empty);
    expect(await recheck.state()).toEqual({ running: false, lastPass: empty });
    const recorded = await events(h, 'ops.files_checked');
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({
      entityType: 'ops_settings',
      entityId: 'fileCheck',
      actorUserId: adminId,
      requestId: 'req-empty',
      before: null,
      after: { lastPass: empty },
    });

    // The night pass, 30 days on: by nobody.
    await evidenceWith(admin, PLAIN, 'firewall.txt');
    h.clock.advance(RECHECK_EVERY_MS);
    await recheck.round();
    const night = await storedLastPass(h);
    expect(night).toMatchObject({ checked: 1, clean: 1, by: null });
    const both = await events(h, 'ops.files_checked');
    expect(both).toHaveLength(2);
    expect(both[1]).toMatchObject({
      actorUserId: null,
      requestId: null,
      after: { lastPass: night },
    });
  });

  it('check all files now', async () => {
    const { h, admin, contributor } = await world();
    await evidenceWith(admin, PLAIN, 'firewall.txt');
    await policyWith(admin, PDF, 'access policy.pdf');
    expect(await readState(admin)).toEqual({ running: false, lastPass: null });

    // Only an admin starts or reads it.
    const refusedPost = await contributor.post(FILE_CHECK_URL);
    expect(refusedPost.statusCode, refusedPost.body).toBe(403);
    expect(codeOf(refusedPost.body)).toBe('forbidden');
    const refusedGet = await contributor.get(FILE_CHECK_URL);
    expect(refusedGet.statusCode, refusedGet.body).toBe(403);
    expect(await events(h, 'ops.files_checked')).toHaveLength(0);

    const callsBefore = h.scanner.calls.length;
    const release = h.scanner.hang();
    const started = await admin.post(FILE_CHECK_URL);
    expect(started.statusCode, started.body).toBe(202);
    expect(fileCheckStateSchema.parse(started.json())).toEqual({ running: true, lastPass: null });
    await vi.waitFor(() => {
      expect(h.scanner.calls.length).toBe(callsBefore + 1);
    });
    expect(await readState(admin)).toEqual({ running: true, lastPass: null });

    // A second press while it runs starts nothing.
    const second = await admin.post(FILE_CHECK_URL);
    expect(second.statusCode, second.body).toBe(202);
    expect(fileCheckStateSchema.parse(second.json())).toEqual({ running: true, lastPass: null });

    release();
    let done: FileCheckState = { running: true, lastPass: null };
    await vi.waitFor(async () => {
      done = await readState(admin);
      expect(done.running).toBe(false);
    });
    expect(h.scanner.calls.length - callsBefore).toBe(2);
    expect(done.lastPass).toMatchObject({ checked: 2, clean: 2, by: admin.user?.id });
    expect(await events(h, 'ops.files_checked')).toHaveLength(1);
  });

  describe('the monthly night pass', () => {
    it('runs installed, at night, when none ran in 30 days', async () => {
      const { h, admin } = await world(true);
      await evidenceWith(admin, PLAIN, 'firewall.txt');
      const hour = { now: 0 };
      const scanner = scripted();
      const { recheck } = recheckOn(h, scanner, { installed: true, hourOf: () => hour.now });
      const passes = async () => (await events(h, 'ops.files_checked')).length;

      // Outside 1–4 nothing runs, even with no pass ever.
      for (const outside of [0, 5, 12, 23]) {
        hour.now = outside;
        await recheck.round();
      }
      expect(await passes()).toBe(0);
      expect(scanner.calls).toHaveLength(0);

      // At 2 with no pass: one runs.
      hour.now = 2;
      await recheck.round();
      expect(await passes()).toBe(1);
      expect(await storedLastPass(h)).toMatchObject({ by: null });
      // The next round that night: none.
      await recheck.round();
      expect(await passes()).toBe(1);

      // 30 days minus 1 ms after the last start: none; at 30 days: one, at 1 and at 4 too.
      h.clock.advance(RECHECK_EVERY_MS - 1);
      hour.now = 4;
      await recheck.round();
      expect(await passes()).toBe(1);
      h.clock.advance(1);
      await recheck.round();
      expect(await passes()).toBe(2);
      h.clock.advance(RECHECK_EVERY_MS);
      hour.now = 5;
      await recheck.round();
      expect(await passes()).toBe(2);
      hour.now = 1;
      await recheck.round();
      expect(await passes()).toBe(3);

      // A pass "Check all files now" started counts as the last pass too.
      h.clock.advance(RECHECK_EVERY_MS - DAY_MS);
      await recheck.runNow(admin.user?.id ?? '');
      expect(await passes()).toBe(4);
      h.clock.advance(DAY_MS);
      await recheck.round();
      expect(await passes()).toBe(4);

      // The clock moved back past the last start: that start is no reason to wait.
      h.clock.advance(-2 * RECHECK_EVERY_MS);
      await recheck.round();
      expect(await passes()).toBe(5);
    });

    it('a night pass that failed is tried again the next night, not every round', async () => {
      const { h, admin } = await world(true);
      await evidenceWith(admin, PLAIN, 'firewall.txt');
      const scanner = scripted(() => Promise.reject(new Error('the scanner broke')));
      const { recheck, lines } = recheckOn(h, scanner, { installed: true, hourOf: () => 2 });

      await recheck.round();
      expect(scanner.calls).toHaveLength(1);
      expect(await storedLastPass(h)).toBeNull();
      expect(lines.some((line) => line.level === 'warn' && line.message.includes('failed'))).toBe(
        true,
      );
      h.clock.advance(RECHECK_ROUND_EVERY_MS);
      await recheck.round();
      expect(scanner.calls).toHaveLength(1);

      h.clock.advance(DAY_MS);
      scanner.answer(() => ({ kind: 'clean' }));
      await recheck.round();
      expect(scanner.calls).toHaveLength(2);
      expect(await storedLastPass(h)).toMatchObject({ clean: 1, by: null });
    });

    it('rounds run every 10 minutes on an unref’d timer, only installed', async () => {
      const { h, admin } = await world();
      await evidenceWith(admin, PLAIN, 'firewall.txt');
      const every = vi.spyOn(globalThis, 'setInterval');

      // Not installed: no timer, and a round at 2 with no pass ever runs nothing.
      const scanner = scripted();
      const local = recheckOn(h, scanner, { installed: false, hourOf: () => 2 });
      local.recheck.start();
      expect(every).not.toHaveBeenCalled();
      await local.recheck.round();
      expect(scanner.calls).toHaveLength(0);
      expect(await storedLastPass(h)).toBeNull();
      await local.recheck.stop();

      // Installed: one 10-minute timer that keeps no process alive, cleared by stop.
      const installed = recheckOn(h, scanner, { installed: true, hourOf: () => 2 });
      installed.recheck.start();
      installed.recheck.start();
      expect(every).toHaveBeenCalledTimes(1);
      expect(every.mock.calls[0]?.[1]).toBe(RECHECK_ROUND_EVERY_MS);
      const timer = every.mock.results[0]?.value as NodeJS.Timeout;
      expect(timer.hasRef()).toBe(false);
      const clear = vi.spyOn(globalThis, 'clearInterval');
      await installed.recheck.stop();
      expect(clear).toHaveBeenCalledWith(timer);
      // Stopped: rounds run nothing.
      await installed.recheck.round();
      expect(scanner.calls).toHaveLength(0);
    });
  });

  it('a pass holds no write lock', async () => {
    const { h, admin } = await world();
    await evidenceWith(admin, PLAIN, 'firewall.txt');
    let release!: (result: ScanResult) => void;
    const held = new Promise<ScanResult>((resolve) => {
      release = resolve;
    });
    const scanner = scripted(() => held);
    const { recheck } = recheckOn(h, scanner);

    const pass = recheck.runNow(admin.user?.id ?? '');
    await vi.waitFor(() => {
      expect(scanner.calls).toHaveLength(1);
    });
    expect((await recheck.state()).running).toBe(true);

    // While the antivirus holds the pass, an upload of another file and a setting still answer.
    const other = await evidenceWith(admin, PDF, 'access policy.pdf');
    expect(other).toBeTruthy();
    const helper = await admin.put('/api/ops/helper', {
      name: 'Pat',
      phone: '555-0100',
      email: null,
    });
    expect(helper.statusCode, helper.body).toBe(200);

    release({ kind: 'clean' });
    expect(await pass).toMatchObject({ checked: 1, clean: 1 });
  });

  it('stop ends a pass after the file in hand and records no pass, waiting only so long', async () => {
    const { h, admin } = await world();
    await evidenceWith(admin, PLAIN, 'firewall.txt');
    await policyWith(admin, PDF, 'access policy.pdf');
    let release!: (result: ScanResult) => void;
    const held = new Promise<ScanResult>((resolve) => {
      release = resolve;
    });
    const scanner = scripted(() => held);
    const { recheck } = recheckOn(h, scanner, { stopWaitMs: 50 });

    const pass = recheck.runNow(admin.user?.id ?? '');
    await vi.waitFor(() => {
      expect(scanner.calls).toHaveLength(1);
    });
    // The scan never returns before stop gives up waiting.
    await recheck.stop();
    release({ kind: 'clean' });
    expect(await pass).toBeNull();
    expect(scanner.calls).toHaveLength(1);
    expect(await storedLastPass(h)).toBeNull();
    // Stopped: "Check all files now" starts nothing.
    expect(await recheck.runNow(admin.user?.id ?? '')).toBeNull();
    expect(scanner.calls).toHaveLength(1);
  });
});
