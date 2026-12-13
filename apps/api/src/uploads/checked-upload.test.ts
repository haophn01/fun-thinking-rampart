import { createHash } from 'node:crypto';
import { asc, eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CUI_FILES_URL,
  FILE_SCAN_NOT_CHECKED,
  THREAT_REFUSED_TEXT,
  UNCHECKED_REFUSED_TEXT,
  auditVerifyResponseSchema,
  errorEnvelopeSchema,
  evidenceItemResponseSchema,
  evidenceListSchema,
  fileScanViewSchema,
  fileVersionSchema,
  policyListSchema,
  policyResponseSchema,
  type FileVersion,
} from '../contract';
import { writeTx } from '../db';
import {
  auditEvent,
  evidenceVersion,
  fileScan,
  opsSettings,
  policyVersion,
  refusedUpload,
} from '../db/tables';
import { writeOpsSetting } from '../ops/settings';
import { createHarness, type Client, type Harness } from '../testing/harness';
import { suiteTempDir } from '../testing/temp-dir';
import type { AntivirusFacts, ScanResult } from './scan';
import { recordScan } from './scan-store';
import { fakeExe, samplePdf } from './testing/samples';

// The upload path with the virus check (sprint scan, U1): every upload to evidence, a policy or a
// CUI evidence item is asked of the PC's antivirus (here the harness's fake scanner) after the
// old checks and before anything is stored, with no write lock held while it answers.

const tempDir = suiteTempDir();

const harnesses: Harness[] = [];
afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.close();
});

const NORTON: AntivirusFacts = {
  products: [{ name: 'Norton 360', on: true }],
  productsError: null,
  defender: { active: false, sampleConsent: null, error: null },
  checkedAt: '2026-12-12T00:00:00.000Z',
};

/** Windows read for certain: the one antivirus listed is off, and Defender isn't active. */
const NONE_ON: AntivirusFacts = {
  products: [{ name: 'Norton 360', on: false }],
  productsError: null,
  defender: { active: false, sampleConsent: 0, error: null },
  checkedAt: '2026-12-12T00:00:00.000Z',
};

const MALWARE: ScanResult = { kind: 'threat', threat: 'Malware found' };
const NOT_WINDOWS: ScanResult = { kind: 'unavailable', reason: 'not Windows' };

const text = (value: string) => new TextEncoder().encode(value);
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const errorOf = (body: string) => errorEnvelopeSchema.parse(JSON.parse(body)).error;
/** An audit event's `after`, as stored. */
const afterOf = (event: { after: string | null } | undefined) =>
  JSON.parse(event?.after ?? 'null') as Record<string, unknown> | null;

/** One upload route: where an item lives, and how its stored versions are read back. */
interface Place {
  name: 'evidence' | 'policy' | 'CUI evidence';
  place: 'evidence' | 'policy';
  entityType: 'evidence_item' | 'policy';
  /** Only an installed Rampart can turn CUI files on. */
  installed: boolean;
  create(admin: Client): Promise<string>;
  url(id: string): string;
  list(admin: Client, id: string): Promise<FileVersion[]>;
  rows(h: Harness, id: string): Promise<{ version: number; sha256: string | null }[]>;
}

async function evidenceOf(admin: Client, containsCui: boolean): Promise<string> {
  const response = await admin.post('/api/evidence', {
    title: containsCui ? 'Bracket drawing' : 'Firewall rules',
    description: null,
    containsCui,
  });
  expect(response.statusCode, response.body).toBe(201);
  return evidenceItemResponseSchema.parse(response.json()).item.id;
}

async function evidenceFiles(admin: Client, id: string): Promise<FileVersion[]> {
  const response = await admin.get('/api/evidence');
  expect(response.statusCode, response.body).toBe(200);
  const item = evidenceListSchema.parse(response.json()).items.find((one) => one.id === id);
  return (item?.versions ?? []).flatMap((version) => (version.kind === 'file' ? [version] : []));
}

function evidenceRows(h: Harness, id: string) {
  return h.db
    .select({ version: evidenceVersion.version, sha256: evidenceVersion.sha256 })
    .from(evidenceVersion)
    .where(eq(evidenceVersion.evidenceId, id))
    .orderBy(asc(evidenceVersion.version));
}

