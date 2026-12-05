import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { getTableName, is } from 'drizzle-orm';
import { PgTable, getTableConfig as pgTableConfig } from 'drizzle-orm/pg-core';
import { SQLiteTable, getTableConfig as sqliteTableConfig } from 'drizzle-orm/sqlite-core';
import { describe, expect, it } from 'vitest';
import * as sqliteSchema from '../schema';
import * as pgSchema from './schema';

const apiRoot = resolve(import.meta.dirname, '..', '..');
const migrations = join(apiRoot, 'db', 'pg', 'migrations');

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
    // Every SQLite table, and the one table only Postgres has (`opsSettings`, installer sprint).
    const pgTables = tableExports(pgSchema, 'pg').filter((name) => name !== 'opsSettings');
    expect(sqliteTables).toHaveLength(25);
    expect(tableExports(pgSchema, 'pg')).toContain('opsSettings');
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
        .filter((name) => name !== 'opsSettings')
        .sort(),
    ).toEqual(Object.keys(sqliteSchema).sort());
    expect(pgSchema.ROLES).toBe(sqliteSchema.ROLES);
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
      'meta/0000_snapshot.json',
      'meta/0001_snapshot.json',
      'meta/0002_snapshot.json',
      'meta/0003_snapshot.json',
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
