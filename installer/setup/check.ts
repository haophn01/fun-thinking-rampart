// `check.ts run --data-dir <dir>` (sprint beta-on-my-pc, contract "The pre-install check"):
// Setup's first look at the computer, before it changes anything. It prints, in this order:
//
//   check: ports https <n>, app <n>, postgres <n>           (when every kind has a free port)
//   check: skipped <n> for <kind>: reserved by Windows | in use
//   check: 5432 has another program's listener: <program> (pid <n>); Setup leaves it alone
//          | check: nothing listens on 5432
//   check: loopback TLS unchanged | re-signed by <issuer> | not checked: <reason>
//   check: changed nothing
//
// and exits 1 with CHECK_WORDS.noRoom when a kind has no free port, or CHECK_WORDS.cantCheck when
// the computer can't be read. Another Postgres and a re-signing antivirus are only logged.
//
// It only reads. Its only tools, by System32's absolute path, are `netsh interface ipv4 show
// excludedportrange protocol=tcp`, `netstat -a -n -o`, and `tasklist /FI "PID eq <n>" /FO CSV
// /NH` for a listener on 5432. It reads <dir>\config\install.json when it is there, never
// connects to 5432, and listens only on 127.0.0.1: bind checks, and its own TLS probe. It imports
// nothing but run.ts and `node:` modules (never install-file.ts, which writes), and keeps no
// state, so two runs on an unchanged computer print the same lines.
// tests/repo/setup-check.test.ts scans this file and its imports.
//
// `ports.ts pick` shares the port reader and picker here, so both pick the same ports.
import { generateKeyPairSync, randomBytes, sign, X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, type AddressInfo, type Socket } from 'node:net';
import { join } from 'node:path';
import {
  connect as connectTls,
  createServer as createTlsServer,
  type Server as TlsServer,
} from 'node:tls';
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

/**
 * True when a listener can take LOOPBACK:`port` right now; it is closed again at once. Any other
 * host is refused unbound: a listen on another address could make Windows ask to let node.exe
 * through its firewall.
 */
