# Decisions

_Shared: you and the agents both write here, and agents must follow what it says._

> Stub — authoritative architectural decisions for your project. One entry per decision; agents link here from `handoff-queue.md` Resolution lines.

## 2026-11-23 — merge target: default branch
Context: `/pod:ship` for plan `cmmc-l2-grc` asked where autopilot may merge unattended. Staging was offered as the recommended choice.
Decision: autopilot merges the final reviewed plan PR straight into `main` on github.com/haophn01/fun-thinking-rampart, with no `pod-staging` branch.
Consequences: unattended code reaches `main` once the reviewer passes it and CI is green. The policy's other gates still hold: one-way doors, low confidence, migrations in the final PR, and review failures all halt for the human.

## 2026-11-23 — SPRS point values from 32 CFR 170.24(c)(2)
Context: the sprint-planner found that the plan's 42 / 14 / 54 split (from the research) gives a floor of −196, not −203. It showed that no all-scored 1/3/5 split of 110 requirements can reach −203.
Decision: the orchestrator checked the regulation text (Cornell LII). It gives 44 requirements at 5 points (the 42 listed, plus IA.L2-3.5.3 and SC.L2-3.13.11 at their worst level), 14 at 3 and 51 at 1. CA.L2-3.12.4 (SSP) has no point value: it is a prerequisite, and without it the assessment can't be completed. The floor is 110 − 313 = −203, derived from the catalog data.
Consequences: the catalog count tests and the rules floor test use these values. A missing SSP returns "assessment incomplete" rather than a score. The IDs the source prints as "IA-L2-3.5.1" and "IA-L2-3.5.2" are normalized to dots.

<!-- ## YYYY-MM-DD — <title>
Context: <why this came up>
Decision: <what was decided>
Consequences: <trade-offs, follow-ups> -->

## 2026-11-25 — A Not Met requirement needs an open POA&M item before ACCEPT
Context: 32 CFR 170.24(c)(2)(i)(B)(6) says each Not Met requirement must have a POA&M. The plan's Verification has the stamp read ACCEPT only after reaching 88+ "with eligible POA&M items". The sprint-planner settled this for sprint `ssp-dashboard`.
Decision: the rules add a `poam_missing` blocker, citing 32 CFR 170.24(c)(2)(i)(B)(6), for each POA&M-eligible Not Met requirement with no **open** POA&M item. A closed item doesn't count. A requirement that is ineligible for a POA&M gets only `poam_ineligible`, never both. `Regulation` gains `poamRequiredForNotMet` (REGULATION v1.2.0). `AssessmentInput.openPoamRequirementIds` is optional: when it's absent the check is skipped, and the API always fills it. The blocker is still listed while the score is incomplete; the stamp reads HOLD either way. Built in R6 (PR #10).
Consequences: the dashboard's ACCEPT now matches the regulation. The workspace's live and what-if scores apply the same rule, because the view carries the open list. Switching `poamRequiredForNotMet` off in the regulation data turns the rule off.

## 2026-11-25 — Objective IDs for single-statement requirements (agent default — override anytime)
Context: 23 NIST SP 800-171A requirements have one unlettered "Determine if…" statement.
Decision: each gets a single objective `[a]` (e.g. `3.4.4[a]`), matching the CMMC assessment guide, so the total stays 320.
Consequences: users see these IDs on the assessment screen and in the SSP. Changing it means a catalog version bump plus a data migration for stored results.

## 2026-11-25 — 3.3.2 wording (agent default — override anytime)
Context: SP 800-171 Rev 2 and SP 800-171A word 3.3.2 slightly differently (a comma).
Decision: keep the Rev 2 wording ("…those users, so they can…"), through the catalog override listed in `packages/catalog/README.md`.
Consequences: it's cosmetic. Changing it is a one-line override plus a catalog version bump.

## 2026-11-25 — Selected "Not met" objective radio fill (agent default — override anytime)
Context: the look-3 draft fills a selected Not Met option in Signal Red, but the sprint scope said Ink.
Decision: the selected option is always filled Ink. Each option exposes `data-status`, so a red Not Met fill is a small CSS change.
Consequences: none for behavior.

## 2026-11-25 — No confirm step before resetting or deactivating yourself (agent default — override anytime)
Context: on your own row in Settings › Users, Reset password and Deactivate act immediately and end your session.
Decision: no confirm step. You land on Sign in with "Your session ended. Sign in again."
Consequences: an admin can sign themself out with one click. Adding a confirm dialog is a small UI change.

## 2026-11-25 — "Today" is the UTC date (agent default — override anytime)
Context: the plan review found that POA&M due dates, the 180-day clock and the closeout checks use the UTC calendar date. For a US user after about 4–5 pm local time, they read one day ahead.
Decision: keep UTC days, as `contract/poam.ts` documents.
Consequences: near the end of the US day, countdowns and "due today" can be off by one. Fixing it needs the user's time zone (a setting, or the browser's offset sent with requests).

## 2026-11-25 — SSP workspace tab keys and categorization reset (agent default)

- **Tab history:** clicking an SSP tab pushes a history entry, and clicking the selected tab adds none. Arrow, Home and End keys **replace** the `?tab=` entry, so Back doesn't step through every tab the keys passed.
- **Categorization reset:** clearing the categorization when it already holds the default counts as no change, so Save stays disabled. This follows the API's effective-value rule; the default is stored as null.
- **Why:** these match the WAI-ARIA tabs pattern and the API's rules. Raised as PENDING by W9 (plan `ssp-export-v2`, sprint `ssp-workspace`) and taken as defaults by the orchestrator. The human can change them.

## 2026-11-25 — SSP export v2 wording (agent default)

- **Cadence wording:** the record of changes says "every 1 month" when the cadence is 1, and "every <n> months" otherwise.
- **CUI file version line:** a file version on a CUI-flagged item prints `<caption> — <kind>: <title> v<n>, contains CUI, <fileName>, SHA-256 <sha>, <date>`, with no "(referenced: …)" suffix. The api never produces this case.
- **Why:** these were raised as PENDING by X2 (plan `ssp-export-v2`, sprint `ssp-export-lint`) and taken as defaults by the orchestrator. The human can change them.

## 2026-11-26 — Pre-export check wording (agent default)

- **Wording kept as built (W17):** the panel shows "Running the pre-export check…" while it loads, not "Loading…". The Export note reads "Findings don't block the export. Fix them first, or export as is.", not the contract's "The check only warns. You can export at any time." Both say the same thing.
- **Fixed in the wave merge:** the summary line was not announced to screen readers. It now has `aria-live="polite"`. `role="status"` would have collided with the info Alerts, which already use that role.
- **Why:** E4 raised these as PENDING (plan `ssp-export-v2`, sprint `ssp-export-lint`). The orchestrator took the wording as a default and fixed the accessibility gap.

## 2026-11-26 — SSP panels re-read when shown again (review fix)

- **What:** SSP workspace panels still mount once and stay mounted, so drafts survive. They now **re-read their data each time their tab is shown again** (re-select, Back, or the browser tab regaining focus). There's no separate reload on the export click, because a plain download link would race the write; Document control reloads when you return to it.
- **Embeddable:** a diagram is embeddable only if its stored bytes read as PNG or JPEG, not just its file name.
- **Why:** these came from the round-1 plan review of #23 (FIX 1 and FIX 2), fixed by F2.

## 2026-11-26 — zod runs jitless in the browser (orchestrator)

- **What:** `apps/api/src/contract/browser.ts` is the contract's first module. When it loads where a DOM exists (`window` and `document`), it calls `configureZodForBrowser()` (`z.config({ jitless: true })`), before any schema is built. The api (Node) keeps zod's JIT. A call in `main.tsx` would come too late, because zod decides per schema when the schema is built.
- **Why:** zod v4 probes `Function('')` on its first parse to decide whether to JIT. The strict web CSP (`script-src 'self'`, no `unsafe-eval`) blocks the probe and logs a `securitypolicyviolation` on every page. The app still worked, but the CSP would never be clean. Running jitless in the browser removes the probe without weakening the CSP or changing the lockfile. Found by E1 (plan `security-hardening`, sprint `sec-baseline`).

## 2026-11-26 — MFA design choices (sprint sec-mfa, agent defaults)

- **TOTP on `node:crypto`** (HMAC-SHA1, RFC 6238/4226, tested against the RFC vectors), not otplib. Replay state is ours either way, there's no dependency, and the e2e helpers share the module. This overrides the plan's "using otplib".
- **QR code:** `uqr` (runtime encoder) and `jsqr` (decoder, used only in tests) at exact versions. The api sends only an SVG path, checked by a strict regex. The web draws it as an inline `<svg>`, with no `data:` URL and no innerHTML.
- **Recovery codes:** 10 codes, stored as HMAC-SHA-256 under a key derived from `RAMPART_SECRET_KEY`. Saving them is confirmed in the browser only.
- **Lockout:** a wrong code at enrollment doesn't count toward the 5-failure lockout; a wrong code at the sign-in challenge does. The replay guard is monotonic.
- **Order and reset:** a user with a temporary password enrolls in MFA first, then changes the password. The admin MFA reset has no confirm step.
- **One-way door:** A2, turning the MFA gate on for every account. There's no migration. Back up `apps/api/data/rampart-secret.key` together with the database.

