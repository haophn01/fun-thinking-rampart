import { describe, expect, it } from 'vitest';
import type { RubricResult } from '../src/ai/rubric';
import {
  UNDER_BAR_SECONDS,
  escapeHtml,
  median,
  mergeRuns,
  summarizeModel,
  writeReport,
} from './report';
import type { BenchRun, DraftedDraft, DraftResult, ModelRun } from './types';

const ok = { ok: true, detail: '' };
function rubric(overrides: Partial<RubricResult> = {}): RubricResult {
  const base: RubricResult = {
    present_tense: ok,
    objectives_addressed: ok,
    no_invented_names: ok,
    under_300_words: ok,
    no_markup: ok,
    matches_statuses: ok,
    no_copied_help: ok,
    score: 7,
    pass: true,
  };
  return { ...base, ...overrides };
}
/** A rubric from a `results.json` written before the copy check: six checks, scored 0–6. */
function sixCheckRubric(overrides: Record<string, unknown> = {}): RubricResult {
  const six: Partial<RubricResult> = rubric({ score: 6 });
  delete six.no_copied_help;
  return { ...six, ...overrides } as unknown as RubricResult;
}
/** A rubric from a `results.json` written before the status check: five checks, scored 0–5. */
function olderRubric(overrides: Record<string, unknown> = {}): RubricResult {
  const five: Partial<RubricResult> = rubric({ score: 5 });
  delete five.matches_statuses;
  delete five.no_copied_help;
  return { ...five, ...overrides } as unknown as RubricResult;
}
function drafted(id: string, seconds: number, extra: Partial<DraftResult> = {}): DraftResult {
  return {
    requirementId: id,
    kind: 'drafted',
    text: `Draft for ${id}.`,
    seconds,
    tokensPerSecond: 20,
    loadSeconds: 1,
    evalTokens: 100,
    words: 3,
    promptTokens: 500,
    rubric: rubric(),
    ...extra,
  } as DraftResult;
}
/** A draft as a results file from before words and prompt tokens has it: neither key. */
function olderDrafted(id: string, seconds: number, extra: Partial<DraftResult> = {}): DraftResult {
  const d = drafted(id, seconds, extra) as Partial<DraftedDraft>;
  delete d.words;
  delete d.promptTokens;
  return d as DraftResult;
}
function run(
  label: string | null,
  models: ModelRun[],
  cpu = 'Example CPU 9000',
  promptVersion = 'ssp-draft-1',
): BenchRun {
  return {
    schema: 1,
    startedAt: '2026-12-06T10:00:00.000Z',
    machine: { cpu, threads: 16, memoryGb: 32, os: 'Windows 11', label },
    ollamaVersion: '0.40.21',
    promptVersion,
    models,
  };
}
function capture() {
  const files = new Map<string, string>();
  return { files, write: (p: string, t: string) => void files.set(p, t) };
}
const OUT = 'C:/work/bench-out';

