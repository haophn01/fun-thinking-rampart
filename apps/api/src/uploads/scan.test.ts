import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../app';
import type { ApiDeps } from '../routes';
import type { OpsMachine } from '../ops/status';
import { createHarness } from '../testing/harness';
import {
  CONTENT_NAME_PREFIX,
  LOAD_RETRY_MS,
  MALWARE_THREAT,
  NOT_READY_HRESULT,
  NOT_READY_RETRIES,
  NOT_READY_RETRY_MS,
  NOT_WINDOWS,
  POLICY_THREAT,
  SCAN_TIMEOUT_MS,
  STILL_BUSY,
  TOO_SLOW,
  createScanner,
  hresultHex,
  type AmsiAnswer,
  type AmsiBinding,
  type AntivirusFacts,
  type AntivirusInfo,
  type ScanResult,
} from './scan';
import { eicarBytes, eicarText } from './testing/eicar';
import { EICAR_THREAT, createFakeScanner } from './testing/fake-scanner';

// The api routes' deps as buildApp hands them over, so the seams can be seen end to end.
const seen = vi.hoisted(() => ({ deps: [] as ApiDeps[] }));
vi.mock('../ops/routes', async (importOriginal) => {
  const original = await importOriginal<typeof import('../ops/routes')>();
  return {
    ...original,
    registerOpsRoutes: (api: Parameters<typeof original.registerOpsRoutes>[0], deps: ApiDeps) => {
      seen.deps.push(deps);
      original.registerOpsRoutes(api, deps);
    },
  };
});

const CLEAN: ScanResult = { kind: 'clean' };

/**
 * What `info` answers. Called through `.call` because the pg-port seam scanner (src/db/seam.test.ts)
 * reads any call of a method named get with no arguments as a SQLite call, and the contract
 * names this method get.
 */
const factsOf = (info: AntivirusInfo | undefined) => info?.get.call(info);
const text = (value: string) => new TextEncoder().encode(value);

/** A promise and the hands that settle it. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** A binding whose every call is recorded and answered by `answer` (by default S_OK, clean). */
function fakeBinding(answer: (call: number) => Promise<AmsiAnswer> = () => ok(0)) {
  const calls: { bytes: Uint8Array; contentName: string }[] = [];
  const binding: AmsiBinding = {
    scanBuffer(bytes, contentName) {
      calls.push({ bytes, contentName });
      return answer(calls.length);
    },
  };
  return { binding, calls };
}

const ok = (result: number, hr = 0): Promise<AmsiAnswer> => Promise.resolve({ hr, result });

/** A scanner on Windows over `binding`, loaded on the first scan. */
function windowsScanner(binding: AmsiBinding, now: () => number = () => 0) {
  return createScanner({ platform: 'win32', load: () => Promise.resolve(binding), now });
}

/** Lets every settled promise run its callbacks. */
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

