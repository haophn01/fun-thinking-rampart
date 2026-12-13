import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ANTIVIRUS_CACHE_MS,
  ANTIVIRUS_PARTS,
  ANTIVIRUS_PART_TIMEOUT_MS,
  ANTIVIRUS_SCRIPT,
  antivirusCommand,
  antivirusName,
  createAntivirusInfo,
  noneOn,
  type AntivirusFacts,
  type AntivirusInfo,
  type AntivirusInfoOptions,
  type AntivirusPart,
} from './antivirus-probe';
import { PROBE_PART_ENV, ProbeRefused, type ProbeCommand } from './probes';
import { suiteTempDir } from '../testing/temp-dir';

const tempDir = suiteTempDir();

/**
 * The probe's answer. Called through here because the seam scanner (db/seam.test.ts) reads a bare
 * `.get` call with no argument as better-sqlite3's.
 */
function askProbe(info: AntivirusInfo): Promise<AntivirusFacts> {
  const ask: AntivirusInfo['get'] = info.get.bind(info);
  return ask();
}

const ENV = { SystemRoot: 'C:\\Windows' };
const T0 = Date.parse('2026-12-12T10:00:00.000Z');

/** What the products part prints, as `ConvertTo-Json -Compress` would. */
function products(
  list: { name: string; state: number | null }[] | null,
  productsError: string | null = null,
): string {
  return JSON.stringify({ products: list, productsError });
}

/** What the Defender part prints: Defender on, real-time protection on, consent 1, unless said. */
function defender(
  reading: {
    amRunningMode?: string | null;
    realTimeProtection?: boolean | null;
    statusError?: string | null;
    sampleConsent?: number | null;
    preferenceError?: string | null;
  } = {},
): string {
  return JSON.stringify({
    amRunningMode: 'Normal',
    realTimeProtection: true,
    statusError: null,
    sampleConsent: 1,
    preferenceError: null,
    ...reading,
  });
}

/** A part's printed answer, a failure, or `HANG` to wait until it is stopped. */
const HANG = Symbol('hang');
type Answer = string | Error | typeof HANG;

/** A stand-in for PowerShell: each part answers as `answers` says, or hangs until stopped. */
function fake(answers: Partial<Record<AntivirusPart, Answer>>) {
  const ran: AntivirusPart[] = [];
  const commands: ProbeCommand[] = [];
  const run = (command: ProbeCommand, signal: AbortSignal) => {
    const part = command.env[PROBE_PART_ENV] as AntivirusPart;
    ran.push(part);
    commands.push(command);
    const answer = answers[part] ?? HANG;
    if (answer instanceof Error) return Promise.reject(answer);
    if (answer !== HANG) return Promise.resolve(answer);
    return new Promise<string>((_resolve, reject) => {
      signal.addEventListener('abort', () => {
        reject(new Error('stopped'));
      });
    });
  };
  return { run, ran, commands };
}

/** One read of the facts with the stand-in answering `answers`. */
function read(
  answers: Partial<Record<AntivirusPart, Answer>>,
  options: Partial<AntivirusInfoOptions> = {},
): Promise<AntivirusFacts> {
  return askProbe(
    createAntivirusInfo({
      platform: 'win32',
      run: fake(answers).run,
      now: () => T0,
      env: ENV,
      partTimeoutMs: 2_000,
      ...options,
    }),
  );
}

/** Facts as the probe would give them, for the naming rules. */
function facts(
  list: { name: string; on: boolean | null }[],
  active: boolean | null,
  more: { productsError?: string | null; error?: string | null } = {},
): AntivirusFacts {
  return {
    products: list,
    productsError: more.productsError ?? null,
    defender: { active, sampleConsent: 1, error: more.error ?? null },
    checkedAt: new Date(T0).toISOString(),
  };
}

