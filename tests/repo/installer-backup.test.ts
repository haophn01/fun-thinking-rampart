// Backups and restores of an installed Rampart, as a shop gets them (sprint backup-update, N4):
// Setup.exe for real, the wizard's backup steps through the api, the installed engine, an
// uninstall that deletes the data, and the restore task bringing a backup back onto a fresh
// install, with the Recovery Sheet's words and with the backup password.
//
// It installs Windows services, a Windows task that runs as SYSTEM, a firewall rule and a root,
// so it runs only on a CI windows runner (pod-ci.yml's backup-update job, after
// installer-update.test.ts): CI=true and RUNNER_OS=Windows with RAMPART_SETUP_DIR set to the
// folder of Setup.exe files. With RAMPART_SETUP_DIR set anywhere else it fails before anything
// runs. The backup place is the runner's D:\rampart-backups (the data folder is on C:).
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join, relative, win32 } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  openBackup,
  readBackupHeader,
  type BackupUnlock,
} from '../../apps/api/ops/backup/index.ts';
import { base32Decode } from '../../apps/api/src/auth/mfa/base32.ts';
import { totpAt } from '../../apps/api/src/auth/mfa/totp.ts';
import { auditVerifyResponseSchema } from '../../apps/api/src/contract/audit.ts';
import { sessionResponseSchema } from '../../apps/api/src/contract/auth.ts';
import { CSRF_HEADER, SESSION_COOKIE } from '../../apps/api/src/contract/common.ts';
import { evidenceItemResponseSchema } from '../../apps/api/src/contract/evidence.ts';
import { FILE_NAME_HEADER } from '../../apps/api/src/contract/files.ts';
import { mfaEnrollmentResponseSchema } from '../../apps/api/src/contract/mfa.ts';
import {
  RESTORE_STATES,
  engineResultLineSchema,
  recoverySheetCreatedSchema,
  recoverySheetStateSchema,
  restoreResultFileSchema,
  restoreStateResponseSchema,
  setupRestoreResponseSchema,
  statusResponseSchema,
} from '../../apps/api/src/contract/ops.ts';
import { formatBackupPassword } from '../../apps/api/ops/backup/sheet.ts';
import { checkKeyFileLocked } from '../../apps/api/src/security/key-acl.ts';
import {
  parseDacl,
  readSddl,
  runTool as runAclTool,
  virtualAccountSid,
} from '../../installer/setup/data-folder.ts';
import {
  ADMIN_PASSWORD_FILE,
  APP_PASSWORD_FILE,
  BACKUP_DATABASE_PASSWORD_FILE,
  BACKUP_PASSWORD_FILE,
  OWNER_PASSWORD_FILE,
} from '../../installer/setup/database.ts';
import {
  JOURNAL_FOLDER,
  JOURNAL_FILE,
  JOURNAL_STEPS,
  LOG_FILE,
  RECOVERY_SENTENCES,
  type JournalStep,
  type RestoreDeps,
} from '../../installer/setup/restore.ts';
import { TASK_NAME } from '../../installer/setup/tasks.ts';
import { CUT_EXIT, cutDeps, cutRefusal, parseCut } from './helpers/restore-cut.ts';

const REFUSAL = 'refusing to run the backup checks outside CI';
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

/**
 * The restore states that end a restore: every state but the three a restore passes through, so
 * an outcome the contract adds (as `not-put-back` was) ends the wait rather than running it out.
 */
const RESTORE_ENDED: readonly string[] = RESTORE_STATES.filter(
  (state) => !['idle', 'staging', 'applying'].includes(state),
);

// ---------------------------------------------------------------------------------------------
// The secrets this run held, and the log scan that looks for them.

interface RunSecrets {
  /** Every database role's password from `key\` and `key\setup\`. */
  databasePasswords: Set<string>;
  /** The master key, as the key file's 64 hex characters. */
  masterKeys: Set<string>;
  backupPasswords: Set<string>;
  /** Each Recovery Sheet's six words, in order. */
  sheets: string[][];
  /** Every session cookie Rampart gave this run. */
  sessionTokens: Set<string>;
}

const emptySecrets = (): RunSecrets => ({
  databasePasswords: new Set(),
  masterKeys: new Set(),
  backupPasswords: new Set(),
  sheets: [],
  sessionTokens: new Set(),
});

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** How a value can sit in a line: as it is, inside a JSON string, and percent-encoded. */
const writtenForms = (value: string): string[] =>
  [value, encodeURIComponent(value)].flatMap((form) => [form, JSON.stringify(form).slice(1, -1)]);

/**
 * Keys whose values are Rampart's own fixed words (a backup's kind, a journal step, a log level).
 * The EFF list holds some of those words ("daily", "starting", "error"), so a sheet word there is
 * Rampart's word, not the sheet's; under any other key, or in a list, it is the sheet's.
 */
const OWN_WORD_KEYS = new Set([
  'level',
  'msg',
  'kind',
  'step',
  'state',
  'outcome',
  'command',
  'status',
  'action',
  'method',
  'code',
  'taskCode',
  'engineCode',
  'type',
  'name',
  'reason',
  'mode',
  'check',
  'answer',
]);

/** Whether `word` is a JSON string value in `text` (an escaped JSON string's too). */
function wordAsJsonValue(text: string, word: string): boolean {
  const quote = '\\\\?"';
  const value = new RegExp(
    `(?:${quote}([^"\\\\]*)${quote}\\s*:\\s*)?${quote}${escapeRegExp(word)}${quote}(?!\\s*:)`,
    'g',
  );
  for (const match of text.matchAll(value)) {
    if (!OWN_WORD_KEYS.has(match[1] ?? '')) return true;
  }
  return false;
}

