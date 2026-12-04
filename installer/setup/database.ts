// Setup's database steps, on the Postgres bundled in Rampart's program folder:
//   node database.ts init --data-dir <dir> --pgsql <dir> [--administrators <SID>]
//   node database.ts provision --data-dir <dir> --app-dir <dir> [--rampart <account>]
//     [--administrators <SID>]
//   node database.ts migrate --data-dir <dir> --app-dir <dir>
// `init` makes the cluster in `<dataDir>\data` once: initdb with the superuser `postgres`'s
// password from `key\setup\database-admin-password` (made here when missing), SCRAM, UTF8 and
// locale C, then only 127.0.0.1 on the recorded port and a pg_hba.conf for loopback alone. It
// never makes one over a database install.json says was made (that data is missing, not new),
// and it leaves an existing cluster untouched. `provision` waits for that Postgres (up to 60 s),
// runs D1's provision.js when the database is missing, gives a role whose password file is gone a
// new password (and file), and records the database in install.json. On every run it also has
// provision.js (`--backup-role`) make or repair the backup engine's role `rampart_backup`, whose
// password changes only when its file is gone, and makes the backup password once. `migrate`
// runs migrate.js as the owner, with `--app-role rampart_app`, on every run.
//
// The password files are 48 letters and digits, each written only into a file already locked
// (an empty `wx` file, locked, then written, then linked into place): `key\database-password`
// and `key\backup-database-password` for the Rampart service's account (read) and Administrators,
// the two in `key\setup\` for Administrators only. `key\backup-password`, the password every
// backup can be opened with, is 32 Crockford base32 characters, made the same way for the same
// readers, and never changed once made: backups made with it need it. A password reaches a child
// only through its environment (PGPASSWORD, DATABASE_URL, DATABASE_ADMIN_URL,
// RAMPART_DB_*_PASSWORD), or psql's input as a SCRAM verifier, and the backup password reaches
// none: never an argument, a line of output, or a log. `--rampart` and `--administrators` are as in
// data-folder.ts, whose ACL helpers this file uses (both are Setup's data steps, installed side by
// side; nothing here comes from the other step files).
//
// Node 24 runs this file directly (type stripping): `node:` imports and erasable TypeScript only.
// Exit 0 is done; exit 1 prints `rampart-setup database.ts <command>: <plain words>` on stderr,
// then `Details:` lines.
import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto';
import {
  closeSync,
  existsSync,
  linkSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  ADMINISTRATORS,
  StepError,
  accountSid,
  applyAcl,
  codeOf,
  currentSid,
  dataDirProblem,
  parseDacl,
  readInstallFile,
  readSddl,
  runTool,
  systemTool,
  toolFailure,
  type RunTool,
  type ToolResult,
} from './data-folder.ts';

export const FILE = 'database.ts';

/** The names an install uses (D1's defaults), recorded in install.json. */
export const DATABASE = 'rampart';
export const OWNER = 'rampart_owner';
export const APP = 'rampart_app';
export const BACKUP = 'rampart_backup';
const SUPERUSER = 'postgres';

/** Under the data folder. */
export const ADMIN_PASSWORD_FILE = 'key\\setup\\database-admin-password';
export const OWNER_PASSWORD_FILE = 'key\\setup\\database-owner-password';
export const APP_PASSWORD_FILE = 'key\\database-password';
export const BACKUP_DATABASE_PASSWORD_FILE = 'key\\backup-database-password';
export const BACKUP_PASSWORD_FILE = 'key\\backup-password';

const WAIT_MS = 60_000;
const ASK_HELPER = 'ask your IT helper';

// ---------- passwords and their files ----------

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const PASSWORD_LENGTH = 48;
/** What a password file may hold (S2's rule): 32 to 128 letters and digits, one newline after. */
const PASSWORD = /^[A-Za-z0-9]{32,128}$/;

