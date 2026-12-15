import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  AI_CHECK_KEYS,
  AI_CHECK_LABELS,
  AI_DEFAULT_MODEL,
  AI_DEFAULT_QUIET_HOURS,
  AI_DRAFT_CHIP,
  AI_DRAFT_GAUGE,
  AI_DRAFT_STATES,
  AI_DRAFT_TIMEOUT_MS,
  AI_DRAFTS_URL,
  AI_FALLBACK_MODEL,
  AI_FEATURE_NAME,
  AI_PREVIEW_URL,
  AI_SENT_NOTE,
  AI_SESSION_NOTE,
  AI_SETTING_DEFAULT,
  AI_SETTING_URL,
  aiDraftAcceptRequestSchema,
  aiDraftIdParamSchema,
  aiDraftListQuerySchema,
  aiDraftListResponseSchema,
  aiDraftMissingResponseSchema,
  aiDraftResponseSchema,
  aiDraftRunNowResponseSchema,
  aiDraftSchema,
  aiModelTagSchema,
  aiPreviewResponseSchema,
  aiRequirementParamSchema,
  aiSettingRequestSchema,
  aiSettingResponseSchema,
  aiStoredSettingSchema,
  bannedWordsIn,
  estimateDraftMinutes,
  insideQuietHours,
  quietHoursSchema,
} from './index';

const accepts = (schema: z.ZodType, value: unknown) => schema.safeParse(value).success;

const AT = '2026-12-11T19:00:00.000Z';
const LATER = '2026-12-11T19:00:20.000Z';
const DRAFT_ID = '7d2f1c3e-4b5a-4c6d-8e7f-9a0b1c2d3e4f';
const USER_ID = '3c9d2f4e-8a1b-4c7d-9e2f-5a6b7c8d9e0f';

const RUNNING = {
  state: 'running',
  version: '0.13.5',
  model: { present: true, sizeBytes: 2_500_000_000 },
} as const;

const SETTING = {
  available: true,
  on: true,
  quietHours: { startHour: 19, endHour: 6 },
  model: 'qwen3:4b-instruct',
  changedAt: AT,
  ollama: RUNNING,
};

/** The seven checks in `AI_CHECK_KEYS` order, all passing. */
const CHECKS = AI_CHECK_KEYS.map((key) => ({ key, ok: true, detail: '' }));

const QUEUED = {
  id: DRAFT_ID,
  requirementId: '3.1.1',
  state: 'queued',
  runNow: false,
  text: null,
  model: null,
  promptVersion: null,
  checks: null,
  failure: null,
  queuedAt: AT,
  finishedAt: null,
} as const;

const DRAFTED = {
  ...QUEUED,
  state: 'drafted',
  text: '[a] Access is limited to the people the shop names.',
  model: 'qwen3:4b-instruct',
  promptVersion: 'ssp-draft-2',
  checks: CHECKS,
  finishedAt: LATER,
} as const;

const FAILED = {
  ...QUEUED,
  state: 'failed',
  failure: "Ollama isn't running on this computer.",
  finishedAt: LATER,
} as const;

