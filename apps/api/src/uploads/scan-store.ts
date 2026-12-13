import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq, inArray, isNull, type SQL } from 'drizzle-orm';
import { alias, type AppTx, type Queryable } from '../db';
import {
  evidenceItem,
  evidenceVersion,
  fileScan,
  policy,
  policyVersion,
  refusedUpload,
  user,
} from '../db/tables';

// The virus check store (migration 0005): the only writer of `file_scan` and `refused_upload`.
// Each write runs in the caller's `writeTx`, beside its audit event; nothing here asks the
// antivirus, holds a transaction across a scan, or deletes a row. A scan record keeps the
// antivirus's last real answer for each stored file (by its plaintext SHA-256), and a refused
// upload keeps the file's name, SHA-256, size and threat, never its bytes.

/**
 * A stored file's last answer from the PC's antivirus (a file with no record is `not_checked`),
 * and where a refused upload was going or a stored file is used: the contract's own lists, which
 * migration 0005's CHECKs match (`db/pg/schema.test.ts`).
 */
export {
  REFUSED_PLACES,
  SCAN_STATES,
  type RefusedPlace,
  type ScanState,
} from '../contract/virus-check';
import type { RefusedPlace, ScanState } from '../contract/virus-check';

export interface ScanRecordInput {
  /** The plaintext's SHA-256, 64 lower-case hex characters. */
  sha256: string;
  state: ScanState;
  /** The antivirus that answered (`antivirusName`), or null. */
  antivirus: string | null;
  /** The threat, for `threat` only; null otherwise. */
  threat: string | null;
  at: Date;
}

/** A file's scan record, as `scanStates` reads it. */
export interface ScanRecord {
  state: ScanState;
  antivirus: string | null;
  threat: string | null;
  checkedAt: string;
}

/** One place a stored file is used: a version of an evidence item or a policy. */
export interface FileUse {
  place: RefusedPlace;
  itemId: string;
  itemTitle: string;
  version: number;
  fileName: string;
}

/** One distinct stored file: where to read its bytes, and every version that holds it. */
export interface StoredFile {
  sha256: string;
  /** A plain copy's key when there is one (no key needed to read it); else the first sealed one. */
  storageKey: string;
  /** True when `storageKey` names sealed bytes (`getSealed` opens them). */
  sealed: boolean;
  uses: FileUse[];
}

/** A file whose scan record is `threat`, with every version that holds it. */
export interface ThreatFile {
  sha256: string;
  threat: string;
  antivirus: string | null;
  checkedAt: string;
  uses: FileUse[];
}

export interface RefusedUploadInput {
  fileName: string;
  sha256: string;
  size: number;
  threat: string;
  antivirus: string | null;
  place: RefusedPlace;
  /** The evidence item or policy the upload was for. */
  itemId: string;
  /** The uploader's user id. */
  uploadedBy: string;
  uploadedAt: Date;
}

export interface Person {
  id: string;
  displayName: string;
}

/** A refused upload as the review list shows it: its item's title and the people by name. */
export interface RefusedUploadRecord {
  id: string;
  fileName: string;
  sha256: string;
  size: number;
  threat: string;
  antivirus: string | null;
  place: RefusedPlace;
  itemId: string;
  /** Null when no item of that place has the id. */
  itemTitle: string | null;
  uploadedBy: Person;
  uploadedAt: string;
  reviewedBy: Person | null;
  reviewedAt: string | null;
}

/**
 * Records the antivirus's answer for one file and answers the state before (null when it had
 * none). `not_checked` never replaces `clean` or `threat`: the row keeps the last real answer, its
 * antivirus and its time. `clean` and `threat` replace anything.
 */
export async function recordScan(tx: AppTx, input: ScanRecordInput): Promise<ScanState | null> {
  const [before] = await tx
    .select({ state: fileScan.state })
    .from(fileScan)
    .where(eq(fileScan.sha256, input.sha256));
  const previous = before?.state ?? null;
  if (input.state === 'not_checked' && (previous === 'clean' || previous === 'threat')) {
    return previous;
  }
  const answer = {
    state: input.state,
    antivirus: input.antivirus,
    threat: input.threat,
    checkedAt: input.at.toISOString(),
  };
  // The caller's `writeTx` holds the write lock, so nothing changes the row between the read
  // and this write.
  await tx
    .insert(fileScan)
    .values({ sha256: input.sha256, ...answer })
    .onConflictDoUpdate({ target: fileScan.sha256, set: answer });
  return previous;
}

