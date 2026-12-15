// Review pages for the plain-words help: `pnpm --filter @rampart/catalog help:review -- --out <folder>`.
// Writes one self-contained `<CODE>.html` per drafted family into the folder, and nothing else.
// It never deletes a file. No `--out` is an error and writes nothing.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { splitBlanks, type HelpFamilyFile, type RequirementHelp } from '../src/help';
import { loadHelp } from '../src/help-load';
import { loadCatalog } from '../src/load';
import type { Catalog, Requirement } from '../src/types';

const escapeHtml = (text: string): string =>
  text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

/** Example text with each [blank] marked so it stands out. */
function withBlanks(text: string): string {
  return splitBlanks(text)
    .map((s) =>
      s.kind === 'blank' ? `<mark class="blank">${escapeHtml(s.text)}</mark>` : escapeHtml(s.text),
    )
    .join('');
}

const list = (items: string[]): string =>
  `<ul>${items.map((i) => `<li>${escapeHtml(i)}</li>`).join('')}</ul>`;

function state(entry: RequirementHelp): string {
  return entry.reviewedBy === null || entry.reviewedOn === null
    ? '<p class="state draft">DRAFT — NOT YET REVIEWED</p>'
    : `<p class="state done">Reviewed by ${escapeHtml(entry.reviewedBy)} on ${escapeHtml(entry.reviewedOn)}</p>`;
}

function block(entry: RequirementHelp, requirement: Requirement): string {
  const objectives = requirement.objectives
    .map((o) => `<li><span class="oid">${escapeHtml(o.id)}</span> ${escapeHtml(o.text)}</li>`)
    .join('');
  return `<section>
<h2>${escapeHtml(entry.requirementId)}</h2>
${state(entry)}
<h3>NIST text, as published</h3>
<p class="nist">${escapeHtml(requirement.text)}</p>
<h3>Assessment objectives, as published</h3>
<ul class="objectives">${objectives}</ul>
<h3>What it asks</h3>
<p>${escapeHtml(entry.asks)}</p>
<h3>Example statement (replace the blanks)</h3>
<p>${withBlanks(entry.exampleStatement)}</p>
<h3>Evidence an assessor usually asks to see</h3>
${list(entry.usualEvidence)}
<h3>Common mistakes</h3>
${list(entry.commonMistakes)}
</section>`;
}

const CSS = `
:root{color-scheme:light dark;--bg:#fff;--fg:#1a1a1a;--muted:#4a4a4a;--line:#c9c9c9;--card:#f6f6f4;--blank:#fff0a8;--draft:#8a3b00;--done:#1d5c2e}
@media (prefers-color-scheme:dark){:root{--bg:#16181b;--fg:#ececec;--muted:#b8b8b8;--line:#444;--card:#202327;--blank:#5c4a00;--draft:#ffb878;--done:#8fd9a0}}
*{box-sizing:border-box}
body{margin:0 auto;max-width:46rem;padding:1rem;background:var(--bg);color:var(--fg);font:1.0625rem/1.55 system-ui,-apple-system,"Segoe UI",sans-serif;overflow-wrap:anywhere}
h1{font-size:1.6rem;line-height:1.25}h2{font-size:1.3rem;margin:0 0 .25rem}
h3{font-size:1rem;margin:1.1rem 0 .25rem;color:var(--muted)}
section{background:var(--card);border:1px solid var(--line);border-radius:.5rem;padding:1rem;margin:1.25rem 0}
.state{font-weight:700;margin:.25rem 0}.draft{color:var(--draft)}.done{color:var(--done)}
.nist{border-left:4px solid var(--line);padding-left:.75rem;margin:.25rem 0}
.oid{font-weight:700;color:var(--muted)}ul{padding-left:1.3rem}.objectives{list-style:none;padding-left:0}
mark.blank{background:var(--blank);color:inherit;font-weight:700;border-radius:.2rem;padding:0 .2rem}
pre{white-space:pre-wrap;background:var(--card);border:1px solid var(--line);border-radius:.5rem;padding:.75rem;font:1rem/1.45 ui-monospace,Consolas,monospace}
`;

/** The review page of one drafted family. The same data always gives the same bytes. */
export function renderFamilyPage(
  catalog: Catalog,
  file: HelpFamilyFile,
  baseline = 'NIST SP 800-171 Rev 2',
): string {
  const family = catalog.families.find((f) => f.code === file.family);
  const name = family?.name ?? file.family;
  const byId = new Map(catalog.requirements.map((r) => [r.id, r]));
  const reviewed = file.entries.filter((e) => e.reviewedBy !== null).length;
  const summary =
    reviewed === 0
      ? `DRAFT — NOT YET REVIEWED: 0 of ${String(file.entries.length)} entries reviewed`
      : `${String(reviewed)} of ${String(file.entries.length)} entries reviewed`;
  const blocks = file.entries
    .map((e) => {
      const requirement = byId.get(e.requirementId);
      return requirement ? block(e, requirement) : '';
    })
    .join('\n');
  const command = `pnpm --filter @rampart/catalog help:approve -- --family ${file.family} --by "<your name>" --on <YYYY-MM-DD>`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(`${file.family} ${name}: plain-words help review`)}</title>
<style>${CSS}</style>
</head>
<body>
<h1>${escapeHtml(`${file.family}: ${name}`)}</h1>
<p>Plain-words help for review. Baseline: ${escapeHtml(baseline)}.</p>
<p class="state ${reviewed === 0 ? 'draft' : 'done'}">${escapeHtml(summary)}</p>
${blocks}
<h2>Approve</h2>
<p>Reply "approve ${escapeHtml(file.family)}", or send the changes you want.</p>
<p>To stamp the family as reviewed, run:</p>
<pre>${escapeHtml(command)}</pre>
</body>
</html>
`;
}

export interface ReviewResult {
  code: 0 | 1;
  lines: string[];
}

/** Writes `<CODE>.html` for each drafted family into `out`; returns the files written. */
export function writePages(out: string, catalog: Catalog, families: HelpFamilyFile[]): string[] {
  const drafted = families.filter((f) => f.entries.length > 0);
  if (drafted.length > 0) mkdirSync(out, { recursive: true });
  return drafted.map((f) => {
    const path = join(out, `${f.family}.html`);
    writeFileSync(path, renderFamilyPage(catalog, f));
    return path;
  });
}

/** The command line: `--out <folder>` is required. */
export function reviewMain(args: string[]): ReviewResult {
  const at = args.indexOf('--out');
  const out = at >= 0 ? args[at + 1] : undefined;
  if (!out || out.startsWith('--')) {
    return { code: 1, lines: ['error: --out <folder> is required (where the pages are written)'] };
  }
  const files = writePages(resolve(out), loadCatalog(), loadHelp().families);
  return { code: 0, lines: files.map((f) => `wrote ${f}`) };
}

const entry = process.argv[1];
if (entry && resolve(entry).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  const result = reviewMain(process.argv.slice(2));
  for (const line of result.lines) (result.code ? console.error : console.log)(line);
  process.exitCode = result.code;
}
