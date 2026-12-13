import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { getTableName, is } from 'drizzle-orm';
import { PgTable, getTableConfig as pgTableConfig } from 'drizzle-orm/pg-core';
import { SQLiteTable, getTableConfig as sqliteTableConfig } from 'drizzle-orm/sqlite-core';
import { describe, expect, it } from 'vitest';
import { AI_DRAFT_STATES } from '../../src/contract/ai';
import { REFUSED_PLACES, SCAN_STATES } from '../../src/uploads/scan-store';
import * as sqliteSchema from '../schema';
import * as pgSchema from './schema';

const apiRoot = resolve(import.meta.dirname, '..', '..');
const migrations = join(apiRoot, 'db', 'pg', 'migrations');

/** The tables only Postgres has, by export name: they came after SQLite was retired. */
const POSTGRES_ONLY_EXPORTS = ['fileScan', 'opsSettings', 'refusedUpload', 'sspAiDraft'];

function tableExports(schema: Record<string, unknown>, kind: 'pg' | 'sqlite'): string[] {
  return Object.entries(schema)
    .filter(([, value]) => (kind === 'pg' ? is(value, PgTable) : is(value, SQLiteTable)))
    .map(([name]) => name)
    .sort();
}

/** Every file under `dir` with its bytes, so a run that writes or changes one shows. */
function snapshotFolder(dir: string): Record<string, string> {
  const files: Record<string, string> = {};
  const walk = (at: string) => {
    for (const entry of readdirSync(at)) {
      const path = join(at, entry);
      if (statSync(path).isDirectory()) walk(path);
      else files[relative(dir, path).replaceAll(sep, '/')] = readFileSync(path, 'utf8');
    }
  };
  walk(dir);
  return files;
}

