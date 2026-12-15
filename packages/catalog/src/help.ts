// Plain-words help: the data format, its checks and the text helpers the web and the build use.
// The checks are hand-written rather than zod so every message names the file and the requirement.
import type { Catalog, FamilyCode, Requirement, RequirementId } from './types';

export const HELP_BASELINE = 'NIST SP 800-171 Rev 2';

export interface RequirementHelp {
  requirementId: RequirementId;
  asks: string; // what it asks, in a small shop's words
  exampleStatement: string; // with at least one [bracketed] blank
  usualEvidence: string[];
  commonMistakes: string[];
  reviewedBy: string | null; // null until the human approves the family
  reviewedOn: string | null; // YYYY-MM-DD, null with reviewedBy
  baseline: typeof HELP_BASELINE;
}
export interface HelpFamilyFile {
  family: FamilyCode;
  entries: RequirementHelp[];
}
export interface OftenFailedList {
  /** Shown under one often-failed requirement: "One of the 10 requirements…". */
  source: string;
  /** Shown on the About page, where it describes the whole list. */
  listSource: string;
  url: string;
  ids: RequirementId[];
}
export interface HelpNotes {
  fold: string;
  about: string[];
}
export interface HelpIndex {
  families: HelpFamilyFile[];
  oftenFailed: OftenFailedList;
  notes: HelpNotes;
}
export interface HelpSummary {
  baseline: string;
  requirements: number;
  withHelp: number;
  reviewed: number;
  /** Families with entries only, in NIST order. */
  families: { code: FamilyCode; entries: number; reviewed: number }[];
}
export interface HelpWarning {
  requirementId: RequirementId;
  field: string;
  sentence: string;
  words: number;
}
/** A blank's text keeps its brackets. */
export type BlankSegment = { kind: 'text' | 'blank'; text: string };

/**
 * The help files as read: `families` holds one file per catalog family, in the catalog's family
 * order (NIST order), so `families[0]` is `AC.json`.
 */
export interface RawHelp {
  families: unknown[];
  oftenFailed: unknown;
  notes: unknown;
}

const TEXT_MAX = 500;
const ITEM_MAX = 200;
const EVIDENCE_ITEMS = [1, 6] as const;
const MISTAKE_ITEMS = [1, 5] as const;
/** How many plain words in a row make a copy: of the NIST text in the help, of the help in a draft. */
export const HELP_COPY_RUN = 8;
const READABLE_WORDS = 25;

const ENTRY_KEYS = [
  'requirementId',
  'asks',
  'exampleStatement',
  'usualEvidence',
  'commonMistakes',
  'reviewedBy',
  'reviewedOn',
  'baseline',
];
/** Any field: words that promise an outcome (False Claims Act risk). */
const MISLEADING = [
  'guarantee',
  'fully compliant',
  '100% compliant',
  'will pass',
  'ensures compliance',
];
/** The example only: it states what is in place today, not plans. */
const FUTURE = ['we will', 'will be', 'plan to', 'planned'];

type Fail = (message: string) => void;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function unknownKeys(value: Record<string, unknown>, allowed: string[], fail: Fail): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) fail(`unknown key "${key}"`);
  }
}

/** A required string: non-empty after trimming and at most `max` characters. */
function checkText(value: unknown, field: string, max: number, fail: Fail): value is string {
  if (typeof value !== 'string') {
    fail(`${field} must be a string`);
    return false;
  }
  if (value.trim() === '') {
    fail(`${field} is empty`);
    return false;
  }
  if (value.length > max) {
    fail(`${field} is over ${String(max)} characters (${String(value.length)})`);
    return false;
  }
  const breaker = promptBreaker(value);
  if (breaker !== undefined) {
    fail(`${field} holds ${breaker}`);
    return false;
  }
  return true;
}

/** The start of the prompt's data marker lines (`--- shop data begins …`, `--- shop data ends ---`). */
const DATA_MARKER = '--- shop data';

/**
 * What in `text` would break the prompt it is put into verbatim: a line break (it would split a
 * section), another control character, or the start of a data marker. Undefined when none.
 */
function promptBreaker(text: string): string | undefined {
  if (/[\n\r\u2028\u2029]/u.test(text)) return 'a line break';
  if (/\p{Cc}/u.test(text)) return 'a control character';
  if (text.toLowerCase().includes(DATA_MARKER)) return `"${DATA_MARKER}"`;
  return undefined;
}

