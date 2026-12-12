import { isDeepStrictEqual } from 'node:util';
import { eq } from 'drizzle-orm';
import { recordAudit } from '../audit/record';
import {
  WIZARD_STEP_IDS,
  WIZARD_STEPS,
  opsSettingSchemas,
  type AuditAction,
  type Helper,
  type OpsSettingKey,
  type OpsSettingValue,
  type UpdateHelperRequest,
  type WizardResponse,
  type WizardStep,
  type WizardStepId,
} from '../contract';
import { first, type AppDb, type AppTx } from '../db';
import { opsSettings } from '../db/tables';
import { AppError } from '../errors';

// The ops api's settings (`ops_settings`, one JSON value per key) and what the routes do with
// them: the shop's helper, the first-run wizard's progress, and the backup and update settings
// the backup and restore routes keep through `readOpsSetting` and `writeOpsSetting`. Every write
// runs inside the caller's `writeTx` with its audit event (entity `ops_settings`, the key as its
// id, the whole value before and after); a write that changes nothing writes nothing.

/** The app's database or the caller's `writeTx` transaction, for reading. */
type Reader = Pick<AppDb, 'select'>;
/** The caller's `writeTx` transaction. */
type Writer = Pick<AppTx, 'insert' | 'select'>;

/** Where a setting that can't be read is reported. Only its key is logged, never its value. */
export interface SettingsLog {
  warn(fields: { key: OpsSettingKey }, message: string): void;
}

/** Who writes, when, and the log for what they read first. */
export interface WriteContext {
  actorUserId: string;
  at: Date;
  requestId: string;
  log: SettingsLog;
}

export const UNREADABLE_MESSAGE = 'ops setting unreadable, read as unset';

/** A stored row as read: `found` false when there is none, `value` null when unset or unreadable. */
interface Stored<K extends OpsSettingKey> {
  found: boolean;
  readable: boolean;
  value: OpsSettingValue<K> | null;
}

async function readStored<K extends OpsSettingKey>(
  db: Reader,
  key: K,
  log: SettingsLog,
): Promise<Stored<K>> {
  const row = first(
    await db
      .select({ value: opsSettings.value })
      .from(opsSettings)
      .where(eq(opsSettings.key, key))
      .limit(1),
  );
  if (row === undefined) return { found: false, readable: true, value: null };
  let parsed: unknown;
  try {
    parsed = JSON.parse(row.value);
  } catch {
    parsed = undefined;
  }
  const result = opsSettingSchemas[key].safeParse(parsed);
  if (!result.success) {
    log.warn({ key }, UNREADABLE_MESSAGE);
    return { found: true, readable: false, value: null };
  }
  return { found: true, readable: true, value: result.data as OpsSettingValue<K> };
}

/** The value stored under `key`, or null when it is unset or doesn't pass its schema (logged). */
export async function readOpsSetting<K extends OpsSettingKey>(
  db: Reader,
  key: K,
  log: SettingsLog,
): Promise<OpsSettingValue<K> | null> {
  return (await readStored(db, key, log)).value;
}

/**
 * Locks the row stored under `key` (when there is one) until the caller's `writeTx` commits, so
 * no other write of that setting lands between the caller's read and its write. Settings are
 * locked and written only in this module.
 */
export async function lockOpsSetting(tx: Writer, key: OpsSettingKey): Promise<void> {
  await tx
    .select({ key: opsSettings.key })
    .from(opsSettings)
    .where(eq(opsSettings.key, key))
    .for('update');
}

/**
 * Stores `value` under `key` and audits `action` (entity `ops_settings`, the key as its id), with
 * the value as it read before (null when unset or unreadable) and after. Returns false, writing
 * nothing, when the stored value already equals it (or nothing is stored and it is null). Runs
 * inside the caller's `writeTx`.
 */
export async function writeOpsSetting<K extends OpsSettingKey>(
  tx: Writer,
  key: K,
  value: OpsSettingValue<K>,
  action: AuditAction,
  context: WriteContext,
): Promise<boolean> {
  const stored = await readStored(tx, key, context.log);
  const unchanged = stored.found
    ? stored.readable && isDeepStrictEqual(stored.value, value)
    : value === null;
  if (unchanged) return false;
  const fields = {
    value: JSON.stringify(value),
    updatedBy: context.actorUserId,
    updatedAt: context.at.toISOString(),
  };
  await tx
    .insert(opsSettings)
    .values({ key, ...fields })
    .onConflictDoUpdate({ target: opsSettings.key, set: fields });
  await recordAudit(tx, {
    at: context.at,
    actorUserId: context.actorUserId,
    action,
    entityType: 'ops_settings',
    entityId: key,
    before: stored.value,
    after: value,
    requestId: context.requestId,
  });
  return true;
}

