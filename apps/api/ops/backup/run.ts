import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { readFile, rename, rm, stat, statfs } from 'node:fs/promises';
import { join } from 'node:path';
import type postgres from 'postgres';
import type { BackupKind, EngineResult } from '../../src/contract';
import { rememberKeyFile } from '../../src/security/secret-values';
import {
  EngineError,
  MESSAGES,
  WORDS,
  backupLogin,
  connect,
  detailOf,
  placeFrom,
  rampartVersion,
  reachable,
  requireLock,
  stopIfAborted,
  type EngineJob,
} from './engine';
import { BackupError, HEX_64, backupFileName, type BackupManifest } from './format';
import type { BackupLock } from './lock-file';
import { loginArgs, pgBinDir, pgTool, startTool, toolEnv } from './pg-tools';
import { keepNewest } from './retention';
import type { SlotKey } from './slots';
import { updateEngineState } from './state';
import { verifyBackup, writeBackupFile } from './stream';

/**
 * `run --reason daily|manual|update` (contract "The engine"): one backup of this install, in
 * the place `ops_settings.backupPlace` names.
 *
 * 1. It needs this computer's keys with an active Recovery Sheet, the place, and the place
 *    reachable; otherwise `not_set_up` or `place_unreachable`, before anything is written.
 * 2. In one REPEATABLE READ, READ ONLY transaction it exports its snapshot, counts every table in
 *    it, reads the migrations' stamp and the files the rows name, and estimates the size. Free
 *    space below the estimate × 1.1 is `place_full`.
 * 3. `pg_dump -Fc --snapshot=<id>` streams the same snapshot, so writes made meanwhile are in
 *    neither the counts nor the dump. The dump, each referenced file and `rampart-secret.key`
 *    are written to `<name>.partial` (E1's format 1, locked with the stored keys: no scrypt), the
 *    whole file is read back and checked, and only then renamed.
 * 4. The newest 14 of this install's good backups are kept (`retention.ts`), and the state
 *    records the good backup.
 *
 * A failure at any step removes what it wrote. A stopped parent stops it the same way.
 */

/** A table as the manifest and staged.json name it: `table` in public, else `schema.table`. */
const TABLE_NAME = /^(?:[a-z_][a-z0-9_]{0,62}\.)?[a-z_][a-z0-9_]{0,62}$/;

/** Room kept beyond the estimate: the header, the entries' framing and every chunk's tag. */
const OVERHEAD_BYTES = 1024 * 1024;

type Tx = postgres.TransactionSql;

/** Every table in the snapshot with its row count, named as the manifest names them. */
export async function countTables(sql: postgres.Sql | Tx): Promise<Record<string, number>> {
  const tables = await sql<{ schema: string; name: string }[]>`
    select n.nspname as schema, c.relname as name
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where c.relkind in ('r', 'p') and c.relpersistence <> 't'
      and n.nspname not in ('pg_catalog', 'information_schema')
      and n.nspname not like 'pg\_toast%' and n.nspname not like 'pg\_temp%'
      and not exists (
        select 1 from pg_depend d
        where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'e')
    order by n.nspname, c.relname`;
  const counts: Record<string, number> = {};
  for (const { schema, name } of tables) {
    const key = schema === 'public' ? name : `${schema}.${name}`;
    if (!TABLE_NAME.test(key)) {
      throw new EngineError('internal', MESSAGES.internal, [
        `the table ${JSON.stringify(key)} has a name Rampart doesn't make`,
      ]);
    }
    // Checked identifiers, so they can be spliced in.
    const [row] = await sql.unsafe<{ n: string }[]>(
      `select count(*)::bigint as n from "${schema}"."${name}"`,
    );
    counts[key] = Number(row?.n ?? 0);
  }
  return counts;
}

/** The migrations the database records: how many, and the SHA-256 of their hashes in order. */
export async function schemaStamp(tx: Tx): Promise<BackupManifest['schema']> {
  const [present] = await tx<{ found: boolean }[]>`
    select to_regclass('drizzle.__drizzle_migrations') is not null as found`;
  const hashes =
    present?.found === true
      ? (
          await tx<{ hash: string }[]>`
            select hash from drizzle.__drizzle_migrations order by created_at, id`
        ).map(({ hash }) => hash)
      : [];
  return {
    applied: hashes.length,
    hash: createHash('sha256').update(hashes.join('\n')).digest('hex'),
  };
}