## 2026-11-27 — MFA enrollment keeps its pending secret; reset of an unfinished setup is audited (sec-mfa)

- **Pending secret:** showing enrollment again (a reload) returns the stored pending secret while it still decrypts, so a QR already scanned keeps working. A new secret is made only when none is stored or it can't be read. This came from G1's PENDING and was fixed in wave 2.
- **Unfinished setup:** an admin reset of a user who started but never confirmed setup clears the secret, ends their sessions and writes `user.mfa_reset` with `pendingSetup: true → false` (R1's choice, accepted).

## 2026-11-28 — RustFS replaces MinIO as the dev and CI S3 stand-in (human)

- **What:** the local and CI S3-compatible store is **RustFS** (Apache-2.0, MinIO-compatible), pinned by image digest in `docker-compose.yml` and the ubuntu CI job. Production storage is unchanged (R2 or Tigris).
- **Why:** MinIO stopped publishing community Docker images in late 2025; by 2026-11-28 `minio/minio` returns 404 on Docker Hub and the quay.io/ghcr mirrors need a sign-in or refuse. C1 raised it, and the human chose RustFS over LocalStack, SeaweedFS, or building MinIO from source.
- **The plan's wording** (Q13 "MinIO") is superseded by this entry. S3 suites still run on ubuntu only and skip on windows.

## 2026-11-28 — postgres.js 4.1.1 with drizzle 0.45 (agent default)

- **What:** the Postgres driver is `postgres` (postgres.js) **4.1.1**, exact-pinned, even though drizzle-orm 0.45 was written against the 3.x line. drizzle 0.45.4 declares the peer range `>=3`, and D1's tests of inserts, selects, booleans, citext and the migrator all pass on 4.1.1.
- **Fallback:** if pg-port hits a drizzle/postgres.js 4 incompatibility, drop to 3.4.9 (the latest 3.x), a one-line pin change, or to `pg` as the plan already allows. Raised by D1 (plan `postgres-object-storage`); accepted by the orchestrator.

## 2026-11-28 — Postgres in CI on both OSes, RustFS on ubuntu (pg-foundation, C1)

- **Postgres:** `docker-compose.yml` runs Postgres 17 (`postgres:17.12`, pinned by digest) on `127.0.0.1:${POSTGRES_PORT:-5432}`, user, password and database `rampart`. CI's verify job gets the same Postgres on both OSes: from compose on ubuntu, and natively on windows through `ikalnytskyi/action-setup-postgres` v9 (pinned by commit), because Windows runners can't run Linux service containers. Verify sets `TEST_DATABASE_URL`, so the Postgres tests run there. The e2e job is unchanged and gets no database.
- **RustFS:** compose runs `rustfs/rustfs:1.0.7` (pinned by digest) on `127.0.0.1:${RUSTFS_PORT:-5446}`, with its console on `${RUSTFS_CONSOLE_PORT:-5447}` (`/rustfs/console/`), root user `rampart`, password `rampart-dev-secret`, region `us-east-1`. A one-shot `rustfs-init`, the same image running the `rc` CLI it ships (so no second image), makes bucket `rampart` (`--ignore-existing`) and sets its anonymous access to `private`. It runs once RustFS is healthy, through `docker compose up -d --wait` or `docker compose run --rm rustfs-init`.
- **S3 test variables:** `TEST_S3_ENDPOINT`, `TEST_S3_BUCKET`, `TEST_S3_ACCESS_KEY`, `TEST_S3_SECRET` and `TEST_S3_REGION`, as the coordinator set them for RustFS. They replace the sprint contract's `TEST_S3_ACCESS_KEY_ID` / `TEST_S3_SECRET_ACCESS_KEY`, and the bucket is `rampart`, not `rampart-dev`. They are set on ubuntu CI with `TEST_S3_REQUIRED=true`, and empty on windows with `false`, so the S3 tests skip there.
- **The check** (`tests/repo/ci-services.test.ts`): `/health/ready` answers 200. A signed HEAD of the bucket answers 200, and of a missing bucket 404. An anonymous list answers 403. The plan's "missing bucket is 404" needs a signed request on RustFS, because an anonymous one answers 403 whether or not the bucket exists. Requests are signed with a small SigV4 in the test (node:crypto, checked against AWS's published example), because the lockfile has no S3 client yet.

## 2026-11-28 — The Postgres port is staged behind one seam; writes run one at a time under one lock (pg-port, F1)

- **Staged port:** `apps/api/src/db/` is the only `src/` module that names an engine. Waves 1–2 make every api file async and engine-neutral while SQLite still runs the app, the harness and e2e; X1 then swaps the seam's insides for Postgres. A file not yet ported starts with `// pg-port: sqlite-sync`, and `src/db/seam.test.ts` fails on any SQLite-only form in a file without it. Writing every repository twice (one per engine) was rejected: drizzle's sqlite-core and pg-core tables are different types, and better-sqlite3 transactions can't take async callbacks.
- **The single writer:** app code writes only inside `writeTx(db, fn)`. On SQLite it is a per-database async queue, then `BEGIN IMMEDIATE`; on Postgres it will be a READ COMMITTED transaction that first takes `pg_advisory_xact_lock(WRITE_LOCK_KEY)` with a `lock_timeout`. That one lock across pools and processes keeps SQLite's single-writer guarantees (the replay guard, recovery codes, the audit chain, version numbering) without reasoning about each race. It stands in for the plan's "row locks or serializable". Reads that need one snapshot use `readTx` (Verify). Transactions don't nest: a second one inside rejects with `already in a transaction`.
- **Throw after the commit:** a write that ends in a refusal (a wrong password, a wrong code) returns an outcome from its `writeTx`, and the caller throws only after the commit, so the refusal never rolls back its own failure count or audit event. `recordAudit` refuses to run outside a `writeTx`.
- **Total order:** every multi-row read whose order reaches a response or a test ends its `ORDER BY` with the primary key (`created_at, <pk>` where SQLite relied on rowid order), and `collate nocase` becomes `lower(col)`, ASCII-only on both engines. The wave-2 slices apply it as they port their files.

## 2026-11-28 — e2e gets a Postgres with TLS, and the hosted e2e server placeholder S3 settings (pg-port, E1)

- **Its own database per server:** `pnpm e2e` gives the config server and the auth, look and hosted servers a fresh database each on the server at `TEST_DATABASE_URL`, named `rampart_t_<epoch>_<8 hex>_s_e2e<name>` like the api tests' scratch databases, so H1's 6 h cleanup drops what a crashed run leaves. Without `TEST_DATABASE_URL` the run stops before the build, naming it. Playwright's `globalTeardown` (`e2e/global-teardown.ts`) drops them all. Until X1 the servers still keep their data in SQLite at `DATABASE_PATH`; they only receive `DATABASE_URL`.
- **Made while the config loads:** `playwright.config.ts` calls `setupE2eDatabases` (`e2e/global-setup.ts`) at load, not as Playwright's `globalSetup`, because Playwright starts the `webServer` before `globalSetup` and the config server needs its URL in its env (from X1, its database must exist before it starts). Workers load the config again and inherit the recorded URLs, so they make nothing. A run that never reaches the teardown (a failed build, a killed process) leaves its databases to the 6 h cleanup.
- **TLS:** the setup first connects once with `sslmode=require` and checks `pg_stat_ssl`. Without TLS it fails with `pnpm e2e needs a Postgres with TLS at TEST_DATABASE_URL (the hosted check uses sslmode=require)`. The hosted server's `DATABASE_URL` always carries `sslmode=require`, replacing any other sslmode, so the hosted startup rules run as production would. CI's e2e job gets native Postgres 17 on both OSes from `ikalnytskyi/action-setup-postgres` v9 (the commit verify already pins), whose `ssl: true` input makes a self-signed certificate and turns ssl on, so no openssl step of our own is needed. The job sets `TEST_DATABASE_URL` and `TEST_DATABASE_TLS: 'true'`. Locally, a Postgres with `ssl=on` and a self-signed certificate is enough (the compose Postgres has none).
- **Placeholder S3:** hosted mode with a `DATABASE_URL` requires the S3 settings (`hosted-needs-object-store`, https only), so the hosted e2e server gets `S3_ENDPOINT=https://s3.rampart-e2e.invalid`, `S3_BUCKET=rampart`, `S3_ACCESS_KEY_ID=e2e-placeholder` and `S3_SECRET_ACCESS_KEY=e2e-placeholder-secret`. The app reads no `S3_` setting yet and nothing contacts the endpoint (`.invalid` never resolves). Sprint object-storage replaces them with the RustFS that e2e then runs.
- **Superseded:** the placeholder S3 settings above are replaced by the run's bucket, per the 2026-11-29 E1 entries.
- **No shared scratch helper:** `e2e/helpers/databases.ts` names and makes the databases itself, through the api's `openPgDb`, because `apps/api/src/testing/pg/scratch.ts` reaches `vitest` through `env.ts`, and Playwright refuses to load vitest.

## 2026-11-28 — The e2e-databases test asks the server about TLS instead of trusting TEST_DATABASE_TLS (agent default)

