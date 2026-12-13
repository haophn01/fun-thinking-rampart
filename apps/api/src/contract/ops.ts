import { z } from 'zod';
import { aiStoredSettingSchema } from './ai';
import { sha256Schema } from './files';
import { fileCheckSettingSchema, virusCheckSettingSchema } from './virus-check';

// The ops api (`/api/ops/*`): Get help, the shop's helper, the first-run wizard's progress, the
// status page and the trust downloads. Every shape both sides share lives here; the api answers
// in these words and the web shows them.

// ---------- plain words ----------

/**
 * Words no main screen, and no status `line`, `title` or `text`, may show (in any case, as a whole
 * word). Text inside "Details for your IT helper", and an address shown as an address, are exempt.
 */
export const PLAIN_WORDS_BANNED = [
  'certificate',
  'SSL',
  'TLS',
  'HTTPS',
  'port',
  'database',
  'Postgres',
  'Caddy',
  'service',
  'firewall',
  'DNS',
  'IP address',
  'root',
  'CA',
] as const;

/** Escapes a word for a regular expression. */
function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * One pattern per banned word: the whole word in any case, its spaces matching any run of
 * whitespace, and its plain plural (`ports`, `services`) counted as the word.
 */
const BANNED_PATTERNS = PLAIN_WORDS_BANNED.map((word) => ({
  word,
  pattern: new RegExp(
    `(?<![\\p{L}\\p{N}])${escapeRegExp(word).replace(/ /g, '\\s+')}(?:e?s)?(?![\\p{L}\\p{N}])`,
    'iu',
  ),
}));

/** The banned words `text` holds, in `PLAIN_WORDS_BANNED` order; empty for plain text. */
export function bannedWordsIn(text: string): string[] {
  return BANNED_PATTERNS.filter(({ pattern }) => pattern.test(text)).map(({ word }) => word);
}

// ---------- Get help and the helper ----------

/** One of the project's public help links. Only https. */
export const helpLinkSchema = z.object({
  label: z.string().min(1),
  url: z.url({ protocol: /^https$/ }),
});
export type HelpLink = z.infer<typeof helpLinkSchema>;

/**
 * The project's public help links, shown under the helper by Get help. Empty until the public
 * repository exists. No personal contact is ever hard-coded: forks would copy it.
 */
export const PROJECT_HELP_LINKS: readonly HelpLink[] = [];

/**
 * Where USER-GUIDE.md is published, for links to its sections (the sign-in page's "Forgot your
 * password?"). Null until the public repository exists; the pages then name the section in words.
 */
export const USER_GUIDE_URL: string | null = null;

/** Control characters (C0, DEL and C1), refused in the helper's fields. */
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

/** Trims, NFC-normalizes, and turns a blank into null. */
function blankToNull(value: string): string | null {
  const trimmed = value.normalize('NFC').trim();
  return trimmed === '' ? null : trimmed;
}

/** A helper field: a string, trimmed and NFC, where blank means none (`null`). */
function helperField(check: z.ZodType<string, string>) {
  return z.string().transform(blankToNull).pipe(check.nullable()).nullable();
}

const noControl = (value: string) => !CONTROL.test(value);

/** 1 to 100 characters after trimming and NFC, with no control characters. */
export const helperNameSchema = z
  .string()
  .min(1)
  .max(100)
  .refine(noControl, { message: 'A name can’t hold control characters' });

/** 3 to 40 of digits, spaces and `+ ( ) . -`, with at least one digit. */
export const helperPhoneSchema = z
  .string()
  .regex(/^[0-9+().\- ]{3,40}$/, { message: 'Use 3 to 40 digits, spaces and + ( ) . -' })
  .refine((value) => /[0-9]/.test(value), { message: 'A phone number needs a digit' });

/** At most 254 characters, `local@domain`, with no spaces or control characters. */
export const helperEmailSchema = z
  .string()
  .max(254)
  .regex(/^[^\s@]+@[^\s@]+$/, { message: 'Use an email address like name@example.com' })
  .refine(noControl, { message: 'An email address can’t hold control characters' });

/** The shop's helper as stored and answered: each field set or null, never all null. */
export const helperSchema = z.object({
  name: z.string().nullable(),
  phone: z.string().nullable(),
  email: z.string().nullable(),
});
export type Helper = z.infer<typeof helperSchema>;

/** A name needs a way to reach them. */
function nameHasContact(helper: Helper, ctx: z.RefinementCtx): void {
  if (helper.name !== null && helper.phone === null && helper.email === null) {
    ctx.addIssue({
      code: 'custom',
      path: ['phone'],
      message: 'Add a phone number or an email address for this person',
    });
  }
}

/**
 * `PUT /api/ops/helper` (admin): every key is required, each `string | null`. Blanks are trimmed
 * to null; all three null clears the helper.
 */
export const updateHelperRequestSchema = z
  .strictObject({
    name: helperField(helperNameSchema),
    phone: helperField(helperPhoneSchema),
    email: helperField(helperEmailSchema),
  })
  .superRefine(nameHasContact);
