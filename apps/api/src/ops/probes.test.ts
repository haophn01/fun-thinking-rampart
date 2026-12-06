import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkStateSchema, type StatusCheck } from '../contract';
import {
  PART_TIMEOUT_MS,
  PROBE_DRIVE_ENV,
  PROBE_PARTS,
  PROBE_PART_ENV,
  PROBE_SCRIPT,
  ProbeRefused,
  driveLetterOf,
  probeChecks,
  probeCommand,
  probePc,
  runProbeCommand,
  runProbeParts,
  type ProbeCommand,
  type ProbePart,
} from './probes';
import { PROBE_TIMEOUT_MS } from './status';
import { suiteTempDir } from '../testing/temp-dir';

const tempDir = suiteTempDir();

/** What the probe script prints, as `ConvertTo-Json -Compress` would. */
function output(reading: {
  bitlocker?: string | null;
  bitlockerError?: string | null;
  profiles?: { alias: string; category: string }[] | null;
  profilesError?: string | null;
}): string {
  return JSON.stringify({
    bitlocker: null,
    bitlockerError: null,
    profiles: [],
    profilesError: null,
    ...reading,
  });
}

const PRIVATE = { alias: 'Ethernet', category: 'Private' };
const PUBLIC = { alias: 'Wi-Fi', category: 'Public' };
const DOMAIN = { alias: 'Office', category: 'DomainAuthenticated' };

const stateOf = (check: StatusCheck) => check.state;