describe('pg schema', () => {
  it('exports the same tables as the SQLite schema', () => {
    const sqliteTables = tableExports(sqliteSchema, 'sqlite');
    // Every SQLite table, and the tables only Postgres has: `opsSettings` (installer sprint),
    // `sspAiDraft` (ai-drafts sprint), and `fileScan` and `refusedUpload` (scan sprint).
    const pgTables = tableExports(pgSchema, 'pg').filter(
      (name) => !POSTGRES_ONLY_EXPORTS.includes(name),
    );
    expect(sqliteTables).toHaveLength(25);
    expect(
      tableExports(pgSchema, 'pg').filter((name) => POSTGRES_ONLY_EXPORTS.includes(name)),
    ).toEqual(POSTGRES_ONLY_EXPORTS);
    expect(pgTables).toEqual(sqliteTables);
    // Same SQL names too, and the same export names overall (the enum lists are re-exported).
    for (const name of pgTables) {
      const pgTable = (pgSchema as Record<string, unknown>)[name] as PgTable;
      const sqliteTable = (sqliteSchema as Record<string, unknown>)[name] as SQLiteTable;
      expect(getTableName(pgTable), name).toBe(getTableName(sqliteTable));
      // Same column names in the same order, with the same nullability.
      const shape = (columns: { name: string; notNull: boolean }[]) =>
        columns.map((column) => [column.name, column.notNull]);
      expect(shape(pgTableConfig(pgTable).columns), name).toEqual(
        shape(sqliteTableConfig(sqliteTable).columns),
      );
    }
    expect(
      Object.keys(pgSchema)
        .filter((name) => !POSTGRES_ONLY_EXPORTS.includes(name))
        .sort(),
    ).toEqual(Object.keys(sqliteSchema).sort());
    expect(pgSchema.ROLES).toBe(sqliteSchema.ROLES);
  });

  it("0004's state lists are the contract's", () => {
    const migration = readFileSync(join(migrations, '0004_ssp_ai_draft.sql'), 'utf8');
    const quoted = (states: readonly string[]) => states.map((state) => `'${state}'`).join(', ');
    // Every state the contract has, and no other, in its order.
    expect(migration).toContain(
      `CONSTRAINT "ssp_ai_draft_state_check" CHECK ("ssp_ai_draft"."state" in (${quoted(AI_DRAFT_STATES)}))`,
    );
    // The open states, which the contract lists first: one open draft per requirement.
    expect(AI_DRAFT_STATES.slice(0, 3)).toEqual(['queued', 'running', 'drafted']);
    expect(migration).toContain(
      `CREATE UNIQUE INDEX "ssp_ai_draft_open_unique" ON "ssp_ai_draft" USING btree ("assessment_id","requirement_id") WHERE state in (${quoted(AI_DRAFT_STATES.slice(0, 3))});`,
    );
    // A new table and its keys only: nothing already there is changed or dropped.
    const statements = migration.split('--> statement-breakpoint').map((part) => part.trim());
    expect(statements.map((statement) => /^[A-Z]+ [A-Z]+( [A-Z]+)?/.exec(statement)?.[0])).toEqual([
      'CREATE TABLE',
      'ALTER TABLE',
      'ALTER TABLE',
      'ALTER TABLE',
      'CREATE UNIQUE INDEX',
    ]);
    expect(
      statements
        .slice(1, 4)
        .every((statement) => statement.startsWith('ALTER TABLE "ssp_ai_draft" ADD CONSTRAINT')),
    ).toBe(true);
    expect(migration).not.toMatch(/\bDROP\b|\bDELETE FROM\b|\bUPDATE "|\bTRUNCATE\b/);
  });

  it("0005's lists are the store's", () => {
    const migration = readFileSync(join(migrations, '0005_virus_check.sql'), 'utf8');
    const quoted = (values: readonly string[]) => values.map((value) => `'${value}'`).join(', ');
    // Every scan state the store has, and no other, in its order; the same for the places.
    expect(SCAN_STATES).toEqual(['clean', 'not_checked', 'threat']);
    expect(migration).toContain(
      `CONSTRAINT "file_scan_state_check" CHECK ("file_scan"."state" in (${quoted(SCAN_STATES)}))`,
    );
    expect(REFUSED_PLACES).toEqual(['evidence', 'policy']);
    expect(migration).toContain(
      `CONSTRAINT "refused_upload_place_check" CHECK ("refused_upload"."place" in (${quoted(REFUSED_PLACES)}))`,
    );
    // Two new tables and their keys only: nothing already there is changed or dropped.
    const statements = migration.split('--> statement-breakpoint').map((part) => part.trim());
    expect(statements.map((statement) => /^[A-Z]+ [A-Z]+/.exec(statement)?.[0])).toEqual([
      'CREATE TABLE',
      'CREATE TABLE',
      'ALTER TABLE',
      'ALTER TABLE',
    ]);
    expect(
      statements
        .slice(2)
        .every((statement) => statement.startsWith('ALTER TABLE "refused_upload" ADD CONSTRAINT')),
    ).toBe(true);
    expect(migration).not.toMatch(/\bDROP\b|\bDELETE FROM\b|\bUPDATE "|\bTRUNCATE\b/);
  });

  it('migrations match the schema', { timeout: 120_000 }, () => {
    const pkg = JSON.parse(readFileSync(join(apiRoot, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    expect(pkg.scripts['db:generate:pg']).toBe(
      'drizzle-kit generate --config drizzle.pg.config.ts',
    );
    const before = snapshotFolder(migrations);
    expect(Object.keys(before).sort()).toEqual([
      '0000_baseline.sql',
      '0001_audit_triggers.sql',
      '0002_ops_settings.sql',
      '0003_cui_files.sql',
      '0004_ssp_ai_draft.sql',
      '0005_virus_check.sql',
      'meta/0000_snapshot.json',
      'meta/0001_snapshot.json',
      'meta/0002_snapshot.json',
      'meta/0003_snapshot.json',
      'meta/0004_snapshot.json',
      'meta/0005_snapshot.json',
      'meta/_journal.json',
    ]);
    expect(before['0000_baseline.sql']?.startsWith('CREATE EXTENSION IF NOT EXISTS citext;')).toBe(
      true,
    );
    // The script's command, run through drizzle-kit's own bin so no pnpm is needed.
    const result = spawnSync(
      process.execPath,
      [
        join(apiRoot, 'node_modules', 'drizzle-kit', 'bin.cjs'),
        'generate',
        '--config',
        'drizzle.pg.config.ts',
      ],
      { cwd: apiRoot, encoding: 'utf8', timeout: 110_000 },
    );
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('No schema changes, nothing to migrate');
    expect(snapshotFolder(migrations)).toEqual(before);
  });
});
