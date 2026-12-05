import type { RestoreNotice, RestoreResultFile } from '../contract';

// The status page's sentence about a restore that was cut short (contract "The Status
// sentence"): after a power cut or a crash mid-restore, the restore task puts things right on the
// next start and writes `result.json` with `cutShort: true`. For 7 days after it, the status
// answer carries how it ended, in the task's own plain words.

/** How long the status page says how a cut-short restore ended. */
export const RESTORE_NOTICE_MS = 7 * 24 * 60 * 60_000;

/**
 * `<dataDir>\restore\result.json`, as `readDataFile` takes it: the same file `restore.ts` reads
 * as `RESTORE_RESULT_FILE` (status.ts can't import it from there, which imports status.ts).
 */
export const RESTORE_NOTICE_FILE = ['restore', 'result.json'] as const;

/**
 * The notice for the restore result `result` read at `now`: null when there is no result, it
 * wasn't cut short, or it is 7 days old or more. A result dated after `now` (the clock was put
 * back) counts as new.
 */
export function restoreNoticeFor(
  result: RestoreResultFile | null,
  now: Date,
): RestoreNotice | null {
  if (result?.cutShort !== true) return null;
  const age = now.getTime() - Date.parse(result.at);
  if (age >= RESTORE_NOTICE_MS) return null;
  return { outcome: result.outcome, at: result.at, message: result.message };
}
