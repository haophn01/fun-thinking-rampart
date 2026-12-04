import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../config';
import {
  STATUS_CHECKS,
  bannedWordsIn,
  statusResponseSchema,
  type StatusCheck,
  type StatusResponse,
} from '../contract';
import { createHarness, type Client, type Harness, type HarnessOptions } from '../testing/harness';
import { NOT_CHECKED_YET_LINE, answerFor, createStatusChecks, type OpsMachine } from './status';

const STATUS = '/api/ops/status';
const FRESH = '/api/ops/status?fresh=true';
const MINUTE = 60_000;

const CARL = {
  email: 'carl@example.com',
  displayName: 'Carl Contributor',
  role: 'contributor',
  password: 'contributor password',
} as const;

const harnesses: Harness[] = [];
let root = '';

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'rampart-status-'));
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

afterEach(async () => {
  vi.useRealTimers();
  for (const made of harnesses.splice(0)) await made.close();
});

/** What the PC probe prints for these answers (see probes.ts). */
function pcSays(bitlocker: string | null, categories: string[]): string {
  return JSON.stringify({
    bitlocker,
    bitlockerError: null,
    profiles: categories.map((category, i) => ({ alias: `Adapter ${String(i)}`, category })),
    profilesError: null,
  });
}

type Answer = string | (() => Promise<string>);

/**
 * A fake PC: its probe prints `answer` (or what it gives), which a test may change between runs;
 * it keeps each call.
 */
interface FakePc {
  answer: Answer;
  calls: { dataDir: string; signal: AbortSignal }[];
  machine: OpsMachine;
}

function fakePc(first: Answer, platform: NodeJS.Platform = 'win32'): FakePc {
  const calls: FakePc['calls'] = [];
  const pc: FakePc = {
    answer: first,
    calls,
    machine: {
      platform,
      runProbe: (dataDir, signal) => {
        calls.push({ dataDir, signal });
        const { answer } = pc;
        return typeof answer === 'string' ? Promise.resolve(answer) : answer();
      },
    },
  };
  return pc;
}

/** The status once the PC answers `answer`: 10 s on, so `fresh` runs the probe again. */
async function after(h: Harness, admin: Client, pc: FakePc, answer: Answer) {
  pc.answer = answer;
  h.clock.advance(10_000);
  return statusOf(await admin.get(FRESH));
}

let folders = 0;
/** A data folder with an install.json as Setup writes it. */
function dataFolder(record: Record<string, unknown> = {}): string {
  folders += 1;
  const dir = join(root, `data-${String(folders)}`);
  mkdirSync(join(dir, 'config'), { recursive: true });
  writeFileSync(
    join(dir, 'config', 'install.json'),
    JSON.stringify({
      schema: 1,
      dataDir: dir,
      version: '1.0.0',
      ports: { https: 443, app: 41080, postgres: 41180 },
      serverNames: ['SHOP-PC', 'shop-pc.local', '192.168.1.20'],
      database: { name: 'rampart', owner: 'rampart_owner', app: 'rampart_app' },
      ...record,
    }),
  );
  return dir;
}

const installedEnv = (dir: string) => ({ INSTALLED: 'true', RAMPART_DATA_DIR: dir });

async function world(
  machine: OpsMachine,
  options: HarnessOptions = {},
): Promise<{ h: Harness; admin: Client }> {
  const h = await createHarness({ ...options, machine });
  harnesses.push(h);
  const admin = await h.setupAdmin();
  return { h, admin };
}

function statusOf(response: LightMyRequestResponse): StatusResponse {
  expect(response.statusCode, response.body).toBe(200);
  return statusResponseSchema.parse(response.json());
}

const checkOf = (status: StatusResponse, id: StatusCheck['id']) => {
  const check = status.checks.find((one) => one.id === id);
  if (check === undefined) throw new Error(`no ${id} check`);
  return check;
};

const statesOf = (status: StatusResponse) =>
  Object.fromEntries(status.checks.map((check) => [check.id, check.state]));

// stand-in for A4: the four backup and update checks aren't built yet, so they are always —.
const NOT_YET = {
  backup: 'na',
  'backup-test': 'na',
  'recovery-sheet': 'na',
  updates: 'na',
} as const;

