import type Database from 'better-sqlite3';
import { is } from 'drizzle-orm';
import { SQLiteTable, getTableConfig } from 'drizzle-orm/sqlite-core';
import type postgres from 'postgres';
import * as sqliteSchema from '../../schema';

// One normalized shape of a migrated database, read from either engine, so a SQLite database and a
// Postgres one can be compared table by table. The comparator names each difference by table and
// column, check, index or trigger name.

/** One column. `type` is `text`, `text-nocase`, `integer` or `boolean`; anything else is raw. */
export interface ColumnShape {
  name: string;
  type: string;
  notNull: boolean;
  /** The default, normalized: casts and wrapping parentheses gone, the ISO-now default `iso-now`. */
  default: string | null;
  /** SQLite AUTOINCREMENT, or a Postgres identity column. */
  autoIncrement: boolean;
}

export interface ForeignKeyShape {
  columns: string[];
  table: string;
  references: string[];
  /** `no action`, `cascade`, `restrict`, `set null` or `set default`. */
  onDelete: string;
}

/** An index other than the primary key's. `where` is the normalized partial predicate. */
export interface IndexShape {
  name: string;
  columns: string[];
  unique: boolean;
  where: string | null;
}

export interface TableShape {
  name: string;
  /** In table order. */
  columns: ColumnShape[];
  /** In key order. */
  primaryKey: string[];
  /** Sorted by their columns. */
  foreignKeys: ForeignKeyShape[];
  /** CHECK constraint names, sorted. */
  checks: string[];
  /** Sorted by name. */
  indexes: IndexShape[];
}

export interface TriggerShape {
  name: string;
  table: string;
  /** `BEFORE`, `AFTER` or `INSTEAD OF`. */
  timing: string;
  /** `INSERT`, `UPDATE`, `DELETE` or `TRUNCATE`. */
  event: string;
}

export interface SchemaShape {
  /** Keyed and ordered by table name. */
  tables: Record<string, TableShape>;
  /** Sorted by name. */
  triggers: TriggerShape[];
}

/**
 * The compare's allowed differences, and only these: the contract's intended Postgres changes. The
 * `boolean` type enforces what the three dropped CHECKs did, SQLite has no TRUNCATE to guard, and
 * `file_scan`, `ops_settings`, `refused_upload` and `ssp_ai_draft` came after SQLite was retired
 * (the migration tool leaves them to the app).
 */
export const PINNED_DIFFERENCES: readonly string[] = [
  'file_scan: table only in postgres',
  'ops_settings: table only in postgres',
  'refused_upload: table only in postgres',
  'ssp_ai_draft: table only in postgres',
  'evidence_item.evidence_item_contains_cui_check: check only in sqlite',
  'system_role.system_role_privileged_check: check only in sqlite',
  'user.user_active_check: check only in sqlite',
  'audit_event.audit_event_no_truncate: trigger only in postgres',
];

const ISO_NOW_SQLITE = /^strftime\('%Y-%m-%dT%H:%M:%fZ',\s*'now'\)$/;
const ISO_NOW_PG =
  /^to_char\(\(?now\(\) AT TIME ZONE 'UTC'\)?, 'YYYY-MM-DD"T"HH24:MI:SS\.MS"Z"'\)$/;

/** Drops `::type` casts, then any parentheses wrapping the whole expression. */
function stripCastsAndParens(raw: string): string {
  let text = raw.replace(/::[a-z_]+( [a-z_]+)*(\[\])?/gi, '').trim();
  while (text.startsWith('(') && closingParen(text) === text.length - 1) {
    text = text.slice(1, -1).trim();
  }
  return text;
}