/** 48 letters and digits, each from a random byte below 248 (4 × 62), so none is likelier. */
export function newPassword(): string {
  let password = '';
  while (password.length < PASSWORD_LENGTH) {
    for (const byte of randomBytes(64)) {
      if (byte < 248 && password.length < PASSWORD_LENGTH) password += ALPHABET[byte % 62] ?? '';
    }
  }
  return password;
}

/** Crockford's base32: the digits and the letters but I, L, O and U. */
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** The backup password: 32 Crockford base32 characters (160 bits), each from 5 random bits. */
export function newBackupPassword(): string {
  return [...randomBytes(32)].map((byte) => CROCKFORD[byte & 31] ?? '').join('');
}

/** What a password file holds: how a new one is made, and what an existing one must match. */
export interface PasswordFormat {
  make: () => string;
  valid: RegExp;
  /** For the log, when a file doesn't match. */
  described: string;
}

/** A database role's password (S2's rule): 32 to 128 letters and digits; Setup makes 48. */
export const DATABASE_PASSWORD: PasswordFormat = {
  make: newPassword,
  valid: PASSWORD,
  described: '32 to 128 letters and digits',
};

/** The backup password, as E1's backups take it: 32 Crockford base32 characters. */
export const BACKUP_PASSWORD: PasswordFormat = {
  make: newBackupPassword,
  valid: /^[0-9A-HJKMNP-TV-Z]{32}$/,
  described: '32 Crockford base32 characters',
};

export interface Reader {
  sid: string;
  /** Read, or full control. */
  rights: 'R' | 'F';
}

/** The password in `path`, or null when there is no file. A file that isn't one refuses. */
export function readPasswordFile(
  path: string,
  format: PasswordFormat = DATABASE_PASSWORD,
): string | null {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return null;
    throw new StepError(`Setup can't read one of Rampart's password files; ${ASK_HELPER}`, [
      `${path} can't be read (${codeOf(error)})`,
    ]);
  }
  const password = text.replace(/\r?\n$/, '');
  if (!format.valid.test(password)) {
    throw new StepError(`One of Rampart's password files is damaged; ${ASK_HELPER}`, [
      `${path} doesn't hold ${format.described}`,
    ]);
  }
  return password;
}

/**
 * Writes `password` to `path` as a new file locked to `readers` (nothing inherited): an empty
 * temp file next to it is made (`wx`), locked and checked, then given the password through the
 * handle it was made with, and linked into place. False when `path` appeared meanwhile (it is
 * kept). The temp name is always removed, so a failed lock leaves no file at all.
 */
export function writePasswordFile(
  path: string,
  password: string,
  readers: readonly Reader[],
  run: RunTool,
  me: string,
): boolean {
  const temp = join(
    dirname(path),
    `.${basename(path)}.${String(process.pid)}.${randomBytes(6).toString('hex')}.tmp`,
  );
  let fd: number | null = openSync(temp, 'wx', 0o600);
  try {
    applyAcl(
      temp,
      readers.map((reader) => ({ ...reader, inherit: false })),
      run,
      me,
    );
    writeFileSync(fd, password);
    closeSync(fd);
    fd = null;
    try {
      linkSync(temp, path);
      return true;
    } catch (error) {
      if (codeOf(error) === 'EEXIST') return false;
      throw new StepError(`Setup couldn't save one of Rampart's password files; ${ASK_HELPER}`, [
        `${path} can't be created (${codeOf(error)})`,
      ]);
    }
  } finally {
    if (fd !== null) closeSync(fd);
    rmSync(temp, { force: true });
  }
}

/**
 * The password in `path`, made (locked to `readers`) when there is none; an existing one is kept
 * byte for byte, and one that doesn't match `format` refuses (it is never replaced).
 */
export function ensurePasswordFile(
  path: string,
  readers: readonly Reader[],
  run: RunTool,
  me: string,
  format: PasswordFormat = DATABASE_PASSWORD,
): { password: string; created: boolean } {
  const existing = readPasswordFile(path, format);
  if (existing !== null) return { password: existing, created: false };
  const password = format.make();
  if (writePasswordFile(path, password, readers, run, me)) return { password, created: true };
  const winner = readPasswordFile(path, format);
  if (winner === null) {
    throw new StepError(`Setup couldn't save one of Rampart's password files; ${ASK_HELPER}`, [
      `${path} vanished while being created`,
    ]);
  }
  return { password: winner, created: false };
}

