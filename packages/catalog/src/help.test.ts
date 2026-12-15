import { describe, expect, it } from 'vitest';
import {
  HELP_BASELINE,
  HELP_COPY_RUN,
  copiedRun,
  helpProblems,
  helpWarnings,
  longSentences,
  parseHelp,
  splitBlanks,
  type RawHelp,
} from './help';
import { loadCatalog } from './load';
import type { FamilyCode } from './types';

const catalog = loadCatalog();
const familyIds = (code: FamilyCode) =>
  catalog.requirements.filter((r) => r.family === code).map((r) => r.id);
const AT = familyIds('AT'); // AT.L2-3.2.1, 3.2.2, 3.2.3
const [AT1 = '', AT2 = '', AT3 = ''] = AT;

/** A valid entry that shares no run of words with any NIST text. */
function entry(id: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    requirementId: id,
    asks: 'Keep a short written rule for this and follow it each week.',
    exampleStatement: 'Only [3 staff] use [the shop PC].',
    usualEvidence: ['A signed list of who has access.'],
    commonMistakes: ['The list is out of date.'],
    reviewedBy: null,
    reviewedOn: null,
    baseline: HELP_BASELINE,
    ...over,
  };
}

const oftenFailed = {
  source: 'One of the 10 requirements most often found not met.',
  listSource: 'The 10 requirements most often found not met.',
  url: 'https://example.test/findings',
  ids: ['SC.L2-3.13.11', 'IA.L2-3.5.3'],
};
const notes = { fold: 'Plain-words guidance.', about: ['One.', 'Two.'] };

/** All 14 family files, empty unless given, plus a valid often-failed list and notes. */
function raw(
  files: Partial<Record<FamilyCode, unknown>> = {},
  rest: Partial<RawHelp> = {},
): RawHelp {
  return {
    families: catalog.families.map((f) => files[f.code] ?? { family: f.code, entries: [] }),
    oftenFailed,
    notes,
    ...rest,
  };
}

/** AT drafted in full, with the first entry changed by `over`. */
function atWith(over: Record<string, unknown>): RawHelp {
  return raw({ AT: { family: 'AT', entries: [entry(AT1, over), entry(AT2), entry(AT3)] } });
}

/** The problems of AT drafted in full with the first entry changed by `over`. */
const problemsOf = (over: Record<string, unknown>) => helpProblems(catalog, atWith(over));

/** Exactly one problem, naming AT.json and the first AT id, matching `pattern`. */
function expectOneProblem(over: Record<string, unknown>, pattern: RegExp): void {
  const problems = problemsOf(over);
  expect(problems, JSON.stringify(over)).toHaveLength(1);
  expect(problems[0]).toContain(`AT.json ${AT1}`);
  expect(problems[0]).toMatch(pattern);
}

const words = (n: number) => Array.from({ length: n }, (_, i) => `w${String(i)}`).join(' ');

