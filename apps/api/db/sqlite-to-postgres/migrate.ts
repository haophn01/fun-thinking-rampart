import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verifyAuditChain } from '../../src/audit/chain';
import type { Config, S3Config } from '../../src/config';
import { openPgDb, readTx, type PgHandle } from '../../src/db';
import { describeUrl } from '../../src/security/database-url';
import { createS3Store } from '../../storage';
import { runPgMigrations } from '../pg/migrate';
import {
  checkBucket,
  moveFiles,
  reverifyFiles,
  type Describe,
  type MigrationStore,
} from './bucket';
import { copyRows } from './copy';
import { describeError, Scrubber } from './errors';
import { checkKey } from './key';
import { Refusal } from './refusal';
import {
  chainLine,
  failed,
  filesLine,
  keyLine,
  nextIdsLine,
  NOTHING_WRITTEN,
  NOTHING_WRITTEN_SOURCE_CHANGED,
  NOTHING_WRITTEN_SOURCE_UNREAD,
  RESULT_CHECK_OK,
  RESULT_OK,
  ROWS_STAY,
  schemaLine,
  SOURCE_UNCHANGED,
  sourceLine,
  tableLine,
  targetLine,
} from './report';
import {
  copySource,
  hashSource,
  inspectCopy,
  sameSource,
  type SourceFiles,
  type SourceInspection,
} from './source';
import { assertEmpty, checkTargetShape, compareTables, readNextIds } from './target';

// The tool's run, in its phases: the source; the key; an empty target, then one signed HEAD of
// the bucket; with --check, stop; the app's migrations and the schema compare; the files; the
// transaction; the verify after the commit, on a new pool; the source's hash. One report line
// as each step ends; a failure prints the lines so far, then `RESULT: FAILED: <reason>`.

export type { MigrationStore } from './bucket';

/** Where the test hook is called: after each phase, after each table, and before the commit. */
export type HookPoint =
  | 'source'
  | 'key'
  | 'target'
  | 'schema'
  | 'files'
  | `table:${string}`
  | 'before-commit'
  | 'committed'
  | 'verified';

export interface MigrateOptions {
  /** `--sqlite`: the old app's SQLite file, only read. */
  sqlitePath: string;
  /** `--files`: the old app's files folder, only read. */
  filesPath: string;
  /** `--check`: every check, and nothing written. */
  check: boolean;
  /** `DATABASE_URL` and the `S3_` settings (both required), and the key by the app's rule. */
  config: Pick<Config, 'databaseUrl' | 's3' | 'hosted' | 'secretKeyHex' | 'secretKeyPath'>;
  /** Each report line, as it is ready. */
  print: (line: string) => void;
  // Test seams. They come only from code, never from the environment, so no setting skips a check.
  /** The bucket; the app's S3 store on `config.s3` by default. */
  store?: MigrationStore;
  /** The clock Verify stamps its answer with. */
  now?: () => Date;
  /** Called between phases; a throw there is a failure like any other. */
  hook?: (point: HookPoint) => Promise<void>;
  /** Where the work folder `rampart-migrate-*` is made; the OS temp folder by default. */
  tempRoot?: string;
}

export interface MigrateResult {
  /** True only after `RESULT: OK` (or, with --check, `RESULT: CHECK OK`): exit 0. */
  ok: boolean;
}

interface Verified {
  databaseUrl: string;
  source: SourceInspection;
  nextIds: ReadonlyMap<string, number>;
  store: MigrationStore;
  now: () => Date;
  print: (line: string) => void;
  describe: Describe;
}

/**
 * The tool's pools run without the app's time limits (0 turns each off): its one transaction can
 * sit between statements while it checks, and a statement over a large table can take longer
 * than a request ever should. The migrations keep none either, on their own connection.
 */
const NO_TIME_LIMITS = { statementTimeoutMs: 0, idleInTransactionTimeoutMs: 0 } as const;

