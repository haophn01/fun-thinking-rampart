import { randomUUID } from 'node:crypto';
import { loadCatalog, type RequirementId } from '@rampart/catalog';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { first, writeTx, type AppDb, type Queryable } from '../db';
import { policy, policyLink, policyVersion, user } from '../db/tables';
import { StorageError, type FileStore } from '../../storage';
import { findActiveAssessment, type Actor } from '../assessment/repository';
import { recordAudit } from '../audit/record';
import {
  FILE_INTEGRITY_MESSAGE,
  FILE_SCAN_NOT_CHECKED,
  type CreatePolicyRequest,
  type PatchPolicyRequest,
  type Policy,
  type PolicyList,
  type PolicyQuery,
  type PolicyVersion,
  type PutPolicyRequirementsRequest,
} from '../contract';
import { AppError } from '../errors';
import { assertNotBlocked, recordUploadScan, type UploadCheck } from '../uploads/checked-upload';
import { scanStates } from '../uploads/scan-store';
import type { Upload } from '../uploads/upload';

/** The app's database or a transaction inside it, for reads. */
type Reader = Queryable;
type PolicyRow = typeof policy.$inferSelect;

let cachedPositions: ReadonlyMap<RequirementId, number> | undefined;

/** Each catalog requirement's position, so link lists come back in catalog order. */
function requirementPositions(): ReadonlyMap<RequirementId, number> {
  cachedPositions ??= new Map(loadCatalog().requirements.map((r, position) => [r.id, position]));
  return cachedPositions;
}

/**
 * The IDs with duplicates collapsed, in catalog order. Throws `validation_failed` naming every
 * ID the catalog doesn't have, at its index in the request.
 */
function catalogRequirements(ids: readonly string[], field: string): RequirementId[] {
  const positions = requirementPositions();
  const unknown = ids.map((id, index) => ({ id, index })).filter(({ id }) => !positions.has(id));
  if (unknown.length > 0) {
    throw new AppError(
      'validation_failed',
      `Not in the catalog: ${unknown.map(({ id }) => id).join(', ')}`,
      {
        details: unknown.map(({ id, index }) => ({
          path: [field, index],
          message: `${id} is not a requirement in the catalog`,
        })),
      },
    );
  }
  return [...new Set(ids)].sort((a, b) => (positions.get(a) ?? 0) - (positions.get(b) ?? 0));
}

const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((value, index) => value === b[index]);

async function requireAssessmentId(db: Reader): Promise<string> {
  const row = await findActiveAssessment(db);
  if (!row) throw new AppError('not_found', 'There is no assessment yet. Run setup first.');
  return row.id;
}

async function requirePolicy(db: Reader, assessmentId: string, id: string): Promise<PolicyRow> {
  const row = first(
    await db
      .select()
      .from(policy)
      .where(and(eq(policy.assessmentId, assessmentId), eq(policy.id, id)))
      .limit(1),
  );
  if (!row) throw new AppError('not_found', 'No such policy.');
  return row;
}

async function linksOf(db: Reader, policyId: string): Promise<RequirementId[]> {
  const positions = requirementPositions();
  return (
    await db
      .select({ requirementId: policyLink.requirementId })
      .from(policyLink)
      .where(eq(policyLink.policyId, policyId))
  )
    .map((row) => row.requirementId)
    .sort((a, b) => (positions.get(a) ?? 0) - (positions.get(b) ?? 0));
}

/** The policies as the contract shows them: links in catalog order, versions newest first. */
async function toPolicies(db: Reader, rows: PolicyRow[]): Promise<Policy[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);
  const links = await db.select().from(policyLink).where(inArray(policyLink.policyId, ids));
  const versions = await db
    .select({ row: policyVersion, createdByName: user.displayName })
    .from(policyVersion)
    .innerJoin(user, eq(user.id, policyVersion.createdBy))
    .where(inArray(policyVersion.policyId, ids))
    .orderBy(desc(policyVersion.version));
  const scans = await scanStates(
    db,
    versions.map(({ row: version }) => version.sha256),
  );
  const creators = new Map(
    (
      await db
        .select({ id: user.id, displayName: user.displayName })
        .from(user)
        .where(inArray(user.id, [...new Set(rows.map((row) => row.createdBy))]))
    ).map((u) => [u.id, u.displayName]),
  );
  const positions = requirementPositions();

  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    description: row.description,
    requirementIds: links
      .filter((link) => link.policyId === row.id)
      .map((link) => link.requirementId)
      .sort((a, b) => (positions.get(a) ?? 0) - (positions.get(b) ?? 0)),
    versions: versions
      .filter(({ row: version }) => version.policyId === row.id)
      .map(({ row: version, createdByName }): PolicyVersion => ({
        version: version.version,
        fileName: version.fileName,
        size: version.size,
        sha256: version.sha256,
        createdAt: version.createdAt,
        createdBy: { id: version.createdBy, displayName: createdByName },
        scan: scans.get(version.sha256) ?? { ...FILE_SCAN_NOT_CHECKED },
      })),
    createdAt: row.createdAt,
    createdBy: { id: row.createdBy, displayName: creators.get(row.createdBy) ?? '' },
    updatedAt: row.updatedAt,
  }));
}