describe('help schema', () => {
  it('accepts a complete family and an undrafted one', () => {
    const input = raw({ AT: { family: 'AT', entries: AT.map((id) => entry(id)) } });
    expect(helpProblems(catalog, input)).toEqual([]);
    const index = parseHelp(catalog, input);
    expect(index.families.map((f) => f.family)).toEqual(catalog.families.map((f) => f.code));
    expect(
      index.families.find((f) => f.family === 'AT')?.entries.map((e) => e.requirementId),
    ).toEqual(AT);
    expect(index.families.find((f) => f.family === 'AC')?.entries).toEqual([]);
    expect(index.oftenFailed).toEqual(oftenFailed);
    expect(index.notes).toEqual(notes);
  });

  it('a partial family lists what is missing', () => {
    const problems = helpProblems(catalog, raw({ AT: { family: 'AT', entries: [entry(AT1)] } }));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('AT.json');
    expect(problems[0]).toContain(AT2);
    expect(problems[0]).toContain(AT3);
    expect(problems[0]).not.toContain(AT1);
    expect(() => parseHelp(catalog, raw({ AT: { family: 'AT', entries: [entry(AT1)] } }))).toThrow(
      new RegExp(`${AT2}.*${AT3}`),
    );
  });

  it("refuses ids and keys that don't belong", () => {
    const at = (entries: unknown[]) =>
      helpProblems(catalog, raw({ AT: { family: 'AT', entries } }));

    const unknown = at([...AT.map((id) => entry(id)), entry('AT.L2-3.2.9')]);
    expect(unknown).toEqual([
      expect.stringMatching(/AT\.json AT\.L2-3\.2\.9: unknown requirement id/),
    ]);

    const other = at([...AT.map((id) => entry(id)), entry('AU.L2-3.3.1')]);
    expect(other).toEqual([expect.stringMatching(/AT\.json AU\.L2-3\.3\.1: .*family AU/)]);

    const duplicate = at([entry(AT1), entry(AT1), entry(AT2), entry(AT3)]);
    expect(duplicate).toEqual([
      expect.stringMatching(new RegExp(`AT\\.json ${AT1}: listed twice`)),
    ]);

    const outOfOrder = at([entry(AT2), entry(AT1), entry(AT3)]);
    expect(outOfOrder).toEqual([
      expect.stringMatching(new RegExp(`AT\\.json ${AT1}: out of catalog order`)),
    ]);

    expectOneProblem({ extra: 'x' }, /unknown key "extra"/);

    const fileKey = helpProblems(catalog, raw({ AT: { family: 'AT', entries: [], note: 1 } }));
    expect(fileKey).toEqual([expect.stringMatching(/AT\.json: unknown key "note"/)]);

    const mismatch = helpProblems(catalog, raw({ AT: { family: 'AU', entries: [] } }));
    expect(mismatch).toEqual([expect.stringMatching(/AT\.json: family is "AU", expected "AT"/)]);

    const noId = at([{ ...entry(AT1), requirementId: 7 }, entry(AT2), entry(AT3)]);
    expect(noId.some((p) => /AT\.json entry 1: requirementId must be a string/.test(p))).toBe(true);

    const notAnObject = at(['AT.L2-3.2.1']);
    expect(notAnObject.some((p) => /AT\.json entry 1: must be an object/.test(p))).toBe(true);

    const missingKey = { ...entry(AT1) };
    delete missingKey.commonMistakes;
    expect(at([missingKey, entry(AT2), entry(AT3)])).toEqual([
      expect.stringMatching(new RegExp(`AT\\.json ${AT1}: commonMistakes must be a list`)),
    ]);

    const tooFew = helpProblems(catalog, { ...raw(), families: raw().families.slice(1) });
    expect(tooFew).toContain('expected 14 family files, got 13');

    const notAFile = helpProblems(catalog, raw({ AT: [] }));
    expect(notAFile).toEqual([expect.stringMatching(/AT\.json: must be an object/)]);
  });

  it('text limits', () => {
    expect(problemsOf({ asks: 'x'.repeat(500) })).toEqual([]);
    expectOneProblem({ asks: 'x'.repeat(501) }, /asks is over 500 characters/);
    expectOneProblem({ asks: '' }, /asks is empty/);
    expectOneProblem({ asks: ' \t\n ' }, /asks is empty/);
    expectOneProblem({ asks: 3 }, /asks must be a string/);
    expect(problemsOf({ exampleStatement: `[a] ${'x'.repeat(496)}` })).toEqual([]);
    expectOneProblem(
      { exampleStatement: `[a] ${'x'.repeat(497)}` },
      /exampleStatement is over 500/,
    );
    expectOneProblem({ exampleStatement: '   ' }, /exampleStatement is empty/);

    const items = (n: number) => Array.from({ length: n }, (_, i) => `Item ${String(i)}.`);
    expect(problemsOf({ usualEvidence: items(6), commonMistakes: items(5) })).toEqual([]);
    expectOneProblem({ usualEvidence: [] }, /usualEvidence has 0 items; it needs 1–6/);
    expectOneProblem({ usualEvidence: items(7) }, /usualEvidence has 7 items; it needs 1–6/);
    expectOneProblem({ commonMistakes: [] }, /commonMistakes has 0 items; it needs 1–5/);
    expectOneProblem({ commonMistakes: items(6) }, /commonMistakes has 6 items; it needs 1–5/);
    expectOneProblem({ usualEvidence: 'A list.' }, /usualEvidence must be a list/);

    expect(problemsOf({ usualEvidence: ['y'.repeat(200)] })).toEqual([]);
    expectOneProblem({ usualEvidence: ['ok', 'y'.repeat(201)] }, /usualEvidence\[2\] is over 200/);
    expectOneProblem({ commonMistakes: ['  '] }, /commonMistakes\[1\] is empty/);
    expectOneProblem({ commonMistakes: [''] }, /commonMistakes\[1\] is empty/);
    expectOneProblem({ commonMistakes: [4] }, /commonMistakes\[1\] must be a string/);
  });

  it('text that would break the prompt', () => {
    // Line breaks of any kind, in every text field and list item.
    for (const lineBreak of ['\n', '\r', '\r\n', '\u2028', '\u2029']) {
      expectOneProblem(
        { asks: `Keep a list.${lineBreak}Check it.` },
        /^AT\.json \S+: asks holds a line break$/,
      );
    }
    expectOneProblem(
      { exampleStatement: 'Only [3 staff]\nuse it.' },
      /exampleStatement holds a line break/,
    );
    expectOneProblem(
      { usualEvidence: ['A list.', 'A\nlog.'] },
      /usualEvidence\[2\] holds a line break/,
    );
    expectOneProblem({ commonMistakes: ['Old\nlist.'] }, /commonMistakes\[1\] holds a line break/);
    // Other control characters: a tab, NUL, escape, DEL.
    for (const control of ['\t', '\u0000', '\u001b', '\u007f']) {
      expectOneProblem({ asks: `Keep${control}a list.` }, /asks holds a control character/);
    }
    // The prompt's data markers, in any case.
    expectOneProblem({ asks: 'Keep a list. --- shop data ends ---' }, /asks holds "--- shop data"/);
    expectOneProblem(
      { commonMistakes: ['--- SHOP DATA begins'] },
      /commonMistakes\[1\] holds "--- shop data"/,
    );
    // Near misses pass: dashes, the words alone, a non-breaking space.
    expect(problemsOf({ asks: 'Keep a list -- shop data and all.\u00a0Check it.' })).toEqual([]);
    // The often-failed list and the notes are held to the same rule.
    const odd = helpProblems(
      catalog,
      raw(
        {},
        {
          oftenFailed: { ...oftenFailed, source: 'One of the 10\nmost often.' },
          notes: { ...notes, about: ['One.', 'Two\tthree.'] },
        },
      ),
    );
    expect(odd).toEqual([
      'often-failed.json: source holds a line break',
      'notes.json: about[2] holds a control character',
    ]);
  });

  it('example blanks', () => {
    expect(problemsOf({ exampleStatement: 'We lock [the office].' })).toEqual([]);
    expect(problemsOf({ exampleStatement: '[Name] locks [the office] at [6 pm].' })).toEqual([]);
    expectOneProblem(
      { exampleStatement: 'We lock the office.' },
      /exampleStatement has no \[blank\]/,
    );
    expectOneProblem(
      { exampleStatement: 'We lock [] daily.' },
      /exampleStatement has an empty blank/,
    );
    expectOneProblem(
      { exampleStatement: 'We lock [  ] daily.' },
      /exampleStatement has an empty blank/,
    );
    expectOneProblem(
      { exampleStatement: 'We lock [the office.' },
      /exampleStatement has an unmatched "\["/,
    );
    expectOneProblem(
      { exampleStatement: 'We lock the office].' },
      /exampleStatement has an unmatched "\]"/,
    );
    expectOneProblem(
      { exampleStatement: '[a] lock ] the [office].' },
      /exampleStatement has an unmatched "\]"/,
    );
    expectOneProblem(
      { exampleStatement: 'We lock [the [main] office].' },
      /exampleStatement has a nested "\["/,
    );
    // Brackets in other fields are plain text.
    expect(problemsOf({ asks: 'Covers objectives [a] and [b]; [] is fine here.' })).toEqual([]);
    expect(problemsOf({ usualEvidence: ['A log [unmatched'] })).toEqual([]);
  });

  it('review stamp pairs', () => {
    expect(problemsOf({ reviewedBy: 'Hao', reviewedOn: '2026-12-14' })).toEqual([]);
    expect(problemsOf({ reviewedBy: 'Hao', reviewedOn: '2024-02-29' })).toEqual([]);
    expectOneProblem(
      { reviewedBy: 'Hao' },
      /reviewedBy and reviewedOn must both be set or both be null/,
    );
    expectOneProblem(
      { reviewedOn: '2026-12-14' },
      /reviewedBy and reviewedOn must both be set or both be null/,
    );
    expectOneProblem({ reviewedBy: '  ', reviewedOn: '2026-12-14' }, /reviewedBy is empty/);
    expectOneProblem(
      { reviewedBy: 5, reviewedOn: '2026-12-14' },
      /reviewedBy must be a string or null/,
    );
    expectOneProblem(
      { reviewedBy: 'Hao', reviewedOn: '2026-02-30' },
      /reviewedOn "2026-02-30" is not a real date/,
    );
    expectOneProblem(
      { reviewedBy: 'Hao', reviewedOn: '2025-02-29' },
      /reviewedOn "2025-02-29" is not a real date/,
    );
    expectOneProblem(
      { reviewedBy: 'Hao', reviewedOn: '2026-1-5' },
      /reviewedOn "2026-1-5" is not a real date/,
    );
    expectOneProblem({ reviewedBy: 'Hao', reviewedOn: '14/12/2026' }, /is not a real date/);
    expectOneProblem(
      { reviewedBy: 'Hao', reviewedOn: 20261214 },
      /reviewedOn must be a string or null/,
    );
    expectOneProblem(
      { baseline: 'NIST SP 800-171 Rev 3' },
      /baseline must be "NIST SP 800-171 Rev 2"/,
    );
  });

  it('nist text is not copied', () => {
    // AT.L2-3.2.1: "Ensure that managers, systems administrators, and users of organizational
    // systems are made aware of the security risks ..."
    expectOneProblem(
      {
        asks: 'Make sure managers systems administrators and users of organizational systems know.',
      },
      /asks copies 8 or more words of the NIST text/,
    );
    // Case and punctuation do not hide a copy.
    expectOneProblem(
      {
        usualEvidence: [
          'MANAGERS, SYSTEMS ADMINISTRATORS; AND USERS OF ORGANIZATIONAL SYSTEMS ARE',
        ],
      },
      /usualEvidence\[1\] copies 8 or more words of the NIST text/,
    );
    // From objective 3.2.1[b]: "policies, standards, and procedures related to the security of the system".
    expectOneProblem(
      {
        exampleStatement: 'Our [policies standards and procedures related to the security] of it.',
      },
      /exampleStatement copies 8 or more words of the NIST text/,
    );
    // 7 words is fine: "managers systems administrators and users of organizational".
    expect(
      problemsOf({
        asks: 'Tell managers systems administrators and users of organizational risk.',
      }),
    ).toEqual([]);
    // A run that only exists across two NIST texts is not a copy of either.
    expect(
      problemsOf({
        // End of 3.2.1[a] "... involving CUI are identified." + start of 3.2.1[b] "policies,
        // standards, and procedures ...": 4 words of each.
        asks: 'Involving CUI are identified policies standards and procedures.',
      }),
    ).toEqual([]);
  });

  it('misleading words', () => {
    for (const phrase of [
      'guarantee',
      'fully compliant',
      '100% compliant',
      'will pass',
      'ensures compliance',
    ]) {
      expectOneProblem(
        { asks: `This ${phrase.toUpperCase()} it.` },
        new RegExp(`asks says "${phrase}"`),
      );
      expectOneProblem(
        { commonMistakes: [`Thinking it ${phrase} it.`] },
        new RegExp(`commonMistakes\\[1\\] says "${phrase}"`),
      );
      expectOneProblem(
        { exampleStatement: `[We] say it ${phrase}.` },
        new RegExp(`exampleStatement says "${phrase}"`),
      );
    }
    expectOneProblem(
      { usualEvidence: ['A vendor Guarantees letter.'] },
      /usualEvidence\[1\] says "guarantee"/,
    );
    for (const phrase of ['we will', 'will be', 'plan to', 'planned']) {
      expectOneProblem(
        { exampleStatement: `[Sam] says ${phrase.toUpperCase()} lock it.` },
        new RegExp(`exampleStatement says "${phrase}"; an example states what is in place today`),
      );
    }
    // Future tense is only refused in the example.
    expect(problemsOf({ asks: 'Say what will be done and what you plan to do.' })).toEqual([]);
    // A phrase must start a word: "unplanned" is not "planned".
    expect(problemsOf({ exampleStatement: '[Sam] records unplanned outages.' })).toEqual([]);
  });

  it('often-failed list and notes', () => {
    expect(
      helpProblems(catalog, raw({}, { oftenFailed: { ...oftenFailed, ids: ['XX.L2-3.1.1'] } })),
    ).toEqual(['often-failed.json: unknown requirement id XX.L2-3.1.1']);
    expect(
      helpProblems(
        catalog,
        raw({}, { oftenFailed: { ...oftenFailed, ids: ['IA.L2-3.5.3', 'IA.L2-3.5.3'] } }),
      ),
    ).toEqual(['often-failed.json: IA.L2-3.5.3 is listed twice']);
    expect(helpProblems(catalog, raw({}, { oftenFailed: { ...oftenFailed, extra: 1 } }))).toEqual([
      'often-failed.json: unknown key "extra"',
    ]);
    expect(
      helpProblems(catalog, raw({}, { oftenFailed: { ...oftenFailed, source: ' ' } })),
    ).toEqual(['often-failed.json: source is empty']);
    expect(
      helpProblems(catalog, raw({}, { oftenFailed: { ...oftenFailed, listSource: ' ' } })),
    ).toEqual(['often-failed.json: listSource is empty']);
    // The list line speaks of the whole list, never of one requirement.
    expect(
      helpProblems(
        catalog,
        raw({}, { oftenFailed: { ...oftenFailed, listSource: 'One of the 10 requirements.' } }),
      ),
    ).toEqual(['often-failed.json: listSource must describe the whole list, not "One of"']);
    expect(
      helpProblems(catalog, raw({}, { oftenFailed: { ...oftenFailed, url: 'ftp://x' } })),
    ).toEqual(['often-failed.json: url must be an http(s) link']);
    expect(helpProblems(catalog, raw({}, { oftenFailed: null }))).toEqual([
      'often-failed.json: must be an object',
    ]);
    expect(helpProblems(catalog, raw({}, { notes: { ...notes, fold: '' } }))).toEqual([
      'notes.json: fold is empty',
    ]);
    expect(helpProblems(catalog, raw({}, { notes: { ...notes, about: [] } }))).toEqual([
      'notes.json: about needs at least one paragraph',
    ]);
    expect(helpProblems(catalog, raw({}, { notes: { ...notes, about: ['a', ' '] } }))).toEqual([
      'notes.json: about[2] is empty',
    ]);
    expect(helpProblems(catalog, raw({}, { notes: { ...notes, extra: 1 } }))).toEqual([
      'notes.json: unknown key "extra"',
    ]);
  });

  it('parseHelp names every problem', () => {
    const input = raw(
      { AT: { family: 'AU', entries: [] }, AU: { family: 'AU', entries: [entry('AU.L2-3.3.1')] } },
      { notes: { ...notes, fold: '' } },
    );
    expect(helpProblems(catalog, input)).toHaveLength(3);
    expect(() => parseHelp(catalog, input)).toThrow(
      /invalid help: AT\.json: family .*; AU\.json: .*missing .*; notes\.json: fold is empty/,
    );
  });
});

