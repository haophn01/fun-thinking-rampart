import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { EngineProgress } from '../contract';
import {
  ENGINE_LIMITS_MS,
  RESTORE_TASK_NAME,
  createEngineRunner,
  createRestoreTask,
  createUpdateFeed,
  engineEnv,
  runFile,
  type EngineRunnerOptions,
  type SpawnFn,
} from './runners';
import { suiteTempDir } from '../testing/temp-dir';

const tempDir = suiteTempDir();

// The engine runs as a real child process here: a stand-in `backup.js` that does what a file in
// its data folder says, and writes down what it was given (its argv, env and stdin).

const FILE = 'Rampart-backup-20261203T101500Z.rampart';
const BACKUP_ID = '6f1c1e2a-3b4c-4d5e-8f60-718293a4b5c6';
const WORDS = ['acid', 'bloom', 'cable', 'drum', 'eagle', 'fable'];

/** A valid `result` for each command, as the stand-in prints it. */
const RESULTS = {
  run: { file: FILE, backupId: BACKUP_ID, bytes: 5120 },
  test: { backupId: BACKUP_ID, tables: 31, files: 4 },
  relock: { relocked: 1, current: 13, pending: 0 },
  list: { backups: [] },
  'stage-restore': {
    backupId: BACKUP_ID,
    rampartVersion: '1.0.0',
    stagedAt: new Date(0).toISOString(),
  },
};

const STAND_IN = `
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const args = process.argv.slice(2);
const command = args[0];
const dataDir = args[args.indexOf('--data-dir') + 1];
const mode = readFileSync(join(dataDir, 'mode.txt'), 'utf8').trim();
const results = ${JSON.stringify(RESULTS)};
const say = (line) => process.stdout.write(line + '\\n');
let stdin = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { stdin += chunk; });
process.stdin.on('end', () => {
  writeFileSync(join(dataDir, 'seen.json'), JSON.stringify({ args, env: process.env, stdin }));
  if (mode === 'echo') {
    say(JSON.stringify({ phase: 'started' }));
    say('a line that is not JSON');
    say(JSON.stringify({ phase: 'unlocked' }));
    say(JSON.stringify({ ok: true, command, result: results[command] }));
    process.exit(0);
  }
  if (mode === 'crlf') {
    process.stdout.write(JSON.stringify({ ok: true, command, result: results[command] }) + '\\r\\n\\r\\n');
    process.exit(0);
  }
  if (mode === 'fail') {
    say(JSON.stringify({ ok: false, command, code: 'place_full', message: 'The backup drive is full.' }));
    process.exit(1);
  }
  if (mode === 'garbage') { say('all done!'); process.exit(0); }
  if (mode === 'silent') process.exit(0);
  if (mode === 'bad-result') { say(JSON.stringify({ ok: true, command, result: { file: 'x' } })); process.exit(0); }
  if (mode === 'bad-code') { say(JSON.stringify({ ok: false, command, code: 'oops', message: 'x' })); process.exit(1); }
  if (mode === 'other-command') { say(JSON.stringify({ ok: true, command: 'list', result: results.list })); process.exit(0); }
  if (mode === 'ok-exit-1') { say(JSON.stringify({ ok: true, command, result: results[command] })); process.exit(1); }
  if (mode === 'fail-exit-0') { say(JSON.stringify({ ok: false, command, code: 'busy', message: 'x' })); process.exit(0); }
  if (mode === 'crash') { say(JSON.stringify({ ok: true, command, result: results[command] })); process.exit(3); }
  if (mode === 'endless-line') { setInterval(() => process.stdout.write('x'.repeat(4096)), 1); }
  if (mode === 'sleep') { setInterval(() => {}, 1000); }
  if (mode === 'hold') {
    say(JSON.stringify({ phase: 'unlocked' }));
    const timer = setInterval(() => {
      if (!existsSync(join(dataDir, 'release'))) return;
      clearInterval(timer);
      say(JSON.stringify({ ok: true, command, result: results[command] }));
      process.exit(0);
    }, 20);
  }
});
`;

let root = '';
let script = '';
let count = 0;

beforeAll(() => {
  root = tempDir('runners');
  script = join(root, 'backup.mjs');
  writeFileSync(script, STAND_IN);
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

const children: ChildProcess[] = [];

afterEach(() => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }
  vi.useRealTimers();
});

