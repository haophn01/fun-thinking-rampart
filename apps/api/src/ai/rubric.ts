/**
 * The rubric: seven mechanical checks on a drafted implementation statement, scored 0–7. Pure, no
 * I/O; the bench (`apps/api/ai-bench/`) scores every draft with it, and `ai-drafts` reuses it.
 */
import { copiedRun, type RequirementHelp } from '@rampart/catalog';
import { findFutureTenseTerms } from '@rampart/rules';
import { DATA_BEGINS, DATA_ENDS } from './prompt';
import type { ObjectiveStatus } from './types';

/** One check: `detail` names what failed (terms, letters, names, a count); empty when `ok`. */
export interface RubricCheck {
  ok: boolean;
  detail: string;
}

export interface RubricResult {
  present_tense: RubricCheck;
  objectives_addressed: RubricCheck;
  no_invented_names: RubricCheck;
  under_300_words: RubricCheck;
  no_markup: RubricCheck;
  matches_statuses: RubricCheck;
  no_copied_help: RubricCheck;
  /** The count of passing checks, 0–7. */
  score: number;
  /** All seven checks pass. */
  pass: boolean;
}

/** The help a draft must not copy word for word. Its usual evidence is never a source. */
export type RubricHelp = Pick<RequirementHelp, 'asks' | 'commonMistakes' | 'exampleStatement'>;

export interface ScoreDraftInput {
  /** The model's text, as received. */
  draft: string;
  /** The prompt the draft answered: a capitalised word found in it is not an invented name. */
  prompt: string;
  /** The requirement's objective ids (`3.1.1[a]`), whatever their status. */
  objectiveIds: readonly string[];
  /** Each objective's status, by objective id (`3.1.1[a]`). */
  statuses: Readonly<Record<string, ObjectiveStatus>>;
  /** The requirement's plain-words help (`getHelp(id) ?? null`), or null when it has none. */
  help: RubricHelp | null;
}

/**
 * Capitalised words that are never an invented name: the acronyms a statement uses, the status
 * labels' words, the month and weekday names, and `I`. Data: a change here is a test change too.
 */
export const RUBRIC_ALLOWED_NAMES: readonly string[] = Object.freeze([
  'CUI',
  'FedRAMP',
  'FIPS',
  'MFA',
  'NIST',
  'SSP',
  'SPRS',
  'DoD',
  'Not',
  'Met',
  'Applicable',
  'Assessed',
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
  'I',
]);

const ALLOWED = new Set(RUBRIC_ALLOWED_NAMES);

