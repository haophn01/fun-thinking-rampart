// `ports.ts pick --data-dir <dir>` (sprint installer, contract "Setup's steps"): picks the three
// ports Rampart uses and records them as install.json's `ports`.
//
//   https     443, then 8443, 9443 and 10443
//   app       41080-41099
//   postgres  41180-41199
//
// Every candidate is bind-checked on 127.0.0.1 only, https's too (sprint beta-on-my-pc): a listen
// on every address could make Windows ask to let node.exe through its firewall, and "Allow" would
// add a rule that outlives Rampart. netstat already lists a listener on any address, and Caddy's
// own start still fails Setup in plain words if the port is taken.
//
// A port in one of Windows' reserved ranges (`netsh interface ipv4 show excludedportrange
// protocol=tcp`), one something listens on (`netstat -a -n -o`, IPv4 and IPv6), or one that
// won't bind is skipped. A recorded port is kept while it is free. With none left, it exits 1.
import { createServer } from 'node:net';
import { updateInstallFile, readInstallRecord } from './install-file.ts';
import {
  consoleIo,
  folderFlag,
  invokedDirectly,
  runStep,
  runTool,
  StepError,
  systemTool,
  toolDetails,
  type Io,
  type RunTool,
} from './run.ts';

function range(from: number, to: number): number[] {
  return Array.from({ length: to - from + 1 }, (_, at) => from + at);
}

export const PORT_CHOICES = {
  https: { host: '127.0.0.1', ports: [443, 8443, 9443, 10443], label: '443, 8443, 9443, 10443' },
  app: { host: '127.0.0.1', ports: range(41080, 41099), label: '41080-41099' },
  postgres: { host: '127.0.0.1', ports: range(41180, 41199), label: '41180-41199' },
} as const;

export type PortKind = keyof typeof PORT_CHOICES;
export type Ports = Record<PortKind, number>;

/** The `start end` rows of netsh's excluded port ranges. */
export function parseExcludedRanges(text: string): [number, number][] {
  const ranges: [number, number][] = [];
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*(\d+)\s+(\d+)\s*\*?\s*$/.exec(line);
    if (match !== null) ranges.push([Number(match[1]), Number(match[2])]);
  }
  return ranges;
}

/**
 * The TCP ports something listens on, from `netstat -a -n -o`: the rows whose foreign address is
 * `0.0.0.0:0` or `[::]:0`, which needs no word of the state column (Windows translates it).
 */
export function parseListeningPorts(text: string): Set<number> {
  const ports = new Set<number>();
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*TCP\s+(\S+):(\d+)\s+(0\.0\.0\.0:0|\[::\]:0)\s/i.exec(line);
    if (match !== null) ports.add(Number(match[2]));
  }
  return ports;
}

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

export interface PortsDeps {
  io: Io;
  run: RunTool;
  env: NodeJS.ProcessEnv;
  /** canBind unless a test gives its own. */
  canBind?: (host: string, port: number) => Promise<boolean>;
}

const PLAIN_NONE =
  'Setup found no free connection point on this computer for Rampart. Restart the computer, then run Setup again.';

function recordedPorts(value: unknown): Partial<Ports> {
  const recorded: Partial<Ports> = {};
  if (typeof value !== 'object' || value === null) return recorded;
  for (const kind of Object.keys(PORT_CHOICES) as PortKind[]) {
    const port = (value as Record<string, unknown>)[kind];
    if (typeof port === 'number' && Number.isInteger(port) && port >= 1 && port <= 65535) {
      recorded[kind] = port;
    }
  }
  return recorded;
}

/** Picks each kind's port in order: the recorded one while it is free, else the first free one. */
export async function pickPorts(
  recorded: Partial<Ports>,
  excluded: readonly [number, number][],
  listening: ReadonlySet<number>,
  bind: (host: string, port: number) => Promise<boolean>,
): Promise<Ports> {
  const taken = new Set<number>();
  const picked: Partial<Ports> = {};
  for (const kind of Object.keys(PORT_CHOICES) as PortKind[]) {
    const { host, ports, label } = PORT_CHOICES[kind];
    const mine = recorded[kind];
    const candidates =
      mine === undefined ? ports : [mine, ...ports.filter((port) => port !== mine)];
    const skipped: string[] = [];
    for (const port of candidates) {
      // The other kinds' recorded ports are kept for them first.
      const otherRecorded = Object.entries(recorded).some(([k, p]) => k !== kind && p === port);
      if (taken.has(port) || otherRecorded) continue;
      if (excluded.some(([start, end]) => port >= start && port <= end)) {
        skipped.push(`${String(port)} is reserved by Windows`);
        continue;
      }
      if (listening.has(port)) {
        skipped.push(`${String(port)} has a listener`);
        continue;
      }
      if (!(await bind(host, port))) {
        skipped.push(`${String(port)} won't bind on ${host}`);
        continue;
      }
      picked[kind] = port;
      taken.add(port);
      break;
    }
    if (picked[kind] === undefined) {
      throw new StepError(PLAIN_NONE, [`no free ${kind} port in ${label}`, ...skipped]);
    }
  }
  return picked as Ports;
}

export function runPorts(argv: readonly string[], deps: PortsDeps): Promise<number> {
  return runStep(
    'ports',
    argv,
    {
      pick: {
        flags: ['--data-dir'],
        run: async (flags) => {
          const dataDir = folderFlag(flags, '--data-dir');
          const record = readInstallRecord(dataDir);
          const netsh = systemTool('netsh.exe', deps.env);
          const reserved = deps.run(netsh, [
            'interface',
            'ipv4',
            'show',
            'excludedportrange',
            'protocol=tcp',
          ]);
          if (reserved.error !== undefined || reserved.status !== 0) {
            throw new StepError(PLAIN_NONE, [
              "Windows' reserved port ranges couldn't be read",
              ...toolDetails(netsh, reserved),
            ]);
          }
          const netstat = systemTool('netstat.exe', deps.env);
          const open = deps.run(netstat, ['-a', '-n', '-o']);
          if (open.error !== undefined || open.status !== 0) {
            throw new StepError(PLAIN_NONE, [
              "the ports in use couldn't be read",
              ...toolDetails(netstat, open),
            ]);
          }
          const ports = await pickPorts(
            recordedPorts(record?.ports),
            parseExcludedRanges(reserved.stdout),
            parseListeningPorts(open.stdout),
            deps.canBind ?? canBind,
          );
          await updateInstallFile(dataDir, (current) => ({ ...current, ports }));
          return [
            `ports: https ${String(ports.https)}, app ${String(ports.app)}, postgres ${String(ports.postgres)}`,
          ];
        },
      },
    },
    deps.io,
  );
}

if (invokedDirectly(import.meta.url)) {
  process.exitCode = await runPorts(process.argv.slice(2), {
    io: consoleIo,
    run: runTool,
    env: process.env,
  });
}