export type UpdateHelperRequest = z.infer<typeof updateHelperRequestSchema>;

/** `GET /api/ops/help` (public, signed out too). */
export const helpResponseSchema = z.object({
  helper: helperSchema.nullable(),
  links: z.array(helpLinkSchema),
});
export type HelpResponse = z.infer<typeof helpResponseSchema>;

/** `PUT /api/ops/helper`: the helper as stored, or null when cleared. */
export const helperResponseSchema = z.object({ helper: helperSchema.nullable() });
export type HelperResponse = z.infer<typeof helperResponseSchema>;

// ---------- the first-run wizard ----------

/**
 * Every wizard step, in order: the stored progress and the answers use these. `account` and
 * `two-step` are done for any full admin session.
 */
export const WIZARD_STEP_IDS = [
  'account',
  'two-step',
  'helper',
  'backup-place',
  'recovery-sheet',
  'trust',
] as const;
export type WizardStepId = (typeof WIZARD_STEP_IDS)[number];
/** A wizard step's id (the same as `WizardStepId`). */
export type WizardStep = WizardStepId;

/**
 * The steps the wizard shows and needs before it finishes, in order: every step. Look a step up
 * by its id, never by its position or the count.
 */
export const WIZARD_STEPS = WIZARD_STEP_IDS;

/**
 * The steps `POST /api/ops/wizard/steps/:step` marks done. The backup steps are marked by their
 * own routes, once the place is saved and the sheet confirmed.
 */
export const WIZARD_MARKABLE_STEPS = ['helper', 'trust'] as const satisfies readonly WizardStep[];
export type WizardMarkableStep = (typeof WIZARD_MARKABLE_STEPS)[number];

/** `POST /api/ops/wizard/steps/:step`'s params. */
export const wizardStepParamSchema = z.strictObject({ step: z.enum(WIZARD_MARKABLE_STEPS) });

/**
 * `GET /api/ops/wizard` (admin), and the answer of its two writes. `required` is true only for an
 * installed Rampart whose wizard isn't finished. `steps` lists `WIZARD_STEPS` in order.
 */
export const wizardResponseSchema = z.object({
  required: z.boolean(),
  steps: z.array(z.object({ id: z.enum(WIZARD_STEP_IDS), done: z.boolean() })),
  finishedAt: z.iso.datetime().nullable(),
});
export type WizardResponse = z.infer<typeof wizardResponseSchema>;

/** `details` of 409 `wizard_incomplete`: the steps not done yet, in `WIZARD_STEPS` order. */
export const wizardIncompleteDetailsSchema = z.object({
  steps: z.array(z.enum(WIZARD_STEP_IDS)).min(1),
});
export type WizardIncompleteDetails = z.infer<typeof wizardIncompleteDetailsSchema>;

// ---------- small shapes ----------

/** `bytes` bytes as lower-case hex. */
const hexOf = (bytes: number) => z.string().regex(new RegExp(`^[0-9a-f]{${String(bytes * 2)}}$`));

/** A Rampart version as install.json, a backup and a release name it: `1.0.0`. */
export const rampartVersionSchema = z.string().regex(/^[0-9A-Za-z.+-]{1,64}$/);

/** An https address, the only kind the update check takes or gives. */
const httpsUrlSchema = z.url({ protocol: /^https$/ });

/** A count: rows, files, bytes. */
const countSchema = z.number().int().min(0);

// ---------- backups: the file (format 1) ----------

/** Why a backup was made. */
export const BACKUP_KINDS = ['daily', 'manual', 'update'] as const;
export type BackupKind = (typeof BACKUP_KINDS)[number];

/** A backup's file name, `Rampart-backup-<YYYYMMDDTHHmmss>Z.rampart` (UTC); never a path. */
export const backupFileNameSchema = z.string().regex(/^Rampart-backup-\d{8}T\d{6}Z\.rampart$/);

/** The database's migrations as a backup records them: how many ran, and their hash. */
export const databaseSchemaStampSchema = z.object({
  applied: countSchema,
  hash: sha256Schema,
});

/** The scrypt settings a slot records: N a power of two in 2^14–2^20, r 1–32, p 1–16. */
export const backupKdfSchema = z.object({
  name: z.literal('scrypt'),
  N: z
    .number()
    .int()
    .min(2 ** 14)
    .max(2 ** 20)
    .refine((n) => (n & (n - 1)) === 0, { message: 'N must be a power of two' }),
  r: z.number().int().min(1).max(32),
  p: z.number().int().min(1).max(16),
  salt: hexOf(16),
});
export type BackupKdf = z.infer<typeof backupKdfSchema>;

const slotParts = { kdf: backupKdfSchema, nonce: hexOf(12), wrapped: hexOf(48) };

/**
 * One way into a backup: the data key, wrapped under a key from the Recovery Sheet's words
 * (`sheet`, by the sheet's id) or from the backup password (`password`, by the password's id).
 */
