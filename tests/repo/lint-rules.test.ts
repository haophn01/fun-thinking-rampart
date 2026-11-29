import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ESLint, type Linter } from 'eslint';
import { describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '..', '..');

/** A rule's severity as a word, whichever form the config wrote it in. */
function severity(entry: Linter.RuleEntry | undefined): string {
  const level = Array.isArray(entry) ? entry[0] : entry;
  if (level === 2 || level === 'error') return 'error';
  if (level === 1 || level === 'warn') return 'warn';
  return 'off';
}

const PROMISE_RULES = [
  '@typescript-eslint/no-floating-promises',
  '@typescript-eslint/no-misused-promises',
  '@typescript-eslint/await-thenable',
  '@typescript-eslint/require-await',
];

/** The four modules only the legacy SQLite code may import. */
const SQLITE_IMPORTS = [
  "import { openDb } from '../db/client';",
  "import { user } from '../db/schema';",
  "import Database from 'better-sqlite3';",
  "import { drizzle } from 'drizzle-orm/better-sqlite3';",
  "import { migrate } from 'drizzle-orm/better-sqlite3/migrator';",
];

/** Lints `text` as if it were the file at `path` (an existing file, so it has a project). */
async function lintAs(eslint: ESLint, path: string, text: string): Promise<Linter.LintMessage[]> {
  const [result] = await eslint.lintText(text, { filePath: join(root, path) });
  return result?.messages ?? [];
}

describe('the api lint rules', () => {
  it('api async and engine rules are errors', { timeout: 120_000 }, async () => {
    const eslint = new ESLint({ cwd: root });
    const config = (await eslint.calculateConfigForFile(join(root, 'apps/api/src/app.ts'))) as {
      rules: Record<string, Linter.RuleEntry>;
    };
    for (const rule of PROMISE_RULES) expect(severity(config.rules[rule]), rule).toBe('error');
    expect(severity(config.rules['no-restricted-imports'])).toBe('error');
    expect(severity(config.rules['no-restricted-syntax'])).toBe('error');

    // Each planted SQLite import fails lint in an api file.
    for (const line of SQLITE_IMPORTS) {
      const messages = await lintAs(eslint, 'apps/api/src/app.ts', `${line}\nexport {};\n`);
      expect(
        messages.map((message) => message.ruleId),
        line,
      ).toContain('no-restricted-imports');
    }
    // So does a transaction outside the seam, and a floating promise.
    const transaction = await lintAs(
      eslint,
      'apps/api/src/app.ts',
      'export async function f(db: { transaction(fn: () => Promise<void>): Promise<void> }) {\n  await db.transaction(async () => {\n    await Promise.resolve();\n  });\n}\n',
    );
    expect(transaction.map((message) => message.ruleId)).toContain('no-restricted-syntax');
    const floating = await lintAs(
      eslint,
      'apps/api/src/app.ts',
      'export function f(): void {\n  Promise.resolve(1);\n}\n',
    );
    expect(floating.map((message) => message.ruleId)).toContain(
      '@typescript-eslint/no-floating-promises',
    );

    // The seam itself may run transactions, and the seam's tables may name the Postgres schema.
    const seam = await lintAs(
      eslint,
      'apps/api/src/db/index.ts',
      'export async function f(db: { transaction(fn: () => Promise<void>): Promise<void> }) {\n  await db.transaction(async () => {\n    await Promise.resolve();\n  });\n}\n',
    );
    expect(seam.map((message) => message.ruleId)).not.toContain('no-restricted-syntax');
    const tables = await lintAs(
      eslint,
      'apps/api/src/db/tables.ts',
      "export * from '../../db/pg/schema';\n",
    );
    expect(tables.map((message) => message.ruleId)).not.toContain('no-restricted-imports');

    // The legacy SQLite code outside src keeps its imports.
    const legacy = await lintAs(
      eslint,
      'apps/api/db/client.ts',
      "import Database from 'better-sqlite3';\nexport const open = (path: string) => new Database(path);\n",
    );
    expect(legacy.map((message) => message.ruleId)).not.toContain('no-restricted-imports');
  });

  it("the migration tool's async rules are errors", { timeout: 120_000 }, async () => {
    // Pinned for the tool's folder itself, so a change to the preset can't turn them off there.
    const configs = (
      (await import(pathToFileURL(join(root, 'eslint.config.js')).href)) as {
        default: Linter.Config[];
      }
    ).default;
    const pinned = configs.find((entry) =>
      (entry.files ?? []).flat().includes('apps/api/db/sqlite-to-postgres/**/*.ts'),
    );
    for (const rule of PROMISE_RULES) expect(severity(pinned?.rules?.[rule]), rule).toBe('error');

    // In force for a file there, and each one catches its mistake.
    const eslint = new ESLint({ cwd: root });
    const file = 'apps/api/db/sqlite-to-postgres/migrate.ts';
    const config = (await eslint.calculateConfigForFile(join(root, file))) as {
      rules: Record<string, Linter.RuleEntry>;
    };
    for (const rule of PROMISE_RULES) expect(severity(config.rules[rule]), rule).toBe('error');
    const planted: [string, string][] = [
      [
        '@typescript-eslint/no-floating-promises',
        'export function f(): void {\n  Promise.resolve(1);\n}\n',
      ],
      [
        '@typescript-eslint/no-misused-promises',
        'export function f(xs: number[]): void {\n  xs.forEach(async () => {\n    await Promise.resolve();\n  });\n}\n',
      ],
      [
        '@typescript-eslint/await-thenable',
        'export async function f(): Promise<number> {\n  return await 1;\n}\n',
      ],
      [
        '@typescript-eslint/require-await',
        'export async function f(): Promise<number> {\n  return 1;\n}\n',
      ],
    ];
    for (const [rule, text] of planted) {
      const messages = await lintAs(eslint, file, text);
      expect(
        messages.map((message) => message.ruleId),
        rule,
      ).toContain(rule);
    }
  });
});