async function readPolicy(db: Reader, assessmentId: string, id: string): Promise<Policy> {
  const [item] = await toPolicies(db, [await requirePolicy(db, assessmentId, id)]);
  if (!item) throw new Error('policy row vanished while reading it');
  return item;
}

/** Title (case-insensitive), then `createdAt`, then `id`. */
function compareRows(a: PolicyRow, b: PolicyRow): number {
  const at = a.title.toLowerCase();
  const bt = b.title.toLowerCase();
  if (at !== bt) return at < bt ? -1 : 1;
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** `GET /api/policies[?requirementId=]`. A requirement not in the catalog is a 400. */
export async function listPolicies(db: Reader, query: PolicyQuery): Promise<PolicyList> {
  const { requirementId } = query;
  if (requirementId !== undefined) catalogRequirements([requirementId], 'requirementId');
  const assessmentId = await requireAssessmentId(db);
  let rows = await db.select().from(policy).where(eq(policy.assessmentId, assessmentId));
  if (requirementId !== undefined) {
    const linked = new Set(
      (
        await db
          .select({ policyId: policyLink.policyId })
          .from(policyLink)
          .where(eq(policyLink.requirementId, requirementId))
      ).map((row) => row.policyId),
    );
    rows = rows.filter((row) => linked.has(row.id));
  }
  return { items: await toPolicies(db, rows.sort(compareRows)) };
}

function auditBase(assessmentId: string, policyId: string, actor: Actor) {
  return {
    at: actor.now,
    actorUserId: actor.userId,
    assessmentId,
    entityType: 'policy',
    entityId: policyId,
    requestId: actor.requestId,
  };
}

/** `POST /api/policies`: the policy, its links and a `policy.created` event, in one transaction. */
export function createPolicy(db: AppDb, body: CreatePolicyRequest, actor: Actor): Promise<Policy> {
  const requirementIds = catalogRequirements(body.requirementIds, 'requirementIds');
  return writeTx(db, async (tx) => {
    const assessmentId = await requireAssessmentId(tx);
    const id = randomUUID();
    const stamp = actor.now.toISOString();
    await tx.insert(policy).values({
      id,
      assessmentId,
      title: body.title,
      description: body.description,
      createdBy: actor.userId,
      createdAt: stamp,
      updatedBy: actor.userId,
      updatedAt: stamp,
    });
    if (requirementIds.length > 0) {
      await tx
        .insert(policyLink)
        .values(requirementIds.map((requirementId) => ({ policyId: id, requirementId })));
    }
    await recordAudit(tx, {
      ...auditBase(assessmentId, id, actor),
      action: 'policy.created',
      before: null,
      after: { title: body.title, description: body.description, requirementIds },
    });
    return await readPolicy(tx, assessmentId, id);
  });
}

/** `PATCH /api/policies/:id`: only changed fields are written and audited; a no-op writes nothing. */
export function patchPolicy(
  db: AppDb,
  id: string,
  body: PatchPolicyRequest,
  actor: Actor,
): Promise<Policy> {
  return writeTx(db, async (tx) => {
    const assessmentId = await requireAssessmentId(tx);
    const current = await requirePolicy(tx, assessmentId, id);
    const before: Partial<Pick<PolicyRow, 'title' | 'description'>> = {};
    const after: Partial<Pick<PolicyRow, 'title' | 'description'>> = {};
    if (body.title !== undefined && body.title !== current.title) {
      before.title = current.title;
      after.title = body.title;
    }
    if (body.description !== undefined && body.description !== current.description) {
      before.description = current.description;
      after.description = body.description;
    }
    if (Object.keys(after).length > 0) {
      await tx
        .update(policy)
        .set({ ...after, updatedBy: actor.userId, updatedAt: actor.now.toISOString() })
        .where(eq(policy.id, id));
      await recordAudit(tx, {
        ...auditBase(assessmentId, id, actor),
        action: 'policy.updated',
        before,
        after,
      });
    }
    return await readPolicy(tx, assessmentId, id);
  });
}

/** `PUT /api/policies/:id/requirements`: replaces the whole set; the same set writes nothing. */
export function putPolicyRequirements(
  db: AppDb,
  id: string,
  body: PutPolicyRequirementsRequest,
  actor: Actor,
): Promise<Policy> {
  const next = catalogRequirements(body.requirementIds, 'requirementIds');
  return writeTx(db, async (tx) => {
    const assessmentId = await requireAssessmentId(tx);
    await requirePolicy(tx, assessmentId, id);
    const current = await linksOf(tx, id);
    if (!sameList(current, next)) {
      await tx.delete(policyLink).where(eq(policyLink.policyId, id));
      if (next.length > 0) {
        await tx
          .insert(policyLink)
          .values(next.map((requirementId) => ({ policyId: id, requirementId })));
      }
      await tx
        .update(policy)
        .set({ updatedBy: actor.userId, updatedAt: actor.now.toISOString() })
        .where(eq(policy.id, id));
      await recordAudit(tx, {
        ...auditBase(assessmentId, id, actor),
        action: 'policy.links_updated',
        before: { requirementIds: current },
        after: { requirementIds: next },
      });
    }
    return await readPolicy(tx, assessmentId, id);
  });
}

/**
 * `POST /api/policies/:id/versions`. The policy must exist, and the PC's antivirus must have been
 * asked (`check`, which refuses by throwing), before any byte reaches the store. The same bytes
 * and name as the newest version answer `created: false` with no new version and no event, but
 * their answer is recorded; anything else becomes the next version, with a
 * `policy.version_added` event and the answer recorded in the same `writeTx`.
 */
export async function addPolicyVersion(
  db: AppDb,
  store: FileStore,
  id: string,
  upload: Upload,
  actor: Actor,
  check: UploadCheck,
): Promise<{ item: Policy; created: boolean }> {
  const target = await requireAssessmentId(db);
  await requirePolicy(db, target, id);
  const scan = await check(
    upload,
    { place: 'policy', entityType: 'policy', itemId: id, assessmentId: target },
    actor,
  );
  const stored = await store.put(upload.bytes);

  // One writeTx, so the version number can't race another upload to the same policy.
  return writeTx(db, async (tx) => {
    const assessmentId = await requireAssessmentId(tx);
    await requirePolicy(tx, assessmentId, id);
    const newest = first(
      await tx
        .select()
        .from(policyVersion)
        .where(eq(policyVersion.policyId, id))
        .orderBy(desc(policyVersion.version))
        .limit(1),
    );
    if (newest && newest.sha256 === stored.sha256 && newest.fileName === upload.fileName) {
      await recordUploadScan(tx, scan, actor);
      return { item: await readPolicy(tx, assessmentId, id), created: false };
    }
    const version = (newest?.version ?? 0) + 1;
    const virusCheck = await recordUploadScan(tx, scan, actor);
    const stamp = actor.now.toISOString();
    await tx.insert(policyVersion).values({
      policyId: id,
      version,
      fileName: upload.fileName,
      size: stored.size,
      sha256: stored.sha256,
      storageKey: stored.key,
      createdBy: actor.userId,
      createdAt: stamp,
    });
    await tx
      .update(policy)
      .set({ updatedBy: actor.userId, updatedAt: stamp })
      .where(eq(policy.id, id));
    await recordAudit(tx, {
      ...auditBase(assessmentId, id, actor),
      action: 'policy.version_added',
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
    return { item: await readPolicy(tx, assessmentId, id), created: true };
  });
}

const VERSION = /^[1-9]\d{0,8}$/;

/**
 * `GET /api/policies/:id/versions/:version/file`: the stored bytes, checked against the recorded
 * SHA-256. An unknown policy or version (or one that isn't a positive integer) is `not_found`; a
 * file the PC's antivirus found a threat in is 409 `file_threat_blocked` before any byte is read;
 * a missing or altered file is 500 `file_integrity_failed`, naming no path.
 */
export async function readPolicyFile(
  db: Reader,
  store: FileStore,
  id: string,
  version: string,
): Promise<{ bytes: Uint8Array; fileName: string }> {
  const assessmentId = await requireAssessmentId(db);
  await requirePolicy(db, assessmentId, id);
  const row = VERSION.test(version)
    ? first(
        await db
          .select()
          .from(policyVersion)
          .where(and(eq(policyVersion.policyId, id), eq(policyVersion.version, Number(version))))
          .limit(1),
      )
    : undefined;
  if (!row) throw new AppError('not_found', 'No such policy version.');
  await assertNotBlocked(db, row.sha256);
  try {
    return { bytes: await store.get(row.storageKey, row.sha256), fileName: row.fileName };
  } catch (error) {
    if (error instanceof StorageError) {
      throw new AppError('file_integrity_failed', FILE_INTEGRITY_MESSAGE, { cause: error });
    }
    throw error;
  }
}
