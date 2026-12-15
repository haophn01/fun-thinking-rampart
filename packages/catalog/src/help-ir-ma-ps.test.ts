import { describe, expect, it } from 'vitest';
import { familyChecks } from './help-family-checks';
import { loadHelp } from './help-load';
import { loadCatalog } from './load';
import type { FamilyCode } from './types';

const catalog = loadCatalog();
const OWNED: FamilyCode[] = ['IR', 'MA', 'PS'];
const idsOf = (code: FamilyCode) =>
  catalog.requirements.filter((r) => r.family === code).map((r) => r.id);
const entriesOf = (code: FamilyCode) =>
  loadHelp().families.find((f) => f.family === code)?.entries ?? [];

describe('IR, MA and PS help', () => {
  it('IR, MA and PS are complete', () => {
    expect(idsOf('IR')).toHaveLength(3);
    expect(idsOf('MA')).toHaveLength(6);
    expect(idsOf('PS')).toHaveLength(2);
    for (const code of OWNED) {
      expect(
        entriesOf(code).map((e) => e.requirementId),
        code,
      ).toEqual(idsOf(code));
    }
  });

  it('IR, MA and PS pass the family checks', () => {
    // Blanks, a first-person example, 1–3 sentences of asks, the baseline, a whole stamp pair (or
    // none), no sentence over 25 words and DIBCAC named on IR.L2-3.6.3: holds once approved.
    expect(familyChecks(OWNED)).toEqual([]);
  });

  it("the often-failed IR entry gives DIBCAC's reasons", () => {
    const mistakes =
      entriesOf('IR').find((e) => e.requirementId === 'IR.L2-3.6.3')?.commonMistakes ?? [];
    // One item says it is among DIBCAC's most often not met and gives the research's reason:
    // tests of the response plan that left no dated record.
    const reason = mistakes.find((m) => /dibcac/i.test(m));
    expect(reason, 'a mistake naming DIBCAC').toBeDefined();
    expect(reason?.toLowerCase()).toMatch(/most often/);
    expect(reason?.toLowerCase()).toMatch(/date/);
    expect(reason?.toLowerCase()).toMatch(/record/);
  });
});
