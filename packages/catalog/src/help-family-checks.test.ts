// familyChecks on hand-built indexes: each rule a content slice's family must keep, one message
// per problem, each naming the requirement (or the family).
import { describe, expect, it } from 'vitest';
import { HELP_BASELINE, parseHelp, type HelpIndex, type RequirementHelp } from './help';
import { familyChecks } from './help-family-checks';
import { loadCatalog } from './load';
import type { FamilyCode } from './types';

const catalog = loadCatalog();
const idsOf = (code: FamilyCode) =>
  catalog.requirements.filter((r) => r.family === code).map((r) => r.id);

const DIBCAC = 'Among the requirements DIBCAC most often found not met: no record is kept.';

function entry(id: string, stamped = false): RequirementHelp {
  return {
    requirementId: id,
    asks: 'Keep a short written rule for this and follow it each week.',
    exampleStatement: 'Only [3 staff] use [the shop PC] at our site.',
    usualEvidence: ['A signed list of who has access.'],
    commonMistakes: ['The list is out of date.', DIBCAC],
    reviewedBy: stamped ? 'Owner' : null,
    reviewedOn: stamped ? '2026-12-14' : null,
    baseline: HELP_BASELINE,
  };
}

/** A valid index (through parseHelp) with the given families drafted, stamped or not. */
function indexWith(drafted: Partial<Record<FamilyCode, 'draft' | 'stamped'>>): HelpIndex {
  return parseHelp(catalog, {
    families: catalog.families.map((f) => {
      const state = drafted[f.code];
      return {
        family: f.code,
        entries: state ? idsOf(f.code).map((id) => entry(id, state === 'stamped')) : [],
      };
    }),
    oftenFailed: {
      source: 'A test list.',
      listSource: 'The test list.',
      url: 'https://example.com/list',
      ids: ['AU.L2-3.3.3', 'AU.L2-3.3.4', 'SC.L2-3.13.11'],
    },
    notes: { fold: 'A note.', about: ['A paragraph.'] },
  });
}

/** The same index with one entry changed, past parseHelp (which would refuse some changes). */
function withEntry(
  index: HelpIndex,
  id: string,
  change: (e: RequirementHelp) => RequirementHelp,
): HelpIndex {
  return {
    ...index,
    families: index.families.map((f) => ({
      ...f,
      entries: f.entries.map((e) => (e.requirementId === id ? change(e) : e)),
    })),
  };
}

const AT1 = idsOf('AT')[0] ?? '';
const AT2 = idsOf('AT')[1] ?? '';