export const backupSlotSchema = z.discriminatedUnion('method', [
  z.object({ method: z.literal('sheet'), id: z.uuid(), ...slotParts }),
  z.object({ method: z.literal('password'), id: hexOf(8), ...slotParts }),
]);
export type BackupSlot = z.infer<typeof backupSlotSchema>;

/** The part of a backup's header its slots and chunks are bound to (`fixedHash`). */
export const backupFixedSchema = z.object({
  backupId: z.uuid(),
  installId: z.uuid(),
  createdAt: z.iso.datetime(),
  kind: z.enum(BACKUP_KINDS),
  rampartVersion: rampartVersionSchema,
  schema: databaseSchemaStampSchema,
  cipher: z.literal('aes-256-gcm'),
  chunkBytes: z.literal(1048576),
  noncePrefix: hexOf(8),
});

/** A format 1 backup's header JSON (bytes 12+4 to 4095). A newer `format` is `newer_version`. */
export const backupHeaderSchema = z.object({
  format: z.literal(1),
  fixed: backupFixedSchema,
  slots: z
    .array(backupSlotSchema)
    .min(1)
    .max(2)
    .refine((slots) => new Set(slots.map((slot) => slot.method)).size === slots.length, {
      message: 'one slot per method',
    }),
});
export type BackupHeader = z.infer<typeof backupHeaderSchema>;

/**
 * One file in a backup place, read from its header only (`listBackups`). A damaged file has no
 * readable header: its header fields are null.
 */
export const backupListEntrySchema = z.object({
  fileName: backupFileNameSchema,
  backupId: z.uuid().nullable(),
  installId: z.uuid().nullable(),
  createdAt: z.iso.datetime().nullable(),
  kind: z.enum(BACKUP_KINDS).nullable(),
  rampartVersion: rampartVersionSchema.nullable(),
  bytes: countSchema,
  /** Both slots are the current sheet's and password's. */
  sheetCurrent: z.boolean(),
  /** This Rampart's keys open it without anyone typing. */
  opensHere: z.boolean(),
  damaged: z.boolean(),
});
export type BackupListEntry = z.infer<typeof backupListEntrySchema>;

// ---------- backups: the engine (`backup.js`) ----------

/** The engine's commands. */
export const ENGINE_COMMANDS = ['run', 'test', 'relock', 'list', 'stage-restore'] as const;
export type EngineCommand = (typeof ENGINE_COMMANDS)[number];

/** Every code the engine's last line, or the app's runner, can fail with. */
export const ENGINE_ERROR_CODES = [
  'not_set_up',
  'place_unreachable',
  'place_full',
  'database_unreachable',
  'busy',
  'unlock_failed',
  'lock_unreadable',
  'backup_damaged',
  'newer_version',
  'not_found',
  'internal',
] as const;
export type EngineErrorCode = (typeof ENGINE_ERROR_CODES)[number];

/** A progress line the engine prints before its last line: `{"phase":"unlocked"}`. */
export const engineProgressSchema = z.object({ phase: z.string().min(1).max(64) });
export type EngineProgress = z.infer<typeof engineProgressSchema>;

/** What each command answers in `result` when it worked. */
export const engineResultSchemas = {
  run: z.object({ file: backupFileNameSchema, backupId: z.uuid(), bytes: countSchema }),
  test: z.object({ backupId: z.uuid(), tables: countSchema, files: countSchema }),
  relock: z.object({ relocked: countSchema, current: countSchema, pending: countSchema }),
  list: z.object({ backups: z.array(backupListEntrySchema) }),
  'stage-restore': z.object({
    backupId: z.uuid(),
    rampartVersion: rampartVersionSchema,
    stagedAt: z.iso.datetime(),
  }),
} as const satisfies Record<EngineCommand, z.ZodType>;
export type EngineResult<C extends EngineCommand> = z.infer<(typeof engineResultSchemas)[C]>;

/**
 * The engine's last stdout line: it worked (`result`, checked against `engineResultSchemas`), or
 * a code and plain words for the shop. Exit 0 goes with `ok: true`, exit 1 with `ok: false`.
 */
export const engineResultLineSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), command: z.enum(ENGINE_COMMANDS), result: z.unknown() }),
  z.object({
    ok: z.literal(false),
    command: z.enum(ENGINE_COMMANDS),
    code: z.enum(ENGINE_ERROR_CODES),
    message: z.string().min(1).max(2000),
  }),
]);

/** The six Recovery Sheet words as the shop typed them (the engine reads them as E1's rules say). */
const typedWordsSchema = z.array(z.string().min(1).max(100)).length(6);

/**
 * How a backup is opened: the Recovery Sheet's six words, the backup password, or this Rampart's
 * own keys. The engine reads it only on stdin, as JSON.
 */
export const engineSecretSchema = z.discriminatedUnion('method', [
  z.strictObject({ method: z.literal('sheet'), words: typedWordsSchema }),
  z.strictObject({ method: z.literal('password'), password: z.string().min(1).max(200) }),
  z.strictObject({ method: z.literal('this-computer') }),
]);
export type EngineSecret = z.infer<typeof engineSecretSchema>;

