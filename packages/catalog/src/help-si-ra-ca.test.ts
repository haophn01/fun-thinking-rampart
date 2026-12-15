// The drafted SI, RA and CA help: complete, drafts with blanks (reviewed or not), and the often-failed
// entries give DIBCAC's reasons. Touches only SI, RA and CA, so it holds whatever else is drafted or
// approved.
import { describe, expect, it } from 'vitest';
import { familyChecks } from './help-family-checks';
import { getHelp, loadHelp } from './help-load';
import { loadCatalog } from './load';
import type { FamilyCode } from './types';

const catalog = loadCatalog();
const OWN: FamilyCode[] = ['SI', 'RA', 'CA'];
const idsOf = (code: FamilyCode) =>
  catalog.requirements.filter((r) => r.family === code).map((r) => r.id);
const entriesOf = (code: FamilyCode) =>
  loadHelp().families.find((f) => f.family === code)?.entries ?? [];
const mistakes = (id: string) => getHelp(id)?.commonMistakes.join(' ').toLowerCase() ?? '';
// The mistake that names DIBCAC must give the reason itself, not lean on a neighbouring mistake.
const dibcacMistake = (id: string) =>
  (getHelp(id)?.commonMistakes ?? [])
    .filter((m) => /dibcac/i.test(m))
    .join(' ')
    .toLowerCase();

describe('SI, RA and CA help', () => {
  it('SI, RA and CA are complete', () => {
    expect(idsOf('SI')).toHaveLength(7);
    expect(idsOf('RA')).toHaveLength(3);
    expect(idsOf('CA')).toHaveLength(4);
    for (const code of OWN) {
      expect(
        entriesOf(code).map((e) => e.requirementId),
        code,
      ).toEqual(idsOf(code));
      for (const id of idsOf(code)) expect(getHelp(id)?.requirementId, id).toBe(id);
    }
  });

  it('SI, RA and CA pass the family checks', () => {
    for (const code of OWN) expect(entriesOf(code), code).toHaveLength(idsOf(code).length);
    // Blanks, a first-person example, 1–3 sentences of asks, the baseline, a whole stamp pair (or
    // none), no sentence over 25 words and DIBCAC named on the often-failed ones: a stamped entry
    // is fine, so this holds once SI, RA or CA is approved.
    expect(familyChecks(OWN)).toEqual([]);
  });

  it("the often-failed SI and RA entries give DIBCAC's reasons", () => {
    const often = ['SI.L2-3.14.1', 'RA.L2-3.11.1', 'RA.L2-3.11.2'];
    for (const id of often) {
      expect(loadHelp().oftenFailed.ids, id).toContain(id);
      expect(mistakes(id), id).toContain('dibcac');
    }
    // The research's reasons (pod-docs/research/plain-words-help.md, the DIBCAC line).
    // 3.14.1: no set time frames for fixes, and no records of them.
    expect(dibcacMistake('SI.L2-3.14.1')).toMatch(/(time frame|timeframe|within)/);
    expect(dibcacMistake('SI.L2-3.14.1')).toMatch(/record/);
    // 3.11.1: a vulnerability scan mistaken for a risk assessment.
    expect(dibcacMistake('RA.L2-3.11.1')).toMatch(/scan/);
    // 3.11.2: no written scan frequency.
    expect(dibcacMistake('RA.L2-3.11.2')).toMatch(/(how often|frequency|schedule)/);
  });
});