describe('the AI contract', () => {
  it("the AI setting's shapes and defaults", () => {
    expect(AI_SETTING_URL).toBe('/api/ops/ai');
    expect(AI_PREVIEW_URL).toBe('/api/ops/ai/preview');
    expect(AI_DRAFTS_URL).toBe('/api/ssp/ai-drafts');
    expect(AI_DEFAULT_MODEL).toBe('qwen3:4b-instruct');
    expect(AI_FALLBACK_MODEL).toBe('phi4-mini:3.8b');
    expect(AI_DRAFT_TIMEOUT_MS).toBe(180_000);

    // No row, or an unreadable one, reads as off, 19–6, the default model, never changed.
    expect(AI_DEFAULT_QUIET_HOURS).toEqual({ startHour: 19, endHour: 6 });
    expect(AI_SETTING_DEFAULT).toEqual({
      on: false,
      quietHours: { startHour: 19, endHour: 6 },
      model: 'qwen3:4b-instruct',
      changedAt: null,
    });
    expect(quietHoursSchema.parse(AI_DEFAULT_QUIET_HOURS)).toEqual(AI_DEFAULT_QUIET_HOURS);
    expect(aiModelTagSchema.parse(AI_DEFAULT_MODEL)).toBe(AI_DEFAULT_MODEL);
    expect(aiModelTagSchema.parse(AI_FALLBACK_MODEL)).toBe(AI_FALLBACK_MODEL);

    // Quiet hours: whole hours 0–23, start and end apart.
    for (const good of [
      { startHour: 0, endHour: 23 },
      { startHour: 23, endHour: 0 },
      { startHour: 1, endHour: 5 },
    ]) {
      expect(quietHoursSchema.parse(good), JSON.stringify(good)).toEqual(good);
    }
    for (const bad of [
      { startHour: 24, endHour: 6 },
      { startHour: 19, endHour: 24 },
      { startHour: -1, endHour: 6 },
      { startHour: 19, endHour: -1 },
      { startHour: 6, endHour: 6 },
      { startHour: 0, endHour: 0 },
      { startHour: 19.5, endHour: 6 },
      { startHour: '19', endHour: 6 },
      { startHour: 19 },
      { startHour: 19, endHour: 6, minute: 30 },
      null,
    ]) {
      expect(accepts(quietHoursSchema, bad), JSON.stringify(bad)).toBe(false);
    }

    // Model tags: Ollama's names, 1–100 characters, no spaces.
    for (const good of [
      'a',
      'qwen3:4b-instruct',
      'Phi4-Mini:3.8B',
      'hf.co/example/model:Q4_K_M',
      'x'.repeat(100),
    ]) {
      expect(aiModelTagSchema.parse(good), good).toBe(good);
    }
    for (const bad of [
      '',
      'qwen3 4b',
      ' qwen3:4b',
      'qwen3:4b ',
      'x'.repeat(101),
      '-qwen3',
      ':latest',
      '/model',
      'qwen3;rm',
      'qwen3\n4b',
      7,
      null,
    ]) {
      expect(accepts(aiModelTagSchema, bad), JSON.stringify(bad)).toBe(false);
    }

    // The stored value: on, the hours, the model, when and by whom.
    const stored = {
      on: true,
      quietHours: { startHour: 19, endHour: 6 },
      model: AI_DEFAULT_MODEL,
      changedAt: AT,
      changedBy: USER_ID,
    };
    expect(aiStoredSettingSchema.parse(stored)).toEqual(stored);
    for (const bad of [
      { ...stored, quietHours: { startHour: 6, endHour: 6 } },
      { ...stored, model: 'two words' },
      { ...stored, changedAt: null },
      { ...stored, changedBy: 'x'.repeat(65) },
    ]) {
      expect(accepts(aiStoredSettingSchema, bad), JSON.stringify(bad)).toBe(false);
    }

    // GET's answer, for each thing it can say about Ollama.
    for (const ollama of [
      { state: 'not_checked' },
      RUNNING,
      { state: 'running', version: '0.13.5', model: { present: false, sizeBytes: null } },
      { state: 'not_running' },
      { state: 'unexpected' },
    ]) {
      const answer = { ...SETTING, ollama };
      expect(aiSettingResponseSchema.parse(answer), JSON.stringify(ollama)).toEqual(answer);
    }
    const notInstalled = {
      ...SETTING,
      available: false,
      on: false,
      changedAt: null,
      ollama: { state: 'not_checked' },
    };
    expect(aiSettingResponseSchema.parse(notInstalled)).toEqual(notInstalled);
    for (const bad of [
      // Effective on needs an installed Rampart.
      { ...SETTING, available: false },
      { ...SETTING, ollama: { state: 'asleep' } },
      { ...SETTING, ollama: { state: 'running', version: '0.13.5' } },
      { ...SETTING, ollama: { ...RUNNING, model: { present: true, sizeBytes: -1 } } },
      { ...SETTING, quietHours: { startHour: 24, endHour: 6 } },
      { ...SETTING, changedAt: 'yesterday' },
      { ...SETTING, model: '' },
    ]) {
      expect(accepts(aiSettingResponseSchema, bad), JSON.stringify(bad)).toBe(false);
    }

    // The preview: the prompt as sent, or nothing to say yet.
    const prompt = { kind: 'prompt', version: 'ssp-draft-2', text: 'Requirement\n3.1.1: <b>x</b>' };
    expect(aiPreviewResponseSchema.parse(prompt)).toEqual(prompt);
    expect(aiPreviewResponseSchema.parse({ kind: 'nothing-to-say' })).toEqual({
      kind: 'nothing-to-say',
    });
    for (const bad of [
      { kind: 'prompt', version: 'ssp-draft-2' },
      { kind: 'prompt', version: '', text: 'x' },
      { kind: 'prompt', version: 'ssp-draft-2', text: '' },
      { kind: 'draft', text: 'x' },
      {},
    ]) {
      expect(accepts(aiPreviewResponseSchema, bad), JSON.stringify(bad)).toBe(false);
    }
    expect(aiRequirementParamSchema.parse({ requirementId: '3.13.11' })).toEqual({
      requirementId: '3.13.11',
    });
    for (const bad of [{ requirementId: '' }, { requirementId: 'x'.repeat(33) }, {}]) {
      expect(accepts(aiRequirementParamSchema, bad), JSON.stringify(bad)).toBe(false);
    }
  });

  it('quiet hours include the start hour and end before the end hour', () => {
    const inside = (startHour: number, endHour: number, hours: number[]) =>
      hours.filter((hour) => insideQuietHours({ startHour, endHour }, hour));
    const allHours = Array.from({ length: 24 }, (_, hour) => hour);

    // Over midnight: 19–6.
    expect(insideQuietHours({ startHour: 19, endHour: 6 }, 18)).toBe(false);
    expect(insideQuietHours({ startHour: 19, endHour: 6 }, 19)).toBe(true);
    expect(insideQuietHours({ startHour: 19, endHour: 6 }, 5)).toBe(true);
    expect(insideQuietHours({ startHour: 19, endHour: 6 }, 6)).toBe(false);
    expect(inside(19, 6, allHours)).toEqual([0, 1, 2, 3, 4, 5, 19, 20, 21, 22, 23]);

    // Within a day: 1–5.
    expect(insideQuietHours({ startHour: 1, endHour: 5 }, 0)).toBe(false);
    expect(insideQuietHours({ startHour: 1, endHour: 5 }, 1)).toBe(true);
    expect(insideQuietHours({ startHour: 1, endHour: 5 }, 4)).toBe(true);
    expect(insideQuietHours({ startHour: 1, endHour: 5 }, 5)).toBe(false);
    expect(inside(1, 5, allHours)).toEqual([1, 2, 3, 4]);

    // The widest windows: 23 hours either way, and a one-hour window over midnight.
    expect(inside(0, 23, allHours)).toEqual(allHours.slice(0, 23));
    expect(inside(1, 0, allHours)).toEqual(allHours.slice(1));
    expect(inside(23, 0, allHours)).toEqual([23]);
  });

  it('the batch estimate rounds up', () => {
    expect(estimateDraftMinutes(0)).toEqual({ low: 0, high: 0 });
    expect(estimateDraftMinutes(1)).toEqual({ low: 1, high: 1 });
    expect(estimateDraftMinutes(3)).toEqual({ low: 1, high: 3 });
    expect(estimateDraftMinutes(4)).toEqual({ low: 2, high: 4 });
    expect(estimateDraftMinutes(110)).toEqual({ low: 37, high: 110 });
    // A count is a whole number of drafts.
    for (const bad of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => estimateDraftMinutes(bad), String(bad)).toThrow(RangeError);
    }
  });

  it('the AI setting request', () => {
    for (const good of [
      { on: true },
      { on: false },
      { quietHours: { startHour: 22, endHour: 5 } },
      { model: 'phi4-mini:3.8b' },
      { on: true, quietHours: { startHour: 19, endHour: 6 }, model: AI_DEFAULT_MODEL },
    ]) {
      expect(aiSettingRequestSchema.parse(good), JSON.stringify(good)).toEqual(good);
    }
    for (const bad of [
      {},
      { on: true, extra: 1 },
      { enabled: true },
      { on: 'true' },
      { on: null },
      { model: 'two words' },
      { model: 'x'.repeat(101) },
      { quietHours: { startHour: 6, endHour: 6 } },
      { quietHours: { startHour: 24, endHour: 6 } },
      // A key sent as undefined is not a change.
      { on: undefined },
      null,
      [],
    ]) {
      expect(accepts(aiSettingRequestSchema, bad), JSON.stringify(bad)).toBe(false);
    }
  });

  it('the draft shapes', () => {
    expect(AI_DRAFT_STATES).toEqual([
      'queued',
      'running',
      'drafted',
      'accepted',
      'discarded',
      'failed',
    ]);
    expect(AI_CHECK_KEYS).toEqual([
      'present_tense',
      'objectives_addressed',
      'no_invented_names',
      'under_300_words',
      'no_markup',
      'matches_statuses',
      'no_copied_help',
    ]);
    // The copy check comes last, and every key reads as a plain label.
    expect(AI_CHECK_KEYS.at(-1)).toBe('no_copied_help');
    expect(AI_CHECK_LABELS.no_copied_help).toBe('Copies the plain-words help word for word');
    for (const key of AI_CHECK_KEYS) {
      const label: string = AI_CHECK_LABELS[key];
      expect(label.trim().length, key).toBeGreaterThan(0);
      expect(bannedWordsIn(label), key).toEqual([]);
    }

    // Every state parses.
    const samples = {
      queued: QUEUED,
      running: { ...QUEUED, state: 'running', runNow: true },
      drafted: DRAFTED,
      accepted: { ...DRAFTED, state: 'accepted' },
      discarded: { ...QUEUED, state: 'discarded' },
      failed: FAILED,
    } as const;
    expect(Object.keys(samples)).toEqual([...AI_DRAFT_STATES]);
    for (const [state, draft] of Object.entries(samples)) {
      expect(aiDraftSchema.parse(draft), state).toEqual(draft);
    }
    // A discarded draft keeps what it had.
    expect(aiDraftSchema.parse({ ...DRAFTED, state: 'discarded' }).text).toBe(DRAFTED.text);
    // A failed check carries its detail.
    const failedCheck = CHECKS.map((check) =>
      check.key === 'no_markup' ? { ...check, ok: false, detail: '<b>' } : check,
    );
    expect(aiDraftSchema.parse({ ...DRAFTED, checks: failedCheck }).checks?.[4]).toEqual({
      key: 'no_markup',
      ok: false,
      detail: '<b>',
    });

    // `checks` holds the seven checks in `AI_CHECK_KEYS` order, or null.
    const swapped = [CHECKS[1], CHECKS[0], ...CHECKS.slice(2)];
    for (const bad of [
      { ...DRAFTED, checks: swapped },
      { ...DRAFTED, checks: CHECKS.slice(0, -1) },
      { ...DRAFTED, checks: [...CHECKS, { key: 'present_tense', ok: true, detail: '' }] },
      { ...DRAFTED, checks: [] },
      { ...DRAFTED, checks: CHECKS.map((check) => ({ ...check, key: check.key.toUpperCase() })) },
      { ...DRAFTED, checks: CHECKS.map((check) => ({ ...check, ok: 'yes' })) },
      // What the store refuses, the answer refuses too.
      { ...DRAFTED, text: null },
      { ...DRAFTED, model: null },
      { ...DRAFTED, promptVersion: null },
      { ...DRAFTED, checks: null },
      { ...DRAFTED, state: 'accepted', text: null },
      { ...FAILED, failure: null },
      { ...FAILED, failure: '' },
      // The rest of the row.
      { ...QUEUED, state: 'waiting' },
      { ...QUEUED, id: 'not-a-uuid' },
      { ...QUEUED, requirementId: '' },
      { ...QUEUED, runNow: 'false' },
      { ...QUEUED, queuedAt: 'today' },
      { ...QUEUED, finishedAt: 'later' },
      { ...DRAFTED, model: 'two words' },
    ]) {
      expect(accepts(aiDraftSchema, bad), JSON.stringify(bad)).toBe(false);
    }

    // The answers that carry drafts.
    expect(aiDraftListResponseSchema.parse({ drafts: [] })).toEqual({ drafts: [] });
    expect(aiDraftListResponseSchema.parse({ drafts: [QUEUED, DRAFTED, FAILED] })).toEqual({
      drafts: [QUEUED, DRAFTED, FAILED],
    });
    expect(aiDraftResponseSchema.parse({ draft: QUEUED })).toEqual({ draft: QUEUED });
    const missing = { queued: 110, alreadyOpen: 2, estimate: { low: 37, high: 110 } };
    expect(aiDraftMissingResponseSchema.parse(missing)).toEqual(missing);
    expect(
      aiDraftMissingResponseSchema.parse({
        queued: 0,
        alreadyOpen: 0,
        estimate: { low: 0, high: 0 },
      }),
    ).toEqual({ queued: 0, alreadyOpen: 0, estimate: { low: 0, high: 0 } });
    for (const bad of [
      { ...missing, queued: -1 },
      { ...missing, alreadyOpen: ['3.1.1'] },
      { ...missing, estimate: { low: 2, high: 1 } },
      { queued: 1, alreadyOpen: 0 },
    ]) {
      expect(accepts(aiDraftMissingResponseSchema, bad), JSON.stringify(bad)).toBe(false);
    }
    expect(aiDraftRunNowResponseSchema.parse({ queued: 3 })).toEqual({ queued: 3 });
    expect(accepts(aiDraftRunNowResponseSchema, { queued: 1.5 })).toBe(false);

    // The list's filter and the draft's id.
    expect(aiDraftListQuerySchema.parse({})).toEqual({});
    expect(aiDraftListQuerySchema.parse({ requirement: '3.1.1' })).toEqual({
      requirement: '3.1.1',
    });
    for (const bad of [{ requirement: '' }, { requirement: 'x'.repeat(33) }, { other: '1' }]) {
      expect(accepts(aiDraftListQuerySchema, bad), JSON.stringify(bad)).toBe(false);
    }
    expect(aiDraftIdParamSchema.parse({ id: DRAFT_ID })).toEqual({ id: DRAFT_ID });
    expect(accepts(aiDraftIdParamSchema, { id: '1' })).toBe(false);

    // Accept's text is trimmed, then 1–20,000 characters.
    expect(aiDraftAcceptRequestSchema.parse({ text: '  [a] Access is limited.\n' })).toEqual({
      text: '[a] Access is limited.',
    });
    const longest = 'x'.repeat(20_000);
    expect(aiDraftAcceptRequestSchema.parse({ text: longest }).text).toBe(longest);
    expect(aiDraftAcceptRequestSchema.parse({ text: `  ${longest}\n` }).text).toBe(longest);
    for (const bad of [
      { text: '' },
      { text: '   \n\t ' },
      { text: 'x'.repeat(20_001) },
      { text: null },
      { text: 'ok', edited: true },
      {},
    ]) {
      expect(accepts(aiDraftAcceptRequestSchema, bad), JSON.stringify(bad)).toBe(false);
    }
  });

  it('the AI words are plain', () => {
    expect(AI_SENT_NOTE).toBe(
      'Nothing leaves this computer. Rampart sends the requirement text and your SSP answers to ' +
        'Ollama on this PC. Your own SSP text may hold CUI; that is fine here, because it stays here.',
    );
    expect(AI_SESSION_NOTE).toBe(
      'Ollama runs only while someone is signed in to this computer. Leave it on and signed in ' +
        'overnight; locked is fine.',
    );
    expect(AI_FEATURE_NAME).toBe('AI drafts');
    expect(AI_DRAFT_CHIP).toBe('AI draft — not reviewed');
    expect(AI_DRAFT_GAUGE).toBe('DRAFT');
    expect(AI_CHECK_LABELS).toEqual({
      present_tense: 'Uses words about the future',
      objectives_addressed:
        "Misses an objective, or writes about one this requirement doesn't have",
      no_invented_names: "Names something that isn't in your records",
      under_300_words: 'Longer than 300 words',
      no_markup: 'Holds formatting marks',
      matches_statuses: "Says something that doesn't match an objective's status",
      no_copied_help: 'Copies the plain-words help word for word',
    });
    expect(Object.keys(AI_CHECK_LABELS)).toEqual([...AI_CHECK_KEYS]);

    const words = [
      AI_FEATURE_NAME,
      AI_DRAFT_CHIP,
      AI_DRAFT_GAUGE,
      AI_SENT_NOTE,
      AI_SESSION_NOTE,
      ...Object.values(AI_CHECK_LABELS),
    ];
    for (const text of words) {
      expect(bannedWordsIn(text), text).toEqual([]);
      // Model tags belong under "Details for your IT helper", never in the main words.
      expect(text, text).not.toContain(AI_DEFAULT_MODEL);
      expect(text, text).not.toContain(AI_FALLBACK_MODEL);
      expect(text.trim(), text).toBe(text);
      expect(text.length, text).toBeGreaterThan(0);
    }
    // A failed check reads differently from every other.
    expect(new Set(Object.values(AI_CHECK_LABELS)).size).toBe(AI_CHECK_KEYS.length);
  });
});
