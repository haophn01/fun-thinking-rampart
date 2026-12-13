# Plan: Postgres and object storage: Rampart's production data layer

_Generated: 2026-11-28 · Status: complete · Completed: 2026-11-29 · Grilled-with: pod (fast)_

Port base: 3800
<!-- autopilot-run: started=2026-11-28T10:00:00-08:00 sprints=4 waves=10 -->

## Goal
Move Rampart's data from a local SQLite file and disk folder to **Postgres** (Neon in production) and **S3-compatible object storage** (Cloudflare R2 or Tigris). After that, the app holds no state on its own server, can deploy with no downtime, and is ready for the launch plan that follows. Every behaviour, security control and test from earlier plans keeps working unchanged. A one-time tool moves the human's existing data across and verifies it.

## Why
- **The human's goal:** "this is a platform I want to help small business with". It is no longer a local-only tool.
- **Research:** [real-deployment](../research/real-deployment.md). A single volume lives on one server, and a host's snapshots shouldn't be the only backup. Attaching a disk also costs zero-downtime deploys on Render and Railway. A managed Postgres with point-in-time recovery, plus object storage, removes both problems.
- **What exists today:** better-sqlite3 with a **synchronous** drizzle API in about 25 api source files (`.get()`, `.all()`, `.run()`, and sync transactions in about 24 files). There are SQLite triggers: append-only audit and the one-time hash fill. Evidence and policy files sit on a local disk (`STORAGE_PATH`), and a memory store is used in tests.
- **Success:**
  - Every unit, e2e and look test passes against Postgres and object storage.
  - CI is green on ubuntu and windows.
  - The migration tool copies a real SQLite database and its files into Postgres and the bucket, with matching counts, SHA-256 hashes and audit-chain Verify.
  - The human's app runs locally on Docker Postgres with their data intact.

## Scope
**In scope:**
- **Docker Compose** for development and CI: Postgres 17, plus MinIO as a local S3-compatible store.
- **Database:**
  - drizzle on `pg-core`, using `postgres` (postgres.js) or `pg`
  - a fresh Postgres baseline migration that matches today's schema (all 0000–0006 tables, columns, CHECKs, unique indexes and the single-row settings table)
  - plpgsql triggers that copy today's rules: the audit table is append-only and allows only the one-time `prev_hash`/`hash` fill, and the other append-only or no-update rules stay as they are
- **Async data layer:** every repository, route and transaction converted to async drizzle with no behaviour change. This includes:
  - the `immediate`-transaction places: audit backfill, MFA replay guard and recovery codes
  - serializable or row-locked equivalents where SQLite relied on its single writer
- **Object storage:** an S3 file-store adapter behind the existing store interface (put, get, hash-checked read, delete never used). MinIO is used in development and CI, R2 or Tigris in production. The memory store stays for unit tests.
- **Config:** `DATABASE_URL` and `S3_*` settings (endpoint, bucket, access key, secret, region), with startup checks. Hosted mode requires TLS to the database and refuses a local file store.
- **Test harness:** an isolated Postgres per test run, with a fast per-test reset (schema per worker, or truncate). The existing helpers (`signInThroughApi`, `h.totp`, the seeders) keep their signatures.
- **CI:** Postgres and MinIO on **both ubuntu and windows** runners. Windows can't run Docker service containers, so it installs Postgres natively.
- **Migration tool** (`pnpm migrate:sqlite-to-postgres`):
  - reads a SQLite DB, the file folder and the key
  - writes to Postgres and the bucket in order
  - keeps ids, timestamps and audit hashes as they are (no re-hashing)
  - verifies row counts per table, every file's SHA-256 and the audit chain
  - is safe to re-run on an empty target, and refuses a target that isn't empty
- **Docs:** README and Smoke recipe (Docker Desktop, `docker compose up`, env vars), SECURITY.md (Postgres TLS and bucket privacy), and the backup and restore notes.

