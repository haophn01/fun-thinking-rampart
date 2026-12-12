import { copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'tsup';

/** The Recovery Sheet's wordlist and its attribution (ops/backup/wordlist/SOURCES.md). */
const WORDLIST = fileURLToPath(new URL('./ops/backup/wordlist/', import.meta.url));
const WORDLIST_FILES = ['eff-large.txt', 'SOURCES.md'];

export default defineConfig({
  // The six commands the Windows package runs with its own node.exe (installer/assemble.ts):
  // the server (`pnpm start` keeps running dist/server.js), db:migrate, db:provision,
  // admin:reset-mfa, admin:reset-password and the backup engine. Each finds the migrations at
  // ../db/pg/migrations from dist/. The seventh, ai-bench, is the local-AI bench CI runs as
  // `node dist/ai-bench.js`; it is a developer tool and assemble never packs it (its BUNDLES stay
  // six).
  entry: {
    server: 'src/server.ts',
    migrate: 'db/migrate.ts',
    provision: 'db/provision.ts',
    'reset-mfa': 'src/auth/mfa/cli.ts',
    'reset-password': 'src/users/reset-password-cli.ts',
    backup: 'ops/backup/cli.ts',
    'ai-bench': 'ai-bench/cli.ts',
  },
  format: ['esm'],
  platform: 'node',
  target: 'node24',
  outDir: 'dist',
  clean: true,
  sourcemap: true,
  // One self-contained file per command, no shared chunks: the package names each file.
  splitting: false,
  // Workspace packages export TypeScript source, so they are bundled in.
  noExternal: [/^@rampart\//],
  esbuildPlugins: [
    {
      // sheet.ts reads ./wordlist/eff-large.txt beside itself, which in a bundle is beside the
      // bundle: server.js makes Recovery Sheets, and backup.js reads typed words.
      name: 'rampart-wordlist',
      setup(build) {
        build.onEnd((result) => {
          const out = build.initialOptions.outdir;
          if (result.errors.length > 0 || out === undefined) return;
          mkdirSync(join(out, 'wordlist'), { recursive: true });
          for (const file of WORDLIST_FILES) {
            copyFileSync(join(WORDLIST, file), join(out, 'wordlist', file));
          }
        });
      },
    },
  ],
});
