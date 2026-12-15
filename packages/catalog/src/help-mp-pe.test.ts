// The drafted MP and PE help: complete, in catalog order, and passing the family checks (reviewed
// or not). Touches only MP and PE.
import { describe, expect, it } from 'vitest';
import { familyChecks } from './help-family-checks';
import { getHelp, loadHelp } from './help-load';
import { loadCatalog } from './load';
import type { FamilyCode } from './types';

const catalog = loadCatalog();
const OWN: FamilyCode[] = ['MP', 'PE'];
const idsOf = (code: FamilyCode) =>
  catalog.requirements.filter((r) => r.family === code).map((r) => r.id);
const entriesOf = (code: FamilyCode) =>
  loadHelp().families.find((f) => f.family === code)?.entries ?? [];

describe('MP and PE help', () => {
  it('MP and PE are complete', () => {
    expect(idsOf('MP')).toHaveLength(9);
    expect(idsOf('PE')).toHaveLength(6);
    for (const code of OWN) {
      expect(
        entriesOf(code).map((e) => e.requirementId),
        code,
      ).toEqual(idsOf(code));
      for (const id of idsOf(code)) expect(getHelp(id)?.requirementId, id).toBe(id);
    }
  });

  it('MP and PE pass the family checks', () => {
    for (const code of OWN) expect(entriesOf(code), code).toHaveLength(idsOf(code).length);
    expect(familyChecks(OWN)).toEqual([]);
  });

  it('MP and PE examples hold only blanks in brackets and claim no DIBCAC finding', () => {
    const often = new Set(loadHelp().oftenFailed.ids);
    for (const code of OWN) {
      const entries = entriesOf(code);
      expect(entries, code).toHaveLength(idsOf(code).length);
      for (const e of entries) {
        // An `[a]`-style objective letter is not a blank the shop fills in.
        expect(e.exampleStatement, e.requirementId).not.toMatch(/\[[a-z]\]/);
        // Only the often-failed ids may say DIBCAC most often found them not met.
        if (!often.has(e.requirementId)) {
          expect(e.commonMistakes.join(' '), e.requirementId).not.toMatch(/dibcac/i);
        }
      }
    }
  });
});
