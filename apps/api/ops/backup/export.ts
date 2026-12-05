import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { open, rename, rm, stat, statfs } from 'node:fs/promises';
import { isAbsolute, join, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { verifyAuditChain } from '../../src/audit/chain';
import { ConfigError, loadConfig, type Config } from '../../src/config';
import { ENGINE_ERROR_CODES } from '../../src/contract';
import type { AppDb } from '../../src/db';
import { readDatabaseUrl } from '../../src/security/database-url';
import { lockKeyFile } from '../../src/security/key-acl';
import { readSecretKey } from '../../src/security/secret-key';
import { createFileStore, StorageError, type FileStore } from '../../storage';
import { EngineError, MESSAGES, WORDS, connect, detailOf, type CliIo } from './engine';
import {
  BACKUP_FILE_NAME,
  BackupError,
  HEX_64,
  backupFileName,
  type BackupManifest,
} from './format';
import type { KeyCost } from './lock-file';
import { loginArgs, pgBinDir, pgTool, startTool, toolEnv, type PgLogin } from './pg-tools';
import { countTables, referencedFiles, schemaStamp } from './run';
import {
  backupPasswordId,
  formatBackupPassword,
  newBackupPassword,
  newSheetWords,
  sheetSecret,
} from './sheet';
import { deriveSlotKey, newKdf, type SlotKey } from './slots';
import { verifyBackup, writeBackupFile } from './stream';

/**
 * `backup.js export --out <folder> [--pg-bin <folder>]` (sprint cui-and-open, "Backups pack by
 * storage key; export"): one format-1 backup of a local-mode or hosted-mode Rampart, made on its
 * own computer, for the move to an installed Rampart. The Setup page's restore then reads it with
 * the six words the export writes beside it.
 *
 * It reads the install as the app does, from the window's settings: `DATABASE_URL`, the file
 * store (the five `S3_` settings, or `STORAGE_PATH`) and the master key (`RAMPART_SECRET_KEY` or
 * `SECRET_KEY_PATH`). It never writes to any of them, and takes no `--data-dir`.
 *
 * 1. Before anything is written: the settings, the key, and `<folder>` there and writable.
 * 2. One REPEATABLE READ, READ ONLY snapshot counts the tables, reads the migrations' stamp
 *    (newer than this build's is `newer_version`), runs Verify on the audit chain (broken is
 *    `internal`) and lists the stored files by storage key. Each must be there and whole: a
 *    missing or changed one is `not_found`, naming each, where a daily backup would leave it out.
 * 3. `pg_dump -Fc --snapshot=<id>` streams the same snapshot. The backup is written as
 *    `<name>.partial` with a new random install id, kind `manual`, locked by a sheet slot from six
 *    fresh words and a password slot from a fresh backup password. It is read back whole.
 * 4. `<name>.unlock.txt` is made empty, locked to this account and Administrators, then given the
 *    numbered words and the grouped password; then the backup is renamed into place.
 *
 * Any refusal or failure removes what it wrote. Its last stdout line is its answer, and nothing it
 * prints holds a word, the password, the key or the database password.
 */

// ---------- the answer ----------

const countSchema = z.number().int().min(0);

/** What `export` answers in `result` when it worked. */
export const exportResultSchema = z.strictObject({
  file: z.string().regex(BACKUP_FILE_NAME),
  backupId: z.uuid(),
  bytes: countSchema,
  tables: z.record(z.string().min(1), countSchema),
  files: countSchema,
  audit: z.strictObject({ checked: countSchema, headHash: z.string().regex(HEX_64).nullable() }),
});
export type ExportResult = z.infer<typeof exportResultSchema>;

/** `export`'s last stdout line. */
export const exportAnswerSchema = z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true), command: z.literal('export'), result: exportResultSchema }),
  z.strictObject({
    ok: z.literal(false),
    command: z.literal('export'),
    code: z.enum(ENGINE_ERROR_CODES),
    message: z.string().min(1),
  }),
]);
export type ExportAnswer = z.infer<typeof exportAnswerSchema>;

export const EXPORT_USAGE = 'usage: backup.js export --out <folder> [--pg-bin <folder>]';

