import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/coverage/**',
      'playwright-report/**',
      'test-results/**',
      '.claude/**',
      'packages/catalog/sources/**',
      // The Windows package's downloads and build output (installer/fetch.ts).
      'installer/.cache/**',
      'installer/out/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  {
    languageOptions: {
      globals: { ...globals.node },
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    files: ['apps/web/src/**/*.{ts,tsx}'],
    languageOptions: { globals: { ...globals.browser } },
  },
  {
    files: ['**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    rules: reactHooks.configs.recommended.rules,
  },
  {
    // The api on Postgres (pg-port X1): promises are always awaited or handled, no file under
    // src/ reaches the legacy SQLite code, and transactions start only in the seam (src/db).
    files: ['apps/api/src/**/*.ts'],
    rules: {
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/await-thenable': 'error',
      '@typescript-eslint/require-await': 'error',
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'better-sqlite3',
              message: 'The app runs on Postgres; SQLite is legacy code under apps/api/db/.',
            },
          ],
          patterns: [
            {
              regex: '(^|/)db/(client|schema)(\\.ts)?$',
              message:
                'Import tables from src/db/tables and the database from src/db; db/client and db/schema are the legacy SQLite code.',
            },
            {
              regex: '^drizzle-orm/(better-sqlite3|sqlite-core)(/|$)',
              message: 'The app runs on Postgres: use the seam (src/db) instead.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['apps/api/src/**/*.ts'],
    ignores: ['apps/api/src/db/**'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: "CallExpression[callee.property.name='transaction']",
          message: 'Start transactions only through writeTx or readTx (src/db).',
        },
      ],
    },
  },
  {
    // The SQLite-to-Postgres tool (data-migration M1): a promise left floating could let it
    // report before a check or the commit has finished, so these stay errors here, whatever the
    // preset does.
    files: ['apps/api/db/sqlite-to-postgres/**/*.ts'],
    rules: {
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/await-thenable': 'error',
      '@typescript-eslint/require-await': 'error',
    },
  },
  {
    files: ['**/*.{js,mjs,cjs}'],
    ...tseslint.configs.disableTypeChecked,
  },
  prettier,
);
