import { randomUUID } from 'node:crypto';
import { loadCatalog, type ObjectiveId } from '@rampart/catalog';
import { and, desc, eq, inArray, max } from 'drizzle-orm';
import { alias, first, writeTx, type AppDb, type Queryable } from '../db';
import { evidenceItem, evidenceLink, evidenceVersion, user } from '../db/tables';
import { getSealed, putSealed, StorageError, type FileStore } from '../../storage';
import { findActiveAssessment, type Actor } from '../assessment/repository';
import { recordAudit } from '../audit/record';
import {
  FILE_INTEGRITY_MESSAGE,
  FILE_SCAN_NOT_CHECKED,
  type FileScanView,
  type AddReferenceRequest,
  type CreateEvidenceRequest,
  type EvidenceItem,
  type EvidenceVersion,
  type PatchEvidenceRequest,
} from '../contract';
import { AppError } from '../errors';
import { readCuiFiles } from '../ops/cui-files';
import type { SettingsLog } from '../ops/settings';
import { assertNotBlocked, recordUploadScan, type UploadCheck } from '../uploads/checked-upload';
import { scanStates, type ScanRecord } from '../uploads/scan-store';
import type { Upload } from '../uploads/upload';

/** The app's database or a transaction inside it, for reads. */
type Reader = Queryable;
type ItemRow = typeof evidenceItem.$inferSelect;

/** A write's result: `created` is false for an identical repeat that changed nothing. */
export interface VersionResult {
  item: EvidenceItem;
  created: boolean;
}

let objectivePositions: ReadonlyMap<ObjectiveId, number> | undefined;

/** Each catalog objective's position, so link lists come back in catalog order. */
function positions(): ReadonlyMap<ObjectiveId, number> {
  if (objectivePositions) return objectivePositions;
  const map = new Map<ObjectiveId, number>();
  for (const requirement of loadCatalog().requirements) {
    for (const objective of requirement.objectives) map.set(objective.id, map.size);
  }
  objectivePositions = map;
  return map;
}

/** `true` when the catalog has this objective. */
export function isCatalogObjective(id: string): boolean {
  return positions().has(id);
}

/**
 * The set of objective IDs, deduplicated and in catalog order. Throws 400 `validation_failed`
 * with one issue per unknown ID (each naming it in `objectiveId`).
 */
export function normalizeObjectiveIds(ids: readonly string[]): ObjectiveId[] {
  const known = positions();
  const unknown = ids
    .map((objectiveId, index) => ({ objectiveId, index }))
    .filter(({ objectiveId }) => !known.has(objectiveId));
  if (unknown.length > 0) {
    throw new AppError('validation_failed', 'Some objective IDs are not in the catalog.', {
      details: unknown.map(({ objectiveId, index }) => ({
        path: ['objectiveIds', index],
        message: `${objectiveId} is not in the catalog`,
        objectiveId,
      })),
    });
  }
  return [...new Set(ids)].sort((a, b) => (known.get(a) ?? 0) - (known.get(b) ?? 0));
}

async function activeAssessmentId(db: Reader): Promise<string> {
  const row = await findActiveAssessment(db);
  if (!row) throw new AppError('not_found', 'There is no assessment yet. Run setup first.');
  return row.id;
}

async function requireItem(db: Reader, id: string): Promise<ItemRow> {
  const row = first(
    await db
      .select()
      .from(evidenceItem)
      .where(
        and(eq(evidenceItem.id, id), eq(evidenceItem.assessmentId, await activeAssessmentId(db))),
      )
      .limit(1),
  );
  if (!row) throw new AppError('not_found', 'No such evidence item.');
  return row;
}

async function linkedObjectives(db: Reader, id: string): Promise<ObjectiveId[]> {
  const rows = await db
    .select({ objectiveId: evidenceLink.objectiveId })
    .from(evidenceLink)
    .where(eq(evidenceLink.evidenceId, id));
  const known = positions();
  return rows
    .map((r) => r.objectiveId)
    .sort((a, b) => (known.get(a) ?? Infinity) - (known.get(b) ?? Infinity));
}

const versionAuthor = alias(user, 'version_author');

