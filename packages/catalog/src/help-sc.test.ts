// The drafted SC help: complete, in catalog order, passing the family checks (reviewed or not),
// and the often-failed SC.L2-3.13.11 gives DIBCAC's reason. Touches only SC.
import { describe, expect, it } from 'vitest';
import SC from '../data/help/SC.json';
import { familyChecks } from './help-family-checks';
import { getHelp, loadHelp } from './help-load';
import { loadCatalog } from './load';

const catalog = loadCatalog();
const scIds = catalog.requirements.filter((r) => r.family === 'SC').map((r) => r.id);
const scEntries = () => loadHelp().families.find((f) => f.family === 'SC')?.entries ?? [];

describe('SC help', () => {
  it('SC is complete', () => {
    expect(scIds).toHaveLength(16);
    expect(SC.family).toBe('SC');
    expect((SC.entries as { requirementId: string }[]).map((e) => e.requirementId)).toEqual(scIds);
    expect(scEntries().map((e) => e.requirementId)).toEqual(scIds);
    for (const id of scIds) expect(getHelp(id)?.requirementId, id).toBe(id);
  });

  it('SC passes the family checks', () => {
    // Guard: the checks must run over the 16 drafted entries, not an empty family.
    expect(scEntries()).toHaveLength(16);
    // Blanks, a first-person example, 1–3 sentences of asks, the baseline, a whole stamp pair (or
    // none), no sentence over 25 words and DIBCAC named on 3.13.11: holds once SC is approved.
    expect(familyChecks(['SC'])).toEqual([]);
  });

  it("the often-failed SC entry gives DIBCAC's reasons", () => {
    const mistakes =
      scEntries().find((e) => e.requirementId === 'SC.L2-3.13.11')?.commonMistakes ?? [];
    // One item says it is among DIBCAC's most often not met and gives the research's reason:
    // encryption missed on mobile devices, removable media, backups and file transfers.
    const reason = mistakes.find((m) => /dibcac/i.test(m))?.toLowerCase() ?? '';
    expect(reason).toContain('dibcac');
    expect(reason).toMatch(/backup/);
    expect(reason).toMatch(/(usb|removable)/);
    expect(reason).toMatch(/(phone|laptop|mobile)/);
    expect(reason).toMatch(/transfer/);
  });
});
