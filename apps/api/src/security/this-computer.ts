import { isIPv4, isIPv6 } from 'node:net';
import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os';
import type { Config } from '../config';

// "This computer" (sprint beta-safety, contract "This computer"): the PC Rampart is installed on.
// Before the first admin exists, an installed Rampart makes the first admin and restores a backup
// only for a request from here. A browser on the PC itself reaches the api from loopback, or,
// through Caddy, from one of the PC's own addresses: Windows never accepts a connection from
// another computer that claims one of those, so they are as safe as loopback.

/** An address as one comparable form: dotted IPv4, or eight 4-digit lowercase hex groups. */
type Canonical = { family: 4; text: string } | { family: 6; groups: number[] };

/** The 16-bit groups of an IPv6 address (no zone), or null when it isn't one. */
function ipv6Groups(address: string): number[] | null {
  if (!isIPv6(address)) return null;
  let text = address.toLowerCase();
  // A trailing dotted IPv4 part (`::ffff:1.2.3.4`) is the last two groups.
  const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (dotted?.[1] !== undefined) {
    const [a = 0, b = 0, c = 0, d = 0] = dotted[1].split('.').map(Number);
    text = `${text.slice(0, dotted.index)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head = '', tail] = text.split('::');
  const part = (side: string) => (side === '' ? [] : side.split(':'));
  const left = part(head);
  const right = tail === undefined ? [] : part(tail);
  const fill = tail === undefined ? 0 : 8 - left.length - right.length;
  const parts = [...left, ...Array<string>(fill).fill('0'), ...right];
  // Each group is 1 to 4 hex digits, nothing else (a zone id never reaches here).
  if (parts.length !== 8 || !parts.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return null;
  return parts.map((g) => parseInt(g, 16));
}

/**
 * `address` in one form, or null when it isn't an address: the zone id (`%12`) is dropped, and an
 * IPv4-mapped IPv6 address (`::ffff:192.168.1.20`) is the IPv4 address it maps.
 */
function canonical(address: string): Canonical | null {
  const bare = address.split('%')[0] ?? '';
  if (isIPv4(bare)) return { family: 4, text: bare };
  const groups = ipv6Groups(bare);
  if (groups === null) return null;
  const mapped = groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff;
  if (mapped) {
    const [high = 0, low = 0] = groups.slice(6);
    return { family: 4, text: [high >> 8, high & 0xff, low >> 8, low & 0xff].join('.') };
  }
  return { family: 6, groups };
}

function same(a: Canonical, b: Canonical): boolean {
  if (a.family === 4 || b.family === 4) {
    return a.family === 4 && b.family === 4 && a.text === b.text;
  }
  return a.groups.every((group, i) => group === b.groups[i]);
}

function isLoopback(address: Canonical): boolean {
  if (address.family === 4) return address.text.startsWith('127.');
  return address.groups.slice(0, 7).every((g) => g === 0) && address.groups[7] === 1;
}

/**
 * Whether `ip` (a request's `request.ip`) is this computer: `127.0.0.0/8`, `::1` or
 * `::ffff:127.x.x.x`, or any address of this PC's network interfaces. The interfaces are read on
 * every call, so an address the PC gives up stops counting at once. Anything that isn't an
 * address is not this computer.
 */
export function isThisComputer(
  ip: string,
  interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces(),
): boolean {
  const address = canonical(ip);
  if (address === null) return false;
  if (isLoopback(address)) return true;
  for (const list of Object.values(interfaces)) {
    for (const entry of list ?? []) {
      const own = canonical(entry.address);
      if (own !== null && same(own, address)) return true;
    }
  }
  return false;
}

/**
 * Whether the this-computer rule turns `ip` away: only an installed Rampart has the rule, so a
 * local or hosted one never does. Callers apply it only while no user exists.
 */
export function fromAnotherComputer(config: Pick<Config, 'installed'>, ip: string): boolean {
  return config.installed && !isThisComputer(ip);
}
