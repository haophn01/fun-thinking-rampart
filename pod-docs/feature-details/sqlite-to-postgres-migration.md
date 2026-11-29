# SQLite-to-Postgres migration

## What it is

A one-time tool, an install file and an 11-step runbook that move a SQLite install (its database, files folder and secret key) into Postgres and the bucket, and prove the move. The human's own install was switched this way on 2026-11-29.

## How it works

- Run `corepack pnpm migrate:sqlite-to-postgres --sqlite <file> --files <folder> [--check]` (`apps/api/db/sqlite-to-postgres/`). `--check` writes nothing.
- **Steps:** read a byte-copy of the source (the original is hashed before, before the commit and after); prove the key opens every sealed two-step secret; check each file against its row, put it as `files/<sha256>` and read it back; then, in one `writeTx`, insert every row with its original ids, timestamps and audit hashes, and set the identity sequences. A new pool then compares each table's rows with the source (a multiset digest), verifies the audit chain and reads every object again.
- **Output:** `RESULT: OK` only when everything matches. Any doubt ends `RESULT: FAILED`, naming the cause and never a secret. A target that isn't empty is refused, so a rerun is safe.
- **Install and runbook:** `docker-compose.install.yml` (every setting from an env file kept outside the checkout; no defaults) and `docs/runbook-sqlite-to-postgres.md`: setup, check, stop, back up, migrate, start, checks, after a reboot, backups, rollback. Each step prints `OK:` or `STOP:`.
- **Rollback:** the tag `rampart-sqlite-final` (f291ef9), built in its own worktree, starts on the untouched SQLite files on the install's own `WEB_PORT`.
- Example (2026-11-29): 25 of 25 tables matched row by row, the key opened 1 of 1 sealed secrets, and Verify was ok on 27 of 27 events with head `ebf2a8da…`, in both the rehearsal and the switch.
- Tests: `apps/api/db/sqlite-to-postgres/*.test.ts` and `tests/repo/runbook.test.ts`.

## Why it's this way

- It runs on a customer's only copy of their evidence, so it refuses on any doubt and never says success over lost data. [decision](../decisions.md#2026-11-29--the-sqlite-to-postgres-tool-its-folder-and-its-nine-rules-data-migration-m1)
- Its own compose file and env file, so no public dev credentials run an install. [decision](../decisions.md#2026-11-29--an-install-runs-on-its-own-compose-file-and-env-file-and-each-compose-command-names-the-prefix-as-its-project-data-migration-r1)
- A cold backup of both volumes, so the database and bucket match. [decision](../decisions.md#2026-11-29--an-installs-backup-is-a-cold-copy-of-both-volumes-made-with-its-own-postgres-image-data-migration-r1)
- A tagged build for the rollback. [decision](../decisions.md#2026-11-29--the-rollback-is-the-tag-rampart-sqlite-final-built-in-its-own-worktree-on-the-untouched-sqlite-files-data-migration-r1)

## Watch out

- Moving an install is one way: after a rollback, anything entered since the switch must be entered again.
- Stop the app before a real run (runbook step 4). A killed run leaves a `rampart-migrate-*` temp folder holding a copy of the data.
- The source must be at migration 0006 with a chain that passes Verify. A legacy log is chained in the copy; a broken one is refused.
- A drop at COMMIT can print "Nothing was written". The next run refuses with "isn't empty", and the source is untouched.
- Keep `rampart.env`, the SQLite file, the key and the pre-switch backup protected; they stay on disk for the rollback ([SECURITY.md](../../SECURITY.md) Known gaps).
- The tool still imports from `db/pg/testing/shape.ts`, so a `testing/` module is production code (queued).

## History

- 2026-11-29 · plan postgres-object-storage · the verified tool (data-migration, PR #76); the install file and runbook (PR #80)
- 2026-11-29 · plan postgres-object-storage · rehearsal on a copy, then the human's switch · [report](../reports/postgres-object-storage.html) · [PR #81](https://github.com/haophn01/fun-thinking-rampart/pull/81)