/** A file's scan as a version shows it: no record reads as not checked, every field null. */
function scanOf(record: ScanRecord | undefined): FileScanView {
  if (record === undefined) return { ...FILE_SCAN_NOT_CHECKED };
  return {
    state: record.state,
    antivirus: record.antivirus,
    threat: record.threat,
    checkedAt: record.checkedAt,
  };
}

async function versionsOf(
  db: Reader,
  ids: readonly string[],
): Promise<Map<string, EvidenceVersion[]>> {
  const byItem = new Map<string, EvidenceVersion[]>();
  if (ids.length === 0) return byItem;
  const rows = await db
    .select({ row: evidenceVersion, authorName: versionAuthor.displayName })
    .from(evidenceVersion)
    .innerJoin(versionAuthor, eq(versionAuthor.id, evidenceVersion.createdBy))
    .where(inArray(evidenceVersion.evidenceId, [...ids]))
    .orderBy(desc(evidenceVersion.version));
  const scans = await scanStates(
    db,
    rows.flatMap(({ row }) => (row.sha256 === null ? [] : [row.sha256])),
  );
  for (const { row, authorName } of rows) {
    const common = {
      version: row.version,
      createdAt: row.createdAt,
      createdBy: { id: row.createdBy, displayName: authorName },
    };
    // A row with a file name is a file (a CUI one is sealed); any other is a reference.
    const version: EvidenceVersion =
      row.fileName === null
        ? {
            kind: 'reference',
            ...common,
            location: row.referenceLocation ?? '',
            note: row.referenceNote,
          }
        : {
            kind: 'file',
            ...common,
            fileName: row.fileName,
            size: row.size ?? 0,
            sha256: row.sha256 ?? '',
            scan: scanOf(scans.get(row.sha256 ?? '')),
          };
    const list = byItem.get(row.evidenceId) ?? [];
    list.push(version);
    byItem.set(row.evidenceId, list);
  }
  return byItem;
}

async function linksOf(db: Reader, ids: readonly string[]): Promise<Map<string, ObjectiveId[]>> {
  const byItem = new Map<string, ObjectiveId[]>();
  if (ids.length === 0) return byItem;
  const known = positions();
  const rows = (
    await db
      .select()
      .from(evidenceLink)
      .where(inArray(evidenceLink.evidenceId, [...ids]))
  ).sort((a, b) => (known.get(a.objectiveId) ?? Infinity) - (known.get(b.objectiveId) ?? Infinity));
  for (const { evidenceId, objectiveId } of rows) {
    const list = byItem.get(evidenceId) ?? [];
    list.push(objectiveId);
    byItem.set(evidenceId, list);
  }
  return byItem;
}

/** Title (case-insensitive), then `createdAt`, then `id`. */
function compareItems(a: EvidenceItem, b: EvidenceItem): number {
  const ta = a.title.toLowerCase();
  const tb = b.title.toLowerCase();
  if (ta !== tb) return ta < tb ? -1 : 1;
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
  if (a.id !== b.id) return a.id < b.id ? -1 : 1;
  return 0;
}

async function loadItems(
  db: Reader,
  filter: { id?: string; objectiveId?: string },
): Promise<EvidenceItem[]> {
  const assessmentId = await activeAssessmentId(db);
  const conditions = [eq(evidenceItem.assessmentId, assessmentId)];
  if (filter.id !== undefined) conditions.push(eq(evidenceItem.id, filter.id));
  if (filter.objectiveId !== undefined) {
    const linked = db
      .select({ id: evidenceLink.evidenceId })
      .from(evidenceLink)
      .where(eq(evidenceLink.objectiveId, filter.objectiveId));
    conditions.push(inArray(evidenceItem.id, linked));
  }
  const rows = await db
    .select({ row: evidenceItem, creatorName: user.displayName })
    .from(evidenceItem)
    .innerJoin(user, eq(user.id, evidenceItem.createdBy))
    .where(and(...conditions));
  const ids = rows.map(({ row }) => row.id);
  const versions = await versionsOf(db, ids);
  const links = await linksOf(db, ids);
  return rows
    .map(({ row, creatorName }) => ({
      id: row.id,
      title: row.title,
      description: row.description,
      containsCui: row.containsCui,
      objectiveIds: links.get(row.id) ?? [],
      versions: versions.get(row.id) ?? [],
      createdAt: row.createdAt,
      createdBy: { id: row.createdBy, displayName: creatorName },
      updatedAt: row.updatedAt,
    }))
    .sort(compareItems);
}

