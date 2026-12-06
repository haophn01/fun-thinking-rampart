import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { join } from 'node:path';
import type { EngineResult } from '../../src/contract';
import { verifyAuditChain } from '../../src/audit/chain';
import type { PgHandle } from '../../db/pg/client';
import {
  EngineError,
  MESSAGES,
  WORDS,
  backupLogin,
  connect,
  detailOf,
  placeFrom,
  reachable,
  requireLock,
  stopIfAborted,
  type EngineJob,
} from './engine';
import { listBackups } from './folder';
import { BackupError, type BackupManifest } from './format';
import { loginArgs, pgBinDir, pgTool, startTool, toolEnv, type ToolRun } from './pg-tools';
import { countTables } from './run';
import { updateEngineState } from './state';
import { openBackup } from './stream';

/**
 * `test`, the weekly test restore (contract "The engine"): proves the newest good backup can be
 * put back. It opens that backup with this computer's stored keys, drops any scratch database a
 * stopped test left, and streams the dump straight into `pg_restore --no-owner --no-privileges
 * --exit-on-error` on a new `rampart_restore_test_<8 hex>`, made and owned by the backup role
 * (never a superuser). Then every table's count must be the manifest's, the audit chain must
 * verify, and every file entry must match its hash (the reader checks each as it goes). The
 * scratch database is dropped whatever happens. Nothing of the shop's own data is touched.
 */

const SCRATCH_PREFIX = 'rampart_restore_test_';
const SCRATCH = /^rampart_restore_test_[0-9a-f]{8}$/;

/** Fails the test: the backup isn't what it says. */
function damaged(details: string[]): EngineError {
  return new EngineError('backup_damaged', WORDS.testFailed, details);
}

/** Writes `bytes` to pg_restore's input, waiting while its pipe is full. */
async function feed(run: ToolRun, bytes: Buffer): Promise<void> {
  const input = run.child.stdin;
  if (input === null || input.destroyed || input.writableEnded) {
    throw damaged(['pg_restore stopped reading the dump']);
  }
  if (input.write(bytes)) return;
  const ended = run.exited.then(() => {
    throw damaged(['pg_restore stopped reading the dump']);
  });
  await Promise.race([once(input, 'drain'), ended]);
}

/** Drops each scratch database the backup role owns: a stopped test's, or this one's. */
async function dropScratch(handle: PgHandle, names: readonly string[]): Promise<void> {
  for (const name of names) {
    if (!SCRATCH.test(name)) continue;
    await handle.sql.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  }
}