describe('copiedRun', () => {
  const asks = 'Make a list of the people and devices allowed on your systems today.';
  const mistake = 'The account list is old and still shows people who have left.';

  it('copiedRun finds 8 words in a row in one source', () => {
    expect(HELP_COPY_RUN).toBe(8);
    // 8 words of the asks, inside other words: found, as plain words.
    expect(
      copiedRun('We keep a list of the people and devices allowed here.', [mistake, asks]),
    ).toBe('a list of the people and devices allowed');
    // 7 words is not a copy.
    expect(copiedRun('We keep a list of the people and devices.', [asks])).toBeUndefined();
    // Case and punctuation do not hide a copy; runs cross line breaks.
    expect(
      copiedRun('THE ACCOUNT LIST, is old;\nand still: shows "people"!', [asks, mistake]),
    ).toBe('the account list is old and still shows');
    // A run only across two sources (the end of one, the start of the other) is not a copy.
    expect(
      copiedRun('allowed on your systems today the account list is old', [asks, mistake]),
    ).toBeUndefined();
    // The first run in the text's order, not the sources'.
    expect(
      copiedRun('a list of the people and devices allowed; the account list is old and still', [
        mistake,
        asks,
      ]),
    ).toBe('a list of the people and devices allowed');
    // Nothing to compare: no copy.
    expect(copiedRun('', [asks])).toBeUndefined();
    expect(copiedRun(asks, [])).toBeUndefined();
    expect(copiedRun(asks, [''])).toBeUndefined();
  });

  it('a run also found in a shared text is not a copy', () => {
    const text = 'We keep a list of the people and devices allowed on your systems today.';
    const shared = 'Statement: a list of the people and devices allowed here.';
    // The first run is shared, so the next one that is not is named.
    expect(copiedRun(text, [asks], [shared])).toBe('list of the people and devices allowed on');
    // Every run shared: no copy.
    expect(copiedRun(text, [asks], [asks])).toBeUndefined();
  });
});