describe('the report from two machines', () => {
  const gpu = run('GPU box', [
    {
      tag: 'alpha:4b',
      sizeBytes: 2_500_000_000,
      drafts: [
        drafted('AC.L2-3.1.1', 4),
        drafted('AU.L2-3.3.1', 6, {
          rubric: rubric({
            present_tense: { ok: false, detail: 'will, TBD' },
            score: 6,
            pass: false,
          }),
        }),
      ],
    },
  ]);
  const cpu = run(
    'CPU only',
    [
      {
        tag: 'alpha:4b',
        sizeBytes: 2_500_000_000,
        drafts: [drafted('AC.L2-3.1.1', 120, { tokensPerSecond: 5 }), drafted('AU.L2-3.3.1', 60)],
      },
    ],
    'Example CPU 1000',
  );

  it('gives one report with a machine line per run and a summary row per model per machine', async () => {
    const { files, write } = capture();
    await writeReport({ runs: [gpu, cpu], out: OUT, write });
    const md = files.get(`${OUT}/ai-bench.md`) ?? '';
    expect(md).toContain('Example CPU 9000');
    expect(md).toContain('Example CPU 1000');
    expect(md).toContain('GPU box');
    expect(md).toContain('CPU only');
    expect(md.match(/Ollama 0\.40\.21/g)).toHaveLength(2);
    // Summary rows: tag | size | drafts | passes | failed | median | max | under 90 | tokens/s.
    expect(md).toContain('| alpha:4b | 2.5 GB | 2 | 1 of 2 | 0 | 5.0 | 6.0 | yes | 20.0 |');
    expect(md).toContain('| alpha:4b | 2.5 GB | 2 | 2 of 2 | 0 | 90.0 | 120.0 | no | 12.5 |');
    // One row per model x requirement, each check's detail, then the words and prompt tokens.
    expect(md).toContain(
      '| alpha:4b | AU.L2-3.3.1 | 6.0 | 20.0 | 6 | fail: will, TBD | pass | pass | pass | pass | pass | pass | 3 | 500 |',
    );
    expect(md).toContain(
      '| alpha:4b | AC.L2-3.1.1 | 120.0 | 5.0 | 7 | pass | pass | pass | pass | pass | pass | pass | 3 | 500 |',
    );
    // One arm per machine: no arms table.
    expect(md).not.toContain('Arms compared');
    const html = files.get(`${OUT}/ai-bench.html`) ?? '';
    expect(html).toContain('Example CPU 1000');
    expect(html).toContain('fail: will, TBD');
  });

  it('merges runs of one machine and keeps different machines apart', () => {
    const second = run('GPU box', [{ tag: 'beta:3b', sizeBytes: null, drafts: [] }]);
    const merged = mergeRuns([gpu, second, cpu]);
    expect(merged).toHaveLength(2);
    expect(merged[0]?.models.map((m) => m.tag)).toEqual(['alpha:4b', 'beta:3b']);
    expect(merged[1]?.machine.label).toBe('CPU only');
    // Another prompt arm on the same machine is a run of its own, never folded into the first.
    const otherArm = run(
      'GPU box',
      [{ tag: 'alpha:4b', sizeBytes: null, drafts: [] }],
      undefined,
      'ssp-draft-3-asks',
    );
    const arms = mergeRuns([gpu, otherArm]);
    expect(arms.map((r) => r.promptVersion)).toEqual(['ssp-draft-1', 'ssp-draft-3-asks']);
    expect(arms[0]?.models[0]?.drafts).toHaveLength(2);
  });

  it('a later run of the same model on the same machine replaces the earlier one', () => {
    const again = run('GPU box', [
      { tag: 'alpha:4b', sizeBytes: 1, drafts: [drafted('AC.L2-3.1.1', 1)] },
    ]);
    const merged = mergeRuns([gpu, again]);
    expect(merged).toHaveLength(1);
    expect(merged[0]?.models).toHaveLength(1);
    expect(merged[0]?.models[0]?.drafts).toHaveLength(1);
  });

  it('writes a report for no runs and for a model with no drafts', async () => {
    const { files, write } = capture();
    await writeReport({ runs: [], out: OUT, write });
    expect(files.get(`${OUT}/ai-bench.md`)).toContain('No runs');
    const empty = capture();
    await writeReport({
      runs: [run(null, [{ tag: 'e:1b', sizeBytes: null, drafts: [] }])],
      out: OUT,
      write: empty.write,
    });
    const md = empty.files.get(`${OUT}/ai-bench.md`) ?? '';
    expect(md).toContain('| e:1b | — | 0 | 0 of 0 | 0 | — | — | — | — |');
    expect(md).toContain('no label');
  });
});