/**
 * The SCRAM-SHA-256 verifier Postgres stores for `password` (RFC 5802, 4096 iterations, a random
 * salt), as D1's roles.ts makes it: sent instead of the password, so the password never reaches
 * the server, its log or an error's statement text.
 */
function scramVerifier(password: string): string {
  const iterations = 4096;
  const salt = randomBytes(16);
  const salted = pbkdf2Sync(password, salt, iterations, 32, 'sha256');
  const clientKey = createHmac('sha256', salted).update('Client Key').digest();
  const storedKey = createHash('sha256').update(clientKey).digest();
  const serverKey = createHmac('sha256', salted).update('Server Key').digest();
  const b64 = (bytes: Buffer) => bytes.toString('base64');
  return `SCRAM-SHA-256$${String(iterations)}:${b64(salt)}$${b64(storedKey)}:${b64(serverKey)}`;
}

// ---------- children ----------

/** Windows' own folders on PATH and the temp folder, plus `extra`: never a PG* setting of ours. */
function childEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const windows = process.env.SystemRoot ?? process.env.windir ?? 'C:\\Windows';
  const env: NodeJS.ProcessEnv = {
    SystemRoot: windows,
    windir: windows,
    PATH: `${win32.join(windows, 'System32')};${windows}`,
  };
  for (const key of ['TEMP', 'TMP'] as const) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  return { ...env, ...extra };
}

/** `toolFailure` with every secret in it replaced: details go to Setup's log. */
function failure(tool: string, result: ToolResult, secrets: readonly string[]): string {
  let text = toolFailure(tool, result);
  for (const secret of secrets) text = text.split(secret).join('***');
  return text;
}

interface Postgres {
  psql: string;
  port: number;
  run: RunTool;
}

/** One statement (or the `input` script) through psql as `role`; the password only in PGPASSWORD. */
function psql(
  pg: Postgres,
  role: string,
  password: string,
  database: string,
  sql: { command: string } | { input: string },
): ToolResult {
  const args = ['-X', '-w', '-h', '127.0.0.1', '-p', String(pg.port), '-U', role, '-d', database];
  args.push('-At', '-v', 'ON_ERROR_STOP=1');
  if ('command' in sql) args.push('-c', sql.command);
  else args.push('-f', '-');
  return pg.run(pg.psql, args, {
    env: childEnv({ PGPASSWORD: password, PGCONNECT_TIMEOUT: '5' }),
    timeoutMs: 30_000,
    ...('input' in sql ? { input: sql.input } : {}),
  });
}

function ask(pg: Postgres, password: string, database: string, command: string): string {
  const result = psql(pg, SUPERUSER, password, database, { command });
  if (result.status !== 0) {
    throw new StepError(`Setup couldn't check Rampart's data store; ${ASK_HELPER}`, [
      failure('psql', result, [password]),
    ]);
  }
  return result.stdout.trim();
}

// ---------- install.json ----------

function postgresPort(record: Record<string, unknown>): number {
  const ports = record.ports;
  const port =
    typeof ports === 'object' && ports !== null
      ? (ports as Record<string, unknown>).postgres
      : null;
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new StepError("Setup couldn't find what it recorded about Rampart; run Setup again", [
      'install.json has no ports.postgres',
    ]);
  }
  return port;
}

function recordedCreatedAt(record: Record<string, unknown>): string | null {
  const database = record.database;
  if (typeof database !== 'object' || database === null) return null;
  const createdAt = (database as Record<string, unknown>).createdAt;
  return typeof createdAt === 'string' && createdAt !== '' ? createdAt : null;
}

/**
 * Records the database in install.json, keeping every other key and an earlier `createdAt`:
 * UTF-8 with no BOM, through a temp file and a rename. An unchanged record isn't rewritten.
 */
