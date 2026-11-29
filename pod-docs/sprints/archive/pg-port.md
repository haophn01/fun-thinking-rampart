# Sprint: Postgres port: every repository, route and transaction async on Postgres

_From plan: pod-docs/plans/postgres-object-storage.md · Slug: pg-port · Status: complete · Generated: 2026-11-28 · Completed: 2026-11-29_

<!-- autopilot-run: started=2026-11-28T10:00:00-08:00 sprints=1 waves=4 -->

## Status board

| Wave | Slice | Title | Branch | PR | Status | Confidence | Depends on |
|------|-------|-------|--------|----|--------|------------|------------|
| 1 | F1 | Engine seam (writeTx/readTx), async signatures across the api, async audit and harness, on SQLite | pg-port-F1 | #56 | done | d891d5a | — |
| 2 | A1 | Engine-neutral auth, sessions, MFA, users, settings, security tests | pg-port-A1 | #62 | done | d7364d9 | F1 |
| 2 | G1 | Engine-neutral assessment, system profile, POA&M | pg-port-G1 | #62 | done | d7364d9 | F1 |
| 2 | V1 | Engine-neutral evidence, policies, uploads | pg-port-V1 | #62 | done | d7364d9 | F1 |
| 2 | S1 | Engine-neutral SSP data, SSP export and lint, route matrix | pg-port-S1 | #62 | done | d7364d9 | F1 |
| 2 | E1 | e2e servers get their own Postgres databases; CI e2e Postgres with TLS | pg-port-E1 | #62 | done | d7364d9 | F1 |
| 3 | X1 | The switch: app, harness, server, CLIs and e2e on Postgres; lint bans | pg-port-X1 | #64 | done | 8998b50 | A1, G1, V1, S1, E1 |
| 4 | R1 | Two-connection race tests: replay guard, recovery codes, audit chain, backfill | pg-port-R1 | #67 | done | 870ca69 | X1 |
| 4 | D1 | Docs: one engine, writeTx, Smoke recipe on Postgres | pg-port-D1 | #67 | done | 870ca69 | X1 |

## Shared contract

Everything in the earlier contracts (pg-foundation included) still holds, except where this section changes it.

### Coexistence: one engine at a time, switched in wave 3 (everyone)
- **Waves 1–2 run on SQLite only.** They make every api file *engine-neutral and async* while better-sqlite3 still runs the app, the harness and e2e. All 1,373+ tests stay green after each wave.
- **Wave 3 (X1) flips the seam** (`apps/api/src/db/`) to Postgres. From then on Postgres is the only engine for the app, `createHarness`, `server.ts`, `db:migrate`, `admin:reset-mfa` and every e2e server. The whole unit suite runs on Postgres, on both OSes in CI.
- **SQLite stays only as legacy code:** `apps/api/db/schema.ts`, `db/client.ts`, `db/migrations/` and `db/*.test.ts` keep running unchanged, for P1's parity tests and the data-migration tool. `better-sqlite3` stays a dependency. No file under `apps/api/src/` imports them after X1. `DATABASE_PATH` stays in config, but the app no longer opens it.
- **Not chosen, and why:**
  - **An engine switch per process** would mean writing every repository twice. drizzle's sqlite-core and pg-core tables are different types, and better-sqlite3 transactions can't take async callbacks.
  - **Running the unit suite on both engines** has the same problem.
  - So e2e moves to Postgres in this sprint, not in object-storage. object-storage still adds RustFS to e2e.
- **The human's app** runs SQLite from its own checkout on 3800, and no slice restarts it or touches `apps/api/data/`. After X1, this branch's `pnpm start` needs `DATABASE_URL`, so the human's app must not be started from this branch before data-migration.

### Conventions (everyone)
- **Ports.** Never 3800, nor anything in 2679–3478 or 3508–3707: the default e2e ports 3290–3295 are inside that range on this machine, so override them every time.
  - **e2e:** run it as `E2E_WEB_PORT=3810 E2E_AUTH_PORT=3811 E2E_LOOK_API_PORT=3812 E2E_HOSTED_PORT=3813 corepack pnpm e2e`.
  - **Scratch Postgres:** F1, A1, X1 and R1 use 5441, G1 5442, V1 5443, S1 5444, E1 5445. D1 needs none.
  - **Dev api, if needed:** A1 3820, G1 3821, V1 3822, S1 3823.