/**
 * The stored files the rows name: evidence and policy versions, by storage key. A key names the
 * bytes the store holds, which are a sealed CUI file's ciphertext rather than its plaintext (whose
 * hash is the row's sha256), so each file is packed, and checked, as the bytes it is.
 */
export async function referencedFiles(tx: Tx): Promise<string[]> {
  const [found] = await tx<{ evidence: boolean; policy: boolean }[]>`
    select to_regclass('public.evidence_version') is not null as evidence,
      to_regclass('public.policy_version') is not null as policy`;
  const parts: string[] = [];
  if (found?.evidence === true) {
    parts.push('select storage_key from evidence_version where storage_key is not null');
  }
  if (found?.policy === true) parts.push('select storage_key from policy_version');
  if (parts.length === 0) return [];
  const rows = await tx.unsafe<{ storage_key: string }[]>(`${parts.join(' union ')} order by 1`);
  return rows.map(({ storage_key: key }) => key).filter((key) => HEX_64.test(key));
}

/** `path`'s SHA-256 and size, or null when it can't be read. */
async function hashFile(path: string): Promise<{ sha256: string; bytes: number } | null> {
  try {
    const hash = createHash('sha256');
    let bytes = 0;
    for await (const part of createReadStream(path)) {
      const chunk = part as Buffer;
      hash.update(chunk);
      bytes += chunk.length;
    }
    return { sha256: hash.digest('hex'), bytes };
  } catch {
    return null;
  }
}

/**
 * The referenced files that are there and whole, in storage-key order: each key is its stored
 * bytes' SHA-256. One missing or changed on disk is left out and named in the log: the backup
 * still holds everything else.
 */
async function storedFiles(job: EngineJob, keys: string[]): Promise<BackupManifest['files']> {
  const files: BackupManifest['files'] = [];
  for (const key of keys) {
    stopIfAborted(job);
    const found = await hashFile(join(job.paths.files, key.slice(0, 2), key));
    if (found === null) job.details.push(`a stored file is missing: ${key}`);
    else if (found.sha256 !== key) job.details.push(`a stored file has changed: ${key}`);
    else files.push(found);
  }
  return files;
}

async function freeSpace(job: EngineJob, folder: string): Promise<number> {
  if (job.ctx.freeBytes !== undefined) return job.ctx.freeBytes(folder);
  const stats = await statfs(folder);
  return stats.bavail * stats.bsize;
}

/** A name not yet taken in `place` (two backups in one second take the next second). */
function freeName(place: string, at: Date): { createdAt: Date; name: string } {
  for (let shift = 0; ; shift += 1) {
    const createdAt = new Date(Math.floor(at.getTime() / 1000) * 1000 + shift * 1000);
    const name = backupFileName(createdAt);
    if (!existsSync(join(place, name)) && !existsSync(join(place, `${name}.partial`))) {
      return { createdAt, name };
    }
  }
}

function slotKeys(lock: BackupLock): SlotKey[] {
  const { sheet, password } = lock;
  if (sheet === null) throw new EngineError('not_set_up', WORDS.noSheet);
  return [
    { method: 'sheet', id: sheet.id, kdf: sheet.kdf, kek: Buffer.from(sheet.kek, 'hex') },
    {
      method: 'password',
      id: password.id,
      kdf: password.kdf,
      kek: Buffer.from(password.kek, 'hex'),
    },
  ];
}

/** Nothing to read. */
async function* emptyStream(): AsyncIterable<Buffer> {}

/** `source` as it reads, stopping when the job is aborted. */
async function* watched(job: EngineJob, source: AsyncIterable<unknown>): AsyncIterable<Buffer> {
  for await (const part of source) {
    stopIfAborted(job);
    yield part as Buffer;
  }
  stopIfAborted(job);
}

