# Sprint: Postgres foundation: schema, triggers, config, test databases, CI services

_From plan: pod-docs/plans/postgres-object-storage.md · Slug: pg-foundation · Status: complete · Generated: 2026-11-28 · Completed: 2026-11-28_

<!-- autopilot-run: started=2026-11-28T10:00:00-08:00 sprints=0 waves=2 -->

## Status board

| Wave | Slice | Title | Branch | PR | Status | Confidence | Depends on |
|------|-------|-------|--------|----|--------|------------|------------|
| 1 | D1 | postgres.js, pg-core schema, baseline migration, plpgsql triggers, client, migrator, api-pg test project | pg-foundation-D1 | #51 | done | 4bd4e48 | — |
| 1 | K1 | DATABASE_URL and S3_* config, hosted startup rules | pg-foundation-K1 | #51 | done | 4bd4e48 | — |
| 1 | C1 | Docker Compose (Postgres 17, RustFS) and CI Postgres on ubuntu and windows | pg-foundation-C1 | #51 | done | 4bd4e48 | — |
| 2 | H1 | Postgres test databases: template, lease, per-test reset, harness DB helpers; docs | pg-foundation-H1 | #54 | done | d55046a | D1, K1, C1 |
| 2 | P1 | Schema parity and constraint-behaviour parity, SQLite vs Postgres | pg-foundation-P1 | #54 | done | d55046a | D1 |

## Shared contract

Everything in the earlier contracts still holds, except where this section changes it.

### Coexistence (everyone)
- **SQLite stays the running engine.** No slice changes `apps/api/db/schema.ts`, `db/client.ts`, `db/migrate.ts`, `db/migrations/`, `src/server.ts`, `src/app.ts`, `src/testing/harness.ts` or any repository or route. All 1,373 existing tests stay green, unchanged apart from the pins named in K1 and C1. Postgres code lives in `apps/api/db/pg/` and `apps/api/src/testing/pg/`. Nothing in `src/` imports it in this sprint.
- **Keep existing test names** in `config.test.ts`, `startup.test.ts` and `ci-workflow.test.ts`: `SECURITY.md` cites them, and `tests/repo/security-md.test.ts` fails on a rename.

### Conventions (everyone)
- **Ports:** scratch Postgres D1 5441, P1 5442, H1 5443; C1's optional local RustFS 5446 (API) and 5447 (console). Never 3000, 3001, 3057–3156, or the e2e ports 3290/3293/3294/3295. Never touch `apps/api/data/`.
- **Local Postgres (no Docker, no system-wide install):** in PowerShell, with `<s>` as your slice code in lowercase and `<port>` from above:
  - **Binaries:** use `$env:TEMP\rampart-pg\17\pgsql\bin` if the orchestrator staged it. Otherwise download the latest 17.x "binaries" zip from EDB's PostgreSQL binaries page into a new, empty `$env:TEMP\rampart-pg-<s>\dl\`, extract it there, and use `...\dl\pgsql\bin`.
  - **Data folder:** `& "$bin\initdb.exe" -D "$env:TEMP\rampart-pg-<s>\data" -U postgres -A trust -E UTF8 --locale=C`
  - **Start:** `& "$bin\pg_ctl.exe" -D <data> -l <data>\..\pg.log -o "-p <port> -h 127.0.0.1" -w start`
  - **Connect:** `$env:TEST_DATABASE_URL = "postgres://postgres@127.0.0.1:<port>/postgres"`
  - **Stop:** `pg_ctl -D <data> -m fast stop` when done.

  Run `corepack pnpm verify` once with `TEST_DATABASE_URL` set, and once without it (the pg tests then show as skipped).
- **pnpm:** `corepack pnpm …`, with both shims (`pnpm.cmd`, and an sh `pnpm` running `exec corepack pnpm "$@"`) first on PATH for scripts that call pnpm. A vitest worker exit of 3221226505 is the known Windows crash: rerun once. Spawned-process tests get `{ timeout: 120_000 }`.
- **e2e:** one run of `pnpm e2e` per wave, at the end: D1 (wave 1), H1 (wave 2). It proves the SQLite app is unchanged.
- **Lockfile:** only D1 changes dependencies. It adds `postgres` (postgres.js) to `apps/api` `dependencies` at an **exact** version. The install must pass `node scripts/audit-gate.ts`, `minimumReleaseAge: 1440`, `trustPolicy: no-downgrade` and `strictDepBuilds`. postgres.js has no install script, so `allowBuilds` stays as it is. Fall back to `pg` only if drizzle 0.45's `postgres-js` driver can't do what this contract needs. Record the reason in the PR, and add `@types/pg` exact.
- **Source hygiene:** no control bytes or U+FFFD. Mark dev passwords and keys in tests, compose and CI with `// nosemgrep: <rule> — <reason>` or `# gitleaks:allow`, as each tool needs. `no-floating-promises` is on: await everything.

