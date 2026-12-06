// Setup runs the check first (sprint beta-on-my-pc, C1; contracts "The pre-install check" and
// "Setup runs the check first"), proven on a clean Windows.
//
// These checks run Setup.exe for real, start the runner image's PostgreSQL service, reserve a
// port range with netsh and listen on 443: they run only on a CI windows runner (pod-ci.yml's
// beta-pc job: CI=true and RUNNER_OS=Windows, with RAMPART_SETUP_DIR set to the folder of
// Setup.exe files, RAMPART_PACKAGE_DIR to the app folder and RAMPART_BASELINE to the scan the job
// took before anything installed). With RAMPART_SETUP_DIR set anywhere else the file fails before
// anything runs. They start by uninstalling any Rampart with "Also delete my data", put the runner
// back after each scenario (the listeners closed, the range deleted, the PostgreSQL service
// stopped and its start type restored), and leave no Rampart behind. Each Setup's log and each
// scan's differences go to test-results/beta-pc/ (check-*), for the job's artifact.
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CHECK_WORDS, parseExcludedRanges, parseListeners } from '../../installer/setup/check.ts';
import {
  ENTRY_KINDS,
  SERVICE_IDS,
  compareSnapshots,
  describeLeftover,
  rampartMarks,
  readSnapshot,
  takeSnapshot,
  type Comparison,
  type Entry,
  type Snapshot,
} from './helpers/machine-snapshot.ts';
import { suiteTempDir } from './helpers/temp-dir.ts';

const tempDir = suiteTempDir();

const root = join(import.meta.dirname, '..', '..');
const REFUSAL = "refusing to run the check's install tests outside CI";

// ---------------------------------------------------------------------------------------------
// The guard.

/**
 * The folder of Setup.exe files, or null to skip: only a CI windows runner may install.
 * RAMPART_SETUP_DIR set anywhere else is an error, not a skip.
 */
