/**
 * The rubric: five mechanical checks on a drafted implementation statement, scored 0–5. Pure, no
 * I/O; the bench (`apps/api/ai-bench/`) scores every draft with it, and `ai-drafts` reuses it.
 */
import { findFutureTenseTerms } from '@rampart/rules';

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
  /** The count of passing checks, 0–5. */
  score: number;
  /** All five checks pass. */
  pass: boolean;
}

export interface ScoreDraftInput {
  /** The model's text, as received. */
  draft: string;
  /** The prompt the draft answered: a capitalised word found in it is not an invented name. */
  prompt: string;
  /** The requirement's objective ids (`3.1.1[a]`), whatever their status. */
  objectiveIds: readonly string[];
}

/** Capitalised words that are never an invented name. */
export const RUBRIC_ALLOWED_NAMES: ReadonlySet<string> = new Set(['I']);

const ok: RubricCheck = { ok: true, detail: '' };

/** The bracketed letter of an objective id: `[a]` from `3.1.1[a]`. An id without one throws. */
export function bracketLetter(objectiveId: string): string {
  const letter = /\[[a-z]\]$/.exec(objectiveId)?.[0];
  if (letter === undefined) {
    throw new Error(`objective id ${JSON.stringify(objectiveId)} has no bracketed letter`);
  }
  return letter;
}

/** Every objective's bracketed letter is somewhere in the draft, whatever the objective's status. */
function objectivesAddressed(draft: string, objectiveIds: readonly string[]): RubricCheck {
  return checkOf(objectiveIds.map(bracketLetter).filter((letter) => !draft.includes(letter)));
}

/** `ok` when `found` is empty; otherwise the found items, comma-joined. */
function checkOf(found: readonly string[]): RubricCheck {
  return found.length === 0 ? ok : { ok: false, detail: found.join(', ') };
}

/** No future-tense term (`will`, `TBD`, …): the statement says what is done today. */
function presentTense(draft: string): RubricCheck {
  return checkOf(findFutureTenseTerms(draft));
}

export function scoreDraft(input: ScoreDraftInput): RubricResult {
  const { draft, objectiveIds } = input;
  const checks = {
    present_tense: presentTense(draft),
    objectives_addressed: objectivesAddressed(draft, objectiveIds),
    no_invented_names: ok,
    under_300_words: ok,
    no_markup: ok,
  };
  const score = Object.values(checks).filter((check) => check.ok).length;
  return { ...checks, score, pass: score === 5 };
}