- **Local Postgres:** use pg-foundation's portable recipe, and add `-c max_connections=200` to the `pg_ctl … -o` options, since every vitest worker leases a pool of 4.
- **TLS for local e2e (E1, X1, R1):** after `initdb`, run `& "C:\Program Files\Git\usr\bin\openssl.exe" req -new -x509 -days 2 -nodes -subj "/CN=127.0.0.1" -keyout <data>\server.key -out <data>\server.crt`. Then start with `-c ssl=on`, and set `$env:TEST_DATABASE_TLS = 'true'`.
- **Verify:** `corepack pnpm verify` runs with `TEST_DATABASE_URL` set. In waves 1–2, also run it once unset (the pg suites skip). From X1 on, unset is expected to fail with X1's message.
- **e2e and CI:** exactly one slice per wave runs `pnpm e2e` locally and reads the wave PR's CI: F1, E1, X1, R1.
- **Lockfile:** no slice changes dependencies or `pnpm-lock.yaml`. If one seems needed, stop and queue it.
- **Rules carried over:**
  - no control bytes or U+FFFD in source
  - `// nosemgrep: <rule> — <reason>` on secret-looking test literals, and `# gitleaks:allow` on fake credentials
  - `corepack pnpm` only, with the pnpm shims on PATH for scripts
  - the Windows vitest exit 3221226505: rerun once
  - spawned-process tests get `{ timeout: 120_000 }`
- **Test names:** keep every existing test name and path. `SECURITY.md` cites them (`tests/repo/security-md.test.ts`). Converting a test to async is not a rename.

### The engine seam: `apps/api/src/db/` (F1 builds it on SQLite; X1 flips it)
- **`index.ts` exports the following.** No other `src/` file names an engine:
  - `type AppDb`. W1–2: `BetterSQLite3Database<typeof schema>`. From X1: `PgAppDb`.
  - `type AppTx`. W1–2: `AppDb`. From X1: drizzle's pg transaction for that schema.
  - `type Queryable`: what a function takes when it may run in or out of a transaction.
  - `writeTx<T>(db, fn: (tx: AppTx) => Promise<T>, { lockTimeoutMs = 10_000 } = {}): Promise<T>`
  - `readTx<T>(db, fn): Promise<T>`
  - `inWriteTx(): boolean`
  - `first<T>(rows: readonly T[]): T | undefined`
  - `ping(db): Promise<void>`
  - `WRITE_LOCK_KEY = 0x52414d57`. It is not `MIGRATION_LOCK_KEY`.
- **`tables.ts`:** `export * from '../../db/schema'`. From X1 it re-exports the pg schema, plus the enum lists (`ROLES`, …) from `db/schema`. Every `src/` file imports tables and enum lists only from here.
- **writeTx: the single writer.** App code writes only inside a `writeTx`.
  - **SQLite:** a per-database async mutex, then `BEGIN IMMEDIATE`, `fn(db)`, `COMMIT`.
  - **Postgres:** `db.transaction` at READ COMMITTED. Its first statement is `SET LOCAL lock_timeout = <ms>`, then `select pg_advisory_xact_lock(WRITE_LOCK_KEY)`. The lock spans pools and processes, which reproduces SQLite's single writer.
  - **Edges:**
    - **Resolve:** commits, then returns the value.
    - **Reject:** rolls back every write, then rethrows the same error. An `AppError` thrown inside also rolls back.
    - **Two writers:** run one after the other. The second one's first read sees the first one's commit.
    - **Nesting:** a `writeTx` or `readTx` started inside either one rejects with `already in a transaction` before its `fn` runs. Detection uses AsyncLocalStorage.
    - **Lock timeout:** a lock wait longer than `lockTimeoutMs` rejects (Postgres 55P03) and writes nothing. This applies on Postgres only.
- **readTx: one read snapshot.**
  - **SQLite:** the same mutex, then `BEGIN`, with `PRAGMA query_only = ON` until the end.
  - **Postgres:** `isolationLevel: 'repeatable read', accessMode: 'read only'`.
  - **Edges:** a write inside it rejects and stores nothing. `inWriteTx()` is false inside it.
- **`ping`** runs `select 1`. `GET /api/health` uses it, with today's `db_unavailable` mapping.

### Port rules: what "engine-neutral" means (every slice that ports a file)
- **Async everywhere:** every function that touches the DB returns a Promise, and every call awaits it.
- **Terminal calls:**
  - `.all()` and `.run()` become `await q`.
  - `.get()` becomes `first(await q.limit(1))`, or `first(await q.returning(…))` for writes.
  - `result.changes > 0` becomes `(await q.returning({ id: t.<pk> })).length > 0`.
  - `lastInsertRowid` becomes `.returning({ id })`.
  - `sql<number>\`count(*)\`` becomes drizzle's `count()`.
- **Today's sync blocks keep their atomicity.**
  - **One block, one `writeTx`:** each run of statements that writes, with no `await` between them in today's code, becomes one `writeTx`. Every `db.transaction` maps to one as well. Examples: the guard's session touch, sign-in's failure count, upload version numbering.
  - **Throw after the commit:** a block that writes and then refuses (wrong password, wrong code, expired session) returns an outcome from the `writeTx`, and its caller throws only after it commits. A refusal must never roll back its own failure count or audit event.
  - **No slow work inside a writeTx:** no file store I/O and no password hashing, as today.
  - **Never catch and continue:** don't catch a statement error inside a `writeTx` and keep going, because Postgres aborts the transaction.
