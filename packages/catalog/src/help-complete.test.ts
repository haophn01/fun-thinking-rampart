// The finished help: all 110 requirements have exactly one entry, every family passes the family
// checks, and the ten often-failed entries say why. It holds whatever is approved (a stamped entry
// is fine), and it names no draft or review state.
import { describe, expect, it } from 'vitest';
import { familyChecks } from './help-family-checks';
import { helpSummary, loadHelp } from './help-load';
import { loadCatalog } from './load';
import type { FamilyCode } from './types';

const catalog = loadCatalog();

describe('the finished help', () => {
  it('every requirement has its help', () => {
    const codes = catalog.families.map((f) => f.code as FamilyCode);
    expect(codes).toHaveLength(14);
    expect(catalog.requirements).toHaveLength(110);

    // Every family passes the checks: its entries are exactly its requirements, in order.
    expect(familyChecks(codes)).toEqual([]);

    // Exactly one entry per requirement, across all the files.
    const ids = loadHelp().families.flatMap((f) => f.entries.map((e) => e.requirementId));
    expect(ids).toHaveLength(110);
    expect(new Set(ids).size).toBe(110);
    expect([...ids].sort()).toEqual(catalog.requirements.map((r) => r.id).sort());
    expect(helpSummary().withHelp).toBe(110);
  });

  it('every often-failed entry says why', () => {
    const { oftenFailed, families } = loadHelp();
    expect(oftenFailed.ids).toHaveLength(10);
    const entries = new Map(families.flatMap((f) => f.entries).map((e) => [e.requirementId, e]));
    for (const id of oftenFailed.ids) {
      const mistakes = entries.get(id)?.commonMistakes.join(' ') ?? '';
      expect(mistakes, id).toMatch(/dibcac/i);
    }
  });
});