async function readItem(db: Reader, id: string): Promise<EvidenceItem> {
  const [item] = await loadItems(db, { id });
  if (!item) throw new AppError('not_found', 'No such evidence item.');
  return item;
}

/** `GET /api/evidence`. An `objectiveId` not in the catalog is a 400. */
export async function listEvidence(db: Reader, objectiveId?: string): Promise<EvidenceItem[]> {
  if (objectiveId !== undefined && !isCatalogObjective(objectiveId)) {
    throw new AppError('validation_failed', `${objectiveId} is not in the catalog.`, {
      details: [{ path: ['objectiveId'], message: 'Not in the catalog' }],
    });
  }
  return await loadItems(db, objectiveId === undefined ? {} : { objectiveId });
}

function audit(actor: Actor, assessmentId: string, id: string) {
  return {
    at: actor.now,
    actorUserId: actor.userId,
    assessmentId,
    entityType: 'evidence_item',
    entityId: id,
    requestId: actor.requestId,
  };
}

/** `POST /api/evidence`. The CUI flag is fixed from here on. */
export function createEvidence(
  db: AppDb,
  body: CreateEvidenceRequest,
  actor: Actor,
): Promise<EvidenceItem> {
  const objectiveIds = normalizeObjectiveIds(body.objectiveIds);
  return writeTx(db, async (tx) => {
    const assessmentId = await activeAssessmentId(tx);
    const id = randomUUID();
    const stamp = actor.now.toISOString();
    await tx.insert(evidenceItem).values({
      id,
      assessmentId,
      title: body.title,
      description: body.description,
      containsCui: body.containsCui,
      createdBy: actor.userId,
      createdAt: stamp,
      updatedBy: actor.userId,
      updatedAt: stamp,
    });
    if (objectiveIds.length > 0) {
      await tx
        .insert(evidenceLink)
        .values(objectiveIds.map((objectiveId) => ({ evidenceId: id, objectiveId })));
    }
    await recordAudit(tx, {
      ...audit(actor, assessmentId, id),
      action: 'evidence.created',
      before: null,
      after: {
        title: body.title,
        description: body.description,
        containsCui: body.containsCui,
        objectiveIds,
      },
    });
    return await readItem(tx, id);
  });
}

async function touch(tx: Pick<AppDb, 'update'>, id: string, actor: Actor): Promise<void> {
  await tx
    .update(evidenceItem)
    .set({ updatedBy: actor.userId, updatedAt: actor.now.toISOString() })
    .where(eq(evidenceItem.id, id));
}

/** `PATCH /api/evidence/:id`: title and description. Only changed fields are written and audited. */
export function patchEvidence(
  db: AppDb,
  id: string,
  body: PatchEvidenceRequest,
  actor: Actor,
): Promise<EvidenceItem> {
  return writeTx(db, async (tx) => {
    const current = await requireItem(tx, id);
    const before: Record<string, string | null> = {};
    const after: Record<string, string | null> = {};
    if (body.title !== undefined && body.title !== current.title) {
      before.title = current.title;
      after.title = body.title;
    }
    if (body.description !== undefined && body.description !== current.description) {
      before.description = current.description;
      after.description = body.description;
    }
    if (Object.keys(after).length > 0) {
      await tx.update(evidenceItem).set(after).where(eq(evidenceItem.id, id));
      await touch(tx, id, actor);
      await recordAudit(tx, {
        ...audit(actor, current.assessmentId, id),
        action: 'evidence.updated',
        before,
        after,
      });
    }
    return await readItem(tx, id);
  });
}

/** `PUT /api/evidence/:id/objectives`: replaces the set. The same set again writes nothing. */
export function putEvidenceObjectives(
  db: AppDb,
  id: string,
  ids: readonly string[],
  actor: Actor,
): Promise<EvidenceItem> {
  const next = normalizeObjectiveIds(ids);
  return writeTx(db, async (tx) => {
    const current = await requireItem(tx, id);
    const previous = await linkedObjectives(tx, id);
    const same = previous.length === next.length && previous.every((o, i) => o === next[i]);
    if (!same) {
      await tx.delete(evidenceLink).where(eq(evidenceLink.evidenceId, id));
      if (next.length > 0) {
        await tx
          .insert(evidenceLink)
          .values(next.map((objectiveId) => ({ evidenceId: id, objectiveId })));
      }
      await touch(tx, id, actor);
      await recordAudit(tx, {
        ...audit(actor, current.assessmentId, id),
        action: 'evidence.links_updated',
        before: { objectiveIds: previous },
        after: { objectiveIds: next },
      });
    }
    return await readItem(tx, id);
  });
}