/** What kinds of this run's secrets `text` holds, by name only: never the value. */
function secretsIn(text: string, run: RunSecrets): string[] {
  const found = new Set<string>();
  const holds = (value: string) => writtenForms(value).some((form) => text.includes(form));
  for (const password of run.databasePasswords) {
    if (holds(password)) found.add('a database password');
  }
  for (const key of run.masterKeys) {
    if (holds(key.toLowerCase()) || holds(key.toUpperCase())) found.add('the master key');
  }
  for (const password of run.backupPasswords) {
    if (holds(password) || holds(formatBackupPassword(password))) {
      found.add('the backup password');
    }
  }
  for (const words of run.sheets) {
    const inOrder = new RegExp(words.map(escapeRegExp).join('[^A-Za-z]{1,12}'), 'i');
    if (inOrder.test(text)) found.add('the Recovery Sheet words in order');
    if (words.some((word) => wordAsJsonValue(text, word))) {
      found.add('a Recovery Sheet word as a JSON value');
    }
  }
  for (const token of run.sessionTokens) if (holds(token)) found.add('a session token');
  return [...found];
}

describe('the backup checks guard', () => {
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

  it('waits for every way a restore ends', () => {
    // A restore the task couldn't put back ends the wait too, rather than running out its time.
    expect(RESTORE_ENDED).toEqual(['restored', 'rolled-back', 'not-put-back', 'refused', 'failed']);
  });

  it('the log scan finds a secret however a line writes it', () => {
    // Made-up values: none was ever a real secret.
    const database = 'Db7Kq2Xw9Lp4Rt6Vn3Mz8Hs5Jc1Fg0Ab7Kq2Xw9Lp4Rt6Vn3'; // gitleaks:allow
    const backup = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // gitleaks:allow
    const grouped = '0123-4567-89AB-CDEF-GHJK-MNPQ-RSTV-WXYZ'; // gitleaks:allow
    const token = 's.Qm9vL2Jhcj1iYXo+cXV4fQ'; // gitleaks:allow
    const words = ['abacus', 'yo-yo', 'daily', 'zebra', 'fender', 'mosaic'];
    const run = emptySecrets();
    run.databasePasswords.add(database);
    run.masterKeys.add('0f'.repeat(32));
    run.backupPasswords.add(backup);
    run.sheets.push(words);
    run.sessionTokens.add(token);
    const found = (text: string) => secretsIn(text, run);
    // Nothing secret: the words alone in plain text, out of order, or as the value of a key whose
    // values are Rampart's own words (a backup's kind is "daily").
    expect(found('{"msg":"backup made","kind":"daily","step":"files"} abacus zebra')).toEqual([]);
    expect(found(words.slice().reverse().join(' '))).toEqual([]);
    expect(found('the database password is in key\\database-password')).toEqual([]);
    // Each secret, as it is and as a log line can write it.
    const each: [string | string[], string][] = [
      ['a database password', `url=postgres://rampart_app:${database}@127.0.0.1`],
      ['the master key', `key ${'0F'.repeat(32)}`],
      ['the master key', `"key":"${'0f'.repeat(32)}"`],
      ['the backup password', `typed ${grouped}`],
      ['the backup password', `{"password":"${backup}"}`],
      ['the Recovery Sheet words in order', 'abacus yo-yo daily zebra fender mosaic'],
      [
        ['the Recovery Sheet words in order', 'a Recovery Sheet word as a JSON value'],
        '["abacus","yo-yo","daily","zebra","fender","mosaic"]',
      ],
      [
        'the Recovery Sheet words in order',
        '1. Abacus 2. Yo-yo 3. Daily 4. Zebra 5. Fender 6. Mosaic',
      ],
      ['a Recovery Sheet word as a JSON value', '{"words":{"3":"daily","5":"fender"}}'],
      ['a Recovery Sheet word as a JSON value', 'body: {\\"word\\":\\"mosaic\\"}'],
      ['a Recovery Sheet word as a JSON value', '["zebra"]'],
      ['a session token', `cookie: rampart_session=${token}`],
      ['a session token', `cookie=${encodeURIComponent(token)}`],
    ];
    for (const [kind, text] of each) expect(found(text), text).toEqual([kind].flat());
  });
});