**Out of scope** (the next plan, "production-launch"):
- Docker image of the app, Fly.io deployment, GitHub Actions deploy, Neon and R2 accounts, custom domain, monitoring and restore drills, landing page, disclaimer, and privacy and terms pages.
- **The human asked (2026-11-28) for an *interactive* web design.** The production-launch plan opens with a look round of three interactive directions (motion, live demo widgets, a guided tour of the CMMC journey) for the landing page and app polish, and the human picks one.

**Out of scope** (parked for later):
- Multi-customer (multi-tenant) SaaS.
- Microsoft 365, Teams and Entra SSO.
- The items already parked earlier.

## How it fits together

**Parts:**

| Part | New or changed | Where | Does |
|------|----------------|-------|------|
| db layer | changed | `apps/api/db` | pg-core schema, Postgres baseline migration, plpgsql triggers, connection pool |
| repositories and routes | changed | `apps/api/src/*` | async drizzle, the same behaviour and contracts |
| file store | changed | `apps/api/src/files` (store interface) | S3 adapter, with the memory store kept for tests |
| config and startup | changed | `apps/api/src/config`, `security/startup` | `DATABASE_URL`, `S3_*`, hosted rules |
| test harness | changed | `apps/api/src/testing` | Postgres per run, reset per test, the same helper API |
| dev and CI services | new | `docker-compose.yml`, `.github/workflows/pod-ci.yml` | Postgres and MinIO locally and on both OSes |
| migration tool | new | `apps/api/src/migrate-sqlite` (CLI) | SQLite plus folder to Postgres plus bucket, verified |

**How they connect:**

```mermaid
flowchart LR
  web -->|HTTPS same origin| api
  api -->|async drizzle, pool, TLS when hosted| pg[(Postgres: Neon in prod, Docker in dev and CI)]
  api -->|S3 API, hash-checked reads| s3[(Object storage: R2 or Tigris in prod, MinIO in dev and CI)]
  tool[migrate:sqlite-to-postgres] -->|reads| sqlite[(old rampart.sqlite + files)]
  tool -->|writes, then verifies counts, SHA-256, audit chain| pg
  tool --> s3
```

**Main flow: moving the human's existing data**

```mermaid
sequenceDiagram
  actor Human
  participant tool as migration tool
  participant old as SQLite + files
  participant pg as Postgres
  participant s3 as bucket
  Human->>tool: pnpm migrate:sqlite-to-postgres (after a backup)
  tool->>pg: refuse unless empty; apply baseline
  tool->>old: read every table in FK order
  tool->>pg: insert rows keeping ids, timestamps and audit hashes
  tool->>s3: upload each file version, check SHA-256
  tool->>pg: verify counts per table and run audit Verify
  tool-->>Human: report: tables OK, files OK, chain intact
```

**Data:** the same tables and columns as today, in Postgres. Files move from disk to the bucket, keyed as now, by owner, version and SHA-256.

## Sprint sequence

| Sprint | Goal | Status | Depends on |
|--------|------|--------|------------|
| pg-foundation | Docker Compose; the pg-core schema, baseline migration and plpgsql triggers, with parity tests against today's schema; config; a Postgres test harness; CI Postgres and MinIO on both OSes | complete | — |
| pg-port | Every repository, route and transaction converted to async Postgres with no behaviour change; the whole unit suite green on Postgres | complete | pg-foundation |
| object-storage | The S3 file-store adapter, hash-checked reads, MinIO in dev and CI, hosted startup rules; the e2e and look specs green on Postgres and MinIO | complete | pg-port |
| data-migration | The SQLite-to-Postgres-plus-bucket tool with verification; docs; moving the human's app; plan-end parity | complete | object-storage |

## Look
`none — no UI`. Existing screens are unchanged. The look is still C · Inspection, from plan cmmc-l2-grc.

