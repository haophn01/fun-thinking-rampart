// Setup's machine steps (installer/setup/, sprint installer M1), each run through its command
// line as Setup runs it, with every Windows tool replaced by a recording fake. Nothing here
// changes this machine: no runtime is installed, no root trusted and no firewall rule added.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import type { NetworkInterfaceInfo } from 'node:os';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runInstallFile, serverNames, type Machine } from '../../installer/setup/install-file.ts';
import type { Io, RunTool, ToolResult } from '../../installer/setup/run.ts';
import { canBind, runPorts } from '../../installer/setup/ports.ts';
import { runVcredist, VCREDIST_PIN } from '../../installer/setup/vcredist.ts';

const root = join(import.meta.dirname, '..', '..');
const WINDOWS_ENV = { SystemRoot: 'C:\\Windows' };
const SYSTEM32 = 'C:\\Windows\\System32\\';

let work: string;
let dataDir: string;

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), 'rampart-setup-'));
  dataDir = join(work, 'Rampart');
});

afterEach(() => {
  rmSync(work, { recursive: true, force: true });
});

/** Collects what a step prints. */
function capture(): Io & { stdout: string[]; stderr: string[] } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    stdout,
    stderr,
    out: (line) => stdout.push(line),
    err: (line) => stderr.push(line),
  };
}

interface Call {
  file: string;
  args: readonly string[];
}

/** A RunTool that records each call and answers from `answer`, or exit 0 with no output. */
function fakeTools(answer: (call: Call) => Partial<ToolResult> | undefined = () => undefined): {
  calls: Call[];
  run: RunTool;
} {
  const calls: Call[] = [];
  return {
    calls,
    run: (file, args) => {
      const call = { file, args: [...args] };
      calls.push(call);
      return { status: 0, stdout: '', stderr: '', ...answer(call) };
    },
  };
}

function iface(address: string, internal = false): NetworkInterfaceInfo {
  return {
    address,
    netmask: '255.255.255.0',
    family: 'IPv4',
    mac: '00:00:00:00:00:00',
    internal,
    cidr: `${address}/24`,
  };
}

function iface6(address: string): NetworkInterfaceInfo {
  return {
    address,
    netmask: 'ffff:ffff:ffff:ffff::',
    family: 'IPv6',
    mac: '00:00:00:00:00:00',
    internal: false,
    cidr: `${address}/64`,
    scopeid: 0,
  };
}

const SHOP: Machine = {
  hostname: 'SHOP-PC',
  domain: null,
  interfaces: {
    Ethernet: [iface('192.168.1.20'), iface6('fe80::1')],
    'Loopback Pseudo-Interface 1': [iface('127.0.0.1', true)],
  },
};

const installFile = () => join(dataDir, 'config', 'install.json');
const readInstall = () =>
  JSON.parse(readFileSync(installFile(), 'utf8')) as Record<string, unknown>;

function writeInstall(text: string): void {
  mkdirSync(join(dataDir, 'config'), { recursive: true });
  writeFileSync(installFile(), text);
}

async function write(version = '1.0.0', machine: Machine = SHOP) {
  const io = capture();
  const code = await runInstallFile(['write', '--data-dir', dataDir, '--version', version], {
    io,
    machine: () => machine,
  });
  return { code, io };
}