/** The export's own plain words, where the engine's would speak of the daily backup. */
export const EXPORT_WORDS = {
  settings: "Load the install's settings in this window, then run the export again.",
  key: "Rampart can't read its key, so nothing was exported. Load the install's settings in this window, then try again.",
  folderMissing: "Rampart can't find that folder. Check that it's there, then try again.",
  folderLocked:
    "Rampart can't save in that folder. Choose a folder you can save in, then try again.",
  newer:
    'This data was made by a newer version of Rampart than this one, so nothing was exported. Use that version to export it.',
  brokenChain:
    'The audit log is broken, so nothing was exported. Check it with Verify audit log in Settings, then ask your IT helper.',
  missingFiles: (keys: readonly string[]) =>
    `These saved files are missing or have changed, so nothing was exported: ${keys.join(', ')}. Put them back from a backup, then try again, or ask your IT helper.`,
} as const;

// ---------- the stored files ----------

/** Reads the files a backup packs from the app's own store, each checked against its key. */
export interface StoredFileReader {
  /**
   * Each file's size, in the order asked, once every one is there and whole. One missing or
   * changed refuses with `not_found`, naming every such file by its key.
   */
  check(keys: readonly string[]): Promise<BackupManifest['files']>;
  /** The file's bytes, checked against its key; missing or changed is `not_found`. */
  read(key: string): AsyncIterable<Uint8Array>;
}

/** What one key's read found wrong, or null when the store has no answer about it. */
function problemOf(key: string, error: unknown): string | null {
  if (!(error instanceof StorageError)) return null;
  if (error.kind === 'missing') return `a stored file is missing: ${key}`;
  if (error.kind === 'integrity') return `a stored file has changed: ${key}`;
  return null;
}

/** A reader on `store`, which may be the folder, the bucket or the memory store. */
export function storedFileReader(store: FileStore): StoredFileReader {
  return {
    async check(keys) {
      const files: BackupManifest['files'] = [];
      const bad: string[] = [];
      const problems: string[] = [];
      for (const key of keys) {
        try {
          files.push({ sha256: key, bytes: (await store.get(key, key)).byteLength });
        } catch (error) {
          const problem = problemOf(key, error);
          if (problem === null) throw error;
          bad.push(key);
          problems.push(problem);
        }
      }
      if (bad.length > 0) {
        throw new EngineError('not_found', EXPORT_WORDS.missingFiles(bad), problems);
      }
      return files;
    },
    async *read(key) {
      try {
        yield await store.get(key, key);
      } catch (error) {
        const problem = problemOf(key, error);
        if (problem === null) throw error;
        throw new EngineError('not_found', EXPORT_WORDS.missingFiles([key]), [problem]);
      }
    },
  };
}

// ---------- what it runs with ----------

/** Test seams; `node backup.js export` sets none. */
export interface ExportSeams {
  /** Starts pg_dump: pg-tools' `startTool` unless a test watches it. */
  startTool?: typeof startTool;
  /** scrypt's cost for the two slots; the product's default when omitted. */
  keyCost?: KeyCost;
  now?: () => Date;
  /** Free bytes in a folder; `statfs` when omitted. */
  freeBytes?: (folder: string) => Promise<number>;
  /** The six words; `newSheetWords` when omitted. */
  newWords?: () => string[];
  /** The backup password; `newBackupPassword` when omitted. */
  newPassword?: () => string;
  /** Runs once the snapshot is exported, before anything reads it: a test's write. */
  afterSnapshot?: () => Promise<void>;
}

export interface ExportRequest {
  out: string;
  pgBin?: string;
}

/** One export's view of what it is doing. */
interface ExportJob {
  env: NodeJS.ProcessEnv;
  seams: ExportSeams;
  now: () => Date;
  phase(name: string): void;
  /** Lines for stderr, added as it goes. */
  details: string[];
  /** Text no output may hold: blanked from the details. */
  secrets: string[];
}

/** Room kept beyond the estimate: the header, the entries' framing and every chunk's tag. */
const OVERHEAD_BYTES = 1024 * 1024;

function absolute(path: string): boolean {
  return process.platform === 'win32'
    ? win32.isAbsolute(path) && /^([A-Za-z]:|\\\\)/.test(path)
    : isAbsolute(path);
}

