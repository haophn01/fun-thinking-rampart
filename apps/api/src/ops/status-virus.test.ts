import type { LightMyRequestResponse } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../config';
import {
  ANTIVIRUS_SAMPLE_WARNING,
  bannedWordsIn,
  statusResponseSchema,
  type StatusCheck,
  type StatusResponse,
} from '../contract';
import { writeTx, type AppDb } from '../db';
import { createHarness, type Client, type Harness, type HarnessOptions } from '../testing/harness';
import { recordScan } from '../uploads/scan-store';
import type { AntivirusFacts } from '../uploads/scan';
import { createFakeScanner, type SettableAntivirus } from '../uploads/testing/fake-scanner';
import { writeOpsSetting } from './settings';
import {
  STATUS_SCAN_NAME,
  STATUS_SCAN_TIMEOUT_MS,
  STORED_FILES_DETAIL_LIMIT,
  createStatusChecks,
  type OpsMachine,
} from './status';

// The two virus checks on the status page (sprint scan, contract "Status"): `antivirus` asks the
// antivirus about a harmless buffer and reads what Windows says about it; `stored-files` reads the
// scan records the re-check leaves. Every scanner here is the harness's fake and every antivirus
// fact a stub: no antivirus on this PC is ever asked.

const STATUS = '/api/ops/status';
const FRESH = '/api/ops/status?fresh=true';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const harnesses: Harness[] = [];

afterEach(async () => {
  vi.useRealTimers();
  for (const made of harnesses.splice(0)) await made.close();
});

/** A PC on `platform` whose PC probe is never run (nothing here is installed). */
function pcOn(platform: NodeJS.Platform): OpsMachine {
  return {
    platform,
    runProbe: () => Promise.reject(new Error('the PC probe is not part of this')),
  };
}

/** The antivirus stub, counting each read. */
interface CountingAntivirus extends SettableAntivirus {
  reads: number;
}

function countingAntivirus(first: AntivirusFacts | (() => Promise<AntivirusFacts>)) {
  let answer = first;
  const stub: CountingAntivirus = {
    reads: 0,
    get() {
      stub.reads += 1;
      return typeof answer === 'function' ? answer() : Promise.resolve(answer);
    },
    set(next) {
      answer = next;
    },
  };
  return stub;
}

/** Norton 360 on, Windows Security off: the human's PC. */
function facts(parts: Partial<AntivirusFacts> = {}): AntivirusFacts {
  return {
    products: [
      { name: 'Norton 360', on: true },
      { name: 'Windows Defender', on: false },
    ],
    productsError: null,
    defender: { active: false, sampleConsent: 1, error: null },
    checkedAt: '2026-12-12T09:00:00.000Z',
    ...parts,
  };
}

/** A Windows Server runner: no Security Center, Windows Security on. */
const SERVER = facts({
  products: [],
  productsError: 'this computer has no Security Center (as on Windows Server)',
  defender: { active: true, sampleConsent: 1, error: null },
});

/** Windows says, for certain, that nothing is on. */
const NONE_ON = facts({
  products: [{ name: 'Norton 360', on: false }],
  defender: { active: false, sampleConsent: 1, error: null },
});

/** Nothing read at all: no name, and never "none on". */
const UNREAD = facts({
  products: [],
  productsError: 'not read',
  defender: { active: null, sampleConsent: null, error: 'not read' },
});

async function world(
  platform: NodeJS.Platform,
  antivirus: CountingAntivirus,
  options: HarnessOptions = {},
): Promise<{ h: Harness; admin: Client }> {
  const h = await createHarness({ ...options, machine: pcOn(platform), antivirus });
  harnesses.push(h);
  return { h, admin: await h.setupAdmin() };
}

function statusOf(response: LightMyRequestResponse): StatusResponse {
  expect(response.statusCode, response.body).toBe(200);
  return statusResponseSchema.parse(response.json());
}

function checkOf(status: StatusResponse, id: StatusCheck['id']) {
  const check = status.checks.find((one) => one.id === id);
  if (check === undefined) throw new Error(`no ${id} check`);
  return check;
}

/** The status 10 s on, with `fresh`, so the antivirus check runs again. */
async function freshAfter(h: Harness, admin: Client): Promise<StatusResponse> {
  h.clock.advance(10_000);
  return statusOf(await admin.get(FRESH));
}

