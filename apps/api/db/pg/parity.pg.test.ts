import postgres from 'postgres';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describePg, pgTestUrl } from '../../src/testing/pg/env';
import { createScratchDatabase, type ScratchDatabase } from '../../src/testing/pg/scratch';
import { openDb, runMigrations } from '../client';
import { POSTGRES_ONLY_TABLES, TABLE_NAMES } from '../sqlite-to-postgres/tables';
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
    expect(Object.keys(pgShape.tables)).toHaveLength(29);
    // Every SQLite table, plus the Postgres-only tables (below).
    expect(
      Object.keys(pgShape.tables).filter((name) => !POSTGRES_ONLY_TABLES.includes(name)),
    ).toEqual(Object.keys(sqliteShape.tables));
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
      'file_scan: table only in postgres',
      'ops_settings: table only in postgres',
      'refused_upload: table only in postgres',
      'ssp_ai_draft: table only in postgres',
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

  it('the tables only in postgres', async () => {
    const sqliteShape = migratedSqliteShape();
    const pgShape = await readPgShape(sql);
    const only = (from: SchemaShape, other: SchemaShape) =>
      Object.keys(from.tables).filter((name) => !(name in other.tables));
    const onlyPg = ['file_scan', 'ops_settings', 'refused_upload', 'ssp_ai_draft'];
    expect(only(pgShape, sqliteShape)).toEqual(onlyPg);
    expect(only(sqliteShape, pgShape)).toEqual([]);
    // The migration tool leaves exactly these to the app: it neither reads nor copies them.
    expect([...POSTGRES_ONLY_TABLES].sort()).toEqual(onlyPg);
    expect(TABLE_NAMES).toEqual(Object.keys(sqliteShape.tables));
    for (const name of POSTGRES_ONLY_TABLES) expect(TABLE_NAMES).not.toContain(name);

    const column = (
      name: string,
      notNull: boolean,
      type = 'text',
      fallback: string | null = null,
    ) => ({
      name,
      type,
      notNull,
      default: fallback,
      autoIncrement: false,
    });
    // ops_settings: key text COLLATE "C" PRIMARY KEY, value text NOT NULL (JSON), updated_by
    // text NULL REFERENCES "user", updated_at text NOT NULL. No check, index or trigger.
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
    // ssp_ai_draft (0004): the draft store, with its state checks and one open draft per
    // requirement. No trigger: the store's functions guard each move.
    expect(pgShape.tables.ssp_ai_draft).toEqual({
      name: 'ssp_ai_draft',
      columns: [
        column('id', true),
        column('assessment_id', true),
        column('requirement_id', true),
        column('state', true),
        column('run_now', true, 'boolean', 'false'),
        column('draft_text', false),
        column('model', false),
        column('prompt_version', false),
        column('rubric', false),
        column('failure', false),
        column('queued_by', true),
        column('queued_at', true),
        column('started_at', false),
        column('finished_at', false),
        column('decided_at', false),
        column('decided_by', false),
      ],
      primaryKey: ['id'],
      foreignKeys: [
        {
          columns: ['assessment_id'],
          table: 'assessment',
          references: ['id'],
          onDelete: 'no action',
        },
        { columns: ['decided_by'], table: 'user', references: ['id'], onDelete: 'no action' },
        { columns: ['queued_by'], table: 'user', references: ['id'], onDelete: 'no action' },
      ],
      checks: [
        'ssp_ai_draft_decided_check',
        'ssp_ai_draft_drafted_check',
        'ssp_ai_draft_failed_check',
        'ssp_ai_draft_nonempty_check',
        'ssp_ai_draft_state_check',
      ],
      indexes: [
        {
          name: 'ssp_ai_draft_open_unique',
          columns: ['assessment_id', 'requirement_id'],
          unique: true,
          where: expect.stringMatching(/'queued'.*'running'.*'drafted'/) as string,
        },
      ],
    });
    // file_scan (0005): each stored file's last answer from the PC's antivirus, by sha256.
    expect(pgShape.tables.file_scan).toEqual({
      name: 'file_scan',
      columns: [
        column('sha256', true),
        column('state', true),
        column('antivirus', false),
        column('threat', false),
        column('checked_at', true),
      ],
      primaryKey: ['sha256'],
      foreignKeys: [],
      checks: ['file_scan_sha256_check', 'file_scan_state_check', 'file_scan_threat_check'],
      indexes: [],
    });
    // refused_upload (0005): each upload the antivirus refused, with no file bytes.
    expect(pgShape.tables.refused_upload).toEqual({
      name: 'refused_upload',
      columns: [
        column('id', true, 'uuid'),
        column('file_name', true),
        column('sha256', true),
        column('size', true, 'integer'),
        column('threat', true),
        column('antivirus', false),
        column('place', true),
        column('item_id', true),
        column('uploaded_by', true),
        column('uploaded_at', true),
        column('reviewed_by', false),
        column('reviewed_at', false),
      ],
      primaryKey: ['id'],
      foreignKeys: [
        { columns: ['reviewed_by'], table: 'user', references: ['id'], onDelete: 'no action' },
        { columns: ['uploaded_by'], table: 'user', references: ['id'], onDelete: 'no action' },
      ],
      checks: [
        'refused_upload_place_check',
        'refused_upload_reviewed_check',
        'refused_upload_sha256_check',
        'refused_upload_size_check',
        'refused_upload_threat_check',
      ],
      indexes: [],
    });
    for (const name of POSTGRES_ONLY_TABLES) {
      expect(
        pgShape.triggers.filter((trigger) => trigger.table === name),
        name,
      ).toEqual([]);
    }
    // The compare names them, and the pin allows exactly that.
    const pinned = onlyPg.map((name) => `${name}: table only in postgres`);
    expect(compareShapes(sqliteShape, pgShape).slice(0, 4)).toEqual(pinned);
    expect(PINNED_DIFFERENCES.slice(0, 4)).toEqual(pinned);
  });
});