describe('familyChecks', () => {
  it('good families pass, stamped or not', () => {
    const index = indexWith({ AT: 'draft', AU: 'stamped', AC: 'draft' });
    expect(familyChecks(['AT'], index)).toEqual([]);
    expect(familyChecks(['AU'], index)).toEqual([]);
    expect(familyChecks(['AC', 'AT', 'AU'], index)).toEqual([]);
    // Mixed: some entries stamped, some not, is still fine.
    const mixed = withEntry(index, AT1, (e) => ({
      ...e,
      reviewedBy: 'Ada',
      reviewedOn: '2026-12-20',
    }));
    expect(familyChecks(['AT'], mixed)).toEqual([]);
  });

  it('each problem is named', () => {
    const index = indexWith({ AT: 'draft' });
    const one = (changed: HelpIndex, id: string) => {
      const problems = familyChecks(['AT'], changed);
      expect(problems).toHaveLength(1);
      expect(problems[0]?.startsWith(`${id}: `), problems[0]).toBe(true);
      return problems[0] ?? '';
    };

    // An undrafted family is one problem, naming the family.
    expect(one(indexWith({}), 'AT')).toMatch(/not drafted/);
    // So is a family missing from the index, or one whose entries are not its requirements in order.
    const missing: HelpIndex = {
      ...index,
      families: index.families.filter((f) => f.family !== 'AT'),
    };
    expect(one(missing, 'AT')).toMatch(/not drafted/);
    const swapped: HelpIndex = {
      ...index,
      families: index.families.map((f) =>
        f.family === 'AT' ? { ...f, entries: [...f.entries].reverse() } : f,
      ),
    };
    expect(one(swapped, 'AT')).toMatch(/catalog order/);

    // Half a stamp, either half.
    expect(
      one(
        withEntry(index, AT2, (e) => ({ ...e, reviewedBy: 'Ada' })),
        AT2,
      ),
    ).toMatch(/reviewedBy and reviewedOn/);
    expect(
      one(
        withEntry(index, AT2, (e) => ({ ...e, reviewedOn: '2026-12-20' })),
        AT2,
      ),
    ).toMatch(/reviewedBy and reviewedOn/);
    // A wrong baseline.
    const rev3 = withEntry(index, AT2, (e) => ({
      ...e,
      baseline: 'NIST SP 800-171 Rev 3' as typeof HELP_BASELINE,
    }));
    expect(one(rev3, AT2)).toMatch(/baseline/);
    // An example with no blank, or with no first-person word (whole words only, any case).
    expect(
      one(
        withEntry(index, AT2, (e) => ({ ...e, exampleStatement: 'Only our staff use it.' })),
        AT2,
      ),
    ).toMatch(/blank/);
    expect(
      one(
        withEntry(index, AT2, (e) => ({ ...e, exampleStatement: 'Weekly, [3 staff] use trust.' })),
        AT2,
      ),
    ).toMatch(/first-person/);
    for (const word of ['We', 'OUR', 'us']) {
      const ok = withEntry(index, AT2, (e) => ({
        ...e,
        exampleStatement: `The PC is for ${word} [3 staff].`,
      }));
      expect(familyChecks(['AT'], ok), word).toEqual([]);
    }
    // asks of 0 or 4 sentences; 1 and 3 are fine.
    expect(
      one(
        withEntry(index, AT2, (e) => ({ ...e, asks: '' })),
        AT2,
      ),
    ).toMatch(/asks has 0/);
    expect(
      one(
        withEntry(index, AT2, (e) => ({ ...e, asks: 'One. Two. Three. Four.' })),
        AT2,
      ),
    ).toMatch(/asks has 4/);
    expect(
      familyChecks(
        ['AT'],
        withEntry(index, AT2, (e) => ({ ...e, asks: 'One.' })),
      ),
    ).toEqual([]);
    expect(
      familyChecks(
        ['AT'],
        withEntry(index, AT2, (e) => ({ ...e, asks: 'One. Two. Three.' })),
      ),
    ).toEqual([]);

    // A problem in another family is not this family's.
    expect(familyChecks(['AC'], indexWith({ AC: 'draft' }))).toEqual([]);
    expect(
      familyChecks(
        ['AC'],
        withEntry(indexWith({ AC: 'draft', AT: 'draft' }), AT2, (e) => ({ ...e, asks: '' })),
      ),
    ).toEqual([]);
  });

  it('long sentences', () => {
    const index = indexWith({ AT: 'draft' });
    const words = (n: number) =>
      `${Array.from({ length: n }, (_, i) => `w${String(i)}`).join(' ')}.`;
    expect(
      familyChecks(
        ['AT'],
        withEntry(index, AT2, (e) => ({ ...e, asks: words(25) })),
      ),
    ).toEqual([]);
    const long = familyChecks(
      ['AT'],
      withEntry(index, AT2, (e) => ({ ...e, asks: words(26) })),
    );
    expect(long).toHaveLength(1);
    expect(long[0]).toMatch(new RegExp(`^${AT2.replace(/\./g, '\\.')}: asks .*26 words`));
    // Any field, a list item included.
    const item = familyChecks(
      ['AT'],
      withEntry(index, AT2, (e) => ({ ...e, usualEvidence: [words(26)] })),
    );
    expect(item).toHaveLength(1);
    expect(item[0]).toMatch(/usualEvidence\[1\]/);
  });

  it('often-failed reasons', () => {
    const index = indexWith({ AU: 'draft', AT: 'draft' });
    const AU3 = 'AU.L2-3.3.3';
    const noReason = (e: RequirementHelp) => ({
      ...e,
      commonMistakes: ['The list is out of date.'],
    });
    const without = familyChecks(['AU'], withEntry(index, AU3, noReason));
    expect(without).toHaveLength(1);
    expect(without[0]).toMatch(/^AU\.L2-3\.3\.3: .*DIBCAC/);
    // Any case.
    const lower = withEntry(index, AU3, (e) => ({ ...e, commonMistakes: ['dibcac found it.'] }));
    expect(familyChecks(['AU'], lower)).toEqual([]);
    // An AU entry not on the list needs no reason.
    expect(familyChecks(['AU'], withEntry(index, 'AU.L2-3.3.1', noReason))).toEqual([]);
    // A family with no often-failed id never asks for it.
    let at = index;
    for (const id of idsOf('AT')) at = withEntry(at, id, noReason);
    expect(familyChecks(['AT'], at)).toEqual([]);
  });

  it('codes', () => {
    const index = indexWith({ AT: 'draft' });
    expect(familyChecks(['XX' as FamilyCode], index)).toEqual(['XX: unknown family']);
    expect(familyChecks([], index)).toEqual([]);
    expect(familyChecks(['XX' as FamilyCode, 'AT'], index)).toEqual(['XX: unknown family']);
  });
});
