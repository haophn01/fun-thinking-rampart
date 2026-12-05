// Updates of an installed Rampart, as a shop gets them (sprint backup-update, N4): Setup.exe for
// real, version 1 updated to version 2. A version 2 that fails after migrate puts version 1 and
// its data back; an update stopped halfway is put back by the next Setup before anything else;
// and a good one backs up first, updates, and keeps the previous version beside it.
//
// It installs Windows services, a Windows task that runs as SYSTEM, a firewall rule and a root,
// so it runs only on a CI windows runner (pod-ci.yml's backup-update job, before
// installer-backup.test.ts): CI=true and RUNNER_OS=Windows with RAMPART_SETUP_DIR set to the
// folder of Setup.exe files. With RAMPART_SETUP_DIR set anywhere else it fails before anything
// runs. Backups go to the runner's D:\rampart-backups (the data folder is on C:).
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join, win32 } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { readBackupHeader } from '../../apps/api/ops/backup/index.ts';
import { base32Decode } from '../../apps/api/src/auth/mfa/base32.ts';
import { totpAt } from '../../apps/api/src/auth/mfa/totp.ts';
import { sessionResponseSchema } from '../../apps/api/src/contract/auth.ts';
import { CSRF_HEADER } from '../../apps/api/src/contract/common.ts';
import { FILE_NAME_HEADER } from '../../apps/api/src/contract/files.ts';
import { mfaEnrollmentResponseSchema } from '../../apps/api/src/contract/mfa.ts';
import {
  backupsResponseSchema,
  recoverySheetCreatedSchema,
  statusResponseSchema,
  updateResultFileSchema,
} from '../../apps/api/src/contract/ops.ts';
import { checkKeyFileLocked } from '../../apps/api/src/security/key-acl.ts';
import {
  ADMINISTRATORS,
  aclProblems,
  currentSid,
  parseDacl,
  readSddl,
  runTool as runAclTool,
  virtualAccountSid,
} from '../../installer/setup/data-folder.ts';
import { COPY_DATABASE, resultFilePath, updateFilePath } from '../../installer/setup/update.ts';

const REFUSAL = 'refusing to run the update checks outside CI';
const root = join(import.meta.dirname, '..', '..');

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

