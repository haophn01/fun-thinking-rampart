import { randomBytes } from 'node:crypto';
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { engineStateSchema, type EngineState } from '../../src/contract';

/**
 * `<dataDir>\backup\state.json`: how the last backup, test and re-lock went (contract "The
 * engine" › state.json, `engineStateSchema`). Only the engine writes it, through a temp file and
 * a rename, so a reader (the app's Backups page and status checks) never sees half a file. It is
 * a record, not a key: one that is missing or unreadable reads as empty, and the next write
 * replaces it.
 */

export const EMPTY_STATE: EngineState = {
  schema: 1,
  lastBackup: null,
  lastGood: null,
  lastTest: null,
  lastGoodTest: null,
  relock: null,
};

/** The state at `path`; empty when there is none or it isn't the contract's. */
export async function readEngineState(path: string): Promise<EngineState> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch {
    return EMPTY_STATE;
  }
  try {
    const parsed = engineStateSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : EMPTY_STATE;
  } catch {
    return EMPTY_STATE;
  }
}

/** Windows refuses a rename over a file another process has open for a moment: try again. */
async function renameOver(from: string, to: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if ((code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES') || attempt === 10) {
        throw error;
      }
      await sleep(25 * attempt);
    }
  }
}

/** Writes `state` to `path` whole: a synced temp file beside it, renamed over it. */
export async function writeEngineState(path: string, state: EngineState): Promise<void> {
  const checked = engineStateSchema.parse(state);
  await mkdir(dirname(path), { recursive: true });
  const temp = join(dirname(path), `.${basename(path)}.${randomBytes(6).toString('hex')}.tmp`);
  const handle = await open(temp, 'wx');
  let placed = false;
  try {
    await handle.write(`${JSON.stringify(checked, null, 2)}\n`);
    await handle.sync();
    await handle.close();
    await renameOver(temp, path);
    placed = true;
  } finally {
    if (!placed) {
      await handle.close().catch(() => undefined);
      await rm(temp, { force: true });
    }
  }
}

/** Reads the state, changes it, and writes it back. */
export async function updateEngineState(
  path: string,
  change: (state: EngineState) => EngineState,
): Promise<EngineState> {
  const next = change(await readEngineState(path));
  await writeEngineState(path, next);
  return next;
}
