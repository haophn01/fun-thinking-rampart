import { z } from 'zod';

// AI drafts: the shapes, constants and words the api and the web share. A local model (Ollama, on
// this PC) drafts implementation statements into a queue a person reviews; nothing here talks to
// Ollama. The setting is stored under the `ops_settings` key `ai` (`opsSettingSchemas.ai`).

// ---------- addresses ----------

/** `GET` (any session) and `PUT` (admin, installed only) of the AI setting. */
export const AI_SETTING_URL = '/api/ops/ai';
/** `GET /api/ops/ai/preview/:requirementId` (any session): exactly what a draft would send. */
export const AI_PREVIEW_URL = '/api/ops/ai/preview';
/** The review queue (any session, both roles). */
export const AI_DRAFTS_URL = '/api/ssp/ai-drafts';

// ---------- the model, the hours, the time ----------

/** The model a new setting names: the second bench's pick (provisional). */
export const AI_DEFAULT_MODEL = 'qwen3:4b-instruct';
/** The fallback the docs name for a PC the default doesn't suit. Nothing picks it on its own. */
export const AI_FALLBACK_MODEL = 'phi4-mini:3.8b';

/** An Ollama model tag: 1–100 characters, starting with a letter or digit, with no spaces. */
export const aiModelTagSchema = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[a-z0-9][a-z0-9._:/-]*$/i);

const hourSchema = z.number().int().min(0).max(23);

/**
 * The hours drafts run in on their own: from `startHour` up to, not including, `endHour`, in the
 * PC's local time. A start after the end runs over midnight; start and end are never the same.
 */
export const quietHoursSchema = z
  .strictObject({ startHour: hourSchema, endHour: hourSchema })
  .refine((hours) => hours.startHour !== hours.endHour, {
    message: 'Quiet hours need a start and an end that differ',
    path: ['endHour'],
  });
export type QuietHours = z.infer<typeof quietHoursSchema>;

/** 7 pm to 6 am. */
export const AI_DEFAULT_QUIET_HOURS: QuietHours = Object.freeze({ startHour: 19, endHour: 6 });

/** Whether `hour` (0–23) is inside the quiet hours: the start hour is, the end hour isn't. */
export function insideQuietHours(hours: QuietHours, hour: number): boolean {
  const { startHour, endHour } = hours;
  if (startHour < endHour) return startHour <= hour && hour < endHour;
  return hour >= startHour || hour < endHour;
}

/** About how long a batch takes, in whole minutes, rounded up. */
export interface DraftEstimate {
  low: number;
  high: number;
}

/** Seconds per draft at the low end: the CPU-only bench's median, rounded up. */
const LOW_SECONDS_PER_DRAFT = 20;
/** Seconds per draft at the high end: an older CPU, from the plan's risk table. */
const HIGH_SECONDS_PER_DRAFT = 60;

/** The estimate for `count` drafts (a whole number, 0 or more). */
export function estimateDraftMinutes(count: number): DraftEstimate {
  if (!Number.isSafeInteger(count) || count < 0) {
    throw new RangeError(`A draft count is a whole number, 0 or more: ${String(count)}`);
  }
  return {
    low: Math.ceil((count * LOW_SECONDS_PER_DRAFT) / 60),
    high: Math.ceil((count * HIGH_SECONDS_PER_DRAFT) / 60),
  };
}

/**
 * One draft's time limit: about 7× the CPU-only bench's slowest draft (26 s), which covers an
 * older CPU at the 600-token cap plus a cold model load.
 */
export const AI_DRAFT_TIMEOUT_MS = 180_000;

// ---------- the setting ----------

/** The setting as stored (`ops_settings` key `ai`): on, the hours, the model, when and by whom. */
export const aiStoredSettingSchema = z.object({
  on: z.boolean(),
  quietHours: quietHoursSchema,
  model: aiModelTagSchema,
  changedAt: z.iso.datetime(),
  changedBy: z.string().min(1).max(64),
});
export type AiStoredSetting = z.infer<typeof aiStoredSettingSchema>;

/** The setting as read when there is no row, or an unreadable one: off, never changed. */
export interface AiSettingRead {
  on: boolean;
  quietHours: QuietHours;
  model: string;
  changedAt: string | null;
}
export const AI_SETTING_DEFAULT: Readonly<AiSettingRead> = Object.freeze({
  on: false,
  quietHours: AI_DEFAULT_QUIET_HOURS,
  model: AI_DEFAULT_MODEL,
  changedAt: null,
});