- **Total order:** every multi-row read whose order reaches a response or a test ends its `ORDER BY` with the primary key.
  - **No `ORDER BY` today:** SQLite returned rowid (insertion) order, so the read gets an explicit `created_at, <pk>` (`id` for identity tables).
  - **Replacements:** `sql\`rowid\`` becomes the primary key, and `collate nocase` becomes `lower(col)`. That fold is ASCII-only on both engines, because pg text is `COLLATE "C"`.
  - **Tests:** a test that relied on same-instant insertion order moves the clock 1 ms between creates. It still asserts the order.
- **Tests:** they use `await createHarness()`, `await h.totp()`, and `h.db` with `tables.ts` and the forms above. They never use `h.handle`, raw `prepare`, `pragma` or a file database. Use the harness helpers below instead.
- **Marker and scanner (F1):**
  - **The marker:** the first line `// pg-port: sqlite-sync` marks a file not yet ported.
  - **`apps/api/src/db/seam.test.ts`** scans every `.ts` file under `apps/api/src/`, except `src/db/**` and `src/testing/harness.ts`. A file without the marker must contain none of the following:
    - `/\.(get|all|run|values)\(\)/`
    - `.changes`, `lastInsertRowid`, `count(*)`, `rowid` or `collate nocase`
    - `.transaction(`
    - `handle.sqlite`, `.prepare(`, `.pragma(` or `.pluck(`
    - imports of `db/client`, `db/schema`, `better-sqlite3` or `drizzle-orm/better-sqlite3`
  - **Who removes markers:** F1 marks every file it didn't fully port, and each wave-2 slice removes the markers in its folders. After wave 2, only `src/server.ts`, `src/auth/mfa/cli.ts`, `src/auth/mfa/cli.test.ts` and `src/audit/prepare.test.ts` may still carry one, and X1 ports them. From X1 on, no file may carry it.

### Audit on the seam (F1)
- **`recordAudit(tx: AppTx, event): Promise<number | null>`** keeps today's behaviour: the deep-equal skip, secret stripping and the hash.
  - It throws `recordAudit must run inside writeTx` and writes nothing when `inWriteTx()` is false.
  - It reads the head hash and inserts with `.returning({ id })` in that transaction.
- **`chainAuditLog(db)`** runs in one `writeTx`. **`verifyAuditChain(db, now)`** runs in one `readTx`. **`prepareDatabase`**, **`latestAuditHash`** and **`listAudit`** are async.

### Harness (F1; X1 swaps its insides)
- **`createHarness(options): Promise<Harness>`:** `h.totp` returns `Promise<string>`. The rest of the signatures and semantics are unchanged.
- **New neutral helpers.** Only `src/testing` touches triggers or foreign keys.
  - `h.reopen(): Promise<Harness>`: closes this app (not the DB) and gives a new app on the same database, store, clock and keys (on Postgres, also a new pool). The DB closes when the last one closes.
  - `h.removeAssessments(): Promise<void>`: a database with no assessment, for the 404 tests. SQLite: foreign keys off, delete, back on. Postgres: in one transaction, disable the audit truncate trigger, `TRUNCATE assessment CASCADE`, re-enable.
  - `h.tamperAudit(id, set)` and `h.deleteAuditEvent(id)`: they bypass the audit guard for the Verify tests, inside one transaction, and the guard is on again after.
- **From X1:** `createHarness` wraps `createHarnessDb()` (its `secretKey`, `keys`, `clock`, `store`) around `buildApp`.
  - `env.RAMPART_SECRET_KEY: ''` means `secretKeyHex: null`.
  - `h.db` is a `PgAppDb`, `h.handle` a `PgHandle`, and `h.url` the lease.
  - `close()` closes the app, then releases the lease. A second call is a no-op.
  - `buildApp` stays synchronous.

### The switch (X1)
- **Rewire:**
  - `server.ts`: config, then the startup check, the key, `openPgDb(databaseUrl)`, `runPgMigrations`, `chainAuditLog`, listen. On close it runs `handle.close()`.
  - The built `dist/server.js` must find `db/pg/migrations`.
  - `db:migrate` and `admin:reset-mfa` use `DATABASE_URL`. The CLI never migrates. On a database without the schema it prints `Start Rampart once to update the database, then run this again.` No message prints the password.
- **The startup rule `database-url-required`** comes right before `hosted-database-tls`, in every mode.
  - It is broken when `databaseUrl === null`.
  - Its explanation: "DATABASE_URL is not set: Rampart keeps its data in Postgres (see the Smoke recipe)".
  - This drops K1's "hosted with no DATABASE_URL passes" case, which object-storage had planned to drop.
