import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_LEFTOVERS_DIR,
  dropTempDir,
  makeTempDir,
  STALE_AFTER_MS,
  TEMP_MARKER,
  suiteTempDir,
  type TempDirDeps,
} from './temp-dir';

const HOUR = 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 6, 12, 0, 0);
const RM_OPTIONS = { recursive: true, force: true, maxRetries: 5 } as const;

// The sandbox stands in for the real temp folder: every helper under test gets it as `tmpdir`,
// so no test here reads or sweeps the machine's own. It is the one `mkdtempSync` call these
// suites keep, and it carries the marker so a crashed run's sandbox is swept like any other.
const sandboxes: string[] = [];

function sandbox(): string {
  const dir = mkdtempSync(join(tmpdir(), 'rampart-temp-dir-test-'));
  writeFileSync(join(dir, TEMP_MARKER), '');
  sandboxes.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of sandboxes.splice(0)) rmSync(dir, RM_OPTIONS);
});

interface Fake {
  deps: TempDirDeps;
  hooks: (() => void)[];
  warnings: string[];
  calls: string[];
}

/** Deps that touch only `root`: the hooks, warnings and tool calls are recorded, not run. */
function fake(root: string, overrides: Partial<TempDirDeps> = {}): Fake {
  const hooks: (() => void)[] = [];
  const warnings: string[] = [];
  const calls: string[] = [];
  const deps: TempDirDeps = {
    now: () => NOW,
    tmpdir: () => root,
    platform: 'linux',
    env: {},
    run: (file, args) => {
      calls.push(`run ${file} ${args.join(' ')}`);
    },
    rename: renameSync,
    rm: (folder) => {
      calls.push(`rm ${folder}`);
      rmSync(folder, RM_OPTIONS);
    },
    warn: (line) => {
      warnings.push(line);
    },
    afterAll: (fn) => {
      hooks.push(fn);
    },
    sweep: { done: true },
    ...overrides,
  };
  return { deps, hooks, warnings, calls };
}

/** Runs the one `afterAll` the helper registered. */
function finishSuite(fixture: Fake): void {
  expect(fixture.hooks).toHaveLength(1);
  fixture.hooks[0]?.();
}

/** A folder with a marker and a few files in it, its mtime set to `ageMs` before NOW. */
function markedFolder(root: string, name: string, ageMs: number, marker = true): string {
  const folder = join(root, name);
  mkdirSync(join(folder, 'nested'), { recursive: true });
  writeFileSync(join(folder, 'nested', 'deep.txt'), 'deep');
  writeFileSync(join(folder, 'top.txt'), 'top');
  if (marker) writeFileSync(join(folder, TEMP_MARKER), '');
  const at = new Date(NOW - ageMs);
  utimesSync(folder, at, at);
  return folder;
}

const rmRefuses: TempDirDeps['rm'] = (folder) => {
  throw Object.assign(new Error(`EPERM: operation not permitted, rm '${folder}'`), {
    code: 'EPERM',
  });
};