const EVIDENCE: Place = {
  name: 'evidence',
  place: 'evidence',
  entityType: 'evidence_item',
  installed: false,
  create: (admin) => evidenceOf(admin, false),
  url: (id) => `/api/evidence/${id}/versions`,
  list: evidenceFiles,
  rows: evidenceRows,
};

const POLICY: Place = {
  name: 'policy',
  place: 'policy',
  entityType: 'policy',
  installed: false,
  async create(admin) {
    const response = await admin.post('/api/policies', { title: 'Access', description: null });
    expect(response.statusCode, response.body).toBe(201);
    return policyResponseSchema.parse(response.json()).item.id;
  },
  url: (id) => `/api/policies/${id}/versions`,
  async list(admin, id) {
    const response = await admin.get('/api/policies');
    expect(response.statusCode, response.body).toBe(200);
    return (
      policyListSchema.parse(response.json()).items.find((one) => one.id === id)?.versions ?? []
    );
  },
  rows: (h, id) =>
    h.db
      .select({ version: policyVersion.version, sha256: policyVersion.sha256 })
      .from(policyVersion)
      .where(eq(policyVersion.policyId, id))
      .orderBy(asc(policyVersion.version)),
};

const CUI_EVIDENCE: Place = {
  ...EVIDENCE,
  name: 'CUI evidence',
  installed: true,
  async create(admin) {
    const on = await admin.put(CUI_FILES_URL, { on: true, understood: true });
    expect(on.statusCode, on.body).toBe(200);
    return evidenceOf(admin, true);
  },
};

const PLACES = [EVIDENCE, POLICY, CUI_EVIDENCE];

async function world(installed = false): Promise<{ h: Harness; admin: Client }> {
  const env: Record<string, string> = installed
    ? { INSTALLED: 'true', RAMPART_DATA_DIR: tempDir('u1') }
    : {};
  const h = await createHarness({ env });
  harnesses.push(h);
  return { h, admin: await h.setupAdmin() };
}

async function eventsOf(h: Harness, action: string) {
  return h.db
    .select()
    .from(auditEvent)
    .where(eq(auditEvent.action, action))
    .orderBy(asc(auditEvent.id));
}

async function verified(admin: Client): Promise<boolean> {
  const response = await admin.get('/api/audit/verify');
  expect(response.statusCode, response.body).toBe(200);
  return auditVerifyResponseSchema.parse(response.json()).ok;
}

/** Turns "refuse uploads no antivirus checked" on or off, as V1's route will. */
async function refuseUnchecked(h: Harness, admin: Client, on: boolean): Promise<void> {
  const by = admin.user?.id ?? '';
  await writeTx(h.db, async (tx) => {
    await writeOpsSetting(
      tx,
      'virusCheck',
      { refuseUnavailable: on, changedAt: h.clock.now().toISOString(), changedBy: by },
      'ops.virus_check_changed',
      { actorUserId: by, at: h.clock.now(), requestId: 'test', log: { warn: () => undefined } },
    );
  });
}

async function scanRow(h: Harness, hash: string) {
  const [row] = await h.db.select().from(fileScan).where(eq(fileScan.sha256, hash));
  return row;
}

