import { defineConfig } from 'tsup';

export default defineConfig({
  // The four commands the Windows package runs with its own node.exe (installer/assemble.ts):
  // the server (`pnpm start` keeps running dist/server.js), db:migrate, db:provision and
  // admin:reset-mfa. Each finds the migrations at ../db/pg/migrations from dist/.
  entry: {
    server: 'src/server.ts',
    migrate: 'db/migrate.ts',
    provision: 'db/provision.ts',
    'reset-mfa': 'src/auth/mfa/cli.ts',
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
});