describe('skipped and failed samples', () => {
  const model: ModelRun = {
    tag: 'alpha:4b',
    sizeBytes: 1_000_000_000,
    drafts: [
      drafted('AC.L2-3.1.1', 10),
      { requirementId: 'PE.L2-3.10.1', kind: 'skipped', reason: 'nothing-to-say' },
      {
        requirementId: 'SI.L2-3.14.1',
        kind: 'failed',
        error: 'timed_out',
        message: 'The model took longer than 600 s and was stopped',
        seconds: 600,
      },
    ],
  };

  it('keeps skipped and failed out of medians and passes, and counts a failure', () => {
    const s = summarizeModel(model);
    expect(s).toMatchObject({
      drafts: 1,
      passes: 1,
      skipped: 1,
      failed: 1,
      medianSeconds: 10,
      maxSeconds: 10,
      allUnderBar: false,
    });
  });

  it('lists the skipped sample as nothing to say yet and the failure with its message', async () => {
    const { files, write } = capture();
    await writeReport({ runs: [run('x', [model])], out: OUT, write });
    const md = files.get(`${OUT}/ai-bench.md`) ?? '';
    expect(md).toContain('| alpha:4b | PE.L2-3.10.1 | skipped: nothing to say yet |');
    expect(md).toContain(
      '| alpha:4b | SI.L2-3.14.1 | failed: The model took longer than 600 s and was stopped |',
    );
    expect(md).toContain('| alpha:4b | 1.0 GB | 1 | 1 of 1 | 1 | 10.0 | 10.0 | no | 20.0 |');
    const html = files.get(`${OUT}/ai-bench.html`) ?? '';
    expect(html).toContain('nothing to say yet');
    expect(html).toContain('The model took longer than 600 s and was stopped');
    expect(files.has(`${OUT}/drafts/alpha_4b/PE.L2-3.10.1.txt`)).toBe(false);
    expect(files.has(`${OUT}/drafts/alpha_4b/SI.L2-3.14.1.txt`)).toBe(false);
  });

  it('a pipe or a line break in a message cannot split a table row', async () => {
    const odd: ModelRun = {
      tag: 'p:1b',
      sizeBytes: null,
      drafts: [
        { requirementId: 'R1', kind: 'failed', error: 'other', message: 'a | b\nc', seconds: 1 },
      ],
    };
    const { files, write } = capture();
    await writeReport({ runs: [run(null, [odd])], out: OUT, write });
    const md = files.get(`${OUT}/ai-bench.md`) ?? '';
    expect(md).toContain('| p:1b | R1 | failed: a \\| b c |');
  });
});

describe('the ratings sheet', () => {
  it('has one row per drafted sample in model-then-requirement order, with an empty rating cell', async () => {
    const a: ModelRun = {
      tag: 'a:1b',
      sizeBytes: null,
      drafts: [
        drafted('R2', 3, { rubric: rubric({ score: 3, pass: false }) }),
        { requirementId: 'R3', kind: 'skipped', reason: 'nothing-to-say' },
        {
          requirementId: 'R4',
          kind: 'failed',
          error: 'not_running',
          message: 'No Ollama',
          seconds: 0,
        },
        drafted('R1', 2.4),
      ],
    };
    const b: ModelRun = { tag: 'b:2b', sizeBytes: null, drafts: [drafted('R1', 7)] };
    const { files, write } = capture();
    await writeReport({ runs: [run(null, [a, b])], out: OUT, write });
    const lines = (files.get(`${OUT}/ratings.md`) ?? '').split('\n');
    const rows = lines.filter((l) => l.startsWith('| a:1b') || l.startsWith('| b:2b'));
    expect(lines.find((l) => l.startsWith('| Model'))).toBe(
      '| Model | Arm | Requirement | Rubric score | Seconds | Your rating (usable / needs edits / wrong) |',
    );
    expect(rows).toEqual([
      '| a:1b | ssp-draft-1 | R2 | 3 of 7 | 3.0 |  |',
      '| a:1b | ssp-draft-1 | R3 | skipped | — | skipped: nothing to say yet |',
      '| a:1b | ssp-draft-1 | R4 | failed | 0.0 | failed: No Ollama |',
      '| a:1b | ssp-draft-1 | R1 | 7 of 7 | 2.4 |  |',
      '| b:2b | ssp-draft-1 | R1 | 7 of 7 | 7.0 |  |',
    ]);
  });

  it('names the machine in the model cell only when there are several runs', async () => {
    const m = (): ModelRun => ({ tag: 'a:1b', sizeBytes: null, drafts: [drafted('R1', 1)] });
    const { files, write } = capture();
    await writeReport({
      runs: [run('GPU box', [m()]), run('CPU only', [m()], 'Other CPU')],
      out: OUT,
      write,
    });
    const sheet = files.get(`${OUT}/ratings.md`) ?? '';
    expect(sheet).toContain('| a:1b (GPU box) | ssp-draft-1 | R1 |');
    expect(sheet).toContain('| a:1b (CPU only) | ssp-draft-1 | R1 |');
  });
});

