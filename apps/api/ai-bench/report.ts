/**
 * The bench's report: `ai-bench.md`, `ai-bench.html` and `ratings.md` from one or more `BenchRun`s,
 * plus every draft as plain text under `drafts/`. A section per machine per prompt arm, and for a
 * machine with several arms an Arms compared table. Pure apart from the injected `write`, so a
 * test sees every path and text without touching a disk.
 */
import type { RubricCheck, RubricResult } from '../src/ai/rubric';
import type { BenchRun, DraftedDraft, DraftResult, ModelRun } from './types';

/** A draft is quick enough when it took this many seconds or fewer. */
export const UNDER_BAR_SECONDS = 90;

const DASH = '—';
const NOTHING_TO_SAY = 'nothing to say yet';
const RATING_HEADER = 'Your rating (usable / needs edits / wrong)';

const CHECKS: { key: keyof Pick<RubricResult, CheckKey>; label: string }[] = [
  { key: 'present_tense', label: 'Present tense' },
  { key: 'objectives_addressed', label: 'Objectives addressed' },
  { key: 'no_invented_names', label: 'No invented names' },
  { key: 'under_300_words', label: 'Under 300 words' },
  { key: 'no_markup', label: 'No markup' },
  { key: 'matches_statuses', label: 'Matches statuses' },
  { key: 'no_copied_help', label: 'No copied help' },
];
type CheckKey = Exclude<keyof RubricResult, 'score' | 'pass'>;

/**
 * A draft's check as stored. A `results.json` written before a check existed has no entry for
 * it, whatever the type says: that reads as undefined.
 */
function storedCheck(rubric: RubricResult, key: CheckKey): RubricCheck | undefined {
  return (rubric as Partial<Record<CheckKey, RubricCheck>>)[key];
}

/** How many checks a draft was scored on: an older run's rubric has fewer than `CHECKS`. */
function checksScored(rubric: RubricResult): number {
  return CHECKS.filter((c) => storedCheck(rubric, c.key) !== undefined).length;
}

/**
 * A drafted draft's number as stored: a `results.json` written before words and prompt tokens
 * were recorded has no such key, whatever the type says. Anything but a finite number reads null.
 */
