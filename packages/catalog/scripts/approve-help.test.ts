import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { approveFamily } from './approve-help';

const packageDir = fileURLToPath(new URL('..', import.meta.url));
const helpDir = join(packageDir, 'data', 'help');
const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true });
});
function copy(): string {
  const dir = mkdtempSync(join(tmpdir(), 'approve-help-'));
  made.push(dir);
  for (const name of readdirSync(helpDir)) copyFileSync(join(helpDir, name), join(dir, name));
  return dir;
}
const read = (dir: string, name: string) => readFileSync(join(dir, `${name}.json`), 'utf8');
const entries = (dir: string, name: string) =>
  (JSON.parse(read(dir, name)) as { entries: Record<string, unknown>[] }).entries;

describe('approve help', () => {
  it('stamps one family', () => {
    const dir = copy();
    const before = Object.fromEntries(readdirSync(dir).map((n) => [n, readFileSync(join(dir, n))]));
    const result = approveFamily(dir, 'AT', 'Pat Doe', '2026-12-14');
    expect(result.code).toBe(0);
    const stamped = entries(dir, 'AT');
    expect(stamped.length).toBeGreaterThan(0);
    for (const e of stamped)
      expect([e.reviewedBy, e.reviewedOn]).toEqual(['Pat Doe', '2026-12-14']);
    // Nothing else changed in the stamped file, and no other file changed.
    const original = entries(copy(), 'AT').map((e) => ({
      ...e,
      reviewedBy: 'Pat Doe',
      reviewedOn: '2026-12-14',
    }));
    expect(stamped).toEqual(original);
    for (const name of readdirSync(dir)) {
      if (name !== 'AT.json')
        expect(readFileSync(join(dir, name)).equals(before[name] as Buffer)).toBe(true);
    }
    expect(read(dir, 'AT').endsWith('}\n')).toBe(true);
  });

  it('refuses bad input', () => {
    const dir = copy();
    // An undrafted family, whatever is drafted in the bundled data.
    const undrafted = `${JSON.stringify({ family: 'CM', entries: [] }, null, 2)}\n`;
    writeFileSync(join(dir, 'CM.json'), undrafted);
    const before = read(dir, 'AT');
    const bad: [string | undefined, string | undefined, string | undefined][] = [
      ['XX', 'Pat', '2026-12-14'],
      ['at', 'Pat', '2026-12-14'],
      [undefined, 'Pat', '2026-12-14'],
      ['CM', 'Pat', '2026-12-14'], // not drafted
      ['AT', '', '2026-12-14'],
      ['AT', '   ', '2026-12-14'],
      ['AT', undefined, '2026-12-14'],
      ['AT', 'Pat', '2026-02-30'],
      ['AT', 'Pat', '14/12/2026'],
      ['AT', 'Pat', ''],
      ['AT', 'Pat', undefined],
    ];
    for (const [family, by, on] of bad) {
      const result = approveFamily(dir, family, by, on);
      expect(result.code, `${String(family)} ${String(by)} ${String(on)}`).toBe(1);
    }
    expect(read(dir, 'AT')).toBe(before);
    expect(read(dir, 'CM')).toBe(undrafted);
  });

  it('repeat runs', () => {
    const dir = copy();
    approveFamily(dir, 'AU', 'Pat Doe', '2026-12-14');
    const once = read(dir, 'AU');
    expect(approveFamily(dir, 'AU', 'Pat Doe', '2026-12-14').code).toBe(0);
    expect(read(dir, 'AU')).toBe(once);
    expect(approveFamily(dir, 'AU', 'Pat Doe', '2026-12-15').code).toBe(0);
    for (const e of entries(dir, 'AU')) expect(e.reviewedOn).toBe('2026-12-15');
    expect(read(dir, 'AU')).not.toBe(once);
  });

  it('the command line exits 1 on bad input and 0 on good, on a copy', () => {
    const dir = copy();
    const run = (...a: string[]) =>
      spawnSync(
        process.execPath,
        ['--import', 'tsx', 'scripts/approve-help.ts', '--dir', dir, ...a],
        {
          cwd: packageDir,
          encoding: 'utf8',
        },
      );
    expect(run('--family', 'AT', '--by', '', '--on', '2026-12-14').status).toBe(1);
    expect(run('--family', 'AT', '--by', 'Pat', '--on', '2026-12-14').status).toBe(0);
    expect(entries(dir, 'AT')[0]?.reviewedBy).toBe('Pat');
  });
});
