// The drafted AC help: complete, valid, unreviewed drafts with blanks, and plain to read.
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
import { HELP_BASELINE, helpProblems, helpWarnings, longSentences, splitBlanks } from './help';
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
    const entries = acEntries();
    expect(entries).toHaveLength(22);
    for (const e of entries) {
      expect(e.reviewedBy, e.requirementId).toBeNull();
      expect(e.reviewedOn, e.requirementId).toBeNull();
      expect(e.baseline, e.requirementId).toBe(HELP_BASELINE);
      const blanks = splitBlanks(e.exampleStatement).filter((s) => s.kind === 'blank');
      expect(blanks.length, e.requirementId).toBeGreaterThanOrEqual(1);
      // A first-person shop statement of what is in place today.
      expect(e.exampleStatement, e.requirementId).toMatch(/\b(we|our|us)\b/i);
      // asks is 1–3 short sentences.
      const sentences = longSentences(e.asks, 0).length;
      expect(sentences, e.requirementId).toBeGreaterThanOrEqual(1);
      expect(sentences, e.requirementId).toBeLessThanOrEqual(3);
    }
  });

  it('AC reads plainly', () => {
    expect(acEntries()).toHaveLength(22);
    const ac = new Set(acIds);
    expect(helpWarnings(loadHelp()).filter((w) => ac.has(w.requirementId))).toEqual([]);
  });
});
