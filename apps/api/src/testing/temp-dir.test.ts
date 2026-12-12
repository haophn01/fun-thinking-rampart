import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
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
  copyTree,
  LEFTOVERS_FOLDER,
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
    copy: (from, to) => {
      calls.push(`copy ${from} ${to}`);
      copyTree(from, to);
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

function fsError(code: string, message: string): Error {
  return Object.assign(new Error(`${code}: ${message}`), { code });
}

const rmRefuses: TempDirDeps['rm'] = (folder) => {
  throw fsError('EPERM', `operation not permitted, rm '${folder}'`);
};

/** The rename of a folder onto another drive, which Windows refuses. */
const renameAcrossDrives: TempDirDeps['rename'] = (from, to) => {
  throw fsError('EXDEV', `cross-device link not permitted, rename '${from}' -> '${to}'`);
};

/** A folder with a marker, a `work` folder with files in it, and a junction out of it. */
function lockedFolder(
  root: string,
  fixture: Fake,
  label: string,
): { marked: string; outside: string } {
  const folder = suiteTempDir(fixture.deps)(label);
  mkdirSync(join(folder, 'key'));
  writeFileSync(join(folder, 'key', 'rampart-secret.key'), 'k'.repeat(64));
  writeFileSync(join(folder, 'note.txt'), 'note');
  const outside = join(root, `outside-${label}`);
  mkdirSync(outside);
  writeFileSync(join(outside, 'canary.txt'), 'canary');
  symlinkSync(outside, join(folder, 'junc'), 'junction');
  return { marked: dirname(folder), outside };
}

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

    // A move that fails for any reason but another drive (a file held open: EPERM, EBUSY) leaves
    // it in place too, whole and uncopied, and says why.
    for (const code of ['EPERM', 'EBUSY']) {
      const held = fake(root, {
        rm: rmRefuses,
        env: { RAMPART_LEFTOVERS_DIR: leftovers },
        rename: (from, to) => {
          throw fsError(code, `rename '${from}' -> '${to}'`);
        },
      });
      const pinned = suiteTempDir(held.deps)('pinned');
      writeFileSync(join(pinned, 'note.txt'), 'note');
      finishSuite(held);
      expect(readdirSync(pinned)).toEqual(['note.txt']);
      expect(existsSync(join(leftovers, basename(dirname(pinned))))).toBe(false);
      expect(held.calls).toEqual([]);
      expect(held.warnings).toHaveLength(1);
      expect(held.warnings[0]).toContain(dirname(pinned));
      expect(held.warnings[0]).toContain('left in place');
      expect(held.warnings[0]).toContain(code);
    }
  });

  it("unset, what can't be removed goes to a leftovers folder in the temp folder", () => {
    const root = sandbox();
    const leftovers = join(root, LEFTOVERS_FOLDER);
    expect(LEFTOVERS_FOLDER).toBe('rampart-test-leftovers');

    // No RAMPART_LEFTOVERS_DIR: the folder is <temp>/rampart-test-leftovers, made the first time
    // it is needed, and a rename that works needs no copy.
    expect(existsSync(leftovers)).toBe(false);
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
    expect(renames).toEqual([[plain, join(leftovers, basename(plain))]]);
    expect(lstatSync(leftovers).isDirectory()).toBe(true);
    expect(byDefault.warnings).toHaveLength(1);
    expect(byDefault.warnings[0]).toContain(join(leftovers, basename(plain)));
    expect(byDefault.calls).toEqual([]);

    // A real move lands there whole, and the next run's sweep leaves the leftovers folder and
    // what is in it alone, however old: the folder itself holds no marker.
    const moved = fake(root, { rm: rmRefuses, env: {} });
    const kept = dirname(suiteTempDir(moved.deps)('kept'));
    finishSuite(moved);
    expect(existsSync(kept)).toBe(false);
    expect(readdirSync(join(leftovers, basename(kept))).sort()).toEqual([TEMP_MARKER, 'work']);
    const old = new Date(NOW - 10 * STALE_AFTER_MS);
    utimesSync(leftovers, old, old);
    utimesSync(join(leftovers, basename(kept)), old, old);
    const later = fake(root, { sweep: { done: false } });
    suiteTempDir(later.deps);
    expect(existsSync(join(leftovers, basename(kept), TEMP_MARKER))).toBe(true);

    // Set, RAMPART_LEFTOVERS_DIR wins, and the default folder is not made.
    const other = sandbox();
    const chosen = join(other, 'chosen');
    mkdirSync(chosen);
    const overridden = fake(other, { rm: rmRefuses, env: { RAMPART_LEFTOVERS_DIR: chosen } });
    const picked = dirname(suiteTempDir(overridden.deps)('picked'));
    finishSuite(overridden);
    expect(readdirSync(chosen)).toEqual([basename(picked)]);
    expect(existsSync(join(other, LEFTOVERS_FOLDER))).toBe(false);

    // The default folder can't be made (a file holds its name): the folder stays, whole, and the
    // warning says so.
    const blocked = sandbox();
    writeFileSync(join(blocked, LEFTOVERS_FOLDER), 'not a folder');
    const stuckFake = fake(blocked, { rm: rmRefuses, env: {} });
    const stuck = suiteTempDir(stuckFake.deps)('stuck');
    finishSuite(stuckFake);
    expect(readdirSync(dirname(stuck)).sort()).toEqual([TEMP_MARKER, 'work']);
    expect(stuckFake.warnings).toHaveLength(1);
    expect(stuckFake.warnings[0]).toContain('left in place');
    expect(stuckFake.warnings[0]).toContain(join(blocked, LEFTOVERS_FOLDER));
  });

  it('names no folder of one machine', () => {
    const source = readFileSync(fileURLToPath(new URL('./temp-dir.ts', import.meta.url)), 'utf8');
    expect(source).not.toMatch(/[A-Za-z]:\\\\?Delete|[A-Za-z]:\/Delete/);
  });

  it("what can't be removed is moved across drives by copy, then the original goes", () => {
    const root = sandbox();
    const leftovers = join(root, 'Delete');
    mkdirSync(leftovers);

    // Temp on C:, the leftovers folder on D:: the rename fails with EXDEV, so the folder is
    // copied there as it is (a junction stays a junction, never followed), and only then is the
    // original removed, with the ACL reset first as any removal here.
    const copied = { done: false };
    const across = fake(root, {
      platform: 'win32',
      env: { SystemRoot: 'C:\\Windows', RAMPART_LEFTOVERS_DIR: leftovers },
      rename: renameAcrossDrives,
      rm: (folder) => {
        across.calls.push(`rm ${folder}`);
        if (!copied.done) throw fsError('EPERM', `operation not permitted, rm '${folder}'`);
        rmSync(folder, RM_OPTIONS);
      },
      copy: (from, to) => {
        across.calls.push(`copy ${from} ${to}`);
        copyTree(from, to);
        copied.done = true;
      },
    });
    const { marked, outside } = lockedFolder(root, across, 'locked');
    finishSuite(across);
    const target = join(leftovers, basename(marked));
    expect(existsSync(marked)).toBe(false);
    expect(readdirSync(target).sort()).toEqual([TEMP_MARKER, 'work']);
    expect(readdirSync(join(target, 'work')).sort()).toEqual(['junc', 'key', 'note.txt']);
    expect(readFileSync(join(target, 'work', 'key', 'rampart-secret.key'), 'utf8')).toBe(
      'k'.repeat(64),
    );
    expect(readFileSync(join(target, 'work', 'note.txt'), 'utf8')).toBe('note');
    expect(lstatSync(join(target, 'work', 'junc')).isSymbolicLink()).toBe(true);
    expect(readlinkSync(join(target, 'work', 'junc'))).toBe(outside);
    expect(readdirSync(outside)).toEqual(['canary.txt']);
    const reset = `run C:\\Windows\\System32\\icacls.exe ${marked} /reset /t /c /q /l`;
    expect(across.calls).toEqual([
      reset,
      `rm ${marked}`,
      `copy ${marked} ${target}`,
      reset,
      `rm ${marked}`,
    ]);
    expect(across.warnings).toHaveLength(1);
    expect(across.warnings[0]).toContain(marked);
    expect(across.warnings[0]).toContain(target);
    expect(across.warnings[0]).toContain('was moved');
    expect(across.warnings[0]).not.toContain('left in place');

    // The copy is there but the original still won't go: both stay whole, and the warning says
    // where the copy is and why the original is still in place.
    const stuck = fake(root, {
      env: { RAMPART_LEFTOVERS_DIR: leftovers },
      rename: renameAcrossDrives,
      rm: (folder) => {
        stuck.calls.push(`rm ${folder}`);
        throw fsError('EBUSY', `resource busy or locked, rm '${folder}'`);
      },
    });
    const kept = lockedFolder(root, stuck, 'kept').marked;
    finishSuite(stuck);
    const keptCopy = join(leftovers, basename(kept));
    expect(readdirSync(kept).sort()).toEqual([TEMP_MARKER, 'work']);
    expect(readdirSync(join(kept, 'work')).sort()).toEqual(['junc', 'key', 'note.txt']);
    expect(readdirSync(join(keptCopy, 'work')).sort()).toEqual(['junc', 'key', 'note.txt']);
    expect(stuck.calls).toEqual([`rm ${kept}`, `copy ${kept} ${keptCopy}`, `rm ${kept}`]);
    expect(stuck.warnings).toHaveLength(1);
    expect(stuck.warnings[0]).toContain(kept);
    expect(stuck.warnings[0]).toContain(keptCopy);
    expect(stuck.warnings[0]).toContain('left in place');
    expect(stuck.warnings[0]).toContain('EBUSY');
  });

  it('a failed copy leaves the original in place', () => {
    const root = sandbox();
    const leftovers = join(root, 'Delete');
    mkdirSync(leftovers);
    const original = (marked: string): void => {
      expect(readdirSync(marked).sort()).toEqual([TEMP_MARKER, 'work']);
      expect(readdirSync(join(marked, 'work')).sort()).toEqual(['junc', 'key', 'note.txt']);
      expect(readFileSync(join(marked, 'work', 'note.txt'), 'utf8')).toBe('note');
    };

    // The copy dies midway (a disk error): the part it made goes, since this call made it, the
    // original stays whole, and the warning names both paths and the copy's error.
    const midway = fake(root, {
      env: { RAMPART_LEFTOVERS_DIR: leftovers },
      rename: renameAcrossDrives,
      rm: (folder) => {
        midway.calls.push(`rm ${folder}`);
        if (folder.startsWith(leftovers)) {
          rmSync(folder, RM_OPTIONS);
          return;
        }
        throw fsError('EPERM', `operation not permitted, rm '${folder}'`);
      },
      copy: (from, to) => {
        midway.calls.push(`copy ${from} ${to}`);
        mkdirSync(to);
        writeFileSync(join(to, TEMP_MARKER), '');
        throw fsError('EIO', `i/o error, copyfile '${join(from, 'work', 'note.txt')}'`);
      },
    });
    const halfway = lockedFolder(root, midway, 'halfway').marked;
    finishSuite(midway);
    const partial = join(leftovers, basename(halfway));
    original(halfway);
    expect(existsSync(partial)).toBe(false);
    expect(midway.calls).toEqual([`rm ${halfway}`, `copy ${halfway} ${partial}`, `rm ${partial}`]);
    expect(midway.warnings).toHaveLength(1);
    expect(midway.warnings[0]).toContain(halfway);
    expect(midway.warnings[0]).toContain(partial);
    expect(midway.warnings[0]).toContain('EIO');
    expect(midway.warnings[0]).toContain('left in place');

    // The copy dies before it makes anything: nothing is removed at all.
    const early = fake(root, {
      env: { RAMPART_LEFTOVERS_DIR: leftovers },
      rename: renameAcrossDrives,
      rm: rmRefuses,
      copy: (from, to) => {
        early.calls.push(`copy ${from} ${to}`);
        throw fsError('ENOSPC', `no space left on device, mkdir '${to}'`);
      },
    });
    const untouched = lockedFolder(root, early, 'untouched').marked;
    finishSuite(early);
    original(untouched);
    expect(existsSync(join(leftovers, basename(untouched)))).toBe(false);
    expect(early.calls).toEqual([`copy ${untouched} ${join(leftovers, basename(untouched))}`]);
    expect(early.warnings).toHaveLength(1);
    expect(early.warnings[0]).toContain('ENOSPC');
    expect(early.warnings[0]).toContain('left in place');

    // The target was already there (not this call's): the real copy refuses to write into it,
    // and it is left as it was.
    const taken = fake(root, {
      env: { RAMPART_LEFTOVERS_DIR: leftovers },
      rename: renameAcrossDrives,
      rm: (folder) => {
        taken.calls.push(`rm ${folder}`);
        rmRefuses(folder);
      },
    });
    const clashing = lockedFolder(root, taken, 'clashing').marked;
    const theirs = join(leftovers, basename(clashing));
    mkdirSync(theirs);
    writeFileSync(join(theirs, 'theirs.txt'), 'not ours');
    finishSuite(taken);
    original(clashing);
    expect(readdirSync(theirs)).toEqual(['theirs.txt']);
    expect(taken.calls).toEqual([`rm ${clashing}`, `copy ${clashing} ${theirs}`]);
    expect(taken.warnings).toHaveLength(1);
    expect(taken.warnings[0]).toContain(clashing);
    expect(taken.warnings[0]).toContain(theirs);
    expect(taken.warnings[0]).toContain('EEXIST');
    expect(taken.warnings[0]).toContain('left in place');
    expect(taken.warnings[0]).not.toMatch(/partial/);

    // The part this call made can't be removed either: the warning says it was left there.
    const doubly = fake(root, {
      env: { RAMPART_LEFTOVERS_DIR: leftovers },
      rename: renameAcrossDrives,
      rm: (folder) => {
        doubly.calls.push(`rm ${folder}`);
        throw fsError('EPERM', `operation not permitted, rm '${folder}'`);
      },
      copy: (from, to) => {
        doubly.calls.push(`copy ${from} ${to}`);
        mkdirSync(to);
        throw fsError('EIO', `i/o error, copyfile '${from}'`);
      },
    });
    const twice = lockedFolder(root, doubly, 'twice').marked;
    finishSuite(doubly);
    const stub = join(leftovers, basename(twice));
    original(twice);
    expect(readdirSync(stub)).toEqual([]);
    expect(doubly.calls).toEqual([`rm ${twice}`, `copy ${twice} ${stub}`, `rm ${stub}`]);
    expect(doubly.warnings).toHaveLength(1);
    expect(doubly.warnings[0]).toContain('EIO');
    expect(doubly.warnings[0]).toContain(stub);
    expect(doubly.warnings[0]).toContain('left in place');
    expect(doubly.warnings[0]).toMatch(/partial/);
  });

  it('copies a folder as it is, a link as a link', () => {
    const root = sandbox();
    const from = join(root, 'from');
    mkdirSync(join(from, 'nested', 'deeper'), { recursive: true });
    writeFileSync(join(from, 'top.txt'), 'top');
    writeFileSync(join(from, 'nested', 'deeper', 'deep.bin'), Buffer.from([0, 1, 2, 255]));
    writeFileSync(join(from, 'nested', 'empty.txt'), '');
    mkdirSync(join(from, 'bare'));
    const outside = join(root, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'canary.txt'), 'canary');
    symlinkSync(outside, join(from, 'nested', 'junc'), 'junction');

    const to = join(root, 'to');
    copyTree(from, to);
    expect(readdirSync(to).sort()).toEqual(['bare', 'nested', 'top.txt']);
    expect(readdirSync(join(to, 'bare'))).toEqual([]);
    expect(readdirSync(join(to, 'nested')).sort()).toEqual(['deeper', 'empty.txt', 'junc']);
    expect(readFileSync(join(to, 'top.txt'), 'utf8')).toBe('top');
    expect(readFileSync(join(to, 'nested', 'empty.txt'), 'utf8')).toBe('');
    expect([...readFileSync(join(to, 'nested', 'deeper', 'deep.bin'))]).toEqual([0, 1, 2, 255]);
    expect(lstatSync(join(to, 'nested', 'junc')).isSymbolicLink()).toBe(true);
    expect(readlinkSync(join(to, 'nested', 'junc'))).toBe(outside);
    expect(readdirSync(outside)).toEqual(['canary.txt']);

    // Into a path that is there already it writes nothing, and says so.
    expect(() => {
      copyTree(from, to);
    }).toThrow(/EEXIST/);
    expect(readdirSync(to).sort()).toEqual(['bare', 'nested', 'top.txt']);
    const file = join(root, 'a-file');
    writeFileSync(file, 'x');
    expect(() => {
      copyTree(from, file);
    }).toThrow(/EEXIST/);
    expect(readFileSync(file, 'utf8')).toBe('x');

    // Removing the copy removes the junction, not what it points to.
    rmSync(to, RM_OPTIONS);
    expect(readdirSync(outside)).toEqual(['canary.txt']);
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
