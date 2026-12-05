import type { CuiFilesRequest, CuiFilesResponse } from '../contract';
import type { AppDb } from '../db';
import { AppError } from '../errors';
import { readOpsSetting, writeOpsSetting, type SettingsLog, type WriteContext } from './settings';

// The CUI files setting (`ops_settings` key `cuiFiles`): whether an evidence item flagged
// "contains CUI" may hold files, sealed with the install's master key. Only an admin of a
// Rampart installed by Setup can change it; once stored, it decides in every mode. No row, or a
// row that doesn't read, is off.

/** The app's database or the caller's `writeTx` transaction, for reading. */
type Reader = Pick<AppDb, 'select'>;

/** The setting as the app uses it: off with no `changedAt` while it was never set. */
export interface CuiFilesState {
  on: boolean;
  changedAt: string | null;
}

const OFF: CuiFilesState = { on: false, changedAt: null };

const NOT_INSTALLED = 'CUI files can be turned on only in Rampart installed by Setup.';

/** Whether CUI files are on, and since when. */
export async function readCuiFiles(db: Reader, log: SettingsLog): Promise<CuiFilesState> {
  const stored = await readOpsSetting(db, 'cuiFiles', log);
  return stored === null ? OFF : { on: stored.on, changedAt: stored.changedAt };
}

/** What `GET /api/ops/cui-files` answers. */
export function cuiFilesView(state: CuiFilesState, installed: boolean): CuiFilesResponse {
  return { available: installed, on: state.on, changedAt: state.changedAt };
}

/**
 * Turns CUI files on or off inside the caller's `writeTx`, auditing `ops.cui_files_changed` with
 * the setting before and after. Asking for what is already so changes nothing. Refuses with 404
 * `cui_files_unavailable` unless this Rampart was installed by Setup.
 */
export async function changeCuiFiles(
  tx: Parameters<typeof writeOpsSetting>[0],
  request: CuiFilesRequest,
  installed: boolean,
  context: WriteContext,
): Promise<CuiFilesState> {
  if (!installed) throw new AppError('cui_files_unavailable', NOT_INSTALLED);
  const current = await readCuiFiles(tx, context.log);
  if (current.on === request.on) return current;
  const changedAt = context.at.toISOString();
  await writeOpsSetting(
    tx,
    'cuiFiles',
    { on: request.on, changedAt, changedBy: context.actorUserId },
    'ops.cui_files_changed',
    context,
  );
  return { on: request.on, changedAt };
}