- **Text with a NUL byte:** Postgres text can't hold U+0000, and SQLite stored it. A Postgres error with SQLSTATE `22021` now answers 400 `validation_failed` and writes nothing, instead of a 500.
- **Tests:**
  - `apps/api/vitest.config.ts` (`@rampart/api`) gains `globalSetup: ['src/testing/pg/global-setup.ts']`, `testTimeout: 30_000` and `hookTimeout: 60_000`, and drops the `*.pg.test.ts` exclusion. The root `api-pg` project is removed.
  - Without `TEST_DATABASE_URL`, `createHarness` rejects with `TEST_DATABASE_URL is not set: the api tests need Postgres (see the Smoke recipe)`. Pure suites still run.
- **Lint, in `eslint.config.js` for `apps/api/src/**`:**
  - `no-restricted-imports` for the four SQLite modules, with `src/db/tables.ts` allowed to read the enum lists from `db/schema`
  - `no-restricted-syntax` for `.transaction(` outside `src/db/`
  - pinned explicitly: `no-floating-promises`, `no-misused-promises`, `await-thenable` and `require-await`, all `error`

### e2e on Postgres (E1 prepares it in wave 2; X1 makes it live)
- **Its own database:** every e2e server (config 3290, auth, look, hosted) gets a fresh database on the `TEST_DATABASE_URL` server.
  - **Naming:** `createScratchDatabase(url, 'e2e' + name)` names it `rampart_t_<epoch>_<hex>_s_e2e<name>`, so H1's 6 h cleanup catches leftovers.
  - **Teardown:** the run drops all of them.
  - **Unset URL:** without `TEST_DATABASE_URL`, `pnpm e2e` fails at once, naming it.
- **The hosted server** gets the following. Until object-storage, the app reads no `S3_*` setting, and nothing contacts that endpoint:
  - **Database:** its URL with `sslmode=require`.
  - **S3:** `S3_ENDPOINT=https://s3.rampart-e2e.invalid`, `S3_BUCKET=rampart`, `S3_ACCESS_KEY_ID=e2e-placeholder` and `S3_SECRET_ACCESS_KEY=e2e-placeholder-secret` (`# gitleaks:allow`).
- **The TLS probe:** the e2e global setup connects once with `sslmode=require`. Without TLS it fails with `pnpm e2e needs a Postgres with TLS at TEST_DATABASE_URL (the hosted check uses sslmode=require)`.
- **The CI e2e job:**
  - **Postgres 17 with TLS on both OSes:** `ikalnytskyi/action-setup-postgres`, the SHA already pinned, with its `ssl` input. If that version has none, add a step that makes a self-signed cert with openssl and runs `ALTER SYSTEM SET ssl = on` plus a reload.
  - **Credentials:** user, password and database `rampart`, port 5432.
  - **Job env:** `TEST_DATABASE_URL` and `TEST_DATABASE_TLS: 'true'`.
  - **Other jobs:** unchanged.

## Per-slice detail