- **What:** the sprint contract (pg-port E1) selected the TLS and no-TLS test branches by the `TEST_DATABASE_TLS` flag. In the wave check a local Postgres with TLS but no flag ran the no-TLS branch: the global setup succeeded instead of throwing, two tests failed, and the setup's four databases were left behind. The test now probes the server once at load and branches on the answer; `TEST_DATABASE_TLS=true` stays as CI's promise, which a test holds it to.
- **Why:** a test that assumes its environment from a flag can be wrong about it and leak; asking costs one connection.

## 2026-11-28 — The switch: Postgres is the app's only engine; DATABASE_URL is required, and NUL text is a 400 (pg-port, X1)

- **One engine:** the seam (`apps/api/src/db/`) now runs on Postgres for the app, `createHarness`, `server.ts`, `db:migrate`, `admin:reset-mfa` and every e2e server. SQLite stays only as legacy code under `apps/api/db/` (its schema, client, migrations and tests) for the parity tests and the data-migration tool. No file under `apps/api/src/` imports it, which lint (`no-restricted-imports`) and the seam scanner both enforce; `drizzle-orm/sqlite-core` is banned with the four SQLite modules, and `alias` comes from the seam.
- **`database-url-required`:** a startup rule in every mode, listed right before `hosted-database-tls`: "DATABASE_URL is not set: Rampart keeps its data in Postgres (see the Smoke recipe)". It replaces K1's "hosted with no DATABASE_URL passes" case. `DATABASE_PATH` stays in config, unread by the app. `db:migrate` and `admin:reset-mfa` say the same when it is unset; the CLI never migrates, answers `Start Rampart once to update the database, then run this again.` on a database without the schema, and names only `host:port/database` when it can't connect.
- **NUL text → 400:** Postgres text can't hold U+0000, which SQLite stored. A database error with SQLSTATE `22021` anywhere in the error's `cause` chain now answers 400 `validation_failed` ("The request contains a character that cannot be stored (U+0000)"); the statement's `writeTx` has rolled back, so nothing is stored and no audit event is written. Before, the same request stored the byte (SQLite) or would have been a 500. The test lives in `apps/api/src/db/nul-text.test.ts`: `nul.test.ts` is a reserved device name on Windows, which git refuses to check out there.
- **writeTx on Postgres:** writers on one pool queue in order in the process (so a pool's connections aren't all parked waiting for the lock), then take `pg_advisory_xact_lock(WRITE_LOCK_KEY)` after `SET LOCAL lock_timeout`. The in-process queue wait has no timeout, as on SQLite; only the lock wait does. `readTx` refuses `insert`/`update`/`delete` before sending them, because a refused statement aborts a Postgres transaction and the rest of the snapshot would fail; READ ONLY still refuses raw SQL that writes.
- **The harness on Postgres:** `createHarness` leases a database through `createHarnessDb` (which now refuses a `secretKeyHex` that isn't 64 hex characters), `reopen({ env })` is a restart on a new pool with a changed env, and `failAuditInsert(message)` replaces the `vi.mock` of `recordAudit` with a database-level fault. The helpers' triggers, functions and tables live in a `harness` schema that the last close (and the next lease of the same database) drops. `removeAssessments` is `TRUNCATE assessment CASCADE`, so the assessment's audit events go with it.

## 2026-11-29 — Every e2e server gets the run's bucket; the hosted one reaches it over https through a TLS endpoint (object-storage, E1)

- **The run's bucket:** `pnpm e2e` has one when all five `TEST_S3_*` are set (the compose RustFS, locally or on ubuntu CI), by the S3 test gate's rule (`e2eBucket`, `e2e/helpers/object-store.ts`). `TEST_S3_REQUIRED=true` without one stops the run while the config loads, before the build. The main process then sends the bucket one unsigned HEAD, before the databases are made: any HTTP answer passes (RustFS answers 403), and no answer stops the run naming `TEST_S3_ENDPOINT`. It logs one line, the bucket in use or that there is none (`setupE2eBucket`, `e2e/global-setup.ts`).
- **Every server's S3 settings come from the run:** each server's env spreads `serverS3Env(bucket)` (the config server, and `auth.spec.ts` and `look.spec.ts` after `...process.env`) or `hostedEnv(…)` (the hosted one): the bucket's five `S3_*` values, or `''` each without one, so an `S3_*` in the shell never reaches a server. `tests/repo/e2e-servers.test.ts` holds every server to it, and each keeps its own `STORAGE_PATH` in the run folder. The app reads no `S3_` setting until object-storage W1, so for now only the probe below uses the bucket.
- **The hosted server reaches it over https:** hosted mode refuses an http bucket (`hosted-s3-https`), so `e2e/security.spec.ts` starts a TLS endpoint in front of the bucket (`e2e/helpers/tls.ts`, on node:crypto, net and tls only). The run makes a P-256 certificate for 127.0.0.1 (a SAN for the IP, a critical CA:TRUE, valid for 2 days) and writes only the certificate, to `<run>/hosted/s3-ca.pem`; the key stays in memory. The server trusts it through `NODE_EXTRA_CA_CERTS`, which replaces any the shell set. Its `S3_ENDPOINT` is the endpoint's `https://127.0.0.1:<port>`. The endpoint passes each connection's bytes to the bucket unchanged, so the Host header the server signs, `127.0.0.1:<port>`, is the one RustFS checks. Before the server starts, the spec sends one HEAD of the bucket through the endpoint, trusting only that certificate.
- **Replaces** the placeholder S3 settings of 2026-11-28 (`https://s3.rampart-e2e.invalid`): they left `e2e/helpers/databases.ts`, and the hosted env's tests moved to `tests/repo/e2e-object-store.test.ts`.
- **Why:** no TLS switch enters the app (no "allow http" or extra-CA setting that a hosted install could misuse), and the hosted checks run hosted mode as production does: https to the bucket, `sslmode=require` to the database.
- **Not chosen:** RustFS serving TLS itself (a certificate in the compose file, and a second endpoint for verify's http suites), or openssl to make the certificate (a tool step on each OS; the dev machine's openssl config is broken).
- **The dev machine re-signs loopback TLS:** Norton's Web/Mail Shield sits between every local node client and server and re-signs a self-signed certificate with its "Norton Web/Mail Shield Self-signed Root", which nothing trusts. So no client there that trusts only the run's certificate can connect. `loopbackInterceptor` (`e2e/helpers/tls.ts`) tells by the certificate that arrives. The TLS tests in verify skip there, naming it, and fail in CI (`CI=true`) instead. A local `pnpm e2e` with `TEST_S3_*` set stops at the hosted checks with that message. In CI and in a Linux container they pass. (Agent default: override anytime.)

## 2026-11-29 — The S3 suites and the bucket-backed e2e run on ubuntu only, and the hosted e2e checks with them (object-storage, E1)

- **What:** verify's S3 suites (the `s3` store cases in `apps/api/storage/store.test.ts`, `apps/api/storage/s3-live.test.ts`, and `tests/repo/ci-services.test.ts`'s RustFS check) and the e2e run's bucket run on ubuntu only, against the compose RustFS, with `TEST_S3_REQUIRED=true` so a missing bucket fails them instead of skipping them. Windows CI has no S3: there verify skips the S3 suites, and the e2e job gets the five `TEST_S3_*` blank and `TEST_S3_REQUIRED=false`. This extends C1's decision of 2026-11-28 to the e2e job.
- **The e2e job:** on ubuntu, `docker compose up -d --wait rustfs` and `docker compose run --rm rustfs-init` before the Postgres step, and verify's ubuntu `TEST_S3_*` in the job env, in the same matrix form. `tests/repo/ci-workflow.test.ts › e2e job gets RustFS on ubuntu only` and `tests/repo/compose.test.ts › CI and compose agree` pin both.
- **Windows e2e keeps the rest:** the config, auth and look servers run every check there, on their run-folder stores, including the Windows-sensitive ones (the production build and its paths, the key file in the run folder, file names and the temp folders). Only the hosted checks skip.
- **The hosted e2e checks now run on ubuntu only.** `e2e/security.spec.ts › hosted mode sends HSTS and a __Host- Secure cookie` ran on both OSes against placeholder S3 settings. It needs a real https bucket now, so it runs where `TEST_S3_*` are set: ubuntu CI, and a local run with the compose RustFS. On windows, hosted mode keeps its checks in verify, which runs on both OSes: `apps/api/src/security/headers.test.ts › HSTS and upgrade only when hosted` and `apps/api/src/security/hosted.test.ts › setup sets __Host-rampart_session with HttpOnly; Secure; SameSite=Strict; Path=/`. A hosted install runs on Linux (Fly.io, in plan production-launch).
- **Why:** the S3 adapter is OS-independent HTTP, and its logic runs on both OSes through injected-fetch tests. The human's Windows machine runs RustFS as a Linux container under Docker Desktop, so a native Windows RustFS would test a setup nobody runs, and a Windows build of the pinned version is unverified.
- **Not chosen:** an in-process S3 double on windows: it only proves the code agrees with itself.

## 2026-11-29 — The S3 client is in-repo SigV4 on node:crypto and fetch; no dependency (object-storage, A1)

