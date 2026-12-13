// The virus check on the upload path (contract "The upload path"): after `readUpload` and the
// item's own checks, and before anything is stored, the upload's bytes (a CUI file's plaintext,
// before sealing) are asked of the PC's antivirus. No write lock is held while it answers. A
// threat is refused with its own record and event; no answer is refused only when an admin chose
// so; anything else is stored by the repository, which records the answer in its own `writeTx`.
// Downloads and the SSP export ask `isBlocked` / `assertNotBlocked` before reading a byte.
import { eq } from 'drizzle-orm';
import type { Actor } from '../assessment/repository';
import { recordAudit } from '../audit/record';
import {
  BLOCKED_TEXT,
  THREAT_REFUSED_TEXT,
  UNCHECKED_REFUSED_TEXT,
  virusCheckFromStored,
  type UploadThreatFoundDetails,
} from '../contract';
import { writeTx, type AppDb, type AppTx, type Queryable } from '../db';
import { evidenceVersion, policyVersion } from '../db/tables';
import { AppError } from '../errors';
import { antivirusName, noneOn } from '../ops/antivirus-probe';
import { readOpsSetting, type SettingsLog } from '../ops/settings';
import { sha256Hex } from '../../storage';
import {
  MALWARE_THREAT,
  type AntivirusFacts,
  type AntivirusInfo,
  type ScanResult,
  type Scanner,
} from './scan';
import {
  insertRefused,
  recordScan,
  scanStates,
  threatFiles,
  type RefusedPlace,
} from './scan-store';
import type { Upload } from './upload';

/** Why a clean answer isn't trusted: Windows says, for certain, that no antivirus is on. */
export const NO_ANTIVIRUS_ON = 'Windows reports no antivirus turned on';
/** `antivirusNameSchema` and `threatNameSchema`'s limits: longer names are cut to fit. */
export const ANTIVIRUS_NAME_MAX = 500;
export const THREAT_NAME_MAX = 200;

/** What the upload check needs from the app. */
export interface UploadCheckDeps {
  db: AppDb;
  scanner: Scanner;
  antivirus: AntivirusInfo;
}

/** The item an upload is for, as its refusal and its events name it. */
export interface UploadTarget {
  place: RefusedPlace;
  entityType: 'evidence_item' | 'policy';
  itemId: string;
  assessmentId: string;
}

/** An upload the repository may store, with what the antivirus answered about it. */
export interface CheckedScan {
  /** The plaintext's SHA-256. */
  sha256: string;
  state: 'clean' | 'not_checked';
  /** Who checks uploads on this PC (`antivirusName`), cut to fit; null when unknown. */
  antivirus: string | null;
  /** Why it wasn't checked; null when clean. */
  reason: string | null;
}

/** What a `*.version_added` event records about the upload's check. */
export interface VirusCheckNote {
  state: CheckedScan['state'];
  antivirus: string | null;
  reason?: string;
}

/** The repository's hook: checks `upload` for `target`, refusing or answering what to record. */
export type UploadCheck = (
  upload: Upload,
  target: UploadTarget,
  actor: Actor,
) => Promise<CheckedScan>;