### F1: Engine seam (writeTx/readTx), async signatures across the api, async audit and harness, on SQLite
- **Scope:**
  - **The seam:** the Engine seam section on SQLite, plus the Audit and Harness sections (the SQLite insides of the helpers).
  - **The shallow pass over all of `apps/api/src`:**
    - every DB-touching function made async and awaited, every transaction mapped to `writeTx`/`readTx`, and each sync write block wrapped as the Port rules say, throwing after the commit
    - `runResetMfa` async on its own handle
    - all test call sites updated (`await createHarness()`, `await h.totp()`, and awaits on changed functions)
  - **Fully port these files:** `src/db/**`, `src/audit/**` (apart from the raw tamper code in `verify.test.ts`, which moves to the harness helpers), `src/app.ts`, `app.test.ts`, `src/routes/index.ts`, `harness.ts` and `harness.test.ts`.
  - **Mark every other file** that still has a SQLite form.
  - **Docs:** append a decisions entry: the staged port, writes only in `writeTx` under one advisory lock (it stands in for the plan's "row locks or serializable"), and the total-order rule.
  - **Don't:** change any response, message or audit event.
- **Files owned:**
  - every `.ts` file under `apps/api/src/` except `src/testing/pg/**` and `src/contract/**` (F1 is alone in its wave)
  - new: `apps/api/src/db/index.ts`, `apps/api/src/db/tables.ts`, `apps/api/src/db/tx.test.ts`, `apps/api/src/db/seam.test.ts`
  - `pod-docs/decisions.md`
- **Tests first:** `src/db/tx.test.ts` against the missing module.
- **Success criteria:**
  - `[test] writeTx commits and returns the value; a rejection or an AppError inside rolls back every write and rethrows the same error — apps/api/src/db/tx.test.ts › writeTx commits, or rolls back on throw`
  - `[test] two writeTx started together run one after the other, and the second one's first read sees the first one's insert — apps/api/src/db/tx.test.ts › writers run one at a time`
  - `[test] writeTx or readTx inside writeTx or readTx rejects with "already in a transaction" before its fn runs; an outer one that catches it still commits — apps/api/src/db/tx.test.ts › transactions don't nest`
  - `[test] a write inside readTx rejects and stores nothing; inWriteTx is true only inside writeTx — apps/api/src/db/tx.test.ts › readTx is one read-only snapshot`
  - `[test] first([]) is undefined and first([a, b]) is a; ping resolves; health answers as before with the DB open and closed — apps/api/src/db/tx.test.ts › first and ping`
  - `[test] recordAudit outside writeTx throws "recordAudit must run inside writeTx" and writes nothing; inside, it returns ids 1, 2 and links prev_hash — apps/api/src/audit/record.test.ts › recordAudit needs writeTx`
  - `[test] a fixture line of each SQLite-only form is caught, and a marked file is skipped — apps/api/src/db/seam.test.ts › the scanner catches each SQLite-only form`
  - `[test] every unmarked file under apps/api/src is engine-neutral — apps/api/src/db/seam.test.ts › files without the pg-port marker are engine-neutral`
  - `[test] a wrong password still counts toward the lockout and the 5th still locks (throw after commit) — apps/api/src/auth/sign-in.test.ts › a refused sign-in keeps its failure count`
  - `[test] h.reopen keeps the data and the stored MFA secret; h.removeAssessments leaves no assessment; h.tamperAudit and h.deleteAuditEvent leave the audit guard on (a plain UPDATE is still refused) — apps/api/src/testing/harness.test.ts › engine-neutral helpers`
  - `[test] pnpm verify is green with TEST_DATABASE_URL set and unset, and pnpm e2e is green, on SQLite — pnpm verify, pnpm e2e`
- **Depends on:** —
- **One-way door:** none. Revert the slice's merge commit.
- **Model:** opus

### A1: Engine-neutral auth, sessions, MFA, users, settings, security tests
- **Scope:**
  - Apply the Port rules to its files and remove their markers. `auth/mfa/cli.ts` and `cli.test.ts` keep theirs.
  - **Write-once updates:** `storePendingSecret`, `markEnrolled`, `acceptStep`, `spendRecoveryCode`, `lockSession` and `unlockSession` keep their true/false answers through `.returning`.
  - **Atomic blocks:** `resolveSession`'s delete or touch, `rotateSession` and the lockout counters each run in one `writeTx`.
  - **Users list:** `collate nocase` becomes `lower()`.
  - **Restart-style tests** move to `h.reopen()`.
- **Files owned:** `apps/api/src/auth/**`, `apps/api/src/users/**`, `apps/api/src/settings/**`, and `apps/api/src/security/**` except `route-matrix.ts` and `route-matrix.test.ts`
- **Tests first:** the users-order test.
- **Success criteria:**
  - `[test] no file A1 owns carries the marker except cli.ts and cli.test.ts, and the scanner passes — apps/api/src/db/seam.test.ts › files without the pg-port marker are engine-neutral`
  - `[test] the users list sorts "bob", "Bob", "Carl", "Émile" by ASCII-folded display name, then display name, then email, as before — apps/api/src/users/users.test.ts › users list order folds ASCII case only`
  - `[test] acceptStep for a step is true once, false on a repeat and for a lower step; spendRecoveryCode is true once per code; lockSession is true only when unlocked — apps/api/src/auth/mfa/verify.test.ts › write-once answers survive the port`
  - `[test] two verifies with the same code at once still give exactly one 200 — apps/api/src/auth/mfa/verify.test.ts › two verifies with the same code at once: exactly one gives 200`
  - `[test] an expired session is deleted and the request answers 401; a locked one doesn't move last_seen_at — apps/api/src/auth/session.test.ts › existing expiry and lock tests, unchanged in name`
  - `[test] pnpm verify green (set and unset) — pnpm verify`
- **Depends on:** F1
- **One-way door:** none
- **Model:** opus

### G1: Engine-neutral assessment, system profile, POA&M
- **Scope:**
  - Apply the Port rules to its files and remove their markers.
  - **The active assessment:** `orderBy(createdAt, rowid)` becomes `createdAt, id`, so it is still the earliest created, with ties now going to the smaller id.
  - **List reads** get a total order.
  - **Tests:** the FK-off deletes move to `h.removeAssessments()`.
- **Files owned:** `apps/api/src/assessment/**`, `apps/api/src/system-profile/**`, `apps/api/src/poam/**`
- **Tests first:** the active-assessment tie test.
- **Success criteria:**
  - `[test] no file G1 owns carries the marker — apps/api/src/db/seam.test.ts › files without the pg-port marker are engine-neutral`
  - `[test] of two assessments created at the same instant, the active one has the smaller id; one created 1 ms earlier wins whatever its id — apps/api/src/assessment/view.test.ts › the active assessment is the earliest created, then the smallest id`
  - `[test] two POA&M items created at the same instant list in id order, and 1 ms apart in created order — apps/api/src/poam/view.test.ts › POA&M items have a total order`
  - `[test] with no assessment, the assessment, system-profile and POA&M reads and writes answer 404 — existing tests in assessment/requirements.test.ts and system-profile/routes.test.ts, unchanged in name`
  - `[test] pnpm verify green (set and unset) — pnpm verify`
- **Depends on:** F1
- **One-way door:** none
- **Model:** sonnet

### V1: Engine-neutral evidence, policies, uploads
- **Scope:** apply the Port rules to its files and remove their markers. Each version number (max + 1) is read and inserted in one `writeTx`, with the store `put` before it. Lists get a total order.
- **Files owned:** `apps/api/src/evidence/**`, `apps/api/src/policies/**`, `apps/api/src/uploads/**`
- **Tests first:** the concurrent-upload test.
- **Success criteria:**
  - `[test] no file V1 owns carries the marker — apps/api/src/db/seam.test.ts › files without the pg-port marker are engine-neutral`
  - `[test] two uploads to one evidence item sent together get versions 1 and 2, with two audit events — apps/api/src/evidence/versions.test.ts › concurrent uploads number versions once each`
  - `[test] the same for a policy — apps/api/src/policies/versions.test.ts › concurrent uploads number versions once each`
  - `[test] a refused upload (415 file_refused) stores and audits nothing, as before — apps/api/src/uploads/upload-guard.test.ts › existing tests, unchanged in name`
  - `[test] pnpm verify green (set and unset) — pnpm verify`
- **Depends on:** F1
- **One-way door:** none
- **Model:** sonnet

### S1: Engine-neutral SSP data, SSP export and lint, route matrix
- **Scope:**
  - Apply the Port rules to its files and remove their markers.
  - **Tests:** the restart tests move to `h.reopen()`, and the FK-off deletes to `h.removeAssessments()`.
  - **`route-matrix.ts`:** its seeding uses the neutral forms, and its `rowid` becomes `id`.
  - **Export revision:** the export still appends its revision only after the render succeeds.
  - **Queue fold-in:** `actorOf` comes from `ssp-data/common.ts` instead of a copy per `routes.ts` (the 2026-11-25 queue entry).
- **Files owned:** `apps/api/src/ssp-data/**`, `apps/api/src/ssp/**`, `apps/api/src/security/route-matrix.ts`, `apps/api/src/security/route-matrix.test.ts`
- **Tests first:** the `actorOf` test in `ssp-data/common.test.ts`.
- **Success criteria:**
  - `[test] no file S1 owns carries the marker — apps/api/src/db/seam.test.ts › files without the pg-port marker are engine-neutral`
  - `[test] actorOf gives the session user's id and the request id, and every ssp-data routes.ts imports it from common — apps/api/src/ssp-data/common.test.ts › actorOf is shared`
  - `[test] each collection (roles, assets, diagrams, providers) lists two rows created at the same instant in id order — apps/api/src/ssp-data/common.test.ts › SSP collections have a total order`
  - `[test] a row and its soft removal survive a reopen, for every collection — existing restart tests in ssp-data/*/*.test.ts, unchanged in name`
  - `[test] a failing render appends no export revision; a good one appends exactly one — apps/api/src/ssp/export.test.ts › existing tests, unchanged in name`
  - `[test] the route matrix still covers every route — apps/api/src/security/route-matrix.test.ts › existing tests`
  - `[test] pnpm verify green (set and unset) — pnpm verify`
- **Depends on:** F1
- **One-way door:** none
- **Model:** sonnet

### E1: e2e servers get their own Postgres databases; CI e2e Postgres with TLS
- **Scope:**
  - **The e2e section of the contract,** while the app still runs SQLite: every server gets its `DATABASE_URL` and keeps its `DATABASE_PATH` until X1. The helpers live in `e2e/helpers/databases.ts` (`e2eDatabase(name, { tls })`, `probeTls(url)`, the hosted env) and are tested from `tests/repo/`.
  - **CI:** update `ci-workflow.test.ts`'s e2e pin, keeping its test names.
  - **Docs:** a decisions entry for the TLS e2e Postgres and the placeholder S3 settings, and that object-storage replaces them with RustFS.
  - **Don't:** touch `apps/api/`.
- **Files owned:**
  - `playwright.config.ts`, `e2e/auth.spec.ts`, `e2e/look.spec.ts`, `e2e/security.spec.ts`
  - `e2e/helpers/databases.ts` (new), `e2e/global-setup.ts` (new), `e2e/global-teardown.ts` (new)
  - `.github/workflows/pod-ci.yml`, `tests/repo/ci-workflow.test.ts`, `tests/repo/e2e-databases.test.ts` (new)
  - `pod-docs/decisions.md`
- **Tests first:** `tests/repo/e2e-databases.test.ts`.
- **Success criteria:**
  - `[test] e2eDatabase names match rampart_t_<epoch>_<8 hex>_s_e2e<name> with name ≤ 13 [a-z0-9]; the url keeps the credentials; tls sets sslmode=require, replacing any other sslmode — tests/repo/e2e-databases.test.ts › e2e databases follow the scratch naming`
  - `[test] the hosted env passes loadConfig and assertSafeStartup with HOSTED=true, SERVE_WEB=true and the key; without sslmode, hosted-database-tls fires — tests/repo/e2e-databases.test.ts › the hosted e2e env passes the hosted startup rules`
  - `[test] the e2e global setup with TEST_DATABASE_URL unset throws, naming it; probeTls resolves when TEST_DATABASE_TLS=true and otherwise rejects with the contract's message (runs when the URL is set) — tests/repo/e2e-databases.test.ts › e2e needs TEST_DATABASE_URL with TLS`
  - `[test] the e2e job has the TLS Postgres step on both OSes, TEST_DATABASE_URL and TEST_DATABASE_TLS, then its earlier steps in order; verify and the other jobs are unchanged — tests/repo/ci-workflow.test.ts › e2e job gets a TLS Postgres on both OSes`
  - `[test] pnpm e2e is green, and after the run no rampart_t_*_s_e2e* database is left — pnpm e2e`
  - `[manual] on the wave PR, both e2e jobs log the TLS probe passing — read the CI logs`
- **Depends on:** F1 (so its e2e run includes the shallow pass)
- **One-way door:** none. This is CI and test tooling only; revert the slice's merge commit.
- **Model:** opus

### X1: The switch: app, harness, server, CLIs and e2e on Postgres; lint bans
- **Scope:**
  - **The contract's Switch section:** the seam's Postgres side and the harness on `createHarnessDb`.
  - **Port the four remaining marked files.** `prepare.test.ts` seeds legacy unhashed events by plain insert, which the trigger allows.
  - **Remove the marker support,** so the scanner checks every file.
  - **Fix whatever runs differently on Postgres** in any `apps/api/src` file, by the Port rules: ordering, constraint errors, raw SQL.
  - **Queue fold-in, H1's 2026-11-28 entry:** `createHarnessDb` refuses a `secretKeyHex` that isn't 64 hex characters (`secretKeyHex must be 64 hex characters`), plus a test of the no-URL path.
  - **e2e:** the servers drop `DATABASE_PATH`.
  - **Docs:** a decisions entry for `database-url-required` and NUL → 400.
- **Files owned:**
  - every file under `apps/api/src/` and `apps/api/db/migrate.ts`
  - `apps/api/vitest.config.ts`, `vitest.config.ts`, `eslint.config.js`, `scripts/start.ts`, `apps/api/tsup.config.ts`
  - `playwright.config.ts`, `e2e/**`, `tests/repo/lint-rules.test.ts` (new)
  - `pod-docs/decisions.md`

  X1 is alone in its wave.
- **Tests first:** rerun `src/db/tx.test.ts` on Postgres, plus the new Postgres-only cases.
- **Success criteria:**
  - `[test] F1's tx.test cases pass on Postgres unchanged — apps/api/src/db/tx.test.ts › (all F1 names)`
  - `[test] a writeTx on a second pool waits for the first one's lock and then sees its commit (READ COMMITTED) — apps/api/src/db/tx.test.ts › the write lock spans pools`
  - `[test] with the lock held elsewhere, writeTx({ lockTimeoutMs: 200 }) rejects within 2 s and writes nothing — apps/api/src/db/tx.test.ts › a lock wait times out`
  - `[test] readTx sees one snapshot while another pool commits mid-read — apps/api/src/db/tx.test.ts › readTx is one read-only snapshot on Postgres`
  - `[test] no file carries the marker, and the scanner passes on all of apps/api/src — apps/api/src/db/seam.test.ts › files without the pg-port marker are engine-neutral`
  - `[test] for apps/api/src/app.ts the four promise rules are error, the SQLite imports are restricted, and .transaction( outside src/db is restricted; a planted import fails lint — tests/repo/lint-rules.test.ts › api async and engine rules are errors`
  - `[test] requireTestDatabaseUrl({}) throws the contract's message; a lease without the URL rejects with it — apps/api/src/testing/pg/env.test.ts › the api suites need TEST_DATABASE_URL`
  - `[test] secretKeyHex "abc" and a 64-character non-hex string are refused; null is a random key — apps/api/src/testing/pg/harness-db.pg.test.ts › secretKeyHex must be 64 hex`
  - `[test] database-url-required fires alone in local and hosted modes and is listed right before hosted-database-tls; a spawned server without DATABASE_URL exits 1 naming it and creates no SQLite file — apps/api/src/security/startup.test.ts › DATABASE_URL is required`
  - `[test] db:migrate and the server chain a legacy log on Postgres — apps/api/src/audit/prepare.test.ts › db:migrate chains a legacy log; › the server chains a legacy log before it listens`
  - `[test] admin:reset-mfa on Postgres: reset, unknown email, an unmigrated database message, an unreachable URL whose output lacks the password — apps/api/src/auth/mfa/cli.test.ts › existing names, plus › an unreachable database never prints the password`
  - `[test] a JSON string with U+0000 to POST /api/poam answers 400 validation_failed with no row and no audit event; GET /api/evidence/%00 answers 400 — apps/api/src/db/nul-text.test.ts › NUL text is a 400, never a 500`
  - `[test] the whole unit suite is green on Postgres, and pnpm e2e is green with every server on its own database and the hosted one over TLS — pnpm verify, pnpm e2e`
  - `[manual] on the wave PR, both verify jobs run the @rampart/api suite on Postgres with no fewer tests than before the sprint, and both e2e jobs are green — read the CI logs`
- **Depends on:** A1, G1, V1, S1, E1
- **One-way door:** none. The branch isn't on `main`, and the human's app keeps SQLite; revert the slice's merge commit.
- **Model:** opus

### R1: Two-connection race tests: replay guard, recovery codes, audit chain, backfill
- **Scope:**
  - **The plan's concurrency checks,** each on one leased database through two pools (`openPgDb(h.url)` twice), or two `buildApp` instances on those pools.
  - **Code changes:** none, unless a test finds a race. If one does, fix it through `writeTx` and record it in the PR.
  - **SECURITY.md:** add the concurrency rows to the Verification evidence, citing these tests.
- **Files owned:** `apps/api/src/db/races.pg.test.ts` (new), `SECURITY.md`
- **Tests first:** all of them. They should pass at once; any that fails is a real race.
- **Success criteria:**
  - `[test] 20 rounds of two apps verifying the same TOTP code at once give exactly one 200 and one 401 per round, and mfa_last_step equals that step — apps/api/src/db/races.pg.test.ts › the replay guard has one winner across connections`
  - `[test] two apps spending the same recovery code at once give one 200; used_at is set once, and the unused count drops by 1 — apps/api/src/db/races.pg.test.ts › a recovery code is spent once across connections`
  - `[test] 25 writeTx appends on each of two pools, interleaved, give 50 events; verifyAuditChain is ok, and each prev_hash is the previous event's hash — apps/api/src/db/races.pg.test.ts › audit appends never fork the chain`
  - `[test] 600 legacy unhashed events (over one 500 batch) chained on pool A while pool B appends 10: Verify is either ok with 610 checked, or names the first legacy event unchained with nothing chained; never prev_mismatch or hash_mismatch — apps/api/src/db/races.pg.test.ts › backfill and appends don't interleave`
  - `[test] the security-md test still passes with the new citations — tests/repo/security-md.test.ts`
  - `[test] pnpm verify and pnpm e2e green — pnpm verify, pnpm e2e`
- **Depends on:** X1
- **One-way door:** none
- **Model:** opus

### D1: Docs: one engine, writeTx, Smoke recipe on Postgres
- **Scope:**
  - **`codebase-structure.md`:**
    - **Stack:** Postgres is the app's only engine, and SQLite remains legacy. Describe the seam, `writeTx` (the single writer), the Port rules for new code and the merged `@rampart/api` test project.
    - **Smoke recipe:** `docker compose up -d --wait postgres`, `DATABASE_URL`, `TEST_DATABASE_URL`, TLS for e2e, and the e2e port overrides.
    - **CI:** the e2e job's Postgres.
  - **`README.md`:** setup with Postgres.
  - **`CONTRIBUTING.md`:** one line saying writes only inside `writeTx`.
  - **`feature-details`:**
    - `audit-log.md`: appends under the write lock
    - `mfa.md`: the replay guard on Postgres
    - `setup-and-sign-in.md`: `database-url-required` and NUL → 400
  - **Don't:** touch `SECURITY.md` (R1) or `features.md`.
- **Files owned:** `pod-docs/codebase-structure.md`, `README.md`, `CONTRIBUTING.md`, `pod-docs/feature-details/audit-log.md`, `pod-docs/feature-details/mfa.md`, `pod-docs/feature-details/setup-and-sign-in.md`
- **Success criteria:**
  - `[manual] following the new Smoke recipe from a clean clone, with Docker Postgres, starts the app on a chosen port and signs in with MFA — read and follow it`
  - `[manual] no doc still says the app runs on SQLite or names STORAGE_PATH as hosted storage beyond the object-storage note — grep the six files for "SQLite" and read each hit`
  - `[test] the repo suite (security-md, ci-workflow) still passes — pnpm verify`
- **Depends on:** X1
- **One-way door:** none
- **Model:** haiku