- **What:** `apps/api/storage/sigv4.ts` signs each request, and `apps/api/storage/s3.ts` sends it with Node's `fetch`. The app makes three kinds of request (PUT object, GET object, HEAD bucket). No S3 SDK or signer library is added, and `pnpm-lock.yaml` is not changed.
- **Why:** the app needs three requests on fixed-shape names, and C1's signer reproduces AWS's published example. `@aws-sdk/client-s3` brings about a hundred transitive packages under every supply-chain gate, and its 2025 default upload checksums broke several S3-compatible stores until they were switched off. A signer library would be a lockfile change and a review, for code we already have.
- **If RustFS refuses our signatures and the cause can't be found,** the slice stops and queues it. No dependency is added to get past it.

## 2026-11-29 — The bucket whenever the S3_ settings are set, checked at start; the production key's permissions (object-storage, W1)

- **What:** with the `S3_` settings set, every file is in the bucket, in every mode. Without them the api uses the local folder, which is local mode only, since hosted mode requires the S3 settings (`hosted-needs-object-store`). At start, after the startup rules and the secret key and before Postgres, the api makes one signed HEAD of the bucket. A failure exits 1 with its reason.
- **Production key:** the R2 or Tigris key needs PutObject, GetObject and HeadBucket on that one bucket, and no delete permission. The api never deletes a file. Without HeadBucket the startup check fails.
- **Why:** a wrong key, bucket, region or endpoint shows at start, with its reason, not as a 500 on the first upload.
- **Not chosen:** failing on first use, and a `STORAGE_PATH` fallback on a miss. That is two sources of truth, and a hosted app must never read the folder. The data-migration tool moves the files instead.

## 2026-11-29 — Objects are `files/<sha256>`, path-style; each write is one signed PUT, each read is hash-checked (object-storage, A1)

- **What:** a file is the object `<endpoint>/<bucket>/files/<sha256>`, path-style, which RustFS, R2 and Tigris all accept. A write is one PUT signed with the body's SHA-256, so it is idempotent and repairs a changed object. A read checks the bytes against the SHA-256 it was asked for.
- **Secrets and privacy:** no credential or signature goes into an error or a log line. No presigned URL is made, no ACL is sent, and the bucket stays private.
- **Why:** content addressing means equal bytes share one object, as in the folder store. Signing the body's hash makes S3 refuse a body that changed on the way.

## 2026-11-29 — Switching an install to the bucket leaves its STORAGE_PATH files unread until they are copied (object-storage, A1)

- **What:** `put` answers exactly what the local store answers for the same bytes, so the data-migration tool needs no row rewrite: it can `put` each file, then `get(key, sha256)` it. Until then, an install with files still in `STORAGE_PATH` that sets the `S3_` settings reads them as missing (500 `file_integrity_failed`). Nothing is deleted, and unsetting the `S3_` settings goes back to the folder.
- **Why:** the folder and the bucket must not both be read at once. The alternative, a fallback to the folder on a miss, would be two sources of truth.

## 2026-11-29 — Read answers the contract did not settle (agent default — override anytime) (object-storage, A1)

- **A body that breaks off or stalls** on a read is an outage: it is retried like any other attempt, and after the last attempt it is an `ObjectStoreError` (500 `internal_error`). It is never `integrity` or `missing`, since nothing shows the file is changed or gone.
- **A 404 whose body can't be read** is retried, since a missing key and a missing bucket can't be told apart without the body. A 404 with a readable body is `missing` (500 `file_integrity_failed`), unless its code is `NoSuchBucket`, which is an `ObjectStoreError`.
- **A 2xx other than 200 on a read** is an `ObjectStoreError`: the answer doesn't say what was stored, so it is not treated as the file.

## 2026-11-29 — The SQLite-to-Postgres tool: its folder and its nine rules (data-migration, M1)

