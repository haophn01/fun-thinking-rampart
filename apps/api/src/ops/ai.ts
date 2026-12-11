import { isDeepStrictEqual } from 'node:util';
import { OllamaError, type OllamaClient, type OllamaModel } from '../ai/ollama';
import {
  AI_SETTING_DEFAULT,
  aiOllamaStateSchema,
  type AiOllamaState,
  type AiSettingRead,
  type AiSettingRequest,
  type AiSettingResponse,
  type QuietHours,
} from '../contract';
import { eq } from 'drizzle-orm';
import { writeTx, type AppDb } from '../db';
import { opsSettings } from '../db/tables';
import { AppError } from '../errors';
import { readOpsSetting, writeOpsSetting, type SettingsLog, type WriteContext } from './settings';

// The AI drafts setting (`ops_settings` key `ai`): whether drafts run, in which hours, with which
// model. Only an admin of a Rampart installed by Setup can change it, and it is on only there:
// effective on = installed and stored on, in every reader. While it is effectively off nothing
// here contacts Ollama. Turning it on, or changing the model while on, first asks Ollama (on this
// PC) whether it runs and holds the model; a refusal stores nothing. Rampart only reads Ollama's
// version and model list here, and never changes Ollama's own settings.

/** The app's database or the caller's `writeTx` transaction, for reading. */
type Reader = Pick<AppDb, 'select'>;

const NOT_INSTALLED = 'AI drafts can be turned on only in Rampart installed by Setup.';
const NOT_RUNNING =
  "Ollama isn't running on this computer. Start Ollama, then turn AI drafts on again.";
/**
 * Another admin changed the setting while Ollama was being checked. The contract has no conflict
 * code for the AI setting, so this uses the closest 409; asking again checks what is stored now.
 */
const SETTING_MOVED =
  'The AI drafts setting changed while Rampart was checking Ollama. Look at it again, then retry.';
const MODEL_MISSING =
  "Ollama on this computer doesn't have the model AI drafts use yet. Ask your IT helper to add it.";

/** The setting as stored, or off with the default hours and model when unset or unreadable. */
export async function readAiSetting(db: Reader, log: SettingsLog): Promise<AiSettingRead> {
  const stored = await readOpsSetting(db, 'ai', log);
  if (stored === null) return { ...AI_SETTING_DEFAULT };
  return {
    on: stored.on,
    quietHours: stored.quietHours,
    model: stored.model,
    changedAt: stored.changedAt,
  };
}

/** Whether AI drafts are on: only on an installed Rampart, and only when stored on. */
export function effectiveOn(installed: boolean, setting: Pick<AiSettingRead, 'on'>): boolean {
  return installed && setting.on;
}

/** Whether `tag` is in the listing: as written, or as `<tag>:latest` when it names no tag. */
function findModel(listing: readonly OllamaModel[], tag: string): OllamaModel | undefined {
  const full = tag.includes(':') ? tag : `${tag}:latest`;
  return listing.find((model) => model.name === tag || model.name === full);
}

/** A size the answer can carry: a whole number of bytes, 0 or more; anything else is unknown. */
function sizeOf(model: OllamaModel): number | null {
  return Number.isSafeInteger(model.sizeBytes) && model.sizeBytes >= 0 ? model.sizeBytes : null;
}

/** What a client failure says about Ollama: no answer (in time) is not running. */
function stateOf(error: unknown): AiOllamaState {
  if (
    error instanceof OllamaError &&
    (error.kind === 'not_running' || error.kind === 'timed_out')
  ) {
    return { state: 'not_running' };
  }
  return { state: 'unexpected' };
}

/**
 * Asks Ollama for its version, then its models (each with the client's 5-s limit), and answers
 * whether it runs and holds `model`, with the model's size. Nothing else is asked. Never throws:
 * a failure is `not_running` or `unexpected`, as is a version the answer can't carry.
 */
export async function probeOllama(client: OllamaClient, model: string): Promise<AiOllamaState> {
  try {
    const version = await client.version();
    const listing = await client.models();
    const found = findModel(listing, model);
    const state: AiOllamaState = {
      state: 'running',
      version,
      model:
        found === undefined
          ? { present: false, sizeBytes: null }
          : { present: true, sizeBytes: sizeOf(found) },
    };
    return aiOllamaStateSchema.safeParse(state).success ? state : { state: 'unexpected' };
  } catch (error) {
    return stateOf(error);
  }
}

/**
 * Before AI goes on (or its model changes while on): Ollama runs and holds `model`, or a 409 in
 * plain words, `ai_ollama_not_running` (no usable answer) or `ai_model_missing`. Answers the
 * probe, so the caller can show it without asking again.
 */
export async function checkOllamaReady(
  client: OllamaClient,
  model: string,
): Promise<AiOllamaState> {
  const state = await probeOllama(client, model);
  if (state.state !== 'running') throw new AppError('ai_ollama_not_running', NOT_RUNNING);
  if (!state.model.present) throw new AppError('ai_model_missing', MODEL_MISSING);
  return state;
}

/** The setting a request leads to, whether it changes anything, and whether to ask Ollama. */
export interface AiChangePlan {
  next: { on: boolean; quietHours: QuietHours; model: string };
  changed: boolean;
  checkOllama: boolean;
}

