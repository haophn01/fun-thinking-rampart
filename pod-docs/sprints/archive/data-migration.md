# Sprint: Data migration: the SQLite-to-Postgres tool, the install runbook, and the human's switch

_From plan: pod-docs/plans/postgres-object-storage.md · Slug: data-migration · Status: complete · Generated: 2026-11-29 · Completed: 2026-11-29_

<!-- autopilot-run: started=2026-11-28T10:00:00-08:00 sprints=4 waves=2 -->

## Status board

| Wave | Slice | Title | Branch | PR | Status | Confidence | Depends on |
|------|-------|-------|--------|----|--------|------------|------------|
| 1 | M1 | The migration tool: read-only source, key check, files to the bucket, one transaction, a verified report | data-migration-m1 | #76 | done | 4163c7b | — |
| 1 | S1 | The api names its file store and its database at start | data-migration-s1 | #76 | done | 4163c7b | — |
| 2 | R1 | The install file, the runbook, the IT appendix and SECURITY.md; plan-end parity | data-migration-r1 | #80 | done | 9d1d6ea | M1, S1 |
| 2 | D1 | Docs: README, codebase brief, CONTRIBUTING, feature details | data-migration-d1 | #80 | done | 9d1d6ea | M1, S1 |
| 2 | U1 | The database URL means exactly what it says, and database errors never log their values | data-migration-u1 | #80 | done | 9d1d6ea | M1, S1 |

After wave 2 come the orchestrator's rehearsal, the human's approval, and then the switch, which is the sprint's one-way door and its last step. None of these is a slice, and none gets a branch (see **Orchestrator steps**).

## Shared contract

Everything in the earlier contracts (pg-foundation, pg-port, object-storage) still holds, except where this section changes it.

### Where things stand (the plan is out of date here)
- **The tool lives in `apps/api/db/sqlite-to-postgres/`,** not `apps/api/src/migrate-sqlite`. Lint and `src/db/seam.test.ts` ban SQLite imports under `src/`, and `db/` holds both schemas. The tool imports from `src/` (the seam, the audit chain, secrets, config), as `db/migrate.ts` does.
- **RustFS, not MinIO.** Objects are `files/<sha256>`, and keys stay the SHA-256, so no row is rewritten.
- **Queue:** no `BLOCKED` entry.
  - **Folded in:** P1's `setval` (2026-11-28), plus the orchestrator's USER-GUIDE entry and W1's startup line (both 2026-11-29).
  - **P1's citext-locale entry** only sets the human's install to `C`.
  - **Everything else** is for production-launch or someday, or waits for the lockfile.

### The tool's rules (M1), each with its reason
1. **The source is only read.** SQLite never opens it.
   - **How:** the tool reads the file and any `-wal` or `-journal` once, hashes them, and writes them as new files in a temp folder `rampart-migrate-*`. Only that copy is opened, and opening it replays the WAL. The source is hashed again before the commit and at the end.
   - **Why:** even a read-only SQLite connection needs `-shm`, and a plain read can't change a byte. The copy also lets an older source move untouched.
   - **Edges:** a read-only file works. A change before the commit rolls back; one after it fails the run with "the source changed during the run: stop the old app, then use a new empty database". The temp folder goes on success and on every failure; a killed run leaves it behind, holding a copy of the data.
2. **The key opens every sealed secret before anything is written.**
   - **How:** the key comes by the app's own rule, read-only: `RAMPART_SECRET_KEY`, else the file at `SECRET_KEY_PATH` (`HOSTED=true` needs the variable). A missing key file refuses, and none is ever made. Every non-null `user.mfa_secret_enc` must open with `decryptSecret(deriveKeys(key).mfaSecret, enc, 'user:<id>')`.
   - **Why:** the key proven is the key the app will start with. A database moved without its key makes every user reset two-step sign-in.
   - **Edges:** a refusal reads "the key opens N of M sealed two-step secrets" and names the users whose secret didn't open. Zero sealed secrets passes, and the report says so. A decrypted secret is dropped at once.
3. **Postgres changes in one transaction, after the bucket.**
   - **How:** files go to the bucket first, as uploads do. Then one `writeTx`, holding the app's write lock, re-checks that the target is empty, inserts, checks, and runs `setval`.
   - **Why:** a failed run leaves the target empty and re-runnable. Puts are idempotent by content address, and nothing is deleted.
   - **Edges:** a running app's writes wait for the lock. A lock wait past 10 s refuses and writes nothing. Of two runs at once, the second finds the target not empty.
4. **Every identity is set after the copy.**
   - **How:** each `GENERATED … AS IDENTITY` column in `public` (today `audit_event.id`, `password_history.id` and `mfa_recovery_code.id`) gets `setval`. Its next id is one past the larger of its max id and the source's `sqlite_sequence`, or 1.
   - **Why:** Postgres doesn't advance an identity past explicit ids (P1). SQLite never reuses a deleted row's id, and an MFA reset deletes recovery codes.
   - **Edge:** `setval` isn't transactional, so a failed commit can leave a sequence ahead. That gap is harmless, and the next run sets it again.
5. **Every stored file is read, checked, put and read back.**
   - **How:** each `evidence_version` with `contains_cui = 0`, and each `policy_version`, needs a file at `<files>/<first 2 hex>/<sha256>` that matches its size and SHA-256, and `storage_key = sha256`. Each distinct file is put, then fetched with `get(key, sha256)` and compared.
   - **A missing or altered file refuses before anything is written.** The refusal lists each version, its SHA-256 and the path, and says "restore it from a backup of the files folder, then run again". No flag overrides it.
   - **Why:** a version without its file can't be served. A migration must never be the point where evidence goes missing without anyone deciding it, and the source app already shows that file as `file_integrity_failed`.
   - **Edges:** with no stored file, a missing `--files` folder passes. Identical bytes are one object. A failed put or a different read-back stops the run before the transaction.