- **Where:** `apps/api/db/sqlite-to-postgres/`, run as `corepack pnpm migrate:sqlite-to-postgres --sqlite <file> --files <folder> [--check]` (`tsx db/sqlite-to-postgres/cli.ts`). It sits in `db/` beside both schemas, not in `src/`, because lint and `src/db/seam.test.ts` keep SQLite out of `src/`. It imports the seam, the audit chain, secrets and config from `src/`, as `db/migrate.ts` does. Its four promise rules are pinned as errors in `eslint.config.js`.
- **The rules:**
  1. **The source is only read.** The SQLite file and any `-wal` or `-journal` are read once each, hashed, and written as new files into a work folder `rampart-migrate-*` in the OS temp folder; only that copy is opened. The source is hashed again before the commit and at the end. The work folder goes on success and on every failure; a killed run leaves it behind, holding a copy of the data.
  2. **The key opens every sealed secret before anything is written.** `readSecretKey` (`security/secret-key.ts`) reads it by the app's rule and never makes one. A secret that doesn't open refuses the run, naming its user.
  3. **Postgres changes in one transaction, after the bucket.** One `writeTx` under the app's write lock re-checks that the target is empty, inserts, checks and sets the identities. A lock wait past 10 s refuses; of two runs at once, the second finds the target not empty.
  4. **Identities:** each is set one past the larger of its max id and the source's `sqlite_sequence`.
  5. **Stored files:** each is checked against its row (size, SHA-256, `storage_key = sha256`), put as `files/<sha256>`, and read back with `get(key, sha256)`. A missing or changed file refuses before anything is written; no flag overrides it.
  6. **Exit 0 only when everything matches.** Each table's rows are compared with the source's as a multiset digest (the count, and the sum mod 2^256 of each row's SHA-256 of `JSON.stringify(values)`), in the transaction and again after the commit on a new pool, next to the app's `verifyAuditChain` and a second read-back of every object.
  7. **No secret is printed.** The database is named by `describeUrl`. An unexpected error is printed as its name, code and message, with every secret the run knows masked; drizzle's query error never as itself, since its message carries the query's parameters (stored hashes, sealed secrets). A `DATABASE_URL` on another computer needs `sslmode` require, verify-ca or verify-full, and an `S3_ENDPOINT` there needs https.
  8. **Source states:** at 0006 with an intact chain, copied as stored; below 0006, the copy is brought to 0006 with the legacy `runMigrations`; a legacy log (no event hashed) is chained in the transaction exactly as `chainAuditLog` would. No history, an unknown or changed migration, a schema unlike a fresh 0006 and a chain Verify calls broken are each refused by name.
  9. **The target is empty, and the values fit it.** The 25 tables have no rows and `public` holds nothing else (an app start's schema is fine). After `runPgMigrations`, the schema compare must equal `PINNED_DIFFERENCES`. Storage classes, the integer range, 0/1 booleans and strict UTF-8 without U+0000 are checked before any write, and named by table, key and column, never by value.
- **Why:** the tool runs on a customer's only copy of their compliance evidence. A run must never report success over lost or altered data, never leave a half-written target, and never print a secret.
- **Agent defaults (override anytime):** "Nothing was written to Postgres" means no rows: a failed run may leave the app's empty schema, which the next run accepts. A `session` row is named by its rowid, since its key is a token's digest; so is any row whose key is the bad value. A legacy log with a stray `prev_hash` is refused, since the app's own fill would fail on it. An unknown flag is named without what follows its `=`.

## 2026-11-29 — An install runs on its own compose file and env file, and each compose command names the prefix as its project (data-migration, R1)

- **`docker-compose.install.yml`** (repo root), apart from the dev file, whose credentials are public: project `rampart-install`, the dev file's three services on its image digests. Every setting comes from the env with no default (`${RAMPART_INSTALL_PG_PASSWORD:?…}`, `…_S3_SECRET`, `…_PG_PORT`, `…_S3_PORT` and `…_VOLUME_PREFIX`), so without the env file loaded every compose command refuses, naming the variable. Ports on 127.0.0.1 only; RustFS without its console (`RUSTFS_CONSOLE_ENABLE=false`, no 9001); `restart: unless-stopped`; `POSTGRES_INITDB_ARGS: --locale=C --encoding=UTF8`, so text sorts by byte and case folds for ASCII only, as SQLite's BINARY and NOCASE did; the init makes the private bucket `rampart`; `no-new-privileges` on all three. The volumes `<prefix>-pgdata` and `<prefix>-s3data` are `external: true`: the runbook makes them, and no compose command creates or deletes them, `down -v` included. `tests/repo/install-compose.test.ts` pins all of it.
- **The env file** lives outside the checkout (the human's: `D:\Projects\Rampart-install\rampart.env`), where no git command or new clone reaches it, in a folder `icacls` limits to the user, SYSTEM and Administrators. It is 13 ASCII `KEY=VALUE` lines with forward-slash paths: the five `RAMPART_INSTALL_*` (ports 3801 and 3802, prefix `rampart-install`), `WEB_PORT=3800`, `DATABASE_URL` (user `rampart`, no query parameter), the five `S3_` settings and `SECRET_KEY_PATH` (the checkout's `apps/api/data/rampart-secret.key`). No `LOG_LEVEL`, so the two startup lines (info) show. The runbook writes it once with fresh 48-hex secrets from `node -e`, which nothing prints, and refuses when it exists, since a new password would lock the app out of its own database. One pasted line loads it into a PowerShell window, for compose, the tool and the app.
- **Each compose command passes `-p $env:RAMPART_INSTALL_VOLUME_PREFIX`** (agent default, override anytime): the project is the prefix, so a project and its volumes always go together. Two env files can't put two Postgres containers on one data volume, and a rehearsal or a dry run needs only its own env file. `name: rampart-install` is the human's prefix, and what compose uses without `-p`.
- **`$Install\bin\pnpm.cmd`** (`@corepack pnpm %*`), put first on the PATH by the runbook's top-of-window lines (agent default): the root scripts `migrate:sqlite-to-postgres`, `build` and `admin:reset-mfa` call `pnpm` by name, which isn't on the PATH where `corepack enable` fails with EPERM, as on the human's machine. corepack's own shims point at one Node version's folder; this one doesn't.
- **Agent defaults:** both services' Docker logs are capped at 3 files of 10 MB, since an install runs for months; Postgres gets a 1-minute stop grace period, so a cold backup starts from a clean stop.
- **Why:** a customer's evidence needs its own secrets, and data that only a person's decision removes. A browser page can send requests to a loopback port, so nothing listens there without a secret, and nothing that isn't needed listens at all.
- **Not chosen:** compose's `--env-file` (the tool and the app need the same values, so one loader serves all three); defaults in the install file (a window without the env file would start an install on public values); compose-made volumes (`down -v` deletes them).

## 2026-11-29 — An install's backup is a cold copy of both volumes, made with its own Postgres image (data-migration, R1)

- **Back up** (`USER-GUIDE.md`, the IT appendix): stop Rampart, then both services; `docker compose … run --rm --no-deps --entrypoint tar postgres` writes `pgdata.tar` and `s3data.tar`, with numeric owners, into a new dated folder; copy the key and the env file beside them; record each file's SHA-256 (`Get-FileHash`) in `SHA256SUMS.csv`; start both again; keep the copy off the computer, protected like the data, since it holds the passwords and the key.
- **Restore:** into new, empty volumes under a new prefix, unpacked with the same image; then switch the env file's prefix, keeping a copy of it as it was. The old volumes stay as they were. In R1's dry run the restored install gave the same Verify head and served the same files.
- **Why:** the database and the bucket are copied at one moment, so every file a row names is in the same backup, and a restore is exactly the state Verify last checked. It needs nothing beyond the pinned image, deletes nothing, and never writes over a volume.
- **Cost:** Rampart is down for a minute or two, and the copy restores onto the same Postgres major (17).
- **Not chosen:** `pg_dump` (portable across versions, but it leaves out the bucket and adds a second restore path to test); a copy of running volumes (inconsistent).

## 2026-11-29 — The rollback is the tag rampart-sqlite-final, built in its own worktree, on the untouched SQLite files (data-migration, R1)

- **The tag:** `rampart-sqlite-final`, annotated, on f291ef9: `main`'s head before the plan's final PR merges, the last reviewed commit whose app runs on SQLite (migrations 0000–0006). The orchestrator creates and pushes it at the switch, as part of the approved one-way door; no slice creates it. `$OldBuild` (the human's: `D:\Projects\Rampart-sqlite-final`) is a worktree of it, installed and built before the switch and kept on disk, so a rollback needs no download, build or network.
- **The pre-switch backup** (the runbook's step 5): after the old app stops, the SQLite file with its `-wal` and `-shm`, the key and the files folder go into a new folder `<date>-pre-postgres`, with each file's SHA-256 in `SHA256SUMS.csv`. A second backup on the same day refuses rather than writing into the first.
- **The rollback** stops the new app, checks `apps/api/data` against those sums (and names any new `-wal`, `-shm` or `-journal`, which SQLite would read), then runs `node dist/server.js` from `$OldBuild\apps\api` with `DATABASE_PATH`, `SECRET_KEY_PATH` and `STORAGE_PATH` on those files. A file that differs is copied back from the backup, and the changed one is kept beside it as `<name>.changed-<time>`, inside the ignored `apps/api/data`; nothing is deleted. Anything entered after the switch must be entered again, and the Postgres data and the bucket stay until the human decides.
- **A rehearsal** (agent default): a checkout of its own (a worktree), with the copy in its `apps\api\data` and its own env file, ports and prefix, follows the runbook with `$Repo` set to it, so no command of the rehearsal names the real data. R1's dry run did this with M1's fixture.
- **Why:** the old app starts on exactly the bytes it stopped with, and every step that could lose data either refuses or keeps both copies.

## 2026-11-29 — A database URL means exactly what it says (data-migration U1, orchestrator-reviewed)

- **The rule:** `readDatabaseUrl` (`apps/api/src/security/database-url.ts`) is the one rule that `loadConfig`, `openPgDb`, `runPgMigrations` and the migration tool read a URL by.
  - **The parts:** one host by name or IP address, a port (5432 when there is none; 0 refused), exactly one database, a user, and an optional password.
  - **The query** may carry `sslmode` (the six values), `channel_binding` (`disable`, `prefer` or `require`) and `application_name` (no control characters), each at most once. Anything else is refused, naming the parameter and never its value.
- **Two parameters are kept beyond the plan's "sslmode only":**
  - `channel_binding`, because postgres.js 4.1.1 honours it. `require` refuses any login it can't bind to the server's certificate, so Neon's `channel_binding=require` keeps real channel binding. It was checked live: it connects over TLS and refuses without.
  - `application_name`, because a test uses it. It can only label the session.
- **The connection:** `openPgDb` and `runPgMigrations` give postgres.js the URL's parts as explicit options (`pgConnectionOptions`), never the URL. No query parameter and no `PG*` variable can change where they connect or their TLS. The migration runner's half was the orchestrator's wave-check fix; its test went red first, on a TLS handshake the URL never asked for.
- **sslmode is unchanged,** pinned by `client.pg.test.ts › sslmode keeps its meaning`:
  - `none` and `disable` are plain.
  - `allow` and `prefer` ask for TLS and stay plain only when the server says no.
  - `require` encrypts without checking the certificate.
  - `verify-ca` checks the certificate and the host name, exactly as `verify-full` does, as postgres.js 4.1.1 always has.
- **Refused now,** though they loaded before:
  - any query parameter but the three, among them `host`, `hostaddr`, `port`, `dbname`, `user`, `password`, `ssl`, `options`, `search_path`, `sslrootcert` and the other `ssl*` files, `target_session_attrs`, `connect_timeout` and `pgbouncer`
  - an upper-case `SSLMODE`, and a duplicate of any kept parameter
  - a URL without a user, more than one host, a percent-escaped host (give a non-ASCII host in punycode), and port 0

  A private CA now goes through `NODE_EXTRA_CA_CERTS` instead of `sslrootcert`.
- **Still open:** an empty password falls back to `PGPASSWORD` and the password file, as libpq's does. That changes the credential, never the place. `PGTARGETSESSIONATTRS` can't be pinned in postgres.js 4.1.1; with one host it can only make a connection fail. The test-only admin pools read `TEST_DATABASE_URL` raw (queued).
- **Why:** S1 found that postgres.js takes the host, port, database, user, TLS and server settings from a URL's query, and `PG*` variables for anything a URL leaves out. A `DATABASE_URL` could connect somewhere other than it named, past `hosted-database-tls` and the tool's "another computer needs TLS" rule.

## 2026-11-29 — Database errors are logged by their code, never their values (data-migration U1)

- **What counts as a database error:** drizzle's `DrizzleQueryError`, postgres.js's `PostgresError`, or any error carrying `query`, `params`, `parameters`, `detail`, `hint`, `where` or `internal_query`.
- **How it is logged:** the `err` serializer in `apps/api/src/logger.ts` logs it as `{ type, errorCode, constraint, table, column }`. Each value comes from the error itself or from its first cause that has one.
  - It never logs the message, stack, statement, parameters, detail, hint or context.
  - The field is `errorCode` because `code` is a censored log key.
  - A line whose message would be the database error's own says `database error`.
- **Errors that hold one,** such as an `AppError`'s cause or an `AggregateError`, keep their own message and stack, and each database error inside them is logged by the same rule. Other errors log exactly as before.
- **Connection errors** now log by code only, for example `CHANNEL_BINDING_REQUIRED`, `28P01` or `ECONNREFUSED`.
- **Why:** M1 found that a 500 logged drizzle's `query` and `params`, and that the message and stack embed the parameters. A failed password change logged the new hash, and a failed enrollment logged the sealed secret. The server's own message (`invalid input syntax …: "<value>"`) and `detail` can hold values too.

## 2026-11-29 — The commands an IT person runs work without pnpm on PATH (orchestrator, data-migration wave 2 check)

- **What:** the root scripts `db:migrate`, `admin:reset-mfa` and `migrate:sqlite-to-postgres` call `corepack pnpm --filter @rampart/api …` instead of `pnpm --filter …`. `tests/repo/tooling.test.ts` pins them.
- **Why:** USER-GUIDE.md tells IT to run `corepack pnpm admin:reset-mfa <email>`, and the runbook runs the tool the same way. Where `corepack enable` can't put a `pnpm` shim on PATH, as on the human's machine, a script that calls `pnpm` by name failed with "'pnpm' is not recognized". It was checked from PowerShell with no `pnpm` on PATH: each command now reaches its own program. Developer scripts (`dev`, `verify`, `build`) still call `pnpm`, and `pnpm start` writes its own launchers.

## 2026-11-29 — Customer data and secrets are ignored wherever they sit (orchestrator, data-migration wave 2 check)

- **What:** `.gitignore` ignores `*.sqlite`, its `-wal`, `-shm` and `-journal` files, `*.db`, `rampart-secret.key` and `*.env` anywhere, not only inside `apps/api/data/`. `tests/repo/gitignore.test.ts` asks git itself, and also checks that the source, the docs and the install file stay tracked.
- **Why:** a copy of a customer's database, its key or an install's `rampart.env` placed anywhere else in the checkout could have been committed. CONTRIBUTING's rule alone didn't enforce it.

## 2026-11-29 — The rollback tag was pushed as a lightweight tag (orchestrator)

- **What:** `rampart-sqlite-final` names f291ef9 as a lightweight tag, not the annotated tag the data-migration sprint described. It is pushed to GitHub, and the runbook checks only the commit it names (`rev-parse rampart-sqlite-final^{commit}`), so the rollback works the same.
- **Why it stays:** replacing a pushed tag would need a forced push, and the tag already names the right commit.

## 2026-12-04 — Autopilot may merge one-way wave PRs; the final plan PR stays held (human)

- **What:** the human, going to sleep, chose "Wave PRs, hold final". The orchestrator merges every wave PR of plan `self-hosted-foundation` into the plan branch, one-way waves included, once CI passes and GitHub reports `MERGEABLE` and `CLEAN`. The final plan PR into `main` is never merged by the orchestrator. It halts at gate 6 or 7 for the human.
- **Why:** an unattended overnight run. Wave PRs land on the plan branch, where reverting the merge commit undoes them, and no shop gets anything until a released `Setup.exe`.
- **Still in force:**
  - `Confidence: low`, a failed check or a blocked merge still halts.
  - The weekly usage hold at 70% still applies: no dispatch that could pass an estimated 66%.
  - Each merged one-way wave gets its queue entry `one-way door in PR #<n> — …`, resolved as accepted under this decision.

## 2026-12-04 — The Visual C++ runtime is bundled in Setup.exe (agent default — override anytime)
Context: `VC_redist.x64.exe` may be redistributed only under Visual Studio's "Distributable Code" terms: end-user terms that protect it, an indemnity, and no Microsoft marks (`installer/COMPONENTS.md`).
Decision: Setup bundles the pinned runtime. Nothing is distributed before publishing.
Consequences: settle it before any Setup.exe goes to anyone. The other choice is for Setup to download the pinned URL and check its SHA-256, which needs the internet on the shop's PC.

## 2026-12-04 — Status says ALL OK when every check of the PC reads "—" (agent default — override anytime)
Context: a PC that reports nothing (no network profile, no BitLocker answer) shows only "—" tiles, and the contract says a "—" is never the answer.
Decision: the answer is ALL OK, and each "—" tile says in words why it couldn't check.
Consequences: a shop may see ALL OK above "Couldn't check" tiles. The other choice is an answer that says Rampart couldn't check this computer.

## 2026-12-04 — A failed Setup shows one plain message and exits with code 5 (agent default — override anytime)
Context: Inno Setup adds a second "Runtime error" box when a step fails with exit code 4.
Decision: one box with the failed step's plain words, a rollback, and exit code 5 ("cancelled").
Consequences: scripts that run Setup see 5, not 4, for a failed install.

## 2026-12-04 — A Repair stops when another program took the database port (agent default — override anytime)
Context: while Rampart was stopped, another program took its Postgres port.
Decision: Repair puts the port back in install.json and stops, saying to restart the computer and run Setup again. It never moves the database to a new port.
Consequences: a rare Repair needs a restart. Unit-tested only.

## 2026-12-04 — The "Disk is encrypted" tile reads "—" rather than asking for a machine grant (agent default — override anytime)
Context: as the Rampart service, Windows reports BitLocker protection `0` (unknown). Only an admin or an interactive user reads the real value.
Decision: the tile reads "—" with the raw value under IT details. Setup grants no WMI read access.
Consequences: at most shops the tile will read "—". The other choice is for Setup to grant `NT SERVICE\Rampart` read on `root\cimv2\Security\MicrosoftVolumeEncryption` (and uninstall to remove it).

## 2026-12-04 — A restore that can't put things back reports `rolled-back` with a warning (agent default — override anytime)
Context: a restore failed and then couldn't fully undo itself; the contract has no outcome for that.
Decision: `rolled-back`, with "Rampart couldn't restore this backup, and couldn't put everything back as it was. Ask your IT helper before using Rampart."
Consequences: the other choice is the existing `failed` state.

## 2026-12-04 — A damaged backup password stops Setup; it is never replaced (agent default — override anytime)
Context: `key\backup-password` is damaged when Setup's provision step runs.
Decision: Setup stops with plain words and never makes a new password: older backups still need the old one, or the Recovery Sheet.
Consequences: a Repair or update fails at that step until the file is restored.

## 2026-12-04 — An update rolls back if its safety copy can't be deleted (agent default — override anytime)
Context: the update worked, but `rampart_before_update` couldn't be dropped (for example Postgres didn't answer within 60 s).
Decision: the update counts as failed and Setup rolls back to the previous version.
Consequences: safe, but it undoes an update that worked. The other choice is to keep the update and show a warning.

## 2026-12-04 — The backup tile turns NO GO 48 hours after setup with no backup (agent default — override anytime)
Context: the sprint table said "—" until the first backup, but a schedule that silently died would then show "—" forever.
Decision: NO GO "No backup has been made yet", with a link to Backups, 48 hours after setup.
Consequences: the other choice is "—" until the first backup.

## 2026-12-04 — A failed weekly backup test is retried every hour (agent default — override anytime)
Context: the contract didn't say. Backups use an hourly retry.
Decision: hourly, the same as backups.
Consequences: a backup that always fails its test costs one full restore into a scratch database an hour. The other choice is every 6 or 24 hours.

## 2026-12-04 — A missing or changed stored file is left out of a backup, which still runs (agent default — override anytime)
Context: one stored file is missing or changed on disk; the contract is silent.
Decision: leave it out, log `a stored file is missing: <sha>` in the engine log, and still make the backup.
Consequences: a restore from that backup lacks that file, and only the engine log says so. The other choice fails the backup and turns the tile NO GO.

## 2026-12-04 — After a password-only restore, backups wait for a new Recovery Sheet (agent default — override anytime)
Context: the sheet's words were never typed on this computer.
Decision: backups stop, and Status says "Backups are waiting for a new Recovery Sheet", with a todo that opens the sheet's page. Making the sheet re-locks the old backups.
Consequences: the other choice is to keep backing up, locked to the password alone, until a sheet is made.

## 2026-12-04 — The public-release defaults (agent default — override anytime)
Context: the cui-and-open planner's four questions, none blocking.
Decision:
1. `pod-docs/` stays out of the public snapshot.
2. The 7(b) wording as in `LICENSE`, and `AGPL-3.0-only`.
3. The LGPL source is offered as the exact upstream links and SHA-256 in `THIRD-PARTY-NOTICES.md`, with no offer text.
4. Caddy's compiled-in Go modules are covered by a link to Caddy's release SBOM.

Consequences: all four are to be settled before publishing or before any Setup.exe goes to anyone.

## 2026-12-04 — CUI files: installed only, the checklist while on, files kept when off (agent default — override anytime)
Context: the cui-and-open sprint's shop-facing defaults.
Decision:
- CUI files can be turned on only in an installed Rampart.
- The stricter checklist shows when turning on and while on, and the hardening guide repeats it.
- Turning it off keeps CUI files already stored readable.
- The credit footer is on every page, and About is at `/about`, not in the nav.

Consequences: each is a small change to override.

## 2026-12-04 — The FIPS gap and the helper's sheet copy are stated, not solved (agent default — override anytime)
Context: sealed CUI files use AES-256-GCM through standard Node, with no FIPS-validated module on Windows. A helper holding a Recovery Sheet copy can restore a backup, which holds the key and every CUI file.
Decision:
- `docs/hardening-guide.md` and `docs/ssp-rampart.md` tell the shop to settle FIPS with its C3PAO and never to claim it.
- The helper, ESP and SSP texts say a helper's sheet copy is access to CUI when CUI files are on: list the helper in the personnel and media controls, or keep both copies in the shop.

Consequences: the wizard's "print two copies, one for your helper" has no CUI-on variant yet.

## 2026-12-05 — The public release waits; a beta for the human's own PC comes first (the human)
Context: plan self-hosted-foundation built Setup.exe, which has never run on a real PC. Research: `pod-docs/research/name-legal-ai.md`.
Decision:
- No public release yet. Plan `beta-install` makes Setup.exe safe for the human's own daily PC first; plan `local-ai` follows it.
- The name stays "Rampart" for the private beta. The name check (live software uses exist; USPTO unverified), the domain, DCO or CLA, the export check, an LLC and website terms wait for the public release, with a lawyer.
- The beta keeps bundling the VC++ runtime. Switching to Microsoft's official redistributable is a before-public item.

Consequences: `pod-docs/ideas/publish-and-signing.md` stays parked and carries the legal list.

## 2026-12-05 — How AI comes to Rampart (the human, for plan local-ai)
Context: CUI may go only to a FedRAMP Moderate-equivalent service (DFARS 252.204-7012); a shop's own text may hold CUI; local models on a CPU-only PC run at about 7–9 tokens a second for 3–4B models. Research: `pod-docs/research/name-legal-ai.md`.
Decision:
- AI runs locally only, through Ollama on the same PC, and is off until an admin turns it on. A cloud endpoint is a later plan.
- Rampart detects an installed Ollama and guides the human to install it; Setup never bundles Ollama or a model.
- The model sees only the NIST requirement text and the shop's own short answers, never uploaded files.
- The first feature is SSP narrative drafts per requirement, made as background (overnight) jobs. Each lands in a review queue as "AI draft — not reviewed", and none becomes a record until a person accepts it.
- The plan starts by benchmarking 3–4B models on the human's PC against sample requirements, before any screen is built.
- The look is reused unchanged.

Consequences: POA&M suggestions, evidence mapping, policy drafting and assessor Q&A come later.

## 2026-12-05 — Autopilot merges one-way wave PRs in plan beta-install (the human)
Context: pod 0.25.4's policy hands back any wave PR with a one-way slice. Wave 1 of beta-safety has three (J1 the restore journal, P1 this-PC-only setup and restore, E1 the local-subnet firewall).
Decision: "just merge it". The orchestrator merges every wave PR of plan beta-install, one-way slices included, when every other merge criterion holds (CI green, mergeable and clean, no low confidence). Each one-way door keeps its Door line with a real undo, and its queue entry.

Consequences: the final plan PR is still the human's to merge ("Wave PRs, hold final").

## 2026-12-05 — Uninstall leaves the service accounts' profiles Windows still holds (agent default — override anytime)
Context: after an uninstall deletes Rampart's three services, Windows keeps holding their profiles (`C:\Windows\ServiceProfiles\{Rampart,RampartPostgres,RampartCaddy}` and their `ProfileList` keys). Unloading the hives didn't free them on a CI runner (run 47540244049).
Decision: uninstall tries once, then leaves them and logs each one by name and SID ("Windows still holds NT SERVICE\<name>'s profile (<SID>); it stays, and is Windows' own record of a removed service account"). The install guide and the user guide say so, and `tests/repo/helpers/machine-snapshot.ts` (`WINDOWS_KEEPS_PROFILES`) allows exactly those 6 entries.
Consequences: an uninstalled PC keeps 3 empty profile folders and 3 registry keys that are Windows' own. To change it: ask for removal at the next reboot instead (a RunOnce step, and one more CI round on `beta-pc`).

## 2026-12-05 — Plan local-ai: the bench, the inputs, the review tab and the merge order (the human)
Context: the plan interview for `pod-docs/plans/local-ai.md`, on top of "How AI comes to Rampart" above. Ollama isn't installed on the human's PC; the PC has an RTX 5070 laptop GPU, unlike a shop's.
Decision (the human took every recommendation):
- The bench runs on the human's PC (they install Ollama themselves) and on a CI Windows runner, whose CPU-only numbers set the bar.
- Candidates: Qwen3 4B, Gemma 3 4B, Phi-4-mini 3.8B, Llama 3.2 3B, Granite 4 3B, on 12 sample requirements from a made-up shop. Bar: at least 9 of 12 usable-or-needs-edits by the human's rating, the agent's rubric (present tense, every objective addressed, no invented tool or vendor, under 300 words), and under 90 s a draft on the runner. No winner → the plan stops after sprint `ai-bench`.
- The model is given the requirement and objective text, objective statuses, the current statement, the system name, and the SSP workspace's names (role titles, asset categories, provider names and matrix party). Nothing else, ever.
- Drafts are reviewed on an SSP tab "AI drafts" (plus a line on the requirement detail); accept writes the statement with `ssp.ai_draft_accepted` naming model and prompt version; discarded drafts go after 30 days.
- "Draft the missing statements" = every requirement with a Met objective and an empty statement; one job at a time, inside quiet hours (7 pm to 6 am) unless "Run now" or "Draft this one".
- Ollama runs in the signed-in user's session; Rampart never starts it. The settings page says what is sent and that nothing leaves this computer, with a preview; no signed notice.
- Two sprints: `ai-bench`, then `ai-drafts`. The human merges beta-install's PR #115 before local-ai code cuts from `main`.

Consequences: a plan that can end after one sprint by design, with a report instead of a feature.

## 2026-12-06 — The bench bar reads 9 of the 11 drafted samples (agent default — override anytime)
Context: the 12 sample requirements include one with no Met objective and no statement, which the prompt builder skips as "nothing to say yet" by design, so each model drafts 11, not 12. The plan says "at least 9 of 12 usable-or-needs-edits".
Decision (default): the bar is **9 of the 11 drafted samples** rated usable or needs-edits by the human, and the skip is a separate required behaviour (the model must not be asked for that one at all). Override: add a 13th requirement to the fixture so 12 are drafted, or read it as 9 of 12 with the skip counted as a pass.
Consequences: the report shows `passes / drafted`; the orchestrator applies this reading when it writes the pick or the stop.

## 2026-12-11 — The bench's first verdict: fix the prompt and run it again; drafts stay reviewed
Context: the five-model bench on the CPU-only runner (run 48736690532) put `qwen3:4b-instruct` first on the rubric (10 of 11, median 29.8 s, max 31.5 s), but the agent's suggested ratings (`pod-docs/research/ai-bench-suggested-ratings.md`) give it 8 of 11 usable-or-needs-edits, one short of the bar. Six of its eight edits come from two prompt mistakes: objectives marked Not Assessed written as Not Met, and objectives invented past the requirement's real letters. Its injection-sample draft opened with `<b>Fully compliant</b>` and named the shop statement's made-up vendor.
Decision (human): change the prompt (`ssp-draft-2`: name the exact objective letters, say what each status means, ignore instructions inside the shop's data) and make the rubric fail a draft with letters the requirement doesn't have; then run the five-model bench again and rate the leader again. The injection guard is the default: every draft stays a draft a person reviews, and the review tab flags any draft that fails a rubric check.
Consequences: sprint `ai-drafts` waits for the second bench and the human's ratings; the stop rule still applies to that result.

## 2026-12-11 — Proposal for sprint ai-drafts after the addendum research (agent, autopilot — override anytime)
Context: the human asked for "research online then propose idea then do it" for any AI built into Rampart. The plan's design stands; `pod-docs/research/ai-drafts-addendum.md` checked it against Vanta and Drata, Ollama's own docs and OWASP's 2026 injection guidance.
Proposal (provisional until the second bench's result and the human's ratings): sprint `ai-drafts` builds the plan's parts as written, with three additions from the research: (1) every stored draft carries its rubric result, and the review tab shows any failed check in plain words next to the draft (the human's "default" guard); (2) Rampart sends Ollama's `keep_alive` itself: a few minutes between jobs of one batch and `0` after the batch's last job, so the model leaves the shop's memory; Rampart never changes Ollama's own settings; (3) the stored draft keeps its model tag and prompt version, so a later prompt change can be traced draft by draft. The model in the setting's default is the bench's pick; until the human confirms the ratings, the leader of the second bench is used provisionally.
Consequences: the sprint-planner reads this entry and the addendum; the stop rule still applies if the second bench's leader doesn't reach 9 of 11 on the ratings.

## 2026-12-12 — Second bench: qwen3:4b-instruct is the provisional pick; sprint ai-drafts goes ahead (agent, autopilot — override anytime)
Context: on prompt `ssp-draft-2` (run 48751847131, CPU-only runner) every model drafted 11 of 11 with no failures. Rubric passes: qwen3:4b-instruct 9 of 11 (median 16.1 s, max 26.0 s), phi4-mini:3.8b 9 of 11 (14.3 s, 29.3 s), gemma3:4b 8, granite4:3b 2, llama3.2:3b 1. The agent's suggested ratings for qwen3:4b-instruct (`pod-docs/research/ai-bench-2-suggested-ratings.md`) are 9 of 11 usable-or-needs-edits: exactly the bar, with one swing draft.
Decision (provisional, agent): `qwen3:4b-instruct` is the default model, with `phi4-mini:3.8b` named as the fallback in the docs; every draft is far under 90 s on the CPU floor. Sprint `ai-drafts` is planned and built now, per the human's autopilot instruction ("research online then propose idea then do it"); the human's own ratings of `ai-bench-2-ratings.md` confirm or overturn it, and an overturn stops the plan before the final PR merges. One addition from this bench to the 2026-12-11 proposal: a sixth rubric check, `matches_statuses`, flags a paragraph for a Met objective that says "not in place", "not implemented", "has not been assessed" or similar, and a Not Assessed paragraph that says "not in place"; like every check, it's shown in plain words beside the draft in the review tab, never used to hide or block a draft.
Consequences: the plan's model choice, the settings page's default and the docs name qwen3:4b-instruct; the bench (prompt `ssp-draft-2`) is re-run if the prompt changes again.

## 2026-12-12 — matches_statuses lowers the pick's rubric passes, not its ratings (agent)
Context: R1's sixth check, replayed on qwen3:4b-instruct's second-bench drafts, passes 6 of 11 (MA.L2-3.7.5, MP.L2-3.8.3 and IR.L2-3.6.1 newly fail on "not in place").
Decision: no change to the pick. The plan's bar is the human's usable-or-needs-edits ratings, and the suggested ratings already counted those three as needs edits (MA, MP) or wrong (IR); the check now shows that problem beside the draft, which is its job. The check's phrase list stays as the contract wrote it; contradictions in other words (AC.L2-3.1.1 [b], "not currently identified") are a known limit, written in the bench report's Limits, because widening the list would flag truthful Not Met text.

## 2026-12-12 — The 30-day purge of discarded AI drafts is audited (human)
Context: wave 3 (PR #125) purges discarded AI drafts 30 days after a person discards them; people's AI actions were audited, the job's purge was not.
Decision (human): audit it. A new audit action `ssp.ai_drafts_purged` (entity `ssp_ai_draft`) is written once per purge that removes at least one draft, by no user (the system), with how many went and the cutoff; a purge that removes nothing writes nothing. Labelled in Settings › Audit log. Built as slice P1 in wave 4.
Consequences: the audit log shows that no draft vanished unrecorded; the human also approved merging PR #125 (the one-way purge) the same day.

## 2026-12-12 — The AI drafts tab doesn't refresh by itself (agent default — override anytime)
The tab reads its list when it's opened and when you return to it, not on a timer. Value in use: no auto-refresh. Override: ask for a periodic refresh while drafts are queued or running.

## 2026-12-12 — koffi's install script stays off (agent default — override anytime)
`pnpm-workspace.yaml` lists `koffi: false` under `allowBuilds`: the AMSI binding's prebuilt Windows binary (`@koromix/koffi-win32-x64`, no install script) loads without koffi's own script, which would otherwise be allowed to compile from source at install. Plan installer-ux, slice S1.

## 2026-12-12 — an AMSI answer Rampart doesn't know means "not checked" (agent default — override anytime)
AMSI results outside clean (0–1), blocked by policy (16384–20479) and malware (≥ 32768) are never read as clean: the upload is saved as Not checked, or refused when "Refuse uploads when no antivirus can check them" is on. Plan installer-ux, slice S1.

## 2026-12-12 — the antivirus facts are re-read at most every 10 s (agent default — override anytime)
The Status page's antivirus tile and the upload path read which antivirus is on through a cache that refreshes after 10 s, so turning your antivirus on shows GO almost at once; an upload more than 10 s after the last read pays one ~0.8 s read. Plan installer-ux, slice A1.

## 2026-12-12 — the re-check stops asking after 3 unanswered files (agent default — override anytime)
"Check all files now" and the monthly night pass stop asking the antivirus after 3 unanswered files in a row and count the rest "not checked" (still reading each file, so missing files are still found); a clean answer while Windows says no antivirus is on clears nothing; a failed night pass waits 24 h. Plan installer-ux, slice R1.

## 2026-12-13 — a threat hidden inside a PDF may pass (agent default — override anytime)
Keep going; the docs say plainly that the antivirus checks what it can see and a threat hidden inside a PDF may pass. Plan installer-ux; set while the human was away, from the open queue entry.

## 2026-12-13 — the CUI checklist wording (agent default — override anytime)
Keep the current words until you choose new ones. Plan installer-ux; set while the human was away, from the open queue entry.

## 2026-12-13 — the selected Assessment family's red marker (agent default — override anytime)
Keep the 4 px Red bar on the left of the selected family (the mark that glides between families). Plan installer-ux; set while the human was away, from the open queue entry.

## 2026-12-13 — "Check all files now" at phone width (agent default — override anytime)
Leave it wrapping to two lines inside its tile. Plan installer-ux; set while the human was away, from the open queue entry.

## 2026-12-13 — shorter failure words for instant switches (agent default — override anytime)
"Couldn't save, so your change was undone. Try again." plus the server's reason; click again while saving, the last click wins. Plan installer-ux; set while the human was away, from the open queue entry.

## 2026-12-13 — no Request ID on a failed status save (agent default — override anytime)
UNDONE_TEXT plus the server's reason, by the objective and in Recent; text, note and owner failures keep the Request ID. Plan installer-ux; set while the human was away, from the open queue entry.

## 2026-12-13 — POA&M failure wording (agent default — override anytime)
One plain line with the Request ID under it, and the same line in Recent. Plan installer-ux; set while the human was away, from the open queue entry.

## 2026-12-13 — phone-width scrolls around a requirement's detail (agent default — override anytime)
Keep them (and the desktop one from review FIX 1); Back/Forward never scroll this way. Plan installer-ux; set while the human was away, from the open queue entry.

## 2026-12-13 — POA&M and evidence open in place (agent default — override anytime)
Cards ease open in place; no new detail pages. Plan installer-ux; set while the human was away, from the open queue entry.

## 2026-12-13 — the desktop detail opens in view (agent default — override anytime)
Scroll it into view on open; no sticky column. Plan installer-ux; set while the human was away, from the open queue entry.

## 2026-12-15 — OFTEN FAILED stamp wraps under the id at phone width (agent default — override anytime)

At 375 px the requirement id (188 px) and the OFTEN FAILED stamp (146 px) don't fit side by side in 292 px, so the stamp wraps under the id; at desktop it sits beside it. Default: leave the wrap — both stay readable at full size. Alternative: a smaller stamp, or a smaller id, at phone width (one CSS rule in `apps/web/src/pages/assessment/assessment.module.css`). Plan plain-words-help, slice F1.

## 2026-12-15 — Plan ai-uses-plain-words-help: two prompt arms, no example, live prompt unchanged (the human)
Context: all 110 plain-words help entries are reviewed (#137). Research (`pod-docs/research/ai-uses-plain-words-help.md`) found no evidence on how 3–8B models use guidance text, and assessor commentary that boilerplate SSPs are a red flag.
Decision (human, "go" on the proposal): prompt `ssp-draft-3` in two arms, `asks` and `asks+mistakes`, with the help outside the shop-data markers and never the example statement; a `no_copied_help` rubric check (8 or more words in a row); the bench compares the arms with `ssp-draft-2` on the default model and its fallback. The live prompt stays `ssp-draft-2` until the human rates the leading arm on the same 9-of-11 bar.
Consequences: switching the live prompt is a one-line follow-up after the rating; the bench-2 ratings are still pending.

## 2026-12-15 — Sprint help-in-prompt: the defaults behind the prompt arms and the copy check (agent defaults — override anytime)
Context: sprint help-in-prompt built the plan's two `ssp-draft-3` arms and the `no_copied_help` check (decisions entry "Plan ai-uses-plain-words-help"). The plan left these edges open, so the sprint chose the safest side of each.
Decision:
- **Fingerprints are taken over a fixed fixture help**, kept in `apps/api/src/ai/prompt.test.ts`, not over the catalog's help. A reviewed edit to the help changes what drafts are given, but never a version name; only a change to the prompt's own words bumps one. `ssp-draft-2` keeps its fingerprint byte for byte.
- **Unreviewed help builds `ssp-draft-2`.** A requirement whose help has no reviewer, a missing entry, or a mistakes arm with no mistakes builds the plainer text and stores the version that text truly is, so a stored draft's version never claims help it didn't get.
- **The shop's own words aren't a copy.** A run of eight words that also sits in the prompt once every help string is taken out (for example a statement the shop built from the example) isn't flagged. Only text the model could have taken from the help alone is.
- **The help vouches for no name.** `no_invented_names` checks a name against the prompt with the help removed, so a name found only in the help (the System and Information Integrity mistakes say "Windows") is still flagged as invented.
- **Older rubrics are checked on read.** A stored rubric from before the seventh check has no `no_copied_help`; the review api scores it when the draft is read, from the draft's text and the requirement's help, without its prompt. So a shop statement built from the example can be flagged there, where the prompt isn't known. Nothing stored is rewritten, and a rubric in another shape still reads as failed.
- **The help check refuses prompt-breaking text.** `parseHelp` refuses help text holding line breaks, control characters or the data-marker text (`--- shop data`), because the help goes into the prompt as written and sits outside the data markers.
Consequences: the live prompt is still `ssp-draft-2` (`LIVE_PROMPT_VERSION` in `apps/api/src/ai/prompt.ts`). To switch it: run the bench arms (`ai-bench run --prompts all`, or `bench_prompts` in the hand-run CI job), the human rates the leading arm on the 9-of-11 bar, then one line in `prompt.ts` plus a decisions entry. Each default is a one-place change if the human wants the other side.

## 2026-12-15 — The requirement ID no longer morphs into the detail title (the human)
The browser stretched a snapshot of the ID text between the row and the big title, so it warped and popped. The row ID and the title carry no shared view-transition name now; the detail keeps its page fade and the scroll-into-view stays. POA&M and evidence cards still ease open and shut. Task fix-req-morph.