describe('AMSI answers become scan results', () => {
  it('clean, the policy range and malware', async () => {
    const cases: [number, ScanResult][] = [
      [0, CLEAN],
      [1, CLEAN],
      [16384, { kind: 'threat', threat: POLICY_THREAT }],
      [16385, { kind: 'threat', threat: POLICY_THREAT }],
      [20479, { kind: 'threat', threat: POLICY_THREAT }],
      [32768, { kind: 'threat', threat: MALWARE_THREAT }],
      [32769, { kind: 'threat', threat: MALWARE_THREAT }],
      [2_147_483_647, { kind: 'threat', threat: MALWARE_THREAT }],
    ];
    for (const [result, expected] of cases) {
      const { binding } = fakeBinding(() => ok(result));
      expect(await windowsScanner(binding).scan(text('a'), 'a.txt'), String(result)).toEqual(
        expected,
      );
    }
    expect(POLICY_THREAT).toBe("Blocked by your antivirus's policy");
    expect(MALWARE_THREAT).toBe('Malware found');
  });

  it('a result outside the ranges AMSI names is never read as clean', async () => {
    // AMSI names 0–1 (clean), 16384–20479 (blocked by policy) and 32768 up (malware). Anything
    // else is unknown: the file wasn't shown to be clean, so it counts as not checked.
    for (const result of [2, 16383, 20480, 32767, -1]) {
      const { binding } = fakeBinding(() => ok(result));
      expect(await windowsScanner(binding).scan(text('a'), 'a.txt'), String(result)).toEqual({
        kind: 'unavailable',
        reason: `the antivirus gave an answer Rampart doesn't know (${String(result)})`,
      });
    }
  });

  it('a failing HRESULT is unavailable, naming it in hex', async () => {
    // Signed, as koffi gives a `long`, and unsigned, as a caller might: the same code.
    for (const hr of [-2147024891, 0x80070005]) {
      const { binding } = fakeBinding(() => ok(0, hr));
      expect(await windowsScanner(binding).scan(text('a'), 'a.txt')).toEqual({
        kind: 'unavailable',
        reason: 'the antivirus answered 0x80070005',
      });
    }
    expect(hresultHex(-2147024809)).toBe('0x80070057');
    expect(hresultHex(0x8000ffff)).toBe('0x8000FFFF');
    expect(hresultHex(1)).toBe('0x00000001');
    // S_FALSE is a success: the result decides.
    const { binding } = fakeBinding(() => ok(32768, 1));
    expect(await windowsScanner(binding).scan(text('a'), 'a.txt')).toEqual({
      kind: 'threat',
      threat: MALWARE_THREAT,
    });
  });

  it('a call that throws is unavailable, naming why', async () => {
    const { binding } = fakeBinding(() => Promise.reject(new Error('bad argument')));
    expect(await windowsScanner(binding).scan(text('a'), 'a.txt')).toEqual({
      kind: 'unavailable',
      reason: 'the antivirus could not be asked: bad argument',
    });
  });

  it('the bytes go as they are, named as a Rampart upload', async () => {
    const { binding, calls } = fakeBinding();
    const bytes = text('the file');
    const long = `${'n'.repeat(250)}.pdf`;
    const scanner = windowsScanner(binding);
    await scanner.scan(bytes, 'Policy – access control.pdf');
    await scanner.scan(new Uint8Array(0), long);
    expect(calls[0]?.bytes).toBe(bytes);
    expect(calls[0]?.contentName).toBe('Rampart upload: Policy – access control.pdf');
    expect(calls[1]?.bytes.length).toBe(0);
    expect(calls[1]?.contentName).toBe(`${CONTENT_NAME_PREFIX}${long}`);
  });
});

describe('one scan at a time', () => {
  it('two scans at once run one after the other, in arrival order', async () => {
    const answers = [deferred<AmsiAnswer>(), deferred<AmsiAnswer>(), deferred<AmsiAnswer>()];
    const { binding, calls } = fakeBinding((call) => answers[call - 1]?.promise ?? ok(0));
    const scanner = windowsScanner(binding);
    const first = scanner.scan(text('1'), 'one.txt');
    const second = scanner.scan(text('2'), 'two.txt');
    const third = scanner.scan(text('3'), 'three.txt');
    await flush();
    // Only the first reached the antivirus; the others wait their turn.
    expect(calls.map((call) => call.contentName)).toEqual(['Rampart upload: one.txt']);
    answers[0]?.resolve({ hr: 0, result: 32768 });
    expect(await first).toEqual({ kind: 'threat', threat: MALWARE_THREAT });
    await flush();
    expect(calls.map((call) => call.contentName)).toEqual([
      'Rampart upload: one.txt',
      'Rampart upload: two.txt',
    ]);
    answers[1]?.resolve({ hr: 0, result: 1 });
    answers[2]?.resolve({ hr: 0, result: 16384 });
    expect(await second).toEqual(CLEAN);
    expect(await third).toEqual({ kind: 'threat', threat: POLICY_THREAT });
    expect(calls).toHaveLength(3);
  });

  it('a failed scan never stops the next one', async () => {
    const { binding } = fakeBinding((call) =>
      call === 1 ? Promise.reject(new Error('boom')) : ok(0),
    );
    const scanner = windowsScanner(binding);
    const first = scanner.scan(text('1'), 'one.txt');
    const second = scanner.scan(text('2'), 'two.txt');
    expect((await first).kind).toBe('unavailable');
    expect(await second).toEqual(CLEAN);
  });
});