function recordDatabase(dataDir: string, record: Record<string, unknown>, now: Date): void {
  const createdAt = recordedCreatedAt(record) ?? now.toISOString();
  const next = { ...record, database: { name: DATABASE, owner: OWNER, app: APP, createdAt } };
  if (JSON.stringify(next) === JSON.stringify(record)) return;
  const path = win32.join(dataDir, 'config', 'install.json');
  const temp = `${path}.${String(process.pid)}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    writeFileSync(temp, `${JSON.stringify(next, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' });
    renameSync(temp, path);
  } catch (error) {
    rmSync(temp, { force: true });
    throw new StepError(`Setup couldn't record Rampart's data store; ${ASK_HELPER}`, [
      `${path} can't be written (${codeOf(error)})`,
    ]);
  }
}

// ---------- init ----------

/**
 * initdb runs itself without Administrators in its token (Postgres refuses to run with them), so
 * on a shop PC it can't write a cluster folder that only Administrators, SYSTEM and Postgres's own
 * account may. When this account has no entry there, it is lent Modify for the run, and the
 * entry is taken back after (the cluster's files lose it with it). True when one was lent.
 */
function lendFolder(cluster: string, me: string, run: RunTool): boolean {
  const dacl = parseDacl(readSddl(cluster, run), me);
  const mine = (dacl?.entries ?? []).filter(({ sid }) => sid === me);
  if (mine.length > 0) return false;
  const lent = run(systemTool('icacls.exe'), [cluster, '/grant', `*${me}:(OI)(CI)(M)`]);
  if (lent.status !== 0) {
    throw new StepError(`Setup couldn't make Rampart's data store; ${ASK_HELPER}`, [
      `lending ${cluster} to Setup: ${toolFailure('icacls', lent)}`,
    ]);
  }
  return true;
}

function takeBack(cluster: string, me: string, run: RunTool): void {
  const back = run(systemTool('icacls.exe'), [cluster, '/remove:g', `*${me}`]);
  if (back.status !== 0) {
    throw new StepError(`Setup couldn't protect Rampart's data folder; ${ASK_HELPER}`, [
      `taking ${cluster} back from Setup: ${toolFailure('icacls', back)}`,
    ]);
  }
}

const HBA = [
  '# Rampart Setup: only this computer, and only by password (SCRAM).',
  'host all all 127.0.0.1/32 scram-sha-256',
  'host all all ::1/128 scram-sha-256',
  '',
].join('\r\n');

function writeClusterConfig(cluster: string, port: number): void {
  const conf = join(cluster, 'postgresql.conf');
  const settings = [
    '',
    "# Rampart Setup: only this computer, on Rampart's own port.",
    "listen_addresses = '127.0.0.1'",
    `port = ${String(port)}`,
    '',
  ].join('\r\n');
  writeFileSync(conf, `${readFileSync(conf, 'utf8')}${settings}`);
  writeFileSync(join(cluster, 'pg_hba.conf'), HBA);
}

function init(options: Options, io: DatabaseIo): void {
  const dataDir = options.dataDir;
  const pgsql = options.pgsql;
  if (pgsql === null) throw new StepError(WRONG, ['init needs --pgsql']);
  const record = readInstallFile(dataDir);
  const port = postgresPort(record);
  const cluster = win32.join(dataDir, 'data');
  if (existsSync(win32.join(cluster, 'PG_VERSION'))) {
    io.out(`rampart-setup ${FILE} init: kept the cluster already in ${cluster}`);
    return;
  }
  const createdAt = recordedCreatedAt(record);
  if (createdAt !== null) {
    throw new StepError(
      "Rampart's data is missing. Don't start over: restore it from a backup, or ask your IT helper",
      [`install.json records a database made ${createdAt}, but ${cluster} holds no cluster`],
    );
  }
  if (!existsSync(cluster)) {
    throw new StepError(`Rampart's data folder isn't ready; run Setup again`, [
      `${cluster} is missing: data-folder.ts acl runs first`,
    ]);
  }
  if (readdirSync(cluster).length > 0) {
    throw new StepError(`Rampart's data folder holds files Setup didn't make; ${ASK_HELPER}`, [
      `${cluster} is not empty and holds no cluster`,
    ]);
  }
  const initdb = win32.join(pgsql, 'bin', 'initdb.exe');
  if (!existsSync(initdb)) throw new StepError(WRONG, [`${initdb} is missing`]);

  const me = currentSid(io.run);
  const admin = ensurePasswordFile(
    win32.join(dataDir, ADMIN_PASSWORD_FILE),
    [{ sid: options.administrators, rights: 'F' }],
    io.run,
    me,
  );
  // initdb reads the password from a file of its own, readable by this account alone (its token
  // has no Administrators), removed as soon as it has run.
  const folder = mkdtempSync(join(tmpdir(), 'rampart-setup-initdb-'));
  let lent = false;
  try {
    const pwfile = join(folder, 'pwfile');
    if (!writePasswordFile(pwfile, admin.password, [{ sid: me, rights: 'F' }], io.run, me)) {
      throw new StepError(`Setup couldn't make Rampart's data store; ${ASK_HELPER}`, [
        `${pwfile} already existed`,
      ]);
    }
    lent = lendFolder(cluster, me, io.run);
    const args = ['-D', cluster, '-U', SUPERUSER, '--pwfile', pwfile, '-A', 'scram-sha-256'];
    args.push('-E', 'UTF8', '--locale=C');
    const made = io.run(initdb, args, { env: childEnv(), timeoutMs: 180_000 });
    if (made.status !== 0) {
      throw new StepError(`Setup couldn't make Rampart's data store; ${ASK_HELPER}`, [
        failure('initdb', made, [admin.password]),
      ]);
    }
    writeClusterConfig(cluster, port);
  } finally {
    rmSync(folder, { recursive: true, force: true });
    if (lent) takeBack(cluster, me, io.run);
  }
  io.out(
    `rampart-setup ${FILE} init: made the cluster in ${cluster}, on 127.0.0.1:${String(port)}`,
  );
}

// ---------- provision ----------

interface AppFolder {
  node: string;
  psql: string;
  provisionJs: string;
  migrateJs: string;
}

function appFolder(appDir: string | null): AppFolder {
  if (appDir === null) throw new StepError(WRONG, ['--app-dir is missing']);
  const found: AppFolder = {
    node: win32.join(appDir, 'node', 'node.exe'),
    psql: win32.join(appDir, 'pgsql', 'bin', 'psql.exe'),
    provisionJs: win32.join(appDir, 'app', 'api', 'dist', 'provision.js'),
    migrateJs: win32.join(appDir, 'app', 'api', 'dist', 'migrate.js'),
  };
  const missing = [found.node, found.psql, found.provisionJs, found.migrateJs].filter(
    (path) => !existsSync(path),
  );
  if (missing.length > 0)
    throw new StepError(
      WRONG,
      missing.map((path) => `${path} is missing`),
    );
  return found;
}

/** Up to 60 s for Postgres to answer the superuser; a wrong password fails at once. */
async function waitForPostgres(pg: Postgres, admin: string, io: DatabaseIo): Promise<void> {
  const deadline = io.now().getTime() + WAIT_MS;
  for (;;) {
    const result = psql(pg, SUPERUSER, admin, 'postgres', { command: 'select 1' });
    if (result.status === 0) return;
    const said = `${result.stdout}\n${result.stderr}`;
    if (/password authentication failed/i.test(said)) {
      throw new StepError(
        `Rampart's admin password file doesn't open its data store; ${ASK_HELPER}`,
        [failure('psql', result, [admin])],
      );
    }
    if (io.now().getTime() >= deadline) {
      throw new StepError(
        "Rampart's data store didn't start. Restart the computer, then run Setup again",
        [
          `nothing answered on 127.0.0.1:${String(pg.port)} within 60 s`,
          failure('psql', result, [admin]),
        ],
      );
    }
    await io.sleep(1_000);
  }
}

function runNode(
  app: AppFolder,
  script: string,
  args: string[],
  env: Record<string, string>,
  io: DatabaseIo,
): ToolResult {
  return io.run(app.node, [script, ...args], {
    env: childEnv(env),
    cwd: win32.dirname(script),
    timeoutMs: 300_000,
  });
}

/** A role whose password file is gone: a new password, set as the superuser, checked, then saved. */
function resetPassword(
  pg: Postgres,
  admin: string,
  role: string,
  path: string,
  readers: readonly Reader[],
  me: string,
): void {
  const exists = ask(
    pg,
    admin,
    'postgres',
    `select count(*) from pg_roles where rolname = '${role}'`,
  );
  if (exists !== '1') {
    throw new StepError(`Rampart's data store is missing one of its accounts; ${ASK_HELPER}`, [
      `the role ${role} doesn't exist`,
    ]);
  }
  const password = newPassword();
  // The role's name is one of this file's constants; the verifier is base64 and `$:`.
  const set = psql(pg, SUPERUSER, admin, 'postgres', {
    input: `ALTER ROLE "${role}" PASSWORD '${scramVerifier(password)}';\n`,
  });
  if (set.status !== 0) {
    throw new StepError(`Setup couldn't repair Rampart's data store; ${ASK_HELPER}`, [
      failure('psql', set, [admin, password]),
    ]);
  }
  const check = psql(pg, role, password, DATABASE, { command: 'select 1' });
  if (check.status !== 0 || check.stdout.trim() !== '1') {
    throw new StepError(`Setup couldn't repair Rampart's data store; ${ASK_HELPER}`, [
      `the new password for ${role} doesn't sign in: ${failure('psql', check, [admin, password])}`,
    ]);
  }
  if (!writePasswordFile(path, password, readers, pg.run, me)) {
    throw new StepError(`Setup couldn't save one of Rampart's password files; ${ASK_HELPER}`, [
      `${path} appeared while its role's password was being reset`,
    ]);
  }
}

async function provision(options: Options, io: DatabaseIo): Promise<void> {
  const dataDir = options.dataDir;
  const app = appFolder(options.appDir);
  const record = readInstallFile(dataDir);
  const pg: Postgres = { psql: app.psql, port: postgresPort(record), run: io.run };
  const adminPath = win32.join(dataDir, ADMIN_PASSWORD_FILE);
  const admin = readPasswordFile(adminPath);
  if (admin === null) {
    throw new StepError(`Rampart's admin password file is missing; ${ASK_HELPER}`, [
      `${adminPath} is missing; the cluster's superuser password is only there`,
    ]);
  }
  const me = currentSid(io.run);
  await waitForPostgres(pg, admin, io);

  const ownerPath = win32.join(dataDir, OWNER_PASSWORD_FILE);
  const appPath = win32.join(dataDir, APP_PASSWORD_FILE);
  const backupPath = win32.join(dataDir, BACKUP_DATABASE_PASSWORD_FILE);
  const ownerReaders: Reader[] = [{ sid: options.administrators, rights: 'F' }];
  // The Rampart service's own files: it reads them, Administrators have full control.
  const rampartReaders: Reader[] = [
    { sid: options.rampart, rights: 'R' },
    { sid: options.administrators, rights: 'F' },
  ];
  const adminUrl = `postgres://${SUPERUSER}:${admin}@127.0.0.1:${String(pg.port)}/postgres`;
  const names = ['--database', DATABASE, '--owner', OWNER, '--app', APP, '--backup-role', BACKUP];
  const found = ask(
    pg,
    admin,
    'postgres',
    `select count(*) from pg_database where datname = '${DATABASE}'`,
  );
  if (found === '0') {
    const owner = ensurePasswordFile(ownerPath, ownerReaders, io.run, me);
    const appRole = ensurePasswordFile(appPath, rampartReaders, io.run, me);
    const backup = ensurePasswordFile(backupPath, rampartReaders, io.run, me);
    const made = runNode(
      app,
      app.provisionJs,
      names,
      {
        DATABASE_ADMIN_URL: adminUrl,
        RAMPART_DB_OWNER_PASSWORD: owner.password,
        RAMPART_DB_APP_PASSWORD: appRole.password,
        RAMPART_DB_BACKUP_PASSWORD: backup.password,
      },
      io,
    );
    if (made.status !== 0) {
      throw new StepError(`Setup couldn't make Rampart's data store; ${ASK_HELPER}`, [
        failure('provision.js', made, [admin, owner.password, appRole.password, backup.password]),
      ]);
    }
    checkBackupLogin(pg, admin, backup.password);
    io.out(
      `rampart-setup ${FILE} provision: made the database ${DATABASE}, ${OWNER}, ${APP} and ${BACKUP}`,
    );
  } else {
    for (const [role, path, readers] of [
      [OWNER, ownerPath, ownerReaders],
      [APP, appPath, rampartReaders],
    ] as const) {
      if (readPasswordFile(path) !== null) continue;
      resetPassword(pg, admin, role, path, readers, me);
      io.out(`rampart-setup ${FILE} provision: gave ${role} a new password, as its file was gone`);
    }
    // The backup role, made or repaired; its password is set from its file, or a new file's.
    const backup = ensurePasswordFile(backupPath, rampartReaders, io.run, me);
    const ready = runNode(
      app,
      app.provisionJs,
      names,
      { DATABASE_ADMIN_URL: adminUrl, RAMPART_DB_BACKUP_PASSWORD: backup.password },
      io,
    );
    if (ready.status !== 0) {
      throw new StepError(`Setup couldn't repair Rampart's data store; ${ASK_HELPER}`, [
        failure('provision.js', ready, [admin, backup.password]),
      ]);
    }
    checkBackupLogin(pg, admin, backup.password);
    io.out(
      backup.created
        ? `rampart-setup ${FILE} provision: gave ${BACKUP} a new password, as its file was gone`
        : `rampart-setup ${FILE} provision: ${BACKUP} is ready`,
    );
  }
  ensurePasswordFile(
    win32.join(dataDir, BACKUP_PASSWORD_FILE),
    rampartReaders,
    io.run,
    me,
    BACKUP_PASSWORD,
  );
  recordDatabase(dataDir, record, io.now());
}

/** The backup role signs in to the database with its file's password, or provision stops. */
function checkBackupLogin(pg: Postgres, admin: string, password: string): void {
  const check = psql(pg, BACKUP, password, DATABASE, { command: 'select 1' });
  if (check.status !== 0 || check.stdout.trim() !== '1') {
    throw new StepError(`Setup couldn't set up Rampart's backups; ${ASK_HELPER}`, [
      `${BACKUP} doesn't sign in to ${DATABASE}: ${failure('psql', check, [admin, password])}`,
    ]);
  }
}

// ---------- migrate ----------

function migrate(options: Options, io: DatabaseIo): void {
  const dataDir = options.dataDir;
  const app = appFolder(options.appDir);
  const record = readInstallFile(dataDir);
  const port = postgresPort(record);
  const ownerPath = win32.join(dataDir, OWNER_PASSWORD_FILE);
  const owner = readPasswordFile(ownerPath);
  if (owner === null) {
    throw new StepError(
      "Rampart's owner password file is missing; run Setup again and choose Repair",
      [`${ownerPath} is missing`],
    );
  }
  const done = runNode(
    app,
    app.migrateJs,
    ['--app-role', APP],
    { DATABASE_URL: `postgres://${OWNER}:${owner}@127.0.0.1:${String(port)}/${DATABASE}` },
    io,
  );
  if (done.status !== 0) {
    throw new StepError(`Setup couldn't bring Rampart's data up to date; ${ASK_HELPER}`, [
      failure('migrate.js', done, [owner]),
    ]);
  }
  io.out(`rampart-setup ${FILE} migrate: ${DATABASE} is up to date, with ${APP}'s rights`);
}

// ---------- the command ----------

export interface DatabaseIo {
  run: RunTool;
  out: (line: string) => void;
  err: (line: string) => void;
  now: () => Date;
  sleep: (ms: number) => Promise<void>;
}

interface Options {
  dataDir: string;
  pgsql: string | null;
  appDir: string | null;
  rampart: string;
  administrators: string;
}

const WRONG = `Setup ran this step the wrong way; ${ASK_HELPER}`;

export const USAGE =
  'usage: node database.ts init --data-dir <dir> --pgsql <dir> | provision --data-dir <dir> ' +
  '--app-dir <dir> [--rampart <account>] | migrate --data-dir <dir> --app-dir <dir> ' +
  '[--administrators <SID>]';

function options(argv: readonly string[]): { command: string; options: Options } {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...argv],
      allowPositionals: true,
      strict: true,
      options: {
        'data-dir': { type: 'string' },
        pgsql: { type: 'string' },
        'app-dir': { type: 'string' },
        rampart: { type: 'string' },
        administrators: { type: 'string' },
      },
    });
  } catch {
    throw new StepError(WRONG, [USAGE]);
  }
  const [command = '', ...rest] = parsed.positionals;
  if (!['init', 'provision', 'migrate'].includes(command) || rest.length > 0) {
    throw new StepError(WRONG, [USAGE]);
  }
  const { values } = parsed;
  const dataDir = values['data-dir'] ?? '';
  const problem = dataDirProblem(dataDir);
  if (problem !== null) throw new StepError(WRONG, [problem]);
  for (const flag of ['pgsql', 'app-dir'] as const) {
    const dir = values[flag];
    if (dir !== undefined && dataDirProblem(dir) !== null) {
      throw new StepError(WRONG, [`--${flag}: ${dataDirProblem(dir) ?? ''}`]);
    }
  }
  const sid = (given: string | undefined, fallback: string, flag: string): string => {
    const found = accountSid(given ?? fallback);
    if ('problem' in found) throw new StepError(WRONG, [`--${flag}: ${found.problem}`]);
    return found.sid;
  };
  const administrators = values.administrators;
  if (administrators !== undefined && !/^S-1-\d+(?:-\d+)+$/.test(administrators)) {
    throw new StepError(WRONG, ['--administrators must be a SID']);
  }
  return {
    command,
    options: {
      dataDir,
      pgsql: values.pgsql ?? null,
      appDir: values['app-dir'] ?? null,
      rampart: sid(values.rampart, 'NT SERVICE\\Rampart', 'rampart'),
      administrators: sid(administrators, ADMINISTRATORS, 'administrators'),
    },
  };
}