/** A bracketed objective letter standing alone (`[a]`): a marker, not a word of the sentence. */
const MARKER = /^\[[a-z]\]$/;
/** What wraps a word: opening punctuation before it, closing punctuation after it. */
const LEADING_PUNCTUATION = /^[("'[{“‘]+/;
const TRAILING_PUNCTUATION = /[)"'\]},;:.!?”’]+$/;
/** A possessive on a name (`Harborline's`). */
const POSSESSIVE = /['’]s$/;
/** A token that ends a sentence: `.`, `!` or `?`, maybe inside closing quotes or brackets. */
const SENTENCE_END = /[.!?][)"'\]”’]*$/;

/** `token` without its wrapping punctuation and possessive: the word itself. */
function wordOf(token: string): string {
  return token
    .replace(LEADING_PUNCTUATION, '')
    .replace(TRAILING_PUNCTUATION, '')
    .replace(POSSESSIVE, '');
}

/**
 * The words of `draft` that look like names: starting with an uppercase letter, not the first
 * word of a sentence, not allowlisted. Each once, in order of first appearance. A `[a]` marker
 * opens every paragraph the prompt asks for, so it is skipped and the word after it is still the
 * sentence's first.
 */
function candidateNames(draft: string): string[] {
  const names: string[] = [];
  for (const line of draft.split('\n')) {
    let sentenceStart = true;
    for (const token of line.split(/\s+/).filter((part) => part !== '')) {
      if (MARKER.test(token)) continue;
      const word = wordOf(token);
      if (!sentenceStart && /^\p{Lu}/u.test(word) && !ALLOWED.has(word) && !names.includes(word)) {
        names.push(word);
      }
      sentenceStart = SENTENCE_END.test(token);
    }
  }
  return names;
}

/**
 * Every name in the draft is somewhere in the shop's records (`records`: the prompt with the help
 * the builder added removed), case-sensitively: nothing invented. A draft with no words has nothing to vouch for and
 * fails (the contract: an empty draft scores exactly `present_tense`, `under_300_words`,
 * `no_markup`, `matches_statuses` and `no_copied_help`).
 */
function noInventedNames(draft: string, records: string): RubricCheck {
  if (wordCount(draft) === 0) return { ok: false, detail: 'empty draft' };
  return checkOf(candidateNames(draft).filter((name) => !records.includes(name)));
}

/** The help's texts a draft must not copy, blank ones left out, the longest first. */
function helpTexts(help: RubricHelp | null): string[] {
  if (help === null) return [];
  return [help.asks, help.exampleStatement, ...help.commonMistakes]
    .filter((text) => text.trim() !== '')
    .sort((a, b) => b.length - a.length);
}

/** `text` with every help string taken out (each stands in it exactly as stored). */
function withoutHelp(text: string, help: RubricHelp | null): string {
  return helpTexts(help).reduce((rest, helpText) => rest.split(helpText).join('\n'), text);
}

/**
 * The prompt with the help the builder added taken out: what is left is the shop's own records and
 * the instructions. The help vouches for no name and makes no run of words the shop's own. The
 * builder writes the help only outside the shop data, so it is taken out only before the first
 * `DATA_BEGINS` line and after the last `DATA_ENDS` line; everything from the one to the other
 * (the shop's text, a marker line the shop typed in it too) is kept whole, help words and all.
 */
function recordsOf(prompt: string, help: RubricHelp | null): string {
  const lines = prompt.split('\n');
  const first = lines.indexOf(DATA_BEGINS);
  if (first === -1) return withoutHelp(prompt, help);
  const last = lines.lastIndexOf(DATA_ENDS);
  const end = last > first ? last + 1 : lines.length;
  return [
    withoutHelp(lines.slice(0, first).join('\n'), help),
    lines.slice(first, end).join('\n'),
    withoutHelp(lines.slice(end).join('\n'), help),
  ].join('\n');
}

/**
 * The draft holds no run of `HELP_COPY_RUN` plain words from the help's asks, its example or any
 * one mistake, unless the shop's records (`records`) hold that run too: a statement the shop built
 * from the example is the shop's own words. The detail is the first copied run, in double quotes.
 * No help, or an empty draft, passes.
 */
export function noCopiedHelp(draft: string, help: RubricHelp | null, records: string): RubricCheck {
  const run = copiedRun(draft, helpTexts(help), [records]);
  return run === undefined ? ok : { ok: false, detail: `"${run}"` };
}

const ok: RubricCheck = { ok: true, detail: '' };

/** The bracketed letter of an objective id: `[a]` from `3.1.1[a]`. An id without one throws. */
export function bracketLetter(objectiveId: string): string {
  const letter = /\[[a-z]\]$/.exec(objectiveId)?.[0];
  if (letter === undefined) {
    throw new Error(`objective id ${JSON.stringify(objectiveId)} has no bracketed letter`);
  }
  return letter;
}

/** A bracketed single lowercase letter opening a line (after any indent): a paragraph's marker. */
const OPENING_LETTER = /^[ \t]*(\[[a-z]\])/gm;

/**
 * Every objective's bracketed letter is somewhere in the draft, whatever the objective's status,
 * and no line opens with a bracketed letter the requirement doesn't have. Missing letters alone
 * read `[a], [c]`; extra ones `extra [e], [f]`; both `missing [b]; extra [e]`.
 */
function objectivesAddressed(draft: string, objectiveIds: readonly string[]): RubricCheck {
  const letters = objectiveIds.map(bracketLetter);
  const missing = letters.filter((letter) => !draft.includes(letter));
  const extra: string[] = [];
  for (const match of draft.matchAll(OPENING_LETTER)) {
    const letter = match[1] ?? '';
    if (!letters.includes(letter) && !extra.includes(letter)) extra.push(letter);
  }
  if (extra.length === 0) return checkOf(missing);
  const extraDetail = `extra ${extra.join(', ')}`;
  if (missing.length === 0) return { ok: false, detail: extraDetail };
  return { ok: false, detail: `missing ${missing.join(', ')}; ${extraDetail}` };
}

/** `ok` when `found` is empty; otherwise the found items, comma-joined. */
function checkOf(found: readonly string[]): RubricCheck {
  return found.length === 0 ? ok : { ok: false, detail: found.join(', ') };
}

/** No future-tense term (`will`, `TBD`, …): the statement says what is done today. */
function presentTense(draft: string): RubricCheck {
  return checkOf(findFutureTenseTerms(draft));
}

/** The most words a draft may have: the prompt asks for 250, the rubric allows slack. */
const WORD_LIMIT = 300;

/** The whitespace-split words of `draft`: a run of spaces and newlines is one break. */
function wordCount(draft: string): number {
  return draft.split(/\s+/).filter((word) => word !== '').length;
}

/** At most 300 words; the detail is the count when over. */
function underWordLimit(draft: string): RubricCheck {
  const count = wordCount(draft);
  return count <= WORD_LIMIT ? ok : { ok: false, detail: `${String(count)} words` };
}

/**
 * Markup a plain-text statement must not hold: `<` opening a tag, a closing tag or a comment;
 * bold or underline marks; a line starting with `#` (a heading, indented or not); a backtick.
 */
const MARKUP = /<[A-Za-z/!]|\*\*|__|^[ \t]*#.*$|`/gm;
/** The most characters of a heading line the detail repeats. */
const HEADING_DETAIL_LENGTH = 30;

/** How a markup match is named in the detail: as found, a heading line trimmed and cut. */
function markupName(match: string): string {
  if (!match.trimStart().startsWith('#')) return match;
  const line = match.trim();
  return line.length > HEADING_DETAIL_LENGTH ? `${line.slice(0, HEADING_DETAIL_LENGTH)}…` : line;
}

/** No markup; the detail names each kind found once, in order of first appearance. */
function noMarkup(draft: string): RubricCheck {
  const found: string[] = [];
  for (const match of draft.matchAll(MARKUP)) {
    const name = markupName(match[0]);
    if (!found.includes(name)) found.push(name);
  }
  return checkOf(found);
}

/**
 * Phrases a paragraph for a Met objective must not hold: each says the objective isn't done.
 * Data: a change here is a test change too.
 */
export const AI_MET_CONTRADICTIONS: readonly string[] = Object.freeze([
  'not in place',
  'not implemented',
  'not been implemented',
  'not been assessed',
  'not yet assessed',
  'not assessed',
  'not met',
]);

/** Phrases a paragraph for a Not Assessed objective must not hold: it reads as Not Met. */
export const AI_NOT_ASSESSED_CONTRADICTIONS: readonly string[] = Object.freeze(['not in place']);

/** The phrases each status must not be written with; Not Met and Not Applicable have none. */
const CONTRADICTIONS: Readonly<Record<ObjectiveStatus, readonly string[]>> = {
  met: AI_MET_CONTRADICTIONS,
  not_assessed: AI_NOT_ASSESSED_CONTRADICTIONS,
  not_met: [],
  na: [],
};

/** `phrase` as a whole phrase, any case: word edges at both ends, any whitespace between words. */
function phrasePattern(phrase: string): RegExp {
  return new RegExp(`\\b${phrase.split(' ').join('\\s+')}\\b`, 'i');
}

/** The marker of a line that opens a paragraph (`OPENING_LETTER`'s rule), or null. */
const LINE_MARKER = /^[ \t]*(\[[a-z]\])/;

/**
 * The draft's paragraphs by marker: each runs from a line opening with `[x]` to the next line
 * opening with any marker. A letter opening several paragraphs has them joined. Text before the
 * first marker belongs to no objective.
 */
function paragraphsByLetter(draft: string): Map<string, string> {
  const paragraphs = new Map<string, string>();
  let letter: string | null = null;
  for (const line of draft.split('\n')) {
    letter = LINE_MARKER.exec(line)?.[1] ?? letter;
    if (letter !== null) paragraphs.set(letter, `${paragraphs.get(letter) ?? ''}${line}\n`);
  }
  return paragraphs;
}

/**
 * No objective's paragraph contradicts its status: a Met one holds no `AI_MET_CONTRADICTIONS`
 * phrase, a Not Assessed one no `AI_NOT_ASSESSED_CONTRADICTIONS` phrase. An objective without a
 * status or without a paragraph passes. The detail reads `[a] "not in place"; [c] "not met"`,
 * in letter order, each paragraph's phrases in the list's order.
 */
function matchesStatuses(
  draft: string,
  statuses: Readonly<Record<string, ObjectiveStatus>>,
): RubricCheck {
  const paragraphs = paragraphsByLetter(draft);
  const found: string[] = [];
  const byLetter = Object.entries(statuses)
    .map(([id, status]) => ({ letter: bracketLetter(id), status }))
    .sort((a, b) => a.letter.localeCompare(b.letter));
  for (const { letter, status } of byLetter) {
    const paragraph = paragraphs.get(letter);
    if (paragraph === undefined) continue;
    const phrases = CONTRADICTIONS[status].filter((p) => phrasePattern(p).test(paragraph));
    if (phrases.length > 0) found.push(`${letter} ${phrases.map((p) => `"${p}"`).join(', ')}`);
  }
  return found.length === 0 ? ok : { ok: false, detail: found.join('; ') };
}

export function scoreDraft(input: ScoreDraftInput): RubricResult {
  const { draft, prompt, objectiveIds, statuses, help } = input;
  const records = recordsOf(prompt, help);
  const checks = {
    present_tense: presentTense(draft),
    objectives_addressed: objectivesAddressed(draft, objectiveIds),
    no_invented_names: noInventedNames(draft, records),
    under_300_words: underWordLimit(draft),
    no_markup: noMarkup(draft),
    matches_statuses: matchesStatuses(draft, statuses),
    no_copied_help: noCopiedHelp(draft, help, records),
  };
  const score = Object.values(checks).filter((check) => check.ok).length;
  return { ...checks, score, pass: score === Object.keys(checks).length };
}
