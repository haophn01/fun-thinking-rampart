import { randomUUID } from 'node:crypto';
import { asc, eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { writeTx } from '../db';
import {
  assessment,
  evidenceItem,
  evidenceVersion,
  fileScan,
  policy,
  policyVersion,
  refusedUpload,
  user,
} from '../db/tables';
import { describePg } from '../testing/pg/env';
import { createHarnessDb, type HarnessDb } from '../testing/pg/harness-db';
import {
  SCAN_STATES,
  insertRefused,
  listRefused,
  markReviewed,
  recordScan,
  scanStates,
  storedFiles,
  threatFiles,
  type RefusedUploadInput,
  type ScanRecordInput,
} from './scan-store';

// The virus check store on Postgres (migration 0005): a scan record keeps the antivirus's last
// real answer for each file, refused uploads are listed newest first and reviewed once, and the
// stored files are listed once each, with every place they are used.

const open: HarnessDb[] = [];
afterEach(async () => {
  for (const h of open.splice(0)) await h.close();
});

const T0 = new Date('2026-12-12T09:00:00.000Z');
const at = (ms: number) => new Date(T0.getTime() + ms);
const MINUTE = 60_000;

const SHA_A = 'a'.repeat(64);
const SHA_B = 'b'.repeat(64);
const SHA_C = 'c'.repeat(64);
const SHA_D = 'd'.repeat(64);

/** A migrated, empty database with users u1 and u2 and the assessment a1. */
async function seeded(): Promise<HarnessDb> {
  const h = await createHarnessDb();
  open.push(h);
  const now = T0.toISOString();
  await h.db.insert(user).values(
    [
      ['u1', 'Ada Admin'],
      ['u2', 'Ben Builder'],
    ].map(([id = '', displayName = '']) => ({
      id,
      email: `${id}@example.com`,
      displayName,
      role: 'admin' as const,
      passwordHash: 'not-a-hash',
      createdAt: now,
      updatedAt: now,
    })),
  );
  await h.db.insert(assessment).values({ id: 'a1', catalogVersion: 'nist-800-171-r2@1.0.0' });
  return h;
}

async function addEvidence(h: HarnessDb, id: string, title: string, cui = false): Promise<void> {
  const now = T0.toISOString();
  await h.db.insert(evidenceItem).values({
    id,
    assessmentId: 'a1',
    title,
    containsCui: cui,
    createdBy: 'u1',
    createdAt: now,
    updatedBy: 'u1',
    updatedAt: now,
  });
}

async function addPolicy(h: HarnessDb, id: string, title: string): Promise<void> {
  const now = T0.toISOString();
  await h.db.insert(policy).values({
    id,
    assessmentId: 'a1',
    title,
    createdBy: 'u1',
    createdAt: now,
    updatedBy: 'u1',
    updatedAt: now,
  });
}

interface FileRow {
  version: number;
  fileName: string;
  sha256: string;
  storageKey?: string;
}

async function addEvidenceFile(h: HarnessDb, itemId: string, file: FileRow, cui = false) {
  await h.db.insert(evidenceVersion).values({
    evidenceId: itemId,
    version: file.version,
    containsCui: cui,
    fileName: file.fileName,
    size: 10,
    sha256: file.sha256,
    storageKey: file.storageKey ?? file.sha256,
    createdBy: 'u1',
    createdAt: T0.toISOString(),
  });
}

async function addCuiReference(h: HarnessDb, itemId: string, version: number) {
  await h.db.insert(evidenceVersion).values({
    evidenceId: itemId,
    version,
    containsCui: true,
    referenceLocation: 'Safe 3, drawer 2',
    createdBy: 'u1',
    createdAt: T0.toISOString(),
  });
}

async function addPolicyFile(h: HarnessDb, policyId: string, file: FileRow) {
  await h.db.insert(policyVersion).values({
    policyId,
    version: file.version,
    fileName: file.fileName,
    size: 10,
    sha256: file.sha256,
    storageKey: file.storageKey ?? file.sha256,
    createdBy: 'u1',
    createdAt: T0.toISOString(),
  });
}

function record(h: HarnessDb, input: ScanRecordInput) {
  return writeTx(h.db, (tx) => recordScan(tx, input));
}

const clean = (sha256: string, when: Date, antivirus: string | null = 'Norton 360') =>
  ({ sha256, state: 'clean', antivirus, threat: null, at: when }) as const;
const notChecked = (sha256: string, when: Date) =>
  ({ sha256, state: 'not_checked', antivirus: null, threat: null, at: when }) as const;
const threat = (sha256: string, when: Date, name = 'Malware found') =>
  ({ sha256, state: 'threat', antivirus: 'Windows Security', threat: name, at: when }) as const;

async function rowOf(h: HarnessDb, sha256: string) {
  const [row] = await h.db.select().from(fileScan).where(eq(fileScan.sha256, sha256));
  return row;
}

describePg('the virus check store', () => {
  describe("a scan record keeps the antivirus's last real answer", () => {
    it('a first answer of each state is stored, and there was none before', async () => {
      const h = await seeded();
      expect(SCAN_STATES).toEqual(['clean', 'not_checked', 'threat']);
      expect(await record(h, clean(SHA_A, at(0)))).toBeNull();
      expect(await record(h, notChecked(SHA_B, at(0)))).toBeNull();
      expect(await record(h, threat(SHA_C, at(0)))).toBeNull();
      expect(await rowOf(h, SHA_A)).toEqual({
        sha256: SHA_A,
        state: 'clean',
        antivirus: 'Norton 360',
        threat: null,
        checkedAt: T0.toISOString(),
      });
      expect(await rowOf(h, SHA_B)).toEqual({
        sha256: SHA_B,
        state: 'not_checked',
        antivirus: null,
        threat: null,
        checkedAt: T0.toISOString(),
      });
      expect((await rowOf(h, SHA_C))?.threat).toBe('Malware found');
    });

    it('not_checked never replaces clean or threat, and leaves the row as it was', async () => {
      const h = await seeded();
      await record(h, clean(SHA_A, at(0)));
      await record(h, threat(SHA_B, at(0)));
      const cleanBefore = await rowOf(h, SHA_A);
      const threatBefore = await rowOf(h, SHA_B);

      expect(await record(h, notChecked(SHA_A, at(MINUTE)))).toBe('clean');
      expect(await record(h, notChecked(SHA_B, at(MINUTE)))).toBe('threat');
      // The answer, the antivirus, the threat and the time are all the last real answer's.
      expect(await rowOf(h, SHA_A)).toEqual(cleanBefore);
      expect(await rowOf(h, SHA_B)).toEqual(threatBefore);
      // Again: still the same.
      expect(await record(h, notChecked(SHA_A, at(2 * MINUTE)))).toBe('clean');
      expect(await rowOf(h, SHA_A)).toEqual(cleanBefore);
    });

    it('not_checked over not_checked moves its time on', async () => {
      const h = await seeded();
      await record(h, notChecked(SHA_A, at(0)));
      expect(await record(h, notChecked(SHA_A, at(MINUTE)))).toBe('not_checked');
      expect((await rowOf(h, SHA_A))?.checkedAt).toBe(at(MINUTE).toISOString());
    });

    it('clean and threat replace anything, and each write answers the state before', async () => {
      const h = await seeded();
      // not_checked → clean → threat → threat (a new name) → clean → not_checked (kept) → threat
      await record(h, notChecked(SHA_A, at(0)));
      expect(await record(h, clean(SHA_A, at(1)))).toBe('not_checked');
      expect(await rowOf(h, SHA_A)).toMatchObject({ state: 'clean', antivirus: 'Norton 360' });

      expect(await record(h, threat(SHA_A, at(2)))).toBe('clean');
      expect(await rowOf(h, SHA_A)).toEqual({
        sha256: SHA_A,
        state: 'threat',
        antivirus: 'Windows Security',
        threat: 'Malware found',
        checkedAt: at(2).toISOString(),
      });

      expect(await record(h, threat(SHA_A, at(3), "Blocked by your antivirus's policy"))).toBe(
        'threat',
      );
      expect((await rowOf(h, SHA_A))?.threat).toBe("Blocked by your antivirus's policy");

      expect(await record(h, clean(SHA_A, at(4), null))).toBe('threat');
      // A clean answer clears the threat, and an antivirus with no name is stored as null.
      expect(await rowOf(h, SHA_A)).toEqual({
        sha256: SHA_A,
        state: 'clean',
        antivirus: null,
        threat: null,
        checkedAt: at(4).toISOString(),
      });

      expect(await record(h, notChecked(SHA_A, at(5)))).toBe('clean');
      expect(await record(h, threat(SHA_A, at(6)))).toBe('clean');
      expect(await record(h, clean(SHA_A, at(7)))).toBe('threat');
      // One row per file, ever.
      expect(await h.db.select().from(fileScan)).toHaveLength(1);
    });

    it('a record the table refuses writes nothing', async () => {
      const h = await seeded();
      const refused = [
        { ...threat(SHA_A, at(0)), threat: null },
        { ...threat(SHA_A, at(0)), threat: '' },
        { ...clean(SHA_A, at(0)), threat: 'Malware found' },
        clean('A'.repeat(64), at(0)),
        clean('a'.repeat(63), at(0)),
      ];
      for (const input of refused) {
        await expect(record(h, input), JSON.stringify(input)).rejects.toThrow();
      }
      expect(await h.db.select().from(fileScan)).toEqual([]);
    });

    it('scanStates reads the records of the files asked for, and only those', async () => {
      const h = await seeded();
      await record(h, clean(SHA_A, at(0)));
      await record(h, threat(SHA_B, at(1)));
      await record(h, notChecked(SHA_C, at(2)));
      expect(await scanStates(h.db, [])).toEqual(new Map());
      const states = await scanStates(h.db, [SHA_A, SHA_B, SHA_D, SHA_A]);
      expect(states).toEqual(
        new Map([
          [
            SHA_A,
            {
              state: 'clean',
              antivirus: 'Norton 360',
              threat: null,
              checkedAt: at(0).toISOString(),
            },
          ],
          [
            SHA_B,
            {
              state: 'threat',
              antivirus: 'Windows Security',
              threat: 'Malware found',
              checkedAt: at(1).toISOString(),
            },
          ],
        ]),
      );
      // A file with no record has no entry: it reads as not checked.
      expect(states.has(SHA_D)).toBe(false);
      expect(states.has(SHA_C)).toBe(false);
    });
  });

  describe('refused uploads', () => {
    const refusal = (change: Partial<RefusedUploadInput> = {}): RefusedUploadInput => ({
      fileName: 'invoice.pdf',
      sha256: SHA_A,
      size: 2048,
      threat: 'Malware found',
      antivirus: 'Norton 360',
      place: 'evidence',
      itemId: 'e1',
      uploadedBy: 'u2',
      uploadedAt: at(0),
      ...change,
    });
    const refuse = (h: HarnessDb, change: Partial<RefusedUploadInput> = {}) =>
      writeTx(h.db, (tx) => insertRefused(tx, refusal(change)));

    it('insertRefused stores the record, never the bytes, and answers it', async () => {
      const h = await seeded();
      await addEvidence(h, 'e1', 'Firewall rules');
      const stored = await refuse(h);
      expect(stored.id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
      expect(stored).toEqual({
        id: stored.id,
        fileName: 'invoice.pdf',
        sha256: SHA_A,
        size: 2048,
        threat: 'Malware found',
        antivirus: 'Norton 360',
        place: 'evidence',
        itemId: 'e1',
        itemTitle: 'Firewall rules',
        uploadedBy: { id: 'u2', displayName: 'Ben Builder' },
        uploadedAt: at(0).toISOString(),
        reviewedBy: null,
        reviewedAt: null,
      });
      // The row holds the record's columns and nothing else: no bytes, no storage key.
      const [row] = await h.db.select().from(refusedUpload);
      expect(Object.keys(row ?? {}).sort()).toEqual(
        [
          'antivirus',
          'fileName',
          'id',
          'itemId',
          'place',
          'reviewedAt',
          'reviewedBy',
          'sha256',
          'size',
          'threat',
          'uploadedAt',
          'uploadedBy',
        ].sort(),
      );
      expect(h.store.keys()).toEqual([]);
    });

    it('the table refuses a record that breaks its rules', async () => {
      const h = await seeded();
      for (const change of [
        { size: 0 },
        { threat: '' },
        { sha256: SHA_A.toUpperCase() },
        { sha256: SHA_A.slice(1) },
        { place: 'ssp' as unknown as 'evidence' },
        { uploadedBy: 'u9' },
      ]) {
        await expect(refuse(h, change), JSON.stringify(change)).rejects.toThrow();
      }
      expect(await h.db.select().from(refusedUpload)).toEqual([]);
    });

    it('listRefused is newest first, then by id, with each item title and person', async () => {
      const h = await seeded();
      expect(await listRefused(h.db)).toEqual([]);
      await addEvidence(h, 'e1', 'Firewall rules');
      await addPolicy(h, 'p1', 'Access control policy');
      const older = await refuse(h, { uploadedAt: at(0) });
      const policyOne = await refuse(h, {
        place: 'policy',
        itemId: 'p1',
        antivirus: null,
        uploadedBy: 'u1',
        uploadedAt: at(MINUTE),
      });
      // Two at the same moment: their ids decide.
      const twinA = await refuse(h, { uploadedAt: at(2 * MINUTE), fileName: 'a.pdf' });
      const twinB = await refuse(h, { uploadedAt: at(2 * MINUTE), fileName: 'b.pdf' });
      // An item that is gone (or never was) has no title.
      const orphan = await refuse(h, { itemId: 'e-gone', uploadedAt: at(-MINUTE) });

      const listed = await listRefused(h.db);
      const twins = [twinA, twinB].sort((x, y) => (x.id < y.id ? -1 : 1));
      expect(listed.map((row) => row.id)).toEqual([
        ...twins.map((row) => row.id),
        policyOne.id,
        older.id,
        orphan.id,
      ]);
      expect(listed[2]).toEqual({
        ...policyOne,
        itemTitle: 'Access control policy',
        uploadedBy: { id: 'u1', displayName: 'Ada Admin' },
        antivirus: null,
      });
      expect(listed.at(-1)?.itemTitle).toBeNull();
    });

    it('markReviewed marks once, answers already the second time and null for an unknown id', async () => {
      const h = await seeded();
      await addEvidence(h, 'e1', 'Firewall rules');
      const stored = await refuse(h);
      const other = await refuse(h, { uploadedAt: at(1) });

      const marked = await writeTx(h.db, (tx) => markReviewed(tx, stored.id, 'u1', at(MINUTE)));
      expect(marked).toEqual({
        ...stored,
        reviewedBy: { id: 'u1', displayName: 'Ada Admin' },
        reviewedAt: at(MINUTE).toISOString(),
      });
      // A second mark, by someone else and later, changes nothing.
      expect(await writeTx(h.db, (tx) => markReviewed(tx, stored.id, 'u2', at(2 * MINUTE)))).toBe(
        'already',
      );
      const [row] = await h.db.select().from(refusedUpload).where(eq(refusedUpload.id, stored.id));
      expect(row).toMatchObject({ reviewedBy: 'u1', reviewedAt: at(MINUTE).toISOString() });
      // Only that one is marked.
      expect((await listRefused(h.db)).find((r) => r.id === other.id)?.reviewedAt).toBeNull();

      // An unknown id, and one that isn't a UUID at all, are null and write nothing.
      for (const id of [randomUUID(), 'not-a-uuid', '', stored.id.toUpperCase().slice(1)]) {
        expect(await writeTx(h.db, (tx) => markReviewed(tx, id, 'u1', at(3 * MINUTE))), id).toBe(
          null,
        );
      }
      expect(
        (await h.db.select().from(refusedUpload).orderBy(asc(refusedUpload.id))).map(
          (r) => r.reviewedAt,
        ),
      ).toEqual(
        [stored, other]
          .sort((x, y) => (x.id < y.id ? -1 : 1))
          .map((r) => (r.id === stored.id ? at(MINUTE).toISOString() : null)),
      );
    });

    it('a review needs both its person and its time', async () => {
      const h = await seeded();
      const stored = await refuse(h);
      await expect(
        h.db
          .update(refusedUpload)
          .set({ reviewedAt: at(MINUTE).toISOString() })
          .where(eq(refusedUpload.id, stored.id)),
      ).rejects.toThrow();
      await expect(
        h.db.update(refusedUpload).set({ reviewedBy: 'u1' }).where(eq(refusedUpload.id, stored.id)),
      ).rejects.toThrow();
    });
  });

  describe('the stored files and the threats', () => {
    it('with nothing stored, both lists are empty', async () => {
      const h = await seeded();
      await addEvidence(h, 'e-cui', 'Drawings', true);
      await addCuiReference(h, 'e-cui', 1);
      await record(h, clean(SHA_A, at(0)));
      expect(await storedFiles(h.db)).toEqual([]);
      expect(await threatFiles(h.db)).toEqual([]);
    });

    it('storedFiles lists each sha256 once with every use; sealed files are marked; references are left out', async () => {
      const h = await seeded();
      await addEvidence(h, 'e2', 'Network diagram');
      await addEvidence(h, 'e1', 'Firewall rules');
      await addEvidence(h, 'e-cui', 'Drawings', true);
      await addPolicy(h, 'p1', 'Access control policy');
      // SHA_A: two versions of e1, one of e2 and a policy. SHA_B: a sealed CUI file only.
      // SHA_C: the same bytes stored plain on e1 and sealed on the CUI item.
      await addEvidenceFile(h, 'e1', { version: 1, fileName: 'rules.pdf', sha256: SHA_A });
      await addEvidenceFile(h, 'e1', { version: 2, fileName: 'rules-v2.pdf', sha256: SHA_A });
      await addEvidenceFile(h, 'e1', { version: 3, fileName: 'notes.txt', sha256: SHA_C });
      await addEvidenceFile(h, 'e2', { version: 1, fileName: 'rules.pdf', sha256: SHA_A });
      await addPolicy(h, 'p2', 'Incident response policy');
      await addPolicyFile(h, 'p2', { version: 1, fileName: 'ir.pdf', sha256: SHA_A });
      await addPolicyFile(h, 'p1', { version: 2, fileName: 'policy-v2.pdf', sha256: SHA_A });
      await addPolicyFile(h, 'p1', { version: 1, fileName: 'policy.pdf', sha256: SHA_A });
      await addCuiReference(h, 'e-cui', 1);
      await addEvidenceFile(
        h,
        'e-cui',
        { version: 2, fileName: 'drawing.pdf', sha256: SHA_B, storageKey: 'f'.repeat(64) },
        true,
      );
      await addEvidenceFile(
        h,
        'e-cui',
        // A sealed key below the plain one: the plain copy is still the one read.
        { version: 3, fileName: 'notes.txt', sha256: SHA_C, storageKey: '0'.repeat(64) },
        true,
      );

      expect(await storedFiles(h.db)).toEqual([
        {
          sha256: SHA_A,
          storageKey: SHA_A,
          sealed: false,
          uses: [
            {
              place: 'evidence',
              itemId: 'e1',
              itemTitle: 'Firewall rules',
              version: 1,
              fileName: 'rules.pdf',
            },
            {
              place: 'evidence',
              itemId: 'e1',
              itemTitle: 'Firewall rules',
              version: 2,
              fileName: 'rules-v2.pdf',
            },
            {
              place: 'evidence',
              itemId: 'e2',
              itemTitle: 'Network diagram',
              version: 1,
              fileName: 'rules.pdf',
            },
            {
              place: 'policy',
              itemId: 'p1',
              itemTitle: 'Access control policy',
              version: 1,
              fileName: 'policy.pdf',
            },
            {
              place: 'policy',
              itemId: 'p1',
              itemTitle: 'Access control policy',
              version: 2,
              fileName: 'policy-v2.pdf',
            },
            {
              place: 'policy',
              itemId: 'p2',
              itemTitle: 'Incident response policy',
              version: 1,
              fileName: 'ir.pdf',
            },
          ],
        },
        {
          sha256: SHA_B,
          storageKey: 'f'.repeat(64),
          sealed: true,
          uses: [
            {
              place: 'evidence',
              itemId: 'e-cui',
              itemTitle: 'Drawings',
              version: 2,
              fileName: 'drawing.pdf',
            },
          ],
        },
        {
          // A plain copy is read where there is one, so no key is needed to open it.
          sha256: SHA_C,
          storageKey: SHA_C,
          sealed: false,
          uses: [
            {
              place: 'evidence',
              itemId: 'e-cui',
              itemTitle: 'Drawings',
              version: 3,
              fileName: 'notes.txt',
            },
            {
              place: 'evidence',
              itemId: 'e1',
              itemTitle: 'Firewall rules',
              version: 3,
              fileName: 'notes.txt',
            },
          ],
        },
      ]);
    });

    it('two sealed copies of one file are listed once, read from the first key', async () => {
      const h = await seeded();
      await addEvidence(h, 'e-cui', 'Drawings', true);
      await addEvidenceFile(
        h,
        'e-cui',
        { version: 1, fileName: 'a.pdf', sha256: SHA_D, storageKey: '9'.repeat(64) },
        true,
      );
      await addEvidenceFile(
        h,
        'e-cui',
        { version: 2, fileName: 'b.pdf', sha256: SHA_D, storageKey: '1'.repeat(64) },
        true,
      );
      const [file] = await storedFiles(h.db);
      expect(file).toMatchObject({ sha256: SHA_D, storageKey: '1'.repeat(64), sealed: true });
      expect(file?.uses.map((use) => use.version)).toEqual([1, 2]);
    });

    it('threatFiles lists only the threat records, each with its uses', async () => {
      const h = await seeded();
      await addEvidence(h, 'e1', 'Firewall rules');
      await addPolicy(h, 'p1', 'Access control policy');
      await addEvidenceFile(h, 'e1', { version: 1, fileName: 'rules.pdf', sha256: SHA_A });
      await addPolicyFile(h, 'p1', { version: 1, fileName: 'policy.pdf', sha256: SHA_A });
      await addEvidenceFile(h, 'e1', { version: 2, fileName: 'clean.pdf', sha256: SHA_B });
      await addEvidenceFile(h, 'e1', { version: 3, fileName: 'unchecked.pdf', sha256: SHA_C });
      await record(h, threat(SHA_D, at(0), "Blocked by your antivirus's policy"));
      await record(h, threat(SHA_A, at(1)));
      await record(h, clean(SHA_B, at(2)));
      await record(h, notChecked(SHA_C, at(3)));

      expect(await threatFiles(h.db)).toEqual([
        {
          sha256: SHA_A,
          threat: 'Malware found',
          antivirus: 'Windows Security',
          checkedAt: at(1).toISOString(),
          uses: [
            {
              place: 'evidence',
              itemId: 'e1',
              itemTitle: 'Firewall rules',
              version: 1,
              fileName: 'rules.pdf',
            },
            {
              place: 'policy',
              itemId: 'p1',
              itemTitle: 'Access control policy',
              version: 1,
              fileName: 'policy.pdf',
            },
          ],
        },
        {
          // A record whose file no version uses any more still shows, with no uses.
          sha256: SHA_D,
          threat: "Blocked by your antivirus's policy",
          antivirus: 'Windows Security',
          checkedAt: at(0).toISOString(),
          uses: [],
        },
      ]);

      // A later clean answer takes a file off the list.
      await record(h, clean(SHA_A, at(4)));
      expect((await threatFiles(h.db)).map((file) => file.sha256)).toEqual([SHA_D]);
    });
  });
});