const sameIds = (a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>) =>
  a.size === b.size && [...a].every(([table, id]) => b.get(table) === id);

const somethingElseWrote =
  'something else wrote to the target, so run again into a new, empty database';

/**
 * Phase 8: on a new pool, every table's rows against the source's again, the next ids, every
 * object in the bucket, and the app's own `verifyAuditChain`. A difference now means something
 * else wrote: the run fails, and the next one needs a new empty database.
 */
async function verifyAfterCommit({
  databaseUrl,
  source,
  nextIds,
  store,
  now,
  print,
  describe,
}: Verified): Promise<void> {
  const verifier = openPgDb(databaseUrl, { max: 1, ...NO_TIME_LIMITS });
  try {
    const results = await readTx(verifier.db, (tx) => compareTables(tx, source.digests));
    for (const result of results) print(tableLine(result));
    const differ = results.filter((result) => !result.match).map((result) => result.name);
    if (differ.length > 0) {
      throw new Refusal(
        `after the commit, the rows in ${differ.join(', ')} differ from the source: ${somethingElseWrote}`,
      );
    }
    const next = await readNextIds(verifier.db);
    if (!sameIds(next, nextIds)) {
      throw new Refusal(
        `after the commit, an identity moved past the id set for it: ${somethingElseWrote}`,
      );
    }
    print(nextIdsLine(next));
    print(filesLine(await reverifyFiles(store, source.stored, describe)));
    const verify = await verifyAuditChain(verifier.db, now());
    if (
      !verify.ok ||
      verify.total !== source.chain.events ||
      verify.headHash !== source.chain.head
    ) {
      const broken = verify.firstBroken;
      throw new Refusal(
        broken === null
          ? `after the commit, Verify finds ${String(verify.total)} events, not the ${String(source.chain.events)} copied, or another head: ${somethingElseWrote}`
          : `after the commit, Verify finds the audit chain broken at event ${String(broken.id)} (${broken.problem}): ${somethingElseWrote}`,
      );
    }
    print(chainLine(verify, source.chain.kind === 'legacy' ? source.chain.events : 0));
  } finally {
    await verifier.close();
  }
}

/** The settings the run needs, or an Error: the CLI refuses without them before calling this. */
function requiredSettings(config: MigrateOptions['config']): { databaseUrl: string; s3: S3Config } {
  if (config.databaseUrl === null || config.s3 === null) {
    throw new Error('DATABASE_URL and the S3_ settings are both required');
  }
  return { databaseUrl: config.databaseUrl, s3: config.s3 };
}

/**
 * Copies the SQLite install at `sqlitePath` (with its files at `filesPath`) into the empty
 * Postgres at `DATABASE_URL` and the bucket, then verifies it. `ok` only when every check
 * matched; whatever happens, the work folder (which holds a copy of the data) is removed.
 */