describe('the time limit', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('a hung call answers unavailable at the limit; others meanwhile answer still busy', async () => {
    expect(SCAN_TIMEOUT_MS).toBe(30_000);
    expect(TOO_SLOW).toBe('the antivirus took longer than 30 s');
    expect(STILL_BUSY).toBe('the antivirus is still busy with an earlier file');
    const hung = deferred<AmsiAnswer>();
    const { binding, calls } = fakeBinding((call) => (call === 1 ? hung.promise : ok(32768)));
    const scanner = windowsScanner(binding);
    let answered: ScanResult | null = null;
    const first = scanner.scan(text('1'), 'slow.pdf').then((result) => (answered = result));
    // Queued behind it before the limit: it waits, then finds the antivirus still busy.
    const queued = scanner.scan(text('2'), 'queued.pdf');
    await vi.advanceTimersByTimeAsync(SCAN_TIMEOUT_MS - 1);
    expect(answered).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(await first).toEqual({ kind: 'unavailable', reason: TOO_SLOW });
    expect(await queued).toEqual({ kind: 'unavailable', reason: STILL_BUSY });

    // While the call hasn't returned, every scan answers at once, without reaching AMSI.
    expect(await scanner.scan(text('3'), 'later.pdf')).toEqual({
      kind: 'unavailable',
      reason: STILL_BUSY,
    });
    await vi.advanceTimersByTimeAsync(10 * SCAN_TIMEOUT_MS);
    expect(await scanner.scan(text('4'), 'much-later.pdf')).toEqual({
      kind: 'unavailable',
      reason: STILL_BUSY,
    });
    expect(calls).toHaveLength(1);

    // When it returns (its late answer is dropped), scanning resumes.
    hung.resolve({ hr: 0, result: 0 });
    await vi.advanceTimersByTimeAsync(0);
    expect(await scanner.scan(text('5'), 'next.pdf')).toEqual({
      kind: 'threat',
      threat: MALWARE_THREAT,
    });
    expect(calls).toHaveLength(2);
  });

  it('the limit counts from each scan’s own start', async () => {
    const answers = [deferred<AmsiAnswer>(), deferred<AmsiAnswer>()];
    const { binding } = fakeBinding((call) => answers[call - 1]?.promise ?? ok(0));
    const scanner = windowsScanner(binding);
    const first = scanner.scan(text('1'), 'one.pdf');
    let second: ScanResult | null = null;
    const secondDone = scanner.scan(text('2'), 'two.pdf').then((result) => (second = result));
    await vi.advanceTimersByTimeAsync(SCAN_TIMEOUT_MS - 1_000);
    answers[0]?.resolve({ hr: 0, result: 0 });
    expect(await first).toEqual(CLEAN);
    // The second started 29 s in: its own 30 s run from there.
    await vi.advanceTimersByTimeAsync(SCAN_TIMEOUT_MS - 1);
    expect(second).toBeNull();
    answers[1]?.resolve({ hr: 0, result: 1 });
    await secondDone;
    expect(second).toEqual(CLEAN);
  });

  it('a hung call that later fails also lets scanning resume', async () => {
    const hung = deferred<AmsiAnswer>();
    const { binding } = fakeBinding((call) => (call === 1 ? hung.promise : ok(0)));
    const scanner = windowsScanner(binding);
    const first = scanner.scan(text('1'), 'slow.pdf');
    await vi.advanceTimersByTimeAsync(SCAN_TIMEOUT_MS);
    expect(await first).toEqual({ kind: 'unavailable', reason: TOO_SLOW });
    hung.reject(new Error('gone'));
    await vi.advanceTimersByTimeAsync(0);
    expect(await scanner.scan(text('2'), 'next.pdf')).toEqual(CLEAN);
  });

  it('a load that hangs counts against the limit too', async () => {
    const loading = deferred<AmsiBinding>();
    let loads = 0;
    const scanner = createScanner({
      platform: 'win32',
      load: () => {
        loads += 1;
        return loading.promise;
      },
      now: () => 0,
    });
    const first = scanner.scan(text('1'), 'one.pdf');
    await vi.advanceTimersByTimeAsync(SCAN_TIMEOUT_MS);
    expect(await first).toEqual({ kind: 'unavailable', reason: TOO_SLOW });
    expect(await scanner.scan(text('2'), 'two.pdf')).toEqual({
      kind: 'unavailable',
      reason: STILL_BUSY,
    });
    loading.resolve(fakeBinding(() => ok(0)).binding);
    await vi.advanceTimersByTimeAsync(0);
    expect(await scanner.scan(text('3'), 'three.pdf')).toEqual(CLEAN);
    expect(loads).toBe(1);
  });
});