describe('the upload path asks the antivirus', () => {
  it('a threat is refused on every upload route', async () => {
    for (const place of PLACES) {
      const { h, admin } = await world(place.installed);
      h.antivirus.set(NORTON);
      const id = await place.create(admin);
      const bytes = text(`Quarterly firewall review for the ${place.name} item.\n`);
      const hash = sha256(bytes);
      const auditBefore = (await h.db.select().from(auditEvent)).length;

      h.scanner.next(MALWARE);
      const response = await admin.upload(place.url(id), bytes, 'review.txt');

      expect(response.statusCode, `${place.name}: ${response.body}`).toBe(422);
      const error = errorOf(response.body);
      expect(error.code).toBe('upload_threat_found');
      expect(error.message).toBe(THREAT_REFUSED_TEXT('review.txt'));
      expect(error.details).toEqual({ threat: 'Malware found', sha256: hash });
      // The antivirus was asked about the plaintext, by the file's bare name.
      expect(h.scanner.calls).toHaveLength(1);
      expect(h.scanner.calls[0]?.contentName).toBe('review.txt');
      expect(sha256(h.scanner.calls[0]?.bytes ?? new Uint8Array())).toBe(hash);

      // Nothing is stored: no version row, no stored object, no scan record.
      expect(await place.rows(h, id), place.name).toEqual([]);
      expect(h.store.keys(), place.name).toEqual([]);
      expect(await scanRow(h, hash)).toBeUndefined();

      // One refused row and one event, holding the name, fingerprint, size and threat.
      const refused = await h.db.select().from(refusedUpload);
      expect(refused).toHaveLength(1);
      expect(refused[0]).toMatchObject({
        fileName: 'review.txt',
        sha256: hash,
        size: bytes.length,
        threat: 'Malware found',
        antivirus: 'Norton 360',
        place: place.place,
        itemId: id,
        uploadedBy: admin.user?.id,
        uploadedAt: h.clock.now().toISOString(),
        reviewedBy: null,
        reviewedAt: null,
      });
      const events = await eventsOf(h, 'upload.threat_refused');
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        entityType: 'refused_upload',
        entityId: refused[0]?.id,
        actorUserId: admin.user?.id,
        before: null,
      });
      expect(JSON.parse(events[0]?.after ?? 'null')).toEqual({
        fileName: 'review.txt',
        sha256: hash,
        size: bytes.length,
        threat: 'Malware found',
        antivirus: 'Norton 360',
        place: place.place,
        itemId: id,
      });
      // That event is the only write: no version event came with it.
      expect((await h.db.select().from(auditEvent)).length).toBe(auditBefore + 1);
      expect(await verified(admin)).toBe(true);
    }
  });

  it('a clean upload is saved with its scan record', async () => {
    for (const place of PLACES) {
      const { h, admin } = await world(place.installed);
      h.antivirus.set(NORTON);
      const id = await place.create(admin);
      const bytes = samplePdf();
      const hash = sha256(bytes);

      const first = await admin.upload(place.url(id), bytes, 'plan.pdf');
      expect(first.statusCode, `${place.name}: ${first.body}`).toBe(201);
      const checkedAt = h.clock.now().toISOString();
      const [version] = await place.list(admin, id);
      expect(version?.sha256).toBe(hash);
      expect(version?.scan, place.name).toEqual({
        state: 'clean',
        antivirus: 'Norton 360',
        threat: null,
        checkedAt,
      });
      expect(await scanRow(h, hash)).toEqual({
        sha256: hash,
        state: 'clean',
        antivirus: 'Norton 360',
        threat: null,
        checkedAt,
      });
      const added = await eventsOf(h, `${place.place}.version_added`);
      expect(added).toHaveLength(1);
      expect(JSON.parse(added[0]?.after ?? 'null')).toMatchObject({
        version: 1,
        sha256: hash,
        virusCheck: { state: 'clean', antivirus: 'Norton 360' },
      });
      expect(afterOf(added[0])?.virusCheck).not.toHaveProperty('reason');

      // The same bytes and name again: 200, no new version, but asked and recorded again.
      h.clock.advance(60_000);
      h.antivirus.set({ ...NORTON, products: [{ name: 'Windows Security', on: true }] });
      const repeat = await admin.upload(place.url(id), bytes, 'plan.pdf');
      expect(repeat.statusCode, `${place.name}: ${repeat.body}`).toBe(200);
      expect(h.scanner.calls).toHaveLength(2);
      expect(await place.rows(h, id)).toHaveLength(1);
      expect(await scanRow(h, hash)).toMatchObject({
        state: 'clean',
        antivirus: 'Windows Security',
        checkedAt: h.clock.now().toISOString(),
      });
      expect((await place.list(admin, id))[0]?.scan.checkedAt).toBe(h.clock.now().toISOString());
      expect(await eventsOf(h, `${place.place}.version_added`)).toHaveLength(1);
      expect(await verified(admin)).toBe(true);
    }
  });

  it('no answer is saved as not checked, or refused by the setting', async () => {
    for (const place of PLACES) {
      const { h, admin } = await world(place.installed);
      h.scanner.always(NOT_WINDOWS);
      const id = await place.create(admin);
      const bytes = text('Saved while no antivirus answered.\n');
      const hash = sha256(bytes);

      // The setting is off (never set): the file is kept, marked not checked.
      const kept = await admin.upload(place.url(id), bytes, 'kept.txt');
      expect(kept.statusCode, `${place.name}: ${kept.body}`).toBe(201);
      const [version] = await place.list(admin, id);
      expect(version?.scan).toEqual({
        state: 'not_checked',
        antivirus: null,
        threat: null,
        checkedAt: h.clock.now().toISOString(),
      });
      expect(await scanRow(h, hash)).toMatchObject({ state: 'not_checked', threat: null });
      const [added] = await eventsOf(h, `${place.place}.version_added`);
      expect(afterOf(added)?.virusCheck).toEqual({
        state: 'not_checked',
        antivirus: null,
        reason: 'not Windows',
      });

      // Turned on: refused with 409, nothing stored, and the refusal is in the audit log.
      await refuseUnchecked(h, admin, true);
      const other = text('Refused while no antivirus answered.\n');
      const keysBefore = h.store.keys();
      const refused = await admin.upload(place.url(id), other, 'refused.txt');
      expect(refused.statusCode, `${place.name}: ${refused.body}`).toBe(409);
      const error = errorOf(refused.body);
      expect(error.code).toBe('upload_not_checked');
      expect(error.message).toBe(UNCHECKED_REFUSED_TEXT);
      expect(await place.rows(h, id)).toHaveLength(1);
      expect(h.store.keys()).toEqual(keysBefore);
      expect(await scanRow(h, sha256(other))).toBeUndefined();
      expect(await h.db.select().from(refusedUpload)).toEqual([]);
      const events = await eventsOf(h, 'upload.unchecked_refused');
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        entityType: place.entityType,
        entityId: id,
        actorUserId: admin.user?.id,
      });
      expect(JSON.parse(events[0]?.after ?? 'null')).toEqual({
        fileName: 'refused.txt',
        sha256: sha256(other),
        reason: 'not Windows',
      });

      // A repeat of the stored bytes is asked too, so it is refused the same way.
      const repeat = await admin.upload(place.url(id), bytes, 'kept.txt');
      expect(repeat.statusCode, repeat.body).toBe(409);
      expect(await eventsOf(h, 'upload.unchecked_refused')).toHaveLength(2);

      // Off again: kept again.
      await refuseUnchecked(h, admin, false);
      const after = await admin.upload(place.url(id), other, 'refused.txt');
      expect(after.statusCode, after.body).toBe(201);
      expect(await verified(admin)).toBe(true);
    }
  });

  it("a clean answer with no antivirus on isn't trusted", async () => {
    const { h, admin } = await world();
    h.antivirus.set(NONE_ON);
    const id = await EVIDENCE.create(admin);
    const bytes = text('Checked by nothing that is on.\n');

    const response = await admin.upload(EVIDENCE.url(id), bytes, 'notes.txt');
    expect(response.statusCode, response.body).toBe(201);
    const [version] = await EVIDENCE.list(admin, id);
    expect(version?.scan.state).toBe('not_checked');
    expect(await scanRow(h, sha256(bytes))).toMatchObject({ state: 'not_checked' });
    const [added] = await eventsOf(h, 'evidence.version_added');
    expect(afterOf(added)?.virusCheck).toEqual({
      state: 'not_checked',
      antivirus: 'Norton 360',
      reason: 'Windows reports no antivirus turned on',
    });

    // With refusing on, the same answer refuses the upload.
    await refuseUnchecked(h, admin, true);
    const refused = await admin.upload(EVIDENCE.url(id), text('Another.\n'), 'other.txt');
    expect(refused.statusCode, refused.body).toBe(409);
    const [event] = await eventsOf(h, 'upload.unchecked_refused');
    expect(JSON.parse(event?.after ?? 'null')).toMatchObject({
      reason: 'Windows reports no antivirus turned on',
    });

    // Facts that aren't certain (nothing read) never count as none on: clean is trusted.
    await refuseUnchecked(h, admin, false);
    h.antivirus.set({ ...NONE_ON, productsError: 'not read' });
    const unknown = await admin.upload(EVIDENCE.url(id), text('Unknown facts.\n'), 'u.txt');
    expect(unknown.statusCode, unknown.body).toBe(201);
    expect((await EVIDENCE.list(admin, id))[0]?.scan.state).toBe('clean');
  });

  it('the old checks come first', async () => {
    for (const place of PLACES) {
      const { h, admin } = await world(place.installed);
      const id = await place.create(admin);
      const refusals: [string, Promise<{ statusCode: number; body: string }>, number, string][] = [
        [
          'renamed program',
          admin.upload(place.url(id), fakeExe(), 'report.pdf'),
          415,
          'file_refused',
        ],
        [
          'empty file',
          admin.upload(place.url(id), new Uint8Array(), 'empty.txt'),
          400,
          'validation_failed',
        ],
        [
          'program type',
          admin.upload(place.url(id), fakeExe(), 'tool.exe'),
          415,
          'unsupported_file_type',
        ],
        ['no name', admin.upload(place.url(id), text('x'), null), 400, 'validation_failed'],
        [
          'missing CSRF token',
          admin.upload(place.url(id), text('no token\n'), 'a.txt', {
            headers: { 'x-csrf-token': null },
          }),
          403,
          'csrf_failed',
        ],
        [
          'unknown item',
          admin.upload(place.url('00000000-0000-4000-8000-000000000000'), text('x\n'), 'a.txt'),
          404,
          'not_found',
        ],
        [
          'signed out',
          h.client().upload(place.url(id), text('x\n'), 'a.txt'),
          401,
          'unauthenticated',
        ],
      ];
      for (const [label, pending, status, code] of refusals) {
        const response = await pending;
        expect(response.statusCode, `${place.name} ${label}: ${response.body}`).toBe(status);
        expect(errorOf(response.body).code, `${place.name} ${label}`).toBe(code);
      }
      expect(h.scanner.calls, place.name).toEqual([]);
      expect(await h.db.select().from(refusedUpload)).toEqual([]);
    }

    // A CUI item while CUI files are off is refused before the scan, too.
    const { h, admin } = await world();
    const cui = await evidenceOf(admin, true);
    const off = await admin.upload(EVIDENCE.url(cui), text('x\n'), 'a.txt');
    expect(off.statusCode, off.body).toBe(409);
    expect(errorOf(off.body).code).toBe('cui_file_refused');
    expect(h.scanner.calls).toEqual([]);
  });

  it('a scan holds no write lock', async () => {
    for (const place of PLACES) {
      const { h, admin } = await world(place.installed);
      const id = await place.create(admin);
      const release = h.scanner.hang();
      const pending = admin.upload(place.url(id), text('Held by a slow antivirus.\n'), 'slow.txt');
      for (let tries = 0; h.scanner.calls.length === 0 && tries < 200; tries += 1) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(h.scanner.calls, place.name).toHaveLength(1);

      const started = performance.now();
      const write = await admin.patch('/api/assessment/requirements/AC.L2-3.1.1', {
        implementationStatement: `Written while the ${place.name} scan waits.`,
      });
      expect(write.statusCode, write.body).toBe(200);
      expect(performance.now() - started, place.name).toBeLessThan(2000);

      release();
      expect((await pending).statusCode).toBe(201);
    }
  });

  it('versions show their scan', async () => {
    const { h, admin } = await world();
    const id = await EVIDENCE.create(admin);
    // A file stored before the virus check: no scan record.
    await h.seedFileVersion({ evidenceItemId: id, bytes: text('old file\n'), fileName: 'old.txt' });
    const [version] = await EVIDENCE.list(admin, id);
    expect(version?.scan).toEqual(FILE_SCAN_NOT_CHECKED);

    // A threat record shows its threat.
    const hash = sha256(text('old file\n'));
    await writeTx(h.db, async (tx) => {
      await recordScan(tx, {
        sha256: hash,
        state: 'threat',
        antivirus: 'Norton 360',
        threat: 'Malware found',
        at: h.clock.now(),
      });
    });
    expect((await EVIDENCE.list(admin, id))[0]?.scan).toEqual({
      state: 'threat',
      antivirus: 'Norton 360',
      threat: 'Malware found',
      checkedAt: h.clock.now().toISOString(),
    });
  });
});