### Test gating (D1 builds it; everyone uses it)
- `apps/api/src/testing/pg/env.ts`:
  - `pgTestUrl(env = process.env): string | null` gives `TEST_DATABASE_URL`, or null when it is unset or empty.
  - `describePg` is `describe`, or `describe.skip` when the URL is null.
- **Root `vitest.config.ts`** gains a project `api-pg`:
  - `root: 'apps/api'`, `include: ['**/*.pg.test.ts']`, node environment
  - `globalSetup: ['src/testing/pg/global-setup.ts']`
  - `testTimeout` 30 s, `hookTimeout` 60 s

  A new `apps/api/vitest.config.ts` excludes `**/*.pg.test.ts` from the `@rampart/api` project and keeps its name.
- **Global setup (D1):**
  - **URL unset:** in CI (`CI === 'true'`) it throws `TEST_DATABASE_URL is not set; CI must run the Postgres tests`. Locally it passes, and the pg tests skip.
  - **URL set:** it throws, naming the problem, when it can't connect, when `server_version_num` < 170000 ("Postgres 17 or newer needed, found <v>"), or when the role has neither `rolsuper` nor `rolcreatedb`.
  - The error never prints the URL's password.
- **Test databases** are named `rampart_t_<epochSeconds>_<8 hex>` followed by a suffix:
  - `_tpl` for the template (H1)
  - `_w<VITEST_POOL_ID>_<n>` for a lease (H1)
  - `_s_<label>` for a scratch database (D1), where `label` matches `[a-z0-9]{1,16}`
- **`createScratchDatabase(adminUrl, label)`** (D1, `src/testing/pg/scratch.ts`) gives `{ name, url, drop() }`.
  - `url` is `adminUrl` with only the path changed, so the credentials and query are kept.
  - `drop()` runs `DROP DATABASE … WITH (FORCE)`, and running it twice is fine.
  - Scratch databases start empty, not migrated.
- **S3 stand-in is RustFS, not MinIO (decisions.md 2026-11-28):** MinIO's images can no longer be pulled. The gating variable names below are the built ones (`TEST_S3_ACCESS_KEY`, `TEST_S3_SECRET`, plus `TEST_S3_REGION`), bucket `rampart`, endpoint `http://127.0.0.1:5446`.
- **S3 test gating (C1):** `TEST_S3_ENDPOINT`, `TEST_S3_BUCKET`, `TEST_S3_ACCESS_KEY` and `TEST_S3_SECRET`. When they are unset, S3 tests skip, unless `TEST_S3_REQUIRED === 'true'`, which fails them, naming the missing variable.

### Postgres schema (D1 builds it; P1 checks it)
- **Files:**
  - `apps/api/db/pg/schema.ts`: the pg-core tables, with exactly the export names of `db/schema.ts`. It imports the enum lists (`ROLES`, …) from `../schema`.
  - `apps/api/drizzle.pg.config.ts`: `dialect: 'postgresql'`, schema `./db/pg/schema.ts`, out `./db/pg/migrations`
  - script `db:generate:pg` = `drizzle-kit generate --config drizzle.pg.config.ts`
  - migrations `0000_baseline.sql` (generated with `--name baseline`; `CREATE EXTENSION IF NOT EXISTS citext;` added at the top before commit) and `0001_audit_triggers.sql` (`--custom --name audit_triggers`)
  - `apps/api/db/pg/migrations` added to `.prettierignore`
  - Migrations are never edited after commit.
- **Same 25 tables, same column names in the same order, same nullability.** The type map:
  - **Text:** SQLite `text` becomes `text COLLATE "C"`, through one customType. Byte order then matches SQLite's BINARY, so `ORDER BY` doesn't change.
  - **Email:** `user.email` (`text COLLATE NOCASE`) becomes `citext`.
  - **Booleans:** drizzle boolean-mode `integer` becomes `boolean`, with the same defaults (`active` true; `must_change_password` and `mfa_pending` false; `contains_cui` and `privileged` none).
  - **Integers:** every other `integer` becomes `integer`.
  - **Autoincrement keys:** `audit_event.id`, `password_history.id` and `mfa_recovery_code.id` become `integer GENERATED BY DEFAULT AS IDENTITY`, so the migration tool can keep ids. `settings.id` stays a plain `integer` primary key.
  - **Stored as text, unchanged:** timestamps, dates and JSON (`before`, `after`, `milestones`). The audit hash needs the stored strings byte for byte.
  - **The `isoNow` default** becomes `to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`.