/** The last backup attempt: a file when it worked, a code and words when it didn't. */
export const engineLastBackupSchema = z
  .object({
    at: z.iso.datetime(),
    outcome: z.enum(['ok', 'failed']),
    kind: z.enum(BACKUP_KINDS),
    file: backupFileNameSchema.nullable(),
    bytes: countSchema.nullable(),
    code: z.enum(ENGINE_ERROR_CODES).nullable(),
    message: z.string().nullable(),
  })
  .refine(
    (last) =>
      last.outcome === 'ok'
        ? last.file !== null && last.bytes !== null && last.code === null
        : last.code !== null,
    { message: 'a good backup has its file; a failed one has its code' },
  );

/** The newest backup that was made and verified. */
export const engineLastGoodSchema = z.object({
  at: z.iso.datetime(),
  file: backupFileNameSchema,
  backupId: z.uuid(),
});

/** The last test restore. */
export const engineLastTestSchema = z
  .object({
    at: z.iso.datetime(),
    outcome: z.enum(['ok', 'failed']),
    backupId: z.uuid().nullable(),
    code: z.enum(ENGINE_ERROR_CODES).nullable(),
    message: z.string().nullable(),
  })
  .refine(
    (last) =>
      last.outcome === 'ok' ? last.backupId !== null && last.code === null : last.code !== null,
    { message: 'a good test names its backup; a failed one has its code' },
  );

/** `<dataDir>\backup\state.json`, written only by the engine. */
export const engineStateSchema = z.object({
  schema: z.literal(1),
  lastBackup: engineLastBackupSchema.nullable(),
  lastGood: engineLastGoodSchema.nullable(),
  lastTest: engineLastTestSchema.nullable(),
  lastGoodTest: z.object({ at: z.iso.datetime(), backupId: z.uuid() }).nullable(),
  relock: z
    .object({ at: z.iso.datetime(), outcome: z.enum(['ok', 'failed']), pending: countSchema })
    .nullable(),
});
export type EngineState = z.infer<typeof engineStateSchema>;

// ---------- restore and update files ----------

/** How a staged backup was opened. */
export const UNLOCK_METHODS = ['sheet', 'password', 'this-computer'] as const;

/**
 * `<dataDir>\restore\staged\staged.json`, written by `stage-restore` and read by the restore
 * task. `schema` is the backup's migrations, as in its manifest (the file has no version key of
 * its own); a table is named `<table>` or `<schema>.<table>`.
 */
export const stagedRestoreSchema = z.object({
  backupId: z.uuid(),
  createdAt: z.iso.datetime(),
  rampartVersion: rampartVersionSchema,
  schema: databaseSchemaStampSchema,
  tables: z.record(
    z.string().regex(/^(?:[a-z_][a-z0-9_]{0,62}\.)?[a-z_][a-z0-9_]{0,62}$/),
    countSchema,
  ),
  files: z.array(z.object({ sha256: sha256Schema, bytes: countSchema })),
  stagedAt: z.iso.datetime(),
  unlockedWith: z.enum(UNLOCK_METHODS),
});
export type StagedRestore = z.infer<typeof stagedRestoreSchema>;

/**
 * How the restore task ended: the backup is in use (`restored`), the data was put back as it was
 * (`rolled-back`), the data couldn't all be put back (`not-put-back`, the worst: every screen
 * shows it as an error), or nothing was changed (`refused`). `not-put-back` came after the
 * others, so an older result.json never holds it.
 */
export const RESTORE_OUTCOMES = ['restored', 'rolled-back', 'not-put-back', 'refused'] as const;
export type RestoreOutcome = (typeof RESTORE_OUTCOMES)[number];

/** `<dataDir>\restore\result.json`, the restore task's outcome in plain words. */
export const restoreResultFileSchema = z.object({
  schema: z.literal(1),
  outcome: z.enum(RESTORE_OUTCOMES),
  backupId: z.uuid().nullable(),
  at: z.iso.datetime(),
  message: z.string().min(1),
  /**
   * `true` when this outcome recovered a restore that was cut short (a power cut, a crash);
   * absent otherwise, as in every file written before the restore journal.
   */
  cutShort: z.literal(true).optional(),
});
export type RestoreResultFile = z.infer<typeof restoreResultFileSchema>;

/**
 * `<dataDir>\config\update-result.json`, the last update's outcome: `reason` in plain words
 * when it rolled back, and the backup file made before it (null when backups weren't set up).
 */
export const updateResultFileSchema = z.object({
  schema: z.literal(1),
  outcome: z.enum(['updated', 'rolled-back']),
  from: rampartVersionSchema,
  to: rampartVersionSchema,
  at: z.iso.datetime(),
  reason: z.string().min(1).nullable(),
  backup: backupFileNameSchema.nullable(),
});
export type UpdateResultFile = z.infer<typeof updateResultFileSchema>;

// ---------- the settings the ops api keeps (`ops_settings`) ----------