describe('an antivirus that is not ready yet', () => {
  // HRESULT_FROM_WIN32(ERROR_NOT_READY), signed as koffi gives a `long`.
  const NOT_READY = -2147024875;
  const notReady = { kind: 'unavailable', reason: 'the antivirus answered 0x80070015' };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** Scans once, letting every retry wait pass; resolves with the answer. */
  async function scanThrough(scanner: ReturnType<typeof windowsScanner>): Promise<ScanResult> {
    const answer = scanner.scan(text('a'), 'a.txt');
    await vi.advanceTimersByTimeAsync(NOT_READY_RETRIES * NOT_READY_RETRY_MS);
    return answer;
  }

  it('asks again after a short wait, and a clean answer then is clean', async () => {
    expect(NOT_READY_HRESULT).toBe(0x80070015);
    expect(NOT_READY_RETRIES).toBe(2);
    expect(NOT_READY_RETRY_MS).toBe(250);
    const { binding, calls } = fakeBinding((call) => (call === 1 ? ok(0, NOT_READY) : ok(0)));
    const scanner = windowsScanner(binding);
    let answered: ScanResult | null = null;
    const answer = scanner.scan(text('a'), 'a.txt').then((result) => (answered = result));
    await vi.advanceTimersByTimeAsync(NOT_READY_RETRY_MS - 1);
    // Not asked again before the wait is over.
    expect(calls).toHaveLength(1);
    expect(answered).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    await answer;
    expect(answered).toEqual(CLEAN);
    expect(calls).toHaveLength(2);
    // The same bytes and name each time.
    expect(calls[1]?.bytes).toBe(calls[0]?.bytes);
    expect(calls[1]?.contentName).toBe(calls[0]?.contentName);
  });

  it('a threat on the last try is a threat; unsigned and signed codes are the same', async () => {
    const { binding, calls } = fakeBinding((call) =>
      call === 1 ? ok(0, NOT_READY) : call === 2 ? ok(0, 0x80070015) : ok(32768),
    );
    expect(await scanThrough(windowsScanner(binding))).toEqual({
      kind: 'threat',
      threat: MALWARE_THREAT,
    });
    expect(calls).toHaveLength(1 + NOT_READY_RETRIES);
  });

  it('not ready every time stays unavailable, naming the code, well inside the limit', async () => {
    const { binding, calls } = fakeBinding(() => ok(0, NOT_READY));
    const scanner = windowsScanner(binding);
    let answered: ScanResult | null = null;
    const answer = scanner.scan(text('a'), 'a.txt').then((result) => (answered = result));
    await vi.advanceTimersByTimeAsync(NOT_READY_RETRIES * NOT_READY_RETRY_MS - 1);
    expect(answered).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    await answer;
    expect(answered).toEqual(notReady);
    expect(calls).toHaveLength(1 + NOT_READY_RETRIES);
    expect(NOT_READY_RETRIES * NOT_READY_RETRY_MS).toBeLessThan(SCAN_TIMEOUT_MS / 10);
    // The next scan starts over with its own tries.
    expect(await scanThrough(scanner)).toEqual(notReady);
    expect(calls).toHaveLength(2 * (1 + NOT_READY_RETRIES));
  });

  it('any other failing code is not asked again', async () => {
    // E_ACCESSDENIED, E_INVALIDARG, E_FAIL, E_UNEXPECTED, ERROR_BUSY, and ERROR_NOT_READY's
    // neighbours.
    for (const hr of [
      0x80070005, 0x80070057, 0x80004005, 0x8000ffff, 0x800700aa, 0x80070014, 0x80070016,
    ]) {
      const { binding, calls } = fakeBinding(() => ok(0, hr));
      expect(await scanThrough(windowsScanner(binding))).toEqual({
        kind: 'unavailable',
        reason: `the antivirus answered ${hresultHex(hr)}`,
      });
      expect(calls, hresultHex(hr)).toHaveLength(1);
    }
    // Nor a result Rampart doesn't know, nor a call that throws.
    const unknown = fakeBinding(() => ok(2));
    expect((await scanThrough(windowsScanner(unknown.binding))).kind).toBe('unavailable');
    expect(unknown.calls).toHaveLength(1);
    const thrown = fakeBinding(() => Promise.reject(new Error('boom')));
    expect((await scanThrough(windowsScanner(thrown.binding))).kind).toBe('unavailable');
    expect(thrown.calls).toHaveLength(1);
  });

  it('not ready, then another failure, names the other failure', async () => {
    const { binding, calls } = fakeBinding((call) =>
      call === 1 ? ok(0, NOT_READY) : call === 2 ? ok(0, 0x80070005) : ok(0),
    );
    expect(await scanThrough(windowsScanner(binding))).toEqual({
      kind: 'unavailable',
      reason: 'the antivirus answered 0x80070005',
    });
    expect(calls).toHaveLength(2);
  });

  it('not ready, then a call that throws, names the throw', async () => {
    const { binding, calls } = fakeBinding((call) =>
      call === 1 ? ok(0, NOT_READY) : Promise.reject(new Error('gone')),
    );
    expect(await scanThrough(windowsScanner(binding))).toEqual({
      kind: 'unavailable',
      reason: 'the antivirus could not be asked: gone',
    });
    expect(calls).toHaveLength(2);
  });

  it('the next scan waits for every try of the one before it', async () => {
    const { binding, calls } = fakeBinding((call) => (call === 1 ? ok(0, NOT_READY) : ok(0)));
    const scanner = windowsScanner(binding);
    const first = scanner.scan(text('1'), 'one.txt');
    const second = scanner.scan(text('2'), 'two.txt');
    await vi.advanceTimersByTimeAsync(NOT_READY_RETRY_MS - 1);
    expect(calls.map((call) => call.contentName)).toEqual(['Rampart upload: one.txt']);
    await vi.advanceTimersByTimeAsync(1);
    expect(await first).toEqual(CLEAN);
    expect(await second).toEqual(CLEAN);
    expect(calls.map((call) => call.contentName)).toEqual([
      'Rampart upload: one.txt',
      'Rampart upload: one.txt',
      'Rampart upload: two.txt',
    ]);
  });

  it('a scan past its limit while waiting to ask again is not asked again', async () => {
    const slow = deferred<AmsiAnswer>();
    const { binding, calls } = fakeBinding((call) => (call === 1 ? slow.promise : ok(0)));
    const scanner = windowsScanner(binding);
    const first = scanner.scan(text('1'), 'slow.pdf');
    // The first try answers not ready just before the limit; the wait runs past it.
    await vi.advanceTimersByTimeAsync(SCAN_TIMEOUT_MS - 100);
    slow.resolve({ hr: NOT_READY, result: -1 });
    await vi.advanceTimersByTimeAsync(100);
    expect(await first).toEqual({ kind: 'unavailable', reason: TOO_SLOW });
    expect(await scanner.scan(text('2'), 'two.pdf')).toEqual({
      kind: 'unavailable',
      reason: STILL_BUSY,
    });
    await vi.advanceTimersByTimeAsync(NOT_READY_RETRIES * NOT_READY_RETRY_MS);
    expect(calls).toHaveLength(1);
    // Its wait over, it asks nothing more, and scanning resumes.
    expect(await scanner.scan(text('3'), 'three.pdf')).toEqual(CLEAN);
    expect(calls).toHaveLength(2);
  });
});