export async function migrateSqliteToPostgres(options: MigrateOptions): Promise<MigrateResult> {
  const { sqlitePath, filesPath, config, print } = options;
  const { databaseUrl, s3 } = requiredSettings(config);
  const hook = options.hook ?? (() => Promise.resolve());
  const now = options.now ?? (() => new Date());
  const scrubber = new Scrubber(databaseUrl, [s3.secretAccessKey]);
  const describe: Describe = (error) => describeError(error, scrubber);

  let workDir: string | null = null;
  let files: SourceFiles | null = null;
  let source: SourceInspection | null = null;
  let pool: PgHandle | null = null;
  let committed = false;
  /** Closes the copy and the pool and removes the work folder; false if the folder stays. */
  const cleanUp = async (): Promise<boolean> => {
    source?.close();
    source = null;
    const closing = pool;
    pool = null;
    await closing?.close();
    if (workDir === null) return true;
    try {
      rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      return true;
    } catch {
      return false;
    }
  };
  const workFolderStays = () =>
    `The work folder ${workDir ?? ''} could not be removed: delete it, since it holds a copy of the data.`;

  try {
    // 1. The source: the Source line once it is copied, the Schema line once the copy's schema
    // passed, then the values, the audit chain and the stored files.
    workDir = mkdtempSync(join(options.tempRoot ?? tmpdir(), 'rampart-migrate-'));
    const copied = copySource(sqlitePath, workDir);
    files = copied.files;
    print(sourceLine(copied.files));
    const inspected = inspectCopy({
      sqlitePath,
      filesPath,
      ...copied,
      onSchema: (level) => {
        print(schemaLine(level));
      },
    });
    source = inspected;
    scrubber.addSource(inspected.db);
    await hook('source');

    // 2. The key.
    const { key, check } = checkKey(inspected, config);
    scrubber.addKey(key);
    print(keyLine(check));
    await hook('key');

    // 3. An empty target, then one signed HEAD of the bucket.
    const target = openPgDb(databaseUrl, { max: 2, ...NO_TIME_LIMITS });
    pool = target;
    try {
      await assertEmpty(target.db, databaseUrl);
    } catch (error) {
      if (error instanceof Refusal) throw error;
      throw new Refusal(
        `can't reach the target database ${describeUrl(databaseUrl)}: ${describe(error)}`,
      );
    }
    const store = options.store ?? createS3Store(s3);
    await checkBucket(store, s3, describe);
    print(targetLine(databaseUrl, s3));
    await hook('target');

    // 4. With --check, stop: nothing was written.
    if (options.check) {
      if (!(await cleanUp())) print(workFolderStays());
      print(RESULT_CHECK_OK);
      return { ok: true };
    }

    // 5. The app's migrations, then the schema compare.
    await runPgMigrations(databaseUrl);
    await checkTargetShape(inspected.db, target.sql);
    await hook('schema');

    // 6. The files, before Postgres, as uploads do.
    await moveFiles(store, inspected.stored, describe);
    await hook('files');

    // 7. The transaction.
    const nextIds = await copyRows({
      db: target.db,
      databaseUrl,
      source: inspected,
      sqlitePath,
      hook,
    });
    committed = true;
    await hook('committed');

    // 8. The verify after the commit, on a new pool.
    await verifyAfterCommit({
      databaseUrl,
      source: inspected,
      nextIds,
      store,
      now,
      print,
      describe,
    });
    await hook('verified');

    // 9. The source's hash, and the work folder removed.
    if (!sameSource(inspected.files, hashSource(sqlitePath))) {
      throw new Refusal(
        'the source changed during the run: stop the old app, then use a new empty database',
      );
    }
    print(SOURCE_UNCHANGED);
    if (!(await cleanUp())) print(workFolderStays());
    print(RESULT_OK);
    return { ok: true };
  } catch (error) {
    // A refusal is the tool's own text, built from names, keys, paths and file hashes; any error
    // it quotes went through `describe` already. Anything else is described, scrubbed, here.
    if (error instanceof Refusal) {
      for (const detail of error.details) print(`  ${detail}`);
      print(failed(error.reason));
    } else {
      print(failed(describe(error)));
    }
    print(committed ? ROWS_STAY : nothingWritten(files, sqlitePath));
    if (!(await cleanUp())) print(workFolderStays());
    return { ok: false };
  } finally {
    await cleanUp();
  }
}

/** The tail of a failure before any commit: whether the source is still what was read. */
function nothingWritten(files: SourceFiles | null, sqlitePath: string): string {
  if (files === null) return NOTHING_WRITTEN_SOURCE_UNREAD;
  let now: SourceFiles | null;
  try {
    now = hashSource(sqlitePath);
  } catch {
    return NOTHING_WRITTEN_SOURCE_UNREAD;
  }
  return sameSource(files, now) ? NOTHING_WRITTEN : NOTHING_WRITTEN_SOURCE_CHANGED;
}
