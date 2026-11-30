import type Database from 'better-sqlite3';
import { sql, type SQL, type SQLChunk } from 'drizzle-orm';
import type postgres from 'postgres';
import type { Queryable } from '../../src/db';
import { describeUrl } from '../../src/security/database-url';
import {
  compareShapes,
  PINNED_DIFFERENCES,
  readPgShape,
  readSqliteShape,
} from '../pg/testing/shape';
import { Refusal } from './refusal';
import type { TableResult } from './report';
import { addRow, emptyDigest, sameRows, type Cell, type TableDigest } from './rows';
import { POSTGRES_ONLY_TABLES, TABLE_NAMES, TABLES, type TableSpec } from './tables';

// The target (rules 4 and 9): it must be empty, its schema after the app's migrations must be
// the copy's but for the pinned differences, its rows are read back and compared by digest, and
// each identity is set past every id the source ever gave.

/** Every table of Rampart's: the 25 the tool copies, and the ones only Postgres has. */
const RAMPART_TABLES = new Set([...TABLE_NAMES, ...POSTGRES_ONLY_TABLES]);

/**
 * Rule 9: why the target isn't empty: each of Rampart's tables that holds rows (the Postgres-only
 * ones included), with its count, and any other table (or view) in `public`. A schema with no
 * rows, as an app start or a failed run leaves it, has none.
 */
export async function targetProblems(q: Queryable): Promise<string[]> {
  const relations = await q.execute<{ name: string }>(sql`
    select c.relname as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'f')
    order by c.relname collate "C"`);
  const problems: string[] = [];
  for (const { name } of relations) {
    if (!RAMPART_TABLES.has(name)) {
      problems.push(`table ${name} isn't one of Rampart's`);
      continue;
    }
    const [row] = await q.execute<{ n: number }>(
      sql`select count(*)::int as n from ${sql.identifier(name)}`,
    );
    const rows = row?.n ?? 0;
    if (rows > 0) problems.push(`table ${name} holds ${String(rows)} row${rows === 1 ? '' : 's'}`);
  }
  return problems;
}

/** Refuses, naming each table, unless the target is empty (rule 9). */
export async function assertEmpty(q: Queryable, databaseUrl: string): Promise<void> {
  const problems = await targetProblems(q);
  if (problems.length > 0) {
    throw new Refusal(
      `the target database ${describeUrl(databaseUrl)} isn't empty: give the tool a new, empty database (one an app start has migrated is fine)`,
      problems,
    );
  }
}

/**
 * Rule 9: after `runPgMigrations`, the copy's schema and the target's differ exactly as the
 * parity tests pin (`PINNED_DIFFERENCES`); anything else is refused, naming each difference.
 */
export async function checkTargetShape(
  copy: Database.Database,
  client: postgres.Sql,
): Promise<void> {
  const differences = compareShapes(readSqliteShape(copy), await readPgShape(client));
  if (JSON.stringify(differences) === JSON.stringify(PINNED_DIFFERENCES)) return;
  const unexpected = differences.filter((line) => !PINNED_DIFFERENCES.includes(line));
  const absent = PINNED_DIFFERENCES.filter((line) => !differences.includes(line)).map(
    (line) => `${line} (expected, but the target matches the copy there)`,
  );
  throw new Refusal(
    "the target's schema after its migrations isn't the one the tool copies into: it was changed by hand, or comes from another Rampart",
    [...unexpected, ...absent],
  );
}

/** Rows read back per query. */
const PAGE = 2_000;

const list = (parts: SQLChunk[]) => sql.join(parts, sql`, `);
const names = (columns: readonly string[]) => list(columns.map((name) => sql.identifier(name)));