## Key decisions
- **Postgres in place of SQLite** (Q3 b, human): the human wants a real platform for small businesses. This overrides the research's "keep SQLite with Litestream" recommendation.
- **Neon in production** (Q10 b, human) for point-in-time recovery and a free tier.
- **Object storage for files** (Q11 a, human). This keeps the app stateless and makes deploys zero-downtime.
- **A one-time migration of existing data** (Q12 a, human).
- **Docker Postgres and MinIO in development and CI** (Q13 a, human). The human installs Docker Desktop.
- **Two plans in a row** (Q14 a, human): this data-layer plan, then "production-launch" (Q1 Fly.io, Q4 the fly.dev address first, Q5 auto-deploy on merge, Q6 landing and legal pages, Q7 monitoring, Q8 Microsoft 365 later).
- **One instance per customer** (Q2 a, human). Multi-tenant SaaS is a later plan, made easier by Postgres.
- **Merging** (Q9 a, human): I merge the final PR if the review passes and CI is green. One-way doors still stop for the human.
- **Models per slice** (human asked for best quality per token):
  - **Opus 5.5:** planning, sprint drafting, the final review, and every security or database slice (schema, triggers, transactions, migration tool)
  - **Sonnet 5.5:** ordinary porting slices
  - **Haiku 5.5:** mechanical updates to docs and test pins

  Engineers run in parallel within a wave, up to 5 wide.
- **Keep the audit hashes byte-for-byte** (default). The canonical form doesn't depend on the engine; the migration tool copies hashes and Verify must pass.
- **A fresh Postgres baseline** (default) rather than translating 0000–0006 one by one. A parity test compares the Postgres schema with today's SQLite schema: every table, column, type class, nullability, CHECK and unique constraint.
- **postgres.js** (default) for its lean API and good pooling. `pg` is the fallback if drizzle support needs it.
- **Windows CI** (default) installs Postgres natively, with a setup action, because Docker service containers don't run on Windows runners. MinIO is replaced on Windows by a local S3 emulator, or the S3 suites run on ubuntu only with that recorded in decisions.

## Known risks
- **The async conversion touches about 25 files and every transaction.** A missed `await` changes behaviour silently. Mitigations:
  - the TypeScript no-floating-promises lint rule
  - the existing 1,373 tests and the route matrix
  - the replay-guard and backfill concurrency tests rerun on Postgres
- **SQLite's single writer hid races.** Postgres is concurrent, so the MFA replay guard, the audit chain head and recovery-code use need row locks (`SELECT … FOR UPDATE`) or serializable transactions. Each gets a two-connection test.
- **Trigger parity:** plpgsql has to copy the exact "refuse every edit except the one-time hash fill" rule. The sec-auth trigger tests are ported as they are.
- **The human's local app needs Docker Desktop**, plus a migration run, at plan end. That is a one-way door with a backup first. The undo is to keep the old SQLite files and revert.
- **CI time** grows with the Postgres service.
- **Windows CI** may need the S3 suites split off.

## Open questions
- None blocking. The next plan, "production-launch", needs the human's Fly.io, Neon and R2 or Tigris accounts.

## Verification
- **Schema parity:** the Postgres schema matches today's SQLite schema table by table: columns, nullability, CHECKs, uniques and FKs.
- **Triggers:** an audit row can't be updated or deleted except for the one-time hash fill. A second fill is refused.
- **Tests:** every unit, e2e and look test from earlier plans passes on Postgres and MinIO, and CI is green on ubuntu and windows.
- **Concurrency:** two connections racing the MFA replay guard, recovery-code use and audit appends give one winner and an intact chain.
- **Files:** uploads and downloads go through the bucket and stay byte-identical. A tampered object fails the SHA-256 check (`file_integrity_failed`).
- **Startup:** hosted mode refuses a non-TLS `DATABASE_URL` and a missing `S3_*` setting.
- **Migration tool:** a real SQLite DB with users, MFA, files and an audit chain migrates with every count matching, every SHA-256 matching and Verify `ok`. It refuses a target that isn't empty, and the old SQLite file is untouched.
- **The human's app:** after the backup and migration, it runs on Docker Postgres and MinIO, signs in with MFA, and shows their data.

## Queue log

_Resolved handoff-queue entries, moved here when a later plan started._