6. **Exit 0 only when everything matches,** after the report below.
   - **What the report covers:** for each table, both counts and whether the rows match; files, objects, bytes and SHA-256; the next ids; and the audit Verify result.
   - **Rows match** when each table's source rows (0/1 read as false/true) and target rows are the same multiset of `JSON.stringify([column values in schema order])`, compared by digest. This is checked in the transaction, and again after the commit on a new pool with the app's `verifyAuditChain`.
   - **Why:** a count can't catch a changed value, and the operator acts on one line.
   - **Edge:** a difference after the commit means something else wrote. The run fails, and the next one needs a new empty database.
7. **No secret is ever printed.**
   - **What:** no line, error or exception holds the `DATABASE_URL` password (raw or decoded), `S3_SECRET_ACCESS_KEY`, the master key (hex or base64), a decrypted or sealed secret, or a password or recovery-code hash.
   - **How:** the database is named by `describeUrl`. An unexpected error prints only its name and its message after `redactPassword`.
   - **In transit:** a `DATABASE_URL` host other than `127.0.0.1`, `::1` or `localhost` needs `sslmode` require, verify-ca or verify-full. An `S3_ENDPOINT` on any other host needs https.
   - **Why:** the tool carries every password hash and sealed secret, and its output gets pasted into tickets.
8. **Source states,** read from `__drizzle_migrations` and Verify's walk with `auditHash`:
   - **At 0006 with an intact chain:** copied as stored.
   - **Below 0006:** the copy is brought to 0006 with the legacy `runMigrations` (`db/client.ts`), and the report names the level it started from.
   - **A legacy log,** with no event hashed (as below 0006): filled in the transaction exactly as `chainAuditLog` does at a first start, and counted.
   - **Refused, each by name:** no history; an unknown or changed migration hash; a schema then unlike a fresh 0006 (`readSqliteShape`); a chain Verify calls broken (`unchained` after the chain started, `prev_mismatch` or `hash_mismatch`), with the first broken event's id, time, action and problem.
   - **Why:** an older install moves with no extra step and an untouched source. A broken chain stays where it broke, for the human to decide.
9. **The target is empty, and the values fit it.**
   - **Empty:** each of the 25 tables that exists has no rows, and `public` has no other table. A schema from an app start or a failed run is fine. Otherwise the tool refuses, naming each table with rows and its count.
   - **Schema:** after `runPgMigrations`, `compareShapes(readSqliteShape(copy), readPgShape(target))` must equal `PINNED_DIFFERENCES`.
   - **Values, before any write:** each value's SQLite storage class is its column's (integer or text) or null; integers fit `integer`; booleans are 0 or 1; text is valid UTF-8 without U+0000. A refusal names the table, key and column, never the value.
   - **Inserts** go in foreign-key order, batched under 65,535 parameters.

### How the tool runs (M1)
- **Command:** `corepack pnpm migrate:sqlite-to-postgres --sqlite <file> --files <folder> [--check]`.
  - **Flags:** both paths are absolute, each given once. A relative, missing, repeated or unknown flag prints the usage and exits 1; `--help` exits 0. `parseArgs` is in `args.ts`, which can be imported without running the tool.
  - **Env,** through `loadConfig`: `DATABASE_URL` and the `S3_` settings, both required, and the key as in rule 2.
- **Phases:**
  1. the source (rules 1, 5, 8, 9)
  2. the key
  3. an empty target, then one signed HEAD of the bucket
  4. with `--check`, stop here: `RESULT: CHECK OK: nothing was written`, exit 0
  5. `runPgMigrations` and the shape compare
  6. the files
  7. the transaction
  8. the verify after the commit
  9. the source's hash, and the temp folder removed
- **Report:** on stdout, one line as each step ends:
  ```
  Source: <path>, <n> bytes, SHA-256 <hex>; write-ahead log <n> bytes, SHA-256 <hex> | none
  Schema: migration 0006 | migration 000<n>, brought to 0006 in the working copy
  Key: RAMPART_SECRET_KEY | the key file <path>; opens <n> of <n> sealed two-step secrets
  Target: <host>:<port>/<database>, empty; bucket <bucket> at <endpoint origin>, checked
  Table <name>: source <n>, target <n>, rows match | rows DIFFER        (one per table)
  Next ids: audit_event <n>, mfa_recovery_code <n>, password_history <n>
  Files: <n> versions, <n> objects, <n> bytes, each SHA-256 matched after read-back
  Audit chain: Verify ok, <n> of <n> events[, <n> legacy events chained], head <hex> | none
  Source unchanged: SHA-256 the same before and after
  RESULT: OK
  ```
  A failure prints the lines so far, then `RESULT: FAILED: <reason>`, then `Nothing was written to Postgres; the source is unchanged.` when both hold, and exits 1.
- **Test seams** (the store, `now`, a hook between phases) come only from code, never from the env, so no setting can skip a check.
- **Fixture:** `buildSqliteFixture(dir, { level = 6, chain = 'hashed' | 'legacy' | 'broken', wal = false, auditEvents })` in `testing/fixture.ts` builds a full synthetic install with the legacy migrations. It has:
  - a row in all 25 tables
  - an evidence PDF, an evidence PNG and a policy file (`uploads/testing/samples.ts`)
  - a fixed test key (`gitleaks:allow`)
  - an admin with a real argon2 hash, a sealed TOTP secret and 10 recovery codes, plus a contributor not yet enrolled
  - the newest `password_history` and `mfa_recovery_code` rows deleted, so `sqlite_sequence` is ahead
  - with `wal`, its last transaction only in `-wal`

  `tsx db/sqlite-to-postgres/testing/make-fixture.ts <empty dir>` makes one by hand and prints its paths and sign-in values.

