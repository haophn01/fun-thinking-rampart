import { recordAudit } from '../audit/record';
import {
  virusCheckFromStored,
  type BlockedFile,
  type RefusedUpload,
  type VirusCheckRequest,
  type VirusCheckResponse,
} from '../contract';
import { writeTx, type AppDb, type Queryable } from '../db';
import { AppError } from '../errors';
import {
  listRefused,
  markReviewed,
  threatFiles,
  type RefusedUploadRecord,
} from '../uploads/scan-store';
import { readOpsSetting, writeOpsSetting, type SettingsLog, type WriteContext } from './settings';

// The virus check api's work (sprint scan): the admin's "refuse uploads no antivirus can check"
// setting, the uploads the PC's antivirus refused (each marked reviewed once), and the stored
// files it later found a threat in. Rampart only lists what the antivirus answered; nothing here
// asks the antivirus, keeps a file's bytes or releases a file.

/** The setting as `GET /api/ops/virus-check` answers it: off when unset or unreadable. */
export async function readVirusCheck(db: Queryable, log: SettingsLog): Promise<VirusCheckResponse> {
  return virusCheckFromStored(await readOpsSetting(db, 'virusCheck', log));
}

/**
 * Sets the switch, auditing `ops.virus_check_changed` (the stored value before and after) only
 * when it changes what uploads do: asking for what it already reads as (off when unset or
 * unreadable) writes nothing and keeps its time. Answers the setting as it now reads.
 */
export async function changeVirusCheck(
  db: AppDb,
  request: VirusCheckRequest,
  context: WriteContext,
): Promise<VirusCheckResponse> {
  // Writers run one at a time (`writeTx`), so the read below sees every earlier change.
  return writeTx(db, async (tx) => {
    const current = await readVirusCheck(tx, context.log);
    if (current.refuseUnavailable === request.refuseUnavailable) return current;
    const changedAt = context.at.toISOString();
    await writeOpsSetting(
      tx,
      'virusCheck',
      { refuseUnavailable: request.refuseUnavailable, changedAt, changedBy: context.actorUserId },
      'ops.virus_check_changed',
      context,
    );
    return { refuseUnavailable: request.refuseUnavailable, changedAt };
  });
}

/** A refused upload as the review list shows it; an item no longer found has an empty title. */
export function refusedUploadView(record: RefusedUploadRecord): RefusedUpload {
  return {
    id: record.id,
    fileName: record.fileName,
    sha256: record.sha256,
    size: record.size,
    threat: record.threat,
    antivirus: record.antivirus,
    place: record.place,
    itemId: record.itemId,
    itemTitle: record.itemTitle ?? '',
    uploadedBy: record.uploadedBy,
    uploadedAt: record.uploadedAt,
    reviewedAt: record.reviewedAt,
    reviewedBy: record.reviewedBy,
  };
}

/** Every refused upload, newest first. */
export async function refusedUploads(db: Queryable): Promise<RefusedUpload[]> {
  return (await listRefused(db)).map(refusedUploadView);
}

const NOT_FOUND_MESSAGE = 'No refused upload has that id.';

/**
 * Marks refused upload `id` reviewed by the caller, auditing `upload.refusal_reviewed` once.
 * One already reviewed answers as it stands, with no event; an unknown id is 404 `not_found`.
 */
export async function reviewRefusedUpload(
  db: AppDb,
  id: string,
  context: WriteContext,
): Promise<RefusedUpload> {
  const outcome = await writeTx(db, async (tx) => {
    const marked = await markReviewed(tx, id, context.actorUserId, context.at);
    if (marked === null) return null;
    if (marked === 'already') {
      const found = (await listRefused(tx)).find((record) => record.id === id);
      return found === undefined ? null : refusedUploadView(found);
    }
    await recordAudit(tx, {
      at: context.at,
      actorUserId: context.actorUserId,
      action: 'upload.refusal_reviewed',
      entityType: 'refused_upload',
      entityId: id,
      before: { reviewedAt: null, reviewedBy: null },
      after: { reviewedAt: marked.reviewedAt, reviewedBy: context.actorUserId },
      requestId: context.requestId,
    });
    return refusedUploadView(marked);
  });
  if (outcome === null) throw new AppError('not_found', NOT_FOUND_MESSAGE);
  return outcome;
}

/** Each stored file found with a threat, with every evidence and policy version that holds it. */
export async function blockedFiles(db: Queryable): Promise<BlockedFile[]> {
  return (await threatFiles(db)).map((file) => ({
    sha256: file.sha256,
    threat: file.threat,
    antivirus: file.antivirus,
    checkedAt: file.checkedAt,
    uses: file.uses,
  }));
}
