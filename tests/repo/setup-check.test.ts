// The pre-install check (installer/setup/check.ts, sprint beta-on-my-pc K1), run through its
// command line as Setup will run it. It only reads this computer. The fakes answer its three
// tools; the real runs on Windows use the real `netsh … show`, netstat and tasklist, listen on
// 127.0.0.1 only, and connect to nothing but their own TLS probe and the test's own listeners.
// The only files written are in temp folders made here, and each is removed by name afterwards.
import { spawnSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { basename, join } from 'node:path';
import { connect as connectTls, createServer as createTlsServer } from 'node:tls';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { bannedWordsIn } from '../../apps/api/src/contract/ops.ts';
import {
  canBind,
  CHECK_WORDS,
  LOOPBACK,
  loopbackCertificate,
  parseExcludedRanges,
  parseListeners,
  pickPorts,
  probeLoopbackTls,
  runCheck,
  TLS_WAIT_MS,
  tlsFinding,
  type TlsFinding,
} from '../../installer/setup/check.ts';
import { runPorts } from '../../installer/setup/ports.ts';
import { runTool, type Io, type RunTool, type ToolResult } from '../../installer/setup/run.ts';
import { suiteTempDir } from './helpers/temp-dir.ts';

const tempDir = suiteTempDir();

const root = join(import.meta.dirname, '..', '..');
const WINDOWS_ENV = { SystemRoot: 'C:\\Windows' };
const NETSH = 'C:\\Windows\\System32\\netsh.exe';
const NETSTAT = 'C:\\Windows\\System32\\netstat.exe';
const TASKLIST = 'C:\\Windows\\System32\\tasklist.exe';
const NETSH_ARGS = ['interface', 'ipv4', 'show', 'excludedportrange', 'protocol=tcp'];
const NETSTAT_ARGS = ['-a', '-n', '-o'];
const tasklistArgs = (pid: number) => ['/FI', `PID eq ${String(pid)}`, '/FO', 'CSV', '/NH'];
/** K1's own ports (3200-3209): the stand-in for another program's Postgres listens on 3201. */
const STAND_IN_PORT = 3201;

// ---------- temp folders, removed by name ----------

/** What this file made, removed one by one afterwards, newest first: no recursive delete. */
const made: { files: string[]; dirs: string[] } = { files: [], dirs: [] };
const cleanups: (() => Promise<void> | void)[] = [];

function tempFolder(label: string): string {
  const dir = tempDir(`check-${label}`);
  made.dirs.push(dir);
  return dir;
}

function makeDir(path: string): void {
  if (existsSync(path)) return;
  mkdirSync(path);
  made.dirs.push(path);
}

function writeMade(path: string, content: string | Buffer): void {
  writeFileSync(path, content);
  if (!made.files.includes(path)) made.files.push(path);
}

/** Removes a file this file wrote, now rather than afterwards. */
function removeMade(path: string): void {
  unlinkSync(path);
  made.files.splice(made.files.indexOf(path), 1);
}

let work: string;
let dataDir: string;
const installFile = () => join(dataDir, 'config', 'install.json');

function writeInstall(text: string): void {
  makeDir(dataDir);
  makeDir(join(dataDir, 'config'));
  writeMade(installFile(), text);
}

beforeEach(() => {
  work = tempFolder('work');
  dataDir = join(work, 'Rampart');
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  for (const file of made.files.splice(0).reverse()) if (existsSync(file)) unlinkSync(file);
  // A folder that isn't empty here holds a file nobody here wrote: rmdirSync fails the test.
  for (const dir of made.dirs.splice(0).reverse()) if (existsSync(dir)) rmdirSync(dir);
});

/** Every file under `dir` with its bytes, `/`-separated. */
function filesUnder(dir: string, at = ''): Map<string, string> {
  const files = new Map<string, string>();
  if (!existsSync(join(dir, at))) return files;
  for (const entry of readdirSync(join(dir, at), { withFileTypes: true })) {
    const path = at === '' ? entry.name : `${at}/${entry.name}`;
    if (entry.isDirectory()) {
      files.set(`${path}/`, '');
      for (const [inner, bytes] of filesUnder(dir, path)) files.set(inner, bytes);
    } else {
      files.set(path, readFileSync(join(dir, path)).toString('base64'));
    }
  }
  return files;
}

// ---------- a fake computer ----------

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

/** What netsh prints for Windows' reserved ranges. */
function excludedRanges(...ranges: [number, number][]): string {
  return [
    '',
    'Protocol tcp Port Exclusion Ranges',
    '',
    'Start Port    End Port      ',
    '----------    --------      ',
    ...ranges.map(([start, end]) => `${String(start).padStart(10)}  ${String(end).padStart(10)}`),
    '',
    '* - Administered port exclusions.',
    '',
  ].join('\r\n');
}

/** What `netstat -a -n -o` prints: each listener (pid 4 unless given), then rows to ignore. */
function listeners(...rows: (string | [string, number | null])[]): string {
  return [
    '',
    'Active Connections',
    '',
    '  Proto  Local Address          Foreign Address        State           PID',
    ...rows.map((row) => {
      const [local, pid] = typeof row === 'string' ? [row, 4] : row;
      const foreign = local.startsWith('[') ? '[::]:0' : '0.0.0.0:0';
      return `  TCP    ${local.padEnd(23)}${foreign.padEnd(23)}LISTENING       ${pid === null ? '' : String(pid)}`;
    }),
    '  TCP    127.0.0.1:5432         127.0.0.1:50000        ESTABLISHED     77',
    '  UDP    0.0.0.0:5432           *:*                                    88',
    '',
  ].join('\r\n');
}

/** What `tasklist /FO CSV /NH` prints for one process. */
const tasklistRow = (name: string, pid: number) =>
  `"${name.replaceAll('"', '""')}","${String(pid)}","Services","0","12,345 K"\r\n`;

interface Machine {
  excluded?: string;
  listening?: string;
  netsh?: Partial<ToolResult>;
  netstat?: Partial<ToolResult>;
  /** tasklist's answer for a pid: postgres.exe unless given. */
  tasklist?: (pid: number) => Partial<ToolResult>;
}

/** A RunTool that records each call and answers as `machine` says; anything else exits 9. */
function fakeMachine(machine: Machine = {}): { calls: Call[]; run: RunTool } {
  const calls: Call[] = [];
  return {
    calls,
    run: (file, args) => {
      calls.push({ file, args: [...args] });
      const answer = (): Partial<ToolResult> => {
        if (file === NETSH)
          return machine.netsh ?? { stdout: machine.excluded ?? excludedRanges() };
        if (file === NETSTAT)
          return machine.netstat ?? { stdout: machine.listening ?? listeners() };
        if (file === TASKLIST) {
          const pid = Number(/^PID eq (\d+)$/.exec(args[1] ?? '')?.[1]);
          return machine.tasklist?.(pid) ?? { stdout: tasklistRow('postgres.exe', pid) };
        }
        return { status: 9 };
      };
      return { status: 0, stdout: '', stderr: '', ...answer() };
    },
  };
}

interface CheckOptions {
  machine?: Machine;
  /** A RunTool of the test's own, with its env, in place of the fake computer. */
  real?: { run: RunTool; env: NodeJS.ProcessEnv };
  /** Ports the fake bind refuses. */
  refuse?: number[];
  tls?: TlsFinding | (() => Promise<TlsFinding>);
  postgresPort?: number;
  argv?: string[];
}

/** Runs `check.ts run --data-dir <dataDir>` on a fake computer unless told otherwise. */
async function check(options: CheckOptions = {}) {
  const io = capture();
  const binds: string[] = [];
  const tools = fakeMachine(options.machine);
  const { tls } = options;
  const code = await runCheck(options.argv ?? ['run', '--data-dir', dataDir], {
    io,
    run: options.real?.run ?? tools.run,
    env: options.real?.env ?? WINDOWS_ENV,
    bind: (host, port) => {
      binds.push(`${host}:${String(port)}`);
      return Promise.resolve(!(options.refuse ?? []).includes(port));
    },
    tls: typeof tls === 'function' ? tls : () => Promise.resolve(tls ?? { kind: 'unchanged' }),
    ...(options.postgresPort === undefined ? {} : { postgresPort: options.postgresPort }),
  });
  return { code, io, calls: tools.calls, binds };
}

const TAIL = ['check: nothing listens on 5432', 'check: loopback TLS unchanged'];
const LAST = 'check: changed nothing';

/** How often `text` holds `part`. */
const count = (text: string, part: string) => text.split(part).length - 1;

// ---------- listeners of the test's own ----------

/** A TCP listener on `host:port` that counts the connections it gets; closed by the cleanup. */
async function listenOn(
  host: string,
  port: number,
  options: { ipv6Only?: boolean } = {},
): Promise<{
  server: Server;
  port: number;
  connections: () => number;
  close: () => Promise<void>;
}> {
  let connections = 0;
  const open = new Set<Socket>();
  const server = createServer((socket) => {
    connections += 1;
    open.add(socket);
    socket.on('error', () => undefined);
    socket.once('close', () => open.delete(socket));
  });
  await new Promise<void>((done, fail) => {
    server.once('error', fail);
    server.listen({ host, port, ipv6Only: options.ipv6Only ?? false }, () => {
      server.off('error', fail);
      done();
    });
  });
  let closed: Promise<void> | undefined;
  const close = () => {
    closed ??= new Promise<void>((done) => {
      for (const socket of open) socket.destroy();
      server.close(() => {
        done();
      });
    });
    return closed;
  };
  cleanups.push(close);
  return {
    server,
    port: (server.address() as AddressInfo).port,
    connections: () => connections,
    close,
  };
}

/**
 * A re-signing proxy, as some antivirus is: it ends each loopback TLS connection with its own
 * certificate and opens its own TLS connection to where the client meant to go. `accepted`
 * counts the TCP connections it took. Not finished handshakes: under TLS 1.3 the client is done
 * first, and the probe reads the certificate and closes before the proxy's side completes.
 */
async function resigningProxy(
  certificate: { cert: string; key: string },
  target: () => number,
): Promise<{ port: number; accepted: () => number }> {
  let accepted = 0;
  const open = new Set<Socket>();
  const server = createTlsServer(certificate, (client) => {
    open.add(client);
    const upstream = connectTls({ host: LOOPBACK, port: target(), rejectUnauthorized: false });
    open.add(upstream);
    upstream.on('error', () => client.destroy());
    client.on('error', () => upstream.destroy());
    client.on('close', () => upstream.destroy());
    client.pipe(upstream);
    upstream.pipe(client);
  });
  server.on('connection', (socket: Socket) => {
    accepted += 1;
    open.add(socket);
  });
  server.on('tlsClientError', (_error, socket) => socket.destroy());
  await new Promise<void>((done) => server.listen(0, LOOPBACK, done));
  cleanups.push(
    () =>
      new Promise<void>((done) => {
        for (const socket of open) socket.destroy();
        server.close(() => {
          done();
        });
      }),
  );
  return { port: (server.address() as AddressInfo).port, accepted: () => accepted };
}

const later = (ms: number) =>
  new Promise<void>((done) => {
    setTimeout(done, ms);
  });

// ---------- the tests ----------

describe('the pre-install check', () => {
  it('the check picks the ports ports pick will pick', async () => {
    // 443 has a listener, 8443 is reserved and 9443 won't bind; a reserved range, an IPv6 listener
    // and one on IPv4 move the app and Postgres, and 41181 won't bind either.
    const machine = {
      excluded: excludedRanges([8443, 8443], [41080, 41081]),
      listening: listeners('0.0.0.0:443', '[::]:41082', '127.0.0.1:41180'),
    };
    const refuse = [9443, 41181];
    const checked = await check({ machine, refuse });
    expect(checked.code, checked.io.stderr.join('\n')).toBe(0);
    expect(checked.io.stderr).toEqual([]);
    expect(checked.io.stdout).toEqual([
      'check: ports https 10443, app 41083, postgres 41182',
      'check: skipped 443 for https: in use',
      'check: skipped 8443 for https: reserved by Windows',
      'check: skipped 9443 for https: in use',
      'check: skipped 41080 for app: reserved by Windows',
      'check: skipped 41081 for app: reserved by Windows',
      'check: skipped 41082 for app: in use',
      'check: skipped 41180 for postgres: in use',
      'check: skipped 41181 for postgres: in use',
      ...TAIL,
      LAST,
    ]);
    // Each candidate that was free of Windows and of listeners was bind-checked, on loopback.
    expect(checked.binds).toEqual([
      '127.0.0.1:9443',
      '127.0.0.1:10443',
      '127.0.0.1:41083',
      '127.0.0.1:41181',
      '127.0.0.1:41182',
    ]);

    // pickPorts, from the same facts, picks the same ports.
    const picked = await pickPorts(
      {},
      {
        reserved: parseExcludedRanges(machine.excluded),
        listeners: parseListeners(machine.listening),
      },
      (_host, port) => Promise.resolve(!refuse.includes(port)),
    );
    expect(picked.ok ? picked.ports : picked).toEqual({
      https: 10443,
      app: 41083,
      postgres: 41182,
    });

    // And so does `ports pick` itself on the same computer, into a data folder of its own.
    const other = join(work, 'Other');
    const io = capture();
    const pick = await runPorts(['pick', '--data-dir', other], {
      io,
      run: fakeMachine(machine).run,
      env: WINDOWS_ENV,
      canBind: (_host, port) => Promise.resolve(!refuse.includes(port)),
    });
    made.dirs.push(other, join(other, 'config'));
    made.files.push(join(other, 'config', 'install.json'));
    expect(pick, io.stderr.join('\n')).toBe(0);
    expect(io.stdout).toEqual(['ports: https 10443, app 41083, postgres 41182']);

    // Two runs on an unchanged computer print the same lines: the check keeps no state.
    expect((await check({ machine, refuse })).io.stdout).toEqual(checked.io.stdout);

    // Nothing in the way: the first of each, and no skip line.
    const clear = await check();
    expect(clear.io.stdout).toEqual([
      'check: ports https 443, app 41080, postgres 41180',
      ...TAIL,
      LAST,
    ]);
  });

  it("Rampart's own recorded ports count as its own", async () => {
    // Rampart runs on its recorded ports while a Repair or an update runs the check: those
    // listeners are its own, and need no bind (which would fail while they run).
    const running = listeners('0.0.0.0:8443', '[::]:8443', '127.0.0.1:41090', '127.0.0.1:41190');
    const own = [8443, 41090, 41190];
    const record = { schema: 1, dataDir, ports: { https: 8443, app: 41090, postgres: 41190 } };
    writeInstall(JSON.stringify(record));
    const repair = await check({ machine: { listening: running }, refuse: own });
    expect(repair.code, repair.io.stderr.join('\n')).toBe(0);
    expect(repair.io.stdout).toEqual([
      'check: ports https 8443, app 41090, postgres 41190',
      ...TAIL,
      LAST,
    ]);
    expect(repair.binds).toEqual([]);

    // Stopped, they are bind-checked and kept, ahead of earlier free ports.
    const stopped = await check();
    expect(stopped.io.stdout[0]).toBe('check: ports https 8443, app 41090, postgres 41190');
    expect(stopped.binds).toEqual(['127.0.0.1:8443', '127.0.0.1:41090', '127.0.0.1:41190']);

    // A recorded port Windows reserves now is still skipped, listener or not.
    const reserved = await check({
      machine: { excluded: excludedRanges([41190, 41190]), listening: running },
      refuse: own,
    });
    expect(reserved.io.stdout.slice(0, 2)).toEqual([
      'check: ports https 8443, app 41090, postgres 41180',
      'check: skipped 41190 for postgres: reserved by Windows',
    ]);

    // A recorded port outside its kind's own range was never Rampart's: its listener counts.
    writeInstall(JSON.stringify({ ...record, ports: { https: 8443, app: 5432 } }));
    const foreign = await check({
      machine: { listening: listeners('0.0.0.0:8443', ['0.0.0.0:5432', 900]) },
      refuse: own,
    });
    expect(foreign.io.stdout.slice(0, 3)).toEqual([
      'check: ports https 8443, app 41080, postgres 41180',
      'check: skipped 5432 for app: in use',
      "check: 5432 has another program's listener: postgres.exe (pid 900); Setup leaves it alone",
    ]);

    // install.json with a BOM, as some Windows tools write it, is still read.
    const defaults = { https: 443, app: 41080, postgres: 41180 };
    const atDefaults = listeners('0.0.0.0:443', '127.0.0.1:41080', '127.0.0.1:41180');
    writeInstall(`\uFEFF${JSON.stringify({ ...record, ports: defaults })}`);
    const bom = await check({ machine: { listening: atDefaults }, refuse: [443, 41080, 41180] });
    expect(bom.io.stdout[0]).toBe('check: ports https 443, app 41080, postgres 41180');

    // A missing or garbled install.json is no record: the same listeners are other programs'.
    const noRecord = [
      'check: ports https 8443, app 41081, postgres 41181',
      'check: skipped 443 for https: in use',
      'check: skipped 41080 for app: in use',
      'check: skipped 41180 for postgres: in use',
      ...TAIL,
      LAST,
    ];
    const garbled = [
      '{"schema": 1, "ports": {"https": 443',
      '[443, 41080, 41180]',
      JSON.stringify({ ...record, ports: 'https 443' }),
      JSON.stringify({ ...record, ports: { https: '443', app: 41080.5, postgres: -41180 } }),
      'null',
      '',
    ];
    for (const text of garbled) {
      writeInstall(text);
      const run = await check({ machine: { listening: atDefaults } });
      expect(run.code, text).toBe(0);
      expect(run.io.stdout, text).toEqual(noRecord);
    }
    removeMade(installFile());
    expect((await check({ machine: { listening: atDefaults } })).io.stdout).toEqual(noRecord);
    // An install.json that is a folder can't be read either.
    makeDir(installFile());
    expect((await check({ machine: { listening: atDefaults } })).io.stdout).toEqual(noRecord);
    // Nor can a data folder that isn't there yet, on a first install.
    const fresh = join(work, 'Not yet');
    const first = await check({
      machine: { listening: atDefaults },
      argv: ['run', '--data-dir', fresh],
    });
    expect(first.io.stdout).toEqual(noRecord);
    expect(existsSync(fresh)).toBe(false);
  });

  it('the check stops when Rampart has no room, and says why once', async () => {
    const https = await check({ refuse: [443, 8443, 9443, 10443] });
    expect(https.code).toBe(1);
    const httpsSkips = [443, 8443, 9443, 10443].map(
      (port) => `skipped ${String(port)} for https: in use`,
    );
    expect(https.io.stderr).toEqual([
      `rampart-setup check.ts run: ${CHECK_WORDS.noRoom}`,
      'Details: no free https port in 443, 8443, 9443, 10443',
      ...httpsSkips.map((skip) => `Details: ${skip}`),
    ]);
    // The log still has what it found, and that nothing changed; there is no ports line.
    expect(https.io.stdout).toEqual([...httpsSkips.map((skip) => `check: ${skip}`), ...TAIL, LAST]);
    const said = [...https.io.stdout, ...https.io.stderr].join('\n');
    expect(count(said, CHECK_WORDS.noRoom)).toBe(1);
    expect(count(said, CHECK_WORDS.cantCheck)).toBe(0);

    // The app's whole range reserved by Windows: the kind and each of its skips are named.
    const app = await check({ machine: { excluded: excludedRanges([41000, 41099]) } });
    expect(app.code).toBe(1);
    expect(app.io.stderr.slice(0, 2)).toEqual([
      `rampart-setup check.ts run: ${CHECK_WORDS.noRoom}`,
      'Details: no free app port in 41080-41099',
    ]);
    const appSkips = app.io.stderr.filter((line) => line.includes(' for app: '));
    expect(appSkips).toHaveLength(20);
    expect(appSkips[0]).toBe('Details: skipped 41080 for app: reserved by Windows');
    expect(appSkips[19]).toBe('Details: skipped 41099 for app: reserved by Windows');
    expect(count(app.io.stderr.join('\n'), CHECK_WORDS.noRoom)).toBe(1);

    // netsh failing, or not running at all, or netstat failing: it can't check, and says so.
    const blind: [Machine, string][] = [
      [
        { netsh: { status: 1, stdout: 'The requested operation requires elevation.' } },
        "Details: Windows' reserved port ranges couldn't be read",
      ],
      [
        { netsh: { status: null, error: new Error('spawnSync netsh.exe ENOENT') } },
        "Details: Windows' reserved port ranges couldn't be read",
      ],
      [
        { netstat: { status: 1, stderr: 'netstat failed' } },
        "Details: the ports in use couldn't be read",
      ],
    ];
    for (const [machine, why] of blind) {
      const run = await check({ machine });
      expect(run.code, why).toBe(1);
      expect(run.io.stderr[0]).toBe(`rampart-setup check.ts run: ${CHECK_WORDS.cantCheck}`);
      expect(run.io.stderr[1]).toBe(why);
      expect(run.io.stderr.slice(1).every((line) => line.startsWith('Details: '))).toBe(true);
      expect(run.io.stdout).toEqual([LAST]);
      const all = [...run.io.stdout, ...run.io.stderr].join('\n');
      expect(count(all, CHECK_WORDS.cantCheck)).toBe(1);
      expect(count(all, CHECK_WORDS.noRoom)).toBe(0);
      expect(run.binds).toEqual([]);
      expect(run.calls.some((call) => call.file === TASKLIST)).toBe(false);
    }

    // Anything unexpected while it reads counts as not being able to check, said once.
    const broken = capture();
    const brokenCode = await runCheck(['run', '--data-dir', dataDir], {
      io: broken,
      run: fakeMachine().run,
      env: WINDOWS_ENV,
      bind: () => Promise.reject(new Error('the bind check broke')),
      tls: () => Promise.resolve({ kind: 'unchanged' }),
    });
    expect(brokenCode).toBe(1);
    expect(broken.stderr).toEqual([
      `rampart-setup check.ts run: ${CHECK_WORDS.cantCheck}`,
      'Details: the bind check broke',
    ]);
    expect(broken.stdout).toEqual([LAST]);

    // Started the wrong way: no data folder, or one that isn't absolute.
    for (const argv of [
      ['run'],
      ['run', '--data-dir', 'Rampart'],
      ['scan', '--data-dir', dataDir],
    ]) {
      const wrong = await check({ argv });
      expect(wrong.code, argv.join(' ')).toBe(1);
      expect(wrong.calls).toEqual([]);
    }
  });

  it('another Postgres is named and never touched', async () => {
    // A real listener on K1's own port stands in for another program's Postgres on 5432. On
    // Windows the check reads it with the real netstat and tasklist; elsewhere a stand-in
    // netstat lists it. Either way it is named and never connected to.
    let failTasklist = false;
    const calls: Call[] = [];
    const standIns: string[] = [];
    const real = {
      env: process.platform === 'win32' ? process.env : WINDOWS_ENV,
      run: ((file, args) => {
        calls.push({ file, args: [...args] });
        if (failTasklist && /tasklist\.exe$/i.test(file)) {
          return { status: 1, stdout: '', stderr: 'ERROR: tasklist failed' };
        }
        if (process.platform === 'win32') return runTool(file, args);
        return fakeMachine({
          listening: listeners(...standIns.map((at): [string, number] => [at, process.pid])),
          tasklist: (pid) => ({ stdout: tasklistRow('node.exe', pid) }),
        }).run(file, args);
      }) satisfies RunTool,
    };
    const named = (program: string) =>
      `check: ${String(STAND_IN_PORT)} has another program's listener: ${program} (pid ${String(process.pid)}); Setup leaves it alone`;
    const standInLines = async () =>
      (await check({ real, postgresPort: STAND_IN_PORT })).io.stdout.filter((line) =>
        line.includes(String(STAND_IN_PORT)),
      );

    const v4 = await listenOn(LOOPBACK, STAND_IN_PORT);
    standIns.push(`${LOOPBACK}:${String(STAND_IN_PORT)}`);
    expect(await standInLines()).toEqual([named('node.exe')]);
    // The program is asked for by its pid, once.
    const asked = calls.filter((call) => /tasklist\.exe$/i.test(call.file));
    expect(asked.map((call) => call.args)).toEqual([tasklistArgs(process.pid)]);
    await v4.close();
    standIns.length = 0;

    const v6 = await listenOn('::', STAND_IN_PORT, { ipv6Only: true });
    standIns.push(`[::]:${String(STAND_IN_PORT)}`);
    expect(await standInLines()).toEqual([named('node.exe')]);
    // A tasklist that fails can't name it.
    failTasklist = true;
    expect(await standInLines()).toEqual([named('an unknown program')]);
    failTasklist = false;

    // It is only read: no connection reached either listener.
    expect(v4.connections()).toBe(0);
    expect(v6.connections()).toBe(0);
    await v6.close();
    standIns.length = 0;
    expect(await standInLines()).toEqual([`check: nothing listens on ${String(STAND_IN_PORT)}`]);

    // On a fake computer: each program once, by pid, in netstat's order; a tasklist that answers
    // for no process, or for another pid, or prints no pid at all, names an unknown program.
    const lines = (
      await check({
        machine: {
          listening: listeners(
            ['0.0.0.0:5432', 700],
            ['[::]:5432', 700],
            ['127.0.0.1:5432', 800],
            ['[::1]:5432', 801],
            ['[::1]:5432', 802],
            ['0.0.0.0:5432', null],
          ),
          tasklist: (pid) => {
            if (pid === 700) return { stdout: tasklistRow('postgres.exe', 700) };
            if (pid === 800) return { stdout: tasklistRow('My "pg", 14\tbuild.exe', 800) };
            if (pid === 801)
              return { stdout: 'INFO: No tasks are running which match the criteria.' };
            return { stdout: tasklistRow('other.exe', 9999) };
          },
        },
      })
    ).io.stdout.filter((line) => line.includes('5432'));
    expect(lines).toEqual([
      "check: 5432 has another program's listener: postgres.exe (pid 700); Setup leaves it alone",
      `check: 5432 has another program's listener: My "pg", 14 build.exe (pid 800); Setup leaves it alone`,
      "check: 5432 has another program's listener: an unknown program (pid 801); Setup leaves it alone",
      "check: 5432 has another program's listener: an unknown program (pid 802); Setup leaves it alone",
      "check: 5432 has another program's listener: an unknown program (pid unknown); Setup leaves it alone",
    ]);
  }, 60_000);

  it('the check only reads this computer', async () => {
    // Its tool calls are exactly the contract's three, by System32's absolute path.
    const reading = await check({
      machine: { listening: listeners(['0.0.0.0:5432', 4321], ['[::]:5432', 4321]) },
      refuse: [443],
    });
    expect(reading.code).toBe(0);
    expect(reading.calls).toEqual([
      { file: NETSH, args: NETSH_ARGS },
      { file: NETSTAT, args: NETSTAT_ARGS },
      { file: TASKLIST, args: tasklistArgs(4321) },
    ]);
    // Every bind is on 127.0.0.1, and the real bind check refuses any other address.
    expect(reading.binds.length).toBeGreaterThan(0);
    expect(reading.binds.every((bind) => bind.startsWith('127.0.0.1:'))).toBe(true);
    const spare = await listenOn(LOOPBACK, 3202);
    await spare.close();
    expect(await canBind(LOOPBACK, 3202)).toBe(true);
    expect(await canBind('0.0.0.0', 3202)).toBe(false);
    expect(await canBind('::', 3202)).toBe(false);

    // The TLS probe listens on 127.0.0.1 and leaves no listener behind.
    const seen: { address: string; port: number }[] = [];
    await probeLoopbackTls({
      route: (listening) => {
        seen.push(listening);
        return listening.port;
      },
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.address).toBe(LOOPBACK);
    expect(await canBind(LOOPBACK, seen[0]?.port ?? 0)).toBe(true);

    // The data folder it was given is unchanged, byte for byte.
    writeInstall(JSON.stringify({ schema: 1, dataDir, ports: { https: 443 } }));
    const before = filesUnder(dataDir);
    expect((await check()).code).toBe(0);
    expect(filesUnder(dataDir)).toEqual(before);

    // check.ts and everything it imports: node: modules and run.ts only, and in them no write,
    // rename, delete, registry, environment or shell call, and no tool but the three.
    const sources = sourcesOf(join(root, 'installer', 'setup', 'check.ts'));
    expect([...sources.keys()].map((file) => basename(file)).sort()).toEqual([
      'check.ts',
      'run.ts',
    ]);
    for (const [file, text] of sources) {
      const code = withoutComments(text);
      const name = basename(file);
      for (const specifier of importsOf(code)) {
        expect(
          [
            'node:child_process',
            'node:crypto',
            'node:fs',
            'node:net',
            'node:path',
            'node:tls',
            'node:url',
          ].includes(specifier) || specifier.startsWith('./'),
          `${name} imports ${specifier}`,
        ).toBe(true);
      }
      // From node:fs, only readFileSync; child_process only in run.ts, and only spawnSync.
      expect(
        namedImports(code, 'node:fs').every((item) => item === 'readFileSync'),
        name,
      ).toBe(true);
      expect(importsOf(code).includes('node:fs/promises'), name).toBe(false);
      expect(namedImports(code, 'node:child_process'), name).toEqual(
        name === 'run.ts' ? ['spawnSync'] : [],
      );
      expect(code, name).not.toMatch(
        /\b(?:writeFile|writeFileSync|appendFile|appendFileSync|createWriteStream|mkdir|mkdirSync|mkdtemp|mkdtempSync|rename|renameSync|rm|rmSync|rmdir|rmdirSync|unlink|unlinkSync|copyFile|copyFileSync|cp|cpSync|truncate|truncateSync|chmod|chmodSync|chown|chownSync|symlink|symlinkSync|utimes|utimesSync|openSync)\s*\(/,
      );
      // A regular expression's .exec( is no program.
      expect(code, name).not.toMatch(
        /(?<!\.)\b(?:exec|execSync|execFile|execFileSync|fork|spawn)\s*\(/,
      );
      expect(code, name).not.toMatch(/shell:\s*true/);
      expect(code, name).not.toMatch(
        /\breg(?:\.exe)?['"]|\bHKLM\b|HKEY_|powershell|cmd\.exe|\bsetx\b|icacls|\bsc\.exe|schtasks/i,
      );
      expect(code, name).not.toMatch(/process\.env(?:\.\w+|\[[^\]]+\])\s*=[^=]/);
      expect(code.replaceAll(/process\.(?:stdout|stderr)\.write\(/g, ''), name).not.toMatch(
        /\.write\(/,
      );
      expect(code, name).not.toMatch(/\.(?:end|send)\(/);
      const tools = [...code.matchAll(/systemTool\('([^']+)'/g)].map((match) => match[1]);
      expect(
        tools.every((tool) => ['netsh.exe', 'netstat.exe', 'tasklist.exe'].includes(tool ?? '')),
        name,
      ).toBe(true);
      // Every listen and every connection names LOOPBACK.
      for (const call of code.matchAll(/\b(?:listen|connect|connectTls)\(([^)]*)\)/g)) {
        expect(call[1], `${name}: ${call[0]}`).toMatch(/\bLOOPBACK\b/);
      }
    }
    const checkCode = withoutComments(
      sources.get(join(root, 'installer', 'setup', 'check.ts')) ?? '',
    );
    expect(
      [...checkCode.matchAll(/systemTool\('([^']+)'/g)].map((match) => match[1]).sort(),
    ).toEqual(['netsh.exe', 'netstat.exe', 'tasklist.exe']);
    expect(checkCode).toMatch(/'show',\s*'excludedportrange'/);
    expect(checkCode).not.toMatch(/'(?:add|delete|set)',\s*'excludedportrange'/);
  });

  it('the check finds an antivirus that re-signs loopback TLS', async () => {
    // The decision, from the certificate that arrives: its own is unchanged, another one names
    // that certificate's issuer, and none at all can't be checked.
    const ours = loopbackCertificate('Rampart Setup check');
    const shield = loopbackCertificate('Example Web Shield');
    const x509 = (pem: string) => new X509Certificate(pem);
    expect(x509(ours.cert).subject).toBe('CN=Rampart Setup check');
    expect(x509(ours.cert).checkIP(LOOPBACK)).toBe(LOOPBACK);
    expect(tlsFinding(x509(ours.cert), x509(ours.cert))).toEqual({ kind: 'unchanged' });
    expect(tlsFinding(x509(ours.cert), x509(shield.cert))).toEqual({
      kind: 're-signed',
      issuer: 'Example Web Shield',
    });
    expect(tlsFinding(x509(ours.cert), undefined)).toEqual({
      kind: 'not checked',
      reason: 'no certificate arrived',
    });
    // The longest issuer is cut short, and a control character never reaches the log.
    const long = loopbackCertificate(`Shield\t${'x'.repeat(300)}`);
    const longFinding = tlsFinding(x509(ours.cert), x509(long.cert));
    expect(longFinding.kind).toBe('re-signed');
    const issuer = longFinding.kind === 're-signed' ? longFinding.issuer : '';
    expect(issuer.length).toBeLessThanOrEqual(120);
    expect(issuer.startsWith('Shield')).toBe(true);
    // eslint-disable-next-line no-control-regex
    expect(issuer).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);

    // Live. Direct, on a clean path (CI's runners), the certificate that arrives is the probe's
    // own. Some antivirus re-signs every loopback connection (Norton does on the dev machine), so
    // there it names that antivirus, as it should.
    const direct = await probeLoopbackTls();
    if (process.env.CI === 'true') expect(direct).toEqual({ kind: 'unchanged' });
    else expect(['unchanged', 're-signed']).toContain(direct.kind);

    // Through a re-signing proxy: the proxy's issuer, or on a PC whose antivirus already re-signs
    // loopback, that antivirus again.
    let probePort = 0;
    const proxy = await resigningProxy(shield, () => probePort);
    const throughProxy = () =>
      probeLoopbackTls({
        route: (listening) => {
          probePort = listening.port;
          return proxy.port;
        },
      });
    const resigned = await throughProxy();
    expect(resigned).toEqual(
      direct.kind === 'unchanged' ? { kind: 're-signed', issuer: 'Example Web Shield' } : direct,
    );
    // On a clean path the probe's one connection went to the proxy. (An antivirus in the way
    // may answer the probe before it connects onwards, if at all.)
    if (direct.kind === 'unchanged') expect(proxy.accepted()).toBe(1);

    // A listener that never handshakes: not checked after 10 s, on the test's clock.
    const silent = await listenOn(LOOPBACK, 0);
    const waited: number[] = [];
    let tick: () => void = () => undefined;
    const pending = probeLoopbackTls({
      route: () => silent.port,
      wait: (ms) => {
        waited.push(ms);
        return new Promise<void>((done) => {
          tick = done;
        });
      },
    });
    let settled: TlsFinding | undefined;
    void pending.then((finding) => {
      settled = finding;
    });
    await later(500);
    expect(settled).toBeUndefined();
    expect(waited).toEqual([TLS_WAIT_MS]);
    expect(TLS_WAIT_MS).toBe(10_000);
    tick();
    expect(await pending).toEqual({ kind: 'not checked', reason: 'no handshake within 10 s' });
    expect(silent.connections()).toBe(1);

    // A probe listener that won't start (here, a certificate that isn't one).
    expect(
      await probeLoopbackTls({ certificate: () => ({ cert: 'not a certificate', key: 'no key' }) }),
    ).toEqual({ kind: 'not checked', reason: "its listener didn't start" });

    // Whatever it finds, the check goes on and exits 0, with the finding as its TLS line.
    const cases: [() => Promise<TlsFinding>, string][] = [
      [
        throughProxy,
        resigned.kind === 're-signed'
          ? `check: loopback TLS re-signed by ${resigned.issuer}`
          : 'check: loopback TLS unchanged',
      ],
      [
        () => probeLoopbackTls({ route: () => silent.port, wait: () => Promise.resolve() }),
        'check: loopback TLS not checked: no handshake within 10 s',
      ],
      [
        () => probeLoopbackTls({ certificate: () => ({ cert: 'x', key: 'y' }) }),
        "check: loopback TLS not checked: its listener didn't start",
      ],
      [() => Promise.resolve({ kind: 'unchanged' }), 'check: loopback TLS unchanged'],
    ];
    for (const [tls, line] of cases) {
      const run = await check({ tls });
      expect(run.code, line).toBe(0);
      expect(run.io.stdout.slice(-2)).toEqual([line, LAST]);
    }
  }, 60_000);

  it.runIf(process.platform === 'win32')(
    'the check runs on this computer and changes nothing',
    () => {
      // The real tools, binds and probe. With RAMPART_PACKAGE_DIR (CI's package job), on the
      // folder's own node.exe from a temp copy of setup\*.ts, as Setup will run it.
      const packageDir = process.env.RAMPART_PACKAGE_DIR ?? '';
      let node = process.execPath;
      let script = join(root, 'installer', 'setup', 'check.ts');
      if (packageDir !== '') {
        node = join(packageDir, 'node', 'node.exe');
        const setup = join(tempFolder('setup'), 'setup');
        makeDir(setup);
        for (const file of readdirSync(join(root, 'installer', 'setup'))) {
          if (!file.endsWith('.ts')) continue;
          copyFileSync(join(root, 'installer', 'setup', file), join(setup, file));
          made.files.push(join(setup, file));
        }
        script = join(setup, 'check.ts');
      }
      writeInstall(
        JSON.stringify({ schema: 1, dataDir, ports: { https: 443, app: 41080, postgres: 41180 } }),
      );
      writeMade(join(dataDir, 'notes.txt'), 'kept as it is\r\n');
      const before = filesUnder(dataDir);

      const runOnce = () => {
        const ran = spawnSync(node, [script, 'run', '--data-dir', dataDir], {
          encoding: 'utf8',
          shell: false,
          windowsHide: true,
          timeout: 60_000,
        });
        expect(ran.error).toBeUndefined();
        expect(ran.status, `${ran.stdout}\n${ran.stderr}`).toBe(0);
        expect(ran.stderr).toBe('');
        return ran.stdout.split(/\r?\n/).filter((line) => line !== '');
      };
      const first = runOnce();
      const forms = [
        /^check: ports https \d+, app \d+, postgres \d+$/,
        /^check: skipped \d+ for (?:https|app|postgres): (?:reserved by Windows|in use)$/,
        /^check: (?:5432 has another program's listener: .+ \(pid (?:\d+|unknown)\); Setup leaves it alone|nothing listens on 5432)$/,
        /^check: loopback TLS (?:unchanged|re-signed by .+|not checked: .+)$/,
        /^check: changed nothing$/,
      ];
      // In the contract's order: each line's form comes at or after the one before.
      let at = 0;
      for (const line of first) {
        while (at < forms.length && !(forms[at] as RegExp).test(line)) at += 1;
        expect(at, `${line}\nin:\n${first.join('\n')}`).toBeLessThan(forms.length);
      }
      expect(first[0]).toMatch(forms[0] as RegExp);
      expect(first.filter((line) => line.startsWith('check: loopback TLS '))).toHaveLength(1);
      expect(first.at(-1)).toBe(LAST);
      if (process.env.CI === 'true') expect(first).toContain('check: loopback TLS unchanged');
      // Twice, the same lines; and the data folder it was given is unchanged byte for byte.
      expect(runOnce()).toEqual(first);
      expect(filesUnder(dataDir)).toEqual(before);
    },
    120_000,
  );

  it("the check's words are plain", () => {
    expect(CHECK_WORDS.noRoom).toBe(
      "Setup changed nothing, because other programs on this computer are using every connection point Rampart can use: ask your IT helper, and send them Setup's log.",
    );
    expect(CHECK_WORDS.cantCheck).toBe(
      "Setup changed nothing, because it couldn't check this computer: restart the computer and run Setup again, and if this appears again, ask your IT helper.",
    );
    for (const words of Object.values(CHECK_WORDS)) {
      expect(bannedWordsIn(words), words).toEqual([]);
      // One sentence: a capital first, one full stop last, and no other end of a sentence.
      expect(words, words).toMatch(/^[A-Z][^.!?]*\.$/);
    }
  });
});

// ---------- reading the source ----------

/** `entry` and every file it imports by a relative path, with their text. */
function sourcesOf(entry: string, found = new Map<string, string>()): Map<string, string> {
  if (found.has(entry)) return found;
  const text = readFileSync(entry, 'utf8');
  found.set(entry, text);
  for (const specifier of importsOf(withoutComments(text))) {
    if (specifier.startsWith('./')) sourcesOf(join(entry, '..', specifier), found);
  }
  return found;
}

/** Block comments and whole-line `//` comments taken out. */
function withoutComments(text: string): string {
  return text.replaceAll(/\/\*[\s\S]*?\*\//g, '').replaceAll(/^\s*\/\/.*$/gm, '');
}

/** Every module specifier a file imports or re-exports, statically or dynamically. */
function importsOf(code: string): string[] {
  return [
    ...[...code.matchAll(/\b(?:import|export)\b[^'";]*?\bfrom\s*'([^']+)'/g)].map((m) => m[1]),
    ...[...code.matchAll(/\bimport\(\s*'([^']+)'\s*\)/g)].map((m) => m[1]),
    ...[...code.matchAll(/^\s*import\s*'([^']+)'/gm)].map((m) => m[1]),
  ].filter((specifier): specifier is string => specifier !== undefined);
}

/** The names a file imports from `module`. */
function namedImports(code: string, module: string): string[] {
  const names: string[] = [];
  const pattern = new RegExp(`\\bimport\\s*(?:type\\s*)?\\{([^}]*)\\}\\s*from\\s*'${module}'`, 'g');
  for (const match of code.matchAll(pattern)) {
    for (const item of (match[1] ?? '').split(',')) {
      const name =
        item
          .trim()
          .replace(/^type\s+/, '')
          .split(/\s+as\s+/)[0] ?? '';
      if (name !== '') names.push(name);
    }
  }
  return names;
}