/** The scan records of `sha256s`, by SHA-256. A file with no record has no entry. */
export async function scanStates(
  db: Queryable,
  sha256s: readonly string[],
): Promise<Map<string, ScanRecord>> {
  const wanted = [...new Set(sha256s)];
  if (wanted.length === 0) return new Map();
  const rows = await db.select().from(fileScan).where(inArray(fileScan.sha256, wanted));
  return new Map(
    rows.map((row) => [
      row.sha256,
      { state: row.state, antivirus: row.antivirus, threat: row.threat, checkedAt: row.checkedAt },
    ]),
  );
}

const uploader = alias(user, 'refused_uploader');
const reviewer = alias(user, 'refused_reviewer');

/** The refused uploads matching `where`, newest first, then by id. */
async function readRefused(db: Queryable, where?: SQL): Promise<RefusedUploadRecord[]> {
  const rows = await db
    .select({
      row: refusedUpload,
      uploaderName: uploader.displayName,
      reviewerName: reviewer.displayName,
      evidenceTitle: evidenceItem.title,
      policyTitle: policy.title,
    })
    .from(refusedUpload)
    .innerJoin(uploader, eq(uploader.id, refusedUpload.uploadedBy))
    .leftJoin(reviewer, eq(reviewer.id, refusedUpload.reviewedBy))
    .leftJoin(
      evidenceItem,
      and(eq(refusedUpload.place, 'evidence'), eq(evidenceItem.id, refusedUpload.itemId)),
    )
    .leftJoin(policy, and(eq(refusedUpload.place, 'policy'), eq(policy.id, refusedUpload.itemId)))
    .where(where)
    .orderBy(desc(refusedUpload.uploadedAt), asc(refusedUpload.id));
  return rows.map(({ row, uploaderName, reviewerName, evidenceTitle, policyTitle }) => ({
    id: row.id,
    fileName: row.fileName,
    sha256: row.sha256,
    size: row.size,
    threat: row.threat,
    antivirus: row.antivirus,
    place: row.place,
    itemId: row.itemId,
    itemTitle: evidenceTitle ?? policyTitle ?? null,
    uploadedBy: { id: row.uploadedBy, displayName: uploaderName },
    uploadedAt: row.uploadedAt,
    reviewedBy:
      row.reviewedBy === null || reviewerName === null
        ? null
        : { id: row.reviewedBy, displayName: reviewerName },
    reviewedAt: row.reviewedAt,
  }));
}

async function readOneRefused(db: Queryable, id: string): Promise<RefusedUploadRecord> {
  const [record] = await readRefused(db, eq(refusedUpload.id, id));
  if (record === undefined) throw new Error('the refused upload just written is gone');
  return record;
}

/** Records a refused upload (never its bytes) and answers it as the review list shows it. */
export async function insertRefused(
  tx: AppTx,
  input: RefusedUploadInput,
): Promise<RefusedUploadRecord> {
  const id = randomUUID();
  await tx.insert(refusedUpload).values({
    id,
    fileName: input.fileName,
    sha256: input.sha256,
    size: input.size,
    threat: input.threat,
    antivirus: input.antivirus,
    place: input.place,
    itemId: input.itemId,
    uploadedBy: input.uploadedBy,
    uploadedAt: input.uploadedAt.toISOString(),
  });
  return readOneRefused(tx, id);
}

/** Every refused upload, newest first (`uploaded_at desc, id`). */
export async function listRefused(db: Queryable): Promise<RefusedUploadRecord[]> {
  return readRefused(db);
}

/** A UUID as Postgres reads one; anything else can't be a refused upload's id. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Marks a refused upload reviewed by `by` at `at`, and answers it. One already reviewed is left
 * as it is (`'already'`); an unknown id is null.
 */
export async function markReviewed(
  tx: AppTx,
  id: string,
  by: string,
  at: Date,
): Promise<RefusedUploadRecord | 'already' | null> {
  if (!UUID.test(id)) return null;
  const marked = await tx
    .update(refusedUpload)
    .set({ reviewedBy: by, reviewedAt: at.toISOString() })
    .where(and(eq(refusedUpload.id, id), isNull(refusedUpload.reviewedAt)))
    .returning({ id: refusedUpload.id });
  if (marked.length > 0) return readOneRefused(tx, id);
  const [found] = await tx
    .select({ id: refusedUpload.id })
    .from(refusedUpload)
    .where(eq(refusedUpload.id, id));
  return found === undefined ? null : 'already';
}

/** One stored copy of a file, from a version row. */
interface Copy {
  sha256: string;
  storageKey: string;
  sealed: boolean;
  use: FileUse;
}