describe('the update checks guard', () => {
  it('refuses to install anywhere but a CI windows runner', () => {
    const ci = { CI: 'true', RUNNER_OS: 'Windows' };
    expect(setupDirFor({}, 'win32')).toBeNull();
    expect(setupDirFor({ ...ci, RAMPART_SETUP_DIR: 'C:\\s' }, 'win32')).toBe('C:\\s');
    for (const [env, platform] of [
      [{ RAMPART_SETUP_DIR: 'C:\\s' }, 'win32'],
      [{ RAMPART_SETUP_DIR: 'C:\\s', CI: 'true' }, 'win32'],
      [{ RAMPART_SETUP_DIR: 'C:\\s', ...ci }, 'linux'],
    ] as const) {
      expect(() => setupDirFor(env, platform), JSON.stringify(env)).toThrow(REFUSAL);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// The installed Rampart, as an administrator on the runner sees it.

const system32 = (tool: string) =>
  win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', tool);
const programDir = win32.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Rampart');
const previousDir = win32.join(win32.dirname(programDir), 'Rampart-previous');
const dataDir = win32.join(process.env.ProgramData ?? 'C:\\ProgramData', 'Rampart');
const installFile = win32.join(dataDir, 'config', 'install.json');
const uninstallKey =
  'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\{0EF8D47F-2113-40E7-B2A4-0D0F1CD968CF}_is1';
const PLACE = 'D:\\rampart-backups';
const SERVICE_IDS = ['RampartPostgres', 'Rampart', 'RampartCaddy'] as const;
const logDir = join(root, 'test-results', 'backup-update');

function tool(file: string, args: string[], timeout = 60_000, input?: string) {
  const result = spawnSync(file, args, {
    encoding: 'utf8',
    timeout,
    windowsHide: true,
    ...(input === undefined ? {} : { input }),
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

interface Installed {
  version: string;
  ports: { https: number; app: number; postgres: number };
}

const installRecord = () => JSON.parse(readFileSync(installFile, 'utf8')) as Installed;

/** A query as Postgres's superuser, through the folder's psql: its rows, unaligned. */
function psql(sql: string): string {
  const password = readFileSync(
    win32.join(dataDir, 'key', 'setup', 'database-admin-password'),
    'utf8',
  ).trim();
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !/^PG|^DATABASE_URL$/i.test(name)),
  );
  const result = spawnSync(
    win32.join(programDir, 'pgsql', 'bin', 'psql.exe'),
    [
      '-X',
      '-w',
      '-A',
      '-t',
      '-h',
      '127.0.0.1',
      '-p',
      String(installRecord().ports.postgres),
    ].concat(['-U', 'postgres', '-d', 'rampart', '-v', 'ON_ERROR_STOP=1', '-c', sql]),
    { env: { ...env, PGPASSWORD: password }, encoding: 'utf8', timeout: 60_000, windowsHide: true },
  );
  expect(result.status, `${result.stdout}${result.stderr}`).toBe(0);
  return result.stdout.trim();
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

async function appHealth(): Promise<number> {
  try {
    const port = installRecord().ports.app;
    const response = await fetch(`http://127.0.0.1:${String(port)}/api/health`, {
      signal: AbortSignal.timeout(10_000),
    });
    return response.status;
  } catch {
    return 0;
  }
}

/** The services' own logs, for a failure's message. */
function serviceLogs(): string {
  const lines: string[] = [];
  for (const id of SERVICE_IDS) {
    const dir = win32.join(dataDir, 'logs', id);
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) {
      try {
        lines.push(`--- ${id}\\${name}`, readFileSync(win32.join(dir, name), 'utf8').slice(-3_000));
      } catch (error) {
        lines.push(`--- ${id}\\${name}: ${String(error)}`);
      }
    }
  }
  return lines.join('\n');
}

async function expectServing(): Promise<void> {
  const states = await waitFor(
    () => SERVICE_IDS.map(serviceState),
    (value) => value.every((state) => state === 'running'),
    180_000,
  );
  expect(states, serviceLogs()).toEqual(['running', 'running', 'running']);
  expect(await waitFor(appHealth, (status) => status === 200, 180_000), serviceLogs()).toBe(200);
}

let runs = 0;

/** Runs a Setup.exe silently; its exit code and its log (kept for the job's artifact). */
function runSetup(setupDir: string, name: string) {
  runs += 1;
  mkdirSync(logDir, { recursive: true });
  const log = win32.join(logDir, `update-${String(runs)}-${name}.log`);
  const result = tool(
    win32.join(setupDir, `${name}.exe`),
    ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', `/LOG=${log}`],
    1_200_000,
  );
  const text = existsSync(log) ? readFileSync(log, 'utf8') : '(no log)';
  return { status: result.status, error: result.error, log: text };
}

/** Uninstalls silently, with or without "Also delete my data"; its log. */
async function uninstall(deleteData: boolean): Promise<string> {
  runs += 1;
  mkdirSync(logDir, { recursive: true });
  const log = win32.join(logDir, `update-${String(runs)}-uninstall.log`);
  const result = tool(
    win32.join(programDir, 'unins000.exe'),
    [
      '/VERYSILENT',
      '/SUPPRESSMSGBOXES',
      '/NORESTART',
      ...(deleteData ? ['/DELETEDATA=yes'] : []),
      `/LOG=${log}`,
    ],
    900_000,
  );
  expect(result.status, result.out).toBe(0);
  // The uninstaller hands over to a copy of itself in the temp folder and may return first.
  await waitFor(
    () => existsSync(programDir) || regValue(uninstallKey, 'DisplayName') !== null,
    (left) => !left,
    300_000,
  );
  return existsSync(log) ? readFileSync(log, 'utf8') : '(no log)';
}

/** Rampart from nothing: anything installed is removed with its data, then Setup runs. */
async function freshInstall(setupDir: string, name: string): Promise<void> {
  if (existsSync(win32.join(programDir, 'unins000.exe'))) await uninstall(true);
  expect(existsSync(dataDir), 'the data folder an uninstall deleted').toBe(false);
  const setup = runSetup(setupDir, name);
  expect(setup.error).toBeUndefined();
  expect(setup.status, `${setup.log.slice(-8_000)}\n${serviceLogs()}`).toBe(0);
  await expectServing();
}

// ---------------------------------------------------------------------------------------------
// The master key file's lock, as installer-setup.test.ts reads it after install and Repair.

/**
 * `checkKeyFileLocked`'s tools as NT SERVICE\Rampart runs them: whoami answers as that account,
 * and icacls reads the file for real.
 */
const asRampart = {
  run: (file: string, args: readonly string[]) => {
    if (file.toLowerCase().endsWith('whoami.exe')) {
      return { status: 0, stdout: `"nt service\\rampart","${virtualAccountSid('Rampart')}"\r\n` };
    }
    const ran = spawnSync(file, [...args], { shell: false, windowsHide: true, timeout: 30_000 });
    return { status: ran.status, stdout: ran.stdout.toString('latin1'), error: ran.error };
  },
};

/**
 * What makes the master key file's DACL other than exactly the Rampart service's account and
 * Administrators, each with full control on the file alone, protected, with nothing inherited,
 * denied or granted to anyone else. Empty when it is.
 */
function keyAclProblems(file: string): string[] {
  const dacl = parseDacl(readSddl(file, runAclTool), currentSid(runAclTool));
  if (dacl === null) return [`${file} has no DACL icacls could read`];
  return aclProblems(dacl, [
    { sid: virtualAccountSid('Rampart'), rights: 'F', inherit: false },
    { sid: ADMINISTRATORS, rights: 'F', inherit: false },
  ]);
}

// ---------------------------------------------------------------------------------------------
// The api, on loopback, as a browser behind Caddy uses it.

interface Answered {
  status: number;
  text: string;
  json: unknown;
}

function loopbackApi() {
  const base = `http://127.0.0.1:${String(installRecord().ports.app)}`;
  const cookies = new Map<string, string>();
  let csrf = '';
  return async (
    method: 'GET' | 'POST' | 'PUT',
    path: string,
    body?: unknown,
    file?: { name: string; bytes: Buffer },
  ): Promise<Answered> => {
    const headers: Record<string, string> = {};
    if (cookies.size > 0) {
      headers.cookie = [...cookies].map(([name, value]) => `${name}=${value}`).join('; ');
    }
    if (method !== 'GET' && csrf !== '') headers[CSRF_HEADER] = csrf;
    let payload: string | Blob | undefined;
    if (file !== undefined) {
      headers['content-type'] = 'application/octet-stream';
      headers[FILE_NAME_HEADER] = encodeURIComponent(file.name);
      payload = new Blob([new Uint8Array(file.bytes)]);
    } else if (body !== undefined) {
      headers['content-type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const response = await fetch(`${base}${path}`, {
      method,
      headers,
      ...(payload === undefined ? {} : { body: payload }),
      signal: AbortSignal.timeout(300_000),
    });
    for (const line of response.headers.getSetCookie()) {
      const pair = line.split(';')[0] ?? '';
      const at = pair.indexOf('=');
      if (at > 0) cookies.set(pair.slice(0, at).trim(), pair.slice(at + 1).trim());
    }
    const text = await response.text();
    let json: unknown;
    try {
      json = text === '' ? null : JSON.parse(text);
    } catch {
      json = null;
    }
    const token = sessionResponseSchema.safeParse(json);
    if (token.success && token.data.csrfToken !== null) csrf = token.data.csrfToken;
    return { status: response.status, text, json };
  };
}

type Api = ReturnType<typeof loopbackApi>;

interface Admin {
  email: string;
  password: string;
  secret: Buffer;
  lastStep: number;
}

/** A two-step code from a time step none has used yet (a used one is refused). */
async function freshCode(admin: Admin): Promise<string> {
  while (Math.floor(Date.now() / 30_000) <= admin.lastStep) {
    await new Promise((done) => setTimeout(done, 1_000));
  }
  admin.lastStep = Math.floor(Date.now() / 30_000);
  return totpAt(admin.secret, new Date());
}

/** The first admin, with two-step sign-in, through the api. */
async function firstAdmin(api: Api): Promise<Admin> {
  const admin: Admin = {
    email: 'backup-check@example.com',
    password: `Backup-${randomBytes(12).toString('hex')}`,
    secret: Buffer.alloc(0),
    lastStep: 0,
  };
  const setup = await api('POST', '/api/setup', {
    email: admin.email,
    displayName: 'Backup check',
    password: admin.password,
  });
  expect(setup.status, setup.text).toBe(201);
  const enroll = await api('POST', '/api/session/mfa/enroll');
  expect(enroll.status, enroll.text).toBe(200);
  admin.secret = base32Decode(mfaEnrollmentResponseSchema.parse(enroll.json).secret);
  const confirm = await api('POST', '/api/session/mfa/enroll/confirm', {
    code: await freshCode(admin),
  });
  expect(confirm.status, confirm.text).toBe(200);
  return admin;
}

/** A new session for `admin`: the password, then a two-step code. */
async function signIn(admin: Admin): Promise<Api> {
  const api = loopbackApi();
  const session = await api('POST', '/api/session', {
    email: admin.email,
    password: admin.password,
  });
  expect(session.status, session.text).toBe(200);
  const verified = await api('POST', '/api/session/mfa/verify', { code: await freshCode(admin) });
  expect(verified.status, verified.text).toBe(200);
  return api;
}

/** A new Recovery Sheet, confirmed with its two words: the sheet's id and its six words. */
async function newSheet(api: Api): Promise<{ sheetId: string; words: string[] }> {
  const created = await api('POST', '/api/ops/recovery-sheet');
  expect(created.status, created.text).toBe(201);
  const sheet = recoverySheetCreatedSchema.parse(created.json);
  const [a, b] = sheet.confirm;
  const confirmed = await api('POST', '/api/ops/recovery-sheet/confirm', {
    sheetId: sheet.sheetId,
    words: { [String(a)]: sheet.words[a - 1], [String(b)]: sheet.words[b - 1] },
  });
  expect(confirmed.status, confirmed.text).toBe(200);
  return { sheetId: sheet.sheetId, words: sheet.words };
}

/** The wizard's last four steps through the api: the place on D:, the sheet, the helper, trust. */
async function finishWizard(api: Api): Promise<{ sheetId: string; words: string[] }> {
  const place = await api('PUT', '/api/ops/backups/place', { kind: 'folder', path: PLACE });
  expect(place.status, place.text).toBe(200);
  const sheet = await newSheet(api);
  for (const step of ['helper', 'trust']) {
    const marked = await api('POST', `/api/ops/wizard/steps/${step}`);
    expect(marked.status, marked.text).toBe(200);
  }
  const finished = await api('POST', '/api/ops/wizard/finish');
  expect(finished.status, finished.text).toBe(200);
  return sheet;
}

// ---------------------------------------------------------------------------------------------
// The backup place, and the installed engine.

const backupsIn = () =>
  existsSync(PLACE)
    ? readdirSync(PLACE).filter((name) => /^Rampart-backup-.*\.rampart$/.test(name))
    : [];

/** The first backup in the place that `seen` didn't hold, once it is there. */
async function newBackup(seen: readonly string[]): Promise<string> {
  const made = await waitFor(
    () => backupsIn().filter((name) => !seen.includes(name)),
    (names) => names.length > 0,
    600_000,
  );
  expect(made, `no new backup in ${PLACE}\n${engineLog()}`).not.toEqual([]);
  return made.sort().at(-1) ?? '';
}

function engineLog(): string {
  const log = win32.join(dataDir, 'backup', 'engine.log');
  return existsSync(log) ? readFileSync(log, 'utf8').slice(-4_000) : '(no engine log)';
}

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

/** Every stored file in the data folder, by SHA-256 of its bytes. */
function storedFiles(): string[] {
  const dir = win32.join(dataDir, 'files');
  if (!existsSync(dir)) return [];
  const found: string[] = [];
  for (const sub of readdirSync(dir)) {
    const folder = win32.join(dir, sub);
    if (!statSync(folder).isDirectory()) continue;
    for (const name of readdirSync(folder))
      found.push(sha256(readFileSync(win32.join(folder, name))));
  }
  return found.sort();
}

/**
 * What a restore must bring back: rows, the audit chain's head, and the stored files. Back up now
 * writes its "Backup started" event while the copy is made, so the copy may hold it or not: the
 * chain is counted up to the last event before any trailing one.
 */
function snapshot() {
  const last = `(select max(id) from audit_event where action <> 'ops.backup_started')`;
  return {
    rows: psql(
      `select (select count(*) from "user") || ' ' || (select count(*) from evidence_item) || ' ' || (select count(*) from evidence_version) || ' ' || (select count(*) from audit_event where id <= ${last}) || ' ' || (select count(*) from ops_settings)`,
    ),
    head: psql(`select hash from audit_event where id = ${last}`),
    sentinel: psql("select value from ops_settings where key = 'n4-sentinel'"),
    files: storedFiles(),
  };
}

interface UpdateRecord {
  from: string;
  to: string;
  state: string;
  previousDir: string | null;
  dbCopy: string | null;
  backup: string | null;
}

const updateRecord = () =>
  JSON.parse(readFileSync(updateFilePath(dataDir), 'utf8')) as UpdateRecord;
const updateResult = () =>
  updateResultFileSchema.parse(JSON.parse(readFileSync(resultFilePath(dataDir), 'utf8')));
const copyLeft = () => psql(`select count(*) from pg_database where datname = '${COPY_DATABASE}'`);

/** The Updates tile, as a signed-in admin reads it. */
async function updatesTile(admin: Admin) {
  const api = await signIn(admin);
  const status = await api('GET', '/api/ops/status?fresh=true');
  expect(status.status, status.text).toBe(200);
  const tile = statusResponseSchema
    .parse(status.json)
    .checks.find((check) => check.id === 'updates');
  return tile ?? { state: 'missing', line: status.text };
}

/** Waits until no backup job runs: an update's own backup would find the engine busy. */
async function backupsIdle(admin: Admin): Promise<void> {
  const api = await signIn(admin);
  const running = await waitFor(
    async () => {
      const answer = backupsResponseSchema.parse((await api('GET', '/api/ops/backups')).json);
      return answer.available ? answer.running : null;
    },
    (value) => value === null,
    900_000,
  );
  expect(running, engineLog()).toBeNull();
}

describe('updates on a CI runner', () => {
  // Throws outside a CI windows runner when RAMPART_SETUP_DIR is set: the file fails here.
  const setupDir = setupDirFor(process.env, process.platform);
  if (setupDir === null) {
    it.skip('needs RAMPART_SETUP_DIR on a CI windows runner', () => undefined);
    return;
  }
  const V1 = 'Rampart-Setup-1';
  const V2 = 'Rampart-Setup-2';
  const V2_FAILS = 'Rampart-Setup-2-fail-rampart';
  let signedIn: Admin | null = null;
  const admin = (): Admin => {
    if (signedIn === null) throw new Error('Rampart 1 was not set up');
    return signedIn;
  };

  // Rampart 1 from nothing, its first admin and its backups set up through the api, a row only
  // these checks write, and its first backup made.
  beforeAll(async () => {
    await freshInstall(setupDir, V1);
    rmSync(PLACE, { recursive: true, force: true });
    const api = loopbackApi();
    signedIn = await firstAdmin(api);
    psql(
      `insert into ops_settings (key, value, updated_at) values ('n4-sentinel', '"update"', '2026-01-01T00:00:00.000Z')`,
    );
    await finishWizard(api);
    await newBackup([]);
    await backupsIdle(admin());
  }, 1_800_000);

  it(
    'a failed update puts the previous version and its data back',
    { timeout: 3_600_000 },
    async () => {
      const before = snapshot();
      expect(before.sentinel).toBe('"update"');
      const seen = backupsIn();
      const setup = runSetup(setupDir, V2_FAILS);
      const log = `${setup.log.slice(-8_000)}\n${serviceLogs()}`;
      // Setup's own failure exit, after Inno undid its file changes.
      expect(setup.status, log).toBe(5);
      expect(setup.log).toContain('Rampart 1 is installed: this Setup updates it to 2');
      expect(setup.log).toContain('Rolling back changes.');
      expect(setup.log).toContain('Putting the version of Rampart from before the update back');
      await expectServing();

      // Version 1 again, with the same rows and audit chain, and no copy left behind.
      expect(snapshot()).toEqual(before);
      expect(installRecord().version).toBe('1');
      expect(regValue(uninstallKey, 'DisplayVersion')).toBe('1');
      expect(copyLeft()).toBe('0');
      expect(updateRecord()).toMatchObject({ from: '1', to: '2', state: 'rolled-back' });
      const result = updateResult();
      expect(result).toMatchObject({ outcome: 'rolled-back', from: '1', to: '2' });
      // The backup made before it, in the place.
      expect(result.backup).not.toBeNull();
      expect(seen).not.toContain(result.backup);
      expect(backupsIn()).toContain(result.backup);

      // The Updates tile says so, until it is dismissed.
      const tile = await updatesTile(admin());
      expect(tile.state, tile.line).toBe('nogo');
      expect(tile.line).toBe('The update to 2 didn’t work, so Rampart went back to 1');
    },
  );

  it("Setup finishes an interrupted update's rollback first", { timeout: 3_600_000 }, async () => {
    await backupsIdle(admin());
    const before = snapshot();
    // An update stopped halfway: version 1's own prepare step, run as Setup runs it, and then
    // nothing (as if the PC lost power before the new files went in).
    const prepared = tool(
      win32.join(programDir, 'node', 'node.exe'),
      [
        win32.join(programDir, 'setup', 'update.ts'),
        'prepare',
        '--to',
        '2',
        '--data-dir',
        dataDir,
        '--app-dir',
        programDir,
      ],
      1_800_000,
    );
    expect(prepared.status, prepared.out.slice(-4_000)).toBe(0);
    expect(updateRecord()).toMatchObject({ from: '1', to: '2', state: 'prepared' });
    expect(updateRecord().previousDir?.toLowerCase()).toBe(previousDir.toLowerCase());
    expect(SERVICE_IDS.map(serviceState)).toEqual(['stopped', 'stopped', 'stopped']);

    // The next Setup (version 1's again, a Repair) puts the update back before its own steps.
    const setup = runSetup(setupDir, V1);
    expect(setup.status, `${setup.log.slice(-8_000)}\n${serviceLogs()}`).toBe(0);
    const unfinished = setup.log.indexOf('An earlier update of Rampart did not finish');
    const putBack = setup.log.indexOf(
      `Putting the version of Rampart from before the update back, from ${previousDir}`,
    );
    const firstStep = setup.log.indexOf('Step: ');
    expect(unfinished, setup.log.slice(-8_000)).toBeGreaterThan(-1);
    expect(putBack).toBeGreaterThan(unfinished);
    expect(firstStep).toBeGreaterThan(putBack);
    await expectServing();
    expect(updateRecord().state).toBe('rolled-back');
    expect(updateResult()).toMatchObject({ outcome: 'rolled-back', from: '1', to: '2' });
    expect(snapshot()).toEqual(before);
    expect(installRecord().version).toBe('1');
    expect(copyLeft()).toBe('0');
  });

  it(
    'a newer Setup backs up, updates and keeps the previous version',
    { timeout: 3_600_000 },
    async () => {
      await backupsIdle(admin());
      const before = snapshot();
      const seen = backupsIn();
      const setup = runSetup(setupDir, V2);
      expect(setup.status, `${setup.log.slice(-8_000)}\n${serviceLogs()}`).toBe(0);
      expect(setup.log).toContain('Rampart 1 is installed: this Setup updates it to 2');
      expect(setup.log).toContain('Step: finish');
      await expectServing();

      // Version 2, with every row and the audit chain as they were, and the copy dropped.
      expect(installRecord().version).toBe('2');
      expect(regValue(uninstallKey, 'DisplayVersion')).toBe('2');
      expect(snapshot()).toEqual(before);
      expect(copyLeft()).toBe('0');
      expect(updateRecord()).toMatchObject({ from: '1', to: '2', state: 'done' });

      // The backup it made first, in the place, marked as an update's.
      const result = updateResult();
      expect(result).toMatchObject({ outcome: 'updated', from: '1', to: '2', reason: null });
      const made = result.backup ?? '(none)';
      expect(seen).not.toContain(made);
      expect(backupsIn()).toContain(made);
      expect((await readBackupHeader(win32.join(PLACE, made))).header.fixed.kind).toBe('update');

      // Version 1's program folder, kept beside it until the next update.
      for (const kept of ['setup\\update.ts', 'node\\node.exe', 'app\\api\\dist\\server.js']) {
        expect(existsSync(win32.join(previousDir, kept)), kept).toBe(true);
      }
      const tile = await updatesTile(admin());
      expect(tile.state, tile.line).not.toBe('nogo');
    },
  );

  it('the key file stays locked after an update', { timeout: 600_000 }, async () => {
    // After the update above: version 2 serving on version 1's data folder.
    await expectServing();
    expect(installRecord().version).toBe('2');
    const key = win32.join(dataDir, 'key', 'rampart-secret.key');
    expect(keyAclProblems(key)).toEqual([]);
    expect(checkKeyFileLocked(key, asRampart)).toEqual({ ok: true });
    // RED PROBE (one CI round only): Rampart's account alone.
    const probeDacl = parseDacl(readSddl(key, runAclTool), currentSid(runAclTool));
    const rampartAlone = [
      { sid: virtualAccountSid('Rampart'), rights: 'F' as const, inherit: false },
    ];
    expect
      .soft(probeDacl === null ? ['no DACL'] : aclProblems(probeDacl, rampartAlone), 'probe: alone')
      .toEqual([]);
  });
});