describe('the antivirus probe', () => {
  it('what the probe reads', async () => {
    // productState's fourth hex digit from the right: 1 is on, 0 is off, anything else unknown.
    const listed = await read({
      products: products([
        { name: 'Norton 360', state: 397568 },
        { name: 'Windows Defender', state: 393472 },
        { name: 'Odd AV', state: 0x2000 },
        { name: 'This PC’s Norton', state: 266240 },
        { name: 'No state', state: null },
        { name: 'Negative', state: -1 },
        { name: 'Fraction', state: 4096.5 },
        { name: 'High bits', state: 0xffff1fff },
      ]),
      defender: defender(),
    });
    expect(listed.products).toEqual([
      { name: 'Norton 360', on: true },
      { name: 'Windows Defender', on: false },
      { name: 'Odd AV', on: null },
      { name: 'This PC’s Norton', on: true },
      { name: 'No state', on: null },
      { name: 'Negative', on: null },
      { name: 'Fraction', on: null },
      { name: 'High bits', on: true },
    ]);
    expect(listed.productsError).toBeNull();
    expect(listed.checkedAt).toBe('2026-12-12T10:00:00.000Z');

    // No antivirus registered is a read answer, not an error.
    const empty = await read({ products: products([]), defender: defender() });
    expect(empty.products).toEqual([]);
    expect(empty.productsError).toBeNull();

    // No SecurityCenter2 (Windows Server) fills productsError with the script's reason.
    const server = await read({
      products: products(null, 'this computer has no Security Center (as on Windows Server)'),
      defender: defender(),
    });
    expect(server.products).toEqual([]);
    expect(server.productsError).toMatch(/no Security Center/);
    // A null list with no reason still says why.
    const silent = await read({ products: products(null), defender: defender() });
    expect(silent.productsError).toMatch(/none reported/);

    // Names from the PC lose control characters and are cut to 200 characters.
    const noisy = await read({
      products: products([
        { name: 'Nor\u0000ton\u001b 360', state: 397568 },
        { name: 'x'.repeat(500), state: 397568 },
      ]),
      defender: defender(),
    });
    expect(noisy.products[0]?.name).toBe('Norton 360');
    expect(noisy.products[1]?.name).toBe('x'.repeat(200));

    // Defender is active only in Normal mode with real-time protection on.
    const active = async (amRunningMode: string | null, realTimeProtection: boolean | null) =>
      (
        await read({
          products: products([]),
          defender: defender({ amRunningMode, realTimeProtection }),
        })
      ).defender.active;
    expect(await active('Normal', true)).toBe(true);
    expect(await active('Normal', false)).toBe(false);
    expect(await active('Not running', false)).toBe(false);
    expect(await active('Not running', true)).toBe(false);
    expect(await active('Passive', true)).toBe(false);
    expect(await active('SxS Passive', true)).toBe(false);
    expect(await active('EDR Block Mode', true)).toBe(false);
    expect(await active(null, true)).toBeNull();
    expect(await active('Normal', null)).toBeNull();

    // SubmitSamplesConsent 0–3 read as is; anything else is unknown, and says so.
    for (const consent of [0, 1, 2, 3] as const) {
      const answer = await read({
        products: products([]),
        defender: defender({ sampleConsent: consent }),
      });
      expect(answer.defender.sampleConsent).toBe(consent);
      expect(answer.defender.error).toBeNull();
    }
    for (const odd of [4, -1, 1.5]) {
      const answer = await read({
        products: products([]),
        defender: defender({ sampleConsent: odd }),
      });
      expect(answer.defender.sampleConsent, String(odd)).toBeNull();
      expect(answer.defender.error, String(odd)).toContain(String(odd));
    }
    const unreported = await read({
      products: products([]),
      defender: defender({ sampleConsent: null }),
    });
    expect(unreported.defender.sampleConsent).toBeNull();
    expect(unreported.defender.error).toMatch(/sample setting/);

    // This PC: Defender not running, so its preferences can't be read; its state still is.
    const thisPc = await read({
      products: products([]),
      defender: defender({
        amRunningMode: 'Not running',
        realTimeProtection: false,
        sampleConsent: null,
        preferenceError: 'Operation failed with the following error: 0x800106ba',
      }),
    });
    expect(thisPc.defender.active).toBe(false);
    expect(thisPc.defender.sampleConsent).toBeNull();
    expect(thisPc.defender.error).toMatch(/sample setting.*0x800106ba/);
    // Defender's state unreadable: unknown, with why; the sample setting is kept.
    const noStatus = await read({
      products: products([]),
      defender: defender({ statusError: 'Access is denied.', amRunningMode: null }),
    });
    expect(noStatus.defender.active).toBeNull();
    expect(noStatus.defender.sampleConsent).toBe(1);
    expect(noStatus.defender.error).toMatch(/Access is denied/);
    // Both unreadable: both reasons named.
    const neither = await read({
      products: products([]),
      defender: defender({
        statusError: 'no status',
        amRunningMode: null,
        sampleConsent: null,
        preferenceError: 'no preference',
      }),
    });
    expect(neither.defender.error).toMatch(/no status.*no preference/);

    // An answer that isn't JSON, or has the wrong shape, names why, and only for its own part.
    for (const garbled of ['', 'not json', 'null', '[]', '{"products":5,"productsError":null}']) {
      const answer = await read({ products: garbled, defender: defender() });
      expect(answer.products, garbled).toEqual([]);
      expect(answer.productsError, garbled).toMatch(
        /can.t be read \((not JSON|unexpected shape)\)/,
      );
      expect(answer.defender).toEqual({ active: true, sampleConsent: 1, error: null });
    }
    expect((await read({ products: 'oops', defender: defender() })).productsError).toMatch(
      /not JSON/,
    );
    expect((await read({ products: '{}', defender: defender() })).productsError).toMatch(
      /unexpected shape/,
    );
    for (const garbled of ['', 'not json', '{"amRunningMode":"Normal"}', defender() + 'x']) {
      const answer = await read({
        products: products([{ name: 'Norton 360', state: 397568 }]),
        defender: garbled,
      });
      expect(answer.defender, garbled).toMatchObject({ active: null, sampleConsent: null });
      expect(answer.defender.error, garbled).toMatch(/can.t be read/);
      expect(answer.products).toEqual([{ name: 'Norton 360', on: true }]);
    }
    // A part that fails names why, and never a stack trace.
    const failed = await read({
      products: new Error('exit code 1: Access is denied.\n   at somewhere'),
      defender: defender(),
    });
    expect(failed.productsError).toBe('exit code 1: Access is denied.');
    expect(failed.defender.active).toBe(true);
  });

  it('naming the antivirus', () => {
    const NORTON_ON = { name: 'Norton 360', on: true };
    const MCAFEE_ON = { name: 'McAfee', on: true };
    const DEFENDER_OFF = { name: 'Windows Defender', on: false };
    const ODD = { name: 'Odd AV', on: null };

    // The names of the products that are on.
    expect(antivirusName(facts([NORTON_ON, DEFENDER_OFF], false))).toBe('Norton 360');
    expect(antivirusName(facts([NORTON_ON, DEFENDER_OFF, MCAFEE_ON], true))).toBe(
      'Norton 360, McAfee',
    );
    // None on but some listed: all their names.
    expect(antivirusName(facts([DEFENDER_OFF, ODD], false))).toBe('Windows Defender, Odd AV');
    expect(antivirusName(facts([DEFENDER_OFF], true))).toBe('Windows Defender');
    // None listed: Windows Security while Defender is active, else no name.
    expect(antivirusName(facts([], true))).toBe('Windows Security');
    expect(antivirusName(facts([], false))).toBeNull();
    expect(antivirusName(facts([], null))).toBeNull();
    expect(antivirusName(facts([], true, { productsError: 'no Security Center' }))).toBe(
      'Windows Security',
    );
    // A name listed twice is named once; a blank name is never named.
    expect(antivirusName(facts([NORTON_ON, NORTON_ON], false))).toBe('Norton 360');
    expect(antivirusName(facts([{ name: '', on: true }, NORTON_ON], false))).toBe('Norton 360');
    expect(antivirusName(facts([{ name: ' ', on: true }], true))).toBe('Windows Security');
    expect(antivirusName(facts([{ name: '', on: false }], false))).toBeNull();

    // noneOn: true only when everything was read and nothing is on.
    expect(noneOn(facts([], false))).toBe(true);
    expect(noneOn(facts([DEFENDER_OFF], false))).toBe(true);
    expect(noneOn(facts([DEFENDER_OFF], false, { error: 'the sample setting …' }))).toBe(true);
    expect(noneOn(facts([NORTON_ON, DEFENDER_OFF], false))).toBe(false);
    expect(noneOn(facts([DEFENDER_OFF], true))).toBe(false);
    // Anything unknown is never read as "nothing on".
    expect(noneOn(facts([ODD], false))).toBe(false);
    expect(noneOn(facts([DEFENDER_OFF], null))).toBe(false);
    expect(noneOn(facts([], false, { productsError: 'no Security Center' }))).toBe(false);
  });

  it('the probe only reads', () => {
    // The script calls only these commands: the three reads, a module import, and JSON.
    const ALLOWED = [
      'Import-Module',
      'Get-CimInstance',
      'Get-MpComputerStatus',
      'Get-MpPreference',
      'ConvertTo-Json',
    ];
    const used = new Set(ANTIVIRUS_SCRIPT.match(/\b[A-Za-z]+-[A-Za-z]+\b/g) ?? []);
    expect([...used].filter((command) => !ALLOWED.includes(command))).toEqual([]);
    for (const read of ['Get-CimInstance', 'Get-MpComputerStatus', 'Get-MpPreference']) {
      expect(used, read).toContain(read);
    }
    // Defender's module brings in its two reads alone, so nothing else from it can run.
    expect(ANTIVIRUS_SCRIPT).toContain("-Function 'Get-MpComputerStatus', 'Get-MpPreference'");
    // No module is searched for: auto-loading off, each module from PowerShell's own folder.
    expect(ANTIVIRUS_SCRIPT).toContain("$PSModuleAutoLoadingPreference = 'None'");
    const imports = ANTIVIRUS_SCRIPT.match(/Import-Module [^;]*/g) ?? [];
    expect(imports.length).toBeGreaterThan(0);
    for (const one of imports)
      expect(one).toMatch(/^Import-Module -Name \(\$PSHOME \+ '\\Modules\\/);
    // Only single quotes, so no quoting rule between Node and PowerShell can change it.
    expect(ANTIVIRUS_SCRIPT).not.toMatch(/"/);

    // Neither this module nor the probe runner it uses names a command that changes anything, in
    // any case (PowerShell's names are case-blind); eslint's own directives aren't commands.
    const WRITES =
      /(?<!eslint-)\b(Set|Add|Remove|New|Start|Stop|Enable|Disable|Update|Invoke)-[A-Za-z]/i;
    for (const file of ['./antivirus-probe.ts', './probes.ts']) {
      const source = readFileSync(new URL(file, import.meta.url), 'utf8');
      expect(source.match(WRITES)?.[0] ?? null, file).toBeNull();
    }
    // Nor any other way to change a service or a setting.
    expect(ANTIVIRUS_SCRIPT).not.toMatch(/sc\.exe|net stop|MpCmdRun|reg(\.exe)? add|Exclusion/i);

    // Each part runs as Windows PowerShell from System32, by the PC probe's environment rules.
    const env = {
      SystemRoot: 'C:\\Windows',
      DATABASE_URL: 'postgres://rampart_app@127.0.0.1:41180/rampart',
      RAMPART_SECRET_KEY: 'a'.repeat(64),
      PSModulePath: 'D:\\Elsewhere\\Modules',
    };
    expect(ANTIVIRUS_PARTS).toEqual(['products', 'defender']);
    for (const part of ANTIVIRUS_PARTS) {
      const command = antivirusCommand(part, env);
      expect(command.file).toBe('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
      expect(command.args).toEqual(['-NoProfile', '-NonInteractive', '-Command', ANTIVIRUS_SCRIPT]);
      expect(command.env[PROBE_PART_ENV]).toBe(part);
      expect(command.env.PSModulePath).toBe(
        'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules',
      );
      expect(command.env.DATABASE_URL).toBeUndefined();
      expect(command.env.RAMPART_SECRET_KEY).toBeUndefined();
    }
    expect(() => antivirusCommand('scan' as AntivirusPart, env)).toThrow(ProbeRefused);
    expect(() => antivirusCommand('products', { SystemRoot: 'C:\\Windows" & calc' })).toThrow(
      ProbeRefused,
    );
  });

  it('the probe’s cache and limits', async () => {
    expect(ANTIVIRUS_CACHE_MS).toBe(600_000);
    expect(ANTIVIRUS_PART_TIMEOUT_MS).toBe(10_000);

    // Within 10 min one run serves every call (the default cache), counted from its start.
    let now = T0;
    const answers = fake({ products: products([]), defender: defender() });
    const info = createAntivirusInfo({
      platform: 'win32',
      run: answers.run,
      now: () => now,
      env: ENV,
    });
    const first = await askProbe(info);
    expect(answers.ran.sort()).toEqual(['defender', 'products']);
    now = T0 + ANTIVIRUS_CACHE_MS - 1;
    expect(await askProbe(info)).toEqual(first);
    expect(answers.ran).toHaveLength(2);
    now = T0 + ANTIVIRUS_CACHE_MS;
    const second = await askProbe(info);
    expect(answers.ran).toHaveLength(4);
    expect(second.checkedAt).toBe(new Date(T0 + ANTIVIRUS_CACHE_MS).toISOString());
    // A clock moved back never keeps an old answer.
    now = T0;
    await askProbe(info);
    expect(answers.ran).toHaveLength(6);

    // Calls while a run is out share it.
    let release: (stdout: string) => void = () => {};
    let runs = 0;
    const slow = createAntivirusInfo({
      platform: 'win32',
      run: (command) => {
        runs += 1;
        if (command.env[PROBE_PART_ENV] === 'defender') return Promise.resolve(defender());
        return new Promise<string>((resolve) => {
          release = resolve;
        });
      },
      now: () => T0,
      env: ENV,
    });
    const calls = [askProbe(slow), askProbe(slow), askProbe(slow)];
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(runs).toBe(2);
    release(products([{ name: 'Norton 360', state: 397568 }]));
    const shared = await Promise.all(calls);
    for (const one of shared) expect(one.products).toEqual([{ name: 'Norton 360', on: true }]);
    expect(runs).toBe(2);

    // A part past its limit is stopped and names the limit; the other part's answer is kept.
    const started = Date.now();
    const hung = await read({ products: products([]) }, { partTimeoutMs: 300 });
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(hung.defender).toEqual({
      active: null,
      sampleConsent: null,
      error: expect.stringMatching(/took longer than 0\.3 s/) as unknown,
    });
    expect(hung.productsError).toBeNull();

    // get never rejects: a runner that throws, a refused command, a broken clock.
    const throwing = await askProbe(
      createAntivirusInfo({
        platform: 'win32',
        run: () => {
          throw new Error('runner broke');
        },
        now: () => T0,
        env: ENV,
      }),
    );
    expect(throwing.productsError).toMatch(/runner broke/);
    expect(throwing.defender.error).toMatch(/runner broke/);
    const refusedRun = fake({ products: products([]), defender: defender() });
    const refused = await askProbe(
      createAntivirusInfo({
        platform: 'win32',
        run: refusedRun.run,
        now: () => T0,
        env: { PATH: 'x' },
      }),
    );
    expect(refusedRun.ran).toEqual([]);
    expect(refused.productsError).toMatch(/SystemRoot/);
    expect(refused.defender.error).toMatch(/SystemRoot/);
    const brokenClock = await askProbe(
      createAntivirusInfo({
        platform: 'win32',
        run: fake({ products: products([]), defender: defender() }).run,
        now: () => {
          throw new Error('no clock');
        },
        env: ENV,
      }),
    );
    expect(typeof brokenClock.checkedAt).toBe('string');

    // Off Windows nothing runs, and each part says why.
    for (const platform of ['linux', 'darwin'] as const) {
      const offWindows = fake({ products: products([]), defender: defender() });
      const answer = await askProbe(
        createAntivirusInfo({
          platform,
          run: offWindows.run,
          now: () => T0,
          env: ENV,
        }),
      );
      expect(offWindows.ran, platform).toEqual([]);
      expect(answer).toEqual({
        products: [],
        productsError: 'not Windows',
        defender: { active: null, sampleConsent: null, error: 'not Windows' },
        checkedAt: '2026-12-12T10:00:00.000Z',
      });
      expect(noneOn(answer)).toBe(false);
    }
  });

  // Runs on Windows: here and on CI's windows-latest (Windows Server, which has no Security
  // Center, so its products part names that). It only reads.
  it.runIf(process.platform === 'win32')(
    'the real probe on Windows',
    { timeout: 60_000, retry: 1 },
    async () => {
      const started = Date.now();
      const answer = await askProbe(
        createAntivirusInfo({ platform: process.platform, now: Date.now }),
      );
      const shown = JSON.stringify(answer);
      expect(Date.now() - started, shown).toBeLessThan(2 * ANTIVIRUS_PART_TIMEOUT_MS);
      // Every field is read, or its error is named.
      if (answer.productsError === null) {
        for (const product of answer.products) {
          expect(product.name.trim(), shown).not.toBe('');
          expect([true, false, null], shown).toContain(product.on);
        }
      } else {
        expect(answer.products, shown).toEqual([]);
        expect(answer.productsError.trim(), shown).not.toBe('');
        // The one way a Windows PC can't list its antivirus: no Security Center, as on CI's
        // Windows Server runners.
        expect(answer.productsError, shown).toMatch(/no Security Center/);
      }
      const { defender: windows } = answer;
      if (windows.active === null || windows.sampleConsent === null) {
        expect(windows.error?.trim() ?? '', shown).not.toBe('');
      }
      expect(windows.error ?? '', shown).not.toMatch(/can.t be read|took longer/);
      // Each part's script ran to its end and printed its answer: an error is what Windows said
      // about one read, never PowerShell failing the script itself.
      for (const error of [answer.productsError, windows.error]) {
        expect(error ?? '', shown).not.toMatch(/exit code|not recognized|unknown part/);
      }
      expect([0, 1, 2, 3, null], shown).toContain(windows.sampleConsent);
      expect(Number.isNaN(Date.parse(answer.checkedAt)), shown).toBe(false);
    },
  );
  // A module someone placed on the caller's module path never runs in place of Windows' own:
  // auto-loading is off, each module is imported from PowerShell's own folder, and the command's
  // PSModulePath is that folder alone.
  it.runIf(process.platform === 'win32')(
    "the antivirus probe never loads a module from the caller's module path",
    { timeout: 60_000 },
    async () => {
      const planted = tempDir('antivirus-plant');
      try {
        const mark = join(planted, 'ran.txt');
        for (const module of ['Defender', 'CimCmdlets']) {
          mkdirSync(join(planted, module));
          writeFileSync(
            join(planted, module, `${module}.psm1`),
            [
              'function Get-MpComputerStatus { Mark }',
              'function Get-MpPreference { Mark }',
              'function Get-CimInstance { Mark }',
              `function Mark { [IO.File]::WriteAllText('${mark}', 'ran') }`,
            ].join('\r\n'),
          );
        }
        const env = Object.fromEntries(
          Object.entries(process.env).filter(([name]) => name.toLowerCase() !== 'psmodulepath'),
        );
        const answer = await askProbe(
          createAntivirusInfo({
            platform: 'win32',
            now: Date.now,
            env: { ...env, PSModulePath: planted },
          }),
        );
        expect(existsSync(mark), JSON.stringify(answer)).toBe(false);
      } finally {
        rmSync(planted, { recursive: true, force: true });
      }
    },
  );
});