export async function runBackup(job: EngineJob, reason: BackupKind): Promise<EngineResult<'run'>> {
  const lock = await requireLock(job.paths, true);
  const keys = slotKeys(lock);
  const login = await backupLogin(job);
  let key: Buffer;
  try {
    key = await readFile(job.paths.secretKey);
  } catch (error) {
    throw new EngineError('not_set_up', WORDS.notInstalled, [
      `key\\rampart-secret.key: ${detailOf(error)}`,
    ]);
  }
  // The log guard hides the key from every line written after this.
  rememberKeyFile(key);
  const version = await rampartVersion(job.paths);
  const handle = await connect(login);
  // Set inside the transaction: the .partial being written, until it is renamed or removed.
  const progress: { partial: string | null; finished: boolean } = {
    partial: null,
    finished: false,
  };
  try {
    const place = (await placeFrom(handle)).path;
    await reachable(place);
    stopIfAborted(job);
    const bin = pgBinDir({
      ...(job.ctx.pgBin === undefined ? {} : { pgBin: job.ctx.pgBin }),
      env: job.env,
    });

    const written = await handle.sql.begin(
      'isolation level repeatable read read only',
      async (tx) => {
        const [exported] = await tx<{ id: string }[]>`select pg_export_snapshot() as id`;
        const snapshot = exported?.id ?? '';
        const tables = await countTables(tx);
        const schema = await schemaStamp(tx);
        const files = await storedFiles(job, await referencedFiles(tx));
        const [size] = await tx<{ n: string }[]>`
          select pg_database_size(current_database())::bigint as n`;
        await job.phase('snapshot');
        await job.ctx.afterSnapshot?.();
        stopIfAborted(job);

        // Room for the dump (at most the database's size), the files and the key, and then some.
        const estimate =
          Number(size?.n ?? 0) +
          files.reduce((sum, file) => sum + file.bytes, 0) +
          key.length +
          OVERHEAD_BYTES;
        const free = await freeSpace(job, place);
        if (free < estimate * 1.1) {
          throw new EngineError('place_full', MESSAGES.place_full, [
            `${place} has ${String(free)} bytes free; the backup needs about ${String(Math.ceil(estimate * 1.1))}`,
          ]);
        }

        const { createdAt, name } = freeName(place, job.now());
        const backupId = randomUUID();
        const partial = join(place, `${name}.partial`);
        progress.partial = partial;
        const dump = startTool(
          pgTool(bin, 'pg_dump'),
          ['--format=custom', `--snapshot=${snapshot}`, ...loginArgs(login, login.database)],
          { env: toolEnv(login, job.env), stdin: false, signal: job.signal },
        );
        async function* database(): AsyncIterable<Buffer> {
          let first = true;
          for await (const part of watched(job, dump.child.stdout ?? emptyStream())) {
            if (first) {
              first = false;
              await job.phase('writing');
              stopIfAborted(job);
            }
            yield part;
          }
          const { code, said } = await dump.exited;
          stopIfAborted(job);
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
              installId: lock.installId,
              createdAt: createdAt.toISOString(),
              kind: reason,
              rampartVersion: version,
              schema,
            },
            keys,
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
              file: (sha256) =>
                watched(job, createReadStream(join(job.paths.files, sha256.slice(0, 2), sha256))),
              key,
            },
          });
          return { createdAt, name, partial, backupId, bytes, tables, files };
        } finally {
          // A dump still running (the write failed part way) is stopped.
          if (dump.child.exitCode === null) dump.child.kill();
          await dump.exited;
        }
      },
    );

    // The whole file is read back before it becomes a backup.
    await job.phase('verifying');
    try {
      const summary = await verifyBackup(written.partial, { method: 'lock', lock });
      if (summary.manifest.backupId !== written.backupId) throw new Error('another backup');
    } catch (error) {
      throw new EngineError('backup_damaged', WORDS.notKept, [`verifying: ${detailOf(error)}`]);
    }
    stopIfAborted(job);
    const final = join(place, written.name);
    await rename(written.partial, final);
    progress.finished = true;
    progress.partial = null;

    // Keeping 14 never fails a good backup: a problem is only logged.
    try {
      const kept = await keepNewest(place, lock, written.name, job.now());
      for (const name of [...kept.removed, ...kept.partialsRemoved])
        job.details.push(`removed ${name}`);
    } catch (error) {
      job.details.push(`keeping 14: ${detailOf(error)}`);
    }

    const at = written.createdAt.toISOString();
    const bytes = (await stat(final)).size;
    await updateEngineState(job.paths.state, (state) => ({
      ...state,
      lastBackup: {
        at,
        outcome: 'ok',
        kind: reason,
        file: written.name,
        bytes,
        code: null,
        message: null,
      },
      lastGood: { at, file: written.name, backupId: written.backupId },
    }));
    return { file: written.name, backupId: written.backupId, bytes };
  } catch (error) {
    if (error instanceof BackupError && error.code === 'backup_damaged' && !progress.finished) {
      throw new EngineError('backup_damaged', WORDS.notKept, [`writing: ${error.detail}`]);
    }
    throw error;
  } finally {
    if (progress.partial !== null)
      await rm(progress.partial, { force: true }).catch(() => undefined);
    await handle.close();
  }
}
