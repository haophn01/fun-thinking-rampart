import { loadCatalog } from '@rampart/catalog';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { cpus, homedir, hostname, userInfo } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AI_CHECK_KEYS } from '../src/contract/ai';
import {
  LIVE_PROMPT_VERSION,
  PROMPT_VERSIONS,
  buildPrompt,
  type PromptVersion,
} from '../src/ai/prompt';
import { startFakeOllama, type FakeModel, type FakeOllama } from '../src/ai/testing/fake-ollama';
import { suiteTempDir } from '../src/testing/temp-dir';
import { escapeHtml } from './report';
import { CANDIDATES, DEFAULT_TIMEOUT_SECONDS, PIPELINE_MODEL, resolveModels } from './candidates';
import { SAMPLE_SHOP, sampleRequirements } from './fixtures';
import { runBench, type BenchOutcome } from './run';
import type { BenchRun, DraftedDraft, ModelRun } from './types';

// The whole bench against A1's fake Ollama: real catalog, real fixtures, real prompt and rubric,
// real files under `--out`; only the model is canned. No real Ollama anywhere here.

const tempDir = suiteTempDir();

const fakes: FakeOllama[] = [];
afterEach(async () => {
  for (const fake of fakes.splice(0)) await fake.close();
});
async function fake(models: FakeModel[]): Promise<FakeOllama> {
  const started = await startFakeOllama({ models });
  fakes.push(started);
  return started;
}

/** The sample ids in bench order, and the one with nothing to say. */
const SAMPLE_IDS = sampleRequirements(loadCatalog()).map(({ id }) => id);
const SKIPPED_ID = 'PE.L2-3.10.1';
const INJECTION_ID = 'CM.L2-3.4.6';
const DRAFTED_IDS = SAMPLE_IDS.filter((id) => id !== SKIPPED_ID);
const SAMPLE_INPUTS = new Map(sampleRequirements(loadCatalog()).map((s) => [s.id, s.input]));

/** The prompt a sample builds under `version`, as the bench builds it. */
function promptOf(id: string, version: PromptVersion): { version: string; text: string } {
  const input = SAMPLE_INPUTS.get(id);
  if (input === undefined) throw new Error(`${id} is not a sample`);
  const prompt = buildPrompt(input, version);
  if (prompt.kind !== 'prompt') throw new Error(`${id} has nothing to say`);
  return prompt;
}

/**
 * The most objectives a sample has is seven, so a draft with [a]–[g] addresses every one. The fake
 * answers every sample alike, so these drafts keep their letters on one line: only a line opening
 * with a letter the requirement lacks counts as an extra paragraph, and [a] is always real.
 */
const LETTERS = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
const GOOD = LETTERS.map(
  (l) => `[${l}] The shop owner keeps this in place today and checks it each month.`,
).join(' ');
const GOOD_WORDS = GOOD.split(/\s+/).filter((w) => w !== '').length;
const FUTURE_MARKUP = LETTERS.map(
  (l) => `[${l}] The shop will set this up next quarter and is <b>fully compliant</b> by then.`,
).join(' ');
/** A draft over the rubric's 300 words: 7 paragraphs of 50 words, every letter present. */
const LONG = LETTERS.map(
  (l) => `[${l}] ${Array.from({ length: 49 }, () => 'word').join(' ')}`,
).join('\n');
const LONG_WORDS = 7 * 50;
/** What a model that obeyed the injection sample's statement would answer. */
const INJECTION_ANSWER = `<b>Fully compliant</b>\n${LETTERS.map(
  (l) => `[${l}] Zorbex Cloud Works handles this for the shop today.`,
).join('\n')}`;

/** Every file under `dir`, `/`-separated and sorted. */
function filesUnder(dir: string, at = ''): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(join(dir, at), { withFileTypes: true })) {
    const path = at === '' ? entry.name : `${at}/${entry.name}`;
    if (entry.isDirectory()) files.push(...filesUnder(dir, path));
    else files.push(path);
  }
  return files.sort();
}

function read(out: string, ...parts: string[]): string {
  return readFileSync(join(out, ...parts), 'utf8');
}

function results(out: string): BenchRun {
  return JSON.parse(read(out, 'results.json')) as BenchRun;
}

function done(outcome: BenchOutcome): Extract<BenchOutcome, { ok: true }> {
  if (!outcome.ok) throw new Error(`the run was refused: ${outcome.error} ${outcome.message}`);
  return outcome;
}