/**
 * What the setting says about Ollama: `not_checked` while AI is off (no connection is made),
 * `running` with its version and whether the setting's model is there (and its size, when Ollama
 * says), `not_running`, or `unexpected` for an answer that isn't Ollama's.
 */
export const aiOllamaStateSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('not_checked') }),
  z.object({
    state: z.literal('running'),
    version: z.string().min(1).max(100),
    model: z.object({
      present: z.boolean(),
      sizeBytes: z.number().int().min(0).nullable(),
    }),
  }),
  z.object({ state: z.literal('not_running') }),
  z.object({ state: z.literal('unexpected') }),
]);
export type AiOllamaState = z.infer<typeof aiOllamaStateSchema>;

/**
 * `GET /api/ops/ai`, and `PUT`'s answer. `available`: this Rampart was installed by Setup. `on` is
 * the effective value (installed and stored on), so it is never on while not available.
 */
export const aiSettingResponseSchema = z
  .object({
    available: z.boolean(),
    on: z.boolean(),
    quietHours: quietHoursSchema,
    model: aiModelTagSchema,
    changedAt: z.iso.datetime().nullable(),
    ollama: aiOllamaStateSchema,
  })
  .refine((answer) => answer.available || !answer.on, {
    message: 'AI drafts are on only on an installed Rampart',
    path: ['on'],
  });
export type AiSettingResponse = z.infer<typeof aiSettingResponseSchema>;

/** `PUT /api/ops/ai` (admin): any of `on`, `quietHours` and `model`, at least one. */
export const aiSettingRequestSchema = z
  .strictObject({
    on: z.boolean().optional(),
    quietHours: quietHoursSchema.optional(),
    model: aiModelTagSchema.optional(),
  })
  .refine(
    (body) => body.on !== undefined || body.quietHours !== undefined || body.model !== undefined,
    { message: 'Nothing to change' },
  );
export type AiSettingRequest = z.infer<typeof aiSettingRequestSchema>;

/** A requirement in a path (`:requirementId`), as the catalog spells it (`3.1.1`). */
export const aiRequirementParamSchema = z.strictObject({
  requirementId: z.string().min(1).max(32),
});

/**
 * `GET /api/ops/ai/preview/:requirementId`: the prompt exactly as a draft job sends it (shown as
 * plain text), or `nothing-to-say` when no objective is Met and there is no statement.
 */
export const aiPreviewResponseSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('prompt'), version: z.string().min(1), text: z.string().min(1) }),
  z.object({ kind: z.literal('nothing-to-say') }),
]);
export type AiPreviewResponse = z.infer<typeof aiPreviewResponseSchema>;

// ---------- drafts ----------

/** Where a draft is. `queued`, `running` and `drafted` are open: one per requirement. */
export const AI_DRAFT_STATES = [
  'queued',
  'running',
  'drafted',
  'accepted',
  'discarded',
  'failed',
] as const;
export type AiDraftState = (typeof AI_DRAFT_STATES)[number];

/** The rubric's checks on a draft, in the order the screens show them. */
export const AI_CHECK_KEYS = [
  'present_tense',
  'objectives_addressed',
  'no_invented_names',
  'under_300_words',
  'no_markup',
  'matches_statuses',
  'no_copied_help',
] as const;
export type AiCheckKey = (typeof AI_CHECK_KEYS)[number];

/** What a failed check reads as, followed by its detail. A check never hides or blocks a draft. */
export const AI_CHECK_LABELS = {
  present_tense: 'Uses words about the future',
  objectives_addressed: "Misses an objective, or writes about one this requirement doesn't have",
  no_invented_names: "Names something that isn't in your records",
  under_300_words: 'Longer than 300 words',
  no_markup: 'Holds formatting marks',
  matches_statuses: "Says something that doesn't match an objective's status",
  no_copied_help: 'Copies the plain-words help word for word',
} as const satisfies Record<AiCheckKey, string>;

/** One check on a draft: `detail` names what failed, and is empty when `ok`. */
export const aiDraftCheckSchema = z.object({
  key: z.enum(AI_CHECK_KEYS),
  ok: z.boolean(),
  detail: z.string(),
});
export type AiDraftCheck = z.infer<typeof aiDraftCheckSchema>;

/** Every check, once each, in `AI_CHECK_KEYS` order. */
const aiDraftChecksSchema = z
  .array(aiDraftCheckSchema)
  .refine(
    (checks) =>
      checks.length === AI_CHECK_KEYS.length &&
      checks.every((check, index) => check.key === AI_CHECK_KEYS[index]),
    { message: 'Every check, once each, in order' },
  );