// ---------- the helper ----------

/** The helper as the request gives it: null when every field is blank. */
export function helperFrom(request: UpdateHelperRequest): Helper | null {
  return request.name === null && request.phone === null && request.email === null
    ? null
    : { name: request.name, phone: request.phone, email: request.email };
}

/** The shop's helper, or null when none is set. */
export function readHelper(db: Reader, log: SettingsLog): Promise<Helper | null> {
  return readOpsSetting(db, 'helper', log);
}

/**
 * Saves the helper (null clears it), auditing `ops.helper_updated` when it changed, and marks the
 * wizard's helper step done. Returns the helper as stored.
 */
export async function saveHelper(
  tx: Writer,
  request: UpdateHelperRequest,
  context: WriteContext,
): Promise<Helper | null> {
  const helper = helperFrom(request);
  await writeOpsSetting(tx, 'helper', helper, 'ops.helper_updated', context);
  await markWizardStep(tx, 'helper', context);
  return helper;
}

// ---------- the wizard ----------

type WizardState = OpsSettingValue<'wizard'>;

const NOT_STARTED: WizardState = { done: [], finishedAt: null };

/** Done for any full admin session: the guard lets no other caller reach the wizard routes. */
const SESSION_STEPS: ReadonlySet<WizardStep> = new Set(['account', 'two-step']);

/** The wizard's progress; not started when unset or unreadable. */
export async function readWizard(db: Reader, log: SettingsLog): Promise<WizardState> {
  return (await readOpsSetting(db, 'wizard', log)) ?? NOT_STARTED;
}

/** Whether `step` is done in `state`. */
function isDone(state: WizardState, step: WizardStep): boolean {
  return SESSION_STEPS.has(step) || state.done.includes(step);
}

/**
 * What `GET /api/ops/wizard` answers: required only on an installed Rampart whose wizard isn't
 * finished, and every step in `WIZARD_STEPS` order.
 */
export function wizardView(state: WizardState, installed: boolean): WizardResponse {
  return {
    required: installed && state.finishedAt === null,
    steps: WIZARD_STEPS.map((id) => ({ id, done: isDone(state, id) })),
    finishedAt: state.finishedAt,
  };
}

/**
 * Marks `step` (any of `WIZARD_STEP_IDS`) done, auditing `ops.wizard_step_done`; a step already
 * done changes nothing. The stored steps keep `WIZARD_STEP_IDS` order. Returns the progress after.
 */
export async function markWizardStep(
  tx: Writer,
  step: WizardStepId,
  context: WriteContext,
): Promise<WizardState> {
  const state = await readWizard(tx, context.log);
  if (state.done.includes(step)) return state;
  const next: WizardState = {
    done: WIZARD_STEP_IDS.filter((id) => id === step || state.done.includes(id)),
    finishedAt: state.finishedAt,
  };
  await writeOpsSetting(tx, 'wizard', next, 'ops.wizard_step_done', context);
  return next;
}

/** The steps not done yet, in order. */
export function stepsLeft(state: WizardState): WizardStep[] {
  return WIZARD_STEPS.filter((id) => !isDone(state, id));
}

/**
 * Finishes the wizard at `context.at`, auditing `ops.wizard_finished` once; finishing again
 * changes nothing and keeps the first time. Refuses with 409 `wizard_incomplete`, naming the
 * steps left in `details.steps`, until every step is done.
 */
export async function finishWizard(tx: Writer, context: WriteContext): Promise<WizardState> {
  const state = await readWizard(tx, context.log);
  if (state.finishedAt !== null) return state;
  const left = stepsLeft(state);
  if (left.length > 0) {
    throw new AppError('wizard_incomplete', 'Finish every step first.', {
      details: { steps: left },
    });
  }
  const next: WizardState = { done: state.done, finishedAt: context.at.toISOString() };
  await writeOpsSetting(tx, 'wizard', next, 'ops.wizard_finished', context);
  return next;
}