function setupDirFor(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string | null {
  const dir = env.RAMPART_SETUP_DIR ?? '';
  if (dir === '') return null;
  if (env.CI !== 'true' || env.RUNNER_OS !== 'Windows' || platform !== 'win32') {
    throw new Error(
      `RAMPART_SETUP_DIR is set, but this isn't a CI windows runner (CI=true and ` +
        `RUNNER_OS=Windows): ${REFUSAL}, since Setup.exe installs Windows services`,
    );
  }
  return dir;
}

describe("the check's install tests guard", () => {
  it("the check's install tests run only on a CI windows runner", { timeout: 120_000 }, () => {
    const ci = { CI: 'true', RUNNER_OS: 'Windows' };
    expect(setupDirFor({}, 'win32')).toBeNull();
    expect(setupDirFor(ci, 'win32')).toBeNull();
    expect(setupDirFor({ ...ci, RAMPART_SETUP_DIR: 'C:\\s' }, 'win32')).toBe('C:\\s');
    for (const [env, platform] of [
      [{ RAMPART_SETUP_DIR: 'C:\\s' }, 'win32'],
      [{ RAMPART_SETUP_DIR: 'C:\\s', CI: 'true' }, 'win32'],
      [{ RAMPART_SETUP_DIR: 'C:\\s', RUNNER_OS: 'Windows' }, 'win32'],
      [{ RAMPART_SETUP_DIR: 'C:\\s', CI: '1', RUNNER_OS: 'Windows' }, 'win32'],
      [{ RAMPART_SETUP_DIR: 'C:\\s', CI: 'true', RUNNER_OS: 'Linux' }, 'win32'],
      [{ RAMPART_SETUP_DIR: 'C:\\s', ...ci }, 'linux'],
    ] as const) {
      expect(() => setupDirFor(env, platform), JSON.stringify(env)).toThrow(REFUSAL);
    }

    // And as vitest runs this file: with RAMPART_SETUP_DIR set and no CI, the file fails before
    // any check runs. The folder holds no Setup.exe, so one that ran would fail another way.
    const fake = tempDir('check-guard');
    try {
      const env = Object.fromEntries(
        Object.entries(process.env).filter(
          ([name]) => !/^(CI|RUNNER_OS|GITHUB_ACTIONS)$/i.test(name) && !/^VITEST/i.test(name),
        ),
      );
      const child = spawnSync(
        process.execPath,
        [
          join(root, 'node_modules', 'vitest', 'vitest.mjs'),
          'run',
          '--project',
          'repo',
          'tests/repo/installer-beta-check.test.ts',
          '-t',
          'Setup.exe beside other programs on a CI runner',
        ],
        {
          cwd: root,
          env: {
            ...env,
            RAMPART_SETUP_DIR: fake,
            RAMPART_PACKAGE_DIR: fake,
            RAMPART_BASELINE: join(fake, 'none.json'),
            NO_COLOR: '1',
          },
          encoding: 'utf8',
          timeout: 110_000,
        },
      );
      const output = `${child.stdout}${child.stderr}`;
      expect(child.status, output).not.toBe(0);
      expect(output).toContain(REFUSAL);
      expect(output).not.toMatch(/ENOENT|Rampart-Setup-2\.exe|unins000|netsh|postgresql/i);
      expect(readdirSync(fake)).toEqual([]);
    } finally {
      rmSync(fake, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------------------------
// The checks: Setup.exe for real, on a CI windows runner only, one after another on the same
// runner (each starts from the state the one before left).

const system32 = (tool: string) =>
  win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', tool);
const programFiles = process.env.ProgramFiles ?? 'C:\\Program Files';
const programData = process.env.ProgramData ?? 'C:\\ProgramData';
const programDir = win32.join(programFiles, 'Rampart');
const dataDir = win32.join(programData, 'Rampart');
const installFile = win32.join(dataDir, 'config', 'install.json');
const uninstallKey =
  'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\{0EF8D47F-2113-40E7-B2A4-0D0F1CD968CF}_is1';
const rampartKey = 'HKLM\\SOFTWARE\\Rampart';
const logDir = join(root, 'test-results', 'beta-pc');

/** Where a scenario's ports land: 443 taken, and 41080-41082 reserved by Windows. */
const TAKEN_HTTPS = [443, 8443, 9443, 10443];
const RESERVED = { start: 41080, count: 3 };
const BESIDE = { https: 8443, app: 41083, postgres: 41180 };

function tool(file: string, args: string[], timeout = 60_000, env?: NodeJS.ProcessEnv) {
  const result = spawnSync(file, args, {
    encoding: 'utf8',
    timeout,
    windowsHide: true,
    ...(env === undefined ? {} : { env }),
  });
  return {
    status: result.status,
    stdout: result.stdout,
    out: `${result.stdout}${result.stderr}`,
    error: result.error,
  };
}

function regValue(key: string, name: string): string | null {
  const result = tool(system32('reg.exe'), ['query', key, '/v', name, '/reg:64']);
  if (result.status !== 0) return null;
  const line = result.out.split(/\r?\n/).find((each) => each.trim().startsWith(`${name} `));
  return /REG_\w+\s+(.*)$/.exec(line?.trim() ?? '')?.[1] ?? null;
}

function serviceState(id: string): string {
  const result = tool(system32('sc.exe'), ['query', id]);
  if (result.status === 1060) return 'missing';
  const state = /STATE\s*:\s*(\d+)/.exec(result.out)?.[1];
  return state === '4' ? 'running' : state === '1' ? 'stopped' : `state ${String(state)}`;
}

function powershell(script: string): string {
  const result = tool(
    system32('WindowsPowerShell\\v1.0\\powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', script],
    120_000,
  );
  expect(result.status, result.out).toBe(0);
  return result.stdout;
}

async function waitFor<T>(check: () => T | Promise<T>, ok: (value: T) => boolean, ms: number) {
  const until = Date.now() + ms;
  let value = await check();
  while (!ok(value) && Date.now() < until) {
    await new Promise((done) => setTimeout(done, 2_000));
    value = await check();
  }
  return value;
}

interface Installed {
  ports: { https: number; app: number; postgres: number };
  serverNames: string[];
}

const installRecord = () =>
  JSON.parse(readFileSync(installFile, 'utf8').replace(/^\uFEFF/, '')) as Installed;

async function appHealth(): Promise<number> {
  try {
    const response = await fetch(
      `http://127.0.0.1:${String(installRecord().ports.app)}/api/health`,
      { signal: AbortSignal.timeout(10_000) },
    );
    return response.status;
  } catch {
    return 0;
  }
}

/**
 * GET /api/health at Rampart's https address by its first server name, as another computer's
 * browser would: TLS checked against the system store alone, from a fresh node, since node reads
 * the store once per process and this one read it before Setup trusted Rampart's root.
 */
function httpsHealth(host: string, port: number) {
  const script = `
import { request } from 'node:https';
import { getCACertificates } from 'node:tls';
const sent = request({ host: process.env.H, servername: process.env.H, port: Number(process.env.P),
  path: '/api/health', method: 'GET', ca: getCACertificates('system'), agent: false, timeout: 60000 },
  (response) => { response.resume(); response.on('end', () => process.stdout.write(String(response.statusCode))); });
sent.on('timeout', () => sent.destroy(new Error('no answer in 60 s')));
sent.on('error', (error) => { process.stderr.write(String(error)); process.exitCode = 1; });
sent.end();
`;
  return tool(process.execPath, ['--input-type=module', '-e', script], 120_000, {
    ...process.env,
    H: host,
    P: String(port),
  });
}

/** The `check:` lines Setup's log holds, in order (RunNodeIn logs each line the check prints). */
function checkLines(log: string): string[] {
  return log
    .split(/\r?\n/)
    .map((line) => /(?:^|\s)(check: .*?)\s*$/.exec(line)?.[1])
    .filter((line): line is string => line !== undefined);
}

/** The `ports:` line ports pick printed, or null. */
function portsLine(log: string): string | null {
  return /(?:^|\s)(ports: https \d+, app \d+, postgres \d+)\s*$/m.exec(log)?.[1] ?? null;
}

/** The temp folder Setup ran the check from, as its log names it. */
function checkFolder(log: string): string | null {
  return /Running check\.ts run --data-dir "[^"]+" from (.+?)\s*$/m.exec(log)?.[1] ?? null;
}

/** Inno's temp folders (`is-….tmp`) in this account's temp folder. */
const innoTemps = () =>
  readdirSync(tmpdir())
    .filter((name) => /^is-[\w-]+\.tmp$/i.test(name))
    .sort();

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function netstatListeners() {
  const result = tool(system32('netstat.exe'), ['-a', '-n', '-o']);
  expect(result.status, result.out).toBe(0);
  return parseListeners(result.stdout);
}

function reservedRanges(): [number, number][] {
  const result = tool(system32('netsh.exe'), [
    'interface',
    'ipv4',
    'show',
    'excludedportrange',
    'protocol=tcp',
  ]);
  expect(result.status, result.out).toBe(0);
  return parseExcludedRanges(result.stdout);
}

/** A listener of this process on 127.0.0.1:`port`, standing in for another program's. */
function listenOn(port: number): Promise<Server> {
  return new Promise((done, fail) => {
    const server = createServer((socket) => socket.destroy());
    server.once('error', fail);
    server.listen({ host: '127.0.0.1', port, exclusive: true }, () => {
      done(server);
    });
  });
}

const close = (server: Server) =>
  new Promise<void>((done) => {
    server.close(() => {
      done();
    });
  });

// ---------- the runner's own PostgreSQL ----------

interface PgService {
  Name: string;
  State: string;
  StartMode: string;
  PathName: string;
}

/** The runner image's PostgreSQL service: exactly one `postgresql…` service. */
function pgService(): PgService {
  const found = JSON.parse(
    powershell(
      'ConvertTo-Json -Compress -InputObject @(Get-CimInstance -ClassName Win32_Service -Filter "Name LIKE \'postgresql%\'" | Select-Object Name, State, StartMode, PathName)',
    ),
  ) as PgService[];
  expect(found.map((each) => each.Name)).toHaveLength(1);
  return found[0] as PgService;
}

/** sc.exe's word for a CIM start mode. */
function scStart(mode: string): string {
  const words: Record<string, string> = { Disabled: 'disabled', Manual: 'demand', Auto: 'auto' };
  const word = words[mode];
  if (word === undefined) throw new Error(`no sc.exe start type for ${mode}`);
  return word;
}

/** Runs one query on the runner's PostgreSQL over 127.0.0.1:5432 as its superuser. */
function psql(service: PgService, sql: string) {
  const exe = /^"([^"]+)"/.exec(service.PathName)?.[1] ?? '';
  const bin = win32.dirname(exe.replaceAll('/', '\\'));
  const user = process.env.PGUSER ?? 'postgres';
  const result = tool(
    win32.join(bin, 'psql.exe'),
    ['-h', '127.0.0.1', '-p', '5432', '-U', user, '-d', 'postgres', '-w', '-At', '-c', sql],
    60_000,
    { ...process.env, PGCONNECT_TIMEOUT: '10' },
  );
  return {
    status: result.status,
    out: result.out,
    lines: result.stdout.split(/\r?\n/).filter((line) => line !== ''),
  };
}

/** What Setup must leave as it found it of the other Postgres. */
function pgFacts(service: PgService) {
  const ask = (sql: string) => {
    const result = psql(service, sql);
    expect(result.status, `${sql}\n${result.out}`).toBe(0);
    return result.lines;
  };
  const now = pgService();
  return {
    service: { state: now.State, startMode: now.StartMode, pathName: now.PathName },
    startedAt: ask('select pg_postmaster_start_time()'),
    conf: ask("select encode(sha256(pg_read_binary_file(current_setting('config_file'))), 'hex')"),
    hba: ask("select encode(sha256(pg_read_binary_file(current_setting('hba_file'))), 'hex')"),
    roles: ask('select rolname from pg_roles order by rolname'),
  };
}

// ---------- the scan ----------

/** The kinds a runner doesn't change on its own within a minute: any change there counts. */
const STEADY_KINDS = new Set<Entry['kind']>(['service', 'firewall-rule', 'certificate']);

/** An item at the top of Program Files or ProgramData. */
function topOfProgramFolders(entry: Entry): boolean {
  if (entry.kind !== 'folder-item') return false;
  const parent = win32.dirname(entry.id).toLowerCase();
  return parent === programFiles.toLowerCase() || parent === programData.toLowerCase();
}

/** Everything that changed in the places nothing else changes on its own, as lines. */
function steadyChanges(comparison: Comparison): string[] {
  return [
    ...comparison.leftovers.map((leftover) => `leftover ${describeLeftover(leftover)}`),
    ...comparison.added
      .filter((each) => STEADY_KINDS.has(each.kind) || topOfProgramFolders(each))
      .map((each) => `added ${each.kind} ${each.id}`),
    ...comparison.removed
      .filter((each) => STEADY_KINDS.has(each.kind) || topOfProgramFolders(each))
      .map((each) => `removed ${each.kind} ${each.id}`),
  ];
}

// ---------------------------------------------------------------------------------------------

describe('Setup.exe beside other programs on a CI runner', () => {
  // Throws outside a CI windows runner when RAMPART_SETUP_DIR is set: the file fails here,
  // before any check below has run anything.
  const setupDir = setupDirFor(process.env, process.platform);
  if (setupDir === null) {
    it.skip('needs RAMPART_SETUP_DIR on a CI windows runner', () => undefined);
    return;
  }
  const packageDir = process.env.RAMPART_PACKAGE_DIR ?? '';
  if (packageDir === '' || !existsSync(win32.join(packageDir, 'node', 'node.exe'))) {
    throw new Error(`RAMPART_PACKAGE_DIR must name the app folder (${packageDir})`);
  }
  const baselineFile = process.env.RAMPART_BASELINE ?? '';
  if (baselineFile === '' || !existsSync(baselineFile)) {
    throw new Error(`RAMPART_BASELINE must name the scan the job took first (${baselineFile})`);
  }
  const baseline = readSnapshot(readFileSync(baselineFile, 'utf8'));
  const marks = rampartMarks();
  let runs = 0;

  /** What each scenario changed on the runner, undone last first by `putBack`. */
  const undo: { what: string; run: () => Promise<void> | void }[] = [];

  async function putBack(): Promise<void> {
    const failures: string[] = [];
    for (let step = undo.pop(); step !== undefined; step = undo.pop()) {
      try {
        await step.run();
      } catch (error) {
        failures.push(`${step.what}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (failures.length > 0) throw new Error(`the runner wasn't put back: ${failures.join('; ')}`);
  }

  function logPath(name: string): string {
    runs += 1;
    mkdirSync(logDir, { recursive: true });
    return win32.join(logDir, `check-${String(runs)}-${name}`);
  }

  /** Runs Rampart-Setup-2.exe silently; its exit code and its log (kept for the artifact). */
  function runSetup(label: string) {
    const log = logPath(`${label}.log`);
    const result = tool(
      win32.join(setupDir ?? '', 'Rampart-Setup-2.exe'),
      ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', `/LOG=${log}`],
      1_200_000,
    );
    const text = existsSync(log) ? readFileSync(log, 'utf8') : '(no log)';
    return { status: result.status, error: result.error, log: text };
  }

  async function uninstall(): Promise<void> {
    const log = logPath('unins000-delete.log');
    const result = tool(
      win32.join(programDir, 'unins000.exe'),
      ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/DELETEDATA=yes', `/LOG=${log}`],
      900_000,
    );
    expect(result.status, result.out).toBe(0);
    // The uninstaller hands over to a copy of itself in the temp folder and may return first.
    await waitFor(
      () => existsSync(programDir) || regValue(uninstallKey, 'DisplayName') !== null,
      (left) => !left,
      300_000,
    );
    await waitFor(
      () => existsSync(dataDir),
      (left) => !left,
      120_000,
    );
  }

  let scans = 0;

  /** The scan now against `before`, written to the job's logs with the churn. */
  function scanAgainst(before: Snapshot, label: string): Comparison {
    const after = takeSnapshot();
    const comparison = compareSnapshots(before, after, marks);
    scans += 1;
    mkdirSync(logDir, { recursive: true });
    writeFileSync(
      win32.join(logDir, `check-scan-${String(scans)}-${label}.json`),
      `${JSON.stringify(
        {
          changed: steadyChanges(comparison),
          unread: after.problems,
          added: comparison.added,
          removed: comparison.removed,
        },
        null,
        1,
      )}\n`,
    );
    return comparison;
  }

  /** Nothing of Rampart's anywhere. */
  function expectNoRampart() {
    expect(SERVICE_IDS.map(serviceState)).toEqual(['missing', 'missing', 'missing']);
    expect(existsSync(programDir)).toBe(false);
    expect(existsSync(dataDir)).toBe(false);
    expect(regValue(uninstallKey, 'DisplayName')).toBeNull();
    expect(regValue(rampartKey, 'DataDir')).toBeNull();
  }

  beforeAll(async () => {
    // A baseline that missed a whole place would hide every change there.
    for (const kind of ENTRY_KINDS) {
      const count = baseline.entries.filter((each) => each.kind === kind).length;
      expect(
        count,
        `${kind} in the baseline; unread: ${baseline.problems.join(' | ')}`,
      ).toBeGreaterThan(0);
    }
    if (existsSync(win32.join(programDir, 'unins000.exe'))) await uninstall();
    expectNoRampart();
  }, 1_200_000);

  afterAll(async () => {
    try {
      await putBack();
    } finally {
      if (existsSync(win32.join(programDir, 'unins000.exe'))) await uninstall();
    }
    expectNoRampart();
  }, 1_200_000);

  it('the check alone changes nothing on a clean Windows', { timeout: 600_000 }, () => {
    // check.ts from a temp copy of setup\*.ts, on the app folder's own node.exe, as Setup runs
    // it, on a data folder that isn't there.
    const before = takeSnapshot();
    const copy = tempDir('check-alone');
    try {
      const setup = join(copy, 'setup');
      mkdirSync(setup);
      for (const file of readdirSync(join(root, 'installer', 'setup'))) {
        if (file.endsWith('.ts'))
          copyFileSync(join(root, 'installer', 'setup', file), join(setup, file));
      }
      const ran = tool(
        win32.join(packageDir, 'node', 'node.exe'),
        [join(setup, 'check.ts'), 'run', '--data-dir', join(copy, 'data')],
        120_000,
      );
      expect(ran.error).toBeUndefined();
      expect(ran.status, ran.out).toBe(0);
      const lines = ran.stdout.split(/\r?\n/).filter((line) => line !== '');
      expect(lines[0]).toMatch(/^check: ports https \d+, app \d+, postgres \d+$/);
      expect(lines).toContain('check: loopback TLS unchanged');
      expect(lines.at(-1)).toBe('check: changed nothing');
      expect(existsSync(join(copy, 'data'))).toBe(false);
    } finally {
      rmSync(copy, { recursive: true, force: true });
    }
    // Nothing of Rampart's, no service, rule or root, and nothing in Program Files or
    // ProgramData: no firewall rule for node.exe either, which a listen beyond loopback could
    // have made Windows add.
    expect(steadyChanges(scanAgainst(before, 'alone'))).toEqual([]);
    expectNoRampart();
  });

  it(
    'with every connection point taken, Setup stops and changes nothing',
    { timeout: 900_000 },
    async () => {
      // Another program on each of the https candidates.
      for (const port of TAKEN_HTTPS) {
        const server = await listenOn(port);
        undo.push({ what: `the listener on ${String(port)}`, run: () => close(server) });
      }
      // The runner is put back even when a check below fails, so the next scenario starts clean.
      try {
        const temps = innoTemps();
        const before = takeSnapshot();

        const setup = runSetup('no-room');
        expect(setup.error).toBeUndefined();
        // Setup stops before its welcome page, and exits 1.
        expect(setup.status, setup.log.slice(-8_000)).toBe(1);
        const lines = checkLines(setup.log);
        expect(lines, setup.log.slice(-8_000)).toEqual([
          ...TAKEN_HTTPS.map((port) => `check: skipped ${String(port)} for https: in use`),
          expect.stringMatching(
            /^check: (?:nothing listens on 5432|5432 has another program's listener: .+)$/,
          ) as string,
          'check: loopback TLS unchanged',
          'check: changed nothing',
        ]);
        // In the check's words, once from the check and once in Setup's one box.
        expect(setup.log).toContain(`rampart-setup check.ts run: ${CHECK_WORDS.noRoom}`);
        expect(setup.log).toContain(`Details: no free https port in ${TAKEN_HTTPS.join(', ')}`);
        expect(setup.log).toMatch(
          new RegExp(`message box \\(OK\\):\\s*\\r?\\n\\s*${escapeRegExp(CHECK_WORDS.noRoom)}`),
        );
        expect(setup.log.match(/message box \(/g), setup.log.slice(-4_000)).toHaveLength(1);
        expect(setup.log).not.toMatch(/Step: |Running ports\.ts|Starting the installation/);

        // It ran from Setup's own temp folder, which is gone, as is every one Inno made.
        const folder = checkFolder(setup.log);
        expect(folder, setup.log.slice(-8_000)).toMatch(/\\is-[\w-]+\.tmp$/i);
        expect(realpathSync.native(win32.dirname(folder ?? '')).toLowerCase()).toBe(
          realpathSync.native(tmpdir()).toLowerCase(),
        );
        expect(
          await waitFor(
            () => existsSync(folder ?? ''),
            (left) => !left,
            60_000,
          ),
        ).toBe(false);
        expect(await waitFor(innoTemps, (now) => now.join() === temps.join(), 60_000)).toEqual(
          temps,
        );
        // Nothing changed: nothing of Rampart's, no service, rule or root, and nothing at the top
        // of Program Files or ProgramData.
        expect(steadyChanges(scanAgainst(before, 'no-room'))).toEqual([]);
        expectNoRampart();
      } finally {
        await putBack();
      }
      for (const port of TAKEN_HTTPS) {
        expect(
          netstatListeners().filter((each) => each.port === port && each.pid === process.pid),
        ).toEqual([]);
      }
    },
  );

  /** What the other Postgres was before Setup, for the Repair to compare against too. */
  let pgBefore: ReturnType<typeof pgFacts> | null = null;
  let pg: PgService | null = null;

  it(
    'Setup installs beside another Postgres and says which ports it used',
    { timeout: 1_800_000 },
    async () => {
      // The runner's own PostgreSQL, started on 5432 the way its image says to.
      const original = pgService();
      pg = original;
      const sc = system32('sc.exe');
      undo.push({
        what: `the ${original.Name} service`,
        run: async () => {
          if (original.State !== 'Running' && pgService().State !== 'Stopped') {
            tool(sc, ['stop', original.Name]);
            await waitFor(
              () => pgService().State,
              (state) => state === 'Stopped',
              120_000,
            );
          }
          const set = tool(sc, ['config', original.Name, 'start=', scStart(original.StartMode)]);
          if (set.status !== 0) throw new Error(set.out);
          const now = pgService();
          if (now.StartMode !== original.StartMode || now.State !== original.State) {
            throw new Error(`${original.Name} is ${now.State} ${now.StartMode}`);
          }
        },
      });
      if (original.State !== 'Running') {
        const manual = tool(sc, ['config', original.Name, 'start=', 'demand']);
        expect(manual.status, manual.out).toBe(0);
        const start = tool(sc, ['start', original.Name]);
        expect(start.status, start.out).toBe(0);
      }
      const ready = await waitFor(
        () => psql(original, 'select 1'),
        (result) => result.status === 0,
        120_000,
      );
      expect(ready.status, ready.out).toBe(0);
      const postgresPids = [
        ...new Set(
          netstatListeners()
            .filter((each) => each.port === 5432)
            .map((each) => each.pid),
        ),
      ];
      expect(postgresPids).toHaveLength(1);

      // 41080-41082 reserved by Windows, only until the runner restarts.
      const netsh = system32('netsh.exe');
      const range = [
        'protocol=tcp',
        `startport=${String(RESERVED.start)}`,
        `numberofports=${String(RESERVED.count)}`,
        'store=active',
      ];
      const add = tool(netsh, ['interface', 'ipv4', 'add', 'excludedportrange', ...range]);
      expect(add.status, add.out).toBe(0);
      undo.push({
        what: `the reserved range ${String(RESERVED.start)}`,
        run: () => {
          const deleted = tool(netsh, [
            'interface',
            'ipv4',
            'delete',
            'excludedportrange',
            ...range,
          ]);
          if (deleted.status !== 0) throw new Error(deleted.out);
          if (reservedRanges().some(([start]) => start === RESERVED.start)) {
            throw new Error('the range is still reserved');
          }
        },
      });
      expect(reservedRanges()).toContainEqual([
        RESERVED.start,
        RESERVED.start + RESERVED.count - 1,
      ]);
      // And 443 taken.
      const https = await listenOn(443);
      undo.push({ what: 'the listener on 443', run: () => close(https) });

      pgBefore = pgFacts(original);
      expect(pgBefore.roles.filter((role) => /^rampart/i.test(role))).toEqual([]);

      const setup = runSetup('beside-postgres');
      expect(setup.error).toBeUndefined();
      expect(setup.status, setup.log.slice(-8_000)).toBe(0);
      const ports = `https ${String(BESIDE.https)}, app ${String(BESIDE.app)}, postgres ${String(BESIDE.postgres)}`;
      expect(checkLines(setup.log), setup.log.slice(-8_000)).toEqual([
        `check: ports ${ports}`,
        'check: skipped 443 for https: in use',
        ...[0, 1, 2].map(
          (at) => `check: skipped ${String(RESERVED.start + at)} for app: reserved by Windows`,
        ),
        `check: 5432 has another program's listener: postgres.exe (pid ${String(postgresPids[0])}); Setup leaves it alone`,
        'check: loopback TLS unchanged',
        'check: changed nothing',
      ]);
      expect(portsLine(setup.log)).toBe(`ports: ${ports}`);
      // The check ran before anything changed: before the first step, and ports pick after it.
      expect(setup.log.indexOf('check: changed nothing')).toBeLessThan(
        setup.log.indexOf('Step: vcredist'),
      );
      expect(installRecord().ports).toEqual(BESIDE);

      const states = await waitFor(
        () => SERVICE_IDS.map(serviceState),
        (value) => value.every((state) => state === 'running'),
        180_000,
      );
      expect(states).toEqual(['running', 'running', 'running']);
      expect(await waitFor(appHealth, (status) => status === 200, 180_000)).toBe(200);
      const answer = httpsHealth(installRecord().serverNames[0] ?? '', BESIDE.https);
      expect(answer.status, answer.out).toBe(0);
      expect(answer.stdout).toBe('200');

      // The other Postgres as Setup found it: never restarted, its settings and logins
      // untouched, and its service as it was.
      const after = pgFacts(original);
      expect(after).toEqual(pgBefore);
      expect(after.roles.filter((role) => /^rampart/i.test(role))).toEqual([]);
    },
  );

  it("a Repair's check counts Rampart's own ports as its own", { timeout: 1_800_000 }, async () => {
    expect(pg, 'the install beside another Postgres ran first').not.toBeNull();
    // Rampart runs, on its recorded ports, while the check looks: they are its own.
    expect(SERVICE_IDS.map(serviceState)).toEqual(['running', 'running', 'running']);
    const listening = new Set(netstatListeners().map((each) => each.port));
    for (const port of Object.values(BESIDE)) expect(listening.has(port), String(port)).toBe(true);

    const setup = runSetup('repair');
    expect(setup.error).toBeUndefined();
    expect(setup.status, setup.log.slice(-8_000)).toBe(0);
    expect(setup.log).toContain('this Setup repairs it');
    const ports = `https ${String(BESIDE.https)}, app ${String(BESIDE.app)}, postgres ${String(BESIDE.postgres)}`;
    expect(checkLines(setup.log), setup.log.slice(-8_000)).toEqual([
      `check: ports ${ports}`,
      expect.stringMatching(
        /^check: 5432 has another program's listener: postgres\.exe /,
      ) as string,
      'check: loopback TLS unchanged',
      'check: changed nothing',
    ]);
    // It ran before Setup stopped Rampart for the Repair, and the Repair went on.
    expect(setup.log.indexOf('check: changed nothing')).toBeLessThan(
      setup.log.indexOf('Stopping RampartCaddy'),
    );
    expect(portsLine(setup.log)).toBe(`ports: ${ports}`);
    expect(installRecord().ports).toEqual(BESIDE);
    expect(
      await waitFor(
        () => SERVICE_IDS.map(serviceState),
        (value) => value.every((state) => state === 'running'),
        180_000,
      ),
    ).toEqual(['running', 'running', 'running']);
    expect(await waitFor(appHealth, (status) => status === 200, 180_000)).toBe(200);
    // The other Postgres still as it was before either Setup.
    expect(pgFacts(pg as PgService)).toEqual(pgBefore);

    // The runner back as it was: the listener closed, the range deleted, the service stopped
    // and its start type restored.
    await putBack();
    expect(reservedRanges().some(([start]) => start === RESERVED.start)).toBe(false);
    const service = pgService();
    expect([service.State, service.StartMode]).toEqual([
      (pg as PgService).State,
      (pg as PgService).StartMode,
    ]);
  });
});
