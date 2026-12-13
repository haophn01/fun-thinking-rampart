import { getTableColumns, is } from 'drizzle-orm';
import { getTableConfig, PgTable, type PgColumn } from 'drizzle-orm/pg-core';
import * as pgSchema from '../pg/schema';

// The 25 tables the tool copies, read from the Postgres schema (the target), so a new column or
// table is copied and checked without a change here. The tables only Postgres has
// (`POSTGRES_ONLY_TABLES`) have no rows in an old SQLite install, so the tool leaves them alone.

/** What a column holds: SQLite stores the first two as text and integer, a boolean as 0 or 1. */
export type ColumnKind = 'text' | 'integer' | 'boolean';

export interface ColumnSpec {
  /** The SQL name, the same in both schemas. */
  name: string;
  kind: ColumnKind;
  /** drizzle's property for it on the pg table. */
  property: string;
}

export interface TableSpec {
  name: string;
  table: PgTable;
  /** In schema order: the order a row's values are compared in. */
  columns: readonly ColumnSpec[];
  /** The primary key's columns, in key order. */
  primaryKey: readonly string[];
  /** The tables its foreign keys point to. */
  parents: readonly string[];
}

function kindOf(column: PgColumn): ColumnKind {
  if (column.columnType === 'PgBoolean') return 'boolean';
  if (column.columnType === 'PgInteger') return 'integer';
  const type = column.getSQLType();
  if (type === 'citext' || type.startsWith('text')) return 'text';
  throw new Error(`The tool can't copy ${column.name}: its type ${type} is new to it`);
}

function specOf(table: PgTable): TableSpec {
  const config = getTableConfig(table);
  const properties = new Map(
    Object.entries(getTableColumns(table)).map(([property, column]) => [column.name, property]),
  );
  const columns = config.columns.map((column) => ({
    name: column.name,
    kind: kindOf(column),
    property: properties.get(column.name) ?? column.name,
  }));
  const single = config.columns.filter((column) => column.primary).map((column) => column.name);
  const composite = config.primaryKeys[0]?.columns.map((column) => column.name) ?? [];
  const parents = config.foreignKeys
    .map((key) => getTableConfig(key.reference().foreignTable).name)
    .filter((name) => name !== config.name);
  return {
    name: config.name,
    table,
    columns,
    primaryKey: single.length > 0 ? single : composite,
    parents: [...new Set(parents)].sort(),
  };
}

/** Parents before children, and otherwise by name, so an insert never waits on a foreign key. */
function foreignKeyOrder(specs: readonly TableSpec[]): TableSpec[] {
  const byName = new Map(specs.map((spec) => [spec.name, spec]));
  const done = new Set<string>();
  const ordered: TableSpec[] = [];
  const visit = (spec: TableSpec, path: readonly string[]) => {
    if (done.has(spec.name)) return;
    if (path.includes(spec.name)) throw new Error(`Foreign keys loop through ${spec.name}`);
    for (const parent of spec.parents) {
      const found = byName.get(parent);
      if (found !== undefined) visit(found, [...path, spec.name]);
    }
    done.add(spec.name);
    ordered.push(spec);
  };
  for (const spec of [...specs].sort((a, b) => (a.name < b.name ? -1 : 1))) visit(spec, []);
  return ordered;
}

/**
 * The tables only the Postgres schema has, which the app fills itself. The target must have them
 * empty (`targetProblems`), and the tool neither reads nor writes them.
 */
export const POSTGRES_ONLY_TABLES: readonly string[] = [
  'ops_settings',
  'ssp_ai_draft',
  'file_scan',
  'refused_upload',
];

/** Every table of the Postgres schema but `POSTGRES_ONLY_TABLES`, in foreign-key order. */
export const TABLES: readonly TableSpec[] = foreignKeyOrder(
  Object.values(pgSchema as Record<string, unknown>)
    .filter((value): value is PgTable => is(value, PgTable))
    .filter((table) => !POSTGRES_ONLY_TABLES.includes(getTableConfig(table).name))
    .map(specOf),
);

/** The tables by name. */
export const TABLE_NAMES: readonly string[] = TABLES.map((spec) => spec.name).sort();

/** The table `name`'s spec; throws for a name that isn't one of them. */
export function tableSpec(name: string): TableSpec {
  const spec = TABLES.find((candidate) => candidate.name === name);
  if (spec === undefined) throw new Error(`No table ${name} in the schema`);
  return spec;
}