/** Where backups go: a USB drive, a folder on another computer, or another place. */
export const BACKUP_PLACE_KINDS = ['usb', 'network', 'folder'] as const;
export type BackupPlaceKind = (typeof BACKUP_PLACE_KINDS)[number];

/** The longest backup place, in characters. */
export const BACKUP_PLACE_MAX_LENGTH = 200;

/** The saved backup place. */
export const backupPlaceSchema = z.object({
  kind: z.enum(BACKUP_PLACE_KINDS),
  path: z.string().min(1).max(BACKUP_PLACE_MAX_LENGTH),
  savedAt: z.iso.datetime(),
});
export type BackupPlace = z.infer<typeof backupPlaceSchema>;

/** What Check for updates found. */
export const UPDATE_CHECK_STATES = ['up-to-date', 'available', 'offline', 'unavailable'] as const;
export type UpdateCheckState = (typeof UPDATE_CHECK_STATES)[number];

/** A dismissed update problem: when, and the `at` of the result it dismissed. */
export const updateDismissedSchema = z.object({
  at: z.iso.datetime(),
  resultAt: z.iso.datetime().nullable(),
});

/** The CUI files setting as stored: on or off, when it last changed, and who changed it. */
export const cuiFilesSettingSchema = z.object({
  on: z.boolean(),
  changedAt: z.iso.datetime(),
  changedBy: z.string().min(1).max(64),
});
export type CuiFilesSetting = z.infer<typeof cuiFilesSettingSchema>;

/** The value stored under each `ops_settings` key, as JSON. */
export const opsSettingSchemas = {
  /** The shop's helper, or null once cleared. */
  helper: helperSchema.nullable(),
  /** The wizard's progress: the steps marked done, and when it finished. */
  wizard: z.object({
    done: z.array(z.enum(WIZARD_STEP_IDS)),
    finishedAt: z.iso.datetime().nullable(),
  }),
  /** Where backups go. */
  backupPlace: backupPlaceSchema,
  /** The active Recovery Sheet: confirmed, last checked, and the helper's copy printed. */
  recoverySheet: z.object({
    sheetId: z.uuid(),
    confirmedAt: z.iso.datetime(),
    checkedAt: z.iso.datetime(),
    helperCopyAt: z.iso.datetime().nullable(),
  }),
  /** The last Check for updates. */
  updateCheck: z.object({
    checkedAt: z.iso.datetime(),
    state: z.enum(UPDATE_CHECK_STATES),
    latest: rampartVersionSchema.nullable(),
    url: httpsUrlSchema.nullable(),
  }),
  /** The last failed update the shop said OK to. */
  updateDismissed: updateDismissedSchema,
  /** Whether CUI evidence items may hold files (sealed with the master key). No row is off. */
  cuiFiles: cuiFilesSettingSchema,
  /**
   * AI drafts: on, the quiet hours, the model, when and by whom. No row, or an unreadable one, reads
   * as `AI_SETTING_DEFAULT` (off); effective on also needs an installed Rampart.
   */
  ai: aiStoredSettingSchema,
  /**
   * "Refuse uploads when no antivirus can check them". No row, or an unreadable one, reads as off
   * (`virusCheckFromStored`).
   */
  virusCheck: virusCheckSettingSchema,
  /** The last re-check of every stored file ("Check all files now" or the night pass). */
  fileCheck: fileCheckSettingSchema,
} as const;
export type OpsSettingKey = keyof typeof opsSettingSchemas;
export type OpsSettingValue<K extends OpsSettingKey> = z.infer<(typeof opsSettingSchemas)[K]>;

// ---------- the status page ----------

/**
 * The checks, in the order they are shown and the answer is chosen. The two virus checks (sprint
 * scan) come after the Recovery Sheet: a stored file with a threat before no antivirus.
 */
export const STATUS_CHECKS = [
  'running',
  'backup',
  'backup-test',
  'recovery-sheet',
  'stored-files',
  'antivirus',
  'network',
  'disk-encrypted',
  'updates',
] as const;
export type StatusCheckId = (typeof STATUS_CHECKS)[number];

/** The "Show me how" steps a todo can point to; the web holds their words. */
export const STEPS_IDS = [
  'network-private',
  'bitlocker-on',
  'backup-drive',
  'update-install',
  'update-failed',
  'antivirus-on',
] as const;
export type StepsId = (typeof STEPS_IDS)[number];

/** The pages a todo can link to. */
export const STATUS_LINKS = [
  '/backups',
  '/backups/recovery-sheet',
  '/backups/check',
  '/settings/virus-check',
] as const;
export type StatusLink = (typeof STATUS_LINKS)[number];

/** What a todo's button does: show "Show me how" steps, or open one of Rampart's pages. */
export const statusActionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('steps'), steps: z.enum(STEPS_IDS), label: z.string().min(1) }),
  z.object({ kind: z.literal('link'), to: z.enum(STATUS_LINKS), label: z.string().min(1) }),
]);
export type StatusAction = z.infer<typeof statusActionSchema>;