describe('seven checks, and older runs with fewer', () => {
  // A run on this rubric, one read back from a results.json written before the copy check (six
  // checks, no words, no prompt tokens) and one from before the status check (five). Different
  // machines, so every section shows.
  const current = run('New box', [
    {
      tag: 'new:1b',
      sizeBytes: null,
      drafts: [
        drafted('R1', 2, {
          words: 41,
          promptTokens: 610,
          rubric: rubric({
            matches_statuses: { ok: false, detail: '[b] "not in place"' },
            no_copied_help: {
              ok: false,
              detail: '"limit system access to the people who need it"',
            },
            score: 5,
            pass: false,
          }),
        }),
        // Ollama didn't say how many tokens the prompt took: a dash, and out of the median.
        drafted('R2', 3, { words: 60, promptTokens: null }),
      ],
    },
  ]);
  const beforeCopy = JSON.parse(
    JSON.stringify(
      run(
        'Six box',
        [
          {
            tag: 'six:1b',
            sizeBytes: null,
            drafts: [
              olderDrafted('R1', 4, { rubric: sixCheckRubric() }),
              olderDrafted('R2', 5, {
                rubric: sixCheckRubric({
                  no_markup: { ok: false, detail: '**' },
                  score: 5,
                  pass: false,
                }),
              }),
            ],
          },
        ],
        'Six CPU',
      ),
    ),
  ) as BenchRun;
  const older = JSON.parse(
    JSON.stringify(
      run(
        'Old box',
        [
          {
            tag: 'old:1b',
            sizeBytes: null,
            drafts: [
              olderDrafted('R1', 4, { rubric: olderRubric() }),
              olderDrafted('R2', 5, {
                rubric: olderRubric({
                  no_markup: { ok: false, detail: '**' },
                  score: 4,
                  pass: false,
                }),
              }),
              olderDrafted('R3', 6, { rubric: olderRubric() }),
            ],
          },
        ],
        'Old CPU',
      ),
    ),
  ) as BenchRun;

  it('shows each check, the words and the prompt tokens, and a dash where an older run lacks one', async () => {
    const { files, write } = capture();
    await writeReport({ runs: [current, beforeCopy, older], out: OUT, write });
    const md = files.get(`${OUT}/ai-bench.md`) ?? '';
    expect(md).toContain(
      '| Model | Requirement | Seconds | Tokens/s | Score | Present tense | Objectives addressed | No invented names | Under 300 words | No markup | Matches statuses | No copied help | Words | Prompt tokens |',
    );
    expect(md).toContain(
      '| new:1b | R1 | 2.0 | 20.0 | 5 | pass | pass | pass | pass | pass | fail: [b] "not in place" | fail: "limit system access to the people who need it" | 41 | 610 |',
    );
    expect(md).toContain(
      '| new:1b | R2 | 3.0 | 20.0 | 7 | pass | pass | pass | pass | pass | pass | pass | 60 | — |',
    );
    expect(md).toContain(
      '| six:1b | R1 | 4.0 | 20.0 | 6 | pass | pass | pass | pass | pass | pass | — | — | — |',
    );
    expect(md).toContain(
      '| six:1b | R2 | 5.0 | 20.0 | 5 | pass | pass | pass | pass | fail: ** | pass | — | — | — |',
    );
    expect(md).toContain(
      '| old:1b | R1 | 4.0 | 20.0 | 5 | pass | pass | pass | pass | pass | — | — | — | — |',
    );
    expect(md).toContain(
      '| old:1b | R2 | 5.0 | 20.0 | 4 | pass | pass | pass | pass | fail: ** | — | — | — | — |',
    );

    // Passes: each run's stored pass, out of the checks it had.
    expect(md).toContain('| new:1b | — | 2 | 1 of 2 |');
    expect(md).toContain('| six:1b | — | 2 | 1 of 2 |');
    expect(md).toContain('| old:1b | — | 3 | 2 of 3 |');
    expect(summarizeModel(older.models[0] as ModelRun).passes).toBe(2);

    const html = files.get(`${OUT}/ai-bench.html`) ?? '';
    expect(html).toContain('<th>Matches statuses</th>');
    expect(html).toContain('<th>No copied help</th><th>Words</th><th>Prompt tokens</th>');
    expect(html).toContain('<td>fail: [b] &quot;not in place&quot;</td>');
    expect(html).toContain('<td>fail: **</td><td>—</td><td>—</td><td>—</td><td>—</td></tr>');

    // The ratings sheet scores each draft out of the checks it had.
    const sheet = files.get(`${OUT}/ratings.md`) ?? '';
    expect(sheet).toContain('| new:1b (New box) | ssp-draft-1 | R1 | 5 of 7 | 2.0 |  |');
    expect(sheet).toContain('| six:1b (Six box) | ssp-draft-1 | R2 | 5 of 6 | 5.0 |  |');
    expect(sheet).toContain('| old:1b (Old box) | ssp-draft-1 | R1 | 5 of 5 | 4.0 |  |');
    expect(sheet).toContain('| old:1b (Old box) | ssp-draft-1 | R2 | 4 of 5 | 5.0 |  |');

    // The limits name what the checks read, what they can't, and the older runs' dashes.
    const limits = md.slice(md.indexOf('## Limits'));
    expect(limits).toContain('a Not Assessed one written as "not in place"');
    expect(limits).toContain('"not currently identified", is not caught');
    expect(limits).toContain('A run made before the status check shows —');
    expect(limits).toContain('8 plain words in a row');
    expect(limits).toContain('before the copy check, or before words and prompt tokens');
    expect(limits).toContain('The first draft of each model includes loading it');
  });

  it('keeps a missing or null words and prompt tokens out of the medians', () => {
    const mixed: ModelRun = {
      tag: 'm:1b',
      sizeBytes: null,
      drafts: [
        drafted('R1', 1, { words: 10, promptTokens: 400 }),
        drafted('R2', 1, { words: 20, promptTokens: null }),
        olderDrafted('R3', 1),
        drafted('R4', 1, { words: 0, promptTokens: 600 }),
      ],
    };
    // Words 10, 20, 0 → 10; tokens 400, 600 → 500. Read as zero, the missing ones would move both.
    expect(summarizeModel(mixed)).toMatchObject({ medianWords: 10, medianPromptTokens: 500 });
    const none: ModelRun = {
      tag: 'o:1b',
      sizeBytes: null,
      drafts: [olderDrafted('R1', 1, { rubric: olderRubric() })],
    };
    expect(summarizeModel(none)).toMatchObject({
      medianWords: null,
      medianPromptTokens: null,
      copyFails: null,
    });
    // The copy-check count reads only drafts scored on it.
    const copy: ModelRun = {
      tag: 'c:1b',
      sizeBytes: null,
      drafts: [
        drafted('R1', 1, { rubric: rubric({ no_copied_help: { ok: false, detail: '"x"' } }) }),
        drafted('R2', 1),
        olderDrafted('R3', 1, { rubric: olderRubric() }),
      ],
    };
    expect(summarizeModel(copy).copyFails).toBe(1);
  });
});