/** The index of the `)` that closes the `(` at 0, ignoring parentheses inside quotes. */
function closingParen(text: string): number {
  let depth = 0;
  let quote: string | null = null;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charAt(i);
    if (quote !== null) {
      if (ch === quote) quote = null;
    } else if (ch === "'" || ch === '"') quote = ch;
    else if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** A column default in the shared form. */
export function normalizeDefault(raw: string | null): string | null {
  if (raw === null) return null;
  const text = stripCastsAndParens(raw);
  if (ISO_NOW_SQLITE.test(text) || ISO_NOW_PG.test(text)) return 'iso-now';
  return text;
}

/** A partial-index predicate in the shared form: no casts, outer parentheses or quoted names. */
export function normalizePredicate(raw: string | null): string | null {
  if (raw === null) return null;
  return stripCastsAndParens(raw).replace(/[`"]/g, '').replace(/\s+/g, ' ').trim();
}

/** SQL table name → column names drizzle maps in boolean mode. */
function sqliteBooleanColumns(): Map<string, Set<string>> {
  const booleans = new Map<string, Set<string>>();
  for (const value of Object.values(sqliteSchema)) {
    if (!is(value, SQLiteTable)) continue;
    const config = getTableConfig(value);
    const names = config.columns
      .filter((column) => column.columnType === 'SQLiteBoolean')
      .map((column) => column.name);
    booleans.set(config.name, new Set(names));
  }
  return booleans;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The column's definition in a CREATE TABLE statement, up to the next comma or line end. */
function columnDefinition(createSql: string, column: string): string {
  const match = new RegExp(`[\`"]${escapeRegExp(column)}[\`"]\\s+([^,\\n]*)`).exec(createSql);
  return match?.[1] ?? '';
}

interface SqliteColumnRow {
  name: string;
  type: string;
  notnull: number;
  dflt_value: string | null;
  pk: number;
}
interface SqliteForeignKeyRow {
  id: number;
  seq: number;
  table: string;
  from: string;
  to: string | null;
  on_delete: string;
}
interface SqliteIndexRow {
  name: string;
  unique: number;
  origin: string;
}

const byName = <T extends { name: string }>(a: T, b: T) => (a.name < b.name ? -1 : 1);
const byColumns = (a: ForeignKeyShape, b: ForeignKeyShape) =>
  a.columns.join(',') < b.columns.join(',') ? -1 : 1;

/** The shape of a migrated SQLite database (drizzle's journal table left out). */
export function readSqliteShape(sqlite: Database.Database): SchemaShape {
  const booleans = sqliteBooleanColumns();
  const masterRows = sqlite
    .prepare(
      `select type, name, tbl_name, sql from sqlite_master
       where name not like 'sqlite_%' and name <> '__drizzle_migrations' order by name`,
    )
    .all() as { type: string; name: string; tbl_name: string; sql: string | null }[];
  const indexSql = new Map(
    masterRows.filter((row) => row.type === 'index').map((row) => [row.name, row.sql ?? '']),
  );

  const tables: Record<string, TableShape> = {};
  for (const row of masterRows.filter((r) => r.type === 'table')) {
    const createSql = row.sql ?? '';
    const columnRows = sqlite.pragma(`table_info("${row.name}")`) as SqliteColumnRow[];
    const tableBooleans = booleans.get(row.name) ?? new Set<string>();
    const columns = columnRows.map((column): ColumnShape => {
      const definition = columnDefinition(createSql, column.name);
      const base = column.type.toLowerCase();
      let type = base;
      if (tableBooleans.has(column.name)) type = 'boolean';
      else if (base === 'text' && /\bCOLLATE\s+NOCASE\b/i.test(definition)) type = 'text-nocase';
      return {
        name: column.name,
        type,
        notNull: column.notnull === 1,
        default: normalizeDefault(column.dflt_value),
        autoIncrement: /\bAUTOINCREMENT\b/i.test(definition),
      };
    });
    const primaryKey = columnRows
      .filter((column) => column.pk > 0)
      .sort((a, b) => a.pk - b.pk)
      .map((column) => column.name);

    const fkRows = sqlite.pragma(`foreign_key_list("${row.name}")`) as SqliteForeignKeyRow[];
    const grouped = new Map<number, SqliteForeignKeyRow[]>();
    for (const fk of fkRows) grouped.set(fk.id, [...(grouped.get(fk.id) ?? []), fk]);
    const foreignKeys = [...grouped.values()]
      .map((parts): ForeignKeyShape => {
        const ordered = [...parts].sort((a, b) => a.seq - b.seq);
        const [first] = ordered;
        return {
          columns: ordered.map((part) => part.from),
          table: first?.table ?? '',
          references: ordered.map((part) => part.to ?? ''),
          onDelete: (first?.on_delete ?? '').toLowerCase(),
        };
      })
      .sort(byColumns);

    const checks = [...createSql.matchAll(/CONSTRAINT\s+[`"]?(\w+)[`"]?\s+CHECK\b/gi)]
      .map((match) => match[1] ?? '')
      .sort();

    const indexRows = sqlite.pragma(`index_list("${row.name}")`) as SqliteIndexRow[];
    const indexes = indexRows
      .filter((index) => index.origin !== 'pk')
      .map((index): IndexShape => {
        const info = sqlite.pragma(`index_info("${index.name}")`) as {
          seqno: number;
          name: string;
        }[];
        const where = /\bWHERE\s+([\s\S]+)$/i.exec(indexSql.get(index.name) ?? '');
        return {
          name: index.name,
          columns: [...info].sort((a, b) => a.seqno - b.seqno).map((part) => part.name),
          unique: index.unique === 1,
          where: normalizePredicate(where?.[1] ?? null),
        };
      })
      .sort(byName);

    tables[row.name] = { name: row.name, columns, primaryKey, foreignKeys, checks, indexes };
  }

  const triggers = masterRows
    .filter((row) => row.type === 'trigger')
    .map((row): TriggerShape => {
      const match =
        /CREATE\s+TRIGGER\s+[`"]?(\w+)[`"]?\s+(BEFORE|AFTER|INSTEAD OF)\s+(INSERT|UPDATE|DELETE)\b[\s\S]*?\bON\s+[`"]?(\w+)/i.exec(
          row.sql ?? '',
        );
      return {
        name: row.name,
        table: match?.[4] ?? row.tbl_name,
        timing: (match?.[2] ?? '').toUpperCase(),
        event: (match?.[3] ?? '').toUpperCase(),
      };
    })
    .sort(byName);

  return { tables, triggers };
}

const PG_ON_DELETE: Record<string, string> = {
  a: 'no action',
  r: 'restrict',
  c: 'cascade',
  n: 'set null',
  d: 'set default',
};

/** A Postgres column's type class: `text` only when its collation is `C`. */
function pgTypeClass(typeName: string, formatted: string, collation: string | null): string {
  if (typeName === 'citext') return 'text-nocase';
  if (typeName === 'bool') return 'boolean';
  if (typeName === 'int4') return 'integer';
  if (typeName === 'text')
    return collation === 'C' ? 'text' : `text (collation ${collation ?? 'none'})`;
  return formatted;
}

/** The shape of a migrated Postgres database: the `public` schema only, not `drizzle`'s journal. */
export async function readPgShape(sql: postgres.Sql): Promise<SchemaShape> {
  const tableRows = await sql<{ name: string }[]>`
    select c.relname as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p') order by c.relname collate "C"`;
  const columnRows = await sql<
    {
      table: string;
      name: string;
      type_name: string;
      formatted: string;
      not_null: boolean;
      default: string | null;
      identity: string;
      collation: string | null;
    }[]
  >`
    select c.relname as table, a.attname as name, t.typname as type_name,
      format_type(a.atttypid, a.atttypmod) as formatted, a.attnotnull as not_null,
      pg_get_expr(d.adbin, d.adrelid) as default, a.attidentity::text as identity,
      coll.collname as collation
    from pg_attribute a
    join pg_class c on c.oid = a.attrelid
    join pg_namespace n on n.oid = c.relnamespace
    join pg_type t on t.oid = a.atttypid
    left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
    left join pg_collation coll on coll.oid = a.attcollation
    where n.nspname = 'public' and c.relkind in ('r', 'p') and a.attnum > 0 and not a.attisdropped
    order by c.relname collate "C", a.attnum`;
  const constraintRows = await sql<
    {
      table: string;
      name: string;
      kind: string;
      columns: string[];
      target: string | null;
      references: string[] | null;
      on_delete: string;
    }[]
  >`
    select c.relname as table, con.conname as name, con.contype::text as kind,
      array(select a.attname::text from unnest(con.conkey) with ordinality k(num, ord)
        join pg_attribute a on a.attrelid = con.conrelid and a.attnum = k.num order by k.ord)
        as columns,
      f.relname as target,
      case when con.contype = 'f' then
        array(select a.attname::text from unnest(con.confkey) with ordinality k(num, ord)
          join pg_attribute a on a.attrelid = con.confrelid and a.attnum = k.num order by k.ord)
      end as references,
      con.confdeltype::text as on_delete
    from pg_constraint con
    join pg_class c on c.oid = con.conrelid
    join pg_namespace n on n.oid = c.relnamespace
    left join pg_class f on f.oid = con.confrelid
    where n.nspname = 'public' and con.contype in ('p', 'f', 'c')
    order by con.conname collate "C"`;
  const indexRows = await sql<
    { table: string; name: string; columns: string[]; unique: boolean; where: string | null }[]
  >`
    select tc.relname as table, ic.relname as name,
      array(select a.attname::text from unnest(i.indkey::int2[]) with ordinality k(num, ord)
        join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.num order by k.ord)
        as columns,
      i.indisunique as unique, pg_get_expr(i.indpred, i.indrelid) as where
    from pg_index i
    join pg_class ic on ic.oid = i.indexrelid
    join pg_class tc on tc.oid = i.indrelid
    join pg_namespace n on n.oid = tc.relnamespace
    where n.nspname = 'public' and not i.indisprimary
    order by ic.relname collate "C"`;
  const triggerRows = await sql<{ table: string; name: string; definition: string }[]>`
    select c.relname as table, tg.tgname as name, pg_get_triggerdef(tg.oid) as definition
    from pg_trigger tg
    join pg_class c on c.oid = tg.tgrelid
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and not tg.tgisinternal
    order by tg.tgname collate "C"`;

  const tables: Record<string, TableShape> = {};
  for (const { name } of tableRows) {
    const own = <T extends { table: string }>(rows: readonly T[]) =>
      rows.filter((row) => row.table === name);
    const constraints = own(constraintRows);
    tables[name] = {
      name,
      columns: own(columnRows).map((column) => ({
        name: column.name,
        type: pgTypeClass(column.type_name, column.formatted, column.collation),
        notNull: column.not_null,
        default: normalizeDefault(column.default),
        autoIncrement: column.identity !== '',
      })),
      primaryKey: constraints.find((con) => con.kind === 'p')?.columns ?? [],
      foreignKeys: constraints
        .filter((con) => con.kind === 'f')
        .map((con) => ({
          columns: con.columns,
          table: con.target ?? '',
          references: con.references ?? [],
          onDelete: PG_ON_DELETE[con.on_delete] ?? con.on_delete,
        }))
        .sort(byColumns),
      checks: constraints
        .filter((con) => con.kind === 'c')
        .map((con) => con.name)
        .sort(),
      indexes: own(indexRows)
        .map((index) => ({
          name: index.name,
          columns: index.columns,
          unique: index.unique,
          where: normalizePredicate(index.where),
        }))
        .sort(byName),
    };
  }

  const triggers = triggerRows.map((row): TriggerShape => {
    const match = /^CREATE (?:CONSTRAINT )?TRIGGER \S+ (BEFORE|AFTER|INSTEAD OF) (\w+)/.exec(
      row.definition,
    );
    return {
      name: row.name,
      table: row.table,
      timing: match?.[1] ?? '',
      event: match?.[2] ?? '',
    };
  });

  return { tables, triggers };
}

const list = (names: readonly string[]) => `(${names.join(',')})`;
const fkKey = (fk: ForeignKeyShape) => `fk${list(fk.columns)}`;
const fkTarget = (fk: ForeignKeyShape) => `${fk.table}${list(fk.references)}`;

/** Up to three names from `at`, with `…,` in front when the list starts earlier. */
function window(names: readonly string[], at: number): string {
  const shown = names.slice(at, at + 3).join(',');
  return `(${at > 0 ? '…,' : ''}${shown})`;
}

/** Each name only in `a`, then each only in `b`, then the shared ones in `a`'s order. */
function split<T>(
  a: readonly T[],
  b: readonly T[],
  key: (item: T) => string,
): { onlyA: T[]; onlyB: T[]; both: [T, T][] } {
  const bByKey = new Map(b.map((item) => [key(item), item]));
  const aKeys = new Set(a.map(key));
  const both: [T, T][] = [];
  for (const item of a) {
    const other = bByKey.get(key(item));
    if (other !== undefined) both.push([item, other]);
  }
  return {
    onlyA: a.filter((item) => !bByKey.has(key(item))),
    onlyB: b.filter((item) => !aKeys.has(key(item))),
    both,
  };
}

function compareTable(sqlite: TableShape, pg: TableShape): string[] {
  const t = sqlite.name;
  const out: string[] = [];
  type Value = string | boolean | null | readonly string[];
  const pair = (prefix: string, field: string, a: Value, b: Value) => {
    const show = (value: Value): string =>
      value === null ? 'none' : typeof value === 'object' ? list(value) : String(value);
    if (show(a) !== show(b)) out.push(`${prefix}: ${field} sqlite=${show(a)} postgres=${show(b)}`);
  };

  const columns = split(sqlite.columns, pg.columns, (c) => c.name);
  const sharedSqlite = columns.both.map(([a]) => a.name);
  const pgNames = new Set(sharedSqlite);
  const sharedPg = pg.columns.map((c) => c.name).filter((name) => pgNames.has(name));
  const firstMove = sharedSqlite.findIndex((name, i) => sharedPg[i] !== name);
  if (firstMove >= 0) {
    out.push(
      `${t}: column order sqlite=${window(sharedSqlite, firstMove)} postgres=${window(sharedPg, firstMove)}`,
    );
  }
  for (const column of columns.onlyA) out.push(`${t}.${column.name}: column only in sqlite`);
  for (const column of columns.onlyB) out.push(`${t}.${column.name}: column only in postgres`);
  for (const [a, b] of columns.both) {
    const prefix = `${t}.${a.name}`;
    pair(prefix, 'type', a.type, b.type);
    pair(prefix, 'notNull', a.notNull, b.notNull);
    pair(prefix, 'default', a.default, b.default);
    pair(prefix, 'autoIncrement', a.autoIncrement, b.autoIncrement);
  }

  if (list(sqlite.primaryKey) !== list(pg.primaryKey)) {
    out.push(`${t}: primary key sqlite=${list(sqlite.primaryKey)} postgres=${list(pg.primaryKey)}`);
  }

  const fks = split(sqlite.foreignKeys, pg.foreignKeys, fkKey);
  for (const fk of fks.onlyA) out.push(`${t}.${fkKey(fk)}: foreign key only in sqlite`);
  for (const fk of fks.onlyB) out.push(`${t}.${fkKey(fk)}: foreign key only in postgres`);
  for (const [a, b] of fks.both) {
    pair(`${t}.${fkKey(a)}`, 'references', fkTarget(a), fkTarget(b));
    pair(`${t}.${fkKey(a)}`, 'on delete', a.onDelete, b.onDelete);
  }

  const checks = split(sqlite.checks, pg.checks, (name) => name);
  for (const name of checks.onlyA) out.push(`${t}.${name}: check only in sqlite`);
  for (const name of checks.onlyB) out.push(`${t}.${name}: check only in postgres`);

  const indexes = split(sqlite.indexes, pg.indexes, (index) => index.name);
  for (const index of indexes.onlyA) out.push(`${t}.${index.name}: index only in sqlite`);
  for (const index of indexes.onlyB) out.push(`${t}.${index.name}: index only in postgres`);
  for (const [a, b] of indexes.both) {
    const prefix = `${t}.${a.name}`;
    pair(prefix, 'columns', a.columns, b.columns);
    pair(prefix, 'unique', a.unique, b.unique);
    pair(prefix, 'where', a.where, b.where);
  }
  return out;
}

/**
 * Every difference between a SQLite shape and a Postgres one, each named by table and column,
 * constraint, index or trigger: tables first, then each shared table by name, then triggers.
 */
export function compareShapes(sqlite: SchemaShape, pg: SchemaShape): string[] {
  const out: string[] = [];
  const tables = split(Object.values(sqlite.tables), Object.values(pg.tables), (t) => t.name);
  for (const t of tables.onlyA) out.push(`${t.name}: table only in sqlite`);
  for (const t of tables.onlyB) out.push(`${t.name}: table only in postgres`);
  for (const [a, b] of [...tables.both].sort(([x], [y]) => (x.name < y.name ? -1 : 1))) {
    out.push(...compareTable(a, b));
  }
  const triggers = split(sqlite.triggers, pg.triggers, (trigger) => trigger.name);
  for (const trigger of triggers.onlyA) {
    out.push(`${trigger.table}.${trigger.name}: trigger only in sqlite`);
  }
  for (const trigger of triggers.onlyB) {
    out.push(`${trigger.table}.${trigger.name}: trigger only in postgres`);
  }
  for (const [a, b] of triggers.both) {
    const prefix = `${a.table}.${a.name}`;
    const describe = (trigger: TriggerShape) =>
      `${trigger.timing} ${trigger.event} ON ${trigger.table}`;
    if (describe(a) !== describe(b)) {
      out.push(`${prefix}: trigger sqlite=${describe(a)} postgres=${describe(b)}`);
    }
  }
  return out;
}