describe('the restore cut helper', () => {
  /** Rampart's real deps stand-ins: every service call is recorded, nothing runs. */
  const fakeDeps = (calls: string[]): RestoreDeps => ({
    run: () => ({ status: 0, stdout: '', stderr: '' }),
    services: {
      stop: (name) => {
        calls.push(`stop ${name}`);
        return Promise.resolve();
      },
      start: (name) => {
        calls.push(`start ${name}`);
        return Promise.resolve();
      },
    },
    health: () => Promise.resolve(200),
    out: () => undefined,
    err: () => undefined,
    now: () => new Date(0),
    sleep: () => Promise.resolve(),
  });
  class Exited extends Error {}

  it('cuts a restore at its step and nowhere else', async () => {
    for (const step of JOURNAL_STEPS) {
      const calls: string[] = [];
      const exits: number[] = [];
      const deps = cutDeps(step, fakeDeps(calls), (code) => {
        exits.push(code);
        throw new Exited(String(code));
      });
      for (const other of JOURNAL_STEPS.filter((each) => each !== step)) {
        deps.checkpoint?.(other);
      }
      expect(exits, step).toEqual([]);
      expect(() => deps.checkpoint?.(step), step).toThrow(Exited);
      expect(exits, step).toEqual([CUT_EXIT]);
      // A normal restore never writes `rolling-back`: for that cut, Rampart's start with the
      // backup's data is refused, so the restore puts back what it changed and is cut there.
      await deps.services.stop('Rampart');
      if (step === 'rolling-back') {
        await expect(deps.services.start('Rampart'), step).rejects.toThrow("Rampart's start");
        expect(calls, step).toEqual(['stop Rampart']);
      } else {
        await deps.services.start('Rampart');
        expect(calls, step).toEqual(['stop Rampart', 'start Rampart']);
      }
    }
  });

  it('runs only on a CI windows runner, with a step the journal knows', () => {
    const apply = ['apply', '--data-dir', 'C:\\d', '--app-dir', 'C:\\a'];
    expect(parseCut(['creating', ...apply])).toEqual({ step: 'creating', argv: apply });
    expect(parseCut(['rolling-back', ...apply])).toEqual({ step: 'rolling-back', argv: apply });
    for (const argv of [[], ['creating'], ['bogus', ...apply], ['creating', 'restore'], apply]) {
      expect(parseCut(argv), JSON.stringify(argv)).toHaveProperty('problem');
    }
    const ci = { CI: 'true', RUNNER_OS: 'Windows' };
    expect(cutRefusal(ci, 'win32')).toBeNull();
    for (const [env, platform] of [
      [{}, 'win32'],
      [{ CI: 'true' }, 'win32'],
      [{ RUNNER_OS: 'Windows' }, 'win32'],
      [ci, 'linux'],
    ] as const) {
      expect(cutRefusal(env, platform), JSON.stringify(env)).toMatch(/CI windows runner/);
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

/** The service's process, as Windows runs it now; null when it has none. */
function servicePid(id: string): number | null {
  const result = tool(system32('sc.exe'), ['queryex', id]);
  const pid = Number(/PID\s*:\s*(\d+)/.exec(result.out)?.[1]);
  return Number.isInteger(pid) && pid > 0 ? pid : null;
}

/**
 * The service running under one process for `ms`, before `limit` runs out: true when it did.
 * A start Rampart refuses (its journal is there) makes Windows start the service again 10 s
 * later (`installer/services/Rampart.xml`'s onfailure). A cut whose stop landed inside that
 * window saw the restart undo it, and waited for a stop that never came (CI run 47552364966).
 * Waiting out the window first keeps each cut's stop its own.
 */
async function settledService(id: string, ms: number, limit: number): Promise<boolean> {
  const until = Date.now() + limit;
  let pid = servicePid(id);
  let since = Date.now();
  while (Date.now() < until) {
    await new Promise((done) => setTimeout(done, 2_000));
    const now = servicePid(id);
    if (now === null || now !== pid || serviceState(id) !== 'running') {
      pid = now;
      since = Date.now();
    } else if (Date.now() - since >= ms) {
      return true;
    }
  }
  return false;
}

/** The restore task's details as schtasks lists them, or null when it isn't there. */
function restoreTask(): string | null {
  const result = tool(system32('schtasks.exe'), ['/query', '/tn', TASK_NAME, '/v', '/fo', 'LIST']);
  return result.status === 0 ? result.out : null;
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

// ---------------------------------------------------------------------------------------------
// What this run must never find in a log, and the logs it looks in.

/** Every secret this file's installs held: filled as they are made, read before they go. */
const held = emptySecrets();
/** Set once this file installed Rampart: before that, the data folder is another file's. */
let installedHere = false;

/** The installed Rampart's secrets, from its key folder, added to the run's. */
function rememberInstall(): void {
  installedHere = true;
  const read = (file: string): string => {
    const path = win32.join(dataDir, file);
    return existsSync(path) ? readFileSync(path, 'utf8').trim() : '';
  };
  const add = (into: Set<string>, files: string[]) => {
    for (const file of files) {
      const value = read(file);
      if (value !== '') into.add(value);
    }
  };
  add(held.databasePasswords, [
    APP_PASSWORD_FILE,
    BACKUP_DATABASE_PASSWORD_FILE,
    ADMIN_PASSWORD_FILE,
    OWNER_PASSWORD_FILE,
  ]);
  const key = win32.join('key', 'rampart-secret.key');
  add(held.masterKeys, [key, `${key}.before-restore`]);
  add(held.backupPasswords, [BACKUP_PASSWORD_FILE, `${BACKUP_PASSWORD_FILE}.before-restore`]);
}

/** Every file under `dir`, at any depth. */
function filesUnder(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
}

/** `name` in `dir`, and the copies it rolls over to (`name.1`, …). */
function rolled(dir: string, name: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((each) => each === name || each.startsWith(`${name}.`))
    .map((each) => win32.join(dir, each));
}

/** The data folder's logs: the services', the backup engine's and the restore task's. */
function dataLogs(): string[] {
  return [
    ...filesUnder(win32.join(dataDir, 'logs')),
    ...rolled(win32.join(dataDir, 'backup'), 'engine.log'),
    ...rolled(win32.join(dataDir, JOURNAL_FOLDER), LOG_FILE),
  ];
}

const keptDir = join(logDir, 'kept');
let kept = 0;

/**
 * A copy of the data folder's logs in the job's artifact: by default the next folder under
 * `kept`, made before an uninstall deletes them, for the log scan.
 */
function keepLogs(into = join(keptDir, String(++kept))): void {
  for (const file of dataLogs()) cpSync(file, join(into, relative(dataDir, file)));
}

/** A log's text: UTF-16 when it starts with that byte order mark, else UTF-8. */
function logText(file: string): string {
  const bytes = readFileSync(file);
  return bytes[0] === 0xff && bytes[1] === 0xfe
    ? bytes.subarray(2).toString('utf16le')
    : bytes.toString('utf8');
}

// ---------------------------------------------------------------------------------------------
// The key file's lock.

const keyFile = () => win32.join(dataDir, 'key', 'rampart-secret.key');

/** This process's account SID, which SDDL's owner aliases resolve to. */
function mySid(): string {
  const out = tool(system32('whoami.exe'), ['/user', '/fo', 'csv', '/nh']).out.trim();
  return /"(S-1-[\d-]+)"\s*$/.exec(out)?.[1] ?? '';
}

/** The key file's DACL: whether it is protected, then each entry, in one order. */
function keyDacl(): string[] {
  const dacl = parseDacl(readSddl(keyFile(), runAclTool), mySid());
  expect(dacl, 'the key file has a DACL').not.toBeNull();
  return [
    `protected ${String(dacl?.protected)}`,
    ...(dacl?.entries ?? [])
      .map(({ type, flags, mask, sid }) => `${type} ${flags} ${mask.toString(16)} ${sid}`)
      .sort(),
  ];
}

/**
 * The key file is locked as after install: the same DACL, and checkKeyFileLocked passes when
 * Rampart's own account asks (whoami is all it asks about the account).
 */
function expectKeyLocked(installed: readonly string[] | null): void {
  if (installed === null) throw new Error('the first check recorded no installed key lock');
  const rampartSid = virtualAccountSid('Rampart');
  const asRampart = {
    run: (file: string, args: readonly string[]) => {
      if (file.toLowerCase().endsWith('whoami.exe')) {
        return { status: 0, stdout: `"nt service\\rampart","${rampartSid}"\r\n` };
      }
      const ran = spawnSync(file, [...args], { shell: false, windowsHide: true, timeout: 30_000 });
      return { status: ran.status, stdout: ran.stdout.toString('latin1'), error: ran.error };
    },
  };
  expect(checkKeyFileLocked(keyFile(), asRampart)).toEqual({ ok: true });
  expect(keyDacl()).toEqual(installed);
}

let runs = 0;

/** Runs a Setup.exe silently; its exit code and its log (kept for the job's artifact). */
function runSetup(setupDir: string, name: string) {
  runs += 1;
  mkdirSync(logDir, { recursive: true });
  const log = win32.join(logDir, `backup-${String(runs)}-${name}.log`);
  const result = tool(
    win32.join(setupDir, `${name}.exe`),
    ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', `/LOG=${log}`],
    1_200_000,
  );
  const text = existsSync(log) ? readFileSync(log, 'utf8') : '(no log)';
  return { status: result.status, error: result.error, log: text };
}

/**
 * Uninstalls silently, with or without "Also delete my data"; its log. What the install held is
 * remembered first, and its logs kept when they are about to be deleted.
 */
async function uninstall(deleteData: boolean): Promise<string> {
  if (installedHere && existsSync(dataDir)) {
    rememberInstall();
    if (deleteData) keepLogs();
  }
  runs += 1;
  mkdirSync(logDir, { recursive: true });
  const log = win32.join(logDir, `backup-${String(runs)}-uninstall.log`);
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
  rememberInstall();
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
      if (at <= 0) continue;
      const [name, value] = [pair.slice(0, at).trim(), pair.slice(at + 1).trim()];
      cookies.set(name, value);
      // The session cookie (`__Host-` over https): its value must never reach a log.
      if (name.endsWith(SESSION_COOKIE) && value !== '') held.sessionTokens.add(value);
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
  held.sheets.push(sheet.words);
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

/**
 * The installed engine, as an administrator: `node backup.js <command> --data-dir <dir>`, any
 * secret on stdin, with the environment the app gives it (Windows' folders only: none of the
 * runner's PG settings). A `busy` answer (the app's own schedule is running one) is waited out.
 */
async function engine(command: string[], secret?: unknown) {
  const env: Record<string, string> = {};
  for (const name of ['SystemRoot', 'TEMP', 'TMP']) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  env.PATH = system32('');
  for (let attempt = 0; ; attempt++) {
    const ran = spawnSync(
      win32.join(programDir, 'node', 'node.exe'),
      [
        win32.join(programDir, 'app', 'api', 'dist', 'backup.js'),
        ...command,
        '--data-dir',
        dataDir,
      ],
      {
        env,
        encoding: 'utf8',
        timeout: 1_800_000,
        windowsHide: true,
        input: secret === undefined ? '' : JSON.stringify(secret),
      },
    );
    const last = ran.stdout.trim().split(/\r?\n/).at(-1) ?? '';
    let answer;
    try {
      answer = engineResultLineSchema.parse(JSON.parse(last));
    } catch {
      throw new Error(
        `the engine's last line isn't its answer: ${`${ran.stdout}${ran.stderr}`.slice(-2_000)}`,
      );
    }
    if (answer.ok || answer.code !== 'busy' || attempt >= 60) return { status: ran.status, answer };
    await new Promise((done) => setTimeout(done, 10_000));
  }
}

/** Reads a backup to its end through `unlock`: every chunk's tag checks. */
async function opens(file: string, unlock: BackupUnlock): Promise<void> {
  const opened = await openBackup(win32.join(PLACE, file), unlock);
  const kinds: string[] = [];
  for await (const event of opened.entries) if (event.type === 'end') kinds.push(event.kind);
  expect(kinds.at(-1)).toBe('end');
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

/** A restore through the setup page's api, before anyone signs in, until it ends. */
async function restoreBefore(file: string, unlock: unknown): Promise<void> {
  const api = loopbackApi();
  const listed = await api('GET', `/api/setup/restore?place=${encodeURIComponent(PLACE)}`);
  expect(listed.status, listed.text).toBe(200);
  const answer = setupRestoreResponseSchema.parse(listed.json);
  expect(answer.available).toBe(true);
  expect(JSON.stringify(answer)).toContain(file);
  const started = await api('POST', '/api/setup/restore', { place: PLACE, file, unlock });
  expect(started.status, started.text).toBe(202);
  // Rampart restarts while the task runs: the result is read once it answers again.
  const state = await waitFor(
    async () => {
      try {
        const result = await loopbackApi()('GET', '/api/ops/restore/result');
        return restoreStateResponseSchema.parse(result.json);
      } catch {
        return { state: 'unreachable', at: null, message: null };
      }
    },
    (value) => RESTORE_ENDED.includes(value.state),
    900_000,
  );
  const result = win32.join(dataDir, 'restore', 'result.json');
  expect(
    state.state,
    `${JSON.stringify(state)}\n${existsSync(result) ? readFileSync(result, 'utf8') : ''}\n${engineLog()}\n${serviceLogs()}`,
  ).toBe('restored');
  await expectServing();
}

// ---------------------------------------------------------------------------------------------
// A restore cut short, as a power cut leaves it.

const cutHelper = join(root, 'tests', 'repo', 'helpers', 'restore-cut.ts');
const journalFile = win32.join(dataDir, JOURNAL_FOLDER, JOURNAL_FILE);
const restoreLog = win32.join(dataDir, JOURNAL_FOLDER, LOG_FILE);
const resultFile = win32.join(dataDir, 'restore', 'result.json');
const stagedDir = win32.join(dataDir, 'restore', 'staged');
/** A row only the data before each cut holds: the backup each cut restores never has it. */
const CUT_MARKER = 'c2-cut-marker';

interface CutEnd {
  outcome: 'restored' | 'rolled-back';
  /** Whose data Rampart is on after the recovery: the data before the cut, or the backup's. */
  data: 'old' | 'new';
  message: (made: string) => string;
}
const putBack: CutEnd = {
  outcome: 'rolled-back',
  data: 'old',
  message: () => RECOVERY_SENTENCES.putBack,
};
const nothingChanged: CutEnd = {
  outcome: 'rolled-back',
  data: 'old',
  message: () => RECOVERY_SENTENCES.nothingChanged,
};

/** How a restore cut short at each step ends: the contract's table in "The restore journal". */
const CUT_ENDS: Record<JournalStep, CutEnd> = {
  stopping: nothingChanged,
  // Cut before the rename ran: `rampart` is still the live data.
  renaming: nothingChanged,
  creating: putBack,
  restoring: putBack,
  files: putBack,
  keys: putBack,
  starting: { outcome: 'restored', data: 'new', message: RECOVERY_SENTENCES.finished },
  'rolling-back': putBack,
};

/**
 * The restore task's `apply`, from the repo's restore.ts with the real tools and services, ended
 * at `step` like a power cut (restore-cut.ts). An administrator runs it here, with the few
 * variables SYSTEM's task gets and the two the helper's own guard reads.
 */
function cutAt(step: JournalStep) {
  const env: Record<string, string> = { PATH: system32('') };
  for (const name of ['SystemRoot', 'windir', 'TEMP', 'TMP', 'CI', 'RUNNER_OS']) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  const ran = spawnSync(
    process.execPath,
    [cutHelper, step, 'apply', '--data-dir', dataDir, '--app-dir', programDir],
    { env, encoding: 'utf8', timeout: 900_000, windowsHide: true },
  );
  return { status: ran.status, out: `${ran.stdout}${ran.stderr}`, error: ran.error };
}

/**
 * The PC starting again after the power cut: every service stops, then each starts in boot order.
 * Rampart may refuse its start (a journal is there): Windows restarts it until the task is done.
 */
async function powerCycle(): Promise<void> {
  const sc = (verb: 'start' | 'stop', id: string) => tool(system32('sc.exe'), [verb, id]);
  for (const id of [...SERVICE_IDS].reverse()) {
    sc('stop', id);
    const state = await waitFor(
      () => serviceState(id),
      (now) => now === 'stopped',
      120_000,
    );
    expect(state, `${id} didn't stop\n${serviceLogs()}`).toBe('stopped');
  }
  for (const id of SERVICE_IDS) {
    const started = sc('start', id);
    // 1056: Windows already restarted it.
    expect([0, 1056], `${id}: ${started.out}`).toContain(started.status);
    if (id !== 'RampartPostgres') continue;
    const state = await waitFor(
      () => serviceState(id),
      (now) => now === 'running',
      120_000,
    );
    expect(state, `${id} didn't start\n${serviceLogs()}`).toBe('running');
  }
}

/** result.json as the restore task last wrote it; null when there is none or it doesn't parse. */
function restoreResult() {
  try {
    const text = readFileSync(resultFile, 'utf8').replace(/^\uFEFF/, '');
    return restoreResultFileSchema.parse(JSON.parse(text));
  } catch {
    return null;
  }
}

/** What the restore task wrote to restore.log after `offset` bytes. */
function restoreLogSince(offset: number): string {
  if (!existsSync(restoreLog)) return '(no restore.log)';
  const bytes = readFileSync(restoreLog);
  // At 1 MiB it rolls over to restore.log.1 and starts again.
  return (bytes.length >= offset ? bytes.subarray(offset) : bytes).toString('utf8');
}

/** Each key file a restore replaces, by SHA-256 (null when it isn't there). */
function keyHashes(): Record<string, string | null> {
  const found: Record<string, string | null> = {};
  for (const name of ['rampart-secret.key', 'backup-lock.json', 'backup-password']) {
    const path = win32.join(dataDir, 'key', name);
    found[name] = existsSync(path) ? sha256(readFileSync(path)) : null;
  }
  return found;
}

const ROW_TEXT = `n4-row-text-only-in-the-database-${randomBytes(4).toString('hex')}`;
const FILE_TEXT = `n4-file-bytes-only-in-a-stored-file-${randomBytes(4).toString('hex')}`;

describe('backups on a CI runner', () => {
  // Throws outside a CI windows runner when RAMPART_SETUP_DIR is set: the file fails here.
  const setupDir = setupDirFor(process.env, process.platform);
  if (setupDir === null) {
    it.skip('needs RAMPART_SETUP_DIR on a CI windows runner', () => undefined);
    return;
  }
  const V1 = 'Rampart-Setup-1';
  let admin: Admin | null = null;
  let sheet = { sheetId: '', words: [] as string[] };
  /** This install's backup password, which a restore may be unlocked with. */
  let password = '';
  /** The key file's DACL as Setup's install left it. */
  let installedKey: string[] | null = null;

  it(
    'a backup is made, unreadable, and re-locked by a new sheet',
    { timeout: 3_600_000 },
    async () => {
      await freshInstall(setupDir, V1);
      installedKey = keyDacl();
      rmSync(PLACE, { recursive: true, force: true });
      const api = loopbackApi();
      admin = await firstAdmin(api);
      // A row and a stored file whose text must never be readable in a backup.
      const item = await api('POST', '/api/evidence', {
        title: ROW_TEXT,
        description: null,
        containsCui: false,
      });
      expect(item.status, item.text).toBe(201);
      const { id } = evidenceItemResponseSchema.parse(item.json).item;
      const version = await api('POST', `/api/evidence/${id}/versions`, undefined, {
        name: 'n4-check.txt',
        bytes: Buffer.from(FILE_TEXT),
      });
      expect(version.status, version.text).toBe(201);
      psql(
        `insert into ops_settings (key, value, updated_at) values ('n4-sentinel', '"${ROW_TEXT}"', '2026-01-01T00:00:00.000Z')`,
      );
      password = readFileSync(win32.join(dataDir, 'key', 'backup-password'), 'utf8').trim();

      // The wizard's backup steps: once the sheet is confirmed, the first backup is on its way.
      sheet = await finishWizard(api);
      const first = await newBackup([]);
      const bytes = readFileSync(win32.join(PLACE, first));
      for (const text of [ROW_TEXT, FILE_TEXT, admin.email, password]) {
        expect(bytes.includes(Buffer.from(text)), 'plain text in the backup').toBe(false);
        expect(bytes.includes(Buffer.from(text, 'utf16le')), 'plain text in the backup').toBe(
          false,
        );
      }
      // Nor the secret key's bytes, whatever their form in the key file.
      const key = readFileSync(win32.join(dataDir, 'key', 'rampart-secret.key'));
      expect(bytes.includes(key), 'the secret key in the backup').toBe(false);
      expect(bytes.includes(Buffer.from(key.toString('utf8').trim())), 'the secret key').toBe(
        false,
      );
      expect((await readBackupHeader(win32.join(PLACE, first))).header.fixed.kind).toBe('daily');
      await opens(first, { method: 'sheet', words: sheet.words });
      await opens(first, { method: 'password', password });

      // A new sheet: the backups already made are re-locked to it, so the old words stop
      // opening them and the new ones stage a restore.
      const old = sheet;
      sheet = await newSheet(api);
      const slotOf = async () =>
        (await readBackupHeader(win32.join(PLACE, first))).header.slots.find(
          (slot) => slot.method === 'sheet',
        )?.id;
      expect(await waitFor(slotOf, (id) => id === sheet.sheetId, 600_000), engineLog()).toBe(
        sheet.sheetId,
      );
      const refused = await engine(['stage-restore', '--file', win32.join(PLACE, first)], {
        method: 'sheet',
        words: old.words,
      });
      expect(refused.status).toBe(1);
      expect(refused.answer).toMatchObject({ ok: false, code: 'unlock_failed' });
      const staged = await engine(['stage-restore', '--file', win32.join(PLACE, first)], {
        method: 'sheet',
        words: sheet.words,
      });
      expect(staged.answer, engineLog()).toMatchObject({ ok: true });
      const stagedDir = win32.join(dataDir, 'restore', 'staged');
      expect(existsSync(win32.join(stagedDir, 'staged.json'))).toBe(true);
      // Staged only to prove the words: the restore itself runs in the next checks.
      rmSync(stagedDir, { recursive: true, force: true });
    },
  );

  it('the restore test runs on the installed Rampart', { timeout: 3_600_000 }, async () => {
    const tested = await engine(['test']);
    expect(tested.answer, engineLog()).toMatchObject({ ok: true, command: 'test' });
    expect(tested.status).toBe(0);
    // No scratch database is left behind.
    expect(
      psql("select count(*) from pg_database where datname like 'rampart_restore_test_%'"),
    ).toBe('0');
  });

  it(
    'a backup restores onto a fresh install with only the Recovery Sheet or only the backup password',
    { timeout: 3_600_000 },
    async () => {
      if (admin === null) throw new Error('the first check made no admin');
      const signedIn: Admin = admin;
      // A backup of everything as it is now, by Back up now.
      const seen = backupsIn();
      const api = await signIn(signedIn);
      const before = snapshot();
      const started = await api('POST', '/api/ops/backups/run');
      expect(started.status, started.text).toBe(202);
      const file = await newBackup(seen);
      const { header } = await readBackupHeader(win32.join(PLACE, file));
      expect(before.sentinel).toBe(`"${ROW_TEXT}"`);
      expect(before.files).toContain(sha256(Buffer.from(FILE_TEXT)));

      // Uninstall with "Also delete my data": the data folder, its record, the task and the
      // previous version an update keeps all go; the backups stay. (No update ran here: the
      // folder stands in for the copy installer-update.test.ts makes for real.)
      mkdirSync(previousDir, { recursive: true });
      writeFileSync(win32.join(previousDir, 'n4-previous.txt'), 'kept by an update');
      const log = await uninstall(true);
      expect(existsSync(dataDir), log.slice(-4_000)).toBe(false);
      expect(regValue('HKLM\\SOFTWARE\\Rampart', 'DataDir'), log.slice(-4_000)).toBeNull();
      expect(restoreTask(), log.slice(-4_000)).toBeNull();
      expect(existsSync(previousDir), log.slice(-4_000)).toBe(false);
      expect(backupsIn()).toContain(file);

      // A fresh install, restored with the words before anyone signs in. The task runs as
      // SYSTEM, started by Rampart's own account (the api runs as it).
      const restoreWith = async (unlock: unknown) => {
        const setup = runSetup(setupDir, V1);
        expect(setup.status, `${setup.log.slice(-8_000)}\n${serviceLogs()}`).toBe(0);
        await expectServing();
        rememberInstall();
        await restoreBefore(file, unlock);
        rememberInstall();
        // The task may still be ending when Rampart answers again.
        const task = await waitFor(
          () => restoreTask() ?? '(no task)',
          (text) => /Last Result:\s+0\s*$/m.test(text),
          120_000,
        );
        expect(task).toMatch(/Run As User:\s+SYSTEM/);
        expect(task).toMatch(/Last Result:\s+0\s*$/m);
        const after = snapshot();
        expect(after).toEqual(before);
        // The admin signs in with the same two-step codes, and the audit chain holds.
        const restored = await signIn(signedIn);
        const verify = await restored('GET', '/api/audit/verify');
        expect(verify.status, verify.text).toBe(200);
        const chain = auditVerifyResponseSchema.parse(verify.json);
        expect(chain.ok, verify.text).toBe(true);
        return restored;
      };
      await restoreWith({ method: 'sheet', words: sheet.words });

      // Again from nothing, with only the backup password.
      await uninstall(true);
      expect(existsSync(dataDir)).toBe(false);
      const restored = await restoreWith({ method: 'password', password });

      // The restored password is this computer's now, with a lock that matches it: the
      // backup's install, no sheet yet (its words were never typed here).
      expect(readFileSync(win32.join(dataDir, 'key', 'backup-password'), 'utf8').trim()).toBe(
        password,
      );
      const lock = JSON.parse(
        readFileSync(win32.join(dataDir, 'key', 'backup-lock.json'), 'utf8'),
      ) as { installId: string; sheet: unknown };
      expect(lock.installId).toBe(header.fixed.installId);
      expect(lock.sheet).toBeNull();
      // The Backups page asks for a new sheet. (The status page's tile, read from the restored
      // database, is kept in the logs to show what the shop sees there.)
      const state = await restored('GET', '/api/ops/recovery-sheet');
      expect(recoverySheetStateSchema.parse(state.json).state, state.text).toBe('none');
      const status = await restored('GET', '/api/ops/status?fresh=true');
      const checks = statusResponseSchema.parse(status.json).checks;
      writeFileSync(
        join(logDir, 'status-after-password-restore.json'),
        JSON.stringify(checks, null, 2),
      );

      // Once the shop makes a new sheet, the next backup opens with the restored password and
      // that sheet, and the backups made before it get the new sheet too.
      const seenNow = backupsIn();
      const fresh = await newSheet(restored);
      const next = await newBackup(seenNow);
      const made = (await readBackupHeader(win32.join(PLACE, next))).header;
      expect(made.fixed.installId).toBe(header.fixed.installId);
      await opens(next, { method: 'password', password });
      await opens(next, { method: 'sheet', words: fresh.words });
      const relocked = async () =>
        (await readBackupHeader(win32.join(PLACE, file))).header.slots.find(
          (slot) => slot.method === 'sheet',
        )?.id;
      expect(await waitFor(relocked, (id) => id === fresh.sheetId, 600_000), engineLog()).toBe(
        fresh.sheetId,
      );
      await opens(file, { method: 'sheet', words: fresh.words });
    },
  );

  it('the key file stays locked after a restore', () => {
    // The restore task, as SYSTEM, put the backup's key in place of the one Setup's install made.
    expectKeyLocked(installedKey);
  });

  it(
    'a restore cut short at each step comes back as the old data or the new',
    { timeout: 5_400_000 },
    async () => {
      if (admin === null) throw new Error('the first check made no admin');
      const signedIn: Admin = admin;
      // The backup every cut restores. Its chain ends at `backupHead` (Back up now's own event
      // may or may not be in it), and it never holds the marker row.
      const seen = backupsIn();
      const backupHead = psql(
        `select hash from audit_event where id = (select max(id) from audit_event where action <> 'ops.backup_started')`,
      );
      const started = await (await signIn(signedIn))('POST', '/api/ops/backups/run');
      expect(started.status, started.text).toBe(202);
      const file = await newBackup(seen);
      // Signed in after the backup was made: this sign-in's events are only in the old data.
      let api = await signIn(signedIn);
      const seconds: Record<string, number> = {};
      for (const step of JOURNAL_STEPS) {
        const began = Date.now();
        expect(existsSync(journalFile), `${step}: a journal before the restore`).toBe(false);
        const staged = await engine(['stage-restore', '--file', win32.join(PLACE, file)], {
          method: 'password',
          password,
        });
        expect(staged.answer, engineLog()).toMatchObject({ ok: true });
        const record = JSON.parse(readFileSync(win32.join(stagedDir, 'staged.json'), 'utf8')) as {
          backupId: string;
          createdAt: string;
        };
        const made = new Date(record.createdAt).toISOString().slice(0, 10);

        // The old data: the marker row, the chain's head as Verify reads it, the keys and files.
        psql(
          `delete from ops_settings where key = '${CUT_MARKER}'; insert into ops_settings (key, value, updated_at) values ('${CUT_MARKER}', '"${step}"', '${new Date().toISOString()}')`,
        );
        const verified = await api('GET', '/api/audit/verify');
        expect(verified.status, verified.text).toBe(200);
        const before = auditVerifyResponseSchema.parse(verified.json);
        expect(before.ok, verified.text).toBe(true);
        const head = before.headHash ?? '';
        expect(head, 'the chain has a head').not.toBe('');
        const keysBefore = keyHashes();
        const filesBefore = storedFiles();

        // The last recovery may have left a restart of Rampart pending (settledService): let it
        // land, or not, before the cut stops Rampart itself.
        expect(
          await settledService('Rampart', 15_000, 180_000),
          `${step}: Rampart kept restarting\n${serviceLogs()}`,
        ).toBe(true);

        // The power cut: the journal names the step, and nothing after it ran.
        const cutFrom = Date.now();
        const cut = cutAt(step);
        expect(cut.error, step).toBeUndefined();
        expect(cut.status, `${step}\n${cut.out.slice(-6_000)}`).toBe(CUT_EXIT);
        expect(existsSync(journalFile), `${step}: the cut left its journal`).toBe(true);
        const logFrom = existsSync(restoreLog) ? statSync(restoreLog).size : 0;

        // The PC starts again. Rampart's start finds the journal and starts the restore task
        // (nothing else starts it), whose apply recovers before anything else.
        await powerCycle();
        const result = await waitFor(
          () => (existsSync(journalFile) ? null : restoreResult()),
          (found) => found !== null && Date.parse(found.at) >= cutFrom,
          900_000,
        );
        const logged = restoreLogSince(logFrom);
        expect(result, `${step}: no recovery\n${logged}\n${serviceLogs()}`).not.toBeNull();
        await expectServing();
        const end = CUT_ENDS[step];
        expect(result, `${step}\n${logged}`).toEqual({
          schema: 1,
          outcome: end.outcome,
          backupId: record.backupId,
          at: result?.at,
          message: end.message(made),
          cutShort: true,
        });
        // One recovery, by the start after the power cut: a second would mean another start of
        // Rampart found the journal first (the pending restart above), and the two raced.
        expect(
          logged.split(`apply: ${end.message(made)}`).length - 1,
          `${step}: recoveries in restore.log\n${logged}`,
        ).toBe(1);
        expect(existsSync(journalFile), `${step}: a journal after the recovery`).toBe(false);
        expect(existsSync(stagedDir), `${step}: staged\\ after the recovery`).toBe(false);

        // Whose data: the marker row and Verify's head, after a new sign-in on whatever is there.
        api = await signIn(signedIn);
        const after = await api('GET', '/api/audit/verify');
        expect(after.status, after.text).toBe(200);
        expect(auditVerifyResponseSchema.parse(after.json).ok, `${step}\n${after.text}`).toBe(true);
        const holds = (hash: string) =>
          psql(`select count(*) from audit_event where hash = '${hash}'`);
        const marker = psql(`select value from ops_settings where key = '${CUT_MARKER}'`);
        if (end.data === 'old') {
          expect(marker, step).toBe(`"${step}"`);
          expect(holds(head), `${step}: Verify's head before the cut`).toBe('1');
          expect(keyHashes(), step).toEqual(keysBefore);
        } else {
          expect(marker, step).toBe('');
          expect(holds(head), `${step}: Verify's head before the cut`).toBe('0');
          expect(holds(backupHead), `${step}: the backup's head`).toBe('1');
        }
        expect(storedFiles(), step).toEqual(filesBefore);

        // The status page says how it ended, in the restore task's words.
        const status = await api('GET', '/api/ops/status');
        expect(status.status, status.text).toBe(200);
        expect(statusResponseSchema.parse(status.json).restoreNotice, step).toEqual({
          outcome: result?.outcome,
          at: result?.at,
          message: result?.message,
        });
        seconds[step] = Math.round((Date.now() - began) / 1_000);
      }
      // How long each cut took, for the job's time limit.
      writeFileSync(join(logDir, 'restore-cut-seconds.json'), JSON.stringify(seconds, null, 2));
      // A key the cut at `starting` put in place is locked as Setup's install locked it.
      expectKeyLocked(installedKey);
      rememberInstall();
    },
  );

  it(
    'no log holds a password, the key, a Recovery Sheet word or a session token',
    { timeout: 3_600_000 },
    async () => {
      // An uninstall without "Also delete my data": the data folder and its logs stay.
      const log = await uninstall(false);
      expect(existsSync(dataDir), log.slice(-4_000)).toBe(true);
      const setupLogs = readdirSync(logDir)
        .filter((name) => /^backup-\d+-.+\.log$/.test(name))
        .map((name) => join(logDir, name));
      // The data folder's logs now, those of the installs an uninstall deleted, and every Setup's
      // and uninstall's own log.
      const logs = [...dataLogs(), ...filesUnder(keptDir), ...setupLogs];

      // The scan has something to look for, and somewhere to look.
      expect({
        databasePasswords: held.databasePasswords.size >= 4,
        masterKeys: held.masterKeys.size >= 1,
        backupPasswords: held.backupPasswords.size >= 1,
        sheets: held.sheets.length >= 3,
        sessionTokens: held.sessionTokens.size >= 1,
      }).toEqual({
        databasePasswords: true,
        masterKeys: true,
        backupPasswords: true,
        sheets: true,
        sessionTokens: true,
      });
      const named = (pattern: RegExp) => logs.some((file) => pattern.test(file));
      expect({
        services: named(/\\logs\\Rampart\\/i),
        engine: named(/\\backup\\engine\.log$/i),
        restore: named(/\\restore-journal\\restore\.log$/i),
        kept: named(/\\kept\\\d+\\logs\\Rampart\\/i),
        setup: named(/-Rampart-Setup-1\.log$/),
        uninstall: named(/-uninstall\.log$/),
      }).toEqual({
        services: true,
        engine: true,
        restore: true,
        kept: true,
        setup: true,
        uninstall: true,
      });

      // The last install's logs, the restore cuts' restore.log among them, for the job's artifact
      // (a throwaway runner's: none of its secrets is used anywhere else).
      keepLogs(join(logDir, 'last-install'));
      // Each secret is named by its kind, never by its value.
      const found = logs.flatMap((file) =>
        secretsIn(logText(file), held).map((kind) => `${file}: ${kind}`),
      );
      expect(found).toEqual([]);
    },
  );
});