/**
 * Every version that holds a file (of `sha256s`, or all), with its storage key: evidence before
 * policies, each by item, then version, so each file's uses come out in that order.
 */
async function readCopies(db: Queryable, sha256s?: readonly string[]): Promise<Copy[]> {
  if (sha256s !== undefined && sha256s.length === 0) return [];
  const evidence = await db
    .select({
      sha256: evidenceVersion.sha256,
      storageKey: evidenceVersion.storageKey,
      sealed: evidenceVersion.containsCui,
      itemId: evidenceVersion.evidenceId,
      itemTitle: evidenceItem.title,
      version: evidenceVersion.version,
      fileName: evidenceVersion.fileName,
    })
    .from(evidenceVersion)
    .innerJoin(evidenceItem, eq(evidenceItem.id, evidenceVersion.evidenceId))
    .where(sha256s === undefined ? undefined : inArray(evidenceVersion.sha256, [...sha256s]))
    .orderBy(asc(evidenceVersion.evidenceId), asc(evidenceVersion.version));
  const policies = await db
    .select({
      sha256: policyVersion.sha256,
      storageKey: policyVersion.storageKey,
      itemId: policyVersion.policyId,
      itemTitle: policy.title,
      version: policyVersion.version,
      fileName: policyVersion.fileName,
    })
    .from(policyVersion)
    .innerJoin(policy, eq(policy.id, policyVersion.policyId))
    .where(sha256s === undefined ? undefined : inArray(policyVersion.sha256, [...sha256s]))
    .orderBy(asc(policyVersion.policyId), asc(policyVersion.version));
  const copies: Copy[] = [];
  for (const row of evidence) {
    // A CUI reference holds no file: it has no hash, key or name.
    if (row.sha256 === null || row.storageKey === null || row.fileName === null) continue;
    copies.push({
      sha256: row.sha256,
      storageKey: row.storageKey,
      sealed: row.sealed,
      use: {
        place: 'evidence',
        itemId: row.itemId,
        itemTitle: row.itemTitle,
        version: row.version,
        fileName: row.fileName,
      },
    });
  }
  for (const row of policies) {
    copies.push({
      sha256: row.sha256,
      storageKey: row.storageKey,
      sealed: false,
      use: {
        place: 'policy',
        itemId: row.itemId,
        itemTitle: row.itemTitle,
        version: row.version,
        fileName: row.fileName,
      },
    });
  }
  return copies;
}

/** Byte order, as Postgres's `COLLATE "C"` sorts. */
const byBytes = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Is `copy` a better one to read than `best`: plain before sealed, then the lower key. */
function readsBetter(copy: Copy, best: Copy): boolean {
  if (copy.sealed !== best.sealed) return !copy.sealed;
  return byBytes(copy.storageKey, best.storageKey) < 0;
}

/**
 * Each distinct stored file once, by SHA-256 (byte order), with every evidence and policy
 * version that holds it. The same bytes stored plain and sealed are one file, read from the plain
 * copy. CUI references hold no file and are left out.
 */
export async function storedFiles(db: Queryable): Promise<StoredFile[]> {
  const files = new Map<string, { best: Copy; uses: FileUse[] }>();
  for (const copy of await readCopies(db)) {
    const file = files.get(copy.sha256);
    if (file === undefined) {
      files.set(copy.sha256, { best: copy, uses: [copy.use] });
      continue;
    }
    file.uses.push(copy.use);
    if (readsBetter(copy, file.best)) file.best = copy;
  }
  return [...files.entries()]
    .sort(([a], [b]) => byBytes(a, b))
    .map(([sha256, { best, uses }]) => ({
      sha256,
      storageKey: best.storageKey,
      sealed: best.sealed,
      uses,
    }));
}

/** Each `threat` record, by SHA-256, with every version that holds the file (none, if none). */
export async function threatFiles(db: Queryable): Promise<ThreatFile[]> {
  const rows = await db
    .select()
    .from(fileScan)
    .where(eq(fileScan.state, 'threat'))
    .orderBy(asc(fileScan.sha256));
  const uses = new Map<string, FileUse[]>();
  for (const copy of await readCopies(
    db,
    rows.map((row) => row.sha256),
  )) {
    uses.set(copy.sha256, [...(uses.get(copy.sha256) ?? []), copy.use]);
  }
  return rows.map((row) => ({
    sha256: row.sha256,
    threat: row.threat ?? '',
    antivirus: row.antivirus,
    checkedAt: row.checkedAt,
    uses: uses.get(row.sha256) ?? [],
  }));
}