/** GO, NO GO, or — (couldn't tell, or doesn't apply here). */
export const checkStateSchema = z.enum(['go', 'nogo', 'na']);
export type CheckState = z.infer<typeof checkStateSchema>;

/**
 * One check. `line` is plain words; `details` are for the IT helper. `warning` is plain words
 * shown under the line whatever the state (the antivirus check's `ANTIVIRUS_SAMPLE_WARNING`), or
 * null; a check without one (an older api, or a fake) reads it as null.
 */
export const statusCheckSchema = z.object({
  id: z.enum(STATUS_CHECKS),
  state: checkStateSchema,
  line: z.string().min(1),
  details: z.array(z.string()),
  warning: z.string().min(1).nullable().default(null),
});
/** A check as the api builds it: `warning` may be left out (null). Parsed, it is always there. */
export type StatusCheck = z.input<typeof statusCheckSchema>;

/** The one answer on top: All OK, or the first NO GO in check order (never an `na` check). */
export const statusAnswerSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('ok') }),
  z.object({
    kind: z.literal('todo'),
    check: z.enum(STATUS_CHECKS),
    title: z.string().min(1),
    text: z.string().min(1),
    action: statusActionSchema,
  }),
]);
export type StatusAnswer = z.infer<typeof statusAnswerSchema>;

/**
 * How a restore that was cut short ended, from `result.json`: shown on the status page for 7
 * days after it, in the restore task's own plain words.
 */
export const restoreNoticeSchema = restoreResultFileSchema.pick({
  outcome: true,
  at: true,
  message: true,
});
export type RestoreNotice = z.infer<typeof restoreNoticeSchema>;

/**
 * `GET /api/ops/status[?fresh=true]` (any session): the answer, every check in `STATUS_CHECKS`
 * order, "Details for your IT helper" (the version, the mode, the ports, the names and the data
 * folder; never a password or a URL holding one), and how a cut-short restore ended
 * (`restoreNotice`: null when there is nothing to say, and an answer without it reads as null).
 */
export const statusResponseSchema = z.object({
  answer: statusAnswerSchema,
  checks: z.array(statusCheckSchema),
  details: z.array(z.string()),
  restoreNotice: restoreNoticeSchema.nullable().default(null),
});
export type StatusResponse = z.infer<typeof statusResponseSchema>;

/** `GET /api/ops/status`'s query: `fresh=true` asks for a new run of the checks. */
export const statusQuerySchema = z
  .strictObject({ fresh: z.literal('true').optional() })
  .transform((query) => ({ fresh: query.fresh === 'true' }));

// ---------- trusting Rampart on other computers ----------

/** The Windows download: a `.cmd` that adds the root for the signed-in user. */
export const TRUST_WINDOWS_URL = '/api/ops/trust/windows';
/** The root itself, PEM, for Macs, iPhones, iPads and Android. */
export const TRUST_ROOT_URL = '/api/ops/trust/root.crt';

/**
 * `GET /api/ops/trust` (any session). Ready: the address other computers open, the server's names,
 * the root's SHA-256, and the two download file names. Otherwise why not.
 */
export const trustResponseSchema = z.discriminatedUnion('available', [
  z.object({
    available: z.literal(true),
    address: z.string().regex(/^https:\/\/[^\s/]+$/),
    names: z.array(z.string().min(1)).min(1),
    rootSha256: sha256Schema,
    windowsFile: z.string().regex(/^Trust-Rampart-[^\s\\/]+\.cmd$/),
    otherFile: z.string().regex(/^Rampart-[^\s\\/]+\.crt$/),
  }),
  z.object({ available: z.literal(false), reason: z.enum(['not_installed', 'not_ready']) }),
]);
export type TrustResponse = z.infer<typeof trustResponseSchema>;

// ---------- the Backups page (admin) ----------

/** Nothing to show here: outside an installed Rampart. */
const notAvailable = z.object({ available: z.literal(false) });

/**
 * `GET /api/ops/backups`: where backups go and whether it can be reached now, the command the
 * engine is running, the last backup, good backup and test, and the backups in the place.
 */
export const backupsResponseSchema = z.discriminatedUnion('available', [
  z.object({
    available: z.literal(true),
    place: backupPlaceSchema.nullable(),
    placeReachable: z.boolean().nullable(),
    running: z.enum(ENGINE_COMMANDS).nullable(),
    lastBackup: engineLastBackupSchema.nullable(),
    lastGood: engineLastGoodSchema.nullable(),
    lastTest: engineLastTestSchema.nullable(),
    backups: z.array(backupListEntrySchema),
  }),
  notAvailable,
]);
export type BackupsResponse = z.infer<typeof backupsResponseSchema>;

/** A drive this PC sees, for choosing where backups go. Sizes are null when Windows can't tell. */
export const backupDriveSchema = z.object({
  root: z.string().regex(/^[A-Z]:\\$/),
  label: z.string().max(64),
  kind: z.enum(['usb', 'disk', 'network']),
  freeBytes: countSchema.nullable(),
  totalBytes: countSchema.nullable(),
});
export type BackupDrive = z.infer<typeof backupDriveSchema>;