function storedNumber(draft: DraftedDraft, key: 'words' | 'promptTokens'): number | null {
  const value: unknown = (draft as Partial<DraftedDraft>)[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export interface ModelSummary {
  /** Drafts the model wrote (skipped and failed samples are not drafts). */
  drafts: number;
  /** Drafts whose rubric passed every check it was scored on: its stored `pass`. */
  passes: number;
  skipped: number;
  failed: number;
  medianSeconds: number | null;
  maxSeconds: number | null;
  /** Every draft took 90 s or less and none failed; null when nothing ran at all. */
  allUnderBar: boolean | null;
  medianTokensPerSecond: number | null;
  /** Drafts failing the copy check; null when no draft was scored on it (an older run). */
  copyFails: number | null;
  /** Medians over the drafts that recorded them; null when none did. */
  medianWords: number | null;
  medianPromptTokens: number | null;
}

export interface WriteReportInput {
  runs: BenchRun[];
  /** Every path written starts with this. */
  out: string;
  write: (path: string, text: string) => void | Promise<void>;
}

/** Escapes `& < > " '` so any text is safe inside HTML text or an attribute. */
export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** The middle value, or the mean of the middle two; null for none. */
export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const hi = sorted[mid] as number;
  return sorted.length % 2 === 1 ? hi : ((sorted[mid - 1] as number) + hi) / 2;
}

function isDrafted(d: DraftResult): d is DraftedDraft {
  return d.kind === 'drafted';
}

export function summarizeModel(model: ModelRun): ModelSummary {
  const drafted = model.drafts.filter(isDrafted);
  const failed = model.drafts.filter((d) => d.kind === 'failed').length;
  const skipped = model.drafts.filter((d) => d.kind === 'skipped').length;
  const seconds = drafted.map((d) => d.seconds);
  const rates = drafted.flatMap((d) => (d.tokensPerSecond === null ? [] : [d.tokensPerSecond]));
  const ran = drafted.length + failed > 0;
  const copyChecks = drafted.flatMap((d) => {
    const check = storedCheck(d.rubric, 'no_copied_help');
    return check === undefined ? [] : [check];
  });
  const present = (key: 'words' | 'promptTokens') =>
    drafted.flatMap((d) => {
      const value = storedNumber(d, key);
      return value === null ? [] : [value];
    });
  return {
    drafts: drafted.length,
    passes: drafted.filter((d) => d.rubric.pass).length,
    skipped,
    failed,
    medianSeconds: median(seconds),
    maxSeconds: seconds.length ? Math.max(...seconds) : null,
    allUnderBar: ran ? failed === 0 && seconds.every((s) => s <= UNDER_BAR_SECONDS) : null,
    medianTokensPerSecond: median(rates),
    copyFails: copyChecks.length === 0 ? null : copyChecks.filter((c) => !c.ok).length,
    medianWords: median(present('words')),
    medianPromptTokens: median(present('promptTokens')),
  };
}

/** The same computer, label and Ollama: one machine, whatever prompt it ran. */
function sameComputer(a: BenchRun, b: BenchRun): boolean {
  return (
    a.machine.cpu === b.machine.cpu &&
    a.machine.threads === b.machine.threads &&
    a.machine.memoryGb === b.machine.memoryGb &&
    a.machine.os === b.machine.os &&
    a.machine.label === b.machine.label &&
    a.ollamaVersion === b.ollamaVersion
  );
}

function sameMachine(a: BenchRun, b: BenchRun): boolean {
  return sameComputer(a, b) && a.promptVersion === b.promptVersion;
}

/**
 * Folds runs of one machine and one prompt arm (same computer, label, Ollama and prompt) into one
 * run, so the report has one section per machine per arm. A later run of a model replaces the
 * earlier one in its place. Different machines and arms stay apart, in the order given. The
 * inputs are not changed.
 */
export function mergeRuns(runs: readonly BenchRun[]): BenchRun[] {
  const merged: BenchRun[] = [];
  for (const run of runs) {
    const into = merged.find((m) => sameMachine(m, run));
    if (!into) {
      merged.push({ ...run, models: [...run.models] });
      continue;
    }
    for (const model of run.models) {
      const at = into.models.findIndex((m) => m.tag === model.tag);
      if (at === -1) into.models.push(model);
      else into.models[at] = model;
    }
  }
  return merged;
}

// ---- formatting ----

function num(value: number | null): string {
  return value === null ? DASH : value.toFixed(1);
}

/** A count, or a median of counts: whole as it is, a half with one decimal. */
function count(value: number | null): string {
  if (value === null) return DASH;
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

function size(bytes: number | null): string {
  return bytes === null ? DASH : `${(bytes / 1e9).toFixed(1)} GB`;
}

function yesNo(value: boolean | null): string {
  return value === null ? DASH : value ? 'yes' : 'no';
}

/** One table cell: a pipe or a line break in the text can't split the row. */
function mdCell(text: string): string {
  return text.replace(/\r?\n|\r/g, ' ').replace(/\|/g, '\\|');
}

function checkCell(check: RubricCheck | undefined): string {
  if (check === undefined) return DASH;
  if (check.ok) return 'pass';
  return check.detail ? `fail: ${check.detail}` : 'fail';
}

function machineLine(run: BenchRun): string {
  const m = run.machine;
  const label = m.label ?? 'no label';
  return `${label} · ${m.cpu} · ${String(m.threads)} threads · ${String(m.memoryGb)} GB memory · ${m.os} · Ollama ${run.ollamaVersion} · prompt ${run.promptVersion} · started ${run.startedAt}`;
}

/** The merged runs grouped by machine, in the order each machine first appears. */
interface Machine {
  number: number;
  label: string;
  runs: BenchRun[];
}

function machinesOf(runs: readonly BenchRun[]): Machine[] {
  const machines: Machine[] = [];
  for (const run of runs) {
    const into = machines.find((m) => m.runs[0] !== undefined && sameComputer(m.runs[0], run));
    if (into) into.runs.push(run);
    else {
      machines.push({
        number: machines.length + 1,
        label: run.machine.label ?? 'no label',
        runs: [run],
      });
    }
  }
  return machines;
}

function runTitle(machine: Machine, run: BenchRun): string {
  return `Machine ${String(machine.number)}: ${machine.label}, prompt ${run.promptVersion}`;
}

function armsTitle(machine: Machine): string {
  return `Arms compared on machine ${String(machine.number)}: ${machine.label}`;
}

function modelLabel(run: BenchRun, tag: string, several: boolean): string {
  return several ? `${tag} (${run.machine.label ?? 'no label'})` : tag;
}

function safeSegment(text: string): string {
  const cleaned = text.replace(/[^A-Za-z0-9._-]/g, '_');
  return /^\.*$/.test(cleaned) ? '_' : cleaned;
}

function joinOut(out: string, relative: string): string {
  const base = out.length > 1 ? out.replace(/[\\/]+$/, '') : out;
  return `${base}/${relative}`;
}

interface Table {
  headers: string[];
  rows: string[][];
}

function mdTable(table: Table): string {
  const line = (cells: string[]) => `| ${cells.map(mdCell).join(' | ')} |`;
  const rule = `|${table.headers.map(() => '---').join('|')}|`;
  return [line(table.headers), rule, ...table.rows.map(line)].join('\n');
}

function htmlTable(table: Table): string {
  const head = table.headers.map((h) => `<th>${escapeHtml(h)}</th>`).join('');
  const body = table.rows
    .map((r) => `<tr>${r.map((c) => `<td>${escapeHtml(c)}</td>`).join('')}</tr>`)
    .join('\n');
  return `<table><tr>${head}</tr>\n${body}</table>`;
}

const SUMMARY_HEADERS = [
  'Model',
  'Size',
  'Drafts',
  'Rubric passes',
  'Failed',
  'Median s',
  'Max s',
  'All under 90 s',
  'Median tokens/s',
];

function summaryRow(model: ModelRun): string[] {
  const s = summarizeModel(model);
  return [
    model.tag,
    size(model.sizeBytes),
    String(s.drafts),
    `${String(s.passes)} of ${String(s.drafts)}`,
    String(s.failed),
    num(s.medianSeconds),
    num(s.maxSeconds),
    yesNo(s.allUnderBar),
    num(s.medianTokensPerSecond),
  ];
}

const ARMS_HEADERS = [
  'Model',
  'Arm',
  'Drafts',
  'Rubric passes',
  'Copy-check fails',
  'Median words',
  'Median prompt tokens',
  'Median s',
  'Max s',
  'All under 90 s',
];

/** A row per model per arm, models in the order they first appear, arms in run order. */
function armsRows(machine: Machine): string[][] {
  const tags: string[] = [];
  for (const run of machine.runs) {
    for (const m of run.models) if (!tags.includes(m.tag)) tags.push(m.tag);
  }
  return tags.flatMap((tag) =>
    machine.runs.flatMap((run) => {
      const model = run.models.find((m) => m.tag === tag);
      if (model === undefined) return [];
      const s = summarizeModel(model);
      return [
        [
          tag,
          run.promptVersion,
          String(s.drafts),
          `${String(s.passes)} of ${String(s.drafts)}`,
          count(s.copyFails),
          count(s.medianWords),
          count(s.medianPromptTokens),
          num(s.medianSeconds),
          num(s.maxSeconds),
          yesNo(s.allUnderBar),
        ],
      ];
    }),
  );
}

const DETAIL_HEADERS = [
  'Model',
  'Requirement',
  'Seconds',
  'Tokens/s',
  'Score',
  ...CHECKS.map((c) => c.label),
  'Words',
  'Prompt tokens',
];

function detailRow(model: ModelRun, d: DraftResult): string[] {
  const rest = (n: number) => Array.from({ length: n }, () => DASH);
  if (d.kind === 'skipped') {
    return [
      model.tag,
      d.requirementId,
      `skipped: ${NOTHING_TO_SAY}`,
      ...rest(DETAIL_HEADERS.length - 3),
    ];
  }
  if (d.kind === 'failed') {
    return [model.tag, d.requirementId, `failed: ${d.message}`, ...rest(DETAIL_HEADERS.length - 3)];
  }
  return [
    model.tag,
    d.requirementId,
    num(d.seconds),
    num(d.tokensPerSecond),
    String(d.rubric.score),
    ...CHECKS.map((c) => checkCell(storedCheck(d.rubric, c.key))),
    count(storedNumber(d, 'words')),
    count(storedNumber(d, 'promptTokens')),
  ];
}

const LIMITS = [
  "The rubric is mechanical: it checks tense, that every objective letter is present, invented names, length, markup, and that no paragraph says something its objective's status contradicts. It does not judge whether a draft is true or useful; that is the ratings sheet.",
  'The status check reads phrases only: a Met objective written as "not in place", "not implemented", "not met" or "not assessed" (and their "not been" and "not yet" forms), or a Not Assessed one written as "not in place". A contradiction in other words, such as "not currently identified", is not caught.',
  'A run made before the status check shows — in its column, and its passes and scores count the five checks it had.',
  "The copy check fails a draft holding 8 plain words in a row from the requirement's plain-words help (what it asks, its example, or one listed mistake). A shorter copy, or the help reworded, is not caught; words the shop's own records share with the help are not a copy.",
  'A run made before the copy check, or before words and prompt tokens were recorded, shows — in those columns; its passes and scores count the checks it had, and its missing values stay out of the medians.',
  "Prompt tokens are Ollama's own count of the prompt; when Ollama doesn't say (it may leave it out for a prompt it reused), the draft shows — and stays out of the median.",
  'The first draft of each model includes loading it, so its seconds run long: the medians absorb it, the maximum and the 90 s bar do not.',
  "A name that appears in the shop's own text (its statement, roles, providers) passes the invented-names check, so a model that repeats a name from the shop's own statement is not caught.",
  'Seconds are wall clock around one request. Medians, maximums and the 90 s bar count drafts only; a skipped sample is not a draft, and a failed one counts against the bar.',
];

function draftsFolder(runIndex: number, several: boolean, tag: string): string {
  const root = several ? `drafts/run-${String(runIndex + 1)}` : 'drafts';
  return `${root}/${safeSegment(tag)}`;
}

function fenced(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((m) => m.length));
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return `${fence}\n${text}\n${fence}`;
}

function markdownReport(runs: BenchRun[]): string {
  const out: string[] = ['# Local AI bench report', ''];
  if (runs.length === 0) return [...out, 'No runs.', ''].join('\n');
  for (const machine of machinesOf(runs)) {
    if (machine.runs.length > 1) {
      out.push(
        `## ${armsTitle(machine)}`,
        '',
        mdTable({ headers: ARMS_HEADERS, rows: armsRows(machine) }),
        '',
      );
    }
    for (const run of machine.runs) markdownSection(out, machine, run);
  }
  out.push('## Limits', '', ...LIMITS.map((l) => `- ${l}`), '');
  return out.join('\n');
}

function markdownSection(out: string[], machine: Machine, run: BenchRun): void {
  out.push(`## ${runTitle(machine, run)}`, '', machineLine(run), '');
  out.push(
    '### Summary',
    '',
    mdTable({ headers: SUMMARY_HEADERS, rows: run.models.map(summaryRow) }),
    '',
  );
  out.push(
    '### Every sample',
    '',
    mdTable({
      headers: DETAIL_HEADERS,
      rows: run.models.flatMap((m) => m.drafts.map((d) => detailRow(m, d))),
    }),
    '',
  );
  const skipped = run.models.flatMap((m) =>
    m.drafts.filter((d) => d.kind === 'skipped').map((d) => `${m.tag}: ${d.requirementId}`),
  );
  if (skipped.length > 0) {
    out.push(`Skipped (${NOTHING_TO_SAY}): ${skipped.join(', ')}`, '');
  }
  out.push('### Drafts', '');
  for (const m of run.models) {
    for (const d of m.drafts.filter(isDrafted)) {
      out.push(`#### ${m.tag}: ${d.requirementId}`, '', fenced(d.text), '');
    }
  }
}

const PAGE_STYLE = `body{font-family:Segoe UI,Arial,sans-serif;margin:0;background:#f4f5f7;color:#1c2330;line-height:1.45}
header{background:#1c2b45;color:#fff;padding:24px 32px}
header h1{margin:0 0 6px;font-size:24px}header p{margin:2px 0;font-size:13px;color:#c9d3e6}
main{max-width:1100px;margin:0 auto;padding:16px 24px 48px}
h2{margin-top:36px;border-bottom:2px solid #1c2b45;padding-bottom:4px}
h3{margin:18px 0 6px}
table{border-collapse:collapse;background:#fff;width:100%;font-size:14px;margin:8px 0}td,th{border:1px solid #ccd;padding:6px 8px;text-align:left;vertical-align:top}
pre{background:#fff;border:1px solid #ccd;border-radius:6px;padding:10px;white-space:pre-wrap;font-size:13px}
.warn{background:#fff4e0;border-left:4px solid #e08a00;padding:10px 14px;border-radius:4px;margin:10px 0;font-size:14px}
ul{padding-left:20px}li{margin:4px 0;font-size:14px}`;

function htmlReport(runs: BenchRun[]): string {
  const body: string[] = [];
  if (runs.length === 0) body.push('<p>No runs.</p>');
  const machines = machinesOf(runs);
  for (const machine of machines) {
    if (machine.runs.length > 1) {
      body.push(
        `<h2>${escapeHtml(armsTitle(machine))}</h2>`,
        htmlTable({ headers: ARMS_HEADERS, rows: armsRows(machine) }),
      );
    }
    for (const run of machine.runs) htmlSection(body, machine, run);
  }
  body.push(
    '<h2>Limits</h2>',
    `<div class="warn"><ul>${LIMITS.map((l) => `<li>${escapeHtml(l)}</li>`).join('')}</ul></div>`,
  );
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>Local AI bench report</title>
<style>
${PAGE_STYLE}
</style></head><body>
<header><h1>Local AI bench report</h1>
<p>${String(machines.length)} ${machines.length === 1 ? 'machine' : 'machines'}. Drafts are plain text, shown as received.</p></header>
<main>
${body.join('\n')}
</main></body></html>
`;
}

function htmlSection(body: string[], machine: Machine, run: BenchRun): void {
  body.push(
    `<h2>${escapeHtml(runTitle(machine, run))}</h2>`,
    `<p>${escapeHtml(machineLine(run))}</p>`,
  );
  body.push(
    '<h3>Summary</h3>',
    htmlTable({ headers: SUMMARY_HEADERS, rows: run.models.map(summaryRow) }),
  );
  body.push(
    '<h3>Every sample</h3>',
    htmlTable({
      headers: DETAIL_HEADERS,
      rows: run.models.flatMap((m) => m.drafts.map((d) => detailRow(m, d))),
    }),
  );
  const skipped = run.models.flatMap((m) =>
    m.drafts.filter((d) => d.kind === 'skipped').map((d) => `${m.tag}: ${d.requirementId}`),
  );
  if (skipped.length > 0) {
    body.push(`<p>Skipped (${NOTHING_TO_SAY}): ${escapeHtml(skipped.join(', '))}</p>`);
  }
  body.push('<h3>Drafts</h3>');
  for (const m of run.models) {
    for (const d of m.drafts.filter(isDrafted)) {
      body.push(
        `<h4>${escapeHtml(`${m.tag}: ${d.requirementId}`)}</h4>`,
        `<pre>${escapeHtml(d.text)}</pre>`,
      );
    }
  }
}

function ratingsSheet(runs: BenchRun[]): string {
  const several = machinesOf(runs).length > 1;
  const rows: string[][] = [];
  for (const run of runs) {
    const arm = run.promptVersion;
    for (const m of run.models) {
      const model = modelLabel(run, m.tag, several);
      for (const d of m.drafts) {
        if (d.kind === 'drafted') {
          const of = `${String(d.rubric.score)} of ${String(checksScored(d.rubric))}`;
          rows.push([model, arm, d.requirementId, of, num(d.seconds), '']);
        } else if (d.kind === 'skipped') {
          rows.push([model, arm, d.requirementId, 'skipped', DASH, `skipped: ${NOTHING_TO_SAY}`]);
        } else {
          rows.push([
            model,
            arm,
            d.requirementId,
            'failed',
            num(d.seconds),
            `failed: ${d.message}`,
          ]);
        }
      }
    }
  }
  return [
    '# Ratings',
    '',
    `Fill the last column for each drafted sample: usable, needs edits, or wrong.`,
    '',
    mdTable({
      headers: ['Model', 'Arm', 'Requirement', 'Rubric score', 'Seconds', RATING_HEADER],
      rows,
    }),
    '',
  ].join('\n');
}

/**
 * Writes the report, the ratings sheet and each draft's plain text through `write`, every path
 * starting with `out`. Runs of one machine are merged first.
 */
export async function writeReport({ runs, out, write }: WriteReportInput): Promise<void> {
  const merged = mergeRuns(runs);
  const several = merged.length > 1;
  for (const [i, run] of merged.entries()) {
    for (const m of run.models) {
      for (const d of m.drafts.filter(isDrafted)) {
        const path = `${draftsFolder(i, several, m.tag)}/${safeSegment(d.requirementId)}.txt`;
        await write(joinOut(out, path), d.text);
      }
    }
  }
  await write(joinOut(out, 'ai-bench.md'), markdownReport(merged));
  await write(joinOut(out, 'ai-bench.html'), htmlReport(merged));
  await write(joinOut(out, 'ratings.md'), ratingsSheet(merged));
}