describe('install.json', () => {
  it('install.json keeps its schema and data folder', async () => {
    // A first run makes the file: schema 1, the data folder, the version and the names.
    const first = await write('1.0.0');
    expect(first.code, first.io.stderr.join('\n')).toBe(0);
    expect(readInstall()).toEqual({
      schema: 1,
      dataDir,
      version: '1.0.0',
      serverNames: ['SHOP-PC', 'shop-pc.local', '192.168.1.20'],
    });
    // UTF-8 with no BOM, and no temp file left behind (it went through a rename).
    const bytes = readFileSync(installFile());
    expect([...bytes.subarray(0, 3)]).not.toEqual([0xef, 0xbb, 0xbf]);
    expect(bytes.toString('utf8').startsWith('{')).toBe(true);
    expect(readdirSync(join(dataDir, 'config'))).toEqual(['install.json']);

    // A later run keeps schema, dataDir and every key it doesn't write, byte for byte.
    const kept = {
      schema: 1,
      dataDir,
      version: '0.9.0',
      ports: { https: 8443, app: 41081, postgres: 41180 },
      serverNames: ['OLD-NAME'],
      root: { sha1: 'a'.repeat(40), sha256: 'b'.repeat(64) },
      database: { name: 'rampart', owner: 'rampart_owner', app: 'rampart_app', createdAt: 'x' },
      later: { kept: true },
    };
    // A BOM some Windows tools add is read past (as the app reads it), and never written.
    writeInstall(`${String.fromCharCode(0xfeff)}${JSON.stringify(kept)}`);
    const second = await write('1.0.1');
    expect(second.code, second.io.stderr.join('\n')).toBe(0);
    expect(readInstall()).toEqual({
      ...kept,
      version: '1.0.1',
      serverNames: ['SHOP-PC', 'shop-pc.local', '192.168.1.20'],
    });
    expect(readFileSync(installFile())[0]).toBe(0x7b);

    // A file naming another data folder, or that isn't JSON, is refused, and nothing is written.
    const refusals: [string, RegExp][] = [
      [JSON.stringify({ ...kept, dataDir: join(work, 'Other') }), /another data folder/i],
      ['{ not json', /isn't readable/i],
      ['[]', /isn't readable/i],
      ['null', /isn't readable/i],
      [JSON.stringify({ ...kept, schema: 2 }), /newer/i],
      [JSON.stringify({ dataDir }), /isn't readable/i],
      [JSON.stringify({ schema: 1 }), /isn't readable/i],
    ];
    for (const [text, plain] of refusals) {
      writeInstall(text);
      const refused = await write('2.0.0');
      expect(refused.code, text).toBe(1);
      expect(refused.io.stderr[0], text).toMatch(/^rampart-setup install-file write: /);
      expect(refused.io.stderr[0], text).toMatch(plain);
      expect(refused.io.stderr.slice(1).every((line) => line.startsWith('Details: '))).toBe(true);
      expect(readFileSync(installFile(), 'utf8'), text).toBe(text);
      expect(readdirSync(join(dataDir, 'config')), text).toEqual(['install.json']);
    }

    // A version that isn't numbers and dots, or a relative data folder, is refused.
    rmSync(installFile());
    expect((await write('1.0; rm')).code).toBe(1);
    const relative = capture();
    expect(
      await runInstallFile(['write', '--data-dir', 'Rampart', '--version', '1'], {
        io: relative,
        machine: () => SHOP,
      }),
    ).toBe(1);
    expect(existsSync(installFile())).toBe(false);
  });

  it("server names are the computer's names and addresses", async () => {
    // The computer name, then <name>.local, then each up IPv4 address but loopback and 169.254.
    expect(serverNames(SHOP)).toEqual(['SHOP-PC', 'shop-pc.local', '192.168.1.20']);
    // In a domain, its FQDN comes after .local.
    expect(
      serverNames({
        hostname: 'Shop-PC',
        domain: 'corp.example.com',
        interfaces: {
          Ethernet: [iface('10.0.0.5'), iface('169.254.10.2')],
          WiFi: [iface('172.16.4.9'), iface('10.0.0.5')],
          vEthernet: [iface('127.0.0.2')],
        },
      }),
    ).toEqual(['Shop-PC', 'shop-pc.local', 'shop-pc.corp.example.com', '10.0.0.5', '172.16.4.9']);
    // A name that isn't a valid DNS name is dropped; the addresses stay.
    for (const hostname of ['SHOP_PC', 'BÜRO-PC', '-PC', 'PC-', 'a'.repeat(64), '']) {
      expect(
        serverNames({ hostname, domain: 'corp.example.com', interfaces: SHOP.interfaces }),
        hostname,
      ).toEqual(['192.168.1.20']);
    }
    // A domain that isn't a DNS name drops only the FQDN.
    expect(serverNames({ ...SHOP, domain: 'bad_domain.local' })).toEqual([
      'SHOP-PC',
      'shop-pc.local',
      '192.168.1.20',
    ]);

    // With no name left, write exits 1 in plain words and writes nothing.
    const none = await write('1.0.0', {
      hostname: 'SHOP_PC',
      domain: null,
      interfaces: { Loopback: [iface('127.0.0.1', true)], APIPA: [iface('169.254.1.1')] },
    });
    expect(none.code).toBe(1);
    expect(none.io.stderr[0]).toMatch(/^rampart-setup install-file write: .*name/);
    expect(existsSync(installFile())).toBe(false);
  });
});

/**
 * Setup may show a step's plain line to the shop, so it holds none of the contract's
 * PLAIN_WORDS_BANNED (A1 adds the list to apps/api/src/contract/ops.ts; this is its copy).
 */
const BANNED = [
  'certificate',
  'SSL',
  'TLS',
  'HTTPS',
  'port',
  'database',
  'Postgres',
  'Caddy',
  'service',
  'firewall',
  'DNS',
  'IP address',
  'root',
  'CA',
];

function expectPlain(line: string | undefined): void {
  const text = (line ?? '').replace(/^rampart-setup \S+ \S+: /, '');
  expect(text.length, line).toBeGreaterThan(0);
  for (const word of BANNED) {
    expect(new RegExp(`\\b${word}\\b`, 'i').test(text), `${word} in: ${text}`).toBe(false);
  }
}

const RUNTIME_KEY = 'HKLM\\SOFTWARE\\Microsoft\\VisualStudio\\14.0\\VC\\Runtimes\\x64';

/** What reg.exe prints for the runtime's key. */
function runtimeKey(version: string, installed = '0x1'): string {
  return [
    '',
    `HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\VisualStudio\\14.0\\VC\\Runtimes\\x64`,
    `    Version    REG_SZ    ${version}`,
    `    Installed    REG_DWORD    ${installed}`,
    '    Major    REG_DWORD    0xe',
    '    Minor    REG_DWORD    0x32',
    '    Bld    REG_DWORD    0x8b87',
    '    Rbld    REG_DWORD    0x0',
    '',
  ].join('\r\n');
}

const MISSING_KEY = {
  status: 1,
  stderr: 'ERROR: The system was unable to find the specified registry key or value.\r\n',
};

describe('the Visual C++ runtime', () => {
  it('the Visual C++ runtime is installed only when missing', async () => {
    // vcredist.ts carries the pin itself (components.json isn't installed), and they agree.
    const pinned = (
      JSON.parse(readFileSync(join(root, 'installer', 'components.json'), 'utf8')) as {
        name: string;
        version: string;
        sha256: string;
      }[]
    ).find((c) => c.name === 'vcredist');
    expect(VCREDIST_PIN).toEqual({ version: pinned?.version, sha256: pinned?.sha256 });

    const bytes = Buffer.from('a stand-in for VC_redist.x64.exe');
    const installer = join(work, 'VC_redist.x64.exe');
    writeFileSync(installer, bytes);
    const pin = {
      version: '14.52.37029.0',
      sha256: createHash('sha256').update(bytes).digest('hex'),
    };

    async function ensure(
      key: Partial<ToolResult>,
      exit = 0,
      options: { file?: string; usePin?: typeof pin } = {},
    ) {
      const io = capture();
      const tools = fakeTools((call) =>
        call.file === `${SYSTEM32}reg.exe` ? key : { status: exit, stdout: '' },
      );
      const code = await runVcredist(['ensure', '--installer', options.file ?? installer], {
        io,
        run: tools.run,
        env: WINDOWS_ENV,
        pin: options.usePin ?? pin,
      });
      return { code, io, calls: tools.calls };
    }
    const ranInstaller = (calls: Call[]) => calls.filter((call) => call.file === installer);

    // The key is read from the 64-bit registry by System32's reg.exe.
    const missing = await ensure(MISSING_KEY);
    expect(missing.code, missing.io.stderr.join('\n')).toBe(0);
    expect(missing.calls[0]).toEqual({
      file: `${SYSTEM32}reg.exe`,
      args: ['query', RUNTIME_KEY, '/reg:64'],
    });
    // Missing: installed quietly, with no restart.
    expect(ranInstaller(missing.calls)).toEqual([
      { file: installer, args: ['/install', '/quiet', '/norestart'] },
    ]);

    // Not installed, or older than the pin: installed. The same or newer: nothing runs.
    for (const [key, runs] of [
      [runtimeKey('v14.52.37029.00', '0x0'), true],
      [runtimeKey('v14.50.35719.00'), true],
      [runtimeKey('v14.52.37028.00'), true],
      [runtimeKey('v13.99.99999.00'), true],
      [runtimeKey('v14.52.37029.00'), false],
      [runtimeKey('v14.52.37030.00'), false],
      [runtimeKey('v14.60.10000.00'), false],
      [runtimeKey('v15.0.0.0'), false],
    ] as const) {
      const result = await ensure({ status: 0, stdout: key });
      expect(result.code, key).toBe(0);
      expect(ranInstaller(result.calls).length, key).toBe(runs ? 1 : 0);
    }
    // A Version that can't be read falls back to Major, Minor, Bld and Rbld (14.50.35719.0).
    const garbled = await ensure({ status: 0, stdout: runtimeKey('garbled') });
    expect(ranInstaller(garbled.calls).length).toBe(1);

    // 0, 1638 (a newer one is there) and 3010 (restart needed) succeed; 3010 says restart-later.
    for (const exit of [0, 1638]) {
      const result = await ensure(MISSING_KEY, exit);
      expect(result.code, String(exit)).toBe(0);
      expect(result.io.stdout, String(exit)).not.toContain('restart-later');
    }
    const restart = await ensure(MISSING_KEY, 3010);
    expect(restart.code).toBe(0);
    expect(restart.io.stdout).toContain('restart-later');

    // Any other code exits 1 in plain words, with the code in the details.
    const failed = await ensure(MISSING_KEY, 1603);
    expect(failed.code).toBe(1);
    expect(failed.io.stderr[0]).toMatch(/^rampart-setup vcredist ensure: /);
    expectPlain(failed.io.stderr[0]);
    expect(failed.io.stderr.slice(1).join('\n')).toContain('1603');

    // A wrong SHA-256 refuses before anything runs.
    const wrong = await ensure(MISSING_KEY, 0, { usePin: { ...pin, sha256: 'f'.repeat(64) } });
    expect(wrong.code).toBe(1);
    expectPlain(wrong.io.stderr[0]);
    expect(wrong.io.stderr.join('\n')).toContain(pin.sha256);
    expect(ranInstaller(wrong.calls)).toEqual([]);
    // So do a missing installer and a relative path.
    const gone = await ensure(MISSING_KEY, 0, { file: join(work, 'nope.exe') });
    expect(gone.code).toBe(1);
    expect(gone.calls.filter((call) => call.file !== `${SYSTEM32}reg.exe`)).toEqual([]);
    const relative = await ensure(MISSING_KEY, 0, { file: 'VC_redist.x64.exe' });
    expect(relative.code).toBe(1);
    expect(relative.calls.filter((call) => call.file !== `${SYSTEM32}reg.exe`)).toEqual([]);
    // Nothing is installed when the runtime is current, even with a damaged installer.
    const current = await ensure({ status: 0, stdout: runtimeKey('v14.52.37029.00') }, 0, {
      usePin: { ...pin, sha256: 'f'.repeat(64) },
    });
    expect(current.code).toBe(0);
    expect(ranInstaller(current.calls)).toEqual([]);
  });
});

/** What `netsh interface ipv4 show excludedportrange protocol=tcp` prints. */
function excludedRanges(...ranges: [number, number, string?][]): string {
  return [
    '',
    'Protocol tcp Port Exclusion Ranges',
    '',
    'Start Port    End Port      ',
    '----------    --------      ',
    ...ranges.map(
      ([start, end, mark = ' ']) =>
        `${String(start).padStart(10)}  ${String(end).padStart(10)}     ${mark}`,
    ),
    '',
    '* - Administered port exclusions.',
    '',
  ].join('\r\n');
}

/** What `netstat -a -n -o` prints: each listener, then a connection and a UDP socket to ignore. */
function listeners(...locals: string[]): string {
  return [
    '',
    'Active Connections',
    '',
    '  Proto  Local Address          Foreign Address        State           PID',
    ...locals.map((local) =>
      local.startsWith('[')
        ? `  TCP    ${local.padEnd(23)}[::]:0                 LISTENING       4`
        : `  TCP    ${local.padEnd(23)}0.0.0.0:0              LISTENING       4`,
    ),
    '  TCP    127.0.0.1:41181        127.0.0.1:50000        ESTABLISHED     77',
    '  UDP    0.0.0.0:41182          *:*                                    88',
    '',
  ].join('\r\n');
}

describe('ports', () => {
  it("ports avoid Windows' reserved ranges and busy ports", async () => {
    async function pick(
      options: {
        excluded?: string;
        listening?: string;
        refuse?: number[];
        netshFails?: boolean;
      } = {},
    ) {
      const io = capture();
      const binds: string[] = [];
      const tools = fakeTools((call) => {
        if (call.file === `${SYSTEM32}netsh.exe`) {
          return options.netshFails === true
            ? { status: 1, stdout: 'The requested operation requires elevation.' }
            : { status: 0, stdout: options.excluded ?? excludedRanges() };
        }
        if (call.file === `${SYSTEM32}netstat.exe`) {
          return { status: 0, stdout: options.listening ?? listeners() };
        }
        return { status: 9 };
      });
      const code = await runPorts(['pick', '--data-dir', dataDir], {
        io,
        run: tools.run,
        env: WINDOWS_ENV,
        canBind: (host, port) => {
          binds.push(`${host}:${String(port)}`);
          return Promise.resolve(!(options.refuse ?? []).includes(port));
        },
      });
      return { code, io, calls: tools.calls, binds };
    }
    const ports = () => (existsSync(installFile()) ? readInstall().ports : undefined);

    // Nothing in the way: 443, and the first of each loopback range.
    const free = await pick();
    expect(free.code, free.io.stderr.join('\n')).toBe(0);
    expect(ports()).toEqual({ https: 443, app: 41080, postgres: 41180 });
    // Windows' reserved ranges come from System32's netsh, the listeners from its netstat.
    expect(free.calls).toEqual([
      {
        file: `${SYSTEM32}netsh.exe`,
        args: ['interface', 'ipv4', 'show', 'excludedportrange', 'protocol=tcp'],
      },
      { file: `${SYSTEM32}netstat.exe`, args: ['-a', '-n', '-o'] },
    ]);
    // https is checked on every address, the app and Postgres on loopback.
    expect(free.binds).toEqual(['0.0.0.0:443', '127.0.0.1:41080', '127.0.0.1:41180']);

    // https goes 443 → 8443 → 9443 → 10443: 443 has a listener, 8443 is reserved, and 9443 won't
    // bind. A reserved range, a listener on IPv6 and one on IPv4 move the app and Postgres too.
    rmSync(installFile());
    const moved = await pick({
      excluded: excludedRanges([8443, 8443], [41080, 41081, '*']),
      listening: listeners('0.0.0.0:443', '[::]:41082', '127.0.0.1:41180'),
      refuse: [9443],
    });
    expect(moved.code, moved.io.stderr.join('\n')).toBe(0);
    expect(ports()).toEqual({ https: 10443, app: 41083, postgres: 41181 });

    // A recorded port is kept while it is free, even with an earlier one free.
    writeInstall(
      JSON.stringify({ schema: 1, dataDir, ports: { https: 9443, app: 41090, postgres: 41190 } }),
    );
    expect((await pick()).code).toBe(0);
    expect(ports()).toEqual({ https: 9443, app: 41090, postgres: 41190 });
    // A recorded port that is busy, or now reserved, moves to the first free one.
    const busy = await pick({
      excluded: excludedRanges([41190, 41199]),
      listening: listeners('0.0.0.0:9443'),
    });
    expect(busy.code).toBe(0);
    expect(ports()).toEqual({ https: 443, app: 41090, postgres: 41180 });
    // The three never share a port.
    writeInstall(JSON.stringify({ schema: 1, dataDir, ports: { app: 41180 } }));
    expect((await pick()).code).toBe(0);
    expect(ports()).toEqual({ https: 443, app: 41180, postgres: 41181 });

    // With none left in a range, it exits 1 in plain words and changes nothing.
    writeInstall(JSON.stringify({ schema: 1, dataDir }));
    const before = readFileSync(installFile(), 'utf8');
    const none = await pick({ refuse: [443, 8443, 9443, 10443] });
    expect(none.code).toBe(1);
    expect(none.io.stderr[0]).toMatch(/^rampart-setup ports pick: /);
    expectPlain(none.io.stderr[0]);
    expect(none.io.stderr.join('\n')).toMatch(/443, 8443, 9443, 10443/);
    const noApp = await pick({ excluded: excludedRanges([41000, 41099]) });
    expect(noApp.code).toBe(1);
    expect(noApp.io.stderr.join('\n')).toMatch(/41080-41099/);
    // So does a netsh that fails: a reserved range is never guessed at.
    const blind = await pick({ netshFails: true });
    expect(blind.code).toBe(1);
    expect(readFileSync(installFile(), 'utf8')).toBe(before);

    // The real bind check: a port someone listens on isn't free (M1's own range, 3230-3239).
    const taken = createServer();
    await new Promise<void>((done) => taken.listen(3232, '127.0.0.1', done));
    try {
      expect(await canBind('127.0.0.1', 3232)).toBe(false);
    } finally {
      await new Promise((done) => taken.close(done));
    }
    expect(await canBind('127.0.0.1', 3232)).toBe(true);
  });
});