/** `GET /api/ops/backups/places`: the drives, from one fixed script. */
export const backupPlacesResponseSchema = z.object({ drives: z.array(backupDriveSchema) });
export type BackupPlacesResponse = z.infer<typeof backupPlacesResponseSchema>;

/**
 * `PUT /api/ops/backups/place`. The path's rules (`X:\…` or `\\server\share\…`, at most
 * `BACKUP_PLACE_MAX_LENGTH`) are checked by the route, which refuses with
 * `backup_place_unusable` and a reason rather than `validation_failed`.
 */
export const saveBackupPlaceRequestSchema = z.strictObject({
  kind: z.enum(BACKUP_PLACE_KINDS),
  path: z.string().max(32767),
});
export type SaveBackupPlaceRequest = z.infer<typeof saveBackupPlaceRequestSchema>;

/** `PUT /api/ops/backups/place`'s answer: the place as saved. */
export const backupPlaceResponseSchema = z.object({ place: backupPlaceSchema });

/** Why a backup place can't be used, in `details.reason` of 400 `backup_place_unusable`. */
export const BACKUP_PLACE_REFUSALS = [
  'invalid',
  'too_long',
  'inside_rampart',
  'same_disk',
  'not_found',
  'not_writable',
] as const;
export type BackupPlaceRefusal = (typeof BACKUP_PLACE_REFUSALS)[number];
export const backupPlaceUnusableDetailsSchema = z.object({
  reason: z.enum(BACKUP_PLACE_REFUSALS),
});

/** `POST /api/ops/backups/run`'s 202: the command now running. */
export const backupRunResponseSchema = z.object({ running: z.enum(ENGINE_COMMANDS) });

// ---------- the Recovery Sheet (admin) ----------

/** A word's position on the sheet, 1 to 6. */
export const sheetPositionSchema = z.number().int().min(1).max(6);

/** One word as the sheet prints it: lower case, from the EFF large wordlist. */
export const recoveryWordSchema = z
  .string()
  .max(32)
  .regex(/^[a-z]+(?:-[a-z]+)*$/);

/**
 * `GET /api/ops/recovery-sheet` and the answer of its writes: never the words. `checkPosition` is
 * the word the yearly check asks for, picked again on each read; null with no active sheet.
 */
export const recoverySheetStateSchema = z.strictObject({
  state: z.enum(['none', 'pending', 'active']),
  activeSince: z.iso.datetime().nullable(),
  checkedAt: z.iso.datetime().nullable(),
  checkDue: z.boolean(),
  checkPosition: sheetPositionSchema.nullable(),
  helperCopyAt: z.iso.datetime().nullable(),
});
export type RecoverySheetState = z.infer<typeof recoverySheetStateSchema>;

/**
 * `POST /api/ops/recovery-sheet` (201, `cache-control: no-store`): the new sheet's words, shown
 * once, its QR code (an SVG path of `size` modules), and the two positions to type back.
 */
export const recoverySheetCreatedSchema = z.object({
  sheetId: z.uuid(),
  words: z.array(recoveryWordSchema).length(6),
  qr: z.object({
    path: z.string().regex(/^[A-Za-z0-9 .,-]+$/),
    size: z.number().int().min(21).max(177),
  }),
  confirm: z
    .tuple([sheetPositionSchema, sheetPositionSchema])
    .refine(([a, b]) => a < b, { message: 'two different positions, in order' }),
});
export type RecoverySheetCreated = z.infer<typeof recoverySheetCreatedSchema>;

/** A word as typed: E1's rules read it (case, spaces, commas and numbering are ignored). */
const typedWordSchema = z.string().min(1).max(100);

/** `POST /api/ops/recovery-sheet/confirm`: exactly the two asked words, by position. */
export const recoverySheetConfirmRequestSchema = z.strictObject({
  sheetId: z.uuid(),
  words: z
    .record(z.string().regex(/^[1-6]$/), typedWordSchema)
    .refine((words) => Object.keys(words).length === 2, { message: 'exactly the two words' }),
});
export type RecoverySheetConfirmRequest = z.infer<typeof recoverySheetConfirmRequestSchema>;

/** `details` of 400 `recovery_words_wrong`: the positions typed wrong. */
export const recoveryWordsWrongDetailsSchema = z.object({
  positions: z.array(sheetPositionSchema).min(1),
});

/** `POST /api/ops/recovery-sheet/check`: the word asked for, at its position. */
export const recoverySheetCheckRequestSchema = z.strictObject({
  position: sheetPositionSchema,
  word: typedWordSchema,
});
export type RecoverySheetCheckRequest = z.infer<typeof recoverySheetCheckRequestSchema>;

/**
 * Shown once the helper's copy is printed: they can open the backups, so the SSP names them.
 */
export const HELPER_COPY_NOTE =
  'Your helper can now open your backups. Name them in your SSP as someone with access to your backups.';