function errnoOf(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | null)?.code;
}

/** The install's settings, as the app reads them: its config and the login in `DATABASE_URL`. */
function readSettings(job: ExportJob): { config: Config; login: PgLogin } {
  let config: Config;
  try {
    config = loadConfig(job.env);
  } catch (error) {
    if (error instanceof ConfigError) {
      throw new EngineError('internal', EXPORT_WORDS.settings, [
        `these settings are wrong: ${error.keys.join(', ')}`,
      ]);
    }
    throw error;
  }
  if (config.databaseUrl === null) {
    throw new EngineError('internal', EXPORT_WORDS.settings, ['DATABASE_URL is not set']);
  }
  const { target, problem } = readDatabaseUrl(config.databaseUrl);
  if (target === null) {
    throw new EngineError('internal', EXPORT_WORDS.settings, [`DATABASE_URL ${problem}`]);
  }
  if (target.password !== '') job.secrets.push(target.password);
  return {
    config,
    login: {
      host: target.host,
      port: target.port,
      user: target.user,
      password: target.password,
      database: target.database,
      sslmode: target.sslmode,
    },
  };
}

/** The master key, only ever read: `RAMPART_SECRET_KEY`, else the key file. */
function readKey(job: ExportJob, config: Config): Buffer {
  let key: Buffer;
  try {
    key = readSecretKey(config);
  } catch (error) {
    throw new EngineError('internal', EXPORT_WORDS.key, [detailOf(error)]);
  }
  job.secrets.push(key.toString('hex'));
  return key;
}

/** `<folder>` must be there and take a new file; it is left as it was. */
async function usableFolder(folder: string): Promise<void> {
  try {
    if (!(await stat(folder)).isDirectory()) throw new Error('not a folder');
  } catch (error) {
    throw new EngineError('place_unreachable', EXPORT_WORDS.folderMissing, [
      `${folder}: ${detailOf(error)}`,
    ]);
  }
  const probe = join(folder, `.rampart-export-${randomBytes(6).toString('hex')}.tmp`);
  try {
    const handle = await open(probe, 'wx');
    await handle.close();
  } catch (error) {
    throw new EngineError('place_unreachable', EXPORT_WORDS.folderLocked, [
      `${folder}: ${detailOf(error)}`,
    ]);
  }
  await rm(probe, { force: true });
}

/** How many migrations this build has: the journal beside the bundle, or in the source tree. */
function buildMigrations(): number {
  for (const relative of ['../db/pg/migrations/', '../../db/pg/migrations/']) {
    const journal = fileURLToPath(new URL(`${relative}meta/_journal.json`, import.meta.url));
    if (!existsSync(journal)) continue;
    const entries = (JSON.parse(readFileSync(journal, 'utf8')) as { entries?: unknown }).entries;
    if (Array.isArray(entries)) return entries.length;
  }
  throw new EngineError('internal', MESSAGES.internal, ["this build's migrations can't be found"]);
}

const VERSION = /^\d{1,9}(?:\.\d{1,9}){0,2}$/;

/**
 * The running build's version: `rampart <version>`, the first line of the app folder's `VERSION`
 * (`<app>\VERSION` for `<app>\app\api\dist\backup.js`); `0.0.0` in a source run without one.
 */
function buildVersion(): string {
  const file = fileURLToPath(new URL('../../../VERSION', import.meta.url));
  try {
    const first = readFileSync(file, 'utf8').split(/\r?\n/)[0] ?? '';
    const version = /^rampart (\S+)$/.exec(first)?.[1];
    if (version !== undefined && VERSION.test(version)) return version;
  } catch {
    // No VERSION: a source run.
  }
  return '0.0.0';
}

/** The two ways to open the backup: six fresh words and a fresh backup password. */
interface FreshKeys {
  words: string[];
  password: string;
  slots: SlotKey[];
}

