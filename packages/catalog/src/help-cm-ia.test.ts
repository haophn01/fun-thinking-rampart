// The drafted CM and IA help: complete, passing the family checks (reviewed or not), and the two
// often-failed entries giving DIBCAC's reasons. Touches only CM and IA, so it holds whatever else
// is drafted or approved.
import { describe, expect, it } from 'vitest';
import CM from '../data/help/CM.json';
import IA from '../data/help/IA.json';
import { familyChecks } from './help-family-checks';
import { getHelp, loadHelp } from './help-load';
import { loadCatalog } from './load';
import type { FamilyCode } from './types';

const catalog = loadCatalog();
const idsOf = (code: FamilyCode) =>
  catalog.requirements.filter((r) => r.family === code).map((r) => r.id);
const entriesOf = (code: FamilyCode) =>
  loadHelp().families.find((f) => f.family === code)?.entries ?? [];

/** The one mistake that names DIBCAC, lower-cased, or '' when none does. */
const dibcacMistake = (id: string) =>
  (getHelp(id)?.commonMistakes ?? []).find((m) => /dibcac/i.test(m))?.toLowerCase() ?? '';

describe('CM and IA help', () => {
  it('CM and IA are complete', () => {
    expect(idsOf('CM')).toHaveLength(9);
    expect(idsOf('IA')).toHaveLength(11);
    expect(CM.family).toBe('CM');
    expect(IA.family).toBe('IA');
    // The files as written, then as loaded.
    expect(CM.entries.map((e) => e.requirementId)).toEqual(idsOf('CM'));
    expect(IA.entries.map((e) => e.requirementId)).toEqual(idsOf('IA'));
    for (const code of ['CM', 'IA'] as const) {
      expect(
        entriesOf(code).map((e) => e.requirementId),
        code,
      ).toEqual(idsOf(code));
      for (const id of idsOf(code)) expect(getHelp(id)?.requirementId, id).toBe(id);
    }
  });

  it('CM and IA pass the family checks', () => {
    expect(entriesOf('CM')).toHaveLength(9);
    expect(entriesOf('IA')).toHaveLength(11);
    // Blanks, a first-person example, 1–3 sentences of asks, no sentence over 25 words, the
    // baseline, a whole stamp pair (or none) and DIBCAC on the often-failed ones.
    expect(familyChecks(['CM', 'IA'])).toEqual([]);
  });

  it("the often-failed CM and IA entries give DIBCAC's reasons", () => {
    expect(loadHelp().oftenFailed.ids).toEqual(
      expect.arrayContaining(['CM.L2-3.4.1', 'IA.L2-3.5.3']),
    );
    // Baselines and inventory out of date, with firmware left out.
    const cm = dibcacMistake('CM.L2-3.4.1');
    expect(cm).toMatch(/(out of date|outdated)/);
    expect(cm).toMatch(/firmware/);
    // MFA on email but not on remote access (VPN) or local admin accounts.
    const ia = dibcacMistake('IA.L2-3.5.3');
    expect(ia).toMatch(/vpn|remote/);
    expect(ia).toMatch(/admin/);
  });
});
