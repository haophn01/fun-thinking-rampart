import { afterEach, describe, expect, it, vi } from 'vitest';
import { HELP_BASELINE, parseHelp, type HelpIndex } from './help';
import { getHelp, helpSummary, isOftenFailed, loadHelp } from './help-load';
import { loadCatalog } from './load';
import type { FamilyCode } from './types';

const catalog = loadCatalog();
const familyIds = (code: FamilyCode) =>
  catalog.requirements.filter((r) => r.family === code).map((r) => r.id);

const OFTEN_FAILED = [
  'SC.L2-3.13.11',
  'IA.L2-3.5.3',
  'SI.L2-3.14.1',
  'RA.L2-3.11.1',
  'RA.L2-3.11.2',
  'AU.L2-3.3.3',
  'AU.L2-3.3.4',
  'AU.L2-3.3.5',
  'IR.L2-3.6.3',
  'CM.L2-3.4.1',
];

function entry(id: string, reviewed = false) {
  return {
    requirementId: id,
    asks: 'Keep a short written rule for this and follow it each week.',
    exampleStatement: 'Only [3 staff] use [the shop PC].',
    usualEvidence: ['A signed list of who has access.'],
    commonMistakes: ['The list is out of date.'],
    reviewedBy: reviewed ? 'Owner' : null,
    reviewedOn: reviewed ? '2026-12-14' : null,
    baseline: HELP_BASELINE,
  };
}

/** An index with the given families drafted; `reviewed` says how many of each are reviewed. */
function indexWith(drafted: Partial<Record<FamilyCode, number>>): HelpIndex {
  const bundled = loadHelp();
  return parseHelp(catalog, {
    families: catalog.families.map((f) => {
      const reviewed = drafted[f.code];
      return {
        family: f.code,
        entries:
          reviewed === undefined ? [] : familyIds(f.code).map((id, i) => entry(id, i < reviewed)),
      };
    }),
    oftenFailed: bundled.oftenFailed,
    notes: bundled.notes,
  });
}

/** Every family; a test that mocks some of them unmocks them all after. */
const FAMILIES = catalog.families.map((f) => f.code);

/** Mock each given family's file with the given entries; the rest stay as bundled. */
function mockFamilies(entries: Partial<Record<FamilyCode, unknown[]>>) {
  for (const [code, list] of Object.entries(entries)) {
    vi.doMock(`../data/help/${code}.json`, () => ({ default: { family: code, entries: list } }));
  }
}

afterEach(() => {
  for (const code of FAMILIES) vi.doUnmock(`../data/help/${code}.json`);
  vi.resetModules();
});

