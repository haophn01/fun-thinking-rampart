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
import { createHash, X509Certificate } from 'node:crypto';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runInstallFile, serverNames, type Machine } from '../../installer/setup/install-file.ts';
import {
  runTool,
  SPAWN_OPTIONS,
  systemTool,
  type Io,
  type RunTool,
  type ToolResult,
} from '../../installer/setup/run.ts';
import { PERMISSIONS_POLICY } from '../../apps/api/src/security/headers.ts';
import { COLORS, FONT_FAMILIES } from '../../apps/web/src/look/tokens.ts';
import { selfSignedCertificate } from '../../e2e/helpers/tls.ts';
import { runFirewall } from '../../installer/setup/firewall.ts';
import {
  caddyRootPath,
  renderCaddyfile,
  ROOT_WAIT_MS,
  runHttps,
} from '../../installer/setup/https.ts';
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

    // On Windows a folder named in another case, or with a trailing backslash, is the same
    // folder: it is accepted, and the file keeps its own spelling.
    if (process.platform === 'win32') {
      for (const spelling of [dataDir.toUpperCase(), `${dataDir}\\`]) {
        writeInstall(JSON.stringify({ ...kept, dataDir: spelling }));
        const same = await write('1.0.2');
        expect(same.code, spelling).toBe(0);
        expect(readInstall().dataDir, spelling).toBe(spelling);
      }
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
    // Each kind is checked on loopback only, https too.
    expect(free.binds).toEqual(['127.0.0.1:443', '127.0.0.1:41080', '127.0.0.1:41180']);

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

  it('ports pick listens only on this computer while it picks', async () => {
    // A listen on every address could make Windows ask to let node.exe through its firewall, and
    // "Allow" would add a rule that outlives Rampart: every candidate, https's too, is checked on
    // 127.0.0.1. Every https candidate but the last refuses, so each one is tried.
    const binds: string[] = [];
    const tools = fakeTools((call) =>
      call.file === `${SYSTEM32}netsh.exe`
        ? { stdout: excludedRanges([41080, 41098]) }
        : { stdout: listeners('[::]:41180', '0.0.0.0:41181') },
    );
    const io = capture();
    const code = await runPorts(['pick', '--data-dir', dataDir], {
      io,
      run: tools.run,
      env: WINDOWS_ENV,
      canBind: (host, port) => {
        binds.push(`${host}:${String(port)}`);
        return Promise.resolve(port !== 443 && port !== 8443 && port !== 9443);
      },
    });
    expect(code, io.stderr.join('\n')).toBe(0);
    expect(readInstall().ports).toEqual({ https: 10443, app: 41099, postgres: 41182 });
    expect(binds).toEqual([
      '127.0.0.1:443',
      '127.0.0.1:8443',
      '127.0.0.1:9443',
      '127.0.0.1:10443',
      '127.0.0.1:41099',
      '127.0.0.1:41182',
    ]);
  });
});

/** The stand-in offline page's one style block, as its bytes stand between the tags. */
const STAND_IN_STYLE = '\n      body {\n        color: #111111;\n      }\n    ';

/** A program folder ({app}) with the repo's Caddyfile template and an offline page. */
function appFolder(): string {
  const app = join(work, 'Program Files', 'Rampart');
  mkdirSync(join(app, 'caddy', 'offline'), { recursive: true });
  writeFileSync(
    join(app, 'caddy', 'Caddyfile.template'),
    readFileSync(join(root, 'installer', 'caddy', 'Caddyfile.template')),
  );
  writeFileSync(
    join(app, 'caddy', 'offline', 'index.html'),
    `<!doctype html><title>x</title><style>${STAND_IN_STYLE}</style>`,
  );
  return app;
}

const SHOP_INSTALL = {
  schema: 1,
  ports: { https: 443, app: 41080, postgres: 41180 },
  serverNames: ['SHOP-PC', 'shop-pc.local', '192.168.1.20'],
};

const slashes = (path: string) => path.replaceAll('\\', '/');

function https(argv: string[], tools = fakeTools(), clock = { now: 0 }) {
  const io = capture();
  const code = runHttps(argv, {
    io,
    run: tools.run,
    env: WINDOWS_ENV,
    now: () => clock.now,
    sleep: (ms) => {
      clock.now += ms;
      return Promise.resolve();
    },
  });
  return code.then((exit) => ({ code: exit, io, calls: tools.calls }));
}

