import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_OLLAMA_URL } from '../src/ai/ollama';
import { LIVE_PROMPT_VERSION, PROMPT_VERSIONS } from '../src/ai/prompt';
import { startFakeOllama, type FakeOllama } from '../src/ai/testing/fake-ollama';
import { suiteTempDir } from '../src/testing/temp-dir';
import { CANDIDATES, PIPELINE_MODEL } from './candidates';
import { USAGE, outProblem, runCli, type CliIo } from './cli';
import type { BenchRun } from './types';

// The command as the human and CI run it: `ai-bench run | report | models`, its exit codes, the
// `--out` rule, progress on stderr and one JSON line last on stdout. Most cases call `runCli`
// in-process with a captured io; two spawn the real entry from source with a plain environment.

const tempDir = suiteTempDir();
const API = fileURLToPath(new URL('../', import.meta.url));

const fakes: FakeOllama[] = [];
afterEach(async () => {
  for (const fake of fakes.splice(0)) await fake.close();
});

const GOOD = ['a', 'b', 'c', 'd', 'e', 'f', 'g']
  .map((l) => `[${l}] The shop owner keeps this in place today.`)
  .join('\n');

interface Captured {
  io: CliIo;
  out: string[];
  err: string[];
  /** The last stdout line parsed as JSON, or undefined. */
  last(): unknown;
}

function captured(cwd: string, apiDataDir: string): Captured {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    io: {
      out: (line) => out.push(line),
      err: (line) => err.push(line),
      cwd,
      platform: process.platform,
      apiDataDir,
    },
    last: () => JSON.parse(out.at(-1) ?? 'null') as unknown,
  };
}

interface Spawned {
  status: number | null;
  stdout: string;
  stderr: string;
  lines: string[];
}

/**
 * The entry from source, as `pnpm ai-bench` runs it, with only PATH and the temp folder set.
 * Asynchronous, so the fake Ollama in this process can answer it.
 */
function spawnCli(args: string[]): Promise<Spawned> {
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, ['--import', 'tsx', 'ai-bench/cli.ts', ...args], {
      cwd: API,
      env: {
        PATH: process.env.PATH ?? '',
        SystemRoot: process.env.SystemRoot ?? '',
        TEMP: process.env.TEMP ?? tmpdir(),
        TMP: process.env.TMP ?? tmpdir(),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 120_000,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
    child.on('error', fail);
    child.on('close', (status) => {
      done({ status, stdout, stderr, lines: stdout.split(/\r?\n/).filter((l) => l !== '') });
    });
  });
}

/** The spec's non-local address, with the port taken from the client's constant. */
function nonLocalUrl(): string {
  const url = new URL(DEFAULT_OLLAMA_URL);
  url.hostname = 'example.com';
  return url.toString().replace(/\/$/, '');
}