export function canBind(host: string, port: number): Promise<boolean> {
  if (host !== LOOPBACK) return Promise.resolve(false);
  return new Promise((done) => {
    const server = createServer();
    server.once('error', () => {
      done(false);
    });
    server.listen({ host: LOOPBACK, port, exclusive: true }, () => {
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

// ---------- the port lines ----------

/** A skip as the check names it: Windows' reservation, or in use (a listener, or no bind). */
export function skipLine({ kind, port, why }: PortSkip): string {
  return `skipped ${String(port)} for ${kind}: ${why === 'reserved' ? 'reserved by Windows' : 'in use'}`;
}

/**
 * The recorded ports in `<dataDir>\config\install.json`. A missing or unreadable file, one that
 * isn't JSON, or ports that aren't port numbers count as no record: the check never refuses here,
 * and `ports pick` still decides.
 */
export function recordedPortsIn(dataDir: string): Partial<Ports> {
  let text: string;
  try {
    text = readFileSync(join(dataDir, 'config', 'install.json'), 'utf8');
  } catch {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
    if (typeof parsed !== 'object' || parsed === null) return {};
    return recordedPorts((parsed as Record<string, unknown>).ports);
  } catch {
    return {};
  }
}

// ---------- another program's Postgres ----------

/** Where another program's Postgres listens; it is only ever read, never connected to. */
export const POSTGRES_PORT = 5432;

/** Text for one log line: control characters as spaces, spaces run together, at most `max`. */
function oneLine(text: string, max: number): string {
  let out = '';
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    out += code < 0x20 || (code >= 0x7f && code <= 0x9f) ? ' ' : char;
  }
  return out.replace(/\s+/g, ' ').trim().slice(0, max).trim();
}

/** The program tasklist names for `pid`, or null when tasklist fails or names no such process. */
export function programOf(run: RunTool, env: NodeJS.ProcessEnv, pid: number): string | null {
  const tasklist = systemTool('tasklist.exe', env);
  const result = run(tasklist, ['/FI', `PID eq ${String(pid)}`, '/FO', 'CSV', '/NH']);
  if (result.error !== undefined || result.status !== 0) return null;
  for (const line of result.stdout.split(/\r?\n/)) {
    const match = /^"((?:[^"]|"")*)","(\d+)"/.exec(line.trim());
    if (match === null || Number(match[2]) !== pid) continue;
    const name = oneLine((match[1] as string).replaceAll('""', '"'), 100);
    return name === '' ? null : name;
  }
  return null;
}

/** One line for each program that listens on `port` (once per process), or that none does. */
function postgresLines(
  listeners: readonly Listener[],
  port: number,
  run: RunTool,
  env: NodeJS.ProcessEnv,
): string[] {
  const pids = [
    ...new Set(listeners.filter((listener) => listener.port === port).map((l) => l.pid)),
  ];
  if (pids.length === 0) return [`check: nothing listens on ${String(port)}`];
  return pids.map((pid) => {
    const program = (pid === null ? null : programOf(run, env, pid)) ?? 'an unknown program';
    return `check: ${String(port)} has another program's listener: ${program} (pid ${pid === null ? 'unknown' : String(pid)}); Setup leaves it alone`;
  });
}

// ---------- loopback TLS ----------
// Some antivirus re-signs every loopback TLS connection with its own root (Norton's Web/Mail
// Shield does on the dev machine). Rampart's browser connection is not loopback, so this is only
// logged: the probe makes a throwaway certificate in memory, listens on LOOPBACK, connects once
// without trusting what arrives, sends nothing, and compares the certificate.

/** How long the probe waits for its handshake. */
export const TLS_WAIT_MS = 10_000;
const ISSUER_MAX = 120;

export type TlsFinding =
  | { kind: 'unchanged' }
  | { kind: 're-signed'; issuer: string }
  | { kind: 'not checked'; reason: string };

// The DER builder, copied from e2e/helpers/tls.ts (Setup's steps can't import e2e/).

/** One DER element: the tag byte, the definite length, then the content. */
function der(tag: number, ...content: Uint8Array[]): Buffer {
  const body = Buffer.concat(content);
  if (body.length < 0x80) return Buffer.concat([Buffer.from([tag, body.length]), body]);
  const octets: number[] = [];
  for (let rest = body.length; rest > 0; rest = Math.floor(rest / 256)) octets.unshift(rest % 256);
  return Buffer.concat([Buffer.from([tag, 0x80 | octets.length, ...octets]), body]);
}

const sequence = (...items: Uint8Array[]) => der(0x30, ...items);
const set = (...items: Uint8Array[]) => der(0x31, ...items);
const TRUE = der(0x01, Buffer.from([0xff]));

/** A number in base 128, high groups first, each but the last with its top bit set. */
function base128(value: number): number[] {
  const groups = [value % 128];
  for (let rest = Math.floor(value / 128); rest > 0; rest = Math.floor(rest / 128)) {
    groups.unshift(0x80 | (rest % 128));
  }
  return groups;
}

/** An OBJECT IDENTIFIER from its dotted form. */
function oid(dotted: string): Buffer {
  const [first = 0, second = 0, ...rest] = dotted.split('.').map(Number);
  return der(0x06, Buffer.from([...base128(40 * first + second), ...rest.flatMap(base128)]));
}

/** UTCTime through 2049 and GeneralizedTime from 2050 (RFC 5280), to the second, in UTC. */
function time(date: Date): Buffer {
  const digits = date.toISOString().slice(0, 19).replace(/[-T:]/g, '');
  const year = date.getUTCFullYear();
  return year >= 1950 && year < 2050
    ? der(0x17, Buffer.from(`${digits.slice(2)}Z`, 'ascii'))
    : der(0x18, Buffer.from(`${digits}Z`, 'ascii'));
}

/** A Name of one commonName. */
function commonName(value: string): Buffer {
  return sequence(set(sequence(oid('2.5.4.3'), der(0x0c, Buffer.from(value, 'utf8')))));
}

/** An extension: its id, `critical` when set, and its value wrapped in an OCTET STRING. */
function extension(id: string, critical: boolean, value: Buffer): Buffer {
  return sequence(oid(id), ...(critical ? [TRUE] : []), der(0x04, value));
}

const ECDSA_WITH_SHA256 = sequence(oid('1.2.840.10045.4.3.2'));

function pem(label: string, bytes: Buffer): string {
  const lines = bytes.toString('base64').match(/.{1,64}/g) ?? [];
  return `-----BEGIN ${label}-----\n${lines.join('\n')}\n-----END ${label}-----\n`;
}

/**
 * A new P-256 key and a self-signed X.509 v3 certificate named `name`, for 127.0.0.1, as PEM:
 * valid from an hour ago for a day, never written anywhere and never trusted.
 */
export function loopbackCertificate(name: string): { cert: string; key: string } {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const now = Date.now();
  const toSecond = (ms: number) => new Date(Math.floor(ms / 1000) * 1000);
  // A positive serial of 16 random bytes whose first byte is 0x40 to 0x7f: no sign padding.
  const serial = randomBytes(16);
  serial.writeUInt8((serial.readUInt8(0) & 0x3f) | 0x40, 0);
  const subject = commonName(name);
  const tbs = sequence(
    der(0xa0, der(0x02, Buffer.from([2]))), // version v3
    der(0x02, serial),
    ECDSA_WITH_SHA256,
    subject, // issuer: itself
    sequence(time(toSecond(now - 3_600_000)), time(toSecond(now + 86_400_000))),
    subject,
    publicKey.export({ type: 'spki', format: 'der' }),
    der(
      0xa3,
      sequence(
        extension('2.5.29.19', true, sequence(TRUE)), // basicConstraints: CA TRUE
        extension('2.5.29.17', false, sequence(der(0x87, Buffer.from([127, 0, 0, 1])))),
      ),
    ),
  );
  // An EC key signs as a DER ECDSA-Sig-Value, which is what X.509 carries.
  const signature = sign('sha256', tbs, privateKey);
  const certificate = sequence(tbs, ECDSA_WITH_SHA256, der(0x03, Buffer.from([0]), signature));
  return {
    cert: pem('CERTIFICATE', certificate),
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  };
}

/** What the certificate that arrived says: the probe's own, another issuer's, or none. */
export function tlsFinding(ours: X509Certificate, served: X509Certificate | undefined): TlsFinding {
  if (served === undefined) return { kind: 'not checked', reason: 'no certificate arrived' };
  if (served.fingerprint256 === ours.fingerprint256) return { kind: 'unchanged' };
  const parts = served.issuer.split('\n');
  const name = parts.find((part) => part.startsWith('CN='));
  const issuer = oneLine(name === undefined ? parts.join(', ') : name.slice(3), ISSUER_MAX);
  return { kind: 're-signed', issuer: issuer === '' ? 'an unnamed issuer' : issuer };
}

export interface TlsProbeOptions {
  /** Where the probe connects, given its own listener; a test routes it through a proxy. */
  route?: (listening: { address: string; port: number }) => number;
  /** Resolves after `ms`: the probe's clock, which a test fakes. */
  wait?: (ms: number) => Promise<void>;
  /** The probe's certificate: a new loopbackCertificate unless a test gives its own. */
  certificate?: () => { cert: string; key: string };
}

/** A timer that never keeps the process alive on its own. */
function unrefWait(ms: number): Promise<void> {
  return new Promise((done) => {
    setTimeout(done, ms).unref();
  });
}

const PROBE_NAME = 'Rampart Setup check';

/** Whether loopback TLS reaches its own listener unchanged. It never throws. */
export async function probeLoopbackTls(options: TlsProbeOptions = {}): Promise<TlsFinding> {
  const open = new Set<Socket>();
  let server: TlsServer | undefined;
  let ours: X509Certificate;
  try {
    const certificate = (options.certificate ?? (() => loopbackCertificate(PROBE_NAME)))();
    ours = new X509Certificate(certificate.cert);
    const listener = createTlsServer(certificate);
    server = listener;
    listener.on('connection', (socket: Socket) => {
      open.add(socket);
      socket.on('error', () => undefined);
    });
    listener.on('tlsClientError', () => undefined);
    await new Promise<void>((done, fail) => {
      listener.once('error', fail);
      listener.listen({ host: LOOPBACK, port: 0 }, () => {
        listener.off('error', fail);
        done();
      });
    });
  } catch {
    if (server?.listening === true) server.close();
    return { kind: 'not checked', reason: "its listener didn't start" };
  }
  const listening = server.address() as AddressInfo;
  try {
    const port = options.route?.({ address: listening.address, port: listening.port });
    return await new Promise<TlsFinding>((done) => {
      const socket = connectTls({
        host: LOOPBACK,
        port: port ?? listening.port,
        rejectUnauthorized: false,
      });
      let finished = false;
      const finish = (finding: TlsFinding) => {
        if (finished) return;
        finished = true;
        socket.destroy();
        done(finding);
      };
      socket.once('secureConnect', () => {
        finish(tlsFinding(ours, socket.getPeerX509Certificate()));
      });
      socket.once('error', (error: NodeJS.ErrnoException) => {
        finish({
          kind: 'not checked',
          reason: `the connection failed (${oneLine(error.code ?? 'no code', 40)})`,
        });
      });
      socket.once('close', () => {
        finish({ kind: 'not checked', reason: 'the connection closed before its handshake' });
      });
      void (options.wait ?? unrefWait)(TLS_WAIT_MS).then(() => {
        finish({ kind: 'not checked', reason: 'no handshake within 10 s' });
      });
    });
  } catch {
    return { kind: 'not checked', reason: 'the connection failed' };
  } finally {
    for (const socket of open) socket.destroy();
    const closing = server;
    await new Promise<void>((done) => {
      closing.close(() => {
        done();
      });
    });
  }
}

function tlsLine(finding: TlsFinding): string {
  if (finding.kind === 'unchanged') return 'check: loopback TLS unchanged (probe)';
  if (finding.kind === 're-signed') return `check: loopback TLS re-signed by ${finding.issuer}`;
  return `check: loopback TLS not checked: ${finding.reason}`;
}

// ---------- the check ----------

/** The shop's words when the check stops Setup: one sentence each. */
export const CHECK_WORDS = {
  noRoom:
    "Setup changed nothing, because other programs on this computer are using every connection point Rampart can use: ask your IT helper, and send them Setup's log.",
  cantCheck:
    "Setup changed nothing, because it couldn't check this computer: restart the computer and run Setup again, and if this appears again, ask your IT helper.",
} as const;

const CHANGED_NOTHING = 'check: changed nothing';

export interface CheckDeps {
  io: Io;
  run: RunTool;
  env: NodeJS.ProcessEnv;
  /** canBind unless a test gives its own. */
  bind?: Bind;
  /** probeLoopbackTls unless a test gives its own. */
  tls?: () => Promise<TlsFinding>;
  /** 5432 unless a test gives a port of its own. */
  postgresPort?: number;
}

/** What the check found: its stdout lines, and the refusal when Setup must stop. */
async function inspect(
  dataDir: string,
  deps: CheckDeps,
): Promise<{ lines: string[]; refusal?: StepError }> {
  const facts = readPortFacts(deps.run, deps.env, CHECK_WORDS.cantCheck);
  const picked = await pickPorts(recordedPortsIn(dataDir), facts, deps.bind ?? canBind, {
    recordedAreOwn: true,
  });
  const lines: string[] = [];
  if (picked.ok) {
    const { https, app, postgres } = picked.ports;
    lines.push(
      `check: ports https ${String(https)}, app ${String(app)}, postgres ${String(postgres)}`,
    );
  }
  for (const skip of picked.skipped) lines.push(`check: ${skipLine(skip)}`);
  lines.push(
    ...postgresLines(facts.listeners, deps.postgresPort ?? POSTGRES_PORT, deps.run, deps.env),
  );
  lines.push(tlsLine(await (deps.tls ?? (() => probeLoopbackTls()))()));
  if (picked.ok) return { lines };
  return {
    lines,
    refusal: new StepError(CHECK_WORDS.noRoom, [
      `no free ${picked.kind} port in ${PORT_CHOICES[picked.kind].label}`,
      ...picked.skipped.map(skipLine),
    ]),
  };
}

/**
 * `check.ts run --data-dir <dir>`: reads the computer, prints what it found and `check: changed
 * nothing` last, and exits 1 with the shop's words when Rampart has no room or the computer
 * can't be read. Anything unexpected counts as can't-be-read.
 */
export function runCheck(argv: readonly string[], deps: CheckDeps): Promise<number> {
  return runStep(
    'check.ts',
    argv,
    {
      run: {
        flags: ['--data-dir'],
        run: async (flags) => {
          const dataDir = folderFlag(flags, '--data-dir');
          let found: { lines: string[]; refusal?: StepError };
          try {
            found = await inspect(dataDir, deps);
          } catch (error) {
            found = {
              lines: [],
              refusal:
                error instanceof StepError
                  ? error
                  : new StepError(CHECK_WORDS.cantCheck, [
                      error instanceof Error ? error.message : String(error),
                    ]),
            };
          }
          for (const line of [...found.lines, CHANGED_NOTHING]) deps.io.out(line);
          if (found.refusal !== undefined) throw found.refusal;
          return [];
        },
      },
    },
    deps.io,
  );
}

if (invokedDirectly(import.meta.url)) {
  process.exitCode = await runCheck(process.argv.slice(2), {
    io: consoleIo,
    run: runTool,
    env: process.env,
  });
}