/**
 * One draft, as the review api answers it. The text is shown as plain text only. A drafted or
 * accepted draft has its text, model, prompt version and checks; a failed one has its message.
 */
export const aiDraftSchema = z
  .object({
    id: z.uuid(),
    requirementId: z.string().min(1).max(32),
    state: z.enum(AI_DRAFT_STATES),
    runNow: z.boolean(),
    text: z.string().nullable(),
    model: aiModelTagSchema.nullable(),
    promptVersion: z.string().min(1).nullable(),
    checks: aiDraftChecksSchema.nullable(),
    failure: z.string().min(1).nullable(),
    queuedAt: z.iso.datetime(),
    finishedAt: z.iso.datetime().nullable(),
  })
  .refine(
    (draft) =>
      (draft.state !== 'drafted' && draft.state !== 'accepted') ||
      (draft.text !== null &&
        draft.model !== null &&
        draft.promptVersion !== null &&
        draft.checks !== null),
    { message: 'A draft has its text, model, prompt version and checks' },
  )
  .refine((draft) => draft.state !== 'failed' || draft.failure !== null, {
    message: 'A failed draft says why',
    path: ['failure'],
  });
export type AiDraft = z.infer<typeof aiDraftSchema>;

/** `GET /api/ssp/ai-drafts[?requirement=<id>]`: queued, running, drafted and failed drafts. */
export const aiDraftListResponseSchema = z.object({ drafts: z.array(aiDraftSchema) });
export type AiDraftListResponse = z.infer<typeof aiDraftListResponseSchema>;

/** `GET /api/ssp/ai-drafts`'s query: one requirement's drafts. */
export const aiDraftListQuerySchema = z.strictObject({
  requirement: z.string().min(1).max(32).optional(),
});
export type AiDraftListQuery = z.infer<typeof aiDraftListQuerySchema>;

/** `POST /api/ssp/ai-drafts/requirements/:requirementId`: the draft queued to run now. */
export const aiDraftResponseSchema = z.object({ draft: aiDraftSchema });
export type AiDraftResponse = z.infer<typeof aiDraftResponseSchema>;

const countSchema = z.number().int().min(0);

/**
 * `POST /api/ssp/ai-drafts/draft-missing`: how many requirements were queued, how many already had
 * an open draft, and about how long the new ones take.
 */
export const aiDraftMissingResponseSchema = z.object({
  queued: countSchema,
  alreadyOpen: countSchema,
  estimate: z
    .object({ low: countSchema, high: countSchema })
    .refine((estimate) => estimate.low <= estimate.high, { message: 'low is at most high' }),
});
export type AiDraftMissingResponse = z.infer<typeof aiDraftMissingResponseSchema>;

/** `POST /api/ssp/ai-drafts/run-now`: how many queued drafts now run outside the quiet hours. */
export const aiDraftRunNowResponseSchema = z.object({ queued: countSchema });
export type AiDraftRunNowResponse = z.infer<typeof aiDraftRunNowResponseSchema>;

/** A draft in a path (`/api/ssp/ai-drafts/:id/accept`). */
export const aiDraftIdParamSchema = z.strictObject({ id: z.uuid() });

/** `POST /api/ssp/ai-drafts/:id/accept`: the statement as the person left it, trimmed. */
export const aiDraftAcceptRequestSchema = z.strictObject({
  text: z.string().trim().min(1).max(20000),
});
export type AiDraftAcceptRequest = z.infer<typeof aiDraftAcceptRequestSchema>;

// ---------- words ----------
// None holds a `PLAIN_WORDS_BANNED` word. Model tags, the Ollama version and `ollama pull` lines
// appear only under "Details for your IT helper".

/** The feature's name in the app. */
export const AI_FEATURE_NAME = 'AI drafts';
/** The chip on a draft no one has reviewed yet. */
export const AI_DRAFT_CHIP = 'AI draft — not reviewed';
/** The chip's gauge block, in the dashed Graphite N/A style: never GO or NO GO. */
export const AI_DRAFT_GAUGE = 'DRAFT';
/** What is sent, and where: shown beside the setting. */
export const AI_SENT_NOTE =
  'Nothing leaves this computer. Rampart sends the requirement text and your SSP answers to ' +
  'Ollama on this PC. Your own SSP text may hold CUI; that is fine here, because it stays here.';
/** When drafts can run. */
export const AI_SESSION_NOTE =
  'Ollama runs only while someone is signed in to this computer. Leave it on and signed in ' +
  'overnight; locked is fine.';