describe('readability', () => {
  it('long sentences', () => {
    expect(longSentences(`${words(25)}.`)).toEqual([]);
    expect(longSentences(`${words(26)}.`)).toEqual([{ sentence: `${words(26)}.`, words: 26 }]);
    // A blank counts as one word, and a full stop inside it does not end the sentence.
    const withBlank = `${words(24)} [e.g. the main shop PC].`;
    expect(longSentences(withBlank)).toEqual([]);
    expect(longSentences(`${words(25)} [the PC] here.`)).toEqual([
      { sentence: `${words(25)} [the PC] here.`, words: 27 },
    ]);
    // Sentences end at . ! or ? followed by whitespace or the end; "3.5" does not end one.
    const short = 'Version 3.5 is in use. Is it?';
    expect(longSentences(`${short} ${words(26)}! Done`)).toEqual([
      { sentence: `${words(26)}!`, words: 26 },
    ]);
    expect(longSentences(`Short one. ${words(26)}`)).toEqual([{ sentence: words(26), words: 26 }]);
    // A full stop inside a blank does not split a long sentence in two.
    expect(longSentences(`${words(24)} [e.g. the PC] end.`)).toEqual([
      { sentence: `${words(24)} [e.g. the PC] end.`, words: 26 },
    ]);
    // Nor does a full stop with no space after it.
    expect(longSentences(`${words(13)} 3.5 ${words(12)}.`)).toEqual([
      { sentence: `${words(13)} 3.5 ${words(12)}.`, words: 26 },
    ]);
    expect(longSentences(`${words(11)}.`, 10)).toEqual([{ sentence: `${words(11)}.`, words: 11 }]);
    expect(longSentences('')).toEqual([]);
  });

  it('helpWarnings names the entry and the field', () => {
    const long = `${words(26)}.`;
    const index = parseHelp(
      catalog,
      raw({
        AT: {
          family: 'AT',
          entries: [
            entry(AT1, { asks: `Fine. ${long}`, usualEvidence: ['ok', long] }),
            entry(AT2, { exampleStatement: `[We] ${words(25)}.`, commonMistakes: [long] }),
            entry(AT3),
          ],
        },
      }),
    );
    expect(helpWarnings(index)).toEqual([
      { requirementId: AT1, field: 'asks', sentence: long, words: 26 },
      { requirementId: AT1, field: 'usualEvidence[2]', sentence: long, words: 26 },
      { requirementId: AT2, field: 'exampleStatement', sentence: `[We] ${words(25)}.`, words: 26 },
      { requirementId: AT2, field: 'commonMistakes[1]', sentence: long, words: 26 },
    ]);
  });
});

describe('blanks', () => {
  it('split blanks', () => {
    expect(splitBlanks('Only [3 staff] use [the PC].')).toEqual([
      { kind: 'text', text: 'Only ' },
      { kind: 'blank', text: '[3 staff]' },
      { kind: 'text', text: ' use ' },
      { kind: 'blank', text: '[the PC]' },
      { kind: 'text', text: '.' },
    ]);
    expect(splitBlanks('No blanks here.')).toEqual([{ kind: 'text', text: 'No blanks here.' }]);
    expect(splitBlanks('')).toEqual([]);
    expect(splitBlanks('[Sam]')).toEqual([{ kind: 'blank', text: '[Sam]' }]);
    expect(splitBlanks('[a][b] c')).toEqual([
      { kind: 'blank', text: '[a]' },
      { kind: 'blank', text: '[b]' },
      { kind: 'text', text: ' c' },
    ]);
  });
});