/** The digest of `spec`'s rows in the target, read in key order a page at a time. */
export async function targetDigest(q: Queryable, spec: TableSpec): Promise<TableDigest> {
  const digest = emptyDigest();
  const columns = names(spec.columns.map((column) => column.name));
  const table = sql.identifier(spec.name);
  const add = (rows: readonly Record<string, Cell>[]) => {
    for (const row of rows)
      addRow(
        digest,
        spec.columns.map((column) => row[column.name] ?? null),
      );
  };
  if (spec.primaryKey.length === 0) {
    add(await q.execute<Record<string, Cell>>(sql`select ${columns} from ${table}`));
    return digest;
  }
  const key = names(spec.primaryKey);
  let after: Cell[] | null = null;
  for (;;) {
    const where: SQL =
      after === null ? sql`` : sql`where (${key}) > (${list(after.map((value) => sql`${value}`))})`;
    const rows = await q.execute<Record<string, Cell>>(
      sql`select ${columns} from ${table} ${where} order by ${key} limit ${PAGE}`,
    );
    add(rows);
    const last = rows.at(-1);
    if (last === undefined || rows.length < PAGE) return digest;
    after = spec.primaryKey.map((name) => last[name] ?? null);
  }
}

/** Each table's counts and whether its rows match the source's, by name. */
export async function compareTables(
  q: Queryable,
  expected: ReadonlyMap<string, TableDigest>,
): Promise<TableResult[]> {
  const results: TableResult[] = [];
  for (const spec of [...TABLES].sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const source = expected.get(spec.name) ?? emptyDigest();
    const target = await targetDigest(q, spec);
    results.push({
      name: spec.name,
      source: source.rows,
      target: target.rows,
      match: sameRows(source, target),
    });
  }
  return results;
}

// A type, not an interface: query rows must have an implicit index signature.
type Identity = {
  table_name: string;
  column_name: string;
  sequence_name: string;
};

/** Every `GENERATED … AS IDENTITY` column in `public`, with its sequence, by table. */
async function identities(q: Queryable): Promise<Identity[]> {
  const rows = await q.execute<Identity>(sql`
    select c.relname as table_name, a.attname as column_name,
      pg_get_serial_sequence(quote_ident(n.nspname) || '.' || quote_ident(c.relname), a.attname)
        as sequence_name
    from pg_attribute a
    join pg_class c on c.oid = a.attrelid
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p') and a.attnum > 0
      and not a.attisdropped and a.attidentity in ('a', 'd')
    order by c.relname collate "C", a.attname collate "C"`);
  return [...rows];
}

/**
 * Rule 4: each identity's next id is one past the larger of its max id and the source's
 * `sqlite_sequence`, or 1, since Postgres doesn't move an identity past ids given explicitly and
 * SQLite never hands a deleted row's id out again. `setval` isn't transactional: a commit that
 * fails after it leaves a harmless gap, which the next run sets again. Returns each table's next.
 */
export async function setIdentities(
  q: Queryable,
  sequences: ReadonlyMap<string, number>,
): Promise<Map<string, number>> {
  const next = new Map<string, number>();
  for (const identity of await identities(q)) {
    const [row] = await q.execute<{ max: number }>(sql`
      select coalesce(max(${sql.identifier(identity.column_name)}), 0)::int as max
      from ${sql.identifier(identity.table_name)}`);
    const id = Math.max(row?.max ?? 0, sequences.get(identity.table_name) ?? 0) + 1;
    await q.execute(sql`select setval(${identity.sequence_name}::regclass, ${id}, false)`);
    next.set(identity.table_name, id);
  }
  return next;
}

/** Each identity's next id as its sequence now stands, by table. */
export async function readNextIds(q: Queryable): Promise<Map<string, number>> {
  const next = new Map<string, number>();
  for (const identity of await identities(q)) {
    // The name comes from Postgres's own catalog (pg_get_serial_sequence quotes it).
    const [row] = await q.execute<{ last_value: string | number; is_called: boolean }>(
      sql`select last_value, is_called from ${sql.raw(identity.sequence_name)}`,
    );
    const last = Number(row?.last_value ?? 0);
    next.set(identity.table_name, row?.is_called === true ? last + 1 : last);
  }
  return next;
}