describe('the PC probe', () => {
  it('probe answers map to GO, NO GO or —', () => {
    // BitLocker: 1 is on, 2 is off, and anything else can't be told apart, so it is —.
    const disk = (bitlocker: string | null) =>
      probeChecks(output({ bitlocker, profiles: [PRIVATE] }))['disk-encrypted'];
    expect(stateOf(disk('1'))).toBe('go');
    expect(stateOf(disk('2'))).toBe('nogo');
    for (const other of ['0', '3', '5', '6', null, 'on']) {
      const check = disk(other);
      expect(check.state, String(other)).toBe('na');
      // The raw value is kept for the IT helper, and no value says so.
      expect(check.details.join('\n'), String(other)).toContain(other ?? 'none reported');
    }

    // The network: any Public profile is NO GO, all Private or domain is GO, none is —.
    const network = (profiles: { alias: string; category: string }[]) =>
      probeChecks(output({ bitlocker: '1', profiles })).network;
    expect(stateOf(network([PRIVATE]))).toBe('go');
    expect(stateOf(network([PRIVATE, DOMAIN]))).toBe('go');
    expect(stateOf(network([DOMAIN]))).toBe('go');
    expect(stateOf(network([PUBLIC]))).toBe('nogo');
    expect(stateOf(network([PRIVATE, PUBLIC]))).toBe('nogo');
    expect(stateOf(network([]))).toBe('na');
    // A category Windows may add later is neither, so it can't be called GO.
    expect(stateOf(network([PRIVATE, { alias: 'Odd', category: 'Something' }]))).toBe('na');
    // The details name each connection and how it is set.
    expect(network([PRIVATE, PUBLIC]).details).toEqual(
      expect.arrayContaining([expect.stringContaining('Ethernet: Private')]),
    );

    // A part of the script that failed is — for its own check only, with the reason kept.
    const half = probeChecks(output({ bitlockerError: 'Access is denied.', profiles: [PUBLIC] }));
    expect(half['disk-encrypted'].state).toBe('na');
    expect(half['disk-encrypted'].line).toMatch(/^Couldn.t check/);
    expect(half['disk-encrypted'].details.join('\n')).toContain('Access is denied.');
    expect(half.network.state).toBe('nogo');
    const other = probeChecks(output({ bitlocker: '1', profiles: null, profilesError: 'boom' }));
    expect(other.network.state).toBe('na');
    expect(other.network.line).toMatch(/^Couldn.t check/);
    expect(other['disk-encrypted'].state).toBe('go');

    // Output the parser can't read is — for both, in words, never a stack trace.
    for (const garbled of ['', 'not json', '[]', '{"bitlocker":5}', 'null']) {
      const checks = probeChecks(garbled);
      for (const check of [checks.network, checks['disk-encrypted']]) {
        expect(check.state, garbled).toBe('na');
        expect(check.line, garbled).toMatch(/^Couldn.t check/);
        expect(check.details.join('\n'), garbled).not.toMatch(/\n\s+at /);
      }
    }

    // Control characters from the PC never reach the details.
    const noisy = probeChecks(
      output({
        bitlocker: '1',
        profiles: [{ alias: 'Eth\u0000er\u001bnet', category: 'Private' }],
      }),
    );
    // eslint-disable-next-line no-control-regex
    expect(noisy.network.details.join('')).not.toMatch(/[\u0000-\u001f]/);
  });

  it('the probe runs one fixed script', async () => {
    // The data folder's drive letter, or none for a folder that isn't on one.
    expect(driveLetterOf('C:\\ProgramData\\Rampart')).toBe('C');
    expect(driveLetterOf('d:\\Rampart')).toBe('D');
    expect(driveLetterOf('\\\\server\\share\\Rampart')).toBeNull();
    expect(driveLetterOf('\\\\?\\C:\\Rampart')).toBeNull();
    expect(driveLetterOf('/var/lib/rampart')).toBeNull();
    expect(driveLetterOf('C:relative')).toBeNull();

    const env = {
      SystemRoot: 'C:\\Windows',
      DATABASE_URL: 'postgres://rampart_app@127.0.0.1:41180/rampart',
      RAMPART_SECRET_KEY: 'a'.repeat(64),
      PATH: 'C:\\Windows\\System32',
      PSModulePath:
        'C:\\Users\\someone\\Modules;C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules',
      psmodulepath: 'C:\\Elsewhere',
    };
    const command = probeCommand('C', 'bitlocker', env);
    expect(command.file).toBe('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
    expect(command.args).toEqual(['-NoProfile', '-NonInteractive', '-Command', PROBE_SCRIPT]);
    // The drive and the part go through the environment, so the script is the same text for
    // every drive and both parts.
    expect(command.env[PROBE_DRIVE_ENV]).toBe('C');
    expect(command.env[PROBE_PART_ENV]).toBe('bitlocker');
    const network = probeCommand('D', 'network', env);
    expect(network.args).toEqual(command.args);
    expect(network.env[PROBE_PART_ENV]).toBe('network');
    expect(PROBE_PARTS).toEqual(['bitlocker', 'network']);
    expect(PROBE_SCRIPT).not.toMatch(/"/);
    // PowerShell's own modules only, whatever the caller's module path says, in any case.
    const modulePaths = Object.entries(command.env).filter(
      ([name]) => name.toLowerCase() === 'psmodulepath',
    );
    expect(modulePaths).toEqual([
      ['PSModulePath', 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules'],
    ]);
    // Each name reaches PowerShell once, so Windows never picks between two spellings.
    const names = Object.keys(
      probeCommand('C', 'bitlocker', { ...env, SYSTEMROOT: 'C:\\Other' }).env,
    );
    expect(new Set(names.map((name) => name.toLowerCase())).size).toBe(names.length);
    // Only what PowerShell needs reaches it: never the database URL or a key.
    expect(command.env.DATABASE_URL).toBeUndefined();
    expect(command.env.RAMPART_SECRET_KEY).toBeUndefined();
    expect(command.env.SystemRoot).toBe('C:\\Windows');

    // Anything but one letter is refused before anything runs.
    for (const bad of ['', 'CD', '1', 'C:', 'C\\', ' C', 'Ç']) {
      expect(() => probeCommand(bad, 'bitlocker', env), JSON.stringify(bad)).toThrow(ProbeRefused);
    }
    // So is a part the script doesn't have.
    expect(() => probeCommand('C', 'disk' as ProbePart, env)).toThrow(ProbeRefused);
    // So is a SystemRoot that isn't a plain absolute folder.
    for (const root of ['', 'Windows', 'C:\\Windows" & calc', '\\\\server\\Windows']) {
      expect(() => probeCommand('C', 'network', { ...env, SystemRoot: root }), root).toThrow(
        ProbeRefused,
      );
    }
    expect(() => probeCommand('C', 'network', { PATH: 'x' })).toThrow(ProbeRefused);

    // A data folder with no drive letter is refused by the real probe without running anything.
    await expect(
      probePc('\\\\server\\share\\Rampart', new AbortController().signal),
    ).rejects.toThrow(ProbeRefused);

    // The runner takes an argument array with no shell: shell syntax arrives as plain text.
    const literal = ['a & echo hacked', '%PATH%', '$(whoami)', '"quoted"', 'x | y'];
    const echoed = await runProbeCommand(
      {
        file: process.execPath,
        args: ['-e', 'process.stdout.write(JSON.stringify(process.argv.slice(1)))', ...literal],
        env: {},
      },
      new AbortController().signal,
    );
    expect(JSON.parse(echoed)).toEqual(literal);

    // The signal kills a run that hangs, and a failed run rejects.
    const controller = new AbortController();
    const started = Date.now();
    const hung = runProbeCommand(
      { file: process.execPath, args: ['-e', 'setTimeout(() => {}, 60000)'], env: {} },
      controller.signal,
    );
    setTimeout(() => {
      controller.abort();
    }, 200);
    await expect(hung).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(10_000);
    await expect(
      runProbeCommand(
        { file: process.execPath, args: ['-e', 'process.exit(3)'], env: {} },
        new AbortController().signal,
      ),
    ).rejects.toThrow();
  });

  it('a part that hangs or fails keeps the other part’s answer', async () => {
    const env = { SystemRoot: 'C:\\Windows' };
    const BITLOCKER_ON = '{"bitlocker":"1","bitlockerError":null}';
    const PROFILES =
      '{"profiles":[{"alias":"Ethernet","category":"Private"}],"profilesError":null}';
    /** A stand-in for PowerShell: each part answers as `answers` says, or hangs until stopped. */
    function fake(answers: Partial<Record<ProbePart, string | Error>>) {
      const ran: ProbePart[] = [];
      const run = (command: ProbeCommand, signal: AbortSignal) => {
        const part = command.env[PROBE_PART_ENV] as ProbePart;
        ran.push(part);
        const answer = answers[part];
        if (typeof answer === 'string') return Promise.resolve(answer);
        if (answer instanceof Error) return Promise.reject(answer);
        return new Promise<string>((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            reject(new Error('stopped'));
          });
        });
      };
      return { run, ran };
    }
    const read = (stdout: string) => JSON.parse(stdout) as Record<string, unknown>;
    // The whole probe's own limit, so nothing here can hang the test.
    const fresh = () => AbortSignal.timeout(5_000);

    // Both parts run, side by side, each as its own PowerShell.
    const both = fake({ bitlocker: BITLOCKER_ON, network: PROFILES });
    const text = await runProbeParts('C', env, fresh(), { run: both.run }).catch(String);
    expect(both.ran.sort(), text).toEqual(['bitlocker', 'network']);
    const answered = read(text);
    expect(answered).toEqual({ ...read(BITLOCKER_ON), ...read(PROFILES) });
    const checks = probeChecks(JSON.stringify(answered));
    expect([checks['disk-encrypted'].state, checks.network.state]).toEqual(['go', 'go']);

    // A part that hangs is stopped at its own limit, and the other part's answer is kept.
    const started = Date.now();
    const hung = read(
      await runProbeParts('C', env, fresh(), {
        run: fake({ bitlocker: BITLOCKER_ON }).run,
        partTimeoutMs: 300,
      }),
    );
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(hung.bitlocker).toBe('1');
    expect(hung.profiles).toBeNull();
    expect(hung.profilesError).toMatch(/took longer than 0\.3 s/);
    const halves = probeChecks(JSON.stringify(hung));
    expect(halves['disk-encrypted'].state).toBe('go');
    expect(halves.network.state).toBe('na');
    expect(halves.network.details.join('\n')).toMatch(/took longer/);
    expect(
      read(
        await runProbeParts('C', env, fresh(), {
          run: fake({ network: PROFILES }).run,
          partTimeoutMs: 300,
        }),
      ),
    ).toMatchObject({ bitlocker: null, profiles: [{ alias: 'Ethernet' }], profilesError: null });

    // A part that fails, or answers what the parser can't read, is that part's error alone.
    const failed = read(
      await runProbeParts('C', env, fresh(), {
        run: fake({ bitlocker: new Error('exit code 1: Access is denied.'), network: PROFILES })
          .run,
      }),
    );
    expect(failed.bitlockerError).toMatch(/Access is denied/);
    expect(failed.profiles).toEqual([{ alias: 'Ethernet', category: 'Private' }]);
    for (const garbled of ['', 'not json', PROFILES, '{"bitlocker":5,"bitlockerError":null}']) {
      const mixed = read(
        await runProbeParts('C', env, fresh(), {
          run: fake({ bitlocker: garbled, network: PROFILES }).run,
        }),
      );
      expect(mixed.bitlocker, garbled).toBeNull();
      expect(mixed.bitlockerError, garbled).toMatch(/can.t be read/);
      expect(mixed.profilesError, garbled).toBeNull();
    }

    // The caller stopping the whole probe stops both parts, and the probe rejects.
    const caller = new AbortController();
    const stopped = runProbeParts('C', env, caller.signal, { run: fake({}).run });
    setTimeout(() => {
      caller.abort();
    }, 50);
    await expect(stopped).rejects.toThrow();
    // Nothing runs for a drive that isn't one letter.
    const none = fake({});
    await expect(runProbeParts('CD', env, fresh(), { run: none.run })).rejects.toThrow(
      ProbeRefused,
    );
    expect(none.ran).toEqual([]);
    // Each part's limit leaves room inside the status page's own.
    expect(PART_TIMEOUT_MS).toBeLessThan(PROBE_TIMEOUT_MS);
  });

  // One retry: on a busy CI runner the first call can meet Windows' CIM service cold, and both
  // parts are stopped at their 10 s limit (run 47294945198). The second, warm run proves the probe
  // works; its assertions are the same.
  it.runIf(process.platform === 'win32')(
    'the probe reads this PC without admin rights',
    { timeout: 120_000, retry: 1 },
    async () => {
      // The real probe, as the status page runs it: both parts, well inside the page's limit.
      const started = Date.now();
      const stdout = await probePc(
        driveLetterOf(process.cwd()) === null ? 'C:\\' : process.cwd(),
        AbortSignal.timeout(PROBE_TIMEOUT_MS),
      );
      expect(Date.now() - started, stdout).toBeLessThan(PART_TIMEOUT_MS);
      const parsed = JSON.parse(stdout) as Record<string, unknown>;
      // Both parts of the script ran: each gave its value, not an error.
      expect(parsed.bitlockerError ?? null, stdout).toBeNull();
      expect(parsed.profilesError ?? null, stdout).toBeNull();
      // The parser reads it: the profiles as a list, and BitLocker's value as text or none.
      expect(Array.isArray(parsed.profiles), stdout).toBe(true);
      expect(parsed.bitlocker === null || typeof parsed.bitlocker === 'string', stdout).toBe(true);
      const checks = probeChecks(stdout);
      for (const check of [checks.network, checks['disk-encrypted']]) {
        expect(checkStateSchema.options).toContain(check.state);
        expect(check.details.join('\n'), stdout).not.toMatch(/can.t be read/);
      }
    },
  );

  // PowerShell finds a command it hasn't loaded by searching every module on PSModulePath. The
  // probe never does: a CI runner's huge module path made that search outlast the probe's limit
  // (run 46369007252), and a module someone planted on the path would run in its place.
  it.runIf(process.platform === 'win32')(
    "the probe never loads a module from the caller's module path",
    { timeout: 120_000 },
    async () => {
      const planted = tempDir('probe-plant');
      try {
        const mark = join(planted, 'ran.txt');
        mkdirSync(join(planted, 'NetConnection'));
        writeFileSync(
          join(planted, 'NetConnection', 'NetConnection.psm1'),
          [
            'function Get-NetConnectionProfile {',
            `  [IO.File]::WriteAllText('${mark}', 'ran')`,
            "  [pscustomobject]@{ InterfaceAlias = 'Planted'; NetworkCategory = 'Private' }",
            '}',
          ].join('\r\n'),
        );
        // Windows names are case-blind, so the caller's own PSModulePath goes, whatever its case.
        const env = Object.fromEntries(
          Object.entries(process.env).filter(([name]) => name.toLowerCase() !== 'psmodulepath'),
        );
        const drive = driveLetterOf(process.cwd()) ?? 'C';
        const stdout = await runProbeCommand(
          probeCommand(drive, 'network', { ...env, PSModulePath: planted }),
          AbortSignal.timeout(60_000),
        );
        expect(existsSync(mark), stdout).toBe(false);
        expect(stdout).not.toContain('Planted');
        expect(
          (JSON.parse(stdout) as Record<string, unknown>).profilesError ?? null,
          stdout,
        ).toBeNull();
      } finally {
        rmSync(planted, { recursive: true, force: true });
      }
    },
  );
});
