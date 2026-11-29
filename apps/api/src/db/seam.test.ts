import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/** `apps/api/src`. */
const SRC = fileURLToPath(new URL('..', import.meta.url));

/** The first line of a file not yet ported to the seam. */
export const MARKER = '// pg-port: sqlite-sync';

/** Each form only better-sqlite3 has, named for the failure message. */
const FORMS: readonly (readonly [name: string, pattern: RegExp])[] = [
  ['a sync terminal call', /\.(get|all|run|values)\(\)/],
  ['.changes', /\.changes\b/],
  ['lastInsertRowid', /lastInsertRowid/],
  // Postgres's own `count(*)::int` in raw SQL is fine; drizzle's `count()` replaces the rest.
  ['count(*)', /count\(\*\)(?!::)/i],
  ['rowid', /\browid\b/],
  ['collate nocase', /collate\s+nocase/i],
  ['.transaction(', /\.transaction\(/],
  ['handle.sqlite', /handle\.sqlite\b/],
  ['.prepare(', /\.prepare\(/],
  ['.pragma(', /\.pragma\(/],
  ['.pluck(', /\.pluck\(/],
];

/** Modules only the seam (and the legacy SQLite code) may import. */
const SQLITE_MODULE = /(?:^|\/)db\/(?:client|schema)(?:\.ts)?$|(?:^|\/)better-sqlite3(?:\/|$)/;

const IMPORT = /(?:\bfrom\s*|\bimport\s*\(?\s*)['"]([^'"]+)['"]/g;

/** The SQLite-only forms in a file's text, one entry per line and form; none for a marked file. */
export function sqliteForms(text: string): string[] {
  if (text.split(/\r?\n/, 1)[0]?.trim() === MARKER) return [];
  const found: string[] = [];
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    for (const [name, pattern] of FORMS) {
      if (pattern.test(line)) found.push(`${String(index + 1)}: ${name}`);
    }
    for (const match of line.matchAll(IMPORT)) {
      const module = match[1] ?? '';
      if (SQLITE_MODULE.test(module)) found.push(`${String(index + 1)}: import of ${module}`);
    }
  }
  return found;
}

/** Every `.ts` file under `src/` the scanner checks: all but the seam and the harness. */
function scannedFiles(): string[] {
  return readdirSync(SRC, { recursive: true, encoding: 'utf8' })
    .map((path) => path.split(sep).join('/'))
    .filter((path) => path.endsWith('.ts'))
    .filter((path) => !path.startsWith('db/') && path !== 'testing/harness.ts')
    .sort();
}

describe('the pg-port seam scanner', () => {
  it('the scanner catches each SQLite-only form', () => {
    const lines = [
      'const row = db.select().from(user).get();',
      'const rows = db.select().from(user).all();',
      'db.insert(user).values(row).run();',
      'const values = db.select().from(user).values();',
      'return result.changes > 0;',
      'return Number(result.lastInsertRowid);',
      'const n = sql<number>`count(*)`;',
      'orderBy(sql`rowid`)',
      'orderBy(sql`${user.displayName} collate nocase`)',
      'return db.transaction((tx) => tx);',
      "h.handle.sqlite.exec('DELETE FROM assessment');",
      "const statement = sqlite.prepare('select 1');",
      "sqlite.pragma('foreign_keys = OFF');",
      'const n = statement.pluck().get();',
      "import { openDb } from '../../db/client';",
      "import { user } from '../../db/schema';",
      "import Database from 'better-sqlite3';",
      "import { drizzle } from 'drizzle-orm/better-sqlite3';",
      "const { migrate } = await import('drizzle-orm/better-sqlite3/migrator');",
    ];
    for (const line of lines) {
      expect(sqliteForms(`import { x } from './x';\n${line}\n`), line).not.toEqual([]);
    }

    // The same lines in a marked file are left for the slice that ports it.
    expect(sqliteForms(`${MARKER}\n${lines.join('\n')}\n`)).toEqual([]);
    // The marker counts only on the first line.
    expect(sqliteForms(`import { x } from './x';\n${MARKER}\n${lines[0] ?? ''}\n`)).toEqual([
      '3: a sync terminal call',
    ]);

    // The engine-neutral forms pass.
    const neutral = [
      "import { first, writeTx, type AppDb } from '../db';",
      "import { user } from '../db/tables';",
      'const row = first(await db.select().from(user).limit(1));',
      'await db.insert(user).values(row);',
      'const ok = (await q.returning({ id: user.id })).length > 0;',
      'const [{ n }] = await db.select({ n: count() }).from(user);',
      'const changes = { lastSeenAt };',
      'const rowId = row.id;',
      'const [row] = await sql`select count(*)::int as n from user`;',
      'await writeTx(db, async (tx) => tx.select().from(user));',
    ];
    expect(sqliteForms(neutral.join('\n'))).toEqual([]);
  });

  it('files without the pg-port marker are engine-neutral', () => {
    const files = scannedFiles();
    // The scan reaches the whole tree, tests included.
    expect(files).toContain('app.ts');
    expect(files).toContain('auth/sessions.ts');
    expect(files).toContain('auth/sign-in.test.ts');
    expect(files).not.toContain('db/index.ts');

    const offenders = files.flatMap((path) =>
      sqliteForms(readFileSync(join(SRC, path), 'utf8')).map((form) => `${path}:${form}`),
    );
    expect(offenders).toEqual([]);
  });

  it('every marked file is one wave 2 or X1 ports', () => {
    const marked = scannedFiles().filter(
      (path) => readFileSync(join(SRC, path), 'utf8').split(/\r?\n/, 1)[0]?.trim() === MARKER,
    );
    // Each marked file still has a SQLite form: a marker on a ported file hides nothing and is removed.
    for (const path of marked) {
      const text = readFileSync(join(SRC, path), 'utf8').replace(MARKER, '');
      expect(sqliteForms(text), relative('.', path)).not.toEqual([]);
    }
  });
});
