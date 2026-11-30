import { z } from 'zod';
import { sha256Schema } from './files';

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
 * The wizard's steps, in order. `account` and `two-step` are done for any full admin session;
 * sprint backup-update inserts its steps before `trust`.
 */
export const WIZARD_STEPS = ['account', 'two-step', 'helper', 'trust'] as const;
export type WizardStep = (typeof WIZARD_STEPS)[number];

/** The steps `POST /api/ops/wizard/steps/:step` marks done. */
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
  steps: z.array(z.object({ id: z.enum(WIZARD_STEPS), done: z.boolean() })),
  finishedAt: z.iso.datetime().nullable(),
});
export type WizardResponse = z.infer<typeof wizardResponseSchema>;

/** `details` of 409 `wizard_incomplete`: the steps not done yet, in `WIZARD_STEPS` order. */
export const wizardIncompleteDetailsSchema = z.object({
  steps: z.array(z.enum(WIZARD_STEPS)).min(1),
});
export type WizardIncompleteDetails = z.infer<typeof wizardIncompleteDetailsSchema>;

// ---------- the settings the ops api keeps (`ops_settings`) ----------

/** The value stored under each `ops_settings` key, as JSON. */
export const opsSettingSchemas = {
  /** The shop's helper, or null once cleared. */
  helper: helperSchema.nullable(),
  /** The wizard's progress: the steps marked done, and when it finished. */
  wizard: z.object({
    done: z.array(z.enum(WIZARD_STEPS)),
    finishedAt: z.iso.datetime().nullable(),
  }),
} as const;
export type OpsSettingKey = keyof typeof opsSettingSchemas;
export type OpsSettingValue<K extends OpsSettingKey> = z.infer<(typeof opsSettingSchemas)[K]>;

// ---------- the status page ----------

/** The checks, in the order they are shown and the answer is chosen. */
export const STATUS_CHECKS = ['running', 'network', 'disk-encrypted'] as const;
export type StatusCheckId = (typeof STATUS_CHECKS)[number];

/** The "Show me how" steps a todo can point to; the web holds their words. */
export const STEPS_IDS = ['network-private', 'bitlocker-on'] as const;
export type StepsId = (typeof STEPS_IDS)[number];

/** GO, NO GO, or — (couldn't tell, or doesn't apply here). */
export const checkStateSchema = z.enum(['go', 'nogo', 'na']);
export type CheckState = z.infer<typeof checkStateSchema>;

/** One check. `line` is plain words; `details` are for the IT helper. */
export const statusCheckSchema = z.object({
  id: z.enum(STATUS_CHECKS),
  state: checkStateSchema,
  line: z.string().min(1),
  details: z.array(z.string()),
});
export type StatusCheck = z.infer<typeof statusCheckSchema>;

/** The one answer on top: All OK, or the first NO GO in check order (never an `na` check). */
export const statusAnswerSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('ok') }),
  z.object({
    kind: z.literal('todo'),
    check: z.enum(STATUS_CHECKS),
    title: z.string().min(1),
    text: z.string().min(1),
    action: z.object({
      kind: z.literal('steps'),
      steps: z.enum(STEPS_IDS),
      label: z.string().min(1),
    }),
  }),
]);
export type StatusAnswer = z.infer<typeof statusAnswerSchema>;

/**
 * `GET /api/ops/status[?fresh=true]` (any session): the answer, every check in `STATUS_CHECKS`
 * order, and "Details for your IT helper" (the version, the mode, the ports, the names and the
 * data folder; never a password or a URL holding one).
 */
export const statusResponseSchema = z.object({
  answer: statusAnswerSchema,
  checks: z.array(statusCheckSchema),
  details: z.array(z.string()),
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