type VersionRow = typeof evidenceVersion.$inferSelect;

async function newestVersion(db: Reader, id: string): Promise<VersionRow | undefined> {
  return first(
    await db
      .select()
      .from(evidenceVersion)
      .where(eq(evidenceVersion.evidenceId, id))
      .orderBy(desc(evidenceVersion.version))
      .limit(1),
  );
}

async function nextVersion(db: Reader, id: string): Promise<number> {
  const row = first(
    await db
      .select({ top: max(evidenceVersion.version) })
      .from(evidenceVersion)
      .where(eq(evidenceVersion.evidenceId, id))
      .limit(1),
  );
  return (row?.top ?? 0) + 1;
}

const CUI_FILES_OFF =
  'This item contains CUI, and CUI files are off, so it takes no new file. Record where the file ' +
  'lives instead, or an admin can turn CUI files on.';

/**
 * The item for a file upload: 404 when unknown, 409 `cui_file_refused` when flagged CUI while
 * CUI files are off.
 */
async function fileTarget(db: Reader, id: string, log: SettingsLog): Promise<ItemRow> {
  const item = await requireItem(db, id);
  if (item.containsCui && !(await readCuiFiles(db, log)).on) {
    throw new AppError('cui_file_refused', CUI_FILES_OFF);
  }
  return item;
}

const isRepeatFile = (newest: VersionRow | undefined, fileName: string, sha256: string) =>
  newest !== undefined && newest.fileName === fileName && newest.sha256 === sha256;

/** How a file upload is checked and stored: CUI files sealed with `cuiKey`, the rest as they are. */
export interface FileUploadOptions {
  /** Asks the PC's antivirus about the upload (`uploadCheck`); it refuses by throwing. */
  check: UploadCheck;
  /** `deriveKeys(master).cuiFile`. */
  cuiKey: Buffer;
  /** Where an unreadable CUI files setting is reported. */
  log: SettingsLog;
}

/** Puts the upload in the store: sealed for a CUI item, as it is otherwise. */
async function storeUpload(
  store: FileStore,
  item: ItemRow,
  bytes: Uint8Array,
  cuiKey: Buffer,
): Promise<{ storageKey: string; sha256: string; size: number }> {
  if (item.containsCui) return await putSealed(store, cuiKey, bytes);
  const stored = await store.put(bytes);
  return { storageKey: stored.key, sha256: stored.sha256, size: stored.size };
}

/**
 * `POST /api/evidence/:id/versions`. Checks the item (and, for a CUI item, that CUI files are
 * on), then asks the PC's antivirus about the plaintext (`options.check`, which refuses by
 * throwing), before anything is stored, so a refused upload leaves the store untouched. A CUI
 * item's file is sealed with the master key; any other is stored as it is. The antivirus's answer
 * is recorded with the version, in its `writeTx`. Bytes and a name identical to the newest
 * version add no version, but their answer is recorded too.
 */
