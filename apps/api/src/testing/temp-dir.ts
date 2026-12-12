import { spawnSync } from 'node:child_process';
import {
  constants as fsConstants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
  type Dirent,
} from 'node:fs';
import { tmpdir as osTmpdir } from 'node:os';
import { basename, dirname, join, win32 } from 'node:path';
import { afterAll as vitestAfterAll } from 'vitest';

/**
 * The test suites' temp folders: one place makes them, marks them and removes them after the
 * suite, so a run leaves nothing behind in the machine's temp folder.
 *
 *   const tempDir = suiteTempDir();       // at the suite's top level: registers one afterAll
 *   const dir = tempDir('ops');           // <os.tmpdir()>/rampart-ops-XXXXXX/work, empty
 *
 * `rampart-<label>-XXXXXX` is the marked folder: it holds the marker file `.rampart-test-temp`
 * and `work`, the empty folder the suite gets, so a suite that checks "nothing was written here"
 * sees nothing but its own files. `afterAll` removes every marked folder the suite made: on
 * Windows first `icacls <folder> /reset /t /c /q /l` from System32 by absolute path (argument
 * array, no shell), so a key file the app locked to another ACL can go, then `rmSync({
 * recursive, force, maxRetries: 5 })`. A folder that still can't be removed is moved whole
 * (`renameSync`) into `RAMPART_LEFTOVERS_DIR` when it is set and exists, or else into
 * `<temp>/rampart-test-leftovers` (made when missing), else left in place; either way one
 * `console.warn` line names it. When the leftovers folder is on another drive (Temp on `C:`,
 * `RAMPART_LEFTOVERS_DIR` on another) the rename fails with `EXDEV`, and then only: the
 * folder is copied there as it is by `copyTree` (a junction or symlink becomes a link to the same
 * target, never followed) and the original is removed whole after the copy, ACL reset first. A
 * copy that fails leaves the original in place, removes the part it made (only when the target
 * wasn't there before), and the warning names both paths and the error code. Nothing is ever
 * deleted file by file. The first `suiteTempDir()` in a process sweeps the temp folder: only
 * folders named `rampart-*` that hold the marker and are over 6 h old; a folder without the
 * marker (a developer's own `rampart-pg-*`) is never touched, and a junction or symlink is never
 * followed. Every dependency is injectable so the helper's own tests touch nothing real.
 */

/** The file inside every folder this helper made: the sweep removes only folders that hold it. */
export const TEMP_MARKER = '.rampart-test-temp';

/** A marked folder older than this is left from a crashed run, and the next run removes it. */
export const STALE_AFTER_MS = 6 * 60 * 60 * 1000;

/**
 * Where a folder that can't be removed goes when `RAMPART_LEFTOVERS_DIR` isn't set: this folder
 * in the temp folder, made the first time it is needed. It holds no marker, so the sweep never
 * empties it: a person looks at what is there and removes it.
 */
export const LEFTOVERS_FOLDER = 'rampart-test-leftovers';

/** The empty folder inside the marked one that the suite gets. */
const WORK = 'work';

const TOOL_TIMEOUT_MS = 30_000;

export interface TempDirDeps {
  now: () => number;
  tmpdir: () => string;
  platform: NodeJS.Platform;
  env: Readonly<Record<string, string | undefined>>;
  /** Runs a system tool with an argument array and no shell (the ACL reset). */
  run: (file: string, args: readonly string[]) => void;
  rename: (from: string, to: string) => void;
  /** Removes one folder whole; throws when it can't. */
  rm: (folder: string) => void;
  /** Copies one folder whole to a path that isn't there yet, links as links; throws when it can't. */
  copy: (from: string, to: string) => void;
  warn: (line: string) => void;
  afterAll: (fn: () => void) => void;
  /** Once per process: the first helper made sweeps, the rest don't. */
  sweep: { done: boolean };
}

const processSweep = { done: false };

const defaults: TempDirDeps = {
  now: Date.now,
  tmpdir: osTmpdir,
  platform: process.platform,
  env: process.env,
  run: (file, args) => {
    spawnSync(file, args, {
      shell: false,
      windowsHide: true,
      timeout: TOOL_TIMEOUT_MS,
      stdio: 'ignore',
    });
  },
  rename: renameSync,
  rm: (folder) => {
    rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
  },
  copy: copyTree,
  warn: (line) => {
    console.warn(line);
  },
  afterAll: vitestAfterAll,
  sweep: processSweep,
};

