// Test support for the help content tests: the rules every drafted family keeps, checked against
// an index (the bundled help by default). Not exported from the package root; imports no test
// framework. A stamped (reviewed) entry is fine, so the checks hold whatever is approved.
import { HELP_BASELINE, helpWarnings, longSentences, splitBlanks, type HelpIndex } from './help';
import { loadHelp } from './help-load';
import { loadCatalog } from './load';
import type { FamilyCode } from './types';

const FIRST_PERSON = /\b(we|our|us)\b/i;
const ASKS_SENTENCES = [1, 3] as const;

/**
 * One message per problem with each family in `codes`, each starting with the requirement id (or
 * the family code for a family-level problem); [] when every family is good.
 */
export function familyChecks(codes: FamilyCode[], index: HelpIndex = loadHelp()): string[] {
  const catalog = loadCatalog();
  const known = new Set<string>(catalog.families.map((f) => f.code));
  const often = new Set(index.oftenFailed.ids);
  const warnings = helpWarnings(index);
  const problems: string[] = [];

  for (const code of codes) {
    if (!known.has(code)) {
      problems.push(`${code}: unknown family`);
      continue;
    }
    const expected = catalog.requirements.filter((r) => r.family === code).map((r) => r.id);
    const entries = index.families.find((f) => f.family === code)?.entries ?? [];
    if (entries.length === 0) {
      problems.push(`${code}: not drafted (0 of ${String(expected.length)} entries)`);
      continue;
    }
    const actual = entries.map((e) => e.requirementId);
    if (actual.join(' ') !== expected.join(' ')) {
      problems.push(
        `${code}: entries must be its ${String(expected.length)} requirements in catalog order; got ${actual.join(', ')}`,
      );
    }

    for (const e of entries) {
      const id = e.requirementId;
      if ((e.reviewedBy === null) !== (e.reviewedOn === null)) {
        problems.push(`${id}: reviewedBy and reviewedOn must both be set or both be null`);
      }
      // The type says it is the baseline; a hand-built or edited index may say otherwise.
      const baseline: string = e.baseline;
      if (baseline !== HELP_BASELINE) {
        problems.push(`${id}: baseline is "${baseline}"; it must be "${HELP_BASELINE}"`);
      }
      if (!splitBlanks(e.exampleStatement).some((s) => s.kind === 'blank')) {
        problems.push(`${id}: exampleStatement has no [blank] for the shop to fill in`);
      }
      if (!FIRST_PERSON.test(e.exampleStatement)) {
        problems.push(`${id}: exampleStatement has no first-person word (we, our or us)`);
      }
      const sentences = longSentences(e.asks, 0).length;
      if (sentences < ASKS_SENTENCES[0] || sentences > ASKS_SENTENCES[1]) {
        problems.push(
          `${id}: asks has ${String(sentences)} sentences; it needs ${String(ASKS_SENTENCES[0])} to ${String(ASKS_SENTENCES[1])}`,
        );
      }
      for (const w of warnings.filter((w) => w.requirementId === id)) {
        problems.push(
          `${id}: ${w.field} has a sentence of ${String(w.words)} words (over 25): "${w.sentence}"`,
        );
      }
      if (often.has(id) && !/dibcac/i.test(e.commonMistakes.join(' '))) {
        problems.push(
          `${id}: is often failed, but its commonMistakes don't say DIBCAC most often found it not met`,
        );
      }
    }
  }
  return problems;
}
