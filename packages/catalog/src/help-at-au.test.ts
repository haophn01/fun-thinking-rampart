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
import { HELP_BASELINE, helpProblems, helpWarnings, splitBlanks } from './help';
import { loadHelp } from './help-load';
import { loadCatalog } from './load';
import type { FamilyCode } from './types';

const catalog = loadCatalog();
const FILES: Record<FamilyCode, unknown> = {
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
const DRAFTED: FamilyCode[] = ['AT', 'AU'];
const idsOf = (code: FamilyCode) =>
  catalog.requirements.filter((r) => r.family === code).map((r) => r.id);
const entriesOf = (code: FamilyCode) =>
  loadHelp().families.find((f) => f.family === code)?.entries ?? [];

describe('AT and AU help', () => {
  it('AT and AU are complete', () => {
    expect(idsOf('AT')).toHaveLength(3);
    expect(idsOf('AU')).toHaveLength(9);
    for (const code of DRAFTED) {
      expect(
        entriesOf(code).map((e) => e.requirementId),
        code,
      ).toEqual(idsOf(code));
    }
  });

  it('AT and AU pass the schema', () => {
    const problems = helpProblems(catalog, {
      families: catalog.families.map((f) => FILES[f.code]),
      oftenFailed,
      notes,
    });
    expect(problems).toEqual([]);
    // The files checked here are the drafted ones, not the empty placeholders.
    expect((AT as { entries: unknown[] }).entries).toHaveLength(3);
    expect((AU as { entries: unknown[] }).entries).toHaveLength(9);
  });

  it('AT and AU entries are drafts with blanks', () => {
    for (const code of DRAFTED) {
      expect(entriesOf(code), code).toHaveLength(idsOf(code).length);
      for (const e of entriesOf(code)) {
        expect(e.reviewedBy, e.requirementId).toBeNull();
        expect(e.reviewedOn, e.requirementId).toBeNull();
        expect(e.baseline, e.requirementId).toBe(HELP_BASELINE);
        const blanks = splitBlanks(e.exampleStatement).filter((s) => s.kind === 'blank');
        expect(blanks.length, e.requirementId).toBeGreaterThan(0);
      }
    }
  });

  it('the often-failed AU entries name why assessors fail them', () => {
    const mistakes = (id: string) =>
      entriesOf('AU')
        .find((e) => e.requirementId === id)
        ?.commonMistakes.join(' ')
        .toLowerCase() ?? '';
    for (const id of ['AU.L2-3.3.3', 'AU.L2-3.3.4', 'AU.L2-3.3.5']) {
      expect(mistakes(id), id).toContain('dibcac');
    }
    // The research's reason for 3.3.3: reviews happen but leave no record.
    expect(mistakes('AU.L2-3.3.3')).toMatch(/record/);
  });

  it('AT and AU read plainly', () => {
    for (const code of DRAFTED) expect(entriesOf(code), code).toHaveLength(idsOf(code).length);
    const warnings = helpWarnings(loadHelp()).filter((w) =>
      DRAFTED.some((code) => w.requirementId.startsWith(`${code}.`)),
    );
    expect(warnings).toEqual([]);
  });
});