describe('compares prompt arms per model', () => {
  const ARMS = ['ssp-draft-2', 'ssp-draft-3-asks', 'ssp-draft-3-asks-mistakes'];
  const copied = rubric({ no_copied_help: { ok: false, detail: '"x"' }, score: 6, pass: false });
  /** One arm's run on the GPU box: two models, the mistakes arm with longer prompts and a copy. */
  const armRun = (arm: string, i: number): BenchRun =>
    run(
      'GPU box',
      [
        {
          tag: 'alpha:4b',
          sizeBytes: 2_500_000_000,
          drafts: [
            drafted('R1', 100 + i, { words: 40 + i, promptTokens: 600 + 100 * i }),
            drafted('R2', 4, {
              words: 50 + i,
              promptTokens: 700 + 100 * i,
              ...(i === 2 ? { rubric: copied } : {}),
            }),
            { requirementId: 'R3', kind: 'skipped', reason: 'nothing-to-say' },
          ],
        },
        {
          tag: 'beta:3b',
          sizeBytes: null,
          drafts: [
            drafted('R1', 3, { words: 30, promptTokens: null }),
            drafted('R2', 5, { words: 31 }),
          ],
        },
      ],
      undefined,
      arm,
    );
  const runs = ARMS.map(armRun);

  it('a section per arm, and an Arms compared row per model per arm', async () => {
    const { files, write } = capture();
    await writeReport({ runs, out: OUT, write });
    const md = files.get(`${OUT}/ai-bench.md`) ?? '';
    // A section per arm, its title naming the machine and the arm; one machine, so one number.
    for (const arm of ARMS) expect(md).toContain(`## Machine 1: GPU box, prompt ${arm}\n`);
    expect(md).not.toContain('Machine 2');
    // One Arms compared table for the machine, before its arm sections.
    expect(md.match(/Arms compared/g)).toHaveLength(1);
    const table = md.slice(
      md.indexOf('Arms compared'),
      md.indexOf('## Machine 1: GPU box, prompt'),
    );
    expect(table).toContain(
      '| Model | Arm | Drafts | Rubric passes | Copy-check fails | Median words | Median prompt tokens | Median s | Max s | All under 90 s |',
    );
    const rows = table.split('\n').filter((l) => l.startsWith('| alpha') || l.startsWith('| beta'));
    expect(rows).toEqual([
      '| alpha:4b | ssp-draft-2 | 2 | 2 of 2 | 0 | 45 | 650 | 52.0 | 100.0 | no |',
      '| alpha:4b | ssp-draft-3-asks | 2 | 2 of 2 | 0 | 46 | 750 | 52.5 | 101.0 | no |',
      '| alpha:4b | ssp-draft-3-asks-mistakes | 2 | 1 of 2 | 1 | 47 | 850 | 53.0 | 102.0 | no |',
      '| beta:3b | ssp-draft-2 | 2 | 2 of 2 | 0 | 30.5 | 500 | 4.0 | 5.0 | yes |',
      '| beta:3b | ssp-draft-3-asks | 2 | 2 of 2 | 0 | 30.5 | 500 | 4.0 | 5.0 | yes |',
      '| beta:3b | ssp-draft-3-asks-mistakes | 2 | 2 of 2 | 0 | 30.5 | 500 | 4.0 | 5.0 | yes |',
    ]);
    const html = files.get(`${OUT}/ai-bench.html`) ?? '';
    expect(html).toContain('Arms compared');
    expect(html).toContain(
      '<td>alpha:4b</td><td>ssp-draft-3-asks-mistakes</td><td>2</td><td>1 of 2</td><td>1</td>',
    );
    expect(html).toContain('1 machine.');

    // The ratings sheet names the arm on every row, the machine only when there are several.
    const sheet = files.get(`${OUT}/ratings.md`) ?? '';
    expect(sheet).toContain('| Model | Arm | Requirement |');
    for (const arm of ARMS) expect(sheet).toContain(`| alpha:4b | ${arm} | R1 |`);
    expect(sheet).toContain('| alpha:4b | ssp-draft-3-asks-mistakes | R2 | 6 of 7 | 4.0 |  |');
    expect(sheet).not.toContain('(GPU box)');
    // Each arm's drafts are kept apart.
    const drafts = [...files.keys()].filter((p) => p.includes('/drafts/') && p.endsWith('R1.txt'));
    expect(drafts).toHaveLength(2 * 3);
  });

  it('only a machine with several arms gets the table', async () => {
    const { files, write } = capture();
    const cpuOnly = run('CPU only', runs[0]?.models ?? [], 'Other CPU', 'ssp-draft-2');
    await writeReport({ runs: [...runs, cpuOnly], out: OUT, write });
    const md = files.get(`${OUT}/ai-bench.md`) ?? '';
    expect(md.match(/Arms compared/g)).toHaveLength(1);
    expect(md).toContain('## Arms compared on machine 1: GPU box\n');
    expect(md).toContain('## Machine 2: CPU only, prompt ssp-draft-2');
    // Two machines: the ratings sheet names each.
    const sheet = files.get(`${OUT}/ratings.md`) ?? '';
    expect(sheet).toContain('| alpha:4b (GPU box) | ssp-draft-3-asks | R1 |');
    expect(sheet).toContain('| alpha:4b (CPU only) | ssp-draft-2 | R1 |');
  });
});