- `[2026-11-28 · PENDING · engineer → sprint-planner · plan: postgres-object-storage · sprint: pg-foundation · slice: P1]` for sprint data-migration: Postgres identity columns do not advance past an explicitly inserted id (SQLite AUTOINCREMENT does). After the migration tool copies rows with their original ids, it must `setval` each identity sequence (`audit_event`, `password_history`, `mfa_recovery_code`) to the max id, or the first app insert collides. A rolled-back insert also leaves an id gap on Postgres; the audit chain walks by id order so gaps are harmless. Pinned in `constraints.pg.test.ts`. **Resolution:** done by data-migration M1 (2026-11-29): the tool `setval`s every identity after the copy, and its report prints the next ids; the human's switch showed `audit_event` 28 and `mfa_recovery_code` 11.
- `[2026-11-28 · PENDING · engineer → sprint-planner · plan: postgres-object-storage · sprint: pg-foundation · slice: H1]` for sprint pg-port: `createHarnessDb()` is **async** (`Promise<HarnessDb>`) because leasing a database is async, so `createHarness` becomes async and every suite writes `await createHarness()`; the contract only flagged `h.totp`. `HarnessDb` also exposes `secretKey: Buffer` (needed by `buildApp({ secretKey })` when the key is random). `secretKeyHex` is not validated and `leaseDatabase()` without `TEST_DATABASE_URL` has no test. **Resolution:** done by X1 (2026-11-29): `createHarness` is async on `createHarnessDb` and uses its `secretKey`; `secretKeyHex` is validated; the no-URL path is tested.
- `[2026-11-28 · PENDING · engineer → engineer · plan: postgres-object-storage · sprint: pg-port · slice: F1]` for X1 (the switch): (1) F1 added harness helpers beyond the contract, `watchAuditUpdates()`, `failAuditUpdate(id, msg)` and `closeDatabase()`, used by `audit/chain.test.ts`, `tx.test.ts` and `app.test.ts`; X1 builds Postgres versions of all three. (2) `migrateDatabase(db)` is a seam export used by `audit/prepare.ts`; `apps/api/db/migrate.ts` already awaits the async `prepareDatabase`. (3) The seam scanner exempts `count(*)::int` (Postgres raw SQL). (4) `security/route-matrix.ts` stays sync SQLite and marked, for S1. **Resolution:** done by X1 (2026-11-29)
- `[2026-11-28 · PENDING · engineer → engineer · plan: postgres-object-storage · sprint: pg-port · slice: A1,G1,E1]` for X1 (the switch) and the harness owner: (1) the harness has no engine-neutral way to make an audit **insert** fail (only `failAuditUpdate`), so `users.test.ts › rolls the change back with a 500 when the audit insert fails` and `assessment/objectives.test.ts › gives 500 and keeps the stored result when the audit insert fails` mock `recordAudit` via `vi.mock`; a `h.failAuditInsert(message)` helper would restore a database-level fault. (2) `h.reopen()` cannot change env, so the FIPS restart tests in `auth/fips-passwords.test.ts` build a new app on the harness db instead; `reopen({ env })` would close that gap. (3) `fips-passwords.test.ts` and `security/web-app.test.ts › serve-web off and build missing` call `loadConfig({ DATABASE_PATH: ':memory:' })` and will need `DATABASE_URL` once config requires it. (4) The two new `*.pg.test.ts` under `users/` and `auth/mfa/` cast the Postgres db `as unknown as SessionStore` until the app types switch; drop the cast. (5) `createScratchDatabase` cannot be imported from e2e code because `src/testing/pg/env.ts` imports vitest; `e2e/helpers/databases.ts` rebuilds the names itself and a test pins H1's stale-cleanup pattern; move `redactPassword`/the scratch helpers somewhere free of vitest. (6) E1: the e2e databases are made while `playwright.config.ts` loads (Playwright starts webServer before globalSetup), so X1 only drops `DATABASE_PATH`; every e2e server already receives `DATABASE_URL`. **Resolution:** done by X1 (2026-11-29)
- `[2026-11-29 · SOLVED · engineer → orchestrator · plan: postgres-object-storage · sprint: pg-port · slice: X1]` X1 resolved both 2026-11-28 PENDING entries addressed to it (F1's and A1/G1/E1's): harness helpers ported, `h.failAuditInsert`, `reopen({ env })`, the `:memory:` call sites, the casts, scratch helpers free of vitest, `DATABASE_PATH` dropped from e2e, `secretKeyHex` validated. Also: `nul.test.ts` is `nul-text.test.ts` (NUL is a reserved Windows name); `removeAssessments` is `TRUNCATE … CASCADE` so it empties audit too; drizzle wraps Postgres errors as `DrizzleQueryError` with the server error as `cause`.
- `[2026-11-29 · PENDING · orchestrator → sprint-planner · plan: postgres-object-storage · sprint: pg-port · slice: —]` for sprint data-migration: `USER-GUIDE.md` (the customer manual, IT appendix) still says `corepack pnpm start` with no `DATABASE_URL`, and names `apps/api/data/rampart.sqlite` plus the key as the two files to back up. After the human's data moves to Postgres, it must describe Docker Postgres (or the hosted database), `DATABASE_URL`, and backing up the database plus the key. Not in pg-port D1's file list. **Resolution:** done by data-migration R1 (2026-11-29): the IT appendix starts and backs up Rampart on Postgres and the bucket.
- `[2026-11-29 · PENDING · engineer → sprint-planner · plan: postgres-object-storage · sprint: object-storage · slice: W1]` for data-migration (it switches the human's app, so the operator needs to see it): at startup the api doesn't log which file store it opened. Add one info line naming the store, the bucket and the endpoint origin, or the folder, never a key or secret, with a test that the line holds no secret. **Resolution:** done by data-migration S1 (2026-11-29): the api logs `file store opened` and `database ready` at start, never a credential.
- `[2026-11-29 · PENDING · engineer → human · plan: postgres-object-storage · sprint: data-migration · slice: R1]` before the switch: Docker Desktop doesn't start when you sign in (`AutoStart: false`). Turn on Settings › General › "Start Docker Desktop when you sign in", or after a reboot Rampart's database and bucket stay down until Docker Desktop is started by hand. The runbook's step 1 stops on it. **Resolution:** done by the human (2026-11-29): Docker Desktop now starts at sign-in.
- `[2026-11-29 · PENDING · orchestrator → human · plan: postgres-object-storage]` whenever convenient, leftovers from this plan that agents may not delete: (1) about 21 dangling anonymous Docker volumes from test runs on 2026-11-29 (scratch Postgres data only); (2) leftover folders of pnpm links under `.claude/worktrees/` from finished worktrees; (3) `$HOME/d1-edit`, seven scratch text files. **Resolution:** 2026-11-30 — done: the 21 volumes were removed on 2026-11-29; the worktree link folders and `$HOME/d1-edit` were removed link-safely in the cleanup the human asked for on 2026-11-30.
- `[2026-11-29 · SOLVED · orchestrator → human · plan: postgres-object-storage · sprint: data-migration]` the one-way door. The human approved switching their install from SQLite to Postgres and the bucket ("Yes, switch now"), and turned on Docker Desktop's start at sign-in. The orchestrator then tagged `rampart-sqlite-final` (f291ef9, pushed), took a cold backup (`D:/Projects/Rampart-backups/2026-11-29-pre-postgres`, with sums) and migrated: all 25 tables matched row by row, and Verify was ok on 27 of 27 events. It started the new app on 3800. The human confirmed the same day: "the app looks fine to me". The record is in `pod-docs/sprints/archive/data-migration.md`, under Orchestrator steps, Results. **Resolution:** done (2026-11-29).
- `[2026-11-29 · PENDING · engineer → sprint-planner · plan: postgres-object-storage · sprint: data-migration · slice: U1]` someday: `admin:reset-mfa` (`apps/api/src/auth/mfa/cli.ts`) prints errors with `console.error`, so a drizzle error there would print its parameters. For that write they are nulls and ids, not secrets, but route it through the same database-error rule as the logger. **Resolution:** 2026-12-05 — already fixed in 2373c83: `admin:reset-mfa` prints a database error by its code (G1 proved it with a test in beta-safety)
