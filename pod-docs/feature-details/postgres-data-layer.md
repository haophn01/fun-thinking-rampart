# Postgres data layer

## What it is

Rampart keeps all of its data in Postgres 17, through one engine and one writer function. Neon is the planned production host; Docker Postgres runs in development, in CI and on the human's install. SQLite survives only as legacy code, for the parity tests and the migration tool.

## How it works

- **One seam.** `apps/api/src/db/index.ts` is the only `src/` module that names an engine. Code under `src/` never imports SQLite (lint and `src/db/seam.test.ts` enforce it).
- **`writeTx(db, fn)`** is the only way to write. Writers on one pool queue in order, then take `pg_advisory_xact_lock(WRITE_LOCK_KEY)` after `SET LOCAL lock_timeout`, so writers across pools and processes run one at a time. `readTx` refuses insert, update and delete before sending them.
- **Refusals commit first.** A write that ends in a refusal (a wrong password or code) returns an outcome from its `writeTx`, and the caller throws after the commit, so the failure count and audit event are kept.
- **Schema and triggers.** `apps/api/db/pg/schema.ts` and `apps/api/db/pg/migrations/`: a fresh baseline plus `0001_audit_triggers.sql` (plpgsql: no update except the one-time hash fill, no delete, no truncate). `runPgMigrations` holds a session-level advisory lock.
- **One URL rule.** `readDatabaseUrl` (`apps/api/src/security/database-url.ts`) parses every `DATABASE_URL`: one host, a port, one database, a user, and only `sslmode`, `channel_binding` and `application_name` in the query. `openPgDb` and `runPgMigrations` give postgres.js the URL's parts, never the URL, so no query parameter or `PG*` variable can change where it connects.
- **Startup rules:** `database-url-required` (every mode) and `hosted-database-tls` (hosted needs an `sslmode` that encrypts). The api logs `database ready` with host, port and database, never a credential.
- **Logs:** database errors are logged as `{ type, errorCode, constraint, table, column }`, never the message, statement or parameters (`apps/api/src/logger.ts`).
- **Tests:** each test run gets a leased database from a template, reset per test (`apps/api/src/testing/pg/`). `src/db/races.pg.test.ts` races two connections.
- Example: a password change opens `writeTx`, takes the lock, updates the user, appends the audit event, and commits all or none.

## Why it's this way

- One writer lock keeps SQLite's single-writer guarantees without hand-placing row locks in every feature. Cost: one writer at a time (see Watch out). [decision](../decisions.md#2026-11-28--the-postgres-port-is-staged-behind-one-seam-writes-run-one-at-a-time-under-one-lock-pg-port-f1)
- A URL means exactly what it says, because postgres.js read host, port and TLS from a URL's query. [decision](../decisions.md#2026-11-29--a-database-url-means-exactly-what-it-says-data-migration-u1-orchestrator-reviewed)
- Logging by code, because a failed write had logged a password hash. [decision](../decisions.md#2026-11-29--database-errors-are-logged-by-their-code-never-their-values-data-migration-u1)
- postgres.js 4.1.1 rather than `pg`. [decision](../decisions.md#2026-11-28--postgresjs-411-with-drizzle-045-agent-default)

## Watch out

- Every signed-in request touches its session in a `writeTx`, so one stuck statement holds up every signed-in request in that process. No `statement_timeout` is set, and the queue has no wait limit (queued for production-launch).
- Hosted `sslmode=require` encrypts but never checks the certificate. Use Neon's direct endpoint, not `-pooler`.
- Text can't hold U+0000: a database error `22021` answers 400 `validation_failed` and stores nothing.
- Never edit a shipped migration; a change is a new one. The app's role owns the tables, so its URL can disable the audit triggers.
- A Windows-only postgres.js and Node 24 native crash can take a local test file ([known issue](../known-issues/vitest-worker-crash-windows.md)).

## History

- 2026-11-28 · plan postgres-object-storage · pg-core schema, baseline migration, plpgsql triggers, config, test databases (pg-foundation, PRs #51, #54)
- 2026-11-29 · plan postgres-object-storage · async api behind one seam, then the switch to Postgres; race tests (pg-port, PRs #56, #62, #64, #67)
- 2026-11-29 · plan postgres-object-storage · one URL rule and logging by code (data-migration U1, PR #80)
- 2026-11-29 · plan postgres-object-storage · plan complete: the human's install runs on it · [report](../reports/postgres-object-storage.html) · [PR #81](https://github.com/haophn01/fun-thinking-rampart/pull/81)
