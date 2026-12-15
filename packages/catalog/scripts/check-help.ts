// Build check for the plain-words help files: `pnpm --filter @rampart/catalog build`.
// Prints one line per readability warning and a summary, and exits 0. On a schema problem it
// prints each one as `error: …` and exits 1, so `pnpm -r build` and `pnpm verify` stop.
// `--dir <folder>` checks another folder of help files (the tests use it).
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { helpProblems, helpWarnings, parseHelp } from '../src/help';
import { helpSummary } from '../src/help-load';
import { loadCatalog } from '../src/load';
import type { Catalog } from '../src/types';

const defaultDir = fileURLToPath(new URL('../data/help/', import.meta.url));

export interface CheckResult {
  code: 0 | 1;
  lines: string[];
}

/** Reads and checks every help file in `dir`. */
export function checkHelp(dir: string, catalog: Catalog = loadCatalog()): CheckResult {
  const errors: string[] = [];
  const read = (name: string): unknown => {
    let text: string;
    try {
      text = readFileSync(join(dir, name), 'utf8');
    } catch (error) {
      errors.push(`${name}: cannot be read (${(error as NodeJS.ErrnoException).code ?? 'error'})`);
      return undefined;
    }
    try {
      return JSON.parse(text) as unknown;
    } catch (error) {
      errors.push(`${name}: is not valid JSON (${(error as Error).message})`);
      return undefined;
    }
  };
  const raw = {
    families: catalog.families.map((f) => read(`${f.code}.json`)),
    oftenFailed: read('often-failed.json'),
    notes: read('notes.json'),
  };
  if (errors.length === 0) errors.push(...helpProblems(catalog, raw));
  if (errors.length > 0) return { code: 1, lines: errors.map((e) => `error: ${e}`) };

  const index = parseHelp(catalog, raw);
  const summary = helpSummary(index);
  return {
    code: 0,
    lines: [
      ...helpWarnings(index).map(
        (w) => `warning: ${w.requirementId} ${w.field}: ${String(w.words)} words: "${w.sentence}"`,
      ),
      `help: ${String(summary.withHelp)} of ${String(summary.requirements)} requirements, ${String(summary.reviewed)} reviewed`,
    ],
  };
}

const entry = process.argv[1];
if (entry && resolve(entry).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  const args = process.argv.slice(2);
  const at = args.indexOf('--dir');
  const dir = at >= 0 && args[at + 1] ? resolve(args[at + 1] ?? '') : defaultDir;
  const result = checkHelp(dir);
  for (const line of result.lines) console.log(line);
  process.exitCode = result.code;
}