/**
 * A new empty folder for a test: `<parent>/rampart-<label>-XXXXXX/work`, the marker beside it
 * in the marked folder (`parent` is the temp folder unless given). `suiteTempDir` removes it
 * after the suite; a helper that runs outside vitest (a fixture builder) uses this directly and
 * removes it itself with `dropTempDir`.
 */
export function makeTempDir(label: string, parent: string = osTmpdir()): string {
  if (label === '' || /[\\/]/.test(label) || label.includes('..')) {
    throw new Error(`A temp folder's label names the suite, not a path: ${JSON.stringify(label)}`);
  }
  const marked = mkdtempSync(join(parent, `rampart-${label}-`));
  writeFileSync(
    join(marked, TEMP_MARKER),
    'Made by a Rampart test run (apps/api/src/testing/temp-dir.ts); safe to delete once it ends.\n',
  );
  const folder = join(marked, WORK);
  mkdirSync(folder);
  return folder;
}

/** Removes a folder `makeTempDir` returned, marked folder and all, with the steps above. */
export function dropTempDir(folder: string, overrides: Partial<TempDirDeps> = {}): void {
  removeMarkedDir(dirname(folder), { ...defaults, ...overrides });
}

/**
 * Call once at a suite's top level. The returned `tempDir(label, parent?)` makes a marked folder
 * (under the temp folder, or under `parent` for one that must sit elsewhere, such as another
 * drive) and the one `afterAll` this registers removes every folder it made. A suite's own
 * `afterEach` removal of the folder it was given is fine too: the marked folder still goes here.
 */
export function suiteTempDir(
  overrides: Partial<TempDirDeps> = {},
): (label: string, parent?: string) => string {
  const deps: TempDirDeps = { ...defaults, ...overrides };
  if (!deps.sweep.done) {
    deps.sweep.done = true;
    sweepStaleTempDirs(deps);
  }
  const made: string[] = [];
  deps.afterAll(() => {
    for (const marked of made.splice(0)) removeMarkedDir(marked, deps);
  });
  return (label, parent = deps.tmpdir()) => {
    const folder = makeTempDir(label, parent);
    made.push(dirname(folder));
    return folder;
  };
}

/** `%SystemRoot%\System32\<name>`, never a PATH lookup (as `key-acl.ts` runs its tools). */
function systemTool(env: TempDirDeps['env'], name: string): string {
  const root = env.SystemRoot ?? env.windir ?? 'C:\\Windows';
  return win32.join(win32.isAbsolute(root) ? root : 'C:\\Windows', 'System32', name);
}

function isDirectory(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false;
}

function errorCode(error: unknown): string {
  if (typeof error === 'object' && error !== null) {
    const { code } = error as { code?: unknown };
    if (typeof code === 'string') return code;
  }
  return error instanceof Error ? error.name : 'error';
}

/**
 * The ACL reset (Windows), then `rm`. Returns the error code when the folder is still there, or
 * nothing when it is gone.
 */
function removeWhole(folder: string, deps: TempDirDeps): string | undefined {
  if (deps.platform === 'win32') {
    // `/l` keeps the reset on a link itself: a test's junction into the repo is never followed.
    try {
      deps.run(systemTool(deps.env, 'icacls.exe'), [folder, '/reset', '/t', '/c', '/q', '/l']);
    } catch {
      // Best effort: `rm` tells whether the folder can go.
    }
  }
  try {
    deps.rm(folder);
    return undefined;
  } catch (error) {
    return existsSync(folder) ? errorCode(error) : undefined;
  }
}

/**
 * Removes one marked folder with the steps above. Never deletes anything inside it one by one:
 * the folder goes whole, moves whole, or stays whole.
 */