async function freshKeys(job: ExportJob): Promise<FreshKeys> {
  const words = (job.seams.newWords ?? newSheetWords)();
  const password = (job.seams.newPassword ?? newBackupPassword)();
  job.secrets.push(...words, password, formatBackupPassword(password));
  const sheetKdf = newKdf(job.seams.keyCost);
  const passwordKdf = newKdf(job.seams.keyCost);
  // One after the other: each takes about 128 MiB at the product's cost.
  const sheetKek = await deriveSlotKey(sheetSecret(words), sheetKdf);
  const passwordKek = await deriveSlotKey(password, passwordKdf);
  return {
    words,
    password,
    slots: [
      { method: 'sheet', id: randomUUID(), kdf: sheetKdf, kek: sheetKek },
      { method: 'password', id: backupPasswordId(password), kdf: passwordKdf, kek: passwordKek },
    ],
  };
}

/** What the unlock file says: the backup, its six words numbered, and its password grouped. */
export function unlockText(file: string, createdAt: string, keys: FreshKeys): string {
  return [
    `Rampart backup: ${file}`,
    `Made: ${createdAt}`,
    '',
    'To restore it on the Setup page, type these six words:',
    ...keys.words.map((word, index) => `  ${String(index + 1)}. ${word}`),
    '',
    'Or open it with this backup password instead:',
    `  ${formatBackupPassword(keys.password)}`,
    '',
    'Anyone with these words or this password can open the backup.',
    'Delete this file once the restore is done.',
    '',
  ].join(process.platform === 'win32' ? '\r\n' : '\n');
}

