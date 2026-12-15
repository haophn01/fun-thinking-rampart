// Stamps a family's help entries as reviewed:
// `pnpm --filter @rampart/catalog help:approve -- --family AC --by "<name>" --on 2026-12-14`.
// Only the human runs it on the real data. Sets reviewedBy and reviewedOn on every entry of that
// family and changes nothing else. `--dir <folder>` points at another folder of help files.
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadCatalog } from '../src/load';

const defaultDir = fileURLToPath(new URL('../data/help/', import.meta.url));

export interface ApproveResult {
  code: 0 | 1;
  message: string;
}

function isRealDate(value: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d;
}

/** Stamps every entry of `family` in `dir`; on any problem the file is left unchanged. */
export function approveFamily(
  dir: string,
  family: string | undefined,
  by: string | undefined,
  on: string | undefined,
): ApproveResult {
  const fail = (message: string): ApproveResult => ({ code: 1, message: `error: ${message}` });
  const code = loadCatalog().families.find((f) => f.code === family)?.code;
  if (!code) return fail(`unknown family ${JSON.stringify(family ?? '')}`);
  const name = (by ?? '').trim();
  if (name === '') return fail('--by needs a name');
  if (on === undefined || !isRealDate(on)) return fail('--on needs a real date, YYYY-MM-DD');

  const path = join(dir, `${code}.json`);
  let file: { family: string; entries: Record<string, unknown>[] };
  try {
    file = JSON.parse(readFileSync(path, 'utf8')) as typeof file;
  } catch {
    return fail(`${code}.json cannot be read`);
  }
  if (!Array.isArray(file.entries) || file.entries.length === 0) {
    return fail(`${code} is not drafted yet; there is nothing to approve`);
  }
  for (const entry of file.entries) {
    entry.reviewedBy = name;
    entry.reviewedOn = on;
  }
  const next = `${JSON.stringify(file, null, 2)}\n`;
  if (next === readFileSync(path, 'utf8')) {
    return { code: 0, message: `${code} already approved by ${name} on ${on}; no change` };
  }
  writeFileSync(path, next);
  return {
    code: 0,
    message: `${code}: ${String(file.entries.length)} entries stamped, reviewed by ${name} on ${on}`,
  };
}

const entry = process.argv[1];
if (entry && resolve(entry).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  const args = process.argv.slice(2);
  const get = (flag: string): string | undefined => {
    const at = args.indexOf(flag);
    return at >= 0 ? args[at + 1] : undefined;
  };
  const dir = get('--dir');
  const result = approveFamily(
    dir ? resolve(dir) : defaultDir,
    get('--family'),
    get('--by'),
    get('--on'),
  );
  (result.code ? console.error : console.log)(result.message);
  process.exitCode = result.code;
}