/**
 * What `request` does to `current` (as stored, on an installed Rampart): the keys it names over
 * the ones it doesn't. Ollama is asked only when the result is on and either AI turns on or the
 * model changes; turning off, the hours, and anything while off never ask.
 */
export function planAiChange(current: AiSettingRead, request: AiSettingRequest): AiChangePlan {
  const next = {
    on: request.on ?? current.on,
    quietHours: request.quietHours ?? current.quietHours,
    model: request.model ?? current.model,
  };
  const was = { on: current.on, quietHours: current.quietHours, model: current.model };
  const changed = !isDeepStrictEqual(next, was);
  const turnsOn = next.on && !current.on;
  const modelChanges = next.model !== current.model;
  return { next, changed, checkOllama: next.on && (turnsOn || modelChanges) };
}

/** What `GET /api/ops/ai` answers, given the setting, the install and what Ollama said. */
export function aiView(
  setting: AiSettingRead,
  installed: boolean,
  ollama: AiOllamaState,
): AiSettingResponse {
  return {
    available: installed,
    on: effectiveOn(installed, setting),
    quietHours: setting.quietHours,
    model: setting.model,
    changedAt: setting.changedAt,
    ollama,
  };
}

/** What the setting's readers need: the database, the client, and whether this is installed. */
export interface AiDeps {
  db: AppDb;
  ollama: OllamaClient;
  installed: boolean;
}

/**
 * The view of `setting`, as GET answers it: Ollama is asked only while AI is effectively on, and
 * not at all otherwise.
 */
export async function viewOf(
  deps: Pick<AiDeps, 'ollama' | 'installed'>,
  setting: AiSettingRead,
): Promise<AiSettingResponse> {
  const ollama: AiOllamaState = effectiveOn(deps.installed, setting)
    ? await probeOllama(deps.ollama, setting.model)
    : { state: 'not_checked' };
  return aiView(setting, deps.installed, ollama);
}

/** `GET /api/ops/ai`. */
export async function readAiView(deps: AiDeps, log: SettingsLog): Promise<AiSettingResponse> {
  return viewOf(deps, await readAiSetting(deps.db, log));
}

/**
 * Whether the stored setting differs from the one a change was planned from: another write
 * landed in between (its `changedAt` moves even when its values are the same).
 */
export function settingMoved(planned: AiSettingRead, stored: AiSettingRead): boolean {
  return !isDeepStrictEqual(
    { on: planned.on, quietHours: planned.quietHours, model: planned.model, at: planned.changedAt },
    { on: stored.on, quietHours: stored.quietHours, model: stored.model, at: stored.changedAt },
  );
}

/** A change planned and checked, ready to store: what it was planned from, and Ollama's answer. */
export interface PreparedAiChange {
  current: AiSettingRead;
  plan: AiChangePlan;
  checked: AiOllamaState | null;
}

/**
 * The first half of `PUT /api/ops/ai`: 404 `ai_unavailable` unless installed, then the plan from
 * the stored setting, then Ollama's checks when the plan asks for them. No transaction is held
 * while Ollama answers.
 */
export async function prepareAiChange(
  deps: AiDeps,
  request: AiSettingRequest,
  context: WriteContext,
): Promise<PreparedAiChange> {
  if (!deps.installed) throw new AppError('ai_unavailable', NOT_INSTALLED);
  const current = await readAiSetting(deps.db, context.log);
  const plan = planAiChange(current, request);
  const checked = plan.checkOllama ? await checkOllamaReady(deps.ollama, plan.next.model) : null;
  return { current, plan, checked };
}

/**
 * The second half: one `writeTx` that locks the `ai` row, refuses (409, nothing stored) when the
 * setting moved since the plan was made, since the check may not cover what would be stored,
 * then writes with its `ops.ai_changed` event. A plan that changes nothing writes nothing.
 * Answers like GET.
 */
export async function storeAiChange(
  deps: AiDeps,
  prepared: PreparedAiChange,
  context: WriteContext,
): Promise<AiSettingResponse> {
  const { current, plan, checked } = prepared;
  if (!plan.changed) return viewOf(deps, current);
  const changedAt = context.at.toISOString();
  await writeTx(deps.db, async (tx) => {
    // Held until the commit, so no other write of the setting lands between this read and ours.
    await tx
      .select({ key: opsSettings.key })
      .from(opsSettings)
      .where(eq(opsSettings.key, 'ai'))
      .for('update');
    if (settingMoved(current, await readAiSetting(tx, context.log))) {
      throw new AppError('ai_ollama_not_running', SETTING_MOVED);
    }
    await writeOpsSetting(
      tx,
      'ai',
      { ...plan.next, changedAt, changedBy: context.actorUserId },
      'ops.ai_changed',
      context,
    );
  });
  const after: AiSettingRead = { ...plan.next, changedAt };
  return checked === null ? viewOf(deps, after) : aiView(after, deps.installed, checked);
}

/** `PUT /api/ops/ai`, after the guard and the body: `prepareAiChange`, then `storeAiChange`. */
export async function changeAiSetting(
  deps: AiDeps,
  request: AiSettingRequest,
  context: WriteContext,
): Promise<AiSettingResponse> {
  return storeAiChange(deps, await prepareAiChange(deps, request, context), context);
}