describe('temp-dir', () => {
  it('makes marked folders and removes them after the suite', () => {
    const root = sandbox();
    const fixture = fake(root);
    const tempDir = suiteTempDir(fixture.deps);

    // The suite gets an empty `work` folder inside the marked one, so a check that nothing was
    // written to its folder sees only its own files.
    const x = tempDir('x');
    const y = tempDir('y');
    const markedX = dirname(x);
    const markedY = dirname(y);
    expect(basename(x)).toBe('work');
    expect(readdirSync(x)).toEqual([]);
    expect(dirname(markedX)).toBe(root);
    expect(basename(markedX)).toMatch(/^rampart-x-[A-Za-z0-9]{6}$/);
    expect(basename(markedY)).toMatch(/^rampart-y-[A-Za-z0-9]{6}$/);
    expect(markedX).not.toBe(markedY);
    expect(existsSync(join(markedX, TEMP_MARKER))).toBe(true);
    expect(lstatSync(join(markedX, TEMP_MARKER)).isFile()).toBe(true);
    expect(readdirSync(markedY).sort()).toEqual([TEMP_MARKER, 'work']);
    writeFileSync(join(x, 'kept-until-the-end.txt'), 'x');

    // A label names the suite, never a path.
    expect(() => tempDir('')).toThrow(/label/);
    expect(() => tempDir('a/b')).toThrow(/label/);
    expect(() => tempDir('a\\b')).toThrow(/label/);
    expect(() => tempDir('..')).toThrow(/label/);

    // A folder may sit elsewhere (another drive, inside another folder) and is marked the same.
    const elsewhere = join(root, 'elsewhere');
    mkdirSync(elsewhere);
    const z = tempDir('z', elsewhere);
    expect(dirname(dirname(z))).toBe(elsewhere);
    expect(existsSync(join(dirname(z), TEMP_MARKER))).toBe(true);

    // A suite's own afterEach may have removed its folder already: the marked one still goes.
    rmSync(y, RM_OPTIONS);

    finishSuite(fixture);
    expect(existsSync(markedX)).toBe(false);
    expect(existsSync(markedY)).toBe(false);
    expect(existsSync(dirname(z))).toBe(false);
    expect(fixture.warnings).toEqual([]);
    expect(fixture.calls).toEqual([`rm ${markedX}`, `rm ${markedY}`, `rm ${dirname(z)}`]);
    expect(readdirSync(root).sort()).toEqual([TEMP_MARKER, 'elsewhere']);

    // Removing again is a no-op: nothing runs for a folder that is gone.
    finishSuite(fixture);
    expect(fixture.calls).toHaveLength(3);

    // Outside vitest a helper makes one directly and drops it itself, the same way.
    const direct = makeTempDir('direct', root);
    expect(readdirSync(dirname(direct)).sort()).toEqual([TEMP_MARKER, 'work']);
    const dropped = fake(root);
    dropTempDir(direct, dropped.deps);
    expect(existsSync(dirname(direct))).toBe(false);
    expect(dropped.calls).toEqual([`rm ${dirname(direct)}`]);
  });

  it('resets the ACL before removing on Windows', () => {
    const root = sandbox();
    const windows = fake(root, { platform: 'win32', env: { SystemRoot: 'C:\\Windows' } });
    const tempDir = suiteTempDir(windows.deps);
    const marked = dirname(tempDir('acl'));
    finishSuite(windows);
    expect(windows.calls).toEqual([
      `run C:\\Windows\\System32\\icacls.exe ${marked} /reset /t /c /q /l`,
      `rm ${marked}`,
    ]);
    expect(existsSync(marked)).toBe(false);
    expect(windows.warnings).toEqual([]);

    // Without SystemRoot the tool is still System32's by absolute path, never a PATH lookup.
    const bare = fake(root, { platform: 'win32', env: {} });
    const bareMarked = dirname(suiteTempDir(bare.deps)('acl-bare'));
    finishSuite(bare);
    expect(bare.calls[0]).toBe(
      `run C:\\Windows\\System32\\icacls.exe ${bareMarked} /reset /t /c /q /l`,
    );

    // A reset that fails is no reason to keep the folder.
    const failing = fake(root, {
      platform: 'win32',
      env: { SystemRoot: 'C:\\Windows' },
      run: () => {
        throw new Error('spawn icacls.exe ENOENT');
      },
    });
    const stubborn = dirname(suiteTempDir(failing.deps)('acl-fails'));
    finishSuite(failing);
    expect(existsSync(stubborn)).toBe(false);
    expect(failing.calls).toEqual([`rm ${stubborn}`]);

    // Elsewhere no tool runs.
    const linux = fake(root, { platform: 'linux', env: { SystemRoot: 'C:\\Windows' } });
    const linuxMarked = dirname(suiteTempDir(linux.deps)('acl-linux'));
    finishSuite(linux);
    expect(linux.calls).toEqual([`rm ${linuxMarked}`]);
    expect(existsSync(linuxMarked)).toBe(false);
    const mac = fake(root, { platform: 'darwin', env: { SystemRoot: 'C:\\Windows' } });
    const macMarked = dirname(suiteTempDir(mac.deps)('acl-darwin'));
    finishSuite(mac);
    expect(mac.calls).toEqual([`rm ${macMarked}`]);
    expect(existsSync(macMarked)).toBe(false);
  });

  it("what can't be removed is moved, never deleted", () => {
    const root = sandbox();
    const leftovers = join(root, 'Delete');
    mkdirSync(leftovers);

    // The leftovers folder exists: the folder goes there whole, and one warning names both.
    const moved = fake(root, { rm: rmRefuses, env: { RAMPART_LEFTOVERS_DIR: leftovers } });
    const tempDir = suiteTempDir(moved.deps);
    const folder = tempDir('locked');
    const marked = dirname(folder);
    mkdirSync(join(folder, 'key'));
    writeFileSync(join(folder, 'key', 'rampart-secret.key'), 'k'.repeat(64));
    writeFileSync(join(folder, 'note.txt'), 'note');
    finishSuite(moved);
    const target = join(leftovers, basename(marked));
    expect(existsSync(marked)).toBe(false);
    expect(readdirSync(target).sort()).toEqual([TEMP_MARKER, 'work']);
    expect(readdirSync(join(target, 'work')).sort()).toEqual(['key', 'note.txt']);
    expect(readFileSync(join(target, 'work', 'key', 'rampart-secret.key'), 'utf8')).toBe(
      'k'.repeat(64),
    );
    expect(readFileSync(join(target, 'work', 'note.txt'), 'utf8')).toBe('note');
    expect(moved.warnings).toHaveLength(1);
    expect(moved.warnings[0]).toContain(marked);
    expect(moved.warnings[0]).toContain(target);
    expect(moved.calls).toEqual([]);

    // No leftovers folder: it stays where it is, whole, and the warning says so.
    const missing = join(root, 'not-there');
    const stays = fake(root, { rm: rmRefuses, env: { RAMPART_LEFTOVERS_DIR: missing } });
    const stuck = suiteTempDir(stays.deps)('stuck');
    writeFileSync(join(stuck, 'note.txt'), 'note');
    finishSuite(stays);
    expect(readdirSync(dirname(stuck)).sort()).toEqual([TEMP_MARKER, 'work']);
    expect(readdirSync(stuck)).toEqual(['note.txt']);
    expect(stays.warnings).toHaveLength(1);
    expect(stays.warnings[0]).toContain(dirname(stuck));
    expect(stays.warnings[0]).toContain('left in place');
    expect(stays.warnings[0]).toContain(`${missing} doesn't exist`);
    expect(existsSync(missing)).toBe(false);

    // A move that fails (another drive: EXDEV) leaves it in place too, and says why.
    const crossDrive = fake(root, {
      rm: rmRefuses,
      env: { RAMPART_LEFTOVERS_DIR: leftovers },
      rename: () => {
        throw Object.assign(new Error('EXDEV: cross-device link not permitted'), {
          code: 'EXDEV',
        });
      },
    });
    const pinned = suiteTempDir(crossDrive.deps)('pinned');
    writeFileSync(join(pinned, 'note.txt'), 'note');
    finishSuite(crossDrive);
    expect(readdirSync(pinned)).toEqual(['note.txt']);
    expect(crossDrive.warnings).toHaveLength(1);
    expect(crossDrive.warnings[0]).toContain(dirname(pinned));
    expect(crossDrive.warnings[0]).toContain('left in place');
    expect(crossDrive.warnings[0]).toContain('EXDEV');

    // Unset, the leftovers folder is D:\Delete when it exists; the move is only ever a rename.
    const renames: [string, string][] = [];
    const byDefault = fake(root, {
      rm: rmRefuses,
      env: {},
      rename: (from, to) => {
        renames.push([from, to]);
      },
    });
    const plain = dirname(suiteTempDir(byDefault.deps)('plain'));
    finishSuite(byDefault);
    if (existsSync(DEFAULT_LEFTOVERS_DIR)) {
      expect(renames).toEqual([[plain, join(DEFAULT_LEFTOVERS_DIR, basename(plain))]]);
    } else {
      expect(renames).toEqual([]);
      expect(byDefault.warnings[0]).toContain(DEFAULT_LEFTOVERS_DIR);
    }
    expect(byDefault.warnings).toHaveLength(1);
  });

  it('sweeps only marked stale folders', () => {
    const root = sandbox();
    const stale = markedFolder(root, 'rampart-old-abc123', 7 * HOUR);
    const fresh = markedFolder(root, 'rampart-fresh-abc123', 5 * HOUR);
    const onTheLine = markedFolder(root, 'rampart-exact-abc123', STALE_AFTER_MS);
    const theirs = markedFolder(root, 'rampart-pg-howard', 48 * HOUR, false);
    const unrelated = markedFolder(root, 'other-old-abc123', 7 * HOUR);
    const linkTarget = markedFolder(root, 'target-of-link', 7 * HOUR);
    const link = join(root, 'rampart-link-abc123');
    symlinkSync(linkTarget, link, 'junction');
    const file = join(root, 'rampart-app.log');
    writeFileSync(file, 'a log, not a folder');

    const flag = { done: false };
    const first = fake(root, { sweep: flag });
    suiteTempDir(first.deps);
    expect(existsSync(stale)).toBe(false);
    expect(readdirSync(fresh).sort()).toEqual([TEMP_MARKER, 'nested', 'top.txt']);
    expect(existsSync(onTheLine)).toBe(true);
    expect(readdirSync(theirs).sort()).toEqual(['nested', 'top.txt']);
    expect(existsSync(unrelated)).toBe(true);
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readdirSync(linkTarget).sort()).toEqual([TEMP_MARKER, 'nested', 'top.txt']);
    expect(existsSync(file)).toBe(true);
    expect(first.calls).toEqual([`rm ${stale}`]);
    expect(first.warnings).toEqual([]);
    expect(flag.done).toBe(true);

    // Once per process: a second helper with the same flag sweeps nothing.
    const later = markedFolder(root, 'rampart-later-abc123', 9 * HOUR);
    const second = fake(root, { sweep: flag });
    suiteTempDir(second.deps);
    expect(existsSync(later)).toBe(true);
    expect(second.calls).toEqual([]);

    // A new process would.
    const third = fake(root, { sweep: { done: false } });
    suiteTempDir(third.deps);
    expect(existsSync(later)).toBe(false);
    expect(third.calls).toEqual([`rm ${later}`]);

    // A temp folder that can't be listed is left alone, and the suite still gets its helper.
    const nowhere = fake(join(root, 'nowhere'), { sweep: { done: false } });
    expect(() => suiteTempDir(nowhere.deps)).not.toThrow();
    expect(nowhere.calls).toEqual([]);
  });

  it('every suite uses the helper', () => {
    const repo = fileURLToPath(new URL('../../../../', import.meta.url));
    const own = join(repo, 'apps', 'api', 'src', 'testing', 'temp-dir.test.ts');
    const skipped = new Set(['node_modules', 'dist', '.cache', 'out']);
    const direct = /\bmkdtemp(?:Sync)?\s*\(/;
    const imported =
      /import\s*(?:type\s*)?\{[^}]*\bmkdtemp(?:Sync)?\b[^}]*\}\s*from\s*['"]node:fs(?:\/promises)?['"]/;
    const offenders: string[] = [];
    for (const area of [join(repo, 'apps', 'api'), join(repo, 'tests', 'repo')]) {
      for (const entry of readdirSync(area, { recursive: true, withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith('.test.ts')) continue;
        const path = join(entry.parentPath, entry.name);
        if (path === own) continue;
        if (
          relative(area, path)
            .split(sep)
            .some((part) => skipped.has(part))
        )
          continue;
        const code = readFileSync(path, 'utf8');
        if (direct.test(code) || imported.test(code)) {
          offenders.push(relative(repo, path).split(sep).join('/'));
        }
      }
    }
    expect(offenders.sort()).toEqual([]);
  });
});