function checkList(
  value: unknown,
  field: string,
  [min, max]: readonly [number, number],
  fail: Fail,
): string[] {
  if (!Array.isArray(value)) {
    fail(`${field} must be a list`);
    return [];
  }
  if (value.length < min || value.length > max) {
    fail(`${field} has ${String(value.length)} items; it needs ${String(min)}–${String(max)}`);
  }
  const items: string[] = [];
  value.forEach((item, i) => {
    if (checkText(item, `${field}[${String(i + 1)}]`, ITEM_MAX, fail)) items.push(item);
  });
  return items;
}

/** The first bracket problem of an example, or a count of its good blanks. */
function blankProblem(text: string): string | undefined {
  let open = -1;
  let blanks = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '[') {
      if (open >= 0) return 'has a nested "["';
      open = i;
    } else if (ch === ']') {
      if (open < 0) return 'has an unmatched "]"';
      if (text.slice(open + 1, i).trim() === '') return 'has an empty blank "[]"';
      blanks++;
      open = -1;
    }
  }
  if (open >= 0) return 'has an unmatched "["';
  if (blanks === 0) return 'has no [blank] for the shop to fill in';
  return undefined;
}

function isRealDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

function checkReview(entry: Record<string, unknown>, fail: Fail): void {
  const { reviewedBy: by, reviewedOn: on } = entry;
  let typed = true;
  if (by !== null && typeof by !== 'string') {
    fail('reviewedBy must be a string or null');
    typed = false;
  }
  if (on !== null && typeof on !== 'string') {
    fail('reviewedOn must be a string or null');
    typed = false;
  }
  if (!typed) return;
  if ((by === null) !== (on === null)) {
    fail('reviewedBy and reviewedOn must both be set or both be null');
    return;
  }
  if (typeof by === 'string' && by.trim() === '') fail('reviewedBy is empty');
  if (typeof on === 'string' && !isRealDate(on)) {
    fail(`reviewedOn "${on}" is not a real date (YYYY-MM-DD)`);
  }
}

/** Lower-cased words with punctuation stripped, for comparing help with the NIST text. */
function plainWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, '')
    .split(/\s+/)
    .filter((w) => w !== '');
}

function runs(words: string[], length: number): string[] {
  const out: string[] = [];
  for (let i = 0; i + length <= words.length; i++) out.push(words.slice(i, i + length).join(' '));
  return out;
}

/**
 * The first run of `HELP_COPY_RUN` plain words (lower-cased, punctuation stripped) in `text`, in
 * its order, that appears inside any one of `sources` and inside none of `shared`; undefined when
 * there is none. A run only across two sources is not inside either. `shared` holds texts a copy
 * may come from honestly (a draft's own records).
 */
export function copiedRun(
  text: string,
  sources: readonly string[],
  shared: readonly string[] = [],
): string | undefined {
  const runsOf = (texts: readonly string[]) =>
    new Set(texts.flatMap((t) => runs(plainWords(t), HELP_COPY_RUN)));
  const found = runsOf(sources);
  if (found.size === 0) return undefined;
  const allowed = runsOf(shared);
  return runs(plainWords(text), HELP_COPY_RUN).find((run) => found.has(run) && !allowed.has(run));
}