describe('ai-bench', () => {
  it('arguments and exit codes', { timeout: 180_000 }, async () => {
    const base = tempDir('h1-cli');
    const apiDataDir = join(base, 'api-data');
    const cli = () => captured(base, apiDataDir);

    // No subcommand, an unknown one, `run` without --out, an unknown flag: usage, exit 1.
    expect(USAGE).toMatch(/^usage: ai-bench\.js /);
    for (const argv of [
      [],
      ['frobnicate'],
      ['run'],
      ['run', '--out', ''],
      ['run', '--out', join(base, 'x'), '--no-such-flag'],
      ['run', '--out', join(base, 'x'), 'extra'],
      ['run', '--out', join(base, 'x'), '--timeout-seconds', '0'],
      ['run', '--out', join(base, 'x'), '--timeout-seconds', 'soon'],
      ['run', '--out', join(base, 'x'), '--models', ' , '],
      ['report', '--out', join(base, 'x')],
      ['report', '--from', join(base, 'a.json')],
    ]) {
      const c = cli();
      expect(await runCli(argv, c.io), argv.join(' ')).toBe(1);
      expect(c.err.join('\n'), argv.join(' ')).toContain('usage: ai-bench.js');
      expect(c.out, argv.join(' ')).toEqual([]);
    }
    expect(existsSync(join(base, 'x'))).toBe(false);
    // Each refusal says what was wrong in plain words before the usage line.
    const noOut = cli();
    expect(await runCli(['run'], noOut.io)).toBe(1);
    expect(noOut.err[0]).toBe('--out is required');
    const noFrom = cli();
    expect(await runCli(['report', '--out', join(base, 'x')], noFrom.io)).toBe(1);
    expect(noFrom.err[0]).toContain('--from');
    const badTimeout = cli();
    expect(
      await runCli(['run', '--out', join(base, 'x'), '--timeout-seconds', '0'], badTimeout.io),
    ).toBe(1);
    expect(badTimeout.err[0]).toContain('--timeout-seconds');

    // --out under apps/api/data: refused by name, whether it is this api's data folder or any
    // path with those segments, with the case Windows ignores; nothing is made.
    const refused = [
      join(apiDataDir, 'bench'),
      apiDataDir,
      join(base, 'apps', 'api', 'data', 'bench'),
      join(base, 'apps', 'api', 'data'),
    ];
    if (process.platform === 'win32') {
      refused.push(join(base, 'API-DATA', 'bench'), join(base, 'Apps', 'API', 'Data', 'bench'));
    }
    for (const out of refused) {
      const c = cli();
      expect(await runCli(['run', '--out', out], c.io), out).toBe(1);
      expect(c.err.join('\n'), out).toContain('apps/api/data');
      expect(c.out, out).toEqual([]);
      expect(outProblem(out, { apiDataDir, platform: process.platform }), out).not.toBeNull();
      expect(existsSync(out), out).toBe(false);
    }
    for (const out of [
      join(base, 'data'),
      join(base, 'api-data-bench'),
      join(base, 'apps-api-data'),
    ]) {
      expect(outProblem(out, { apiDataDir, platform: process.platform }), out).toBeNull();
    }
    expect(outProblem(join(base, 'Api-Data'), { apiDataDir, platform: 'win32' })).not.toBeNull();

    // A base URL that isn't this computer: the client's not_local, exit 2, nothing made.
    const away = cli();
    const awayOut = join(base, 'away');
    expect(await runCli(['run', '--out', awayOut, '--base-url', nonLocalUrl()], away.io)).toBe(2);
    expect(away.err.join('\n')).toContain('must be on this computer');
    expect(away.out).toEqual([]);
    expect(existsSync(awayOut)).toBe(false);

    // models: the tags one per line, the five for `all`, the pipeline model by default.
    const all = cli();
    expect(await runCli(['models', '--models', 'all'], all.io)).toBe(0);
    expect(all.out).toEqual(CANDIDATES.map((c) => c.tag));
    expect(all.out).toHaveLength(5);
    const one = cli();
    expect(await runCli(['models'], one.io)).toBe(0);
    expect(one.out).toEqual([PIPELINE_MODEL.tag]);
    // `pnpm --filter @rampart/api ai-bench -- models` hands the script the `--` too: accepted.
    const dashed = cli();
    expect(await runCli(['--', 'models', '--models', 'all'], dashed.io)).toBe(0);
    expect(dashed.out).toEqual(CANDIDATES.map((c) => c.tag));

    // run against the fake: progress on stderr, one JSON line on stdout, exit 0, --out made.
    const fake = await startFakeOllama({ models: [{ name: 'qwen3:0.6b', text: GOOD }] });
    fakes.push(fake);
    const ran = cli();
    const relative = join('bench', 'first');
    const out = resolve(base, relative);
    expect(
      await runCli(
        ['run', '--out', relative, '--base-url', fake.baseUrl, '--label', 'test box'],
        ran.io,
      ),
    ).toBe(0);
    expect(ran.out).toHaveLength(1);
    expect(ran.last()).toEqual({
      out,
      models: ['qwen3:0.6b'],
      drafted: 11,
      skipped: 1,
      failed: 0,
    });
    expect(ran.err.filter((line) => line.includes('qwen3:0.6b'))).toHaveLength(12);
    expect(readdirSync(out).sort()).toEqual([
      'ai-bench.html',
      'ai-bench.md',
      'drafts',
      'ratings.md',
      'results.json',
    ]);
    const first = JSON.parse(readFileSync(join(out, 'results.json'), 'utf8')) as BenchRun;
    expect(first.machine.label).toBe('test box');
    // No --prompts is today's run: the live prompt alone, in results.json.
    expect(first.promptVersion).toBe(LIVE_PROMPT_VERSION);
    // `think: false` went out for the qwen3 tag; the default limit is the contract's 600 s.
    expect(fake.requests.filter((r) => r.method === 'POST')[0]?.json).toMatchObject({
      model: 'qwen3:0.6b',
      think: false,
    });

    // --prompts: an unknown name, a name inside a list that isn't a version, or a value naming
    // nothing is refused with the usage and the known names, before Ollama is asked anything and
    // before --out is made. `live` and `all` stand alone; a list is version names.
    const watched = await startFakeOllama({ models: [{ name: 'qwen3:0.6b', text: GOOD }] });
    fakes.push(watched);
    const promptsOut = join(base, 'prompts-refused');
    for (const spec of [
      'ssp-draft-9',
      'ssp-draft-2,ssp-draft-30',
      'SSP-DRAFT-2',
      'ssp-draft-1',
      'live,ssp-draft-3-asks',
      'all,ssp-draft-2',
      '',
      ' , ',
    ]) {
      const c = cli();
      const argv = ['run', '--out', promptsOut, '--base-url', watched.baseUrl, '--prompts', spec];
      expect(await runCli(argv, c.io), spec).toBe(1);
      const said = c.err.join('\n');
      expect(said, spec).toContain('--prompts');
      for (const version of PROMPT_VERSIONS) expect(said, spec).toContain(version);
      expect(said, spec).toContain('usage: ai-bench.js');
      expect(c.out, spec).toEqual([]);
    }
    expect(watched.requests).toEqual([]);
    expect(existsSync(promptsOut)).toBe(false);
    // report and models refuse it: it only means something to run.
    for (const argv of [
      ['report', '--out', join(base, 'x'), '--from', join(base, 'a.json'), '--prompts', 'all'],
      ['models', '--prompts', 'all'],
      ['models', '--models', 'all', '--prompts', 'live'],
    ]) {
      const c = cli();
      expect(await runCli(argv, c.io), argv.join(' ')).toBe(1);
      expect(c.err.join('\n'), argv.join(' ')).toContain('--prompts');
      expect(c.err.join('\n'), argv.join(' ')).toContain('usage: ai-bench.js');
      expect(c.out, argv.join(' ')).toEqual([]);
    }
    expect(USAGE).toContain('--prompts live|all|');

    // `live` by name is the default run; `all` is every version in the registry's order, one
    // results file each; a list runs in the order given, a repeat once, blanks dropped.
    const live = cli();
    const liveOut = join(base, 'live');
    expect(
      await runCli(
        ['run', '--out', liveOut, '--base-url', fake.baseUrl, '--prompts', 'live'],
        live.io,
      ),
    ).toBe(0);
    expect(readdirSync(liveOut).filter((f) => f.startsWith('results'))).toEqual(['results.json']);
    expect(
      (JSON.parse(readFileSync(join(liveOut, 'results.json'), 'utf8')) as BenchRun).promptVersion,
    ).toBe('ssp-draft-2');
    const every = cli();
    const allOut = join(base, 'all');
    expect(
      await runCli(
        ['run', '--out', allOut, '--base-url', fake.baseUrl, '--prompts', 'all'],
        every.io,
      ),
    ).toBe(0);
    expect(every.last()).toEqual({
      out: allOut,
      models: ['qwen3:0.6b'],
      drafted: 3 * 11,
      skipped: 3,
      failed: 0,
    });
    expect(readdirSync(allOut).filter((f) => f.startsWith('results'))).toEqual(
      PROMPT_VERSIONS.map((v) => `results-${v}.json`).sort(),
    );
    const firstSample = (lines: string[]) =>
      lines.filter((l) => l.startsWith('[qwen3:0.6b] AC.L2-3.1.1 ')).map((l) => l.split(' ')[2]);
    expect(firstSample(every.err)).toEqual(PROMPT_VERSIONS.map((v) => `${v}:`));
    const listed2 = cli();
    const listOut = join(base, 'list');
    expect(
      await runCli(
        [
          'run',
          '--out',
          listOut,
          '--base-url',
          fake.baseUrl,
          '--prompts',
          ' ssp-draft-3-asks-mistakes,,ssp-draft-2 , ssp-draft-3-asks-mistakes',
        ],
        listed2.io,
      ),
    ).toBe(0);
    expect(firstSample(listed2.err)).toEqual(['ssp-draft-3-asks-mistakes:', 'ssp-draft-2:']);
    expect(readdirSync(listOut).filter((f) => f.startsWith('results'))).toEqual([
      'results-ssp-draft-2.json',
      'results-ssp-draft-3-asks-mistakes.json',
    ]);
    // One version named in a list is one arm: results.json, as with `live`.
    const single = cli();
    const singleOut = join(base, 'single');
    expect(
      await runCli(
        ['run', '--out', singleOut, '--base-url', fake.baseUrl, '--prompts', 'ssp-draft-3-asks'],
        single.io,
      ),
    ).toBe(0);
    expect(
      (JSON.parse(readFileSync(join(singleOut, 'results.json'), 'utf8')) as BenchRun).promptVersion,
    ).toBe('ssp-draft-3-asks');

    // report: two results files from two machines merge into one report under --out.
    const second: BenchRun = {
      ...first,
      machine: { ...first.machine, label: 'other box' },
    };
    const a = join(base, 'a.json');
    const b = join(base, 'b.json');
    writeFileSync(a, JSON.stringify(first));
    writeFileSync(b, JSON.stringify(second));
    const merged = cli();
    const reportOut = join(base, 'report');
    expect(await runCli(['report', '--out', reportOut, '--from', a, '--from', b], merged.io)).toBe(
      0,
    );
    expect(merged.last()).toEqual({
      out: reportOut,
      models: ['qwen3:0.6b'],
      drafted: 22,
      skipped: 2,
      failed: 0,
    });
    expect(readdirSync(reportOut).sort()).toEqual([
      'ai-bench.html',
      'ai-bench.md',
      'drafts',
      'ratings.md',
    ]);
    const report = readFileSync(join(reportOut, 'ai-bench.md'), 'utf8');
    expect(report).toContain('## Machine 1: test box');
    expect(report).toContain('## Machine 2: other box');
    expect(readdirSync(join(reportOut, 'drafts')).sort()).toEqual(['run-1', 'run-2']);
    expect(readdirSync(join(reportOut, 'drafts', 'run-1', 'qwen3_0.6b'))).toHaveLength(11);

    // A results file that is missing, not JSON, or not a BenchRun: exit 1 naming the file.
    const missing = cli();
    expect(
      await runCli(['report', '--out', reportOut, '--from', join(base, 'none.json')], missing.io),
    ).toBe(1);
    expect(missing.err.join('\n')).toContain('none.json');
    const broken = join(base, 'broken.json');
    writeFileSync(broken, '{not json');
    const notJson = cli();
    expect(await runCli(['report', '--out', reportOut, '--from', broken], notJson.io)).toBe(1);
    expect(notJson.err.join('\n')).toContain('broken.json');
    const wrong = join(base, 'wrong.json');
    writeFileSync(wrong, JSON.stringify({ ...first, schema: 2 }));
    const wrongSchema = cli();
    expect(await runCli(['report', '--out', reportOut, '--from', wrong], wrongSchema.io)).toBe(1);
    expect(wrongSchema.err.join('\n')).toContain('wrong.json');
    expect(wrongSchema.err.join('\n')).toContain('schema');
    const shapeless = join(base, 'shapeless.json');
    writeFileSync(shapeless, JSON.stringify({ schema: 1, models: 'none' }));
    const noShape = cli();
    expect(await runCli(['report', '--out', reportOut, '--from', shapeless], noShape.io)).toBe(1);
    expect(noShape.err.join('\n')).toContain('shapeless.json');

    // The real entry from source, with no DATABASE_URL (nor anything else) in its environment:
    // `models` lists the five, and `run` against the fake drafts the eleven. Nothing in the bench
    // reads a database.
    const listed = await spawnCli(['--', 'models', '--models', 'all']);
    expect(listed.status, listed.stderr).toBe(0);
    expect(listed.lines).toEqual(CANDIDATES.map((c) => c.tag));
    const spawnedOut = join(base, 'spawned');
    mkdirSync(spawnedOut);
    const ranAlone = await spawnCli(['run', '--out', spawnedOut, '--base-url', fake.baseUrl]);
    expect(ranAlone.status, ranAlone.stderr).toBe(0);
    expect(JSON.parse(ranAlone.lines.at(-1) ?? 'null')).toEqual({
      out: spawnedOut,
      models: ['qwen3:0.6b'],
      drafted: 11,
      skipped: 1,
      failed: 0,
    });
    expect(ranAlone.stderr.split(/\r?\n/).filter((l) => l.includes('qwen3:0.6b'))).toHaveLength(12);
    for (const file of ['candidates.ts', 'run.ts', 'cli.ts']) {
      const source = readFileSync(join(API, 'ai-bench', file), 'utf8');
      expect(source, file).not.toContain('DATABASE_URL');
      expect(source, file).not.toMatch(/from '\.\.\/src\/(db|config|server|app)/);
    }
  });
});