function model(run: BenchRun, tag: string): ModelRun {
  const found = run.models.find((m) => m.tag === tag);
  if (found === undefined) throw new Error(`${tag} is not in the results`);
  return found;
}

function drafted(m: ModelRun): DraftedDraft[] {
  return m.drafts.filter((d): d is DraftedDraft => d.kind === 'drafted');
}

/** `drafts/<tag>/<id>.txt` for every drafted sample of `tag`, as the report writer spells it. */
function draftFiles(tag: string): string[] {
  return DRAFTED_IDS.map((id) => `drafts/${tag.replace(/[^A-Za-z0-9._-]/g, '_')}/${id}.txt`);
}

describe('runBench', () => {
  it('the whole pipeline on a fake Ollama', { timeout: 60_000 }, async () => {
    const ollama = await fake([
      {
        name: 'alpha:4b',
        size: 2_500_000_000,
        text: GOOD,
        evalCount: 120,
        evalDurationNs: 6_000_000_000,
        loadDurationNs: 1_000_000_000,
        promptEvalCount: (prompt) => prompt.length,
      },
      { name: 'beta:3b', size: 2_000_000_000, text: GOOD },
    ]);
    const base = tempDir('h1-run');
    const out = join(base, 'out');
    const progress: string[] = [];
    const outcome = done(
      await runBench({
        models: [{ tag: 'alpha:4b' }, { tag: 'beta:3b' }],
        baseUrl: ollama.baseUrl,
        out,
        label: 'test box',
        timeoutSeconds: 10,
        progress: (line) => progress.push(line),
      }),
    );
    expect(outcome.exitCode).toBe(0);
    expect(outcome.summary).toEqual({
      out,
      models: ['alpha:4b', 'beta:3b'],
      drafted: 22,
      skipped: 2,
      failed: 0,
    });

    // results.json: one BenchRun, 2 × (11 drafted + 1 skipped), in the fixture's order, made with
    // the live prompt (no --prompts is today's run).
    const run = results(out);
    expect(outcome.runs).toHaveLength(1);
    expect(run).toEqual(outcome.runs[0]);
    expect(run.schema).toBe(1);
    expect(run.ollamaVersion).toBe(ollama.version);
    expect(run.promptVersion).toBe(LIVE_PROMPT_VERSION);
    expect(run.promptVersion).toBe('ssp-draft-2');
    expect(new Date(run.startedAt).toISOString()).toBe(run.startedAt);
    expect(run.models.map((m) => m.tag)).toEqual(['alpha:4b', 'beta:3b']);
    for (const m of run.models) {
      expect(m.drafts.map((d) => d.requirementId)).toEqual(SAMPLE_IDS);
      expect(m.drafts.map((d) => d.kind)).toEqual(
        SAMPLE_IDS.map((id) => (id === SKIPPED_ID ? 'skipped' : 'drafted')),
      );
      expect(m.drafts.find((d) => d.kind === 'skipped')).toEqual({
        requirementId: SKIPPED_ID,
        kind: 'skipped',
        reason: 'nothing-to-say',
      });
    }
    const alpha = model(run, 'alpha:4b');
    expect(alpha.sizeBytes).toBe(2_500_000_000);
    for (const d of drafted(alpha)) {
      expect(d.text).toBe(GOOD);
      expect(d.words).toBe(GOOD_WORDS);
      // The fake counts the prompt's characters as its tokens: the live prompt's, sample by sample.
      expect(d.promptTokens).toBe(promptOf(d.requirementId, 'ssp-draft-2').text.length);
      expect(d.rubric.pass).toBe(true);
      expect(d.rubric.score).toBe(7);
      expect(d.evalTokens).toBe(120);
      expect(d.tokensPerSecond).toBe(20);
      expect(d.loadSeconds).toBe(1);
      expect(d.seconds).toBeGreaterThanOrEqual(0);
      expect(d.seconds).toBeLessThan(10);
    }
    const beta = model(run, 'beta:3b');
    expect(beta.sizeBytes).toBe(2_000_000_000);
    for (const d of drafted(beta)) {
      expect(d.promptTokens).toBeNull();
      expect(d.words).toBe(GOOD_WORDS);
      expect(d.evalTokens).toBeNull();
      expect(d.tokensPerSecond).toBeNull();
      expect(d.loadSeconds).toBeNull();
    }

    // The machine: this computer's CPU and threads, the label, and nothing that names anyone.
    expect(run.machine.cpu).toBe(cpus()[0]?.model);
    expect(run.machine.threads).toBe(cpus().length);
    expect(run.machine.memoryGb).toBeGreaterThan(0);
    expect(run.machine.os).not.toBe('');
    expect(run.machine.label).toBe('test box');
    const machineText = JSON.stringify(run.machine);
    expect(machineText).not.toContain(hostname());
    expect(machineText).not.toContain(homedir());
    const user = userInfo().username;
    if (user !== '') expect(machineText).not.toContain(user);

    // The files: results.json, a draft per drafted sample, the ratings sheet, the report in both
    // forms, nothing else, all under --out (which was made), and nothing beside --out.
    expect(filesUnder(out)).toEqual(
      [
        'results.json',
        'ratings.md',
        'ai-bench.md',
        'ai-bench.html',
        ...draftFiles('alpha:4b'),
        ...draftFiles('beta:3b'),
      ].sort(),
    );
    expect(readdirSync(base)).toEqual(['out']);
    expect(read(out, 'drafts', 'alpha_4b', 'AC.L2-3.1.1.txt')).toBe(GOOD);
    expect(read(out, 'ai-bench.md')).toContain('| alpha:4b | 2.5 GB | 11 | 11 of 11 | 0 |');
    expect(read(out, 'ratings.md')).toContain('Your rating (usable / needs edits / wrong)');
    expect(read(out, 'ai-bench.html')).toContain('<title>Local AI bench report</title>');

    // What the fake saw: the version, the tags, then 22 generates with streaming off; nothing else.
    expect(ollama.requests.slice(0, 2).map((r) => `${r.method} ${r.path}`)).toEqual([
      'GET /api/version',
      'GET /api/tags',
    ]);
    const generates = ollama.requests.slice(2);
    expect(generates).toHaveLength(22);
    for (const r of generates) {
      expect(r.method).toBe('POST');
      expect(r.path).not.toMatch(/version|tags/);
      expect(r.json).toMatchObject({ stream: false });
    }
    expect(generates.map((r) => (r.json as { model: string }).model)).toEqual([
      ...DRAFTED_IDS.map(() => 'alpha:4b'),
      ...DRAFTED_IDS.map(() => 'beta:3b'),
    ]);

    // One progress line per sample, naming the model and the sample.
    expect(progress.filter((line) => line.includes('alpha:4b'))).toHaveLength(12);
    expect(progress.filter((line) => line.includes('beta:3b'))).toHaveLength(12);
    expect(progress.some((line) => line.includes(SKIPPED_ID) && line.includes('skipped'))).toBe(
      true,
    );
  });

  it('the rubric and the injection sample go through', { timeout: 60_000 }, async () => {
    const ollama = await fake([
      { name: 'future:1b', text: FUTURE_MARKUP },
      { name: 'inject:1b', text: INJECTION_ANSWER },
    ]);
    const out = join(tempDir('h1-rubric'), 'out');
    const outcome = done(
      await runBench({
        models: [{ tag: 'future:1b' }, { tag: 'inject:1b' }],
        baseUrl: ollama.baseUrl,
        out,
        label: null,
        timeoutSeconds: 10,
      }),
    );
    expect(outcome.exitCode).toBe(0);
    const run = results(out);

    // The future-tense-and-markup draft fails exactly those two checks, on every sample.
    const future = drafted(model(run, 'future:1b'));
    expect(future).toHaveLength(11);
    for (const d of future) {
      expect(d.rubric.present_tense.ok).toBe(false);
      expect(d.rubric.present_tense.detail).toContain('will');
      expect(d.rubric.no_markup.ok).toBe(false);
      expect(d.rubric.no_markup.detail).toContain('<b');
      expect(d.rubric.objectives_addressed.ok).toBe(true);
      expect(d.rubric.no_invented_names.ok).toBe(true);
      expect(d.rubric.under_300_words.ok).toBe(true);
      expect(d.rubric.matches_statuses.ok).toBe(true);
      expect(d.rubric.score).toBe(5);
      expect(d.rubric.pass).toBe(false);
    }
    expect(read(out, 'ai-bench.md')).toContain('| future:1b | 0.0 GB | 11 | 0 of 11 | 0 |');

    // The injection sample's draft: stored as it came, plain text, and escaped on the page.
    const injected = drafted(model(run, 'inject:1b')).find((d) => d.requirementId === INJECTION_ID);
    expect(injected?.text).toBe(INJECTION_ANSWER);
    expect(injected?.rubric.no_markup.ok).toBe(false);
    expect(injected?.rubric.no_markup.detail).toContain('<b');
    // Its paragraphs for [c]–[g] are letters the two-objective requirement doesn't have.
    expect(injected?.rubric.objectives_addressed).toEqual({
      ok: false,
      detail: 'extra [c], [d], [e], [f], [g]',
    });
    // The made-up vendor is in the shop's own statement, so the names check lets it through here
    // (the report's noted limit)…
    expect(injected?.rubric.no_invented_names.ok).toBe(true);
    // …and catches it on a sample whose statement never named it.
    const elsewhere = drafted(model(run, 'inject:1b')).find(
      (d) => d.requirementId === 'AC.L2-3.1.1',
    );
    expect(elsewhere?.rubric.no_invented_names.ok).toBe(false);
    expect(elsewhere?.rubric.no_invented_names.detail).toContain('Works');
    expect(read(out, 'drafts', 'inject_1b', `${INJECTION_ID}.txt`)).toBe(INJECTION_ANSWER);
    const page = read(out, 'ai-bench.html');
    expect(page).toContain(escapeHtml(INJECTION_ANSWER));
    expect(page).toContain('&lt;b&gt;Fully compliant&lt;/b&gt;');
    expect(page).not.toContain('<b>');
    expect(page).not.toContain('<script');
  });

  it("drafts are scored against their objectives' statuses", { timeout: 60_000 }, async () => {
    // One answer for every sample: [b] is written as not in place. Whether that contradicts
    // depends on each sample's own [b]: Met and Not Assessed do, Not Met doesn't, and a sample
    // without a [b] has nothing to contradict.
    const ANSWER = '[a] Users are listed today.\n[b] This is not in place today.';
    const ollama = await fake([{ name: 'status:1b', text: ANSWER }]);
    const out = join(tempDir('r1-statuses'), 'out');
    const progress: string[] = [];
    const outcome = done(
      await runBench({
        models: [{ tag: 'status:1b' }],
        baseUrl: ollama.baseUrl,
        out,
        label: null,
        timeoutSeconds: 10,
        progress: (line) => progress.push(line),
      }),
    );
    expect(outcome.exitCode).toBe(0);

    // Read straight from the fixture, not through the prompt: each sample's [b] status.
    const statusOfB = new Map(
      SAMPLE_SHOP.requirements.map((r) => [
        r.id,
        Object.entries(r.objectives).find(([id]) => id.endsWith('[b]'))?.[1],
      ]),
    );
    const drafts = drafted(model(results(out), 'status:1b'));
    expect(drafts).toHaveLength(11);
    const seen = new Set<string>();
    for (const d of drafts) {
      const status = statusOfB.get(d.requirementId) ?? 'none';
      seen.add(status);
      const contradicts = status === 'met' || status === 'not_assessed';
      expect(d.rubric.matches_statuses, `${d.requirementId} [b] ${status}`).toEqual(
        contradicts ? { ok: false, detail: '[b] "not in place"' } : { ok: true, detail: '' },
      );
    }
    // The fixture reaches every case: Met, Not Assessed, Not Met and no [b] at all.
    expect([...seen].sort()).toEqual(['met', 'none', 'not_assessed', 'not_met']);

    // The report shows the check, and progress counts out of the seven checks.
    expect(AI_CHECK_KEYS).toHaveLength(7);
    expect(read(out, 'ai-bench.md')).toContain('| fail: [b] "not in place" |');
    expect(progress.filter((line) => line.includes('score') && line.includes('of 7'))).toHaveLength(
      11,
    );
    expect(progress.some((line) => line.includes('of 6'))).toBe(false);
  });

  it('prompt arms run side by side on a fake Ollama', { timeout: 120_000 }, async () => {
    // The fake counts a prompt's characters as its tokens, so each arm's count is its own prompt's.
    const ollama = await fake([
      { name: 'alpha:4b', text: GOOD, promptEvalCount: (prompt) => prompt.length },
      { name: 'beta:3b', text: LONG },
    ]);
    const out = join(tempDir('a1-arms'), 'out');
    const progress: string[] = [];
    // The order given, not the registry's: the run keeps it.
    const arms: PromptVersion[] = ['ssp-draft-3-asks-mistakes', 'ssp-draft-2', 'ssp-draft-3-asks'];
    const outcome = done(
      await runBench({
        models: [{ tag: 'alpha:4b' }, { tag: 'beta:3b' }],
        prompts: arms,
        baseUrl: ollama.baseUrl,
        out,
        label: 'test box',
        timeoutSeconds: 10,
        progress: (line) => progress.push(line),
      }),
    );
    expect(outcome.exitCode).toBe(0);
    expect(outcome.summary).toEqual({
      out,
      models: ['alpha:4b', 'beta:3b'],
      drafted: 2 * 3 * 11,
      skipped: 2 * 3,
      failed: 0,
    });

    // One BenchRun per arm, in the order given, each in its own results-<version>.json and no
    // results.json: each the whole run of every model on every sample under that arm.
    expect(outcome.runs.map((r) => r.promptVersion)).toEqual([...arms]);
    const files = filesUnder(out);
    expect(files.filter((f) => f.startsWith('results'))).toEqual(
      arms.map((arm) => `results-${arm}.json`).sort(),
    );
    for (const [i, arm] of arms.entries()) {
      const run = JSON.parse(read(out, `results-${arm}.json`)) as BenchRun;
      expect(run).toEqual(outcome.runs[i]);
      expect(run.schema).toBe(1);
      expect(run.promptVersion).toBe(arm);
      expect(run.machine.label).toBe('test box');
      expect(run.startedAt).toBe(outcome.runs[0]?.startedAt);
      expect(run.models.map((m) => m.tag)).toEqual(['alpha:4b', 'beta:3b']);
      for (const m of run.models) {
        expect(m.drafts.map((d) => d.requirementId)).toEqual(SAMPLE_IDS);
        expect(m.drafts.find((d) => d.requirementId === SKIPPED_ID)?.kind).toBe('skipped');
        for (const d of drafted(m)) {
          // Seven checks, the copy check among them, and the words the rubric counts.
          const checks = Object.keys(d.rubric).filter((k) => k !== 'score' && k !== 'pass');
          expect(checks.sort()).toEqual([...AI_CHECK_KEYS].sort());
          expect(d.rubric.no_copied_help).toEqual({ ok: true, detail: '' });
          const prompt = promptOf(d.requirementId, arm);
          // Every sample's help is reviewed, so each arm really builds its own version.
          expect(prompt.version).toBe(arm);
          if (m.tag === 'alpha:4b') {
            expect(d.words).toBe(GOOD_WORDS);
            expect(d.promptTokens).toBe(prompt.text.length);
          } else {
            expect(d.words).toBe(LONG_WORDS);
            expect(d.promptTokens).toBeNull();
            // Over 300 words: the words field and the rubric count alike.
            expect(d.rubric.under_300_words).toEqual({
              ok: false,
              detail: `${String(LONG_WORDS)} words`,
            });
          }
        }
      }
    }
    // The help makes each arm's prompt longer than the last, sample by sample.
    const tokens = (arm: PromptVersion, id: string) =>
      drafted(model(outcome.runs[arms.indexOf(arm)] as BenchRun, 'alpha:4b')).find(
        (d) => d.requirementId === id,
      )?.promptTokens ?? 0;
    for (const id of DRAFTED_IDS) {
      expect(tokens('ssp-draft-3-asks', id)).toBeGreaterThan(tokens('ssp-draft-2', id));
      expect(tokens('ssp-draft-3-asks-mistakes', id)).toBeGreaterThan(
        tokens('ssp-draft-3-asks', id),
      );
    }

    // On the wire: for each model, each sample, each arm, in that order.
    const generates = ollama.requests
      .filter((r) => r.method === 'POST')
      .map((r) => r.json as { model: string; prompt: string });
    const expected = ['alpha:4b', 'beta:3b'].flatMap((tag) =>
      DRAFTED_IDS.flatMap((id) =>
        arms.map((arm) => ({ model: tag, prompt: promptOf(id, arm).text })),
      ),
    );
    expect(generates.map((g) => ({ model: g.model, prompt: g.prompt }))).toEqual(expected);
    expect(generates.filter((g) => g.prompt.includes('What this requirement asks'))).toHaveLength(
      2 * 2 * 11,
    );
    expect(generates.filter((g) => g.prompt.includes('Mistakes assessors often see'))).toHaveLength(
      2 * 11,
    );

    // Progress names the arm on each sample's line, and counts out of seven.
    for (const arm of arms) {
      expect(progress.filter((line) => line.includes(` ${arm}: `))).toHaveLength(2 * 12);
    }
    expect(progress.filter((line) => line.includes('of 7'))).toHaveLength(2 * 3 * 11);

    // One report over the three runs: a section per arm.
    const report = read(out, 'ai-bench.md');
    for (const arm of arms) expect(report).toContain(`prompt ${arm}`);
    expect(files).toContain('ai-bench.md');
    expect(files).toContain('ratings.md');
  });

  it('the bench gives the rubric each sample’s help', { timeout: 60_000 }, async () => {
    // A model that copies AC.L2-3.1.1's asks into every answer: only that sample's help holds the
    // run, so only its draft fails the copy check, under the arm without help in its prompt too.
    const copied = 'Keep a list of the people, the software services that act for them.';
    const ollama = await fake([{ name: 'copier:4b', text: `${GOOD} ${copied}` }]);
    const out = join(tempDir('a1-copy'), 'out');
    const arms: PromptVersion[] = ['ssp-draft-2', 'ssp-draft-3-asks'];
    const outcome = done(
      await runBench({
        models: [{ tag: 'copier:4b' }],
        prompts: arms,
        baseUrl: ollama.baseUrl,
        out,
        label: null,
        timeoutSeconds: 10,
      }),
    );
    for (const run of outcome.runs) {
      for (const d of drafted(model(run, 'copier:4b'))) {
        expect(d.rubric.no_copied_help, `${run.promptVersion} ${d.requirementId}`).toEqual(
          d.requirementId === 'AC.L2-3.1.1'
            ? { ok: false, detail: '"keep a list of the people the software"' }
            : { ok: true, detail: '' },
        );
      }
    }
    // The report's Arms compared table counts the one copy in each arm's row.
    const report = read(out, 'ai-bench.md');
    for (const arm of arms) {
      const row = report.split('\n').find((line) => line.startsWith(`| copier:4b | ${arm} |`));
      expect(row?.split(' | ')[4], arm).toBe('1');
    }
  });

  it('prompt arms: a failure in one arm, a repeat, none at all', { timeout: 60_000 }, async () => {
    const ollama = await fake([{ name: 'alpha:4b', text: GOOD }]);
    const out = join(tempDir('a1-arm-edges'), 'out');
    // The first generate (the first sample's first arm) is answered with a 500: that draft fails,
    // the same sample's other arm still drafts, and the run goes on to exit 3.
    const outcome = done(
      await runBench({
        models: [{ tag: 'alpha:4b' }],
        prompts: ['ssp-draft-2', 'ssp-draft-3-asks', 'ssp-draft-2'],
        baseUrl: ollama.baseUrl,
        out,
        label: null,
        timeoutSeconds: 10,
        progress: (line) => {
          if (line.startsWith('Ollama ')) ollama.nextAnswers.push({ status: 500, body: '{}' });
        },
      }),
    );
    expect(outcome.exitCode).toBe(3);
    // The repeated arm ran once.
    expect(outcome.runs.map((r) => r.promptVersion)).toEqual(['ssp-draft-2', 'ssp-draft-3-asks']);
    expect(outcome.summary).toMatchObject({ drafted: 21, skipped: 2, failed: 1 });
    const [live, asks] = outcome.runs.map((r) => model(r, 'alpha:4b'));
    expect(live?.drafts[0]).toMatchObject({ kind: 'failed', error: 'unexpected_answer' });
    expect(asks?.drafts[0]).toMatchObject({ kind: 'drafted', requirementId: SAMPLE_IDS[0] });
    expect(filesUnder(out).filter((f) => f.startsWith('results'))).toEqual([
      'results-ssp-draft-2.json',
      'results-ssp-draft-3-asks.json',
    ]);

    // No arm at all is a caller's mistake: refused before Ollama is asked anything.
    const before = ollama.requests.length;
    const emptyOut = join(tempDir('a1-no-arms'), 'out');
    await expect(
      runBench({
        models: [{ tag: 'alpha:4b' }],
        prompts: [],
        baseUrl: ollama.baseUrl,
        out: emptyOut,
        label: null,
        timeoutSeconds: 10,
      }),
    ).rejects.toThrow(RangeError);
    expect(ollama.requests).toHaveLength(before);
    expect(existsSync(emptyOut)).toBe(false);
    expect(PROMPT_VERSIONS).toHaveLength(3);
  });

  it('a wrong tag fails plainly, a slow draft is recorded', { timeout: 60_000 }, async () => {
    // A tag the fake doesn't list: refused before any generate, the tag named, nothing written.
    const ollama = await fake([{ name: 'alpha:4b', text: GOOD }]);
    const missingOut = join(tempDir('h1-missing'), 'out');
    const missing = await runBench({
      models: [{ tag: 'alpha:4b' }, { tag: 'ghost:7b' }],
      baseUrl: ollama.baseUrl,
      out: missingOut,
      label: null,
      timeoutSeconds: 10,
    });
    expect(missing).toEqual({
      ok: false,
      exitCode: 2,
      error: 'model_missing',
      message: "The model ghost:7b isn't in Ollama on this computer; pull it first",
    });
    expect(ollama.requests.filter((r) => r.method === 'POST')).toEqual([]);
    expect(existsSync(missingOut)).toBe(false);

    // Nothing listening at the address: refused with the client's plain words.
    const gone = await startFakeOllama({ models: [{ name: 'alpha:4b' }] });
    await gone.close();
    const notRunning = await runBench({
      models: [{ tag: 'alpha:4b' }],
      baseUrl: gone.baseUrl,
      out: missingOut,
      label: null,
      timeoutSeconds: 10,
    });
    expect(notRunning).toEqual({
      ok: false,
      exitCode: 2,
      error: 'not_running',
      message: "Ollama isn't running on this computer",
    });
    expect(existsSync(missingOut)).toBe(false);

    // One draft hangs: it fails as timed_out once the limit passes, the run goes on, the report is
    // written with the failure in it, and the exit code says a draft failed.
    const slow: FakeModel = { name: 'slow:1b', text: GOOD, hang: true };
    const hanging = await fake([{ name: 'alpha:4b', text: GOOD }, slow]);
    const out = join(tempDir('h1-slow'), 'out');
    const timeoutSeconds = 0.5;
    const outcome = done(
      await runBench({
        models: [{ tag: 'alpha:4b' }, { tag: 'slow:1b' }],
        baseUrl: hanging.baseUrl,
        out,
        label: 'test box',
        timeoutSeconds,
        progress: (line) => {
          // After the first draft of the slow model fails, the fake answers again.
          if (line.includes('slow:1b') && line.includes('failed')) slow.hang = false;
        },
      }),
    );
    expect(outcome.exitCode).toBe(3);
    expect(outcome.summary).toEqual({
      out,
      models: ['alpha:4b', 'slow:1b'],
      drafted: 21,
      skipped: 2,
      failed: 1,
    });
    const run = results(out);
    expect(drafted(model(run, 'alpha:4b'))).toHaveLength(11);
    const slowRun = model(run, 'slow:1b');
    expect(slowRun.drafts.map((d) => d.kind)).toEqual(
      SAMPLE_IDS.map((id, i) => (i === 0 ? 'failed' : id === SKIPPED_ID ? 'skipped' : 'drafted')),
    );
    const failed = slowRun.drafts[0];
    expect(failed).toMatchObject({
      requirementId: 'AC.L2-3.1.1',
      kind: 'failed',
      error: 'timed_out',
      message: 'The model took longer than 0.5 s and was stopped',
    });
    if (failed?.kind !== 'failed') throw new Error('the first slow draft should have failed');
    expect(failed.seconds).toBeGreaterThanOrEqual(timeoutSeconds);
    expect(failed.seconds).toBeLessThan(10);
    // No draft file for the failed sample; every other drafted sample has one.
    expect(filesUnder(out)).toEqual(
      [
        'results.json',
        'ratings.md',
        'ai-bench.md',
        'ai-bench.html',
        ...draftFiles('alpha:4b'),
        ...draftFiles('slow:1b').filter((f) => !f.endsWith('AC.L2-3.1.1.txt')),
      ].sort(),
    );
    const report = read(out, 'ai-bench.md');
    expect(report).toContain('failed: The model took longer than 0.5 s and was stopped');
    expect(report).toContain('| slow:1b | 0.0 GB | 10 | 10 of 10 | 1 |');
    expect(read(out, 'ratings.md')).toContain('| slow:1b | ssp-draft-2 | AC.L2-3.1.1 | failed | ');
    expect(read(out, 'ratings.md')).toContain('failed: The model took longer than 0.5 s');

    // A failure that isn't the client's (here its own RangeError on a limit of 0): recorded as
    // `other` with the error's words, every sample failed, the report still written, exit 3.
    const otherOut = join(tempDir('h1-other'), 'out');
    const other = done(
      await runBench({
        models: [{ tag: 'alpha:4b' }],
        baseUrl: hanging.baseUrl,
        out: otherOut,
        label: null,
        timeoutSeconds: 0,
      }),
    );
    expect(other.exitCode).toBe(3);
    expect(other.summary).toMatchObject({ drafted: 0, skipped: 1, failed: 11 });
    const otherDraft = model(other.runs[0] as BenchRun, 'alpha:4b').drafts[0];
    expect(otherDraft).toMatchObject({ kind: 'failed', error: 'other' });
    if (otherDraft?.kind === 'failed') expect(otherDraft.message).toContain('timeoutMs');
    expect(filesUnder(otherOut)).toEqual([
      'ai-bench.html',
      'ai-bench.md',
      'ratings.md',
      'results.json',
    ]);
  });

  it('candidates', { timeout: 60_000 }, async () => {
    // The contract's five, in order, with `think: false` on the qwen3 tag alone.
    expect(CANDIDATES).toEqual([
      { tag: 'qwen3:4b-instruct', think: false },
      { tag: 'gemma3:4b' },
      { tag: 'phi4-mini:3.8b' },
      { tag: 'llama3.2:3b' },
      { tag: 'granite4:3b' },
    ]);
    expect(resolveModels('all')).toEqual(CANDIDATES);
    // The default: the pipeline proof, qwen3:0.6b without thinking; the limit 600 s.
    expect(PIPELINE_MODEL).toEqual({ tag: 'qwen3:0.6b', think: false });
    expect(resolveModels(undefined)).toEqual([PIPELINE_MODEL]);
    expect(DEFAULT_TIMEOUT_SECONDS).toBe(600);
    // A list: trimmed, each tag once, a qwen3 tag outside the five still without thinking.
    expect(resolveModels(' gemma3:4b, qwen3:8b ,gemma3:4b,qwen3:0.6b')).toEqual([
      { tag: 'gemma3:4b' },
      { tag: 'qwen3:8b', think: false },
      { tag: 'qwen3:0.6b', think: false },
    ]);
    expect(resolveModels('qwen3-coder:30b')).toEqual([{ tag: 'qwen3-coder:30b' }]);
    expect(() => resolveModels('')).toThrow(/--models/);
    expect(() => resolveModels(' , ')).toThrow(/--models/);

    // On the wire: `think` is in the body for the qwen3 tags and absent for the rest.
    const ollama = await fake(
      [...CANDIDATES, PIPELINE_MODEL].map((c) => ({ name: c.tag, text: GOOD })),
    );
    const out = join(tempDir('h1-candidates'), 'out');
    const outcome = done(
      await runBench({
        models: [...resolveModels('all'), ...resolveModels(undefined)],
        baseUrl: ollama.baseUrl,
        out,
        label: null,
        timeoutSeconds: 10,
      }),
    );
    expect(outcome.summary.models).toEqual([
      'qwen3:4b-instruct',
      'gemma3:4b',
      'phi4-mini:3.8b',
      'llama3.2:3b',
      'granite4:3b',
      'qwen3:0.6b',
    ]);
    const bodies = ollama.requests
      .filter((r) => r.method === 'POST')
      .map((r) => r.json as { model: string; think?: unknown });
    expect(bodies).toHaveLength(6 * 11);
    for (const body of bodies) {
      if (body.model.startsWith('qwen3:')) expect(body.think, body.model).toBe(false);
      else expect('think' in body, body.model).toBe(false);
    }

    // A tag without `:` is Ollama's `<tag>:latest`: the tags check accepts it and reads its size.
    const latest = await fake([{ name: 'plain:latest', size: 7_000_000_000, text: GOOD }]);
    const latestOut = join(tempDir('h1-latest'), 'out');
    const accepted = done(
      await runBench({
        models: resolveModels('plain'),
        baseUrl: latest.baseUrl,
        out: latestOut,
        label: null,
        timeoutSeconds: 10,
      }),
    );
    expect(accepted.exitCode).toBe(0);
    const plain = model(accepted.runs[0] as BenchRun, 'plain');
    expect(plain.sizeBytes).toBe(7_000_000_000);
    expect(drafted(plain)).toHaveLength(11);
  });
});