/** Every line, title, text and label the answer and its checks show, and each warning. */
function wordsOf(status: StatusResponse): string[] {
  const words = status.checks.flatMap((one) => [one.line, one.warning ?? '']);
  if (status.answer.kind === 'todo') {
    words.push(status.answer.title, status.answer.text, status.answer.action.label);
  }
  return words.filter((word) => word !== '');
}

const QUIET_LOG = { warn: () => undefined };

const sha = (n: number) => n.toString(16).padStart(64, '0');

async function recordThreat(h: Harness, n: number, state: 'threat' | 'clean' = 'threat') {
  await writeTx(h.db, (tx) =>
    recordScan(tx, {
      sha256: sha(n),
      state,
      antivirus: 'Norton 360',
      threat: state === 'threat' ? 'Malware found' : null,
      at: h.clock.now(),
    }),
  );
}

async function recordPass(h: Harness, admin: Client, finishedAgo: number) {
  const actorUserId = admin.user?.id;
  if (actorUserId === undefined) throw new Error('the admin has no user');
  const finishedAt = new Date(h.clock.now().getTime() - finishedAgo);
  const startedAt = new Date(finishedAt.getTime() - MINUTE);
  await writeTx(h.db, (tx) =>
    writeOpsSetting(
      tx,
      'fileCheck',
      {
        lastPass: {
          startedAt: startedAt.toISOString(),
          finishedAt: finishedAt.toISOString(),
          checked: 3,
          clean: 3,
          threats: 0,
          notChecked: 0,
          missing: 0,
          by: actorUserId,
        },
      },
      'ops.files_checked',
      { actorUserId, at: h.clock.now(), requestId: 'status-virus-test', log: QUIET_LOG },
    ),
  );
}