### Startup lines (S1)
- **`file store opened`:** after `openFileStore`, `server.ts` logs this info line with `describeFileStore(config)` (`storage/select.ts`): `{ store: 's3', bucket, endpoint: <origin> }` or `{ store: 'folder', path: <resolved STORAGE_PATH> }`.
- **`database ready`:** after `prepareDatabase`, it logs this line with `{ database: describeUrl(url), tls: databaseUsesTls(url) }`.
- **What they leave out:** neither line holds an S3 key, the database password or the master key.
- **Why:** the switch changes both, and the operator checks them in the log.

### The install and the runbook (R1)
- **`docker-compose.install.yml`** (repo root) holds an install's own data, apart from the dev file.
  - **Services:** `name: rampart-install`, with `postgres`, `rustfs` and `rustfs-init` on the dev file's digests.
  - **Every setting is required from the env, with no default:** `${RAMPART_INSTALL_PG_PASSWORD:?…}`, `…_S3_SECRET`, `…_PG_PORT`, `…_S3_PORT`, and the volumes `${RAMPART_INSTALL_VOLUME_PREFIX:?…}-pgdata` and `-s3data`. The volumes are `external: true`, so `down -v` can't delete them.
  - **Also:** ports on 127.0.0.1; no RustFS console; `restart: unless-stopped`; `POSTGRES_INITDB_ARGS: --locale=C --encoding=UTF8`, so case folds for ASCII only, like SQLite's NOCASE; the init makes the private bucket `rampart`; `no-new-privileges`.
  - **Why:** the dev file's credentials are public, and a browser page can send requests to a loopback port. A customer's evidence needs its own secrets, and volumes nothing else deletes.
