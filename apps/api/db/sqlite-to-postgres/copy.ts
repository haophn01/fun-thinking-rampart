import type Database from 'better-sqlite3';
import { writeTx, type AppDb, type AppTx } from '../../src/db';
import { isLockTimeout } from './errors';
import { Refusal } from './refusal';
import { tableLine } from './report';
import { sourceRows, type Cell } from './rows';
import { hashSource, sameSource, type SourceInspection } from './source';
import { TABLES, type TableSpec } from './tables';
import { assertEmpty, compareTables, setIdentities } from './target';

// The transaction (rules 3, 4 and 6): one `writeTx`, holding the app's write lock, re-checks that
// the target is empty, inserts every table in foreign-key order, checks every table's rows
// against the source, checks the source is unchanged, and sets the identities. Any failure rolls
// it all back, so a failed run leaves the target empty and runnable again.

/** Bind parameters per INSERT, under Postgres's limit of 65,535. */
const MAX_PARAMETERS = 65_000;

async function insertTable(
  tx: AppTx,
  copy: Database.Database,
  spec: TableSpec,
  fillChain: boolean,
): Promise<void> {
  const perBatch = Math.max(1, Math.floor(MAX_PARAMETERS / spec.columns.length));
  let batch: Record<string, Cell>[] = [];
  const flush = async () => {
    if (batch.length === 0) return;
    await tx.insert(spec.table).values(batch);
    batch = [];
  };
  for (const cells of sourceRows(copy, spec, fillChain)) {
    batch.push(
      Object.fromEntries(spec.columns.map((column, at) => [column.property, cells[at] ?? null])),
    );
    if (batch.length >= perBatch) await flush();
  }
  await flush();
}

export interface CopyInput {
  db: AppDb;
  databaseUrl: string;
  source: SourceInspection;
  sqlitePath: string;
  /** Test seam: after each table, and before the source is hashed for the commit. */
  hook: (point: `table:${string}` | 'before-commit') => Promise<void>;
}

/**
 * Copies every row in one transaction and returns each identity's next id. A lock wait past
 * `writeTx`'s 10 s refuses and writes nothing; a second run waits for the first and then finds
 * the target not empty.
 */
export async function copyRows({
  db,
  databaseUrl,
  source,
  sqlitePath,
  hook,
}: CopyInput): Promise<Map<string, number>> {
  try {
    return await writeTx(db, async (tx) => {
      await assertEmpty(tx, databaseUrl);
      for (const spec of TABLES) {
        await insertTable(tx, source.db, spec, source.chain.kind === 'legacy');
        await hook(`table:${spec.name}`);
      }
      const results = await compareTables(tx, source.digests);
      const differ = results.filter((result) => !result.match);
      if (differ.length > 0) {
        throw new Refusal(
          `the rows Postgres holds after the copy don't match the source in ${differ.map((result) => result.name).join(', ')}, so nothing was committed`,
          differ.map(tableLine),
        );
      }
      await hook('before-commit');
      if (!sameSource(source.files, hashSource(sqlitePath))) {
        throw new Refusal('the source changed during the run: stop the old app, then run again');
      }
      return setIdentities(tx, source.sequences);
    });
  } catch (error) {
    if (isLockTimeout(error)) {
      throw new Refusal(
        "the app's write lock on the target was held for more than 10 s: stop the app that uses it, then run again",
      );
    }
    throw error;
  }
}
