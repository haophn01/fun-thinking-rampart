import type { NetworkInterfaceInfo } from 'node:os';
import { describe, expect, it, vi } from 'vitest';

// `os.networkInterfaces` is this PC's, outside the app: the test says which addresses it has.
const interfaces = vi.hoisted(() => {
  const current: NodeJS.Dict<NetworkInterfaceInfo[]> = {};
  return { current };
});
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>();
  return { ...actual, networkInterfaces: vi.fn(() => interfaces.current) };
});

const { isThisComputer } = await import('./this-computer');

function v4(address: string): NetworkInterfaceInfo {
  return {
    address,
    netmask: '255.255.255.0',
    family: 'IPv4',
    mac: '00:00:00:00:00:00',
    internal: false,
    cidr: `${address}/24`,
  };
}

function v6(address: string, scopeid = 0): NetworkInterfaceInfo {
  return {
    address,
    netmask: 'ffff:ffff:ffff:ffff::',
    family: 'IPv6',
    mac: '00:00:00:00:00:00',
    internal: false,
    cidr: `${address}/64`,
    scopeid,
  };
}

/** A PC on a shop's network: one IPv4 address, a link-local IPv6 one, and a global IPv6 one. */
const SHOP_PC: NodeJS.Dict<NetworkInterfaceInfo[]> = {
  Ethernet: [v4('192.168.1.20'), v6('fe80::1c2d:3e4f:5a6b:7c8d', 12), v6('2001:db8:5::20')],
  'Loopback Pseudo-Interface 1': [],
  Wifi: undefined,
};

describe('this computer', () => {
  it('this computer is loopback or one of its own addresses', () => {
    interfaces.current = {};
    // Every loopback form, with no interface needed.
    for (const ip of [
      '127.0.0.1',
      '127.0.0.2',
      '127.255.255.254',
      '127.1.2.3',
      '::1',
      '0:0:0:0:0:0:0:1',
      '0000:0000:0000:0000:0000:0000:0000:0001',
      '::ffff:127.0.0.1',
      '::FFFF:127.9.8.7',
      '::ffff:7f00:1',
      '::1%1',
    ]) {
      expect(isThisComputer(ip), ip).toBe(true);
    }

    // Another computer, never.
    for (const ip of [
      '203.0.113.7',
      '::ffff:203.0.113.7',
      '2001:db8::7',
      '128.0.0.1',
      '126.255.255.255',
      '::2',
      '::',
      '0.0.0.0',
      '::127.0.0.1',
      '',
      'localhost',
      '127.0.0.1.example',
      '127.0.0.1 ',
      'not an address',
      '1.2.3',
      '1:2:3:4:5:6:7:8:9',
      '1::2::3',
    ]) {
      expect(isThisComputer(ip), JSON.stringify(ip)).toBe(false);
    }

    // This PC's own addresses, in any form a request can carry them.
    interfaces.current = SHOP_PC;
    for (const ip of [
      '192.168.1.20',
      '::ffff:192.168.1.20',
      '::ffff:c0a8:114',
      'fe80::1c2d:3e4f:5a6b:7c8d',
      'fe80::1c2d:3e4f:5a6b:7c8d%12',
      'fe80::1c2d:3e4f:5a6b:7c8d%Ethernet',
      'FE80:0:0:0:1C2D:3E4F:5A6B:7C8D',
      '2001:db8:5::20',
      '2001:0db8:0005:0000:0000:0000:0000:0020',
    ]) {
      expect(isThisComputer(ip), ip).toBe(true);
    }
    // Its neighbours aren't.
    for (const ip of ['192.168.1.21', '192.168.1.2', 'fe80::1', '2001:db8:5::21', '203.0.113.7']) {
      expect(isThisComputer(ip), ip).toBe(false);
    }

    // An interface that lists an address in another form still matches.
    interfaces.current = { Odd: [v6('::ffff:10.0.0.5'), v6('fe80::aa%7', 7)] };
    expect(isThisComputer('10.0.0.5')).toBe(true);
    expect(isThisComputer('fe80::aa')).toBe(true);

    // The interfaces are read on each call: an address the PC drops stops counting at once.
    interfaces.current = SHOP_PC;
    expect(isThisComputer('192.168.1.20')).toBe(true);
    interfaces.current = { Ethernet: [v4('192.168.1.30')] };
    expect(isThisComputer('192.168.1.20')).toBe(false);
    expect(isThisComputer('192.168.1.30')).toBe(true);
    // Loopback stays this computer with no interface at all.
    interfaces.current = {};
    expect(isThisComputer('127.0.0.1')).toBe(true);
    expect(isThisComputer('192.168.1.30')).toBe(false);

    // The interfaces can be given, as a test or a caller with its own list does.
    expect(isThisComputer('198.51.100.4', { Lan: [v4('198.51.100.4')] })).toBe(true);
    expect(isThisComputer('198.51.100.4', {})).toBe(false);
  });
});