/** A data folder whose stand-in engine does `mode`. */
function dataDirFor(mode: string): string {
  count += 1;
  const dir = join(root, `data-${String(count)}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'mode.txt'), mode);
  return dir;
}

interface Seen {
  args: string[];
  env: Record<string, string>;
  stdin: string;
}
const seenIn = (dir: string) => JSON.parse(readFileSync(join(dir, 'seen.json'), 'utf8')) as Seen;

/** A runner on the stand-in, recording each spawn (and its child) before it runs for real. */
function runnerFor(
  dataDir: string | null,
  options: Omit<Partial<EngineRunnerOptions>, 'dataDir' | 'spawn'> = {},
) {
  const spawns: { file: string; args: readonly string[]; options: Record<string, unknown> }[] = [];
  const runner = createEngineRunner({
    dataDir,
    script,
    env: process.env,
    ...options,
    spawn: ((file: string, args: readonly string[], spawnOptions: Record<string, unknown>) => {
      spawns.push({ file, args, options: spawnOptions });
      const child = spawn(file, args, spawnOptions);
      children.push(child);
      return child;
    }) as SpawnFn,
  });
  return { runner, spawns };
}

const alive = (pid: number | undefined) => {
  if (pid === undefined) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function until(check: () => boolean, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe('the engine runner', () => {
  it(
    'the engine runs one command at a time with its secret on stdin',
    { timeout: 120_000 },
    async () => {
      // Its time limits, as the contract sets them.
      expect(ENGINE_LIMITS_MS).toEqual({
        run: 6 * 3_600_000,
        test: 2 * 3_600_000,
        'stage-restore': 2 * 3_600_000,
        relock: 5 * 60_000,
        list: 60_000,
      });

      // A restore's secret: by process.execPath, an argument array, no shell, the contract's env.
      const dir = dataDirFor('echo');
      const { runner, spawns } = runnerFor(dir);
      const progress: EngineProgress[] = [];
      const secret = { method: 'sheet' as const, words: WORDS };
      const answer = await runner.run(
        { command: 'stage-restore', file: `E:\\Rampart backups\\${FILE}`, secret },
        { onLine: (line) => progress.push(line) },
      );
      expect(answer).toEqual({
        ok: true,
        command: 'stage-restore',
        result: RESULTS['stage-restore'],
      });
      expect(progress).toEqual([{ phase: 'started' }, { phase: 'unlocked' }]);
      expect(spawns).toHaveLength(1);
      const [call] = spawns;
      expect(call?.file).toBe(process.execPath);
      expect(call?.args).toEqual([
        script,
        'stage-restore',
        '--data-dir',
        dir,
        '--parent-pid',
        String(process.pid),
        '--file',
        `E:\\Rampart backups\\${FILE}`,
      ]);
      expect(call?.options.shell).toBe(false);
      expect(call?.options.env).toEqual(engineEnv(process.env));
      // The words reach the engine on stdin only: never in its arguments or its environment.
      const seen = seenIn(dir);
      expect(JSON.parse(seen.stdin)).toEqual(secret);
      for (const word of WORDS) {
        expect(JSON.stringify(seen.args), word).not.toContain(word);
        expect(JSON.stringify(seen.env), word).not.toContain(word);
      }

      // Without a secret, stdin is empty; each command's own arguments.
      const run = await runner.run({ command: 'run', reason: 'manual' });
      expect(run).toEqual({ ok: true, command: 'run', result: RESULTS.run });
      expect(seenIn(dir).stdin).toBe('');
      expect(spawns[1]?.args.slice(1)).toEqual([
        'run',
        '--data-dir',
        dir,
        '--parent-pid',
        String(process.pid),
        '--reason',
        'manual',
      ]);
      await runner.run({ command: 'list', place: 'F:\\Other place' });
      expect(spawns[2]?.args.slice(-2)).toEqual(['--place', 'F:\\Other place']);
      await runner.run({ command: 'list' });
      expect(spawns[3]?.args.slice(1)).toEqual([
        'list',
        '--data-dir',
        dir,
        '--parent-pid',
        String(process.pid),
      ]);
      const crlf = runnerFor(dataDirFor('crlf')).runner;
      expect(await crlf.run({ command: 'relock' })).toEqual({
        ok: true,
        command: 'relock',
        result: RESULTS.relock,
      });

      // The engine's own refusal comes through as it said it.
      const failing = runnerFor(dataDirFor('fail')).runner;
      expect(await failing.run({ command: 'run', reason: 'daily' })).toEqual({
        ok: false,
        command: 'run',
        code: 'place_full',
        message: 'The backup drive is full.',
      });

      // A second command while one runs is busy, and starts nothing; after it, the next runs.
      const holdDir = dataDirFor('hold');
      const held = runnerFor(holdDir);
      const heldProgress: EngineProgress[] = [];
      const first = held.runner.run(
        { command: 'test' },
        { onLine: (line) => heldProgress.push(line) },
      );
      expect(held.runner.running()).toBe('test');
      // A progress line arrives as soon as it is printed, while the engine works on.
      await until(() => heldProgress.length === 1);
      expect(heldProgress).toEqual([{ phase: 'unlocked' }]);
      const second = await held.runner.run({ command: 'relock' });
      expect(second).toMatchObject({ ok: false, command: 'relock', code: 'busy' });
      expect(held.spawns).toHaveLength(1);
      writeFileSync(join(holdDir, 'release'), '');
      expect(await first).toEqual({ ok: true, command: 'test', result: RESULTS.test });
      expect(held.runner.running()).toBeNull();
      expect(await held.runner.run({ command: 'test' })).toMatchObject({ ok: true });

      // Past its time limit the child is killed, and the answer is internal; the next one runs.
      const sleepDir = dataDirFor('sleep');
      const slow = runnerFor(sleepDir, { limitsMs: { relock: 1_500 } });
      const late = await slow.runner.run({ command: 'relock' });
      expect(late).toMatchObject({ ok: false, command: 'relock', code: 'internal' });
      if (late.ok) throw new Error('expected a refusal');
      expect(late.message).toMatch(/took longer than/);
      const killed = children.at(-1);
      await until(() => !alive(killed?.pid));
      expect(slow.runner.running()).toBeNull();

      // A last line that isn't JSON, fails its schema, names another command, or disagrees with
      // the exit code is internal; so is no line, a crash, and a line with no end.
      for (const mode of [
        'garbage',
        'silent',
        'bad-result',
        'bad-code',
        'other-command',
        'ok-exit-1',
        'fail-exit-0',
        'crash',
        'endless-line',
      ]) {
        const { runner: odd } = runnerFor(dataDirFor(mode), { maxLineBytes: 64 * 1024 });
        const said = await odd.run({ command: 'run', reason: 'daily' });
        expect(said, mode).toMatchObject({ ok: false, command: 'run', code: 'internal' });
        expect(odd.running(), mode).toBeNull();
      }

      // A program that can't start is internal too.
      const missing = runnerFor(dataDirFor('echo'), { script: join(root, 'no-such.mjs') }).runner;
      expect(await missing.run({ command: 'list' })).toMatchObject({ ok: false, code: 'internal' });

      // Not installed: nothing to run, and nothing starts.
      const nowhere = runnerFor(null);
      expect(await nowhere.runner.run({ command: 'run', reason: 'daily' })).toMatchObject({
        ok: false,
        command: 'run',
        code: 'not_set_up',
      });
      // A value that could pass for a flag, or holds a control character, never reaches it.
      for (const place of ['--data-dir', 'E:\\x\u0000y', 'E:\\x\ny', '']) {
        expect(
          await nowhere.runner.run({ command: 'list', place }),
          JSON.stringify(place),
        ).toMatchObject({ ok: false, code: 'internal' });
      }
      const guarded = runnerFor(dataDirFor('echo'));
      expect(
        await guarded.runner.run({
          command: 'stage-restore',
          file: '-x',
          secret: { method: 'this-computer' },
        }),
      ).toMatchObject({ ok: false, code: 'internal' });
      expect(nowhere.spawns).toEqual([]);
      expect(guarded.spawns).toEqual([]);
    },
  );

  it('the engine gets only the environment the contract names', () => {
    const source = {
      SystemRoot: 'C:\\Windows',
      TEMP: 'C:\\Temp\\a',
      TMP: 'C:\\Temp\\b',
      PATH: 'C:\\evil;C:\\Windows\\System32',
      RAMPART_PG_BIN: 'C:\\pg\\bin',
      RAMPART_BACKUP_DATABASE_URL: 'postgres://rampart_backup:pw@127.0.0.1:5461/rampart', // gitleaks:allow
      DATABASE_URL: 'postgres://app:pw@127.0.0.1/rampart', // gitleaks:allow
      RAMPART_SECRET_KEY: 'ab'.repeat(32),
      NODE_OPTIONS: '--require C:\\evil.js',
    };
    expect(engineEnv(source)).toEqual({
      SystemRoot: 'C:\\Windows',
      TEMP: 'C:\\Temp\\a',
      TMP: 'C:\\Temp\\b',
      PATH: 'C:\\Windows\\System32',
      RAMPART_PG_BIN: 'C:\\pg\\bin',
      RAMPART_BACKUP_DATABASE_URL: source.RAMPART_BACKUP_DATABASE_URL,
    });
    // The two overrides only when set; no SystemRoot (not Windows), no PATH.
    expect(engineEnv({ SystemRoot: 'D:\\Win', PATH: '/usr/bin' })).toEqual({
      SystemRoot: 'D:\\Win',
      PATH: 'D:\\Win\\System32',
    });
    expect(engineEnv({ PATH: '/usr/bin', HOME: '/root', TMPDIR: '/tmp' })).toEqual({});
  });
});

describe('the restore task', () => {
  it('the restore task is started by its fixed name', async () => {
    expect(RESTORE_TASK_NAME).toBe('\\Rampart\\Rampart restore');
    const calls: { file: string; args: readonly string[] }[] = [];
    let exitCode: number | null = 0;
    const task = createRestoreTask({
      systemRoot: 'C:\\Windows',
      run: (file, args) => {
        calls.push({ file, args });
        return Promise.resolve({ exitCode });
      },
    });
    // Nothing runs until it is started.
    expect(calls).toEqual([]);
    expect(await task.start()).toEqual({ ok: true });
    expect(calls).toEqual([
      {
        file: 'C:\\Windows\\System32\\schtasks.exe',
        args: ['/run', '/tn', '\\Rampart\\Rampart restore'],
      },
    ]);
    // A non-zero exit, a run past its limit (no exit code) and a run that can't start all fail.
    for (const code of [1, 0x80041326, null]) {
      exitCode = code;
      const failed = await task.start();
      expect(failed, String(code)).toMatchObject({ ok: false, code: 'restore_task_failed' });
    }
    const broken = createRestoreTask({
      systemRoot: 'C:\\Windows',
      run: () => Promise.reject(new Error('spawn EACCES')),
    });
    expect(await broken.start()).toMatchObject({ ok: false, code: 'restore_task_failed' });
    // Off Windows there is no task to start, and nothing runs.
    const before = calls.length;
    const elsewhere = createRestoreTask({
      systemRoot: undefined,
      run: (file, args) => {
        calls.push({ file, args });
        return Promise.resolve({ exitCode: 0 });
      },
    });
    expect(await elsewhere.start()).toMatchObject({ ok: false, code: 'restore_task_failed' });
    expect(calls).toHaveLength(before);
  });

  it(
    'a fixed program runs with no shell, and is stopped at its limit',
    { timeout: 120_000 },
    async () => {
      const exits = join(root, 'exits.mjs');
      writeFileSync(exits, 'process.exit(Number(process.argv[2]));');
      expect(await runFile(process.execPath, [exits, '7'], { timeoutMs: 30_000 })).toEqual({
        exitCode: 7,
      });
      const sleeps = join(root, 'sleeps.mjs');
      const pidFile = join(root, 'sleeps.pid');
      writeFileSync(
        sleeps,
        `import { writeFileSync } from 'node:fs'; writeFileSync(process.argv[2], String(process.pid)); setInterval(() => {}, 1000);`,
      );
      const started = Date.now();
      expect(await runFile(process.execPath, [sleeps, pidFile], { timeoutMs: 1_500 })).toEqual({
        exitCode: null,
      });
      expect(Date.now() - started).toBeLessThan(20_000);
      if (existsSync(pidFile)) {
        const pid = Number(readFileSync(pidFile, 'utf8'));
        await until(() => !alive(pid));
      }
      await expect(runFile(join(root, 'no-such.exe'), [], { timeoutMs: 1_000 })).rejects.toThrow();
    },
  );
});

/** A fake `fetch` (the network isn't the app's): records each call, answers with `answer`. */
function fakeFetch(answer: (url: string, init: RequestInit) => Promise<Response>) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetch = vi.fn((input: string | URL | Request, init: RequestInit = {}) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, init });
    return answer(url, init);
  });
  return { fetch: fetch as unknown as typeof globalThis.fetch, calls };
}

const FEED = 'https://api.github.com/repos/example/rampart/releases/latest';
const release = (
  tag: unknown,
  htmlUrl: unknown = `https://github.com/example/rampart/releases/tag/${String(tag)}`,
) =>
  new Response(JSON.stringify({ tag_name: tag, html_url: htmlUrl, body: 'notes' }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

describe('the update feed', () => {
  it('the update check reaches only its feed, only when asked', async () => {
    let next: () => Promise<Response> = () => Promise.resolve(release('v1.2.0'));
    const { fetch, calls } = fakeFetch(() => next());

    // Nothing goes out until it is called.
    const feed = createUpdateFeed({ url: FEED, fetch });
    expect(calls).toEqual([]);

    // One GET to the feed: no redirects followed, User-Agent Rampart, nothing sent.
    expect(await feed.check('1.0.0')).toEqual({
      state: 'available',
      latest: '1.2.0',
      url: 'https://github.com/example/rampart/releases/tag/v1.2.0',
    });
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call?.url).toBe(FEED);
    expect(call?.init.method).toBe('GET');
    expect(call?.init.redirect).toBe('manual');
    expect(call?.init.body).toBeUndefined();
    expect(call?.init.signal).toBeInstanceOf(AbortSignal);
    expect(new Headers(call?.init.headers).get('user-agent')).toBe('Rampart');
    expect([...new Headers(call?.init.headers).keys()].sort()).toEqual(['accept', 'user-agent']);

    // The tag, read and compared with the installed version.
    for (const [tag, installed, state, latest] of [
      ['1.0', '1.0.0', 'up-to-date', '1.0'],
      ['v1.0.0', '1.0.0', 'up-to-date', '1.0.0'],
      ['v0.9.9', '1.0.0', 'up-to-date', '0.9.9'],
      ['v1.0.1', '1.0.0', 'available', '1.0.1'],
      ['v2', '1.9.9', 'available', '2'],
      ['v1.10.0', '1.9.0', 'available', '1.10.0'],
    ] as const) {
      next = () => Promise.resolve(release(tag));
      expect(await feed.check(installed), `${tag} vs ${installed}`).toMatchObject({
        state,
        latest,
      });
    }
    // A release page that isn't https isn't given.
    next = () => Promise.resolve(release('v1.1.0', 'http://example.com/release'));
    expect(await feed.check('1.0.0')).toEqual({ state: 'available', latest: '1.1.0', url: null });

    // A tag it can't read, a body that isn't JSON, a redirect or another status: unavailable.
    const unreadable: (() => Response)[] = [
      () => release('nightly'),
      () => release('v1.2.3.4'),
      () => release(12),
      () => new Response('{"tag_name": "v1', { status: 200 }),
      () => new Response(null, { status: 302, headers: { location: 'https://evil.example/' } }),
      () => new Response('{}', { status: 404 }),
      () => new Response('{}', { status: 403 }),
    ];
    for (const [index, make] of unreadable.entries()) {
      next = () => Promise.resolve(make());
      expect(await feed.check('1.0.0'), String(index)).toEqual({
        state: 'unavailable',
        latest: null,
        url: null,
      });
    }

    // A network failure is offline.
    next = () => Promise.reject(new TypeError('fetch failed'));
    expect(await feed.check('1.0.0')).toEqual({ state: 'offline', latest: null, url: null });

    // It stops reading at 1 MiB, and gives up on a body that says it is bigger.
    let pulled = 0;
    let cancelled = false;
    next = () =>
      Promise.resolve(
        new Response(
          new ReadableStream<Uint8Array>({
            pull(controller) {
              pulled += 64 * 1024;
              controller.enqueue(new Uint8Array(64 * 1024).fill(32));
            },
            cancel() {
              cancelled = true;
            },
          }),
          { status: 200 },
        ),
      );
    expect(await feed.check('1.0.0')).toMatchObject({ state: 'unavailable' });
    expect(pulled).toBeLessThanOrEqual(1024 * 1024 + 2 * 64 * 1024);
    expect(cancelled).toBe(true);
    next = () =>
      Promise.resolve(
        new Response('{}', { status: 200, headers: { 'content-length': String(2 * 1024 * 1024) } }),
      );
    expect(await feed.check('1.0.0')).toMatchObject({ state: 'unavailable' });

    // No URL yet, an http one, or no installed version: unavailable, and nothing goes out.
    const before = calls.length;
    for (const [url, installed] of [
      [null, '1.0.0'],
      ['http://api.github.com/repos/example/rampart/releases/latest', '1.0.0'],
      ['not a url', '1.0.0'],
      [FEED, null],
    ] as const) {
      expect(await createUpdateFeed({ url, fetch }).check(installed), String(url)).toEqual({
        state: 'unavailable',
        latest: null,
        url: null,
      });
    }
    expect(calls).toHaveLength(before);
  });

  it('the update check stops waiting after 10 s', async () => {
    vi.useFakeTimers();
    const { fetch, calls } = fakeFetch(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => {
            reject(new DOMException('The operation was aborted.', 'AbortError'));
          });
        }),
    );
    const checking = createUpdateFeed({ url: FEED, fetch }).check('1.0.0');
    await vi.advanceTimersByTimeAsync(9_999);
    expect(calls[0]?.init.signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await checking).toEqual({ state: 'offline', latest: null, url: null });
    expect(calls[0]?.init.signal?.aborted).toBe(true);
  });
});
