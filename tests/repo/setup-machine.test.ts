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
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runInstallFile, serverNames, type Machine } from '../../installer/setup/install-file.ts';
import type { Io } from '../../installer/setup/run.ts';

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
