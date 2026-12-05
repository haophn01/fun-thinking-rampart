// The pre-install check (sprint beta-on-my-pc, contract "The pre-install check"), and the port
// reader and picker it shares with `ports.ts pick`, so both pick the same ports.
//
// This file only reads the computer. Its only tools are netsh's `show excludedportrange` and
// netstat, through run.ts's runTool, and it imports nothing but run.ts and `node:` modules:
// never install-file.ts, which writes. tests/repo/setup-check.test.ts scans it and its imports.
import { createServer } from 'node:net';
import { StepError, systemTool, toolDetails, type RunTool } from './run.ts';

/** The only address this file ever listens on. */
export const LOOPBACK = '127.0.0.1';

function range(from: number, to: number): number[] {
  return Array.from({ length: to - from + 1 }, (_, at) => from + at);
}

/** Each kind's candidates, in the order they are tried; each is bind-checked on LOOPBACK. */
export const PORT_CHOICES = {
  https: { ports: [443, 8443, 9443, 10443], label: '443, 8443, 9443, 10443' },
  app: { ports: range(41080, 41099), label: '41080-41099' },
  postgres: { ports: range(41180, 41199), label: '41180-41199' },
} as const;

export type PortKind = keyof typeof PORT_CHOICES;
export type Ports = Record<PortKind, number>;
const KINDS = Object.keys(PORT_CHOICES) as PortKind[];

/** The `start end` rows of netsh's excluded port ranges. */
export function parseExcludedRanges(text: string): [number, number][] {
  const ranges: [number, number][] = [];
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*(\d+)\s+(\d+)\s*\*?\s*$/.exec(line);
    if (match !== null) ranges.push([Number(match[1]), Number(match[2])]);
  }
  return ranges;
}

/** One TCP listener netstat lists: its local address, its port and the process that holds it. */
export interface Listener {
  address: string;
  port: number;
  /** null when netstat printed no process id. */
  pid: number | null;
}

/**
 * The TCP listeners in `netstat -a -n -o`: the rows whose foreign address is `0.0.0.0:0` or
 * `[::]:0`, which needs no word of the state column (Windows translates it).
 */
export function parseListeners(text: string): Listener[] {
  const found: Listener[] = [];
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*TCP\s+(\S+):(\d+)\s+(?:0\.0\.0\.0:0|\[::\]:0)\s(.*)$/i.exec(line);
    if (match === null) continue;
    // The process id is the row's last column; the state before it may be any words.
    const pid = /(?:^|\s)(\d+)\s*$/.exec(match[3] as string);
    found.push({
      address: match[1] as string,
      port: Number(match[2]),
      pid: pid === null ? null : Number(pid[1]),
    });
  }
  return found;
}

/** The ports something listens on, IPv4 or IPv6. */
export function parseListeningPorts(text: string): Set<number> {
  return new Set(parseListeners(text).map((listener) => listener.port));
}

/** What the check and `ports pick` both decide from: Windows' reserved ranges, and listeners. */
export interface PortFacts {
  reserved: readonly [number, number][];
  listeners: readonly Listener[];
}

/**
 * Reads the port facts with System32's netsh and netstat. A tool that fails throws a StepError
 * with `plain` (each caller's own words) and the tool's output as details: a reserved range or a
 * listener is never guessed at.
 */
export function readPortFacts(run: RunTool, env: NodeJS.ProcessEnv, plain: string): PortFacts {
  const netsh = systemTool('netsh.exe', env);
  const reserved = run(netsh, ['interface', 'ipv4', 'show', 'excludedportrange', 'protocol=tcp']);
  if (reserved.error !== undefined || reserved.status !== 0) {
    throw new StepError(plain, [
      "Windows' reserved port ranges couldn't be read",
      ...toolDetails(netsh, reserved),
    ]);
  }
  const netstat = systemTool('netstat.exe', env);
  const open = run(netstat, ['-a', '-n', '-o']);
  if (open.error !== undefined || open.status !== 0) {
    throw new StepError(plain, [
      "the ports in use couldn't be read",
      ...toolDetails(netstat, open),
    ]);
  }
  return {
    reserved: parseExcludedRanges(reserved.stdout),
    listeners: parseListeners(open.stdout),
  };
}

/** Whether a listener could take `host:port` right now. */
export type Bind = (host: string, port: number) => Promise<boolean>;

/** True when a listener can take `host:port` right now; it is closed again at once. */
export function canBind(host: string, port: number): Promise<boolean> {
  return new Promise((done) => {
    const server = createServer();
    server.once('error', () => {
      done(false);
    });
    server.listen({ host, port, exclusive: true }, () => {
      server.close(() => {
        done(true);
      });
    });
  });
}

/** A candidate that was passed over, and why. */
export interface PortSkip {
  kind: PortKind;
  port: number;
  why: 'reserved' | 'listener' | 'bind';
}

/** Each kind's port, or the first kind with none free; with every skip on the way, in order. */
export type PortPick =
  | { ok: true; ports: Ports; skipped: PortSkip[] }
  | { ok: false; kind: PortKind; skipped: PortSkip[] };

/** The recorded ports that are numbers a port can be, by kind. */
export function recordedPorts(value: unknown): Partial<Ports> {
  const recorded: Partial<Ports> = {};
  if (typeof value !== 'object' || value === null) return recorded;
  for (const kind of KINDS) {
    const port = (value as Record<string, unknown>)[kind];
    if (typeof port === 'number' && Number.isInteger(port) && port >= 1 && port <= 65535) {
      recorded[kind] = port;
    }
  }
  return recorded;
}

export interface PickOptions {
  /**
   * The check's view: a recorded port inside its kind's candidates is Rampart's own, so a
   * listener on it is Rampart's and it needs no bind (a Repair or an update runs the check while
   * Rampart still runs). Windows reserving it still skips it.
   */
  recordedAreOwn?: boolean;
}

/**
 * Picks each kind's port in order: the recorded one while it is free, else the first free one.
 * Each candidate is bind-checked on LOOPBACK only.
 */
export async function pickPorts(
  recorded: Partial<Ports>,
  facts: PortFacts,
  bind: Bind,
  options: PickOptions = {},
): Promise<PortPick> {
  const listening = new Set(facts.listeners.map((listener) => listener.port));
  const taken = new Set<number>();
  const picked: Partial<Ports> = {};
  const skipped: PortSkip[] = [];
  for (const kind of KINDS) {
    const { ports } = PORT_CHOICES[kind];
    const mine = recorded[kind];
    const candidates =
      mine === undefined ? ports : [mine, ...ports.filter((port) => port !== mine)];
    const own =
      options.recordedAreOwn === true && mine !== undefined && ports.some((port) => port === mine)
        ? mine
        : undefined;
    for (const port of candidates) {
      // The other kinds' recorded ports are kept for them first.
      const otherRecorded = Object.entries(recorded).some(([k, p]) => k !== kind && p === port);
      if (taken.has(port) || otherRecorded) continue;
      if (facts.reserved.some(([start, end]) => port >= start && port <= end)) {
        skipped.push({ kind, port, why: 'reserved' });
        continue;
      }
      if (port !== own || !listening.has(port)) {
        if (listening.has(port)) {
          skipped.push({ kind, port, why: 'listener' });
          continue;
        }
        if (!(await bind(LOOPBACK, port))) {
          skipped.push({ kind, port, why: 'bind' });
          continue;
        }
      }
      picked[kind] = port;
      taken.add(port);
      break;
    }
    if (picked[kind] === undefined) return { ok: false, kind, skipped };
  }
  return { ok: true, ports: picked as Ports, skipped };
}