- **Constraints:**
  - Every CHECK keeps its name and meaning. `not glob '*[^0-9a-f]*'` becomes `!~ '[^0-9a-f]'`, and `= 0`/`= 1` on booleans become `= false`/`= true`.
  - **Dropped in Postgres** (the `boolean` type enforces them): exactly `user_active_check`, `evidence_item_contains_cui_check` and `system_role_privileged_check`.
  - Keys, FKs and indexes keep their columns and names. That covers the primary keys, the FKs (`session.user_id` ON DELETE CASCADE, every other FK NO ACTION), the unique indexes (`user_email_unique`, and the partial `poam_item_open_requirement_unique` … `WHERE status = 'open'`) and the other indexes.
- **`user` is a reserved word in Postgres:** raw SQL writes `"user"`.
- **Triggers** (`0001_audit_triggers.sql`): one plpgsql function, `audit_event_guard()`, with `SET search_path = pg_catalog, public`.
  - **The update rule:** it allows an UPDATE only when `OLD.hash IS NULL AND OLD.prev_hash IS NULL AND NEW.hash IS NOT NULL`, and every other column `IS NOT DISTINCT FROM` its OLD value (`id`, `at`, `actor_user_id`, `assessment_id`, `action`, `entity_type`, `entity_id`, `before`, `after`, `request_id`).
  - **Everything else** raises `audit_event is append-only` with SQLSTATE `P0001`.
  - **The three triggers:** `audit_event_no_update` (BEFORE UPDATE, FOR EACH ROW), `audit_event_no_delete` (BEFORE DELETE, FOR EACH ROW) and `audit_event_no_truncate` (BEFORE TRUNCATE, FOR EACH STATEMENT; new, because SQLite has no TRUNCATE).
  - **No other table gets a trigger,** because no other table has one today. `ssp_revision` is append-only by api convention only, and stays that way.
  - **Known gap** (D1 writes it in `feature-details/audit-log.md`): the table owner can `ALTER TABLE … DISABLE TRIGGER`. Separating the roles is for the production-launch plan.
- **Client** (`db/pg/client.ts`): `openPgDb(url, { max = 10, connectTimeoutSeconds = 10 } = {})` gives `PgHandle { sql, db, close() }`.
  - `PgAppDb = PostgresJsDatabase<typeof pgSchema>`.
  - postgres.js runs with `idle_timeout: 20`, `onnotice` silenced and `connection.application_name: 'rampart'`.
  - TLS comes only from the URL's `sslmode`.
  - It connects lazily. `close()` is idempotent.
  - Errors never contain the password.
- **Migrator** (`db/pg/migrate.ts`): `runPgMigrations(url, { migrationsFolder? } = {}): Promise<void>`.
  1. It opens its own `max: 1` client.
  2. It runs `pg_advisory_lock(MIGRATION_LOCK_KEY)` (exported, `0x52414d50`), then drizzle's `postgres-js` `migrate` (one transaction, in the `drizzle` schema), then unlocks and closes in a `finally`.
  3. Two concurrent runs apply each migration once. A failing migration rolls back and frees the lock.

### Config (K1)
- **`DATABASE_URL` gives `databaseUrl: string | null`.** Empty means unset. It must parse as a URL with:
  - protocol `postgres:` or `postgresql:`
  - a host
  - exactly one non-empty path segment (the database)
  - an optional `sslmode` in `disable|allow|prefer|require|verify-ca|verify-full`, exact lowercase
- **`databaseUsesTls(url)`** is true only for `require`, `verify-ca` and `verify-full`. A missing `sslmode`, `prefer` and `allow` are not TLS.
- **S3 settings give `s3: { endpoint, bucket, accessKeyId, secretAccessKey, region } | null`,** from `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` and `S3_REGION`. Empty means unset.
  - **All four or none:** the first four are set together or not at all. A partial set names each missing key ("must be set with the other S3_ settings"). `S3_REGION` set without them is refused too.
  - **`S3_ENDPOINT`:** `http:` or `https:`, no credentials, no query or hash, a path of only `/`. It is stored without the trailing slash.
  - **`S3_BUCKET`:** `^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$`, with no `..` and not shaped like an IPv4 address.
  - **`S3_ACCESS_KEY_ID`:** 1–128 characters with no whitespace.
  - **`S3_SECRET_ACCESS_KEY`:** 8–256 characters with no whitespace.
  - **`S3_REGION`:** `^[a-z0-9-]{1,32}$`, default `auto`.