/** Runs one command; returns the exit code. */
export async function runDatabase(argv: readonly string[], io: DatabaseIo): Promise<number> {
  let command = argv.find((arg) => !arg.startsWith('--')) ?? '';
  try {
    const parsed = options(argv);
    command = parsed.command;
    if (process.platform !== 'win32') throw new StepError('This step runs only on Windows');
    if (command === 'init') init(parsed.options, io);
    else if (command === 'provision') await provision(parsed.options, io);
    else migrate(parsed.options, io);
    return 0;
  } catch (error) {
    const name = ['init', 'provision', 'migrate'].includes(command) ? command : 'command';
    if (error instanceof StepError) {
      io.err(`rampart-setup ${FILE} ${name}: ${error.message}`);
      for (const detail of error.details) io.err(`Details: ${detail}`);
    } else {
      io.err(`rampart-setup ${FILE} ${name}: Setup hit a problem it didn't expect; ${ASK_HELPER}`);
      io.err(`Details: ${error instanceof Error ? `${error.name} ${codeOf(error)}` : 'unknown'}`);
    }
    return 1;
  }
}

const isMain =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  void runDatabase(process.argv.slice(2), {
    run: runTool,
    out: (line) => {
      process.stdout.write(`${line}\n`);
    },
    err: (line) => {
      process.stderr.write(`${line}\n`);
    },
    now: () => new Date(),
    sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
  }).then((code) => {
    process.exitCode = code;
  });
}
