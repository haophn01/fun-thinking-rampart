import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { eicarBytes } from '../../apps/api/src/uploads/testing/eicar.ts';
import { suiteTempDir } from './helpers/temp-dir.ts';

// The EICAR test string is never committed: a developer's antivirus (Norton, Windows Security)
// would quarantine the file holding it, and the tests build it at run time from pieces
// (apps/api/src/uploads/testing/eicar.ts). This reads every tracked file for it.

const root = join(import.meta.dirname, '..', '..');
const newTempDir = suiteTempDir();

/** Every tracked file, repo-relative with `/`. */
function trackedFiles(): string[] {
  return execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' })
    .split('\0')
    .filter((path) => path !== '');
}

/** The files under `folder` (of `paths`) whose bytes hold `needle` anywhere. */
export function filesHolding(folder: string, paths: string[], needle: Uint8Array): string[] {
  const wanted = Buffer.from(needle);
  return paths.filter((path) => {
    const file = join(folder, ...path.split('/'));
    // A tracked file deleted in the working tree has nothing to read.
    return existsSync(file) && readFileSync(file).includes(wanted);
  });
}

describe('EICAR is never committed', () => {
  it('the search finds a string anywhere in a file, text or binary', () => {
    // A harmless stand-in: the real string is never written to disk outside CI.
    const folder = newTempDir('no-eicar');
    const needle = new TextEncoder().encode('rampart-needle-0451');
    writeFileSync(join(folder, 'start.txt'), 'rampart-needle-0451 and more');
    writeFileSync(
      join(folder, 'end.bin'),
      Buffer.concat([Buffer.from([0, 255, 7]), Buffer.from(needle)]),
    );
    writeFileSync(join(folder, 'split.txt'), 'rampart-needle-\n0451');
    writeFileSync(join(folder, 'none.txt'), 'nothing here');
    expect(
      filesHolding(folder, ['start.txt', 'end.bin', 'split.txt', 'none.txt', 'gone.txt'], needle),
    ).toEqual(['start.txt', 'end.bin']);
  });

  it('no tracked file holds the EICAR string', () => {
    const tracked = trackedFiles();
    // The scan reads the whole tree, the pieces' own file included.
    expect(tracked.length).toBeGreaterThan(500);
    expect(tracked).toContain('apps/api/src/uploads/testing/eicar.ts');
    expect(filesHolding(root, tracked, eicarBytes())).toEqual([]);
  });
});