describe('plain text in, escaped text out', () => {
  const nasty = '<script>alert(1)</script>\n& "quotes" and \'single\' and `tick` ```fence';
  const model: ModelRun = {
    tag: 'we:ird/tag',
    sizeBytes: null,
    drafts: [
      drafted('AC.L2-3.1.1', 2, {
        text: nasty,
        rubric: rubric({ no_markup: { ok: false, detail: '<b, </' }, score: 5, pass: false }),
      }),
    ],
  };

  it('escapes the draft and the details in the page and keeps the text verbatim in drafts/', async () => {
    const { files, write } = capture();
    await writeReport({ runs: [run('<i>lab</i>', [model])], out: OUT, write });
    const html = files.get(`${OUT}/ai-bench.html`) ?? '';
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('&amp; &quot;quotes&quot; and &#39;single&#39;');
    expect(html).toContain('fail: &lt;b, &lt;/');
    expect(html).toContain('&lt;i&gt;lab&lt;/i&gt;');
    expect(html.toLowerCase()).not.toContain('<script');
    expect(html.toLowerCase()).not.toContain('mermaid');
    expect(files.get(`${OUT}/drafts/we_ird_tag/AC.L2-3.1.1.txt`)).toBe(nasty);
    for (const path of files.keys()) expect(path.startsWith(OUT)).toBe(true);
    expect([...files.keys()].sort()).toEqual(
      [
        `${OUT}/ai-bench.html`,
        `${OUT}/ai-bench.md`,
        `${OUT}/drafts/we_ird_tag/AC.L2-3.1.1.txt`,
        `${OUT}/ratings.md`,
      ].sort(),
    );
  });

  it('puts the draft in the markdown inside a fence longer than any backtick run in it', async () => {
    const { files, write } = capture();
    await writeReport({ runs: [run(null, [model])], out: OUT, write });
    const md = files.get(`${OUT}/ai-bench.md`) ?? '';
    expect(md).toContain('````\n' + nasty + '\n````');
  });

  it('keeps a hostile tag or requirement id inside its folder', async () => {
    const evil: ModelRun = {
      tag: '..',
      sizeBytes: null,
      drafts: [drafted('..\\..\\x/../y', 1), drafted('..', 1)],
    };
    const { files, write } = capture();
    await writeReport({ runs: [run(null, [evil])], out: OUT, write });
    for (const path of files.keys()) {
      expect(path.startsWith(`${OUT}/`)).toBe(true);
      expect(path.slice(OUT.length + 1).split('/')).not.toContain('..');
      expect(path.includes('\\')).toBe(false);
    }
  });

  it('keeps drafts of several runs apart, and a trailing slash on out does not double up', async () => {
    const m = (): ModelRun => ({ tag: 'a:1b', sizeBytes: null, drafts: [drafted('R1', 1)] });
    const { files, write } = capture();
    await writeReport({
      runs: [run('one', [m()]), run('two', [m()], 'Other CPU')],
      out: `${OUT}/`,
      write,
    });
    const drafts = [...files.keys()].filter((p) => p.includes('/drafts/'));
    expect(drafts).toHaveLength(2);
    expect(new Set(drafts).size).toBe(2);
    expect([...files.keys()].some((p) => p.includes('//'))).toBe(false);
  });

  it('escapeHtml covers & < > " and the apostrophe', () => {
    expect(escapeHtml(`&<>"'`)).toBe('&amp;&lt;&gt;&quot;&#39;');
    expect(escapeHtml('&amp;')).toBe('&amp;amp;');
  });
});