// ---------- restore ----------

/** `GET /api/ops/restore[?place=]` and `GET /api/setup/restore[?place=]`'s query. */
export const restoreListQuerySchema = z.strictObject({ place: z.string().max(32767).optional() });

/** `GET /api/ops/restore[?place=]` (admin): the backups in the place (the saved one by default). */
export const restoreListResponseSchema = z.discriminatedUnion('available', [
  z.object({
    available: z.literal(true),
    place: z.string().nullable(),
    backups: z.array(backupListEntrySchema),
  }),
  notAvailable,
]);
export type RestoreListResponse = z.infer<typeof restoreListResponseSchema>;

/** `GET /api/setup/restore[?place=]` (public, before the first admin): drives and backups. */
export const setupRestoreResponseSchema = z.object({
  available: z.boolean(),
  drives: z.array(backupDriveSchema),
  backups: z.array(backupListEntrySchema),
});
export type SetupRestoreResponse = z.infer<typeof setupRestoreResponseSchema>;

/**
 * `POST /api/ops/restore` and `POST /api/setup/restore`: one backup, by file name in the place,
 * and how to open it.
 */
export const restoreRequestSchema = z.strictObject({
  place: z.string().max(32767).optional(),
  file: backupFileNameSchema,
  unlock: engineSecretSchema,
});
export type RestoreRequest = z.infer<typeof restoreRequestSchema>;

/** The 202 once the backup is unlocked: staging goes on, then the restore task takes over. */
export const restoreStartedResponseSchema = z.object({ state: z.literal('staging') });

/** Where a restore is: on its way, one of the task's outcomes, or `failed` before the task. */
export const RESTORE_STATES = [
  'idle',
  'staging',
  'applying',
  'restored',
  'rolled-back',
  'not-put-back',
  'refused',
  'failed',
] as const;
export type RestoreState = (typeof RESTORE_STATES)[number];

/** `GET /api/ops/restore/result` (public): where the last restore is, in plain words. */
export const restoreStateResponseSchema = z.object({
  state: z.enum(RESTORE_STATES),
  at: z.iso.datetime().nullable(),
  message: z.string().nullable(),
});
export type RestoreStateResponse = z.infer<typeof restoreStateResponseSchema>;

// ---------- Check for updates (admin) ----------

/**
 * Where Check for updates looks: the public repository's `releases/latest` JSON. Null until that
 * repository exists, so the check answers `unavailable` and nothing goes out.
 */
export const UPDATE_FEED_URL: string | null = null;

/** `POST /api/ops/updates/check`. */
export const updateCheckResponseSchema = z.object({
  state: z.enum(UPDATE_CHECK_STATES),
  installed: rampartVersionSchema.nullable(),
  latest: rampartVersionSchema.nullable(),
  url: httpsUrlSchema.nullable(),
  checkedAt: z.iso.datetime(),
});
export type UpdateCheckResponse = z.infer<typeof updateCheckResponseSchema>;

/** `POST /api/ops/updates/dismiss`: the dismissal as stored. */
export const updateDismissResponseSchema = updateDismissedSchema;

// ---------- CUI files ----------

/** `GET` (any signed-in user) and `PUT` (admin, installed only) of the CUI files setting. */
export const CUI_FILES_URL = '/api/ops/cui-files';

/**
 * `GET /api/ops/cui-files`, and `PUT`'s answer. `available`: this Rampart was installed by Setup,
 * so an admin can change the setting here. `changedAt` is null while it has never been set.
 */
export const cuiFilesResponseSchema = z.object({
  available: z.boolean(),
  on: z.boolean(),
  changedAt: z.iso.datetime().nullable(),
});
export type CuiFilesResponse = z.infer<typeof cuiFilesResponseSchema>;

/** `PUT /api/ops/cui-files`: on only once the admin has read `CUI_ASSET_NOTE`; off as it is. */
export const cuiFilesRequestSchema = z.union([
  z.strictObject({ on: z.literal(true), understood: z.literal(true) }),
  z.strictObject({ on: z.literal(false) }),
]);
export type CuiFilesRequest = z.infer<typeof cuiFilesRequestSchema>;

/** Shown before CUI files are turned on: what keeping CUI means for this computer. */
export const CUI_ASSET_NOTE =
  'With this on, Rampart keeps CUI. Your assessment then counts this computer as a CUI Asset: ' +
  'all 110 requirements apply to it, to its backups and to the people who look after it. ' +
  'Tell your assessor before you turn it on.';

/**
 * The stricter checklist, shown when CUI files are turned on and while they stay on. The hardening
 * guide carries the same list.
 */
export const CUI_CHECKLIST: readonly string[] = [
  'BitLocker on for the drive Rampart keeps its data on.',
  "Microsoft Defender on, and files scanned before you add them, because Rampart's CUI files are locked and can't be scanned.",
  'Admin accounts on this computer only for the people who need them.',
  'Backup drives handled like CUI: labelled, and locked away when not in use.',
  'This computer listed in your SSP as a CUI Asset.',
];
