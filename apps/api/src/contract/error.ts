import { z } from 'zod';

/** Every error code the api sends today, with its HTTP status in `ERROR_STATUS`. */
export const ERROR_CODES = [
  'not_found',
  'validation_failed',
  'payload_too_large',
  'db_unavailable',
  'internal_error',
  'unauthenticated',
  'invalid_credentials',
  'forbidden',
  'csrf_failed',
  'setup_complete',
  'email_taken',
  'last_admin',
  'unsupported_media_type',
  'too_many_attempts',
  'poam_ineligible',
  'poam_item_exists',
  'poam_item_closed',
  'closeout_not_ready',
  'cui_file_refused',
  'evidence_not_cui',
  'unsupported_file_type',
  'file_integrity_failed',
  'provider_in_use',
  'password_too_common',
  'password_reused',
  'password_change_required',
  'session_locked',
  'notice_not_acknowledged',
  'mfa_required',
  'invalid_mfa_code',
  'mfa_wrong_step',
  'file_refused',
  'wizard_incomplete',
  'trust_unavailable',
  'backup_place_unusable',
  'backups_not_ready',
  'backup_busy',
  'backup_not_found',
  'recovery_words_wrong',
  'recovery_sheet_not_pending',
  'restore_unlock_failed',
  'restore_newer_version',
  'restore_unavailable',
  'restore_task_failed',
  'cui_files_unavailable',
  'ai_unavailable',
  'ai_ollama_not_running',
  'ai_model_missing',
  'ai_off',
  'ai_nothing_to_say',
  'ai_draft_waiting',
  'ai_draft_not_waiting',
  'ai_setting_changed',
  'upload_threat_found',
  'upload_not_checked',
  'file_threat_blocked',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export const ERROR_STATUS = {
  not_found: 404,
  validation_failed: 400,
  payload_too_large: 413,
  db_unavailable: 503,
  internal_error: 500,
  /** No valid session on a protected route. */
  unauthenticated: 401,
  /** Wrong password, unknown email or inactive user: one message for all. */
  invalid_credentials: 401,
  /** The role is not allowed. */
  forbidden: 403,
  /** The CSRF header is missing or wrong. */
  csrf_failed: 403,
  /** Setup was called after a user exists. */
  setup_complete: 409,
  /** The email is already used (case-insensitive). */
  email_taken: 409,
  /** The change would leave no active admin. */
  last_admin: 409,
  /** The body is not `application/json`. */
  unsupported_media_type: 415,
  /** The account is locked; `details.retryAfterSeconds` and a `Retry-After` header say how long. */
  too_many_attempts: 429,
  /** The requirement fails POA&M eligibility; `details.reasons` lists each `{ code, citation }`. */
  poam_ineligible: 409,
  /** An open POA&M item already exists for the requirement; `details.itemId` names it. */
  poam_item_exists: 409,
  /** The POA&M item is closed, so it takes no edit or second closeout. */
  poam_item_closed: 409,
  /** Closeout while the requirement isn't `met`; `details.requirementStatus` says what it is. */
  closeout_not_ready: 409,
  /** A file upload to an evidence item flagged "contains CUI": it may only hold references. */
  cui_file_refused: 409,
  /** A reference version on an evidence item that isn't flagged "contains CUI". */
  evidence_not_cui: 409,
  /** The file name's extension isn't allowed; `details.allowed` lists `UPLOAD_EXTENSIONS`. */
  unsupported_file_type: 415,
  /** A stored file is missing or its bytes no longer match the recorded SHA-256. */
  file_integrity_failed: 500,
  /**
   * Removing a service provider that a responsibility row still names; `details.requirementIds`
   * lists those requirements in catalog order.
   */
  provider_in_use: 409,
  /** A new password is on the bundled common-password list. */
  password_too_common: 400,
  /** A new password matches the current one or a recent one (`PASSWORD_HISTORY_DEPTH`). */
  password_reused: 400,
  /** The password is temporary; only the session routes answer until it is changed. */
  password_change_required: 403,
  /** The session is locked; only lock and unlock answer until it is unlocked. */
  session_locked: 423,
  /** A sign-in while a notice is set, without the current notice's digest. */
  notice_not_acknowledged: 400,
  /** The session still needs two-step sign-in (`mfa` is `enroll` or `challenge`). */
  mfa_required: 403,
  /** The TOTP or recovery code is wrong, already used, or a step at or before the last one. */
  invalid_mfa_code: 401,
  /** The MFA route doesn't fit the user's or session's state (already enrolled, not pending). */
  mfa_wrong_step: 409,
  /**
   * The upload's bytes aren't what its extension says, or it is an unsafe office file. The message
   * is `fileRefusedMessage(...)`; `details` follows `fileRefusedDetailsSchema`.
   */
  file_refused: 415,
  /** Finishing the wizard before every step is done; `details.steps` lists the steps left. */
  wizard_incomplete: 409,
  /** A trust download while Rampart isn't installed, or its root isn't ready yet. */
  trust_unavailable: 404,
  /** The backup place can't be used; `details.reason` says why (`BACKUP_PLACE_REFUSALS`). */
  backup_place_unusable: 400,
  /** Back up now before a backup place and an active Recovery Sheet exist. */
  backups_not_ready: 409,
  /** A backup, test, re-lock or restore is already running: one at a time. */
  backup_busy: 409,
  /** The backup file isn't in the place (or the place isn't there). */
  backup_not_found: 404,
  /** The typed Recovery Sheet words are wrong; `details.positions` lists the wrong ones. */
  recovery_words_wrong: 400,
  /** Confirming a Recovery Sheet that isn't the pending one. */
  recovery_sheet_not_pending: 409,
  /** Neither the words nor the password opened the backup. */
  restore_unlock_failed: 400,
  /** The backup comes from a newer Rampart than this one. */
  restore_newer_version: 409,
  /** The setup restore routes once the first admin exists, or outside an installed Rampart. */
  restore_unavailable: 404,
  /** The restore was staged, but the Windows task that applies it wouldn't start. */
  restore_task_failed: 500,
  /** Changing the CUI files setting outside a Rampart installed by Setup. */
  cui_files_unavailable: 404,
  /** Changing the AI setting outside a Rampart installed by Setup. */
  ai_unavailable: 404,
  /** Turning AI on, or changing its model while on, when Ollama doesn't answer on this PC. */
  ai_ollama_not_running: 409,
  /** Turning AI on, or changing its model while on, when Ollama doesn't have the model. */
  ai_model_missing: 409,
  /** Queueing or running drafts while AI is off (or this Rampart isn't installed). */
  ai_off: 409,
  /** Drafting a requirement with no Met objective and no statement: nothing to say yet. */
  ai_nothing_to_say: 409,
  /** Drafting a requirement whose draft is waiting for review. */
  ai_draft_waiting: 409,
  /** Accepting or discarding a draft that isn't waiting for that (already decided, or running). */
  ai_draft_not_waiting: 409,
  /** Saving the AI setting when another admin changed it while Rampart was checking Ollama. */
  ai_setting_changed: 409,
  /**
   * The PC's antivirus found a threat in the upload, so nothing was stored; `details` follows
   * `uploadThreatFoundDetailsSchema` (the threat and the SHA-256).
   */
  upload_threat_found: 422,
  /** No antivirus answered and the virus check setting refuses files it can't check. */
  upload_not_checked: 409,
  /** A download of a stored file the PC's antivirus later found a threat in. No byte is sent. */
  file_threat_blocked: 409,
} as const satisfies Record<ErrorCode, number>;

/** The fixed message the api sends, and the web may show as is, for these codes. */
export const ERROR_MESSAGES = {
  password_too_common: 'This password is too common. Choose another.',
  password_reused: 'You used this password recently. Choose another.',
  password_change_required: 'Change your password to continue.',
  session_locked: 'Your session is locked. Enter your password to unlock it.',
  notice_not_acknowledged: 'Acknowledge the sign-in notice to continue.',
  mfa_required: 'Finish two-step sign-in to continue.',
  invalid_mfa_code: "That code didn't work. Enter the newest code from your app.",
  mfa_wrong_step: "This two-step sign-in step doesn't apply now. Reload the page.",
} as const satisfies Partial<Record<ErrorCode, string>>;

/**
 * The body of every non-2xx response. `code` is a plain string so a client keeps working when a
 * later api adds a code; compare it against `ERROR_CODES`.
 */
export const errorEnvelopeSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    requestId: z.string(),
    details: z.unknown().optional(),
  }),
});

export type ErrorEnvelope = z.infer<typeof errorEnvelopeSchema>;