- **The env file** lives outside the checkout (the human's is `D:\Projects\Rampart-install\rampart.env`) as ASCII `KEY=VALUE` lines with forward-slash paths. It holds:
  - the five `RAMPART_INSTALL_*`: ports 3801 and 3802, prefix `rampart-install`
  - `WEB_PORT=3800`
  - `DATABASE_URL`: `rampart` with that password, at `127.0.0.1:3801/rampart`
  - the five `S3_` settings: `http://127.0.0.1:3802`, bucket and key id `rampart`, that secret, `us-east-1`
  - `SECRET_KEY_PATH`: the checkout's `apps/api/data/rampart-secret.key`

  The runbook writes it with fresh 48-hex secrets from `node -e`, never echoing them. One pasted line loads it into each PowerShell window, for compose, the tool and the app.
- **`docs/runbook-sqlite-to-postgres.md`** is for the human and a customer's IT. It is in PowerShell, with `$Repo`, `$Install`, `$Backups` and `$OldBuild` set at the top of each window, and no command in it deletes an install volume or runs `down -v`. Its sections:
  1. **Before you start:** Docker Desktop with "start when you sign in"; Node 24; the env file's ports checked against `netsh interface ipv4 show excludedportrange protocol=tcp`; the SQLite build ready.
  2. **First-time setup.**
  3. **Check:** `--check`, with the old app still running.
  4. **Stop.**
  5. **Back up,** after the stop so the copy is consistent: the SQLite file with `-wal` and `-shm`, the key and any `files` folder, into a new dated folder with `Get-FileHash` sums.
  6. **Migrate:** exit 0 and `RESULT: OK`, or Rollback.
  7. **Start:** `corepack pnpm start`, then the two startup lines.
  8. **Checks:** health; a sign-in with password and code in a private window, which only the person holding the authenticator can do; Verify audit log; each page.
  9. **After a reboot:** `up -d --wait`, then start.
  10. **Backups from now on:** `USER-GUIDE.md`.
  11. **Rollback.**
- **Rollback, exactly:**
  ```powershell
  # Once, before the switch (the rehearsal makes it from f291ef9):
  git -C $Repo worktree add $OldBuild rampart-sqlite-final
  Set-Location $OldBuild; corepack pnpm install --frozen-lockfile; corepack pnpm build
  # To roll back: stop the new app, then in a new window with $Repo and $OldBuild set:
  Set-Location "$OldBuild\apps\api"
  $env:SERVE_WEB = 'true'; $env:API_PORT = '3800'
  $env:DATABASE_PATH = "$Repo\apps\api\data\rampart.sqlite"
  $env:SECRET_KEY_PATH = "$Repo\apps\api\data\rampart-secret.key"
  $env:STORAGE_PATH = "$Repo\apps\api\data\files"
  node dist/server.js
  ```
  Then sign in at http://127.0.0.1:3800. Anything entered after the switch must be entered again, and the Postgres data and bucket stay until the human decides. If the untouched files' sums differ, copy them back from the pre-switch backup first.
- **The SQLite build stays reachable** through the annotated tag `rampart-sqlite-final`, pushed to origin, with `$OldBuild` kept built on disk.
  - **Which commit:** `main`'s head before the plan's final PR merges. Today that is f291ef9, the last reviewed commit whose app runs on SQLite (migrations 0000–0006).
  - **Pushing the tag** is part of the approved door.
- **`USER-GUIDE.md`, the IT appendix:**
  - **Start after a reboot:** Docker Desktop, the env line, `up -d --wait`, then `corepack pnpm start`.
  - **Back up:**
    1. Stop the app and both services.
    2. Tar both volumes with the install's own postgres image (`docker compose … run --rm --no-deps --entrypoint tar postgres …`).
    3. Copy the key and the env file.
    4. Record `Get-FileHash` sums.
    5. Start again, and keep the copies off the computer.
  - **Restore:** into new, empty volumes under a new prefix, then switch the env file's prefix. The old volumes stay.
  - **Moving from an older SQLite install:** the runbook.

### Conventions (everyone)
- **Never touch:** the human's app (127.0.0.1:3800, pid 34076), `apps/api/data/`, `D:/Projects/Rampart-backups/`, the `rampart-install` project, or any `rampart-install-*` volume.
- **Running the tool:** only with `SECRET_KEY_PATH` or `RAMPART_SECRET_KEY` set, and with `--sqlite` and `--files` on a fixture in a temp folder. Never commit a database, a key or a customer file.
- **Ports:** check `netsh interface ipv4 show excludedportrange protocol=tcp` first. On 2026-11-29 it reserved 2679–3178, 3608–3707, 4442–4443, 5041–5140, 5357, 13508, 45644–45843, 50000–50059, 50131 and 65284–65383.
  - **e2e:** `E2E_WEB_PORT=3810 E2E_AUTH_PORT=3811 E2E_LOOK_API_PORT=3812 E2E_HOSTED_PORT=3813`
  - **Scratch Postgres:** M1 5441, S1 5442 (TLS), R1 5443 (TLS), D1 5444. Use object-storage's TLS recipe.
  - **RustFS:** `rampart-m1` 5450/5451, `rampart-s1` 5452/5453, `rampart-r1` 5456/5457.
  - **R1's install dry run:** `-p rampart-r1i`, prefix `rampart-r1i`, Postgres 5454, RustFS 5455.
  - **Dev apis:** S1 3820, R1 3821–3823.

  Remove each project and its volumes when done.
- **Verify:** `corepack pnpm verify` with `TEST_DATABASE_URL`, once with `TEST_S3_*` set and once without. D1 needs only the run without.
- **e2e and CI:** S1 (wave 1) and R1 (wave 2) run `pnpm e2e` without `TEST_S3_*` (Norton) and read the wave PR's CI. Never set `CI=true` locally.
- **Lockfile:** no slice changes it.
- **Carried over:**
  - no raw control bytes or U+FFFD: write a U+0000 test value as an escape, from a script, then scan the file
  - `// nosemgrep: <rule> — <reason>`
  - `gitleaks:allow` on each fake credential's own line, in the commit that adds it
  - `corepack pnpm` only
  - a vitest file that crashed on Windows is rerun alone
  - spawned tests get `{ timeout: 120_000 }`
  - existing test names stay

## Per-slice detail

### M1: The migration tool: read-only source, key check, files to the bucket, one transaction, a verified report
- **Scope:**
  - The tool's rules, how it runs, and the fixture.
  - `readSecretKey(config)` in `security/secret-key.ts`: `loadSecretKey`'s rules, read-only.
  - The four promise rules for `apps/api/db/sqlite-to-postgres/**` in `eslint.config.js`.
  - The `migrate:sqlite-to-postgres` script (`tsx db/sqlite-to-postgres/cli.ts`), in `apps/api` and at the root.
  - One `decisions.md` entry for the folder and rules 1–9.
  - Don't change `src/` beyond `secret-key.ts`, or the legacy SQLite files.
- **Files owned:**
  - new `apps/api/db/sqlite-to-postgres/**`, with `args.ts`, `testing/fixture.ts`, `testing/make-fixture.ts`, and the tests `source.test.ts`, `migrate.pg.test.ts`, `cli.test.ts` and `cli.pg.test.ts`
  - `apps/api/src/security/secret-key.ts`, `apps/api/src/security/secret-key.test.ts`
  - `apps/api/package.json`, `package.json`, `eslint.config.js`, `tests/repo/lint-rules.test.ts`
  - `pod-docs/decisions.md`
- **Tests first:** `source.test.ts › reads the source by copy, WAL included`, against the missing module, then `migrate.pg.test.ts`.
- **Success criteria** (files are in `apps/api/db/sqlite-to-postgres/` unless a path is given):
  - `[test] the fixture has a row in all 25 tables, files matching their rows, a chain that passes Verify, an admin secret its key opens, and sqlite_sequence ahead of the max id in both tables — source.test.ts › the fixture is a full install`
  - `[test] with the source files read-only, the copy holds every row, including a last transaction only in -wal; the source's SHA-256s are unchanged, and nothing new appears beside it — source.test.ts › reads the source by copy, WAL included`
  - `[test] a 0004 source reaches 0006 in the copy, its file unchanged; no history table, an unknown migration hash, and an added column each refuse, naming it — source.test.ts › brings an older source to 0006 and refuses an unknown one`
  - `[test] a boolean 2, text in an integer column, an integer past 2^31−1, invalid UTF-8, a U+0000, and a storage_key that isn't its sha256 each refuse, naming the table, key and column but never the value — source.test.ts › values Postgres can't hold refuse first`
  - `[test] a missing file, a changed byte, and a wrong size each refuse, listing the version, SHA-256 and path; with no stored file, a missing folder passes — source.test.ts › a lost file refuses`
  - `[test] the right key opens 2 of 2; a wrong key reports "opens 0 of 2"; one damaged secret reports "1 of 2" and names its user; no sealed secrets passes and says so; a missing key file refuses and isn't created — source.test.ts › the key must open every sealed secret`
  - `[test] an intact chain passes; an edited event, a removed middle event, and an unhashed event after the chain each refuse, naming its id and problem — source.test.ts › a broken chain refuses`
  - `[test] a full fixture moves: counts and rows match for every table; ids, timestamps and hashes are byte-identical; Verify is ok over every event; next ids follow rule 4; each file is in the store with its bytes; RESULT: OK — migrate.pg.test.ts › moves a full install and verifies it`
  - `[test] with the fixture key, the app on the target signs the admin in with password and TOTP, shows the assessment, and downloads the PDF byte-identical; its next audit event, password change and new recovery codes take the reported next ids — migrate.pg.test.ts › the app runs on the moved data`
  - `[test] a legacy log gets exactly the hashes chainAuditLog writes for the same rows, and a 0004 source moves with Verify ok — migrate.pg.test.ts › legacy logs and older sources`
  - `[test] a target with one user, with an unknown table, or after setup refuses, naming each table, and is left as it was; a target with only the schema is accepted — migrate.pg.test.ts › refuses a target that isn't empty`
  - `[test] a throw after the 10th table, a failed 2nd put, a read-back of other bytes, and a source changed before the commit each leave every table empty and no temp folder, and the next run succeeds; a source changed after the commit fails the run — migrate.pg.test.ts › a failed run leaves the target empty and re-runnable`
  - `[test] with the write lock held elsewhere, the run refuses after the timeout and writes nothing; two runs at once give one OK and one "isn't empty" — migrate.pg.test.ts › the copy runs alone`
  - `[test] 12,000 audit events move with Verify ok — migrate.pg.test.ts › a large log moves in batches`
  - `[test] --check passes every check and writes nothing: no table in the target, no object in the store — migrate.pg.test.ts › --check writes nothing`
  - `[test] relative, missing, repeated and unknown flags give the usage and exit 1; no DATABASE_URL, no S3 settings, a remote DATABASE_URL without TLS, and a remote http S3_ENDPOINT each refuse, naming the setting but not its value — cli.test.ts › flags and target settings`
  - `[test] spawned on RustFS: exit 0, the report's lines in order ending RESULT: OK, each object at files/<sha256> with its bytes, and an app on that bucket downloads them — cli.pg.test.ts › moves an install into Postgres and the bucket`
  - `[test] spawned with a wrong key, a non-empty target, and an unreachable bucket: exit 1 with RESULT: FAILED naming each; no run's output, including the successful one, holds the database password (raw or encoded), the S3 secret, the key (hex or base64), the TOTP secret, a sealed secret or a hash — cli.pg.test.ts › never prints a secret`
  - `[test] readSecretKey reads the env key or the file and never creates one: a missing file throws SecretKeyFileError naming the path, and HOSTED=true needs RAMPART_SECRET_KEY — apps/api/src/security/secret-key.test.ts › readSecretKey only reads`
  - `[test] the four promise rules are errors for a file in the tool's folder — tests/repo/lint-rules.test.ts › the migration tool's async rules are errors`
  - `[test] pnpm verify is green with TEST_S3_* set and unset — pnpm verify`
- **Depends on:** —
- **One-way door:** none. The tool runs only when someone runs it, and no slice runs it on the human's data. Undo: revert the slice's merge commit.
- **Model:** opus

### S1: The api names its file store and its database at start
- **Scope:**
  - The contract's Startup lines, with `describeFileStore` exported through `storage/index.ts`.
  - Update a pin in `startup.test.ts` or `prepare.test.ts` only if one breaks, and keep its name.
  - Don't change the startup order or any rule.
- **Files owned:**
  - `apps/api/src/server.ts`
  - `apps/api/storage/select.ts`, `apps/api/storage/select.test.ts`, `apps/api/storage/index.ts`
  - `apps/api/src/security/startup.test.ts`, `apps/api/src/audit/prepare.test.ts`
  - new `apps/api/src/startup-log.test.ts`
- **Tests first:** `select.test.ts › describes the store without credentials`
- **Success criteria:**
  - `[test] describeFileStore gives store s3 with the bucket and the endpoint's origin, or store folder with the absolute path, and its JSON holds neither S3 key — apps/api/storage/select.test.ts › describes the store without credentials`
  - `[test] a spawned server with a bucket stub answering 200 and a scratch database logs "file store opened", then "database ready" with host:port/database, before it listens; no output line holds the S3 secret or access key id, the database password or RAMPART_SECRET_KEY — apps/api/src/startup-log.test.ts › names the file store and database at start`
  - `[test] without the S3 settings the line names the folder, and the folder isn't created — apps/api/src/startup-log.test.ts › names the folder when there is no bucket`
  - `[test] pnpm verify is green with TEST_S3_* set and unset, and pnpm e2e is green — pnpm verify, pnpm e2e`
  - `[manual] on the wave PR, both OSes are green, ubuntu runs cli.pg.test.ts on RustFS, and windows skips it — read the CI logs`
- **Depends on:** —
- **One-way door:** none. It adds two log lines. Undo: revert the slice's merge commit.
- **Model:** opus. It touches startup and the rule that no secret reaches the logs, and it reads the wave's CI.

### R1: The install file, the runbook, the IT appendix and SECURITY.md; plan-end parity
- **Scope:**
  - The contract's install and runbook section.
  - **`SECURITY.md`:**
    - a `migration tool` STRIDE row on M1's code, added to the components `security-md.test.ts` checks
    - `hosted-database-tls` in the api row's information-disclosure cell
    - a Known gaps line: the install's env file holds the database and bucket secrets in plain text, so its folder needs protecting
  - **`decisions.md`:** the install's choices, the backup method and the tag.
  - **Plan-end parity.**
  - Don't create the `rampart-install` project, its volumes or the tag: those belong to the orchestrator's switch.
- **Files owned:**
  - new `docker-compose.install.yml`, `tests/repo/install-compose.test.ts`, `docs/runbook-sqlite-to-postgres.md`, `tests/repo/runbook.test.ts`
  - `USER-GUIDE.md`, `SECURITY.md`, `tests/repo/security-md.test.ts`, `pod-docs/decisions.md`
- **Tests first:** `install-compose.test.ts`
- **Success criteria:**
  - `[test] the install file has name rampart-install; the dev file's image digests; every port on 127.0.0.1 from a required variable; no console port; external volumes from the prefix; restart unless-stopped; initdb locale C; no default or literal for any secret, port or volume; a private rampart bucket from the init; and no-new-privileges, with no privileged or host network — tests/repo/install-compose.test.ts › an install's services are pinned, private and persistent`
  - `[test] in the runbook and the appendix, every docker compose command passes -f docker-compose.install.yml, and none runs down -v or removes a volume; with example absolute paths put in, each migrate:sqlite-to-postgres command parses with parseArgs; the env template's DATABASE_URL and S3_ENDPOINT use its own port and secret variables; the rollback names rampart-sqlite-final — tests/repo/runbook.test.ts › the runbook's commands match the install file and the tool`
  - `[test] the new migration tool row and the changed cell cite paths that exist — tests/repo/security-md.test.ts`
  - `[test] plan-end parity: pnpm verify is green with TEST_S3_* set and unset, and pnpm e2e is green — pnpm verify, pnpm e2e`
  - `[manual] on the wave PR every job is green on both OSes, and the api suite runs no fewer tests than in wave 1 — read the CI logs`
  - `[manual] a dry run on M1's fixture, as rampart-r1i, works step by step: setup; --check; stopping a SQLite build of f291ef9 that serves the fixture on 3822; the backup; the migration (RESULT: OK); the start on 3821 with both startup lines; a sign-in with the fixture's TOTP; a Docker restart that brings both services back; a backup restored into new volumes that gives the same Verify head; and the rollback serving the fixture's SQLite on 3822 again. The transcript goes in the PR, then the project, its volumes and the worktree are removed — follow the runbook`
- **Depends on:** M1, S1
- **One-way door:** none. Nothing runs until the orchestrator's switch. Undo: revert the slice's merge commit.
- **Model:** opus

### U1: The database URL means exactly what it says, and database errors never log their values

_Added by the orchestrator after wave 1 (2026-11-29), from two findings in wave 1's reports. Rampart is a real product for customers, so both are fixed before the switch and before any hosting._

- **Why:**
  - **S1 found:** postgres.js 4.1.1 honours `?host=`, `?port=`, `?database=`, `?user=` and `?ssl=` in a URL's query, and `PG*` environment variables (`PGPORT`, `PGSSLMODE`, …) for any part the URL leaves out. `loadConfig` accepts those parameters, and `openPgDb` hands postgres.js the raw URL. So a `DATABASE_URL` can connect somewhere other than the host, port and database it names. That gets past `hosted-database-tls`, past the migration tool's "another computer needs TLS" rule (`settings.ts` reads the URL's own host), and past S1's `database ready` line.
  - **M1 found:** for every 5xx, `errors.ts` logs `{ err }` through `pino.stdSerializers.err` (`logger.ts`). For a drizzle `DrizzleQueryError` that copies `query` and `params`, and the error's `message` and `stack` embed the params, so a failed write logs a password hash, a sealed two-step secret or a recovery-code hash. Postgres's own `detail` (for example "Failing row contains (…)") can carry a row's values too.
- **Scope:**
  1. **`DATABASE_URL` carries no query parameter but one `sslmode`.** `loadConfig` refuses any other, with a `ConfigError` that names the parameter, never a value. Neon's default URLs add `channel_binding=require`: check in postgres.js 4.1.1 whether it is honoured. If it isn't, refuse it with a message saying to remove it, so nobody believes they have channel binding. Put the finding in your report; the orchestrator records it in decisions.md.
  2. **`openPgDb` connects from the URL's validated parts only:** host, port (5432 when the URL has none), database, user, password, and TLS from `sslmode`, passed to postgres.js as explicit options. Neither a query parameter nor a `PG*` variable can change where it connects or whether it uses TLS. `openPgDb` refuses a URL with any other parameter too, because tests and the tool call it directly. Each of the six `sslmode` values must behave exactly as it does today; prove each.
  3. **The migration tool** checks its target through the same rule, so its "another computer needs TLS" rule and its `Target:` line name where it really connects.
  4. **Database errors are logged by their code, never their values.** An `err` serializer logs a `DrizzleQueryError`, and any error carrying `query`, `params` or a Postgres `detail`, as its class, the SQLSTATE `code`, and the constraint, table and column names only. It never logs the SQL text, a parameter, `detail`, `where`, `hint`, or a `message` or `stack` that embeds them. Other errors log as today. This covers every log call that passes `err`.
- **Files owned:**
  - `apps/api/src/config.ts`, `apps/api/src/config.test.ts`
  - `apps/api/db/pg/client.ts`, `apps/api/db/pg/client.pg.test.ts`
  - `apps/api/src/security/database-url.ts`, new `apps/api/src/security/database-url.test.ts`
  - `apps/api/src/logger.ts`, `apps/api/src/logger.test.ts`, `apps/api/src/errors.ts`, new `apps/api/src/db-error-log.test.ts`
  - `apps/api/db/sqlite-to-postgres/settings.ts`, `apps/api/db/sqlite-to-postgres/cli.test.ts`
- **Tests first:** `config.test.ts` and `client.pg.test.ts` against today's code, then the serializer test.
- **Success criteria:**
  - `[test] loadConfig refuses a DATABASE_URL with host, port, database, user, ssl, options or an unknown parameter, naming the parameter and never its value; one sslmode still loads — apps/api/src/config.test.ts › DATABASE_URL carries no parameter but sslmode`
  - `[test] with PGHOST, PGPORT, PGDATABASE, PGUSER and PGSSLMODE set to other values, openPgDb connects exactly where the URL says: current_database(), inet_server_port() and pg_stat_ssl agree with the URL — apps/api/db/pg/client.pg.test.ts › connects only where the URL says`
  - `[test] openPgDb refuses a URL with a parameter other than sslmode, before connecting — apps/api/db/pg/client.pg.test.ts › refuses a URL that could point elsewhere`
  - `[test] each sslmode keeps today's behaviour against a TLS server and a plain one (connect, refuse or encrypt, as now) — apps/api/db/pg/client.pg.test.ts › sslmode keeps its meaning`
  - `[test] a failed insert's DrizzleQueryError, serialized by the app logger, holds its SQLSTATE and constraint but no parameter value, no SQL text, no detail and no stack line that embeds them — apps/api/src/logger.test.ts › database errors never log their values`
  - `[test] a password change and an MFA enrollment that fail with a 500 at the database (for example a lock timeout) log no password hash, no sealed secret and no SQL text — apps/api/src/db-error-log.test.ts › a failed write logs no secret`
  - `[test] the migration tool refuses a target URL with a parameter other than sslmode, naming the parameter — apps/api/db/sqlite-to-postgres/cli.test.ts › a target URL can't point elsewhere`
  - `[test] pnpm verify green with TEST_S3_* set and unset — pnpm verify`
- **Depends on:** M1, S1
- **One-way door:** none, but some URLs that load today are refused; your report names them.
- **Model:** opus

### D1: Docs: README, codebase brief, CONTRIBUTING, feature details
- **Scope:**
  - **`README.md`:**
    - a Scripts row for the tool, with its flags and env as `--help` prints them
    - the `DATABASE_PATH` row: the app never opens the file, and the tool takes it as `--sqlite`
    - the start paragraph names the two startup lines
    - "Switching an install" in the present tense, linking the runbook
    - the backup paragraph points at the IT appendix
    - the stale line saying the hash columns stay empty until the chain arrives is removed
  - **`codebase-structure.md`:**
    - **Stack:** the tool, its folder and why it sits outside `src/`, the install file, the startup lines
    - **Smoke recipe:** the tool run by hand on `make-fixture.ts` output, never on `apps/api/data/`
    - **Key docs:** the runbook and `USER-GUIDE.md`
  - **`CONTRIBUTING.md`:** one line saying the tool's tests build SQLite fixtures in temp folders, and that no database, key or customer file is ever committed.
  - **`known-issues/windows-excluded-port-ranges.md`:** the install holds 3801 and 3802, so slices stay off 3800–3809.
  - **Feature details:** a How it works bullet and a History line in each of these:
    - `audit-log.md`: the chain states
    - `mfa.md`: the key check
    - `evidence.md` and `policies.md`: files moved, and a lost file refuses
    - `setup-and-sign-in.md`: the startup lines
  - Don't touch `SECURITY.md`, `USER-GUIDE.md`, `decisions.md` or `features.md`, and don't edit an existing History line.
- **Files owned:**
  - `README.md`, `CONTRIBUTING.md`
  - `pod-docs/codebase-structure.md`, `pod-docs/known-issues/windows-excluded-port-ranges.md`
  - `pod-docs/feature-details/audit-log.md`, `mfa.md`, `evidence.md`, `policies.md`, `setup-and-sign-in.md`
- **Success criteria:**
  - `[test] pnpm verify is green, with Prettier formatting the Markdown — pnpm verify`
  - `[manual] the README's tool row and the Smoke recipe's command match the tool's --help and the runbook, and neither "isn't built yet" nor the line about empty hash columns remains — read them side by side`
- **Depends on:** M1, S1
- **One-way door:** none
- **Model:** haiku

## Orchestrator steps (not slices)

### Step 1: Rehearsal, after wave 2 merges with CI green
This step works only on copies, all deleted afterwards. The human's app keeps running.
1. **Ports:** check 3800–3802, 3824–3825 and 5458–5459 with netsh.
2. **The copy:** copy the newest 2026-11-27 set from `D:/Projects/Rampart-backups/` into a new temp folder, with SHA-256 sums.
3. **The old build:** `git worktree add D:\Projects\Rampart-sqlite-final f291ef9`, then install and build it there. Keep it for the switch.
4. **The runbook on the copy,** as project and prefix `rampart-rehearsal`, with Postgres 5458, RustFS 5459, `WEB_PORT=3824` and its own env file in the temp folder, whose `SECRET_KEY_PATH` is the copy's key, never the live one:
   1. setup, then `--check`
   2. the run, which must end `RESULT: OK` (keep the report)
   3. the new app on 3824: both startup lines, health, and `GET /api/session` showing `setupRequired: false`
   4. a second run, which must refuse because the target isn't empty
   5. the old build serving the copy on 3825
5. **The audit log:** note whether the copy's log is hashed or legacy. The live one is hashed, and M1's tests cover both.
6. **Clean up:** run `docker compose -f docker-compose.install.yml -p rampart-rehearsal down` and `docker volume rm rampart-rehearsal-pgdata rampart-rehearsal-s3data`, then delete the temp folder, which holds copies of the human's data. Keep only the reports.
7. **Ask:** queue a PENDING for the human with the door line below, the report's summary, and "reply approve to switch". Then stop.

### Step 2: The switch, after the human approves; the one-way door, and the sprint's last step
- **One-way door:** Your live Rampart moves from its SQLite file to its own Docker Postgres and bucket, and the tag rampart-sqlite-final is pushed to GitHub. A fresh backup comes first. The tool only reads the SQLite file and the key, and checks their SHA-256 before and after. Undo: stop the new app and start the tagged SQLite build on those untouched files, as the runbook's Rollback says. Anything entered after the switch has to be entered again there, and the Postgres data stays until you decide.
1. **Ports:** check 3800–3802.
2. **The tag:** `git tag -a rampart-sqlite-final f291ef9 -m "Last Rampart build on SQLite (migrations 0000-0006): rollback for the Postgres switch"`, then `git push origin rampart-sqlite-final`.
3. **First-time setup,** on the plan branch's head, with `$Repo = 'D:\Projects\Fun_Thinking'`, `$Install = 'D:\Projects\Rampart-install'`, `$Backups = 'D:\Projects\Rampart-backups'` and `$OldBuild = 'D:\Projects\Rampart-sqlite-final'`. If `pnpm install` must replace a module the old app has loaded, do that part right after step 5.
4. **Check:** run `--check` on the live files.
5. **Stop** the app on 3800 (pid 34076), after confirming it serves `apps/api/data/`.
6. **Back up** into `"$Backups\$(Get-Date -Format yyyy-MM-dd)-pre-postgres"`, with sums.
7. **Migrate,** keeping the report beside the backup. Anything but `RESULT: OK` means Rollback, then tell the human.
8. **Start** the new app on 3800, then check the startup lines and health.
9. **The human's check:** they sign in with their code in a private window, press Verify audit log, and look at their data. Wait for their answer, then write the queue Resolution with the report's summary. If anything is wrong, Rollback.

### Results (orchestrator, 2026-11-29)

**Step 1, the rehearsal: done, on a copy, every copy deleted afterwards.**
- **Where it differed from the plan above:**
  - The copy came from a fresh online backup of the live database and key (`D:/Projects/Rampart-backups/2026-11-29-pre-rehearsal`: `integrity_check` ok, the key byte-identical), not the 2026-11-27 set, so the rehearsal moved today's data.
  - It ran from its own checkout (`git worktree add --detach`), with its own install and backups folders, ports 3825–3827 and prefix `rampart-rehearsal`.
- **Steps 1 and 2:** OK, except Docker Desktop's AutoStart, which the human then turned on.
- **`--check`:** the key opened 1 of 1 sealed secrets.
- **The run:** all 25 tables matched row by row. Next ids: `audit_event` 28 and `mfa_recovery_code` 11. Verify ok, 27 of 27 events, head `ebf2a8da…`. The source was unchanged, and it ended `RESULT: OK`.
- **The new app on 3825:** both startup lines named the rehearsal's bucket and database, `setupRequired: false`, and the web app was served. The log held no password, URL or signature.
- **The database:** 1 user enrolled in MFA, 27 events all hashed, 10 unused recovery codes.
- **The rollback:** the copy's files still matched their backup, and the f291ef9 build served the copy on 3828.
- **Not repeated here:** the second, refused run. It is covered by M1's `refuses a target that isn't empty`, and by a PowerShell run on a synthetic fixture.
- **Cleanup:** `down`, both volumes removed by name, 12 files deleted by exact path, and the worktree removed.

**Step 2, the switch: done on 2026-11-29, after the human approved it.**
- **The tag:** `rampart-sqlite-final` → f291ef9, pushed. It is a lightweight tag, not the annotated one above; the runbook checks only the commit it names.
- **Setup:** runbook steps 1–2 OK. Docker now starts at sign-in.
- **The old app:** step 3's `--check` passed. Step 4 stopped the old app (pid 34076, `node dist/server.js`, confirmed on 3800), and the port check and the file-lock check were OK.
- **The backup:** step 5's cold backup is `D:/Projects/Rampart-backups/2026-11-29-pre-postgres`: 4 files with `SHA256SUMS.csv`, matching the data.
- **The migration:** step 6 ended `RESULT: OK`: all 25 tables matched, Verify ok 27 of 27, head `ebf2a8da…`, the same head as the rehearsal. The source was unchanged, no temp copy was left, and the backup still matches `apps/api/data`. The report is beside the backup.
- **The new app:** step 7 started it on 3800 in a visible window (`D:/Projects/Rampart-install/start-rampart.ps1`). `file store opened` named bucket `rampart` at `http://127.0.0.1:3802`, and `database ready` named `127.0.0.1:3801/rampart`. Health was ok, `setupRequired: false`, and the web app was served. The log held no secret.
- **Step 8, the human's check: confirmed on 2026-11-29.** The human signed in with their authenticator, ran Verify audit log and looked through their pages: "the app looks fine to me". The plan's last Verification item holds.
- **After the switch, at the human's request:**
  - The three older in-place copies (`rampart.pre-0005`, `pre-0006`, `pre-chain`, with their `-shm` and `-wal`) moved out of `apps/api/data` into `D:/Projects/Rampart-backups/older-copies`, each SHA-256 unchanged.
  - The rollback's files, `rampart.sqlite` with its `-wal` and `-shm` and the key, stay in place.
  - The rollback build at `D:/Projects/Rampart-sqlite-final` stays for now.