describe('the scan view in the contract', () => {
  const base = {
    version: 1,
    fileName: 'a.txt',
    size: 1,
    sha256: 'a'.repeat(64),
    createdAt: '2026-12-12T00:00:00.000Z',
    createdBy: { id: 'u', displayName: 'U' },
  };

  it('a version without a scan reads as not checked', () => {
    expect(fileVersionSchema.parse(base).scan).toEqual(FILE_SCAN_NOT_CHECKED);
  });

  it("a version's scan follows fileScanViewSchema", () => {
    const at = '2026-12-12T00:00:00.000Z';
    const cases: unknown[] = [
      FILE_SCAN_NOT_CHECKED,
      { state: 'not_checked', antivirus: 'Norton 360', threat: null, checkedAt: at },
      { state: 'clean', antivirus: 'Norton 360', threat: null, checkedAt: at },
      { state: 'clean', antivirus: null, threat: null, checkedAt: at },
      { state: 'threat', antivirus: null, threat: 'Malware found', checkedAt: at },
      { state: 'threat', antivirus: null, threat: null, checkedAt: at },
      { state: 'clean', antivirus: null, threat: 'Malware found', checkedAt: at },
      { state: 'clean', antivirus: null, threat: null, checkedAt: null },
      { state: 'threat', antivirus: null, threat: 'x', checkedAt: null },
      { state: 'clean', antivirus: '', threat: null, checkedAt: at },
      { state: 'clean', antivirus: 'n'.repeat(501), threat: null, checkedAt: at },
      { state: 'threat', antivirus: null, threat: 't'.repeat(201), checkedAt: at },
      { state: 'blocked', antivirus: null, threat: null, checkedAt: at },
    ];
    for (const scan of cases) {
      expect(fileVersionSchema.safeParse({ ...base, scan }).success, JSON.stringify(scan)).toBe(
        fileScanViewSchema.safeParse(scan).success,
      );
    }
  });
});