describe('the numbers', () => {
  it('counts 90 s as under the bar and 90.01 s as over it', () => {
    expect(UNDER_BAR_SECONDS).toBe(90);
    const at = (s: number): ModelRun => ({ tag: 't', sizeBytes: null, drafts: [drafted('R', s)] });
    expect(summarizeModel(at(90)).allUnderBar).toBe(true);
    expect(summarizeModel(at(90.01)).allUnderBar).toBe(false);
    expect(summarizeModel(at(0)).allUnderBar).toBe(true);
  });

  it('takes the median of an even count as the mean of the middle two, and of an odd count the middle', () => {
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([5, 1, 3])).toBe(3);
    expect(median([7])).toBe(7);
    expect(median([])).toBeNull();
  });

  it('shows a null tokens/s as a dash and leaves it out of the median', async () => {
    const model: ModelRun = {
      tag: 'n:1b',
      sizeBytes: null,
      drafts: [
        drafted('R1', 1, { tokensPerSecond: null }),
        drafted('R2', 1, { tokensPerSecond: 10 }),
        drafted('R3', 1, { tokensPerSecond: 30 }),
      ],
    };
    expect(summarizeModel(model).medianTokensPerSecond).toBe(20);
    const { files, write } = capture();
    await writeReport({ runs: [run(null, [model])], out: OUT, write });
    const md = files.get(`${OUT}/ai-bench.md`) ?? '';
    expect(md).toContain('| n:1b | R1 | 1.0 | — | 7 |');
    expect(md).toContain('| n:1b | — | 3 | 3 of 3 | 0 | 1.0 | 1.0 | yes | 20.0 |');
    const allNull: ModelRun = {
      tag: 'z:1b',
      sizeBytes: null,
      drafts: [drafted('R1', 1, { tokensPerSecond: null })],
    };
    expect(summarizeModel(allNull).medianTokensPerSecond).toBeNull();
  });
});