describe('the Caddyfile', () => {
  it('the Caddyfile serves only HTTPS to the app on loopback', async () => {
    const app = appFolder();
    writeInstall(JSON.stringify({ ...SHOP_INSTALL, dataDir }));
    const made = await https(['caddyfile', '--app-dir', app, '--data-dir', dataDir]);
    expect(made.code, made.io.stderr.join('\n')).toBe(0);
    const text = readFileSync(join(dataDir, 'config', 'Caddyfile'), 'utf8');
    const lines = text.split('\n').map((line) => line.trim());

    // Global options: no admin endpoint, no redirect server, no trust store change by Caddy, its
    // storage under the data folder, and the https port.
    // HTTP/3 is off, so Caddy opens no UDP listener and sends no Alt-Svc header: TCP on the https
    // port is its only listener.
    expect(blockLines(blockLines(lines, '{'), 'servers {')).toEqual(['protocols h1 h2']);
    expect(text).not.toMatch(/\bh3\b|http3|quic/i);
    for (const option of [
      'admin off',
      'auto_https disable_redirects',
      'skip_install_trust',
      `storage file_system "${slashes(dataDir)}/caddy"`,
      'https_port 443',
      `output file "${slashes(dataDir)}/logs/RampartCaddy/caddy.log" {`,
      'roll_keep 3',
    ]) {
      expect(lines, option).toContain(option);
    }
    // One site for every name on the https port, from Caddy's own root, to the app on loopback.
    expect(lines).toContain(
      'https://SHOP-PC:443, https://shop-pc.local:443, https://192.168.1.20:443 {',
    );
    expect(lines).toContain('tls internal');
    expect(lines).toContain('reverse_proxy 127.0.0.1:41080');
    expect(text).not.toMatch(/localhost/);
    // Nothing on port 80: no plain http site and no http_port.
    expect(text).not.toMatch(/http:\/\//);
    expect(text).not.toMatch(/http_port|:80\b/);
    // The offline page answers 502, 503 and 504, keeping the status.
    expect(lines).toContain('handle_errors 502 503 504 {');
    expect(lines).toContain(`root * "${slashes(app)}/caddy/offline"`);
    expect(lines).toContain('status {err.status_code}');
    expect(text).not.toMatch(/@@/);
    // Caddy's log folder exists for it.
    expect(existsSync(join(dataDir, 'logs', 'RampartCaddy'))).toBe(true);

    // A quote, brace or newline can't reach the file: not in a name, and not in a path.
    const template = readFileSync(join(root, 'installer', 'caddy', 'Caddyfile.template'), 'utf8');
    const good = {
      names: ['SHOP-PC'],
      httpsPort: 443,
      appPort: 41080,
      dataDir,
      appDir: app,
      offlinePage: `<style>${STAND_IN_STYLE}</style>`,
    };
    expect(renderCaddyfile(template, good)).toContain('https://SHOP-PC:443 {');
    const bad: Partial<typeof good>[] = [
      { names: ['SHOP-PC"'] },
      { names: ['SHOP-PC {'] },
      { names: ['shop}pc'] },
      { names: ['SHOP-PC\n}'] },
      { names: ['SHOP-PC:80'] },
      { names: [] },
      { dataDir: join(work, 'a"b') },
      { dataDir: join(work, 'a{b}') },
      { appDir: join(work, 'line\nbreak') },
      { appDir: 'relative' },
      { httpsPort: 0 },
      { appPort: 70000 },
    ];
    for (const change of bad) {
      expect(
        () => renderCaddyfile(template, { ...good, ...change }),
        JSON.stringify(change),
      ).toThrow();
    }
    // A name in install.json that isn't valid refuses the whole file, which stays as it was.
    for (const name of ['SHOP-PC"', 'a{b', 'x\ny', '127.0.0.1', '']) {
      writeInstall(JSON.stringify({ ...SHOP_INSTALL, dataDir, serverNames: ['SHOP-PC', name] }));
      const refused = await https(['caddyfile', '--app-dir', app, '--data-dir', dataDir]);
      expect(refused.code, name).toBe(1);
      expectPlain(refused.io.stderr[0]);
      expect(readFileSync(join(dataDir, 'config', 'Caddyfile'), 'utf8'), name).toBe(text);
    }
    // So do missing ports and a missing offline page.
    writeInstall(JSON.stringify({ ...SHOP_INSTALL, dataDir, ports: {} }));
    expect((await https(['caddyfile', '--app-dir', app, '--data-dir', dataDir])).code).toBe(1);
    writeInstall(JSON.stringify({ ...SHOP_INSTALL, dataDir }));
    rmSync(join(app, 'caddy', 'offline', 'index.html'));
    expect((await https(['caddyfile', '--app-dir', app, '--data-dir', dataDir])).code).toBe(1);
  });
});

/** The lines inside the block that `opener` starts, its nested blocks included. */
function blockLines(lines: readonly string[], opener: string): string[] {
  const start = lines.indexOf(opener);
  expect(start, opener).toBeGreaterThanOrEqual(0);
  let depth = 0;
  for (let at = start; at < lines.length; at += 1) {
    const line = lines[at] ?? '';
    depth += (line.match(/\{/g) ?? []).length - (line.match(/\}/g) ?? []).length;
    if (depth === 0) return lines.slice(start + 1, at);
  }
  throw new Error(`${opener} isn't closed`);
}

/** The CSP a style block's bytes need: `'sha256-<base64>'`, as a browser hashes them. */
const styleHash = (style: string) =>
  `'sha256-${createHash('sha256').update(style, 'utf8').digest('base64')}'`;

/** Caddy's own page's headers, as the network edge contract gives them, for a style hash. */
function offlineHeaders(hash: string): string[] {
  return [
    `Content-Security-Policy "default-src 'none'; style-src ${hash}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"`,
    'Strict-Transport-Security "max-age=31536000; includeSubDomains"',
    'X-Content-Type-Options "nosniff"',
    'X-Frame-Options "DENY"',
    'Referrer-Policy "no-referrer"',
    `Permissions-Policy "${PERMISSIONS_POLICY}"`,
    'Cache-Control "no-store"',
    '-Server',
    '-Via',
  ];
}

describe("Caddy's own page", () => {
  it("Caddy's own page carries the security headers", async () => {
    const app = appFolder();
    const page = join(app, 'caddy', 'offline', 'index.html');
    writeInstall(JSON.stringify({ ...SHOP_INSTALL, dataDir }));
    const caddyfile = async () => {
      const made = await https(['caddyfile', '--app-dir', app, '--data-dir', dataDir]);
      expect(made.code, made.io.stderr.join('\n')).toBe(0);
      return readFileSync(join(dataDir, 'config', 'Caddyfile'), 'utf8')
        .split('\n')
        .map((line) => line.trim());
    };

    // The offline page (502, 503 and 504) gets every header the contract names, with a CSP
    // pinned to the hash of the installed page's one style block, and no Server or Via header.
    const lines = await caddyfile();
    const errors = blockLines(lines, 'handle_errors 502 503 504 {');
    expect(blockLines(errors, 'header {').sort()).toEqual(
      offlineHeaders(styleHash(STAND_IN_STYLE)).sort(),
    );
    // Every other answer is the app's, passed on unchanged: Caddy adds no CSP or other header of
    // its own there, and takes away only the Server and Via headers that would name it.
    const site = blockLines(
      lines,
      'https://SHOP-PC:443, https://shop-pc.local:443, https://192.168.1.20:443 {',
    );
    const outside = site.filter((line) => !errors.includes(line));
    expect(outside.filter((line) => /^header\b/.test(line))).toEqual([
      'header -Server',
      'header -Via',
    ]);
    expect(outside.join('\n')).not.toMatch(/Content-Security-Policy|Strict-Transport|nosniff/i);

    // The hash is the installed page's, byte for byte: Windows line endings change it.
    const crlf = STAND_IN_STYLE.replaceAll('\n', '\r\n');
    writeFileSync(page, `<!doctype html>\r\n<STYLE media="screen">${crlf}</STYLE>\r\n`);
    expect(
      blockLines(blockLines(await caddyfile(), 'handle_errors 502 503 504 {'), 'header {'),
    ).toContain(offlineHeaders(styleHash(crlf))[0]);
    // The real page as the repo ships it.
    const real = readFileSync(join(root, 'installer', 'caddy', 'offline', 'index.html'), 'utf8');
    writeFileSync(page, real);
    const realStyles = [...real.matchAll(/<style>([\s\S]*?)<\/style>/g)].map((m) => m[1] ?? '');
    expect(realStyles).toHaveLength(1);
    // A style attribute would need a hash of its own: the page has none.
    expect(real).not.toMatch(/\sstyle\s*=/i);
    const realLines = await caddyfile();
    expect(blockLines(blockLines(realLines, 'handle_errors 502 503 504 {'), 'header {')).toContain(
      offlineHeaders(styleHash(realStyles[0] ?? ''))[0],
    );
    const written = readFileSync(join(dataDir, 'config', 'Caddyfile'), 'utf8');

    // A page with no style block, or two, can't be pinned: Setup stops and the file stays.
    for (const bad of [
      '<!doctype html><title>x</title>',
      `<style>${STAND_IN_STYLE}</style><style>p { color: #111111; }</style>`,
      `<style>${STAND_IN_STYLE}`,
    ]) {
      writeFileSync(page, bad);
      const refused = await https(['caddyfile', '--app-dir', app, '--data-dir', dataDir]);
      expect(refused.code, bad).toBe(1);
      expectPlain(refused.io.stderr[0]);
      expect(readFileSync(join(dataDir, 'config', 'Caddyfile'), 'utf8'), bad).toBe(written);
    }
  });
});

/** A certificate that is no CA (basicConstraints CA:FALSE), made once with openssl. */
const NOT_A_CA = `-----BEGIN CERTIFICATE-----
MIIBhDCCASqgAwIBAgIUCWri48ez33D3gLiSas5Nie366KgwCgYIKoZIzj0EAwIw
GzEZMBcGA1UEAwwQbm90LWEtY2EuZXhhbXBsZTAeFw0yNjExMzAwMzE0MTFaFw0z
NjExMjcwMzE0MTFaMBsxGTAXBgNVBAMMEG5vdC1hLWNhLmV4YW1wbGUwWTATBgcq
hkjOPQIBBggqhkjOPQMBBwNCAAQmpX1XQUVusAvMJOnz5+5UAjeN4ZgiqXu7GKpS
q5SfYMHWyuIpGvME6Z6515/oIB/xZsWAxxGk90Y+wB4AhNs6o0wwSjAMBgNVHRMB
Af8EAjAAMBsGA1UdEQQUMBKCEG5vdC1hLWNhLmV4YW1wbGUwHQYDVR0OBBYEFHHL
vulOGrnrfO+TWYY159Qr1OxzMAoGCCqGSM49BAMCA0gAMEUCIQDNCkatShxy6tW7
85KAwEuUPLpZOKqVhHf18D2tuftTfgIgKxZu6/R8pk2x0sb0A/X4ACtkBAQ4Ccv2
yPRhKG1rHLE=
-----END CERTIFICATE-----
`;

function thumbprints(pem: string): { sha1: string; sha256: string } {
  const raw = new X509Certificate(pem).raw;
  return {
    sha1: createHash('sha1').update(raw).digest('hex'),
    sha256: createHash('sha256').update(raw).digest('hex'),
  };
}

describe('trusting the root', () => {
  it('the root is trusted once and removed by its thumbprint', async () => {
    writeInstall(JSON.stringify({ ...SHOP_INSTALL, dataDir }));
    const certutil = `${SYSTEM32}certutil.exe`;
    const caddyRoot = caddyRootPath(dataDir);
    const trustCopy = join(dataDir, 'config', 'trust', 'root.crt');
    const putRoot = (pem: string) => {
      mkdirSync(join(caddyRoot, '..'), { recursive: true });
      writeFileSync(caddyRoot, pem);
    };
    const first = selfSignedCertificate().cert;
    const firstPrints = thumbprints(first);

    // Caddy makes its root a few seconds after it starts: trust waits for it.
    const clock = { now: 0 };
    const tools = fakeTools();
    const waiting = fakeTools();
    let polls = 0;
    const waited = await (async () => {
      const io = capture();
      const code = await runHttps(['trust', '--data-dir', dataDir], {
        io,
        run: waiting.run,
        env: WINDOWS_ENV,
        now: () => clock.now,
        sleep: (ms) => {
          clock.now += ms;
          polls += 1;
          if (polls === 6) putRoot(first);
          return Promise.resolve();
        },
      });
      return { code, io };
    })();
    expect(waited.code, waited.io.stderr.join('\n')).toBe(0);
    expect(clock.now).toBeGreaterThan(0);
    expect(clock.now).toBeLessThan(ROOT_WAIT_MS);
    // It copies the root for the app, adds it with System32's certutil to the machine's Root
    // store, and records both hashes.
    expect(readFileSync(trustCopy, 'utf8')).toBe(new X509Certificate(first).toString());
    expect(waiting.calls).toEqual([
      { file: certutil, args: ['-addstore', '-f', 'Root', trustCopy] },
    ]);
    expect(readInstall().root).toEqual(firstPrints);
    expect(readInstall().serverNames).toEqual(SHOP_INSTALL.serverNames);

    // The same root again runs no certutil.
    const again = await https(['trust', '--data-dir', dataDir], tools);
    expect(again.code).toBe(0);
    expect(again.calls).toEqual([]);

    // A changed root deletes the old one by its sha1 first, then adds the new one.
    const second = selfSignedCertificate().cert;
    putRoot(second);
    const swapped = await https(['trust', '--data-dir', dataDir]);
    expect(swapped.code, swapped.io.stderr.join('\n')).toBe(0);
    expect(swapped.calls).toEqual([
      { file: certutil, args: ['-delstore', 'Root', firstPrints.sha1] },
      { file: certutil, args: ['-addstore', '-f', 'Root', trustCopy] },
    ]);
    expect(readInstall().root).toEqual(thumbprints(second));

    // A failed add records nothing, so the next run tries again.
    putRoot(first);
    const refusedAdd = await https(
      ['trust', '--data-dir', dataDir],
      fakeTools((call) => (call.args[0] === '-addstore' ? { status: 5 } : undefined)),
    );
    expect(refusedAdd.code).toBe(1);
    expectPlain(refusedAdd.io.stderr[0]);
    expect(readInstall().root).toBeUndefined();

    // Anything but a CA is refused, and nothing runs.
    putRoot(NOT_A_CA);
    const leaf = await https(['trust', '--data-dir', dataDir]);
    expect(leaf.code).toBe(1);
    expect(leaf.calls).toEqual([]);
    expect(leaf.io.stderr.join('\n')).toMatch(/CA/);

    // No root within 60 s: exit 1 in plain words.
    rmSync(caddyRoot);
    const late = { now: 0 };
    const never = await https(['trust', '--data-dir', dataDir], fakeTools(), late);
    expect(never.code).toBe(1);
    expectPlain(never.io.stderr[0]);
    expect(late.now).toBeGreaterThanOrEqual(ROOT_WAIT_MS);
    expect(late.now).toBeLessThan(ROOT_WAIT_MS + 1000);
    expect(never.calls).toEqual([]);
    // A file that isn't a certificate yet (Caddy still writing it) is waited on, not refused.
    putRoot('-----BEGIN CERTIFICATE-----\nMIIB');
    expect((await https(['trust', '--data-dir', dataDir], fakeTools(), { now: 0 })).code).toBe(1);

    // untrust deletes by the recorded sha1, and forgets it.
    putRoot(second);
    expect((await https(['trust', '--data-dir', dataDir])).code).toBe(0);
    const removed = await https(['untrust', '--data-dir', dataDir]);
    expect(removed.code).toBe(0);
    expect(removed.calls).toEqual([
      { file: certutil, args: ['-delstore', 'Root', thumbprints(second).sha1] },
    ]);
    expect(readInstall().root).toBeUndefined();
    // With none recorded, it does nothing.
    const nothing = await https(['untrust', '--data-dir', dataDir]);
    expect(nothing.code).toBe(0);
    expect(nothing.calls).toEqual([]);
    // A root someone already removed by hand (CRYPT_E_NOT_FOUND) is fine; another failure isn't.
    for (const [status, code] of [
      [0x80092004, 0],
      [5, 1],
    ] as const) {
      writeInstall(JSON.stringify({ ...SHOP_INSTALL, dataDir, root: thumbprints(second) }));
      const result = await https(
        ['untrust', '--data-dir', dataDir],
        fakeTools(() => ({ status })),
      );
      expect(result.code, String(status)).toBe(code);
    }
  });
});

describe('the firewall rule', () => {
  it('the firewall rule allows only the HTTPS port on private networks', async () => {
    const netsh = `${SYSTEM32}netsh.exe`;
    const caddy = join(appFolder(), 'caddy', 'caddy.exe');
    writeFileSync(caddy, 'a stand-in for caddy.exe');
    writeInstall(
      JSON.stringify({ ...SHOP_INSTALL, dataDir, ports: { ...SHOP_INSTALL.ports, https: 8443 } }),
    );
    const firewall = async (argv: string[], tools = fakeTools()) => {
      const io = capture();
      const code = await runFirewall(argv, { io, run: tools.run, env: WINDOWS_ENV });
      return { code, io, calls: tools.calls };
    };
    const NO_RULE = { status: 1, stdout: 'No rules match the specified criteria.\r\n' };
    const RULE = ['advfirewall', 'firewall'];

    // allow: deletes the rule (missing is fine), then adds it for TCP on the https port, from the
    // computers on this one's own local network only, the private profile only, and caddy.exe
    // only.
    const allowed = await firewall(
      ['allow', '--caddy', caddy, '--data-dir', dataDir],
      fakeTools((call) => (call.args[2] === 'delete' ? NO_RULE : undefined)),
    );
    expect(allowed.code, allowed.io.stderr.join('\n')).toBe(0);
    expect(allowed.calls).toEqual([
      { file: netsh, args: [...RULE, 'delete', 'rule', 'name=Rampart HTTPS'] },
      {
        file: netsh,
        args: [
          ...RULE,
          'add',
          'rule',
          'name=Rampart HTTPS',
          'dir=in',
          'action=allow',
          'protocol=TCP',
          'localport=8443',
          'remoteip=localsubnet',
          'profile=private',
          `program=${caddy}`,
          'enable=yes',
        ],
      },
    ]);
    // A failed add exits 1 in plain words.
    const refused = await firewall(
      ['allow', '--caddy', caddy, '--data-dir', dataDir],
      fakeTools((call) =>
        call.args[2] === 'add' ? { status: 1, stdout: 'Access is denied.' } : undefined,
      ),
    );
    expect(refused.code).toBe(1);
    expectPlain(refused.io.stderr[0]);
    expect(refused.io.stderr.join('\n')).toContain('Access is denied.');
    // caddy.exe must be an absolute path to a file named caddy.exe that exists, with no quote.
    for (const bad of [
      'caddy.exe',
      join(work, 'other.exe'),
      join(work, 'missing', 'caddy.exe'),
      `${caddy}"`,
    ]) {
      const result = await firewall(['allow', '--caddy', bad, '--data-dir', dataDir]);
      expect(result.code, bad).toBe(1);
      expect(result.calls, bad).toEqual([]);
    }
    // No https port recorded: refused before netsh runs.
    writeInstall(JSON.stringify({ ...SHOP_INSTALL, dataDir, ports: {} }));
    const portless = await firewall(['allow', '--caddy', caddy, '--data-dir', dataDir]);
    expect(portless.code).toBe(1);
    expect(portless.calls).toEqual([]);

    // remove: deletes the rule; a missing one is fine.
    const removed = await firewall(['remove']);
    expect(removed.code).toBe(0);
    expect(removed.calls).toEqual([
      { file: netsh, args: [...RULE, 'delete', 'rule', 'name=Rampart HTTPS'] },
    ]);
    const missing = await firewall(
      ['remove', '--data-dir', dataDir],
      fakeTools((call) =>
        call.args[2] === 'delete' || call.args[2] === 'show' ? NO_RULE : undefined,
      ),
    );
    expect(missing.code).toBe(0);
    expect(missing.calls.map((call) => call.args[2])).toEqual(['delete', 'show']);
    // A delete that fails while the rule is still there isn't.
    const stuck = await firewall(
      ['remove'],
      fakeTools((call) =>
        call.args[2] === 'delete' ? { status: 1, stdout: 'Access is denied.' } : undefined,
      ),
    );
    expect(stuck.code).toBe(1);
    expectPlain(stuck.io.stderr[0]);
  });
});

/** The step files allowed to import node:child_process, each for its own no-shell runner. */
const RUNNER_FILES = ['run.ts', 'data-folder.ts'];

describe('running tools', () => {
  it('steps run Windows tools by absolute path with no shell', async () => {
    // Every command of every step, each with a fake that records what it would run.
    const app = appFolder();
    const caddy = join(app, 'caddy', 'caddy.exe');
    writeFileSync(caddy, 'a stand-in for caddy.exe');
    const installer = join(app, 'VC_redist.x64.exe');
    writeFileSync(installer, 'a stand-in for VC_redist.x64.exe');
    const tools = fakeTools((call) =>
      call.args[0] === 'query' ? MISSING_KEY : { status: 0, stdout: excludedRanges() },
    );
    const deps = { io: capture(), run: tools.run, env: WINDOWS_ENV };
    expect(
      await runVcredist(['ensure', '--installer', installer], {
        ...deps,
        pin: {
          version: '14.52.37029.0',
          sha256: createHash('sha256').update(readFileSync(installer)).digest('hex'),
        },
      }),
    ).toBe(0);
    expect(
      await runInstallFile(['write', '--data-dir', dataDir, '--version', '1'], {
        ...deps,
        machine: () => SHOP,
      }),
    ).toBe(0);
    expect(
      await runPorts(['pick', '--data-dir', dataDir], {
        ...deps,
        canBind: () => Promise.resolve(true),
      }),
    ).toBe(0);
    const clock = { now: () => 0, sleep: () => Promise.resolve() };
    expect(
      await runHttps(['caddyfile', '--app-dir', app, '--data-dir', dataDir], { ...deps, ...clock }),
    ).toBe(0);
    mkdirSync(join(caddyRootPath(dataDir), '..'), { recursive: true });
    writeFileSync(caddyRootPath(dataDir), selfSignedCertificate().cert);
    expect(await runHttps(['trust', '--data-dir', dataDir], { ...deps, ...clock })).toBe(0);
    expect(await runHttps(['untrust', '--data-dir', dataDir], { ...deps, ...clock })).toBe(0);
    expect(await runFirewall(['allow', '--caddy', caddy, '--data-dir', dataDir], deps)).toBe(0);
    expect(await runFirewall(['remove'], deps)).toBe(0);

    // Each is a System32 tool by its absolute path, or the bundled installer Setup named.
    const files = new Set(tools.calls.map((call) => call.file));
    expect([...files].sort()).toEqual(
      [
        installer,
        `${SYSTEM32}certutil.exe`,
        `${SYSTEM32}netsh.exe`,
        `${SYSTEM32}netstat.exe`,
        `${SYSTEM32}reg.exe`,
      ].sort(),
    );
    // Always an argument array: no argument holds a quote put there to survive a shell.
    for (const call of tools.calls) {
      expect(Array.isArray(call.args)).toBe(true);
      for (const arg of call.args) expect(arg, call.file).not.toMatch(/^".*"$/);
    }

    // System32 comes from %SystemRoot%, and only from a plain absolute one.
    expect(systemTool('reg.exe', { SystemRoot: 'D:\\Win' })).toBe('D:\\Win\\System32\\reg.exe');
    for (const odd of ['Windows', 'C:\\Win"dows', '\\\\server\\share', '']) {
      expect(systemTool('reg.exe', { SystemRoot: odd }), odd).toBe(
        'C:\\Windows\\System32\\reg.exe',
      );
    }

    // The real runner never starts a shell, and refuses a bare name instead of searching PATH.
    expect(SPAWN_OPTIONS.shell).toBe(false);
    for (const bare of ['certutil.exe', 'netsh', '.\\caddy.exe', 'bin/caddy.exe']) {
      const refused = runTool(bare, []);
      expect(refused.status, bare).toBeNull();
      expect(refused.error?.message, bare).toMatch(/absolute/);
    }
    // Arguments reach the program exactly, with nothing a shell would act on.
    const echoed = runTool(process.execPath, [
      '-e',
      'process.stdout.write(JSON.stringify(process.argv.slice(1)))',
      'two words',
      '"quoted"',
      'a&b|c>d',
      '%SystemRoot%',
    ]);
    expect(echoed.status, echoed.stderr).toBe(0);
    expect(JSON.parse(echoed.stdout)).toEqual(['two words', '"quoted"', 'a&b|c>d', '%SystemRoot%']);

    // And no step file starts a program any other way.
    const setupDir = join(root, 'installer', 'setup');
    for (const file of readdirSync(setupDir).filter((name) => name.endsWith('.ts'))) {
      const source = readFileSync(join(setupDir, file), 'utf8');
      expect(source, file).not.toMatch(/shell:\s*true/);
      expect(source, file).not.toMatch(
        /(?<![.\w])(exec|execSync|execFile|execFileSync|spawn|fork)\(/,
      );
      if (!/node:child_process/.test(source)) continue;
      // A file that starts programs itself holds a runner: each spawnSync call passes
      // `shell: false`. run.ts is M1's (its refusal of a bare name is tested above);
      // data-folder.ts is Q1's own, because the contract has "Q1 imports nothing from M1: each
      // file is self-contained" (database.ts uses Q1's through data-folder.ts).
      expect(RUNNER_FILES, `${file} starts programs without a runner this test knows`).toContain(
        file,
      );
      const calls = [...source.matchAll(/spawnSync\(([^;]*?)\);/gs)].map((m) => m[1] ?? '');
      expect(calls.length, file).toBeGreaterThan(0);
      for (const call of calls) {
        const options = /\bSPAWN_OPTIONS\b/.test(call)
          ? (/const SPAWN_OPTIONS = \{([\s\S]*?)\}/.exec(source)?.[1] ?? '')
          : call;
        expect(options, `${file}: spawnSync(${call})`).toMatch(/\bshell:\s*false\b/);
      }
    }
  });
});

describe('the offline page', () => {
  it('the offline page keeps the look with no script', () => {
    const path = join(root, 'installer', 'caddy', 'offline', 'index.html');
    expect(existsSync(path)).toBe(true);
    const html = readFileSync(path, 'utf8');
    const style = [...html.matchAll(/<style>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join('\n');
    expect(style.length).toBeGreaterThan(0);

    // Nothing runs and nothing is loaded: no script, no handler, no URL beyond the page itself.
    expect(html).not.toMatch(/<script|javascript:|\son[a-z]+\s*=/i);
    expect(html).not.toMatch(/<(link|img|iframe|object|embed|video|audio|source|base)\b/i);
    expect(html).not.toMatch(/\bsrc\s*=|@import|url\(|https?:|\/\/[a-z]/i);
    expect(html).toContain(`content="default-src 'none'; style-src 'unsafe-inline'"`);

    // Only the six token colours, by hex; no other colour of any kind.
    const tokens = Object.values(COLORS).map((hex) => hex.toUpperCase());
    const hexes = [...html.matchAll(/#[0-9a-f]{3,8}\b/gi)].map((m) => m[0].toUpperCase());
    expect(hexes.length).toBeGreaterThanOrEqual(6);
    for (const hex of hexes) expect(tokens, hex).toContain(hex);
    expect(style).not.toMatch(/\b(rgba?|hsla?|hwb|lab|lch|oklab|oklch|color-mix)\(/i);
    // A named colour, outside the token names (--rp-red is Signal Red).
    expect(style.replace(/--rp-[a-z]+/g, '')).not.toMatch(
      /:\s*[^;{}]*\b(white|black|red|blue|green|gr[ae]y|silver|yellow|orange|purple|navy|maroon)\b/i,
    );
    // No shadows, gradients or rounded cards; only the step balloons are circles (50%).
    expect(style).not.toMatch(/box-shadow|text-shadow|gradient|border-radius:\s*(?!50%)[1-9]/i);

    // Text at 16 px or more: every size in px or rem, none smaller, and no shorthand that hides one.
    expect(style).not.toMatch(/(^|[;{\s])font\s*:/);
    const sizes = [...style.matchAll(/font-size\s*:\s*([^;}]+)/g)].map((m) => (m[1] ?? '').trim());
    expect(sizes.length).toBeGreaterThan(0);
    for (const size of sizes) {
      const match = /^([\d.]+)(px|rem)$/.exec(size);
      expect(match, size).not.toBeNull();
      const px = Number(match?.[1]) * (match?.[2] === 'rem' ? 16 : 1);
      expect(px, size).toBeGreaterThanOrEqual(16);
    }
    // The token font stacks, which fall back to the system's fonts while the app's are down.
    const families = [...style.matchAll(/font-family\s*:\s*([^;}]+)/g)].map((m) =>
      (m[1] ?? '').trim(),
    );
    expect(families.length).toBeGreaterThan(0);
    for (const family of families) expect(Object.values(FONT_FAMILIES), family).toContain(family);

    // What it says: Rampart isn't answering, restart its computer, then ask your helper, with
    // details for the IT helper below. The shop's part uses no technical word.
    const text = (part: string) =>
      part
        .replace(/<style>[\s\S]*?<\/style>/g, '')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&rsquo;|&#39;/g, "'")
        .replace(/\s+/g, ' ');
    const page = text(html);
    expect(page).toContain("Rampart isn't answering");
    expect(page).toMatch(/Restart the computer Rampart is on/);
    expect(page).toMatch(/Ask the person who helps you/);
    expect(page).toContain('Details for your IT helper');
    const shop = text(html.replace(/<details[\s\S]*?<\/details>/g, ''));
    expectPlain(`rampart-setup offline page: ${shop}`);
    expect(html).toMatch(/<html lang="en">/);
    expect(html).toMatch(
      /<meta name="viewport" content="width=device-width, initial-scale=1"\s*\/?>/,
    );
  });
});