describe('the status virus checks', () => {
  it('the antivirus check', async () => {
    const antivirus = countingAntivirus(facts());
    const { h, admin } = await world('win32', antivirus);
    const answers: StatusResponse[] = [];

    // The antivirus answers the harmless scan and Norton 360 is on: GO, naming it.
    const named = statusOf(await admin.get(STATUS));
    answers.push(named);
    expect(checkOf(named, 'antivirus')).toMatchObject({
      state: 'go',
      line: 'Uploads are checked by Norton 360',
      warning: null,
    });
    expect(h.scanner.calls).toHaveLength(1);
    expect(h.scanner.calls[0]?.contentName).toBe(STATUS_SCAN_NAME);
    // Its details name each product and its state.
    const namedDetails = checkOf(named, 'antivirus').details.join('\n');
    expect(namedDetails).toContain('Norton 360: on');
    expect(namedDetails).toContain('Windows Defender: off');
    expect(named.answer).toEqual({ kind: 'ok' });

    // No name to give (nothing read): the generic line, still GO.
    antivirus.set(UNREAD);
    const generic = await freshAfter(h, admin);
    answers.push(generic);
    expect(checkOf(generic, 'antivirus')).toMatchObject({
      state: 'go',
      line: 'Uploads are checked by this computer’s antivirus',
    });
    // Each part that couldn't be read is named for the helper.
    expect(checkOf(generic, 'antivirus').details.join('\n')).toMatch(/not read/);

    // A product whose state can't be told says so.
    antivirus.set(facts({ products: [{ name: 'Odd AV', on: null }] }));
    const unknown = await freshAfter(h, admin);
    expect(checkOf(unknown, 'antivirus').details.join('\n')).toContain('Odd AV: state unknown');
    expect(checkOf(unknown, 'antivirus').line).toBe('Uploads are checked by Odd AV');

    // Windows Server: no Security Center, but Windows Security answers.
    antivirus.set(SERVER);
    const server = await freshAfter(h, admin);
    expect(checkOf(server, 'antivirus')).toMatchObject({
      state: 'go',
      line: 'Uploads are checked by Windows Security',
    });
    expect(checkOf(server, 'antivirus').details.join('\n')).toContain('no Security Center');

    // Even a harmless buffer refused is an answer: the antivirus is checking uploads.
    antivirus.set(facts());
    h.scanner.next({ kind: 'threat', threat: "Blocked by your antivirus's policy" });
    const refused = await freshAfter(h, admin);
    expect(checkOf(refused, 'antivirus').state).toBe('go');
    expect(checkOf(refused, 'antivirus').details.join('\n')).toContain(
      "Blocked by your antivirus's policy",
    );

    // No answer from the antivirus: NO GO, and the one thing to do is to turn it on.
    h.scanner.next({ kind: 'unavailable', reason: 'the antivirus answered 0x80070015' });
    const down = await freshAfter(h, admin);
    answers.push(down);
    expect(checkOf(down, 'antivirus')).toMatchObject({
      state: 'nogo',
      line: 'No antivirus is checking uploads',
    });
    expect(checkOf(down, 'antivirus').details.join('\n')).toContain('0x80070015');
    expect(down.answer).toMatchObject({
      kind: 'todo',
      check: 'antivirus',
      title: 'Turn on your antivirus',
      action: { kind: 'steps', steps: 'antivirus-on', label: 'Show me how' },
    });

    // A clean answer while Windows says nothing is on isn't trusted.
    antivirus.set(NONE_ON);
    const noneOn = await freshAfter(h, admin);
    answers.push(noneOn);
    expect(checkOf(noneOn, 'antivirus').state).toBe('nogo');
    expect(noneOn.answer).toMatchObject({ kind: 'todo', check: 'antivirus' });

    for (const answer of answers) {
      for (const text of wordsOf(answer)) expect(bannedWordsIn(text), text).toEqual([]);
    }
  });

  it('the antivirus check in every mode, and off Windows', async () => {
    const answers: StatusResponse[] = [];
    // Facts that reject (they never should) read as nothing read; the clean answer still counts.
    const broken = countingAntivirus(() => Promise.reject(new Error('boom')));
    const { h: h2, admin: admin2 } = await world('win32', broken);
    const rejected = statusOf(await admin2.get(STATUS));
    answers.push(rejected);
    expect(checkOf(rejected, 'antivirus')).toMatchObject({
      state: 'go',
      line: 'Uploads are checked by this computer’s antivirus',
    });
    expect(h2.scanner.calls).toHaveLength(1);

    // Every mode on Windows checks it: hosted too.
    const hosted = countingAntivirus(facts());
    const { admin: admin3 } = await world('win32', hosted, { env: { HOSTED: 'true' } });
    expect(checkOf(statusOf(await admin3.get(STATUS)), 'antivirus').state).toBe('go');

    // Off Windows it is —, and neither the antivirus nor Windows is asked.
    const linux = countingAntivirus(facts());
    const { h: h4, admin: admin4 } = await world('linux', linux);
    const offWindows = statusOf(await admin4.get(FRESH));
    answers.push(offWindows);
    expect(checkOf(offWindows, 'antivirus')).toMatchObject({
      state: 'na',
      line: 'Not checked: uploads are checked only on Windows',
      warning: null,
    });
    expect(h4.scanner.calls).toHaveLength(0);
    expect(linux.reads).toBe(0);

    for (const answer of answers) {
      for (const text of wordsOf(answer)) expect(bannedWordsIn(text), text).toEqual([]);
    }
  });

  it('a hung antivirus never holds the page', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const scanner = createFakeScanner();
    const release = scanner.hang();
    const antivirus = countingAntivirus(facts());
    const checks = createStatusChecks({
      config: loadConfig({ DATABASE_URL: 'postgres://u@127.0.0.1:1/x' }),
      machine: pcOn('win32'),
      now: () => new Date('2026-12-12T09:00:00.000Z'),
      scanner,
      antivirus,
    });
    let settled: StatusResponse | null = null;
    void checks.read({ fresh: false, log: QUIET_LOG }).then((status) => {
      settled = status;
    });
    await vi.advanceTimersByTimeAsync(STATUS_SCAN_TIMEOUT_MS - 1);
    expect(settled).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    const status = settled as StatusResponse | null;
    if (status === null) throw new Error(`no answer at ${String(STATUS_SCAN_TIMEOUT_MS)} ms`);
    expect(checkOf(status, 'antivirus')).toMatchObject({
      state: 'nogo',
      line: 'No antivirus is checking uploads',
    });
    expect(checkOf(status, 'antivirus').details.join('\n')).toMatch(/didn’t answer within 15 s/);
    // With no database here, the stored files are —.
    expect(checkOf(status, 'stored-files')).toMatchObject({ state: 'na' });
    expect(checkOf(status, 'stored-files').line).toMatch(/^Couldn’t check/);
    release();
  });

  it('the sample warning', async () => {
    const antivirus = countingAntivirus(
      facts({ defender: { active: true, sampleConsent: 3, error: null } }),
    );
    const { h, admin } = await world('win32', antivirus);

    // Windows Security on and set to send every sample: the warning, under the GO line.
    const warned = statusOf(await admin.get(STATUS));
    expect(checkOf(warned, 'antivirus')).toMatchObject({
      state: 'go',
      warning: ANTIVIRUS_SAMPLE_WARNING,
    });
    // Only the antivirus check carries one.
    for (const check of warned.checks) {
      if (check.id !== 'antivirus') expect(check.warning, check.id).toBeNull();
    }

    // Still shown while the check is NO GO: the setting is wrong either way.
    h.scanner.next({ kind: 'unavailable', reason: 'x' });
    const down = await freshAfter(h, admin);
    expect(checkOf(down, 'antivirus')).toMatchObject({
      state: 'nogo',
      warning: ANTIVIRUS_SAMPLE_WARNING,
    });

    // Any other setting, or Windows Security not on (or not known to be on): no warning.
    const quiet: AntivirusFacts['defender'][] = [
      { active: true, sampleConsent: 0, error: null },
      { active: true, sampleConsent: 1, error: null },
      { active: true, sampleConsent: 2, error: null },
      { active: true, sampleConsent: null, error: 'the sample setting couldn’t be read' },
      { active: false, sampleConsent: 3, error: null },
      { active: null, sampleConsent: 3, error: 'Defender’s state couldn’t be read' },
    ];
    for (const defender of quiet) {
      antivirus.set(facts({ defender }));
      const status = await freshAfter(h, admin);
      expect(checkOf(status, 'antivirus').warning, JSON.stringify(defender)).toBeNull();
    }
  });

  it('the stored-files check', async () => {
    const { h, admin } = await world('win32', countingAntivirus(facts()));

    // Never re-checked, and nothing found: —.
    const never = statusOf(await admin.get(STATUS));
    expect(checkOf(never, 'stored-files')).toMatchObject({
      state: 'na',
      line: 'Stored files haven’t been re-checked yet',
      warning: null,
    });
    expect(never.answer).toEqual({ kind: 'ok' });

    // A pass found nothing: GO, with when (the end of the pass).
    await recordPass(h, admin, 3 * HOUR);
    const passed = statusOf(await admin.get(STATUS));
    expect(checkOf(passed, 'stored-files')).toMatchObject({
      state: 'go',
      line: 'No stored file has a threat (checked 3 hours ago)',
    });

    // One file found with a threat: NO GO at once (not cached), with the Review link.
    await recordThreat(h, 1);
    const one = statusOf(await admin.get(STATUS));
    expect(checkOf(one, 'stored-files')).toMatchObject({
      state: 'nogo',
      line: '1 stored file was found with a threat and can’t be downloaded',
    });
    expect(checkOf(one, 'stored-files').details.join('\n')).toContain(sha(1));
    expect(one.answer).toMatchObject({
      kind: 'todo',
      check: 'stored-files',
      action: { kind: 'link', to: '/settings/virus-check', label: 'Review them' },
    });

    await recordThreat(h, 2);
    expect(checkOf(statusOf(await admin.get(STATUS)), 'stored-files').line).toBe(
      '2 stored files were found with a threat and can’t be downloaded',
    );

    // Both found clean again: back to GO.
    await recordThreat(h, 1, 'clean');
    await recordThreat(h, 2, 'clean');
    expect(checkOf(statusOf(await admin.get(STATUS)), 'stored-files').state).toBe('go');

    // A threat with no pass ever (a record from elsewhere) is still NO GO.
    const { h: h2, admin: admin2 } = await world('linux', countingAntivirus(facts()));
    await recordThreat(h2, 7);
    const noPass = statusOf(await admin2.get(STATUS));
    expect(checkOf(noPass, 'stored-files').state).toBe('nogo');
    for (const status of [never, passed, one, noPass]) {
      for (const text of wordsOf(status)) expect(bannedWordsIn(text), text).toEqual([]);
    }

    // Many files: the line counts them all, the details name the first 20 and count the rest.
    for (let n = 10; n < 35; n += 1) await recordThreat(h2, n);
    const many = checkOf(statusOf(await admin2.get(STATUS)), 'stored-files');
    expect(many.line).toBe('26 stored files were found with a threat and can’t be downloaded');
    expect(many.details.filter((line) => line.startsWith('Threat in '))).toHaveLength(
      STORED_FILES_DETAIL_LIMIT,
    );
    expect(many.details).toContain('And 6 more found with a threat');

    // Records that can't be read: —, saying so, and the page still answers.
    const log = { warn: vi.fn() };
    const unreadable = createStatusChecks({
      config: loadConfig({ DATABASE_URL: 'postgres://u@127.0.0.1:1/x' }),
      machine: pcOn('linux'),
      now: () => new Date('2026-12-12T09:00:00.000Z'),
      scanner: createFakeScanner(),
      antivirus: countingAntivirus(facts()),
      db: {
        select: () => {
          throw new Error('connection refused');
        },
      } as unknown as AppDb,
    });
    const down = await unreadable.read({ fresh: false, log });
    expect(checkOf(down, 'stored-files')).toMatchObject({
      state: 'na',
      line: 'Couldn’t check: Rampart couldn’t read its virus check records',
      details: ['connection refused'],
    });
    expect(log.warn).toHaveBeenCalled();
  });

  it('order and cache', async () => {
    const antivirus = countingAntivirus(NONE_ON);
    const { h, admin } = await world('win32', antivirus);
    await recordThreat(h, 1);

    // Both NO GO: stored files come first.
    const both = statusOf(await admin.get(STATUS));
    expect(checkOf(both, 'stored-files').state).toBe('nogo');
    expect(checkOf(both, 'antivirus').state).toBe('nogo');
    expect(both.answer).toMatchObject({ kind: 'todo', check: 'stored-files' });
    const ids = both.checks.map((check) => check.id);
    expect(ids.indexOf('stored-files')).toBeLessThan(ids.indexOf('antivirus'));
    expect(antivirus.reads).toBe(1);
    expect(h.scanner.calls).toHaveLength(1);

    // Within 5 min, one probe and one status scan serve every request.
    h.clock.advance(5 * MINUTE - 1);
    statusOf(await admin.get(STATUS));
    expect(antivirus.reads).toBe(1);
    expect(h.scanner.calls).toHaveLength(1);
    h.clock.advance(1);
    statusOf(await admin.get(STATUS));
    expect(antivirus.reads).toBe(2);
    expect(h.scanner.calls).toHaveLength(2);

    // `fresh` runs them again, at most every 10 s.
    statusOf(await admin.get(FRESH));
    expect(antivirus.reads).toBe(2);
    h.clock.advance(10_000 - 1);
    statusOf(await admin.get(FRESH));
    expect(antivirus.reads).toBe(2);
    expect(h.scanner.calls).toHaveLength(2);
    h.clock.advance(1);
    statusOf(await admin.get(FRESH));
    expect(antivirus.reads).toBe(3);
    expect(h.scanner.calls).toHaveLength(3);

    // A clock moved back reads as stale.
    h.clock.advance(-MINUTE);
    statusOf(await admin.get(STATUS));
    expect(antivirus.reads).toBe(4);

    // Requests while a run is out share it, and get its answer.
    const release = h.scanner.hang();
    h.clock.advance(5 * MINUTE);
    const pending = [admin.get(STATUS), admin.get(FRESH), admin.get(STATUS)];
    await vi.waitFor(() => {
      expect(h.scanner.calls).toHaveLength(5);
    });
    antivirus.set(facts());
    release({ kind: 'clean' });
    const shared = (await Promise.all(pending)).map(statusOf);
    expect(h.scanner.calls).toHaveLength(5);
    expect(antivirus.reads).toBe(5);
    for (const status of shared) expect(checkOf(status, 'antivirus').state).toBe('nogo');
  });
});
