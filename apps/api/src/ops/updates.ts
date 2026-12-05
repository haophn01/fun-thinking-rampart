import {
  updateResultFileSchema,
  type OpsSettingValue,
  type UpdateCheckResponse,
} from '../contract';
import type { AppTx } from '../db';
import { readInstallInfo } from './install-file';
import type { UpdateFeed } from './runners';
import { writeOpsSetting, type WriteContext } from './settings';
import { UPDATE_RESULT_FILE, readDataFile, type StatusLog } from './status';

// Check for updates and dismissing a failed update (contract "Ops api" › Check for updates). The
// check is the app's only outbound request, and it goes out only here, when an admin clicks it,
// through `deps.ops.updateFeed` (https only, 10 s, 1 MiB, no redirects, nothing about the shop).

/** The caller's `writeTx` transaction. */
type Writer = Pick<AppTx, 'insert' | 'select'>;

/** The installed version from install.json, or null outside an installed Rampart. */
export function installedVersion(dataDir: string | null, log: StatusLog): string | null {
  if (dataDir === null) return null;
  const read = readInstallInfo(dataDir);
  if (!read.ok) {
    log.warn({ problem: read.problem }, 'install.json unreadable for the update check');
    return null;
  }
  return read.info.version;
}

/**
 * Asks the feed once for `installed`. Kept apart from the write, so the request never holds the
 * database's write lock.
 */
export async function askFeed(
  feed: UpdateFeed,
  installed: string | null,
  at: Date,
): Promise<UpdateCheckResponse> {
  const answer = await feed.check(installed);
  return {
    state: answer.state,
    installed,
    latest: answer.latest,
    url: answer.url,
    checkedAt: at.toISOString(),
  };
}

/** Stores what the check found as `updateCheck`, auditing `ops.update_checked`. */
export async function saveUpdateCheck(
  tx: Writer,
  found: UpdateCheckResponse,
  context: WriteContext,
): Promise<void> {
  await writeOpsSetting(
    tx,
    'updateCheck',
    { checkedAt: found.checkedAt, state: found.state, latest: found.latest, url: found.url },
    'ops.update_checked',
    context,
  );
}

/**
 * Dismisses the last failed update: stores `updateDismissed` with the result it covers (the
 * rolled-back result's `at`, or null when the last update didn't fail), auditing
 * `ops.update_failure_dismissed`. A newer failure has another `at`, so it shows again.
 */
export async function dismissUpdateFailure(
  tx: Writer,
  dataDir: string | null,
  context: WriteContext & { log: StatusLog },
): Promise<OpsSettingValue<'updateDismissed'>> {
  const result =
    dataDir === null
      ? null
      : readDataFile(dataDir, UPDATE_RESULT_FILE, updateResultFileSchema, context.log);
  const dismissed = {
    at: context.at.toISOString(),
    resultAt: result?.outcome === 'rolled-back' ? result.at : null,
  };
  await writeOpsSetting(tx, 'updateDismissed', dismissed, 'ops.update_failure_dismissed', context);
  return dismissed;
}