export async function addFileVersion(
  db: AppDb,
  store: FileStore,
  id: string,
  upload: Upload,
  actor: Actor,
  options: FileUploadOptions,
): Promise<VersionResult> {
  const target = await fileTarget(db, id, options.log);
  const scan = await options.check(
    upload,
    {
      place: 'evidence',
      entityType: 'evidence_item',
      itemId: id,
      assessmentId: target.assessmentId,
    },
    actor,
  );
  if (isRepeatFile(await newestVersion(db, id), upload.fileName, scan.sha256)) {
    // The bytes are stored already (by an earlier version): only the answer is new.
    return writeTx(db, async (tx) => {
      await recordUploadScan(tx, scan, actor);
      return { item: await readItem(tx, id), created: false };
    });
  }
  const stored = await storeUpload(store, target, upload.bytes, options.cuiKey);

  // Checked again in the transaction: the item, its newest version and the setting may have
  // moved on.
  return writeTx(db, async (tx) => {
    const item = await fileTarget(tx, id, options.log);
    if (isRepeatFile(await newestVersion(tx, id), upload.fileName, stored.sha256)) {
      await recordUploadScan(tx, scan, actor);
      return { item: await readItem(tx, id), created: false };
    }
    const version = await nextVersion(tx, id);
    const virusCheck = await recordUploadScan(tx, scan, actor);
    await tx.insert(evidenceVersion).values({
      evidenceId: id,
      version,
      containsCui: item.containsCui,
      fileName: upload.fileName,
      size: stored.size,
      sha256: stored.sha256,
      storageKey: stored.storageKey,
      createdBy: actor.userId,
      createdAt: actor.now.toISOString(),
    });
    await touch(tx, id, actor);
    await recordAudit(tx, {
      ...audit(actor, item.assessmentId, id),
      action: 'evidence.version_added',
      before: null,
      after: {
        version,
        kind: 'file',
        fileName: upload.fileName,
        size: stored.size,
        sha256: stored.sha256,
        virusCheck,
      },
    });
    return { item: await readItem(tx, id), created: true };
  });
}

/**
 * `POST /api/evidence/:id/references`: where a CUI item's file really lives. 409
 * `evidence_not_cui` on an item that isn't flagged. The same location and note as the newest
 * reference change nothing.
 */
export function addReference(
  db: AppDb,
  id: string,
  body: AddReferenceRequest,
  actor: Actor,
): Promise<VersionResult> {
  return writeTx(db, async (tx) => {
    const item = await requireItem(tx, id);
    if (!item.containsCui) {
      throw new AppError(
        'evidence_not_cui',
        "This item isn't flagged as containing CUI, so it holds files, not references.",
      );
    }
    const newest = await newestVersion(tx, id);
    if (newest?.referenceLocation === body.location && newest.referenceNote === body.note) {
      return { item: await readItem(tx, id), created: false };
    }
    const version = await nextVersion(tx, id);
    await tx.insert(evidenceVersion).values({
      evidenceId: id,
      version,
      containsCui: true,
      referenceLocation: body.location,
      referenceNote: body.note,
      createdBy: actor.userId,
      createdAt: actor.now.toISOString(),
    });
    await touch(tx, id, actor);
    await recordAudit(tx, {
      ...audit(actor, item.assessmentId, id),
      action: 'evidence.version_added',
      before: null,
      after: { version, kind: 'reference', location: body.location, note: body.note },
    });
    return { item: await readItem(tx, id), created: true };
  });
}

/**
 * `GET /api/evidence/:id/versions/:version/file`: the stored bytes, checked against the recorded
 * SHA-256. A CUI file is opened with `cuiKey` whether CUI files are on or off now; without a key
 * it is a 404, and its stored bytes are never read. A reference version or an unknown one is a
 * 404; a file the PC's antivirus found a threat in is 409 `file_threat_blocked` before any byte is
 * read; a missing or altered file is a 500 `file_integrity_failed` that names no path.
 */
export async function readFileVersion(
  db: Reader,
  store: FileStore,
  id: string,
  version: number,
  cuiKey: Buffer | null = null,
): Promise<{ bytes: Uint8Array; fileName: string }> {
  await requireItem(db, id);
  const row = first(
    await db
      .select()
      .from(evidenceVersion)
      .where(and(eq(evidenceVersion.evidenceId, id), eq(evidenceVersion.version, version)))
      .limit(1),
  );
  if (
    !row ||
    (row.containsCui && cuiKey === null) ||
    row.storageKey === null ||
    row.sha256 === null ||
    row.fileName === null
  ) {
    throw new AppError('not_found', 'No such file version.');
  }
  await assertNotBlocked(db, row.sha256);
  try {
    const bytes =
      row.containsCui && cuiKey !== null
        ? await getSealed(store, cuiKey, row.storageKey, row.sha256)
        : await store.get(row.storageKey, row.sha256);
    return { bytes, fileName: row.fileName };
  } catch (error) {
    if (error instanceof StorageError) {
      throw new AppError('file_integrity_failed', FILE_INTEGRITY_MESSAGE, { cause: error });
    }
    throw error;
  }
}
