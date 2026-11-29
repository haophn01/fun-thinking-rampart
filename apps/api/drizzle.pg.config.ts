import { defineConfig } from 'drizzle-kit';

// `pnpm --filter @rampart/api db:generate:pg` writes a new Postgres migration from db/pg/schema.ts.
// Never edit a migration after it is committed (the same rule as the SQLite migrations).
export default defineConfig({
  dialect: 'postgresql',
  schema: './db/pg/schema.ts',
  out: './db/pg/migrations',
});
