// The drafted AC help: complete, valid, drafts with blanks (reviewed or not), and plain to read.
import { describe, expect, it } from 'vitest';
import AC from '../data/help/AC.json';
import AT from '../data/help/AT.json';
import AU from '../data/help/AU.json';
import CA from '../data/help/CA.json';
import CM from '../data/help/CM.json';
import IA from '../data/help/IA.json';
import IR from '../data/help/IR.json';
import MA from '../data/help/MA.json';
import MP from '../data/help/MP.json';
import notes from '../data/help/notes.json';
import oftenFailed from '../data/help/often-failed.json';
import PE from '../data/help/PE.json';
import PS from '../data/help/PS.json';
import RA from '../data/help/RA.json';
import SC from '../data/help/SC.json';
import SI from '../data/help/SI.json';
import { helpProblems, helpWarnings } from './help';
import { familyChecks } from './help-family-checks';
import { getHelp, loadHelp } from './help-load';
import { loadCatalog } from './load';

const catalog = loadCatalog();
const acIds = catalog.requirements.filter((r) => r.family === 'AC').map((r) => r.id);
const files: Record<string, unknown> = {
  AC,
  AT,
  AU,
  CM,
  IA,
  IR,
  MA,
  MP,
  PS,
  PE,
  RA,
  CA,
  SC,
  SI,
};
const acEntries = () => loadHelp().families.find((f) => f.family === 'AC')?.entries ?? [];

describe('AC help', () => {
  it('AC is complete', () => {
    expect(acIds).toHaveLength(22);
    expect(AC.family).toBe('AC');
    expect(AC.entries.map((e) => e.requirementId)).toEqual(acIds);
    for (const id of acIds) expect(getHelp(id)?.requirementId, id).toBe(id);
  });

  it('AC passes the schema', () => {
    const problems = helpProblems(catalog, {
      families: catalog.families.map((f) => files[f.code]),
      oftenFailed,
      notes,
    });
    expect(problems).toEqual([]);
    expect(acEntries()).toHaveLength(22);
  });

  it('AC entries are drafts with blanks', () => {
    expect(acEntries()).toHaveLength(22);
    // Blanks, a first-person example, 1–3 sentences of asks, the baseline and a whole stamp pair
    // (or none): a stamped entry is fine, so this holds once AC is approved.
    expect(familyChecks(['AC'])).toEqual([]);
  });

  it('AC reads plainly', () => {
    expect(acEntries()).toHaveLength(22);
    const ac = new Set(acIds);
    expect(helpWarnings(loadHelp()).filter((w) => ac.has(w.requirementId))).toEqual([]);
  });
});