const check = (id: StatusCheck['id'], state: StatusCheck['state']): StatusCheck => ({
  id,
  state,
  line: 'a line',
  details: [],
});

describe('the status checks', () => {
  it('the top answer is the first NO GO, or All OK', async () => {
    // Every combination of the three states: the answer is the first NO GO in check order.
    const states = ['go', 'nogo', 'na'] as const;
    for (const network of states) {
      for (const disk of states) {
        const checks = [
          check('running', 'go'),
          check('network', network),
          check('disk-encrypted', disk),
        ];
        const answer = answerFor(checks);
        const firstNoGo = checks.find((one) => one.state === 'nogo');
        if (firstNoGo === undefined) expect(answer, `${network} ${disk}`).toEqual({ kind: 'ok' });
        else {
          expect(answer.kind, `${network} ${disk}`).toBe('todo');
          if (answer.kind === 'todo') expect(answer.check).toBe(firstNoGo.id);
        }
      }
    }

    // Through the route: a Public network comes before an unencrypted disk.
    const pc = fakePc(pcSays('2', ['Public']));
    const { h, admin } = await world(pc.machine, { env: installedEnv(dataFolder()) });
    const todo = statusOf(await admin.get(STATUS));
    expect(todo.checks.map((one) => one.id)).toEqual([...STATUS_CHECKS]);
    // stand-in for A4: a check not built yet is —, in plain words, never a GO.
    for (const id of Object.keys(NOT_YET) as (keyof typeof NOT_YET)[]) {
      expect(checkOf(todo, id), id).toEqual({
        id,
        state: 'na',
        line: NOT_CHECKED_YET_LINE,
        details: [],
      });
    }
    expect(todo.answer).toMatchObject({
      kind: 'todo',
      check: 'network',
      action: { kind: 'steps', steps: 'network-private' },
    });

    expect((await after(h, admin, pc, pcSays('2', ['Private']))).answer).toMatchObject({
      kind: 'todo',
      check: 'disk-encrypted',
      action: { kind: 'steps', steps: 'bitlocker-on' },
    });

    const ok = await after(h, admin, pc, pcSays('1', ['Private', 'DomainAuthenticated']));
    expect(ok.answer).toEqual({ kind: 'ok' });
    expect(statesOf(ok)).toEqual({
      ...NOT_YET,
      running: 'go',
      network: 'go',
      'disk-encrypted': 'go',
    });

    // A — is never the answer, even when nothing else is wrong.
    const unsure = await after(h, admin, pc, pcSays('0', []));
    expect(statesOf(unsure)).toEqual({
      ...NOT_YET,
      running: 'go',
      network: 'na',
      'disk-encrypted': 'na',
    });
    expect(unsure.answer).toEqual({ kind: 'ok' });

    // Any signed-in user reads it, not only an admin.
    await admin.post('/api/users', CARL);
    const carl = await h.signIn(CARL.email, CARL.password);
    expect(statusOf(await carl.get(STATUS)).answer).toEqual({ kind: 'ok' });
  });

  it('only an installed Rampart on Windows checks the PC', async () => {
    const dir = dataFolder();
    const cases: { name: string; platform: NodeJS.Platform; env: Record<string, string> }[] = [
      { name: 'local on Windows', platform: 'win32', env: {} },
      { name: 'hosted on Windows', platform: 'win32', env: { HOSTED: 'true' } },
      { name: 'installed on Linux', platform: 'linux', env: installedEnv(dir) },
    ];
    for (const { name, platform, env } of cases) {
      const pc = fakePc(pcSays('2', ['Public']), platform);
      const { admin } = await world(pc.machine, { env });
      const status = statusOf(await admin.get(FRESH));
      expect(statesOf(status), name).toEqual({
        ...NOT_YET,
        running: 'go',
        network: 'na',
        'disk-encrypted': 'na',
      });
      expect(status.answer, name).toEqual({ kind: 'ok' });
      expect(pc.calls, `${name} never runs the probe`).toHaveLength(0);
      for (const id of ['network', 'disk-encrypted'] as const) {
        // An — says why, in words.
        expect(checkOf(status, id).line.length, name).toBeGreaterThan(0);
        expect(checkOf(status, id).line, name).not.toBe('—');
      }
    }

    // Installed on Windows, the probe runs for the data folder.
    const pc = fakePc(pcSays('1', ['Private']));
    const { h, admin } = await world(pc.machine, { env: installedEnv(dir) });
    const status = statusOf(await admin.get(STATUS));
    expect(statesOf(status)).toEqual({
      ...NOT_YET,
      running: 'go',
      network: 'go',
      'disk-encrypted': 'go',
    });
    expect(pc.calls.map((call) => call.dataDir)).toEqual([loadConfig(installedEnv(dir)).dataDir]);

    // A probe that can't run is — for both, with plain words and no stack trace.
    const down = await after(h, admin, pc, () =>
      Promise.reject(new Error('spawn powershell.exe ENOENT')),
    );
    expect(statesOf(down)).toEqual({
      ...NOT_YET,
      running: 'go',
      network: 'na',
      'disk-encrypted': 'na',
    });
    for (const id of ['network', 'disk-encrypted'] as const) {
      expect(checkOf(down, id).line).toMatch(/^Couldn.t check/);
      expect(checkOf(down, id).details.join('\n')).not.toMatch(/\n\s+at /);
    }
  });

  it('the checks are cached, and a slow probe never holds the page', async () => {
    const dir = dataFolder();
    const pc = fakePc(pcSays('1', ['Private']));
    const { h, admin } = await world(pc.machine, { env: installedEnv(dir) });

    // Cached for 5 minutes.
    statusOf(await admin.get(STATUS));
    expect(pc.calls).toHaveLength(1);
    h.clock.advance(5 * MINUTE - 1);
    statusOf(await admin.get(STATUS));
    expect(pc.calls).toHaveLength(1);
    h.clock.advance(1);
    statusOf(await admin.get(STATUS));
    expect(pc.calls).toHaveLength(2);

    // `fresh` runs it again, but at most once every 10 s.
    statusOf(await admin.get(FRESH));
    expect(pc.calls).toHaveLength(2);
    h.clock.advance(10_000 - 1);
    statusOf(await admin.get(FRESH));
    expect(pc.calls).toHaveLength(2);
    h.clock.advance(1);
    statusOf(await admin.get(FRESH));
    expect(pc.calls).toHaveLength(3);

    // A clock moved back reads as stale, so the checks never stay stuck.
    h.clock.advance(-MINUTE);
    statusOf(await admin.get(STATUS));
    expect(pc.calls).toHaveLength(4);

    // Concurrent requests, fresh or not, share one run.
    let release: (stdout: string) => void = () => undefined;
    pc.answer = () =>
      new Promise<string>((resolve) => {
        release = resolve;
      });
    h.clock.advance(5 * MINUTE);
    const pending = [admin.get(STATUS), admin.get(FRESH), admin.get(STATUS)];
    await vi.waitFor(() => {
      expect(pc.calls).toHaveLength(5);
    });
    release(pcSays('2', ['Private']));
    const answers = (await Promise.all(pending)).map(statusOf);
    expect(pc.calls).toHaveLength(5);
    for (const answer of answers) expect(checkOf(answer, 'disk-encrypted').state).toBe('nogo');

    // A probe past 15 s is killed, and its checks are —. Timed on the timers, not the app clock.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const signals: AbortSignal[] = [];
    // A probe that never answers on its own, and ignores the kill: the page still gets its answer.
    const machine: OpsMachine = {
      platform: 'win32',
      runProbe: (_dataDir, signal) => {
        signals.push(signal);
        return new Promise<string>(() => undefined);
      },
    };
    const slowDir = dataFolder();
    let at = new Date('2026-11-23T09:00:00.000Z');
    const checks = createStatusChecks({
      config: loadConfig({ ...installedEnv(slowDir), DATABASE_URL: 'postgres://u@127.0.0.1:1/x' }),
      machine,
      now: () => at,
    });
    const log = { warn: vi.fn() };
    let settled: StatusResponse | null = null;
    void checks.read({ fresh: false, log }).then((status) => {
      settled = status;
    });
    await vi.advanceTimersByTimeAsync(15_000 - 1);
    expect(settled).toBeNull();
    expect(signals[0]?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(signals[0]?.aborted).toBe(true);
    const status = settled as StatusResponse | null;
    if (status === null) throw new Error('the status did not answer at 15 s');
    expect(statesOf(status)).toEqual({
      ...NOT_YET,
      running: 'go',
      network: 'na',
      'disk-encrypted': 'na',
    });
    for (const id of ['network', 'disk-encrypted'] as const) {
      expect(checkOf(status, id).line).toMatch(/^Couldn.t check/);
      expect(checkOf(status, id).details.join('\n')).toMatch(/15 s/);
    }
    expect(log.warn).toHaveBeenCalled();

    // The timed-out run is cached like any other, and `fresh` 10 s later starts a new one.
    at = new Date(at.getTime() + 10_000 - 1);
    await checks.read({ fresh: true, log });
    expect(signals).toHaveLength(1);
    at = new Date(at.getTime() + 1);
    const next = checks.read({ fresh: true, log });
    await vi.advanceTimersByTimeAsync(0);
    expect(signals).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(15_000);
    await next;
  });

  it('status speaks plain words and keeps detail for the helper', async () => {
    const dir = dataFolder();
    const answers: StatusResponse[] = [];
    const outputs = [
      pcSays('1', ['Private']),
      pcSays('2', ['Public']),
      pcSays('2', ['Private']),
      pcSays('7', []),
      pcSays(null, ['Weird']),
      JSON.stringify({ bitlocker: null, bitlockerError: 'x', profiles: null, profilesError: 'y' }),
      'garbled',
    ];
    const pc = fakePc(pcSays('1', ['Private']));
    const { h, admin } = await world(pc.machine, { env: installedEnv(dir) });
    const databaseUrl = h.url;
    answers.push(statusOf(await admin.get(STATUS)));
    for (const stdout of outputs) answers.push(await after(h, admin, pc, stdout));
    answers.push(await after(h, admin, pc, () => Promise.reject(new Error('exit 1'))));
    for (const env of [{}, { HOSTED: 'true' }]) {
      const { admin } = await world(fakePc(pcSays('1', ['Private'])).machine, { env });
      answers.push(statusOf(await admin.get(STATUS)));
    }

    // Every todo and every kind of check showed up, and none of their words is technical.
    const kinds = new Set(answers.flatMap((one) => one.checks.map((c) => `${c.id}:${c.state}`)));
    for (const id of ['network', 'disk-encrypted']) {
      for (const state of ['go', 'nogo', 'na']) expect(kinds).toContain(`${id}:${state}`);
    }
    const todos = new Set(
      answers.map((one) => (one.answer.kind === 'todo' ? one.answer.check : 'ok')),
    );
    expect(todos).toEqual(new Set(['ok', 'network', 'disk-encrypted']));
    for (const answer of answers) {
      const words = answer.checks.map((one) => one.line);
      if (answer.answer.kind === 'todo') {
        words.push(answer.answer.title, answer.answer.text, answer.answer.action.label);
      }
      for (const text of words) expect(bannedWordsIn(text), text).toEqual([]);
    }

    // The IT details hold the version, the mode, the ports, the names and the data folder.
    const installed = answers[0];
    if (installed === undefined) throw new Error('no installed answer');
    const details = installed.details.join('\n');
    for (const part of ['1.0.0', 'installed', '443', '41080', '41180', 'SHOP-PC', '192.168.1.20']) {
      expect(details).toContain(part);
    }
    expect(details).toContain(dir);
    // And never a password or a URL holding one (the harness's database URL has both).
    const { password } = new URL(databaseUrl);
    expect(password.length).toBeGreaterThan(0);
    for (const answer of answers) {
      const text = JSON.stringify(answer);
      expect(text).not.toContain(databaseUrl);
      expect(text).not.toContain(`:${password}@`);
      expect(text).not.toMatch(/postgres(?:ql)?:\/\//);
    }
  });
});