- **No message echoes a value.** `ConfigError` messages name only the keys.
- **Startup rules,** inserted after `hosted-needs-secret-key` and before `fips-required-not-enabled`, in this order:
  1. `hosted-database-tls`: broken when hosted, `databaseUrl` is set and `!databaseUsesTls`. Explain: "HOSTED=true needs DATABASE_URL with sslmode=require, verify-ca or verify-full (TLS to the database)".
  2. `hosted-needs-object-store`: broken when hosted, `databaseUrl` is set and `s3 === null`. Explain: "HOSTED=true with DATABASE_URL needs the S3_ settings; a hosted app never keeps files in STORAGE_PATH".
  3. `hosted-s3-https`: broken when hosted, `s3` is set and the endpoint isn't `https:`. Explain: "HOSTED=true needs an https S3_ENDPOINT".
- **Coexistence:** a hosted config with no `DATABASE_URL` (today's SQLite path) passes exactly as today. object-storage drops that condition once Postgres is the only engine. Local mode never trips any of these rules.

### Test databases and harness DB helpers (H1)
- **Global setup** (extending D1's), when the URL is set:
  - **Stale cleanup:** it drops every `rampart_t_*` database whose epoch is more than 6 h old, and never a younger one.
  - **Template:** it creates the template, runs `runPgMigrations` on it, closes, and calls `provide('pgRunId')` and `provide('pgTemplate')`.
  - **Teardown:** it drops every `rampart_t_<runId>_*` database `WITH (FORCE)`.
- **`leaseDatabase()`** (`src/testing/pg/databases.ts`) gives `{ name, url, handle, release() }`.
  - It reuses a database this worker released, after `resetDatabase`. Otherwise it clones the template (`CREATE DATABASE … TEMPLATE … STRATEGY FILE_COPY`).
  - A lease always starts with every table empty and every identity at 1.
  - Two open leases are always different databases.
  - `release()` is idempotent.
- **`resetDatabase(sql)`** runs in one transaction:
  1. `ALTER TABLE audit_event DISABLE TRIGGER audit_event_no_truncate`
  2. `TRUNCATE` every `public` table `RESTART IDENTITY CASCADE`
  3. re-enable the trigger

  Outside that transaction the trigger is never disabled. Only `src/testing` may call it.
- **`createHarnessDb({ start?, store?, secretKeyHex? } = {})`** (`src/testing/pg/harness-db.ts`) is the DB half of `createHarness`, for pg-port to wrap around `buildApp`. It gives `{ db, handle, url, store, clock, keys, totp(email, at?), seedFileVersion(input), enrollForHarness(userId), makeSessionFull(cookie), clearMustChangePassword(email), close() }`.
  - It uses the same `Clock`, `SeedFileVersion`, `HARNESS_SECRET_KEY`, `HARNESS_MFA_SECRET` and `START` as `harness.ts`, and the same semantics and error texts: `no stored MFA secret for <email>` and `no evidence item <id>`.
  - Each helper matches today's harness:
    - `enrollForHarness` enrolls the user only while `mfa_enrolled_at` is null.
    - `makeSessionFull` finds the session by `tokenDigest(cookie)`.
    - `clearMustChangePassword` trims and lowercases the email.
    - `seedFileVersion` numbers versions max + 1 and writes no audit event.
  - **One signature change:** `totp` returns `Promise<string>`, so pg-port writes `await h.totp(…)`. `signInThroughApi` doesn't touch the DB and is unchanged.

### Compose and CI (C1)
- **`docker-compose.yml`** (repo root). Every image is pinned by digest, and every port is bound to `127.0.0.1` with `${VAR:-default}` host ports:
  - **`postgres`:** `postgres:17…@sha256:…`, with `POSTGRES_USER`, `POSTGRES_PASSWORD` and `POSTGRES_DB` all `rampart`, on `${POSTGRES_PORT:-5432}`. It has a `pg_isready` healthcheck and a named volume.
  - **`rustfs`:** `rustfs/rustfs:1.0.7` pinned by digest (Apache-2.0, MinIO-compatible), on 127.0.0.1 ports 5446 (API) and 5447 (console at `/rustfs/console/`), with a `/health/ready` healthcheck. MinIO's images can no longer be pulled (decisions.md 2026-11-28).
  - **`rustfs-init`:** the same RustFS image (its `rc` CLI), `depends_on` rustfs `service_healthy`. It creates bucket `rampart` (rerunnable: `--ignore-existing`) and sets anonymous access to `none`.
  - Every service has `security_opt: [no-new-privileges:true]`. None has `privileged` or `network_mode: host`.
  - **To start:** `docker compose up -d --wait postgres rustfs`, then `docker compose run --rm rustfs-init`.
- **`pod-ci.yml` verify job** (still `[ubuntu-latest, windows-latest]`, `fail-fast: false`), in this order:
  1. checkout
  2. setup-node
  3. `docker compose up -d --wait postgres rustfs` (`if: matrix.os == 'ubuntu-latest'`)
  4. `docker compose run --rm rustfs-init` (same `if`)
  5. `ikalnytskyi/action-setup-postgres`, pinned by its latest release's commit SHA (`if: matrix.os == 'windows-latest'`, `postgres-version: '17'`, username, password and database `rampart`, port `5432`)
  6. `corepack enable`
  7. `pnpm install --frozen-lockfile`
  8. `pnpm verify`

  Job `env`:
  - `TEST_DATABASE_URL: postgres://rampart:rampart@127.0.0.1:5432/rampart`
  - `TEST_S3_*` set to the compose values (endpoint `http://127.0.0.1:5446`, bucket `rampart`, root user and password) on ubuntu and `''` on windows, through `matrix.os` expressions
  - `TEST_S3_REQUIRED: 'true'` on ubuntu and `'false'` on windows

  The other four jobs are unchanged, and e2e gets no services.
- **Decision** (C1 appends it to `pod-docs/decisions.md`): the S3 suites run on ubuntu CI only. Windows runners can't run Linux service containers, so there Postgres is installed natively by the action and the S3 tests skip.

## Per-slice detail

### D1: postgres.js, pg-core schema, baseline migration, plpgsql triggers, client, migrator, api-pg test project
- **Scope:** the contract's Lockfile entry, Test gating (all but the S3 part), and the whole Postgres schema section: schema, both migrations, triggers, client and migrator, plus `env.ts`, `scratch.ts`, `global-setup.ts`, the two vitest configs and the `db:generate:pg` script. Don't add the template or lease (H1) or the parity tests (P1). Add a "Postgres" paragraph to `feature-details/audit-log.md`: the three triggers, `P0001`, and the owner-can-disable gap.
- **Files owned:**
  - `apps/api/package.json`, `pnpm-lock.yaml`, `.prettierignore`, `vitest.config.ts`
  - `apps/api/vitest.config.ts` (new), `apps/api/drizzle.pg.config.ts` (new)
  - `apps/api/db/pg/schema.ts` (new), `apps/api/db/pg/client.ts` (new), `apps/api/db/pg/migrate.ts` (new), `apps/api/db/pg/migrations/**` (new)
  - `apps/api/db/pg/schema.test.ts` (new), `apps/api/db/pg/migrate.pg.test.ts` (new), `apps/api/db/pg/triggers.pg.test.ts` (new), `apps/api/db/pg/client.pg.test.ts` (new)
  - `apps/api/src/testing/pg/env.ts` (new), `apps/api/src/testing/pg/env.test.ts` (new), `apps/api/src/testing/pg/scratch.ts` (new), `apps/api/src/testing/pg/global-setup.ts` (new)
  - `pod-docs/feature-details/audit-log.md`
- **Success criteria:**
  - `[test] the pg schema exports exactly the SQLite schema's table names (25) — apps/api/db/pg/schema.test.ts › exports the same tables as the SQLite schema`
  - `[test] spawned db:generate:pg on the committed state reports no changes and writes no file — apps/api/db/pg/schema.test.ts › migrations match the schema`
  - `[test] runPgMigrations on an empty scratch DB creates the 25 tables and citext; a second run is a no-op; server_version_num ≥ 170000 — apps/api/db/pg/migrate.pg.test.ts › applies the baseline once`
  - `[test] two concurrent runPgMigrations on one empty DB both resolve, and each migration is recorded once — apps/api/db/pg/migrate.pg.test.ts › concurrent starts migrate once`
  - `[test] a folder whose second migration fails rejects, leaves none of its tables, and a following good run succeeds (lock freed) — apps/api/db/pg/migrate.pg.test.ts › a failed migration rolls back and frees the lock`
  - `[test] port of sec-auth's trigger test: every fixed column alone or with a fill is refused; action = action, hash = null and prev_hash alone are refused; a fill succeeds once per row; a second fill and a pre-hashed row are refused; DELETE of one row or all is refused — apps/api/db/pg/triggers.pg.test.ts › audit trigger allows only a one-time hash fill`
  - `[test] TRUNCATE audit_event and TRUNCATE "user" CASCADE are refused; the triggers are exactly audit_event_no_delete, _no_truncate and _no_update; the error is P0001 "audit_event is append-only" — apps/api/db/pg/triggers.pg.test.ts › truncate is refused, directly and by cascade`
  - `[test] a refused update inside a transaction aborts it: later statements fail until rollback, and nothing earlier in it commits — apps/api/db/pg/triggers.pg.test.ts › a refused edit aborts the caller's transaction`
  - `[test] openPgDb inserts and reads an assessment with drizzle; the default created_at matches ISO-with-ms-Z within 5 s of now(); close twice resolves — apps/api/db/pg/client.pg.test.ts › connects, reads and writes, closes once`
  - `[test] a URL to a closed port (5449) with password "s3cr3t-pw" rejects within 15 s, and the error text lacks the password — apps/api/db/pg/client.pg.test.ts › an unreachable database fails fast without leaking the password`
  - `[test] pgTestUrl: unset and empty give null; describePg skips then; the global-setup check throws the exact message with CI=true and passes without it — apps/api/src/testing/pg/env.test.ts › Postgres tests skip locally and are required in CI`
  - `[test] createScratchDatabase keeps credentials and query, refuses a bad label, and drop() twice resolves — apps/api/src/testing/pg/env.test.ts › scratch databases`
  - `[test] the full suite still passes with TEST_DATABASE_URL unset (pg tests skipped) and the e2e run is green — pnpm verify, pnpm e2e`
- **Depends on:** —
- **One-way door:** none. Nothing runs on the human's database; reverting the slice's merge commit removes the new files and the dependency.
- **Model:** opus

### K1: DATABASE_URL and S3_* config, hosted startup rules
- **Scope:** the contract's Config section, in `config.ts` (with `databaseUsesTls` exported) and `startup.ts`. Update the existing full-config pin in `config.test.ts` (`databaseUrl: null, s3: null`) and the rule-order tests in `startup.test.ts`, keeping their names. Don't touch `server.ts` or `logger.ts`, and don't connect to anything. Add the new settings and rules to `feature-details/setup-and-sign-in.md`.
- **Files owned:** `apps/api/src/config.ts`, `apps/api/src/config.test.ts`, `apps/api/src/security/startup.ts`, `apps/api/src/security/startup.test.ts`, `pod-docs/feature-details/setup-and-sign-in.md`
- **Success criteria:**
  - `[test] DATABASE_URL: unset and empty give null; postgres:// and postgresql:// with each sslmode parse; http://, no host, no database, two path segments, sslmode=REQUIRE and sslmode=on are refused and named — apps/api/src/config.test.ts › DATABASE_URL`
  - `[test] databaseUsesTls is true for require, verify-ca and verify-full only — apps/api/src/config.test.ts › databaseUsesTls`
  - `[test] all four S3 keys give s3 with region auto and the endpoint without its trailing slash; S3_REGION=us-east-1 is kept; any one to three of them name each missing key; S3_REGION alone is refused — apps/api/src/config.test.ts › S3 settings are all or none`
  - `[test] S3 edges: ftp://, user:pw@host, ?x=1, /path, bucket "ab", "a..b", "192.168.0.1", "Upper", a 64-character bucket, a 7-character secret, a key with a space and region "US" are refused; a 3- and a 63-character bucket pass — apps/api/src/config.test.ts › S3 value edges`
  - `[test] no ConfigError or StartupCheckError message contains the DATABASE_URL password or the S3 secret — apps/api/src/config.test.ts › never echoes a credential`
  - `[test] each new rule fires alone on its case; hosted with no DATABASE_URL (today's env) still passes; hosted with sslmode=require, S3 and https passes; local mode never trips them — apps/api/src/security/startup.test.ts › hosted Postgres and object-store rules`
  - `[test] several broken rules are listed in order: …, hosted-needs-secret-key, hosted-database-tls, hosted-needs-object-store, hosted-s3-https, fips-required-not-enabled last — apps/api/src/security/startup.test.ts › several broken rules are all listed, in order, the secret key last`
  - `[test] spawned server.ts with HOSTED=true, SERVE_WEB=true, a key and DATABASE_URL without sslmode exits 1, logs hosted-database-tls, not the password, and creates no database file — apps/api/src/security/startup.test.ts › server refuses a hosted database without TLS`
- **Depends on:** —
- **One-way door:** none. The rules only apply when the new variables are set, and no install sets them yet.
- **Model:** opus

### C1: Docker Compose (Postgres 17, RustFS) and CI Postgres on ubuntu and windows
- **Scope:**
  - the contract's Compose and CI section and its S3 test gating
  - `tests/repo/ci-services.test.ts`, which checks RustFS with plain `fetch` (no SDK, since the lockfile is D1's)
  - the decisions entry
  - extending `ci-workflow.test.ts`'s image-pin check to cover `docker-compose.yml`

  Keep the gitleaks and semgrep jobs green. Postgres reachability is proven by D1's pg tests running in verify.
- **Files owned:** `docker-compose.yml` (new), `.github/workflows/pod-ci.yml`, `tests/repo/ci-workflow.test.ts`, `tests/repo/compose.test.ts` (new), `tests/repo/ci-services.test.ts` (new), `.gitleaksignore` (new, only if inline allows aren't enough), `pod-docs/decisions.md`
- **Success criteria:**
  - `[test] verify's steps are exactly the eight in order, with the compose steps only on ubuntu, the setup-postgres step only on windows with postgres-version 17 and the rampart user, database and port — tests/repo/ci-workflow.test.ts › verify job runs frozen install and pnpm verify on both OSes`
  - `[test] verify's env has TEST_DATABASE_URL, TEST_S3_* empty on windows, and TEST_S3_REQUIRED true only on ubuntu; jobs, permissions and e2e steps are unchanged — tests/repo/ci-workflow.test.ts › verify gets Postgres on both OSes and RustFS on ubuntu`
  - `[test] every image in the workflow and in docker-compose.yml is pinned by digest — tests/repo/ci-workflow.test.ts › container images are pinned by digest`
  - `[test] compose has postgres (major 17), rustfs and rustfs-init; every port is 127.0.0.1 with a ${VAR:-default}; healthchecks on postgres and rustfs; minio; rustfs-init waits for service_healthy, creates rampart with --ignore-existing, and sets anonymous none; no privileged or host network — tests/repo/compose.test.ts › dev services are pinned, local-only and healthy`
  - `[test] the compose Postgres user, password, database and port, and the RustFS credentials and bucket, equal the workflow's TEST_* values — tests/repo/compose.test.ts › CI and compose agree`
  - `[test] with TEST_S3_* set: `/health/ready` is 200, a signed HEAD of the bucket is 200 and of a missing bucket 404, and an anonymous list is 403 (RustFS answers 403 to anonymous requests for a missing bucket, so the 404 check is signed); unset: skipped, or failing and naming TEST_S3_ENDPOINT when TEST_S3_REQUIRED=true — tests/repo/ci-services.test.ts › MinIO is up and the bucket is private`
  - `[manual] on the wave PR, both verify jobs are green, the ubuntu log shows the api-pg tests running and the MinIO test passing, and the windows log shows api-pg running and the S3 test skipped — read the CI logs`
- **Depends on:** —
- **One-way door:** none. This is CI and dev tooling only; revert the slice's merge commit.
- **Model:** opus

### H1: Postgres test databases: template, lease, per-test reset, harness DB helpers; docs
- **Scope:**
  - the contract's Test databases and harness DB helpers section, extending D1's `global-setup.ts`
  - `codebase-structure.md`:
    - **Stack:** the two engines during this plan, `db/pg/`, the api-pg project and the type map
    - **Smoke recipe:** `docker compose …`, `TEST_DATABASE_URL`, the portable Postgres steps, and that pg tests skip without it
    - **CI:** the verify job's services
  - one line in `CONTRIBUTING.md` on Postgres migrations (`db:generate:pg`, never edit after commit)

  Don't touch `harness.ts`.
- **Files owned:** `apps/api/src/testing/pg/global-setup.ts`, `apps/api/src/testing/pg/databases.ts` (new), `apps/api/src/testing/pg/databases.pg.test.ts` (new), `apps/api/src/testing/pg/harness-db.ts` (new), `apps/api/src/testing/pg/harness-db.pg.test.ts` (new), `apps/api/src/testing/pg/cleanup.test.ts` (new), `pod-docs/codebase-structure.md`, `CONTRIBUTING.md`
- **Success criteria:**
  - `[test] two open leases are different databases, and a row written in one is absent from the other — apps/api/src/testing/pg/databases.pg.test.ts › leases are isolated`
  - `[test] after rows in every table (audit events included) and a release, the next lease has every table empty and the next audit id is 1 — apps/api/src/testing/pg/databases.pg.test.ts › a re-lease starts empty`
  - `[test] after resetDatabase, audit_event_no_truncate is enabled (tgenabled 'O'), and TRUNCATE and UPDATE of audit_event are still refused; a reset failing midway leaves the trigger enabled — apps/api/src/testing/pg/databases.pg.test.ts › reset never leaves the audit guard off`
  - `[test] 20 lease, write, release cycles take under 30 s in total (time logged) — apps/api/src/testing/pg/databases.pg.test.ts › reset is fast`
  - `[test] the stale filter drops names older than 6 h, keeps younger ones and ignores non-rampart_t_ names; teardown's filter matches only this run's databases — apps/api/src/testing/pg/cleanup.test.ts › cleanup touches only stale or own databases`
  - `[test] totp gives the code of a stored secret at a given time and throws "no stored MFA secret for x@y" when there is none — apps/api/src/testing/pg/harness-db.pg.test.ts › totp reads the stored secret`
  - `[test] enrollForHarness enrolls an unenrolled user and leaves an enrolled one's secret alone; makeSessionFull clears mfa_pending on that session only; clearMustChangePassword matches " Admin@Example.com " — apps/api/src/testing/pg/harness-db.pg.test.ts › MFA and password helpers match the SQLite harness`
  - `[test] seedFileVersion numbers 1 then 2, stores the bytes in the store, writes no audit event, and throws "no evidence item <id>" for an unknown item — apps/api/src/testing/pg/harness-db.pg.test.ts › seedFileVersion`
  - `[test] close() twice resolves and returns the database to the pool — apps/api/src/testing/pg/harness-db.pg.test.ts › close releases once`
  - `[test] the full suite is green with TEST_DATABASE_URL set and unset, and the e2e run is green — pnpm verify, pnpm e2e`
- **Depends on:** D1, K1, C1 (the docs describe all three)
- **One-way door:** none
- **Model:** opus

### P1: Schema parity and constraint-behaviour parity, SQLite vs Postgres
- **Scope:** `db/pg/testing/shape.ts` reads both engines into one normalized shape, then compares them:
  - **SQLite:** a migrated `:memory:` DB, read through `pragma table_info`, `index_list`/`index_info`, `foreign_key_list`, the `sqlite_master` CHECK names and triggers. Boolean columns are found through drizzle's `getTableConfig`.
  - **Postgres:** a scratch DB after `runPgMigrations`, read through `pg_catalog`, without the `drizzle` schema.
  - **The shape:** per table, the ordered columns (name, type class `text`/`text-nocase`/`integer`/`boolean`, not null, normalized default), the primary key, the FKs (columns, target, on delete), the CHECK names, the unique and partial indexes, and the other indexes; plus the triggers.
  - **The compare:** the only differences allowed are pinned exactly: the three dropped boolean CHECKs, plus `audit_event_no_truncate`. It also checks that every Postgres text column has collation `C`.

  Behaviour parity: one case table runs on both engines through raw SQL.
- **Files owned:** `apps/api/db/pg/testing/shape.ts` (new), `apps/api/db/pg/testing/shape.test.ts` (new), `apps/api/db/pg/parity.pg.test.ts` (new), `apps/api/db/pg/constraints.pg.test.ts` (new)
- **Success criteria:**
  - `[test] the comparator reports a planted missing column, a nullability flip, a type class change, a missing CHECK, an on-delete change and a non-partial unique index, each by table and name — apps/api/db/pg/testing/shape.test.ts › the comparator catches each kind of difference`
  - `[test] the SQLite shape has 25 tables, the boolean columns as boolean, user.email as text-nocase, and the two audit triggers — apps/api/db/pg/testing/shape.test.ts › reads today's SQLite schema`
  - `[test] Postgres and SQLite shapes are equal apart from exactly the pinned exceptions, and every pg text column is collation C — apps/api/db/pg/parity.pg.test.ts › the Postgres schema matches the SQLite schema`
  - `[test] every CHECK name on each engine has a refusing case and a passing edge case (e.g. review_cadence 1, 60 pass and 0, 61 refuse; sha256 of 63 or with "G" refuse), and both engines agree on each — apps/api/db/pg/constraints.pg.test.ts › every CHECK behaves the same on both engines`
  - `[test] a duplicate email in another case is refused, and a lookup in another case finds the row, on both engines; non-ASCII folding (É/é) is pinned as the one known difference — apps/api/db/pg/constraints.pg.test.ts › email is unique without case`
  - `[test] a second open POA&M item per requirement is refused and a closed one is allowed; FKs to a missing parent are refused; deleting a user cascades only to session; settings id 2 is refused — apps/api/db/pg/constraints.pg.test.ts › keys, partial unique and foreign keys behave the same`
  - `[test] ORDER BY on a text column sorts "B" < "a" < "é" (byte order) on both engines — apps/api/db/pg/constraints.pg.test.ts › text sorts in byte order on both engines`
- **Depends on:** D1
- **One-way door:** none
- **Model:** opus