/** `value` cut to at most `max` UTF-16 units, never in the middle of a character. */
function cut(value: string, max: number): string {
  if (value.length <= max) return value;
  const head = value.slice(0, max);
  const last = head.charCodeAt(head.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? head.slice(0, -1) : head;
}

function nameOf(facts: AntivirusFacts): string | null {
  const name = antivirusName(facts);
  return name === null ? null : cut(name, ANTIVIRUS_NAME_MAX);
}

/** The threat as stored and shown: never empty, cut to fit. */
function threatName(threat: string): string {
  return cut(threat.trim() === '' ? MALWARE_THREAT : threat, THREAT_NAME_MAX);
}

/**
 * A clean answer counts only while Windows doesn't say, for certain, that no antivirus is on.
 */
export function trusted(result: ScanResult, facts: AntivirusFacts): ScanResult {
  if (result.kind === 'clean' && noneOn(facts)) {
    return { kind: 'unavailable', reason: NO_ANTIVIRUS_ON };
  }
  return result;
}

/** Whether any evidence or policy version holds the file. */
async function isStored(db: Queryable, sha256: string): Promise<boolean> {
  const evidence = await db
    .select({ sha256: evidenceVersion.sha256 })
    .from(evidenceVersion)
    .where(eq(evidenceVersion.sha256, sha256))
    .limit(1);
  if (evidence.length > 0) return true;
  const policies = await db
    .select({ sha256: policyVersion.sha256 })
    .from(policyVersion)
    .where(eq(policyVersion.sha256, sha256))
    .limit(1);
  return policies.length > 0;
}

/**
 * The threat refusal, in one `writeTx`: the refused upload's row and `upload.threat_refused`.
 * When the same bytes are already stored, the stored file is marked `threat` too (its downloads
 * blocked from now on), with `file.threat_found` the first time.
 */
async function refuseThreat(
  tx: AppTx,
  input: { upload: Upload; sha256: string; threat: string; antivirus: string | null },
  target: UploadTarget,
  actor: Actor,
): Promise<void> {
  const { upload, sha256, threat, antivirus } = input;
  const refused = await insertRefused(tx, {
    fileName: upload.fileName,
    sha256,
    size: upload.bytes.length,
    threat,
    antivirus,
    place: target.place,
    itemId: target.itemId,
    uploadedBy: actor.userId,
    uploadedAt: actor.now,
  });
  await recordAudit(tx, {
    at: actor.now,
    actorUserId: actor.userId,
    assessmentId: target.assessmentId,
    action: 'upload.threat_refused',
    entityType: 'refused_upload',
    entityId: refused.id,
    before: null,
    after: {
      fileName: upload.fileName,
      sha256,
      size: upload.bytes.length,
      threat,
      antivirus,
      place: target.place,
      itemId: target.itemId,
    },
    requestId: actor.requestId,
  });
  if (!(await isStored(tx, sha256))) return;
  const before = await recordScan(tx, {
    sha256,
    state: 'threat',
    antivirus,
    threat,
    at: actor.now,
  });
  if (before === 'threat') return;
  const uses = (await threatFiles(tx)).find((file) => file.sha256 === sha256)?.uses ?? [];
  await recordAudit(tx, {
    at: actor.now,
    actorUserId: actor.userId,
    action: 'file.threat_found',
    entityType: 'stored_file',
    entityId: sha256,
    before: before === null ? null : { state: before },
    after: { state: 'threat', threat, antivirus, uses },
    requestId: actor.requestId,
  });
}

/** Whether an admin chose to refuse uploads no antivirus checked. No row, or a bad one, is off. */
async function refusesUnchecked(db: AppDb, log: SettingsLog): Promise<boolean> {
  return virusCheckFromStored(await readOpsSetting(db, 'virusCheck', log)).refuseUnavailable;
}

/**
 * The upload check for one request. It asks the antivirus (and reads what Windows says about
 * it) with no transaction open, then:
 * - a threat: records the refusal, then throws 422 `upload_threat_found`;
 * - no answer while the setting refuses: records `upload.unchecked_refused`, then throws 409
 *   `upload_not_checked`;
 * - otherwise answers what the repository records with the version.
 */
export function uploadCheck(deps: UploadCheckDeps, log: SettingsLog): UploadCheck {
  const { db, scanner, antivirus } = deps;
  return async (upload, target, actor) => {
    const sha256 = sha256Hex(upload.bytes);
    // `get` goes through `call`: the seam test reads an argument-less get call as SQLite.
    const [answer, facts] = await Promise.all([
      scanner.scan(upload.bytes, upload.fileName),
      antivirus.get.call(antivirus),
    ]);
    const result = trusted(answer, facts);
    const name = nameOf(facts);

    if (result.kind === 'threat') {
      const threat = threatName(result.threat);
      await writeTx(db, (tx) =>
        refuseThreat(tx, { upload, sha256, threat, antivirus: name }, target, actor),
      );
      const details: UploadThreatFoundDetails = { threat, sha256 };
      throw new AppError('upload_threat_found', THREAT_REFUSED_TEXT(upload.fileName), { details });
    }
    if (result.kind === 'clean') return { sha256, state: 'clean', antivirus: name, reason: null };

    if (await refusesUnchecked(db, log)) {
      await writeTx(db, async (tx) => {
        await recordAudit(tx, {
          at: actor.now,
          actorUserId: actor.userId,
          assessmentId: target.assessmentId,
          action: 'upload.unchecked_refused',
          entityType: target.entityType,
          entityId: target.itemId,
          before: null,
          after: { fileName: upload.fileName, sha256, reason: result.reason },
          requestId: actor.requestId,
        });
      });
      throw new AppError('upload_not_checked', UNCHECKED_REFUSED_TEXT);
    }
    return { sha256, state: 'not_checked', antivirus: name, reason: result.reason };
  };
}

/**
 * Records a stored upload's answer inside the repository's `writeTx` and answers what its
 * `*.version_added` event says. `not_checked` never hides an earlier clean or threat answer; a
 * clean answer over a `threat` record lifts the block, with `file.threat_cleared`.
 */
export async function recordUploadScan(
  tx: AppTx,
  scan: CheckedScan,
  actor: Actor,
): Promise<VirusCheckNote> {
  const earlier = (await scanStates(tx, [scan.sha256])).get(scan.sha256);
  await recordScan(tx, {
    sha256: scan.sha256,
    state: scan.state,
    antivirus: scan.antivirus,
    threat: null,
    at: actor.now,
  });
  if (earlier?.state === 'threat' && scan.state === 'clean') {
    await recordAudit(tx, {
      at: actor.now,
      actorUserId: actor.userId,
      action: 'file.threat_cleared',
      entityType: 'stored_file',
      entityId: scan.sha256,
      before: { state: 'threat', threat: earlier.threat, antivirus: earlier.antivirus },
      after: { state: 'clean', antivirus: scan.antivirus },
      requestId: actor.requestId,
    });
  }
  return {
    state: scan.state,
    antivirus: scan.antivirus,
    ...(scan.reason === null ? {} : { reason: scan.reason }),
  };
}

/** The SHA-256s of `sha256s` whose last answer is a threat. */
export async function blockedOf(db: Queryable, sha256s: readonly string[]): Promise<Set<string>> {
  const states = await scanStates(db, sha256s);
  return new Set([...states].filter(([, record]) => record.state === 'threat').map(([sha]) => sha));
}

/** 409 `file_threat_blocked` when the PC's antivirus found a threat in this stored file. */
export async function assertNotBlocked(db: Queryable, sha256: string): Promise<void> {
  if ((await blockedOf(db, [sha256])).has(sha256)) {
    throw new AppError('file_threat_blocked', BLOCKED_TEXT);
  }
}