function removeMarkedDir(folder: string, deps: TempDirDeps): void {
  if (!existsSync(folder)) return;
  if (removeWhole(folder, deps) === undefined) return;
  const chosen = deps.env.RAMPART_LEFTOVERS_DIR;
  const leftovers = chosen ?? join(deps.tmpdir(), LEFTOVERS_FOLDER);
  if (chosen === undefined && !existsSync(leftovers)) {
    try {
      mkdirSync(leftovers);
    } catch {
      // Told below: the folder stays where it is.
    }
  }
  if (!isDirectory(leftovers)) {
    deps.warn(
      `A test temp folder couldn't be removed and was left in place: ${folder} (the leftovers ` +
        `folder ${leftovers} doesn't exist; set RAMPART_LEFTOVERS_DIR to one that does)`,
    );
    return;
  }
  const target = join(leftovers, basename(folder));
  try {
    deps.rename(folder, target);
  } catch (error) {
    if (errorCode(error) === 'EXDEV') {
      moveAcrossDrives(folder, target, deps);
      return;
    }
    deps.warn(
      `A test temp folder couldn't be removed or moved to ${leftovers} (${errorCode(error)}) ` +
        `and was left in place: ${folder}`,
    );
    return;
  }
  deps.warn(`A test temp folder couldn't be removed and was moved to ${target}: ${folder}`);
}

/**
 * The move when `target` is on another drive and a rename can't do it: copy, then remove the
 * original, in that order, so the folder is never gone without its copy. A copy that fails
 * leaves the original as it was; what the copy made at `target` goes only when this call made
 * `target`, never when it was there before.
 */
function moveAcrossDrives(folder: string, target: string, deps: TempDirDeps): void {
  const targetWasThere = existsSync(target);
  try {
    deps.copy(folder, target);
  } catch (error) {
    let partial = '';
    if (!targetWasThere && existsSync(target)) {
      try {
        deps.rm(target);
      } catch (rmError) {
        partial = ` and its partial copy was left there (${errorCode(rmError)})`;
      }
    }
    deps.warn(
      `A test temp folder couldn't be removed, and its copy to ${target} failed ` +
        `(${errorCode(error)})${partial}; the folder was left in place: ${folder}`,
    );
    return;
  }
  const code = removeWhole(folder, deps);
  if (code !== undefined) {
    deps.warn(
      `A test temp folder couldn't be removed after its copy to ${target} (${code}) and was ` +
        `left in place: ${folder}`,
    );
    return;
  }
  deps.warn(
    `A test temp folder couldn't be removed and was moved (copied across drives) to ${target}: ` +
      folder,
  );
}

/**
 * Copies a folder to a path that isn't there yet, as it is: a folder as a folder, a file by its
 * bytes, a junction or symlink as a link to the same target, never followed, so a test's junction
 * into the repo copies as one entry. Throws `EEXIST` when `to` is there, whatever it is. (Not
 * `fs.cpSync({ verbatimSymlinks: true })`: on Node 24 that follows a Windows junction and copies
 * what it points to.) A link to a folder becomes a junction, which needs no privilege on Windows.
 */
export function copyTree(from: string, to: string): void {
  const info = lstatSync(from);
  if (info.isSymbolicLink()) {
    const toFolder = statSync(from, { throwIfNoEntry: false })?.isDirectory() ?? false;
    symlinkSync(readlinkSync(from), to, toFolder ? 'junction' : 'file');
    return;
  }
  if (info.isDirectory()) {
    mkdirSync(to);
    for (const name of readdirSync(from)) copyTree(join(from, name), join(to, name));
    return;
  }
  copyFileSync(from, to, fsConstants.COPYFILE_EXCL);
}

/** A real folder (not a link of any kind) named `rampart-*` that holds the marker. */
function isMarkedTempDir(root: string, entry: Dirent): boolean {
  if (!entry.name.startsWith('rampart-') || entry.isSymbolicLink() || !entry.isDirectory()) {
    return false;
  }
  const folder = join(root, entry.name);
  const info = lstatSync(folder, { throwIfNoEntry: false });
  if (info === undefined || info.isSymbolicLink() || !info.isDirectory()) return false;
  const marker = lstatSync(join(folder, TEMP_MARKER), { throwIfNoEntry: false });
  return marker?.isFile() ?? false;
}

/**
 * Removes what crashed runs left in the temp folder over `STALE_AFTER_MS` ago: marked `rampart-*`
 * folders only, by their mtime. A temp folder that can't be listed is left alone.
 */
export function sweepStaleTempDirs(deps: TempDirDeps): void {
  const root = deps.tmpdir();
  let entries: Dirent[];
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return;
  }
  const cutoff = deps.now() - STALE_AFTER_MS;
  for (const entry of entries) {
    if (!isMarkedTempDir(root, entry)) continue;
    const folder = join(root, entry.name);
    const info = statSync(folder, { throwIfNoEntry: false });
    if (info === undefined || info.mtimeMs >= cutoff) continue;
    removeMarkedDir(folder, deps);
  }
}
