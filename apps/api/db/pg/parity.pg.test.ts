import postgres from 'postgres';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describePg, pgTestUrl } from '../../src/testing/pg/env';
import { createScratchDatabase, type ScratchDatabase } from '../../src/testing/pg/scratch';
import { openDb, runMigrations } from '../client';
import { runPgMigrations } from './migrate';
import {
  PINNED_DIFFERENCES,
  compareShapes,
  readPgShape,
  readSqliteShape,
  type SchemaShape,
} from './testing/shape';

// A migrated SQLite database and a migrated Postgres one, read into one shape and compared. The
// only differences allowed are the contract's intended ones, pinned in PINNED_DIFFERENCES.

/** The shape of a fresh, fully migrated SQLite database. */
function migratedSqliteShape(): SchemaShape {
  const handle = openDb(':memory:');
  try {
    runMigrations(handle.db);
    return readSqliteShape(handle.sqlite);
  } finally {
    handle.sqlite.close();
  }
}

describePg('schema parity', () => {
  let scratch: ScratchDatabase;
  let sql: postgres.Sql;

  beforeAll(async () => {
    scratch = await createScratchDatabase(pgTestUrl() ?? '', 'parity');
    await runPgMigrations(scratch.url);
    sql = postgres(scratch.url, { max: 1, onnotice: () => undefined });
  });

  afterAll(async () => {
    await sql.end();
    await scratch.drop();
  });

  it('the Postgres schema matches the SQLite schema', async () => {
    const sqliteShape = migratedSqliteShape();
    const pgShape = await readPgShape(sql);
    expect(Object.keys(pgShape.tables)).toHaveLength(26);
    // Every SQLite table, plus the one Postgres-only table (below).
    expect(Object.keys(pgShape.tables).filter((name) => name !== 'ops_settings')).toEqual(
      Object.keys(sqliteShape.tables),
    );
    // The intended type changes read as the same class: citext as text-nocase, identity as
    // autoincrement, boolean as boolean.
    expect(pgShape.tables.user?.columns.find((c) => c.name === 'email')?.type).toBe('text-nocase');
    expect(pgShape.tables.audit_event?.columns[0]?.autoIncrement).toBe(true);
    expect(pgShape.tables.settings?.columns[0]?.autoIncrement).toBe(false);
    expect(pgShape.tables.session?.columns.find((c) => c.name === 'mfa_pending')).toEqual({
      name: 'mfa_pending',
      type: 'boolean',
      notNull: true,
      default: 'false',
      autoIncrement: false,
    });

    expect(compareShapes(sqliteShape, pgShape)).toEqual(PINNED_DIFFERENCES);
    expect(PINNED_DIFFERENCES).toEqual([
      'ops_settings: table only in postgres',
      'evidence_item.evidence_item_contains_cui_check: check only in sqlite',
      'system_role.system_role_privileged_check: check only in sqlite',
      'user.user_active_check: check only in sqlite',
      'audit_event.audit_event_no_truncate: trigger only in postgres',
    ]);

    // information_schema agrees: every text column is collation C, and the one citext is email.
    const columns = await sql<
      {
        table_name: string;
        column_name: string;
        data_type: string;
        collation_name: string | null;
      }[]
    >`
      select table_name, column_name, data_type, collation_name
      from information_schema.columns where table_schema = 'public'`;
    const text = columns.filter((column) => column.data_type === 'text');
    expect(text.length).toBeGreaterThan(200);
    expect(
      text
        .filter((column) => column.collation_name !== 'C')
        .map((column) => `${column.table_name}.${column.column_name}`),
    ).toEqual([]);
    const others = await sql<{ table_name: string; column_name: string }[]>`
      select table_name, column_name from information_schema.columns
      where table_schema = 'public' and udt_name = 'citext'`;
    expect(others.map((column) => `${column.table_name}.${column.column_name}`)).toEqual([
      'user.email',
    ]);
    // The journal lives in the drizzle schema, out of the compare.
    const [journal] = await sql<{ n: number }[]>`
      select count(*)::int as n from information_schema.tables
      where table_schema = 'drizzle' and table_name = '__drizzle_migrations'`;
    expect(journal?.n).toBe(1);
  });

  it('ops_settings is the one table only in postgres', async () => {
    const sqliteShape = migratedSqliteShape();
    const pgShape = await readPgShape(sql);
    const only = (from: SchemaShape, other: SchemaShape) =>
      Object.keys(from.tables).filter((name) => !(name in other.tables));
    expect(only(pgShape, sqliteShape)).toEqual(['ops_settings']);
    expect(only(sqliteShape, pgShape)).toEqual([]);
    // Exactly the contract's columns: key text COLLATE "C" PRIMARY KEY, value text NOT NULL
    // (JSON), updated_by text NULL REFERENCES "user", updated_at text NOT NULL. No check, index
    // or trigger.
    const column = (name: string, notNull: boolean) => ({
      name,
      type: 'text',
      notNull,
      default: null,
      autoIncrement: false,
    });
    expect(pgShape.tables.ops_settings).toEqual({
      name: 'ops_settings',
      columns: [
        column('key', true),
        column('value', true),
        column('updated_by', false),
        column('updated_at', true),
      ],
      primaryKey: ['key'],
      foreignKeys: [
        { columns: ['updated_by'], table: 'user', references: ['id'], onDelete: 'no action' },
      ],
      checks: [],
      indexes: [],
    });
    expect(pgShape.triggers.filter((trigger) => trigger.table === 'ops_settings')).toEqual([]);
    // The compare names it, and the pin allows exactly that.
    expect(compareShapes(sqliteShape, pgShape)[0]).toBe('ops_settings: table only in postgres');
    expect(PINNED_DIFFERENCES[0]).toBe('ops_settings: table only in postgres');
  });
});