describe('edges of the upload check', () => {
  it('a long threat or antivirus name is cut to what the contract holds', async () => {
    const { h, admin } = await world();
    const long = Array.from({ length: 60 }, (_, i) => ({
      name: `Antivirus ${String(i)}`,
      on: true,
    }));
    h.antivirus.set({ ...NORTON, products: long });
    const id = await EVIDENCE.create(admin);

    h.scanner.next({ kind: 'threat', threat: 'T'.repeat(300) });
    const refused = await admin.upload(EVIDENCE.url(id), text('one\n'), 'one.txt');
    expect(refused.statusCode, refused.body).toBe(422);
    const [row] = await h.db.select().from(refusedUpload);
    expect(row?.threat).toHaveLength(200);
    expect(row?.antivirus).toHaveLength(500);
    expect(errorOf(refused.body).details).toMatchObject({ threat: 'T'.repeat(200) });

    const saved = await admin.upload(EVIDENCE.url(id), text('two\n'), 'two.txt');
    expect(saved.statusCode, saved.body).toBe(201);
    expect((await EVIDENCE.list(admin, id))[0]?.scan.antivirus).toHaveLength(500);
  });

  it('a threat in bytes already stored blocks the stored copy', async () => {
    const { h, admin } = await world();
    h.antivirus.set(NORTON);
    const id = await EVIDENCE.create(admin);
    const policyId = await POLICY.create(admin);
    const bytes = text('Stored clean, found later.\n');
    const hash = sha256(bytes);
    expect((await admin.upload(EVIDENCE.url(id), bytes, 'a.txt')).statusCode).toBe(201);

    // The same bytes, uploaded to a policy: the antivirus now finds a threat.
    h.clock.advance(1000);
    h.scanner.next(MALWARE);
    const refused = await admin.upload(POLICY.url(policyId), bytes, 'a.txt');
    expect(refused.statusCode, refused.body).toBe(422);
    expect(await scanRow(h, hash)).toMatchObject({ state: 'threat', threat: 'Malware found' });
    const found = await eventsOf(h, 'file.threat_found');
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ entityType: 'stored_file', entityId: hash });
    // The same shapes as the re-check records (R1): before is the file's earlier scan state.
    expect(JSON.parse(found[0]?.before ?? 'null')).toEqual({ state: 'clean' });
    const foundAfter = JSON.parse(found[0]?.after ?? 'null') as Record<string, unknown>;
    expect(Object.keys(foundAfter).sort()).toEqual(['antivirus', 'state', 'threat', 'uses']);
    expect(foundAfter).toMatchObject({
      state: 'threat',
      threat: 'Malware found',
      antivirus: 'Norton 360',
      uses: [{ place: 'evidence', itemId: id, version: 1, fileName: 'a.txt' }],
    });
    const download = await admin.get(`/api/evidence/${id}/versions/1/file`);
    expect(errorOf(download.body).code).toBe('file_threat_blocked');

    // Asked again with the same answer: refused again, but no second "found" event.
    h.scanner.next(MALWARE);
    expect((await admin.upload(POLICY.url(policyId), bytes, 'a.txt')).statusCode).toBe(422);
    expect(await eventsOf(h, 'file.threat_found')).toHaveLength(1);

    // Bytes never stored leave no scan record behind.
    h.scanner.next(MALWARE);
    const fresh = text('Never stored.\n');
    expect((await admin.upload(POLICY.url(policyId), fresh, 'b.txt')).statusCode).toBe(422);
    expect(await scanRow(h, sha256(fresh))).toBeUndefined();

    // Clean on a later upload clears the block, and says so.
    h.clock.advance(1000);
    const cleared = await admin.upload(POLICY.url(policyId), bytes, 'a.txt');
    expect(cleared.statusCode, cleared.body).toBe(201);
    expect(await scanRow(h, hash)).toMatchObject({ state: 'clean', threat: null });
    const events = await eventsOf(h, 'file.threat_cleared');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ entityType: 'stored_file', entityId: hash });
    expect(JSON.parse(events[0]?.before ?? 'null')).toEqual({
      state: 'threat',
      threat: 'Malware found',
      antivirus: 'Norton 360',
    });
    expect(JSON.parse(events[0]?.after ?? 'null')).toEqual({
      state: 'clean',
      antivirus: 'Norton 360',
    });
    expect((await admin.get(`/api/evidence/${id}/versions/1/file`)).statusCode).toBe(200);
    expect(await verified(admin)).toBe(true);
  });

  it('not checked never hides an earlier answer', async () => {
    const { h, admin } = await world();
    h.antivirus.set(NORTON);
    const id = await EVIDENCE.create(admin);
    const bytes = text('Clean first.\n');
    expect((await admin.upload(EVIDENCE.url(id), bytes, 'a.txt')).statusCode).toBe(201);
    const cleanAt = h.clock.now().toISOString();

    h.clock.advance(1000);
    h.scanner.next(NOT_WINDOWS);
    const repeat = await admin.upload(EVIDENCE.url(id), bytes, 'b.txt');
    expect(repeat.statusCode, repeat.body).toBe(201);
    // The version event says what this upload's check answered; the file keeps its clean answer.
    const added = await eventsOf(h, 'evidence.version_added');
    expect(afterOf(added[1])?.virusCheck).toMatchObject({
      state: 'not_checked',
      reason: 'not Windows',
    });
    const versions = await EVIDENCE.list(admin, id);
    expect(versions.map((version) => version.scan)).toEqual([
      { state: 'clean', antivirus: 'Norton 360', threat: null, checkedAt: cleanAt },
      { state: 'clean', antivirus: 'Norton 360', threat: null, checkedAt: cleanAt },
    ]);
  });

  it('an unreadable setting is off', async () => {
    const { h, admin } = await world();
    h.scanner.always(NOT_WINDOWS);
    const id = await EVIDENCE.create(admin);
    await refuseUnchecked(h, admin, true);
    await writeTx(h.db, async (tx) => {
      await tx
        .update(opsSettings)
        .set({ value: '{"refuseUnavailable":"yes"}' })
        .where(eq(opsSettings.key, 'virusCheck'));
    });
    const response = await admin.upload(EVIDENCE.url(id), text('kept\n'), 'k.txt');
    expect(response.statusCode, response.body).toBe(201);
    expect((await EVIDENCE.list(admin, id))[0]?.scan.state).toBe('not_checked');
  });
});