/** A phrase found at the start of a word, case-insensitive. */
function saysPhrase(text: string, phrases: string[]): string | undefined {
  const lower = text.toLowerCase();
  return phrases.find((p) => new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegExp(p)}`, 'u').test(lower));
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The fields of an entry whose words are checked, by field name. */
function entryFields(e: {
  asks?: unknown;
  exampleStatement?: unknown;
  usualEvidence?: unknown;
  commonMistakes?: unknown;
}): [string, string][] {
  const fields: [string, string][] = [];
  if (typeof e.asks === 'string') fields.push(['asks', e.asks]);
  if (typeof e.exampleStatement === 'string') fields.push(['exampleStatement', e.exampleStatement]);
  for (const key of ['usualEvidence', 'commonMistakes'] as const) {
    const list = e[key];
    if (!Array.isArray(list)) continue;
    list.forEach((item, i) => {
      if (typeof item === 'string') fields.push([`${key}[${String(i + 1)}]`, item]);
    });
  }
  return fields;
}

function checkEntry(entry: Record<string, unknown>, requirement: Requirement, fail: Fail): void {
  unknownKeys(entry, ENTRY_KEYS, fail);
  checkText(entry.asks, 'asks', TEXT_MAX, fail);
  if (checkText(entry.exampleStatement, 'exampleStatement', TEXT_MAX, fail)) {
    const problem = blankProblem(entry.exampleStatement);
    if (problem) fail(`exampleStatement ${problem}`);
  }
  checkList(entry.usualEvidence, 'usualEvidence', EVIDENCE_ITEMS, fail);
  checkList(entry.commonMistakes, 'commonMistakes', MISTAKE_ITEMS, fail);
  checkReview(entry, fail);
  if (entry.baseline !== HELP_BASELINE) fail(`baseline must be "${HELP_BASELINE}"`);

  // The requirement's text and each objective's text: a run across two of them copies neither.
  const nist = [requirement.text, ...requirement.objectives.map((o) => o.text)];
  for (const [field, text] of entryFields(entry)) {
    const copied = copiedRun(text, nist);
    if (copied)
      fail(`${field} copies ${String(HELP_COPY_RUN)} or more words of the NIST text: "${copied}"`);
    const misleading = saysPhrase(text, MISLEADING);
    if (misleading) fail(`${field} says "${misleading}"`);
    if (field === 'exampleStatement') {
      const future = saysPhrase(text, FUTURE);
      if (future) {
        fail(`exampleStatement says "${future}"; an example states what is in place today`);
      }
    }
  }
}

function checkFamily(
  file: unknown,
  code: FamilyCode,
  catalog: Catalog,
  byId: Map<string, Requirement>,
  problems: string[],
): void {
  const name = `${code}.json`;
  const fileFail: Fail = (m) => problems.push(`${name}: ${m}`);
  if (!isObject(file)) {
    fileFail('must be an object');
    return;
  }
  unknownKeys(file, ['family', 'entries'], fileFail);
  if (file.family !== code)
    fileFail(`family is ${JSON.stringify(file.family)}, expected "${code}"`);
  if (!Array.isArray(file.entries)) {
    fileFail('entries must be a list');
    return;
  }
  if (file.entries.length === 0) return; // not drafted yet

  const expected = catalog.requirements.filter((r) => r.family === code).map((r) => r.id);
  const seen = new Set<string>();
  let furthest = -1;
  file.entries.forEach((entry: unknown, i) => {
    if (!isObject(entry)) {
      problems.push(`${name} entry ${String(i + 1)}: must be an object`);
      return;
    }
    const id = entry.requirementId;
    if (typeof id !== 'string') {
      problems.push(`${name} entry ${String(i + 1)}: requirementId must be a string`);
      return;
    }
    const fail: Fail = (m) => problems.push(`${name} ${id}: ${m}`);
    const requirement = byId.get(id);
    if (!requirement) {
      fail('unknown requirement id');
      return;
    }
    if (requirement.family !== code) {
      fail(`belongs to family ${requirement.family}`);
      return;
    }
    if (seen.has(id)) {
      fail('listed twice');
      return;
    }
    seen.add(id);
    const position = expected.indexOf(id);
    if (position < furthest) fail('out of catalog order');
    furthest = Math.max(furthest, position);
    checkEntry(entry, requirement, fail);
  });

  const missing = expected.filter((id) => !seen.has(id));
  if (missing.length > 0) {
    fileFail(
      `${code} is partly drafted; missing ${missing.join(', ')} (a family has no entries or all ${String(expected.length)})`,
    );
  }
}

function checkOftenFailed(
  value: unknown,
  byId: Map<string, Requirement>,
  problems: string[],
): void {
  const fail: Fail = (m) => problems.push(`often-failed.json: ${m}`);
  if (!isObject(value)) {
    fail('must be an object');
    return;
  }
  unknownKeys(value, ['source', 'listSource', 'url', 'ids'], fail);
  checkText(value.source, 'source', Infinity, fail);
  checkText(value.listSource, 'listSource', Infinity, fail);
  if (typeof value.listSource === 'string' && /^\s*one of\b/i.test(value.listSource)) {
    fail('listSource must describe the whole list, not "One of"');
  }
  if (typeof value.url !== 'string' || !/^https?:\/\/\S+$/.test(value.url)) {
    fail('url must be an http(s) link');
  }
  if (!Array.isArray(value.ids)) {
    fail('ids must be a list');
    return;
  }
  const seen = new Set<unknown>();
  for (const id of value.ids) {
    if (typeof id !== 'string' || !byId.has(id)) fail(`unknown requirement id ${String(id)}`);
    else if (seen.has(id)) fail(`${id} is listed twice`);
    seen.add(id);
  }
}

function checkNotes(value: unknown, problems: string[]): void {
  const fail: Fail = (m) => problems.push(`notes.json: ${m}`);
  if (!isObject(value)) {
    fail('must be an object');
    return;
  }
  unknownKeys(value, ['fold', 'about'], fail);
  checkText(value.fold, 'fold', Infinity, fail);
  if (!Array.isArray(value.about)) {
    fail('about must be a list');
    return;
  }
  if (value.about.length === 0) {
    fail('about needs at least one paragraph');
    return;
  }
  value.about.forEach((p: unknown, i) => {
    checkText(p, `about[${String(i + 1)}]`, Infinity, fail);
  });
}

/** Every problem with the help files, each naming its file (and requirement); [] when valid. */
export function helpProblems(catalog: Catalog, raw: RawHelp): string[] {
  const problems: string[] = [];
  const byId = new Map(catalog.requirements.map((r) => [r.id, r]));
  if (raw.families.length !== catalog.families.length) {
    problems.push(
      `expected ${String(catalog.families.length)} family files, got ${String(raw.families.length)}`,
    );
  } else {
    catalog.families.forEach((f, i) => {
      checkFamily(raw.families[i], f.code, catalog, byId, problems);
    });
  }
  checkOftenFailed(raw.oftenFailed, byId, problems);
  checkNotes(raw.notes, problems);
  return problems;
}

/** Validates the help files; throws an Error naming every problem. */
export function parseHelp(catalog: Catalog, raw: RawHelp): HelpIndex {
  const problems = helpProblems(catalog, raw);
  if (problems.length > 0) throw new Error(`invalid help: ${problems.join('; ')}`);
  // Valid by the checks above: every key is known and every value has its type.
  return {
    families: raw.families as HelpFamilyFile[],
    oftenFailed: raw.oftenFailed as OftenFailedList,
    notes: raw.notes as HelpNotes,
  };
}

/** Matched, non-nested `[…]` blanks. */
const BLANK = /\[[^[\]]*\]/g;

/**
 * Sentences of more than `limit` words. A sentence ends at `.`, `!` or `?` followed by whitespace
 * or the end, never inside a blank. Words are whitespace-separated; a `[…]` blank is one word.
 */
export function longSentences(
  text: string,
  limit = READABLE_WORDS,
): { sentence: string; words: number }[] {
  const sentences: string[] = [];
  let start = 0;
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i] ?? '';
    if (ch === '[') depth++;
    else if (ch === ']') depth = Math.max(0, depth - 1);
    else if (
      depth === 0 &&
      /[.!?]/.test(ch) &&
      (i + 1 === text.length || /\s/.test(text[i + 1] ?? ''))
    ) {
      sentences.push(text.slice(start, i + 1));
      start = i + 1;
    }
  }
  sentences.push(text.slice(start));
  return sentences
    .map((s) => s.trim())
    .filter((s) => s !== '')
    .map((sentence) => ({
      sentence,
      words: sentence
        .replace(BLANK, 'blank')
        .split(/\s+/)
        .filter((w) => w !== '').length,
    }))
    .filter((s) => s.words > limit);
}

/** One warning per sentence over 25 words in any entry's asks, example or list items. */
export function helpWarnings(index: HelpIndex): HelpWarning[] {
  return index.families.flatMap((f) =>
    f.entries.flatMap((e) =>
      entryFields(e).flatMap(([field, text]) =>
        longSentences(text).map((s) => ({ requirementId: e.requirementId, field, ...s })),
      ),
    ),
  );
}

/** Text and `[…]` blank segments, in order; a blank keeps its brackets. */
export function splitBlanks(text: string): BlankSegment[] {
  const segments: BlankSegment[] = [];
  let last = 0;
  for (const match of text.matchAll(BLANK)) {
    if (match.index > last) segments.push({ kind: 'text', text: text.slice(last, match.index) });
    segments.push({ kind: 'blank', text: match[0] });
    last = match.index + match[0].length;
  }
  if (last < text.length) segments.push({ kind: 'text', text: text.slice(last) });
  return segments;
}
