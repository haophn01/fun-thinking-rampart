import { z } from 'zod';
import { userRefSchema } from './common';
import { sha256Schema } from './files';

export const AUDIT_ACTIONS = [
  'user.created',
  'user.updated',
  'user.password_reset',
  'auth.signed_in',
  'auth.signed_out',
  'auth.locked_out',
  'assessment.created',
  'assessment.updated',
  'objective_result.updated',
  'requirement_state.updated',
  'poam_item.created',
  'poam_item.updated',
  'poam_item.closed',
  'evidence.created',
  'evidence.updated',
  'evidence.links_updated',
  'evidence.version_added',
  'policy.created',
  'policy.updated',
  'policy.links_updated',
  'policy.version_added',
  'system_profile.updated',
  'ssp_profile.updated',
  'system_role.created',
  'system_role.updated',
  'system_role.removed',
  'asset.created',
  'asset.updated',
  'asset.removed',
  'service_provider.created',
  'service_provider.updated',
  'service_provider.removed',
  'responsibility.updated',
  'diagram_link.created',
  'diagram_link.updated',
  'diagram_link.removed',
  'ssp_revision.created',
  'ssp_approval.created',
  'ssp_approval.updated',
  'ssp_approval.removed',
  'auth.password_changed',
  'auth.session_locked',
  'auth.session_unlocked',
  'auth.notice_acknowledged',
  'settings.updated',
  'auth.mfa_enrolled',
  'auth.mfa_verified',
  'user.mfa_reset',
  'ops.helper_updated',
  'ops.wizard_step_done',
  'ops.wizard_finished',
  'ops.backup_place_changed',
  'ops.backup_started',
  'ops.recovery_sheet_started',
  'ops.recovery_sheet_confirmed',
  'ops.recovery_sheet_checked',
  'ops.recovery_sheet_helper_copy',
  'ops.restore_started',
  'ops.update_checked',
  'ops.update_failure_dismissed',
  'ops.cui_files_changed',
  'ops.ai_changed',
  'ssp.ai_draft_accepted',
  'ssp.ai_draft_discarded',
  /** The system's 30-day purge of discarded drafts: no actor, `after` is `{ count, cutoff }`. */
  'ssp.ai_drafts_purged',
  /**
   * `pnpm admin:reset-password` on the Rampart computer: no actor, no before or after (never the
   * password or its hash).
   */
  'user.password_reset_local',
  /** The PC's antivirus found a threat in an upload: on `refused_upload`, nothing stored. */
  'upload.threat_refused',
  /**
   * No antivirus answered and the setting refuses unchecked files: on the evidence item or policy
   * it was for, nothing stored.
   */
  'upload.unchecked_refused',
  /** An admin marked a refused upload reviewed. */
  'upload.refusal_reviewed',
  /** A re-check found a threat in a stored file (`stored_file`): its download is blocked. */
  'file.threat_found',
  /** A re-check found a once-blocked stored file clean again. */
  'file.threat_cleared',
  /** The virus check setting (`ops_settings` key `virusCheck`). */
  'ops.virus_check_changed',
  /** A re-check pass of every stored file ended (`ops_settings` key `fileCheck`). */
  'ops.files_checked',
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export const AUDIT_ENTITY_TYPES = [
  'user',
  'assessment',
  'objective_result',
  'requirement_state',
  /** The entity ID is the row's UUID for these three. */
  'poam_item',
  'evidence_item',
  'policy',
  /** The entity ID is the assessment ID: one profile per assessment. */
  'system_profile',
  /** The entity ID is the assessment ID: one SSP profile per assessment. */
  'ssp_profile',
  /** The entity ID is the row's UUID, except for `responsibility`. */
  'system_role',
  'asset',
  'service_provider',
  /** The entity ID is the requirement ID: one row per requirement. */
  'responsibility',
  'diagram_link',
  'ssp_revision',
  'ssp_approval',
  /** The entity ID names the setting: `sign_in_notice`. */
  'settings',
  /**
   * The entity ID is the `ops_settings` key (`helper`, `wizard`, `backupPlace`, `recoverySheet`,
   * `updateCheck`, `updateDismissed`, `cuiFiles`, `ai`, `virusCheck`, `fileCheck`), also for the
   * backup and restore events that write none.
   */
  'ops_settings',
  /**
   * The entity ID is the draft's UUID. An accepted draft is recorded on `requirement_state` (the
   * requirement ID), as the statement it wrote. A purge names no one draft: its entity ID is
   * `purge`.
   */
  'ssp_ai_draft',
  /** The entity ID is the refused upload's UUID (its `refused_upload` row; no file is kept). */
  'refused_upload',
  /** The entity ID is the stored file's SHA-256: one file may back several versions. */
  'stored_file',
] as const;
export type AuditEntityType = (typeof AUDIT_ENTITY_TYPES)[number];

/** One append-only audit record. `before` and `after` hold only the changed fields. */
export const auditEventSchema = z.object({
  id: z.number().int(),
  at: z.iso.datetime(),
  actor: userRefSchema.nullable(),
  action: z.enum(AUDIT_ACTIONS),
  entityType: z.enum(AUDIT_ENTITY_TYPES),
  entityId: z.string(),
  before: z.unknown().nullable(),
  after: z.unknown().nullable(),
  requestId: z.string().nullable(),
});
export type AuditEvent = z.infer<typeof auditEventSchema>;

/** `GET /api/audit` query string. Values arrive as strings and are coerced. */
export const auditQuerySchema = z.strictObject({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  before: z.coerce.number().int().min(1).optional(),
  entityType: z.enum(AUDIT_ENTITY_TYPES).optional(),
  entityId: z.string().min(1).max(64).optional(),
});
export type AuditQuery = z.infer<typeof auditQuerySchema>;

/** `GET /api/audit`: newest first; `nextBefore` pages to older events and is `null` at the end. */
export const auditPageSchema = z.object({
  events: z.array(auditEventSchema),
  nextBefore: z.number().int().nullable(),
});
export type AuditPage = z.infer<typeof auditPageSchema>;

/** Why `GET /api/audit/verify` stops at an event. */
export const AUDIT_CHAIN_PROBLEMS = ['unchained', 'prev_mismatch', 'hash_mismatch'] as const;
export type AuditChainProblem = (typeof AUDIT_CHAIN_PROBLEMS)[number];

/**
 * `GET /api/audit/verify`: the chain walked in id order, stopping at the first broken event.
 * `headHash` is the newest event's stored hash (null when there are no events, or the newest has
 * none), for the user to record: removing the newest events can't be detected from the DB alone.
 * `at` and `action` are plain strings because a tampered row may hold anything.
 */
export const auditVerifyResponseSchema = z
  .object({
    ok: z.boolean(),
    checked: z.number().int().min(0),
    total: z.number().int().min(0),
    headHash: sha256Schema.nullable(),
    firstBroken: z
      .object({
        id: z.number().int(),
        at: z.string(),
        action: z.string(),
        problem: z.enum(AUDIT_CHAIN_PROBLEMS),
      })
      .nullable(),
    verifiedAt: z.iso.datetime(),
  })
  .refine((value) => value.ok === (value.firstBroken === null), {
    message: 'ok is true exactly when no event is broken',
  })
  .refine((value) => !value.ok || value.checked === value.total, {
    message: 'an intact chain checks every event',
  });
export type AuditVerifyResponse = z.infer<typeof auditVerifyResponseSchema>;