export async function testNewest(job: EngineJob): Promise<EngineResult<'test'>> {
  const lock = await requireLock(job.paths, false);
  const login = await backupLogin(job);
  const handle = await connect(login);
  let scratch: string | null = null;
  try {
    const place = (await placeFrom(handle)).path;
    await reachable(place);
    const newest = (await listBackups(place, lock))
      .filter(
        (backup) =>
          backup.installId === lock.installId &&
          backup.opensHere &&
          !backup.damaged &&
          backup.backupId !== null,
      )
      .sort(
        (a, b) =>
          Date.parse(b.createdAt ?? '') - Date.parse(a.createdAt ?? '') ||
          b.fileName.localeCompare(a.fileName),
      )[0];
    if (newest === undefined) throw new EngineError('not_found', WORDS.nothingToTest);
    job.testing = newest.backupId;

    // A stopped test's scratch databases go first.
    const stale = await handle.sql<{ name: string }[]>`
      select datname as name from pg_database
      where datname like 'rampart\_restore\_test\_%'
        and datdba = (select oid from pg_roles where rolname = current_user)`;
    await dropScratch(
      handle,
      stale.map(({ name }) => name),
    );
    stopIfAborted(job);

    scratch = `${SCRATCH_PREFIX}${randomBytes(4).toString('hex')}`;
    await handle.sql.unsafe(
      `CREATE DATABASE "${scratch}" TEMPLATE template0 ENCODING 'UTF8' LOCALE 'C'`,
    );
    await job.phase('restoring');

    const bin = pgBinDir({
      ...(job.ctx.pgBin === undefined ? {} : { pgBin: job.ctx.pgBin }),
      env: job.env,
    });
    const opened = await openBackup(join(place, newest.fileName), { method: 'lock', lock });
    let manifest: BackupManifest | null = null;
    let restore: ToolRun | null = null;
    let files = 0;
    try {
      for await (const event of opened.entries) {
        stopIfAborted(job);
        if (event.type === 'manifest') manifest = event.manifest;
        if (event.type === 'start' && event.kind === 'database') {
          restore = startTool(
            pgTool(bin, 'pg_restore'),
            ['--no-owner', '--no-privileges', '--exit-on-error', ...loginArgs(login, scratch)],
            { env: toolEnv(login, job.env), stdin: true, signal: job.signal },
          );
          // A pipe it stops reading reports through its exit code, not as a crash here.
          restore.child.stdin?.on('error', () => undefined);
          // Nothing it prints is needed: dropped as it comes, so it never waits on a full pipe.
          restore.stdout.resume();
        }
        if (event.type === 'data' && event.kind === 'database' && restore !== null) {
          await feed(restore, event.bytes);
        }
        if (event.type === 'end' && event.kind === 'database' && restore !== null) {
          restore.child.stdin?.end();
          const { code, said } = await restore.exited;
          stopIfAborted(job);
          if (code !== 0) {
            throw damaged([
              `pg_restore ended with ${code === null ? 'no exit code' : `exit ${String(code)}`}`,
              ...said,
            ]);
          }
        }
        if (event.type === 'end' && event.kind === 'file') files += 1;
      }
    } finally {
      if (restore !== null && restore.child.exitCode === null) {
        restore.child.kill();
        await restore.exited;
      }
    }
    if (manifest === null) throw damaged(['the backup has no manifest']);

    // Every table's count is the manifest's, and the audit chain holds.
    await job.phase('checking');
    const checked = await connect(login, scratch);
    try {
      const counts = await countTables(checked.sql);
      const recorded = manifest.tables;
      const names = new Set([...Object.keys(counts), ...Object.keys(recorded)]);
      const wrong = [...names]
        .sort()
        .filter((name) => counts[name] !== recorded[name])
        .map(
          (name) =>
            `${name} has ${String(counts[name] ?? 'no')} rows, the backup recorded ${String(recorded[name] ?? 'none')}`,
        );
      if (wrong.length > 0) throw damaged(wrong);
      const audit = await verifyAuditChain(checked.db, job.now());
      if (!audit.ok) {
        throw damaged([
          `the audit log breaks at event ${String(audit.firstBroken?.id ?? '?')} (${audit.firstBroken?.problem ?? '?'})`,
        ]);
      }
    } finally {
      await checked.close();
    }

    const at = job.now().toISOString();
    const backupId = manifest.backupId;
    await updateEngineState(job.paths.state, (state) => ({
      ...state,
      lastTest: { at, outcome: 'ok', backupId, code: null, message: null },
      lastGoodTest: { at, backupId },
    }));
    return { backupId, tables: Object.keys(manifest.tables).length, files };
  } catch (error) {
    if (error instanceof EngineError) throw error;
    if (job.signal.aborted) throw error;
    // The backup's own reader refused it part way: the backup is damaged.
    if (error instanceof BackupError) {
      throw damaged([detailOf(error)]);
    }
    throw new EngineError('internal', MESSAGES.internal, [detailOf(error)]);
  } finally {
    if (scratch !== null) {
      await dropScratch(handle, [scratch]).catch((error: unknown) => {
        job.details.push(`dropping ${scratch ?? ''}: ${detailOf(error)}`);
      });
    }
    await handle.close();
  }
}