describe('loading the binding', () => {
  afterEach(() => {
    vi.doUnmock('koffi');
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('a failed load is unavailable, not retried at 59 s, retried at 60 s', async () => {
    expect(LOAD_RETRY_MS).toBe(60_000);
    let clock = 1_000_000;
    let loads = 0;
    const { binding } = fakeBinding(() => ok(0));
    const scanner = createScanner({
      platform: 'win32',
      now: () => clock,
      load: () => {
        loads += 1;
        return loads === 1
          ? Promise.reject(new Error('amsi.dll could not be found'))
          : Promise.resolve(binding);
      },
    });
    const reason = "the antivirus couldn't be reached: amsi.dll could not be found";
    expect(await scanner.scan(text('1'), 'a.txt')).toEqual({ kind: 'unavailable', reason });
    clock += 59_000;
    expect(await scanner.scan(text('2'), 'a.txt')).toEqual({ kind: 'unavailable', reason });
    clock += 999;
    expect(await scanner.scan(text('3'), 'a.txt')).toEqual({ kind: 'unavailable', reason });
    expect(loads).toBe(1);
    clock += 1;
    expect(await scanner.scan(text('4'), 'a.txt')).toEqual(CLEAN);
    expect(loads).toBe(2);
    // Loaded once, it stays loaded: AmsiInitialize runs once.
    clock += 10 * LOAD_RETRY_MS;
    expect(await scanner.scan(text('5'), 'a.txt')).toEqual(CLEAN);
    expect(loads).toBe(2);
  });

  it('a second failure starts a new 60 s wait', async () => {
    let clock = 0;
    let loads = 0;
    const scanner = createScanner({
      platform: 'win32',
      now: () => clock,
      load: () => {
        loads += 1;
        return Promise.reject(new Error(`try ${String(loads)}`));
      },
    });
    await scanner.scan(text('1'), 'a.txt');
    clock = 60_000;
    expect(await scanner.scan(text('2'), 'a.txt')).toEqual({
      kind: 'unavailable',
      reason: "the antivirus couldn't be reached: try 2",
    });
    clock = 119_999;
    await scanner.scan(text('3'), 'a.txt');
    expect(loads).toBe(2);
    clock = 120_000;
    await scanner.scan(text('4'), 'a.txt');
    expect(loads).toBe(3);
  });

  it('off Windows nothing loads', async () => {
    let loads = 0;
    for (const platform of ['linux', 'darwin'] as const) {
      const scanner = createScanner({
        platform,
        load: () => {
          loads += 1;
          return Promise.resolve(fakeBinding().binding);
        },
      });
      expect(await scanner.scan(eicarBytes(), 'a.txt')).toEqual({
        kind: 'unavailable',
        reason: NOT_WINDOWS,
      });
    }
    expect(NOT_WINDOWS).toBe('not Windows');
    expect(loads).toBe(0);
  });

  it('importing scan.ts loads no koffi; the first scan on Windows does', async () => {
    let imports = 0;
    const opened: string[] = [];
    vi.doMock('koffi', () => {
      imports += 1;
      return {
        default: {
          load: (path: string) => {
            opened.push(path);
            throw new Error('no amsi.dll in this test');
          },
        },
      };
    });
    vi.resetModules();
    const scan = await import('./scan');
    await import('./amsi');
    expect(imports).toBe(0);
    expect(await scan.createScanner({ platform: 'linux' }).scan(text('a'), 'a.txt')).toEqual({
      kind: 'unavailable',
      reason: NOT_WINDOWS,
    });
    expect(imports).toBe(0);
    // The same on every OS: SystemRoot is set here, as on Windows, or unset, as elsewhere.
    // Without it (Linux CI), the default load refuses before koffi is imported.
    vi.stubEnv('SystemRoot', undefined);
    vi.stubEnv('SYSTEMROOT', undefined);
    expect(await scan.createScanner({ platform: 'win32' }).scan(text('a'), 'a.txt')).toEqual({
      kind: 'unavailable',
      reason: "the antivirus couldn't be reached: SystemRoot is not set to a plain Windows folder",
    });
    expect(imports).toBe(0);
    // With it, the default load on Windows imports koffi and opens amsi.dll only now.
    vi.stubEnv('SystemRoot', 'C:\\Windows');
    expect(await scan.createScanner({ platform: 'win32' }).scan(text('a'), 'a.txt')).toEqual({
      kind: 'unavailable',
      reason: "the antivirus couldn't be reached: no amsi.dll in this test",
    });
    expect(imports).toBe(1);
    expect(opened).toEqual(['C:\\Windows\\System32\\amsi.dll']);
  });

  it('only amsi.ts imports koffi', () => {
    const root = fileURLToPath(new URL('../../../../', import.meta.url));
    const skipped = new Set(['node_modules', 'dist', '.cache', 'out', 'coverage', 'test-results']);
    const importsKoffi =
      /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*)['"]koffi(?:\/[^'"]*)?['"]/;
    const found: string[] = [];
    const visit = (folder: string) => {
      for (const entry of readdirSync(join(root, folder), { withFileTypes: true })) {
        if (skipped.has(entry.name) || entry.isSymbolicLink()) continue;
        const path = `${folder}/${entry.name}`;
        if (entry.isDirectory()) visit(path);
        // Test files only hold it as fixture text (a fake bundle's import), and never ship.
        else if (
          /\.(?:[cm]?[jt]sx?)$/.test(entry.name) &&
          !/\.test\.[cm]?[jt]sx?$/.test(entry.name)
        ) {
          if (importsKoffi.test(readFileSync(join(root, path), 'utf8'))) found.push(path);
        }
      }
    };
    for (const folder of ['apps', 'packages', 'tests', 'e2e', 'scripts', 'installer']) {
      visit(folder);
    }
    expect(found).toEqual(['apps/api/src/uploads/amsi.ts']);
  });
});

describe('the fake scanner', () => {
  it('the EICAR builder makes the standard test file', () => {
    // The SHA-256 of the 68-byte EICAR test string, as antivirus vendors publish it.
    expect(eicarText()).toHaveLength(68);
    expect(createHash('sha256').update(eicarBytes()).digest('hex')).toBe(
      '275a021bbfb6489e54d471899f7db9d1663fc695ec2fe2a2c4538aabf651fd0f',
    );
  });

  it('threat for EICAR bytes, clean for EICAR inside other bytes', async () => {
    const fake = createFakeScanner();
    const eicar = eicarBytes();
    const threat = { kind: 'threat', threat: EICAR_THREAT };
    expect(EICAR_THREAT).toBe('EICAR test file');
    expect(await fake.scan(eicar, 'eicar.com')).toEqual(threat);
    const followed = new Uint8Array([...eicar, ...text('\r\n trailing')]);
    expect(await fake.scan(followed, 'eicar.txt')).toEqual(threat);
    const inside = new Uint8Array([...text('%PDF-1.7\n'), ...eicar]);
    expect(await fake.scan(inside, 'report.pdf')).toEqual(CLEAN);
    expect(await fake.scan(eicar.slice(0, 67), 'short.txt')).toEqual(CLEAN);
    expect(await fake.scan(new Uint8Array(0), 'empty.txt')).toEqual(CLEAN);
    expect(await fake.scan(text('plain words'), 'plain.txt')).toEqual(CLEAN);
    expect(fake.calls.map((call) => call.contentName)).toEqual([
      'eicar.com',
      'eicar.txt',
      'report.pdf',
      'short.txt',
      'empty.txt',
      'plain.txt',
    ]);
    expect(fake.calls[0]?.bytes).toBe(eicar);
  });

  it('a set answer: next once, always until cleared, next before always', async () => {
    const fake = createFakeScanner();
    const unavailable: ScanResult = { kind: 'unavailable', reason: 'testing' };
    const malware: ScanResult = { kind: 'threat', threat: MALWARE_THREAT };
    fake.next(malware);
    fake.next(unavailable);
    expect(await fake.scan(text('a'), 'a')).toEqual(malware);
    expect(await fake.scan(text('a'), 'a')).toEqual(unavailable);
    expect(await fake.scan(text('a'), 'a')).toEqual(CLEAN);
    fake.always(unavailable);
    fake.next(malware);
    expect(await fake.scan(text('a'), 'a')).toEqual(malware);
    expect(await fake.scan(eicarBytes(), 'a')).toEqual(unavailable);
    expect(await fake.scan(text('a'), 'a')).toEqual(unavailable);
    fake.always(null);
    expect(await fake.scan(text('a'), 'a')).toEqual(CLEAN);
    expect(fake.calls).toHaveLength(7);
  });

  it('a hang holds every scan until released', async () => {
    const fake = createFakeScanner();
    const release = fake.hang();
    let first: ScanResult | null = null;
    let second: ScanResult | null = null;
    const done = [
      fake.scan(text('a'), 'a').then((result) => (first = result)),
      fake.scan(eicarBytes(), 'b').then((result) => (second = result)),
    ];
    await flush();
    expect(first).toBeNull();
    expect(second).toBeNull();
    expect(fake.calls).toHaveLength(2);
    release();
    await Promise.all(done);
    expect(first).toEqual(CLEAN);
    expect(second).toEqual({ kind: 'threat', threat: EICAR_THREAT });
    // Released, scans answer at once again; a release can also give the held scans an answer.
    expect(await fake.scan(text('c'), 'c')).toEqual(CLEAN);
    const again = fake.hang();
    const held = fake.scan(text('d'), 'd');
    again({ kind: 'unavailable', reason: STILL_BUSY });
    expect(await held).toEqual({ kind: 'unavailable', reason: STILL_BUSY });
  });
});

describe('the harness seams', () => {
  beforeEach(() => {
    seen.deps.length = 0;
  });

  const SET: AntivirusFacts = {
    products: [
      { name: 'Norton 360', on: true },
      { name: 'Windows Defender', on: false },
    ],
    productsError: null,
    defender: { active: false, sampleConsent: 1, error: null },
    checkedAt: '2026-12-12T09:00:00.000Z',
  };

  it('createHarness() scans with the fake, and h.antivirus.set changes the stub', async () => {
    const h = await createHarness();
    try {
      // The app's routes get the harness's own fake and stub (registered when the app is ready).
      await h.app.ready();
      expect(seen.deps).toHaveLength(1);
      expect(seen.deps[0]?.scanner).toBe(h.scanner);
      expect(seen.deps[0]?.antivirus).toBe(h.antivirus);
      expect(await seen.deps[0]?.scanner.scan(eicarBytes(), 'eicar.txt')).toEqual({
        kind: 'threat',
        threat: EICAR_THREAT,
      });
      expect(await h.scanner.scan(text('fine'), 'fine.txt')).toEqual(CLEAN);
      expect(h.scanner.calls.map((call) => call.contentName)).toEqual(['eicar.txt', 'fine.txt']);

      // The stub reads nothing until a suite sets what it answers.
      expect(await factsOf(h.antivirus)).toEqual({
        products: [],
        productsError: 'not read',
        defender: { active: null, sampleConsent: null, error: 'not read' },
        checkedAt: h.clock.now().toISOString(),
      });
      h.antivirus.set(SET);
      expect(await factsOf(seen.deps[0]?.antivirus)).toEqual(SET);

      // A restart keeps both.
      const next = await h.reopen();
      try {
        await next.app.ready();
        expect(next.scanner).toBe(h.scanner);
        expect(seen.deps.at(-1)?.scanner).toBe(h.scanner);
        expect(await factsOf(next.antivirus)).toEqual(SET);
      } finally {
        await next.close();
      }
    } finally {
      await h.close();
    }
  });

  it('a suite can pass its own fake and stub', async () => {
    const scanner = createFakeScanner();
    scanner.always({ kind: 'unavailable', reason: 'testing' });
    const h = await createHarness({ scanner });
    try {
      await h.app.ready();
      expect(h.scanner).toBe(scanner);
      expect(seen.deps[0]?.scanner).toBe(scanner);
    } finally {
      await h.close();
    }
  });

  it('buildApp defaults to the real scanner and the real antivirus probe', async () => {
    const h = await createHarness();
    const at = new Date('2026-12-12T10:00:00.000Z');
    // Off Windows the real probe runs nothing and says so; on Windows it would ask PowerShell.
    const linux: OpsMachine = {
      platform: 'linux',
      runProbe: () => Promise.reject(new Error('the PC probe is not part of this')),
    };
    const app = buildApp({
      config: h.config,
      db: h.db,
      now: () => at,
      store: h.store,
      machine: linux,
    });
    try {
      await app.ready();
      const deps = seen.deps.at(-1);
      expect(deps?.scanner).not.toBe(h.scanner);
      expect(typeof deps?.scanner.scan).toBe('function');
      expect(deps?.antivirus).not.toBe(h.antivirus);
      expect(await factsOf(deps?.antivirus)).toEqual({
        products: [],
        productsError: 'not Windows',
        defender: { active: null, sampleConsent: null, error: 'not Windows' },
        checkedAt: at.toISOString(),
      });
    } finally {
      await app.close();
      await h.close();
    }
  });
});
