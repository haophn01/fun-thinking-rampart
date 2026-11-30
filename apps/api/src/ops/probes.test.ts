import { describe, expect, it } from 'vitest';
import { checkStateSchema, type StatusCheck } from '../contract';
import {
  PROBE_DRIVE_ENV,
  PROBE_SCRIPT,
  ProbeRefused,
  driveLetterOf,
  probeChecks,
  probeCommand,
  probePc,
  runProbeCommand,
} from './probes';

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
    };
    const command = probeCommand('C', env);
    expect(command.file).toBe('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
    expect(command.args).toEqual(['-NoProfile', '-NonInteractive', '-Command', PROBE_SCRIPT]);
    // The drive goes through the environment, so the script is the same text for every drive.
    expect(command.env[PROBE_DRIVE_ENV]).toBe('C');
    expect(probeCommand('D', env).args).toEqual(command.args);
    expect(PROBE_SCRIPT).not.toMatch(/"/);
    // Only what PowerShell needs reaches it: never the database URL or a key.
    expect(command.env.DATABASE_URL).toBeUndefined();
    expect(command.env.RAMPART_SECRET_KEY).toBeUndefined();
    expect(command.env.SystemRoot).toBe('C:\\Windows');

    // Anything but one letter is refused before anything runs.
    for (const bad of ['', 'CD', '1', 'C:', 'C\\', ' C', 'Ç']) {
      expect(() => probeCommand(bad, env), JSON.stringify(bad)).toThrow(ProbeRefused);
    }
    // So is a SystemRoot that isn't a plain absolute folder.
    for (const root of ['', 'Windows', 'C:\\Windows" & calc', '\\\\server\\Windows']) {
      expect(() => probeCommand('C', { ...env, SystemRoot: root }), root).toThrow(ProbeRefused);
    }
    expect(() => probeCommand('C', { PATH: 'x' })).toThrow(ProbeRefused);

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

  it.runIf(process.platform === 'win32')(
    'the probe reads this PC without admin rights',
    { timeout: 120_000 },
    async () => {
      const drive = driveLetterOf(process.cwd()) ?? 'C';
      const stdout = await runProbeCommand(
        probeCommand(drive, process.env),
        AbortSignal.timeout(60_000),
      );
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
});