/** A new file at `path`: made empty, locked to this account and Administrators, then written. */
async function writeLockedText(path: string, text: string): Promise<void> {
  const handle = await open(path, 'wx', 0o600);
  try {
    lockKeyFile(path);
    await handle.write(text);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** A name in `folder` with no backup, `.partial` or unlock file yet (one per second). */
function freeName(folder: string, at: Date): { createdAt: Date; name: string } {
  for (let shift = 0; ; shift += 1) {
    const createdAt = new Date(Math.floor(at.getTime() / 1000) * 1000 + shift * 1000);
    const name = backupFileName(createdAt);
    const taken = [name, `${name}.partial`, `${name}.unlock.txt`].some((each) =>
      existsSync(join(folder, each)),
    );
    if (!taken) return { createdAt, name };
  }
}

/** A Postgres exported snapshot's id, as `pg_export_snapshot()` gives it. */
const SNAPSHOT_ID = /^[0-9A-F]{1,16}-[0-9A-F]{1,16}(?:-\d{1,10})?$/i;

/**
 * `db` whose transactions all see the exported `snapshot`, so the app's own `verifyAuditChain`
 * checks exactly the rows the counts and the dump hold. Each transaction imports the snapshot
 * first; the exporting one stays open meanwhile.
 */
function atSnapshot(db: AppDb, snapshot: string): AppDb {
  if (!SNAPSHOT_ID.test(snapshot)) {
    throw new EngineError('internal', MESSAGES.internal, [
      'the snapshot id is not one Postgres makes',
    ]);
  }
  const view = Object.create(db) as AppDb;
  const transaction: AppDb['transaction'] = (fn, config) =>
    db.transaction(async (tx) => {
      await tx.execute(sql.raw(`set transaction snapshot '${snapshot}'`));
      return fn(tx);
    }, config);
  view.transaction = transaction;
  return view;
}

async function* noBytes(): AsyncIterable<Buffer> {}

/**
 * The export itself: refuses with an `EngineError`, or answers once the backup and its unlock
 * file are both in `<folder>`. Whatever it wrote is removed on the way out of a failure.
 */
export async function exportBackup(request: ExportRequest, job: ExportJob): Promise<ExportResult> {
  const { config, login } = readSettings(job);
  const master = readKey(job, config);
  const out = request.out;
  await usableFolder(out);
  const version = buildVersion();
  const expected = buildMigrations();
  const reader = storedFileReader(createFileStore(config));
  const keys = await freshKeys(job);
  const bin = pgBinDir({
    ...(request.pgBin === undefined ? {} : { pgBin: request.pgBin }),
    env: job.env,
  });
  const keyEntry = Buffer.from(`${master.toString('hex')}\n`);

  const handle = await connect(login);
  const written: { partial: string | null; unlock: string | null } = {
    partial: null,
    unlock: null,
  };
  let finished = false;
  try {
    const audit = await connect(login);
    let made;
    try {
      made = await handle.sql.begin('isolation level repeatable read read only', async (tx) => {
        const [exported] = await tx<{ id: string }[]>`select pg_export_snapshot() as id`;
        const snapshot = exported?.id ?? '';
        await job.seams.afterSnapshot?.();
        const tables = await countTables(tx);
        const schema = await schemaStamp(tx);
        if (schema.applied > expected) {
          throw new EngineError('newer_version', EXPORT_WORDS.newer, [
            `the data has ${String(schema.applied)} migrations; this version has ${String(expected)}`,
          ]);
        }
        const chain = await verifyAuditChain(atSnapshot(audit.db, snapshot), job.now());
        if (!chain.ok) {
          const broken = chain.firstBroken;
          throw new EngineError('internal', EXPORT_WORDS.brokenChain, [
            broken === null
              ? 'Verify calls the audit chain broken'
              : `Verify calls the audit chain broken at event ${String(broken.id)} (${broken.problem})`,
          ]);
        }
        const files = await reader.check(await referencedFiles(tx));
        const [size] = await tx<{ n: string }[]>`
          select pg_database_size(current_database())::bigint as n`;
        job.phase('snapshot');

        const estimate =
          Number(size?.n ?? 0) +
          files.reduce((sum, file) => sum + file.bytes, 0) +
          keyEntry.length +
          OVERHEAD_BYTES;
        const free =
          job.seams.freeBytes === undefined
            ? await statfs(out).then((stats) => stats.bavail * stats.bsize)
            : await job.seams.freeBytes(out);
        if (free < estimate * 1.1) {
          throw new EngineError('place_full', MESSAGES.place_full, [
            `${out} has ${String(free)} bytes free; the export needs about ${String(Math.ceil(estimate * 1.1))}`,
          ]);
        }

        const { createdAt, name } = freeName(out, job.now());
        const backupId = randomUUID();
        const partial = join(out, `${name}.partial`);
        written.partial = partial;
        const dump = (job.seams.startTool ?? startTool)(
          pgTool(bin, 'pg_dump'),
          ['--format=custom', `--snapshot=${snapshot}`, ...loginArgs(login, login.database)],
          { env: toolEnv(login, job.env), stdin: false },
        );
        async function* database(): AsyncIterable<Buffer> {
          let first = true;
          for await (const part of dump.child.stdout ?? noBytes()) {
            if (first) {
              first = false;
              job.phase('writing');
            }
            yield part as Buffer;
          }
          const { code, said } = await dump.exited;
          if (code !== 0 || first) {
            throw new EngineError('internal', MESSAGES.internal, [
              `pg_dump ended with ${code === null ? 'no exit code' : `exit ${String(code)}`}`,
              ...said,
            ]);
          }
        }
        try {
          const { bytes } = await writeBackupFile(partial, {
            fixed: {
              backupId,
              installId: randomUUID(),
              createdAt: createdAt.toISOString(),
              kind: 'manual',
              rampartVersion: version,
              schema,
            },
            keys: keys.slots,
            content: {
              manifest: {
                format: 1,
                backupId,
                rampartVersion: version,
                schema,
                tables,
                files,
                database: { tool: 'pg_dump', format: 'custom' },
              },
              database: database(),
              file: (key) => reader.read(key),
              key: keyEntry,
            },
          });
          return { createdAt, name, partial, backupId, bytes, tables, files, chain };
        } finally {
          if (dump.child.exitCode === null) dump.child.kill();
          await dump.exited;
        }
      });
    } finally {
      await audit.close();
    }

    // The whole file is read back, with the keys just made, before it becomes a backup.
    job.phase('verifying');
    const [sheet, password] = keys.slots;
    try {
      const summary = await verifyBackup(made.partial, {
        method: 'lock',
        lock: {
          password: {
            id: password?.id ?? '',
            kdf: password?.kdf ?? newKdf(),
            kek: password?.kek.toString('hex') ?? '',
          },
          sheet:
            sheet === undefined
              ? null
              : { id: sheet.id, kdf: sheet.kdf, kek: sheet.kek.toString('hex') },
        },
      });
      if (summary.manifest.backupId !== made.backupId) throw new Error('another backup');
    } catch (error) {
      throw new EngineError('backup_damaged', WORDS.notKept, [`verifying: ${detailOf(error)}`]);
    }

    const unlock = join(out, `${made.name}.unlock.txt`);
    await writeLockedText(unlock, unlockText(made.name, made.createdAt.toISOString(), keys));
    written.unlock = unlock;
    await rename(made.partial, join(out, made.name));
    finished = true;
    return {
      file: made.name,
      backupId: made.backupId,
      bytes: made.bytes,
      tables: made.tables,
      files: made.files.length,
      audit: { checked: made.chain.checked, headHash: made.chain.headHash },
    };
  } catch (error) {
    if (errnoOf(error) === 'ENOSPC') {
      throw new EngineError('place_full', MESSAGES.place_full, [`${out}: ${detailOf(error)}`]);
    }
    if (error instanceof BackupError && error.code === 'backup_damaged') {
      throw new EngineError('backup_damaged', WORDS.notKept, [`writing: ${error.detail}`]);
    }
    throw error;
  } finally {
    if (!finished) {
      for (const path of [written.partial, written.unlock]) {
        if (path !== null) await rm(path, { force: true }).catch(() => undefined);
      }
    }
    await handle.close();
  }
}

// ---------- the command line ----------

/** The flags, or what was wrong with them. */
function parseExportArgs(args: readonly string[]): ExportRequest | string {
  let tokens;
  let values: Record<string, string | boolean | undefined>;
  try {
    ({ tokens, values } = parseArgs({
      args: [...args],
      strict: false,
      allowPositionals: true,
      tokens: true,
      options: { out: { type: 'string' }, 'pg-bin': { type: 'string' } },
    }));
  } catch (error) {
    return detailOf(error);
  }
  for (const token of tokens) {
    if (token.kind === 'option' && token.name !== 'out' && token.name !== 'pg-bin') {
      return `export takes no --${token.name}`;
    }
    if (token.kind === 'positional') return 'export takes no other arguments';
  }
  const out = values.out;
  if (typeof out !== 'string' || !absolute(out)) return '--out must be an absolute folder';
  const pgBin = values['pg-bin'];
  if (pgBin === undefined) return { out };
  if (typeof pgBin !== 'string' || !absolute(pgBin)) return '--pg-bin must be an absolute folder';
  return { out, pgBin };
}

/** `text` with every secret the export knows of blanked out. */
function blank(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of secrets) {
    if (secret.length >= 4) out = out.split(secret).join('***');
  }
  return out;
}

/** Any failure as the engine's error: its own, a backup error by code, the rest `internal`. */
function asEngineError(error: unknown): EngineError {
  if (error instanceof EngineError) return error;
  if (error instanceof BackupError) {
    return new EngineError(error.code, MESSAGES[error.code], [`${error.code}: ${error.detail}`]);
  }
  return new EngineError('internal', MESSAGES.internal, [detailOf(error)]);
}

/**
 * `node backup.js export <args>`: runs the export, prints its progress and its one last JSON
 * line, writes `Details:` to stderr, and returns the exit code. It keeps no log: it has no data
 * folder to keep one in.
 */
export async function runExportCli(
  args: readonly string[],
  io: CliIo,
  seams: ExportSeams = {},
): Promise<number> {
  const job: ExportJob = {
    env: io.env,
    seams,
    now: seams.now ?? (() => new Date()),
    phase: (name) => {
      io.out(JSON.stringify({ phase: name }));
    },
    details: [],
    secrets: [],
  };
  let answer: ExportAnswer;
  let details: string[];
  const request = parseExportArgs(args);
  if (typeof request === 'string') {
    answer = { ok: false, command: 'export', code: 'internal', message: WORDS.wrongWay };
    details = [request, EXPORT_USAGE];
  } else {
    try {
      const result = await exportBackup(request, job);
      answer = { ok: true, command: 'export', result };
      details = job.details;
    } catch (error) {
      const failure = asEngineError(error);
      answer = { ok: false, command: 'export', code: failure.code, message: failure.message };
      details = [...failure.details, ...job.details];
    }
  }
  for (const detail of details) io.err(`Details: ${blank(detail, job.secrets)}`);
  io.out(JSON.stringify(answer));
  return answer.ok ? 0 : 1;
}