describe('help loader', () => {
  it('bundled help loads', () => {
    const help = loadHelp();
    expect(loadHelp()).toBe(help);
    expect(help.families.map((f) => f.family)).toEqual([
      'AC',
      'AT',
      'AU',
      'CM',
      'IA',
      'IR',
      'MA',
      'MP',
      'PS',
      'PE',
      'RA',
      'CA',
      'SC',
      'SI',
    ]);
    for (const f of help.families) {
      expect([0, familyIds(f.family).length], f.family).toContain(f.entries.length);
    }
    expect(help.oftenFailed.ids).toEqual(OFTEN_FAILED);
    expect(help.oftenFailed.source).toBe(
      'One of the 10 requirements DIBCAC most often found not met in 117 assessments, 2019–2022 (government assessments, not CMMC certifications), as relayed by RSI Security.',
    );
    expect(help.oftenFailed.url).toBe('https://blog.rsisecurity.com/cmmc-audit-findings/');
    expect(help.notes.fold).toBe(
      'Plain-words guidance, not legal advice and not an assessment. Your company is responsible for what it reports.',
    );
    expect(help.notes.about).toEqual([
      'Plain words is short help for each NIST SP 800-171 Rev 2 requirement: what it asks in everyday words, an example statement with [your facts] blanks to replace, the evidence an assessor usually asks to see, and common mistakes.',
      "Rampart's makers drafted it with AI assistance, in their own words, from the NIST requirement and assessment objective text. It is not copied from the DoD assessment guides, the Cyber AB or any consultant's material, and it never replaces the NIST text, which is shown above it as published.",
      'It is general guidance, not legal advice and not an assessment. An assessor may ask for more or different evidence. Your company is responsible for what it reports, including its SPRS score and every statement in its SSP: describe what is in place today, and keep plans apart from what is done.',
      "Examples are starting points to adapt. Never paste one as it is: assessors reject statements that don't match your own systems.",
      'Each entry shows whether a person has reviewed it. An entry marked DRAFT — NOT YET REVIEWED has not been checked yet.',
    ]);
  });

  it('lookups', () => {
    for (const id of OFTEN_FAILED) expect(isOftenFailed(id), id).toBe(true);
    const others = catalog.requirements.map((r) => r.id).filter((id) => !OFTEN_FAILED.includes(id));
    expect(others).toHaveLength(100);
    for (const id of others) expect(isOftenFailed(id), id).toBe(false);
    for (const id of ['XX.L2-3.1.1', 'sc.l2-3.13.11', '', 'SC.L2-3.13.11 ']) {
      expect(isOftenFailed(id), id).toBe(false);
    }

    // Every requirement gives its family's entry, or undefined while the family is undrafted.
    const help = loadHelp();
    for (const r of catalog.requirements) {
      const family = help.families.find((f) => f.family === r.family);
      expect(getHelp(r.id), r.id).toBe(family?.entries.find((e) => e.requirementId === r.id));
    }
    expect(getHelp('XX.L2-3.1.1')).toBeUndefined();
  });

  it('with every family undrafted, no requirement has help', async () => {
    mockFamilies(Object.fromEntries(FAMILIES.map((code) => [code, []])));
    const fresh = await import('./help-load');
    for (const r of catalog.requirements) expect(fresh.getHelp(r.id), r.id).toBeUndefined();
    expect(catalog.requirements).toHaveLength(110);
    // isOftenFailed doesn't depend on whether any family has help.
    for (const r of catalog.requirements) {
      expect(fresh.isOftenFailed(r.id), r.id).toBe(OFTEN_FAILED.includes(r.id));
    }
    expect(fresh.helpSummary().withHelp).toBe(0);
    expect(fresh.helpSummary().families).toEqual([]);
  });

  it('with every family drafted, every requirement has its own entry', async () => {
    mockFamilies(
      Object.fromEntries(FAMILIES.map((code) => [code, familyIds(code).map((id) => entry(id))])),
    );
    const fresh = await import('./help-load');
    for (const r of catalog.requirements) expect(fresh.getHelp(r.id), r.id).toEqual(entry(r.id));
    expect(fresh.getHelp('XX.L2-3.1.1')).toBeUndefined();
    for (const r of catalog.requirements) {
      expect(fresh.isOftenFailed(r.id), r.id).toBe(OFTEN_FAILED.includes(r.id));
    }
    expect(fresh.helpSummary().withHelp).toBe(110);
    expect(fresh.helpSummary().families.map((f) => f.code)).toEqual(FAMILIES);
  });

  it('a drafted family is found by id, and bad bundled data throws on first use', async () => {
    const at = familyIds('AT');
    // Whatever other families are bundled keep their entries; the mocked ones count as mocked.
    const unmocked = loadHelp()
      .families.filter((f) => !['AC', 'AT', 'AU'].includes(f.family))
      .reduce((n, f) => n + f.entries.length, 0);
    mockFamilies({ AC: [], AT: at.map((id) => entry(id)), AU: [] });
    const fresh = await import('./help-load');
    expect(fresh.getHelp(at[1] ?? '')).toEqual(entry(at[1] ?? ''));
    // A mocked-undrafted family has no help.
    expect(fresh.getHelp('AU.L2-3.3.1')).toBeUndefined();
    expect(fresh.getHelp('AC.L2-3.1.1')).toBeUndefined();
    // isOftenFailed doesn't depend on whether the family has help.
    expect(fresh.isOftenFailed('AU.L2-3.3.3')).toBe(true);
    expect(fresh.helpSummary().withHelp).toBe(unmocked + at.length);

    vi.resetModules();
    mockFamilies({ AC: [], AT: [entry(at[0] ?? '')], AU: [] });
    const broken = await import('./help-load');
    expect(() => broken.loadHelp()).toThrow(/AT\.json: .*missing/);
    expect(() => broken.getHelp('AT.L2-3.2.1')).toThrow(/invalid help/);
  });

  it('summary counts', () => {
    const none = helpSummary(indexWith({}));
    expect(none).toEqual({
      baseline: 'NIST SP 800-171 Rev 2',
      requirements: 110,
      withHelp: 0,
      reviewed: 0,
      families: [],
    });

    const some = helpSummary(indexWith({ AU: 4, AT: 0 }));
    expect(some).toEqual({
      baseline: 'NIST SP 800-171 Rev 2',
      requirements: 110,
      withHelp: 12,
      reviewed: 4,
      families: [
        { code: 'AT', entries: 3, reviewed: 0 },
        { code: 'AU', entries: 9, reviewed: 4 },
      ],
    });

    const all = helpSummary(indexWith({ AT: 3, AU: 9, SI: 7 }));
    expect(all.withHelp).toBe(19);
    expect(all.reviewed).toBe(19);
    expect(all.families).toEqual([
      { code: 'AT', entries: 3, reviewed: 3 },
      { code: 'AU', entries: 9, reviewed: 9 },
      { code: 'SI', entries: 7, reviewed: 7 },
    ]);

    // With no argument it summarises the bundled files.
    const bundled = loadHelp();
    const total = bundled.families.reduce((n, f) => n + f.entries.length, 0);
    expect(helpSummary().withHelp).toBe(total);
    expect(helpSummary().requirements).toBe(110);
  });
});
