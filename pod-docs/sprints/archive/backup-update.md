# Sprint: Backup and update: envelope-encrypted backups with the Recovery Sheet, restore, re-lock and the yearly check; updates with rollback; Check for updates; uninstall

_From plan: pod-docs/plans/self-hosted-foundation.md · Slug: backup-update · Status: archived · Generated: 2026-12-03_
<!-- autopilot-run: started=2026-12-04T19:02:46-08:00 sprints=0 waves=1 -->

## Status board

| Wave | Slice | Title | Branch | PR | Status | Confidence | Depends on |
|------|-------|-------|--------|----|--------|------------|------------|
| 1 | O1 | Ops contract for backups, restore and updates; the engine runner and route seams | backup-update-o1 | merged | done | medium | — |
| 1 | E1 | Backup file format 1, the Recovery Sheet code, the backup password and the lock file | backup-update-e1 | merged | done | medium | — |
| 1 | Q2 | Setup's data steps: backup folders, the backup database role, the backup password, "delete my data" | backup-update-q2 | merged | done | medium | — |
| 1 | N3 | Setup's update runner: prepare, recover, finish | backup-update-n3 | merged | done | medium | — |
| 1 | R1 | Setup's restore step and the restore task | backup-update-r1 | merged | done | medium | — |
| 2 | E2 | The backup engine's commands: back up, keep 14, test, stage a restore | backup-update-e2 | merged | done | medium | O1, E1, Q2 |
| 2 | A3 | Ops api: where backups go, the Recovery Sheet, Back up now and the schedule | backup-update-a3 | merged | done | medium | O1, E1 |
| 2 | A4 | Ops api: the new status checks, restore, Check for updates | backup-update-a4 | merged | done | medium | O1 |
| 2 | U2 | Screens: the wizard's backup steps, the Recovery Sheet and the Backups page | backup-update-u2 | merged | done | medium | O1 |
| 2 | U3 | Screens: the new status tiles, the backup warning for everyone, Check for updates | backup-update-u3 | merged | done | medium | O1 |
| 3 | N4 | Setup.exe: updates with rollback, the restore task, "delete my data"; CI proof end to end | backup-update-n4 | merged | done | medium | N3, R1, Q2, E2, A3, A4, U2 |
| 3 | U4 | Screens: restore on this computer and on a new one | backup-update-u4 | merged | done | medium | U2, A4 |
| 3 | F1 | Fix-next screens: the database-down screen, the wizard gate, the Windows trust steps | backup-update-f1 | merged | done | medium | U2, U3 |
| 3 | X3 | Docs: the brief, feature details, SECURITY.md | backup-update-x3 | merged | done | medium | E2, A3, A4, U2, U3 |

## Shared contract

Every earlier contract (shop-mode, installer and before) still holds, except where this section changes it.

### Where things stand
- **Queue:** no pending `BLOCKED`. **Taken here:**
  - N1's failed upgrade leaving the service stopped: N3's `recover` starts the previous version again on any failure, and the Updates tile says so (A4).
  - N2's Inno lesson: the update runs inside the `{code:SetUpRampart}` expansion, and its undo runs from `DeinitializeSetup` from a kept copy of the previous version, never from `BeforeInstall`, `AfterInstall`, `Check` or `ssPostInstall` (N4). N1's "AfterInstall rolls back" is wrong and is not used.
  - N2's `services.ts configure` is in the **Setup's steps** table.
  - Q1's `runTool` relative-path guard (Q2).
  - Fix-next: the https-only wizard gate, the database-down screen, V1's Windows trust wording (F1).
  - P1's `describeDatabaseError` export (E2, folded in: the engine's CLI needs it).
- **Already fixed, entry still pending:** the `5999` timestamp flake was fixed by installer S2 (`startup.test.ts` reads only where the secret would appear). The orchestrator should resolve the 2026-11-30 entry.
- **Not here:** V1's `clean-windows` re-pin (N4 keeps the job, and re-pins it only if CI's image moves). The rest stays for later.
- **Deviations from the plan, with the reasons:**
  - **The update runner is a Setup step,** `installer/setup/update.ts`, not `apps/api/ops/update/`. It must run before the app folder is replaced, and again after a failure from the kept copy of the previous version. That needs a bare-node script with `node:` imports only, like every other Setup step.
  - **The restore's swap is a Setup step,** `installer/setup/restore.ts`, run by a Windows task as SYSTEM. Replacing the database needs the admin's password (`key\setup\`), which the Rampart account must never read. The engine (`apps/api/ops/backup/`) does everything else: unlocking, checking and unpacking.
  - **The app schedules backups itself,** not Windows Task Scheduler. Backups run as the Rampart account with its own rights, and a PC that is off at night catches up when it's back. The only scheduled task is the on-demand restore task.
  - **Backup and test results live in the engine's state file,** `<dataDir>\backup\state.json`, not `ops_settings`. The update runner backs up while the app is stopped. The shop's choices (the place, the sheet dates, the update check) stay in `ops_settings`, written by the app and audited.
- **Planner defaults (override anytime):**
  - the EFF large wordlist
  - scrypt N=2^17, r=8, p=1
  - the backup password made by Setup and kept only in `key\backup-password`
  - the timings: 24 h, 48 h, 7 and 8 days, 365 days
  - a place on the data folder's drive is refused
  - network folders work only when this PC can write there without a password
  - restore from a backup before the first admin exists, as setup already allows
  - `Rampart-previous` and `rampart_before_restore` each kept until the next update or restore
  - `UPDATE_FEED_URL` null until the public repo exists (the plan's open question)
- **Human answers in use:**
  - Setup's exit code 5: a failed update also exits 5, after its rollback.
  - Repair's port refusal: an update uses the same port guard.
  - The Visual C++ runtime stays bundled.
  - WinSW stays 2.12.0.
  - The all-"—" ALL OK rule applies to the new tiles unchanged.
  - BitLocker is untouched.

### Backup file, format 1 (E1)
A backup is one file, `Rampart-backup-<YYYYMMDDTHHmmss>Z.rampart` (UTC), written as `<name>.partial` and renamed only after it has been read back and verified.
- **Header block, bytes 0–4095:** the 12 ASCII bytes `RAMPARTBKUP1`, then a u32 BE length L (≤ 4080), then L bytes of UTF-8 JSON, then zeros to 4096:
  ```json
  { "format": 1,
    "fixed": { "backupId": "<uuid>", "installId": "<uuid>", "createdAt": "<ISO>", "kind": "daily|manual|update",
               "rampartVersion": "1.0.0", "schema": { "applied": 3, "hash": "<64 hex>" },
               "cipher": "aes-256-gcm", "chunkBytes": 1048576, "noncePrefix": "<16 hex>" },
    "slots": [ { "method": "sheet", "id": "<sheet uuid>", "kdf": { "name": "scrypt", "N": 131072, "r": 8, "p": 1, "salt": "<32 hex>" }, "nonce": "<24 hex>", "wrapped": "<96 hex>" },
               { "method": "password", "id": "<16 hex>", "kdf": { … }, "nonce": "<24 hex>", "wrapped": "<96 hex>" } ] }
  ```
  - **The fixed part:** `fixedHash` is the SHA-256 of `fixed` as canonical JSON (keys sorted, no spaces).
  - **Each slot:** AES-256-GCM of the backup's random 32-byte data key under the slot's key, with AAD `"rampart-slot-v1" ‖ fixedHash ‖ method ‖ id`.
- **Payload, from byte 4096:** the plaintext in 1 MiB chunks, each AES-256-GCM, written as ciphertext ‖ 16-byte tag.
  - **Chunk i:** nonce `noncePrefix(8 bytes) ‖ u32 BE i`, AAD `"rampart-chunk-v1" ‖ fixedHash ‖ u8 last`.
  - **The end:** exactly one chunk, the final one, has `last = 1`, and the file ends right after it.
- **Plaintext entries, in order:** `manifest.json`, `database.dump`, each file (named by its SHA-256, in the manifest's order), `rampart-secret.key`, then `end`. Each entry is:
  1. u8 kind (1 manifest, 2 database, 3 file, 4 key, 5 end)
  2. u16 BE name length, then the name
  3. pieces as (u32 BE length > 0, bytes), ended by a u32 0
  4. the 32-byte SHA-256 of the entry's bytes

  The end entry's bytes are `{"entries":<count>}`.
- **The manifest:**
  ```json
  { "format": 1, "backupId": "<uuid>", "rampartVersion": "1.0.0", "schema": { "applied": 3, "hash": "<64 hex>" },
    "tables": { "<table>": <rows> }, "files": [{ "sha256": "<64 hex>", "bytes": <n> }],
    "database": { "tool": "pg_dump", "format": "custom" } }
  ```
- **Reading rules:**
  - checked before any slow step: L > 4080, bad JSON, a bad magic or a KDF outside N 2^14–2^20 (a power of two), r 1–32, p 1–16 or a 16-byte salt is `backup_damaged`, and `format` > 1 is `newer_version`
  - a slot that doesn't open is `unlock_failed`
  - any failed tag, a missing or extra chunk, bytes after the final chunk, a bad entry hash, or entries out of order is `backup_damaged`
- **Re-locking rewrites bytes 0–4095 only.**
  1. Write the new header block to `<file>.relock` and fsync it.
  2. Overwrite the header in place and fsync.
  3. Delete the journal.

  Every reader first finishes a leftover journal: a complete one is applied again, and a torn one is deleted, leaving the old header.
- **The pinned sample:** `apps/api/ops/backup/testing/format-1-sample.rampart`, with its words, password and entries in `testing/format-1-sample.json`, must open in every later version.

### The Recovery Sheet code, the backup password, the lock file (E1)
- **The Recovery Sheet code:** 6 words drawn with `crypto.randomInt` from the EFF large wordlist (7,776 words, CC BY 3.0 US, in `wordlist/` with its URL and SHA-256 in `SOURCES.md`).
  - **Typed words:** case, extra spaces, commas and leading numbers ("1.", "1)") are ignored. A word not on the list is refused, naming its position.
  - **Key input:** the six lower-case words joined by single spaces.
- **The backup password:** 32 Crockford base32 characters, shown as 8 groups of 4 joined by dashes.
  - **Typed:** upper-cased, with spaces and dashes removed, O read as 0, and I or L read as 1.
  - **Its id:** the first 16 hex characters of SHA-256(`"rampart-backup-password-id-v1:" ‖ normalized`).
- **Slot keys:** scrypt(secret, salt, 32 bytes, N=2^17, r=8, p=1, maxmem 256 MiB). Tests may pass a smaller N, but the sample uses the defaults.
- **`key\backup-lock.json`:**
  ```json
  { "schema": 1, "installId": "<uuid>",
    "password": { "id": "<16 hex>", "kdf": { … }, "kek": "<64 hex>" },
    "sheet":   { "id": "<uuid>", "createdAt": "<ISO>", "kdf": { … }, "kek": "<64 hex>", "checks": ["<64 hex>", …6] } | null,
    "pending": { "id", "createdAt", "kdf", "kek", "checks", "confirm": [<pos>, <pos>] } | null }
  ```
  - **Salts:** one per sheet and one per password. The stored keys let the server lock new backups daily and re-lock old ones without anyone typing.
  - **Word checks:** `checks[i]` = HMAC-SHA-256(HKDF-SHA-256(master key, info `"rampart recovery-sheet check v1"`), `<sheetId>:<i+1>:<word>`). The words are never stored.
  - **Writing it:** by K1's rule (an empty file, locked to the running account and Administrators, then written), replaced through a locked temp file and a rename. An unreadable or garbled file, or one with `schema` ≠ 1, is `lock_unreadable`, never treated as empty.
- **Folder operations** (E1, pure file work):
  - `listBackups(folder, lock)` reads only headers: `{ fileName, backupId, installId, createdAt, kind, rampartVersion, bytes, sheetCurrent, opensHere, damaged }`
  - `relockAll(folder, lock)` makes both slots of every backup with this `installId` current. It opens each through whichever slot's id the lock holds (the password first), rewrites any stale slot, and leaves current files untouched.

### The engine (E2; the app's runner is O1's)
`node <app>\app\api\dist\backup.js <command> --data-dir <dir> [--parent-pid <pid>] [args]` (tsup entry `backup: 'ops/backup/cli.ts'`).
- **Output and exit:** exit 0 or 1. Earlier stdout lines may be progress (`{"phase":"…"}`), and the last line is one JSON value: `{ "ok": true, "command", "result" }` or `{ "ok": false, "command", "code", "message" }`. `message` is plain words for the shop.
- **Error codes:** `ENGINE_ERROR_CODES` = `not_set_up`, `place_unreachable`, `place_full`, `database_unreachable`, `busy`, `unlock_failed`, `lock_unreadable`, `backup_damaged`, `newer_version`, `not_found`, `internal`.
- **Secrets** (words, the password) come only on stdin, as JSON, never in an argument or the environment.
- **What it reads:** `install.json`, for `ports.postgres` and `database.name`.
  - **Its login:** `rampart_backup`, with its password from `key\backup-database-password`.
  - **Overrides for tests and source runs:** `RAMPART_BACKUP_DATABASE_URL` replaces that login, and `--pg-bin` or `RAMPART_PG_BIN` replaces `<app>\pgsql\bin`.
  - **Also:** the place from `ops_settings.backupPlace`, the keys from `backup-lock.json`, `rampart-secret.key` and `files\`.
- **One at a time:** `<dataDir>\backup\engine.lock` (`wx`, holding the pid and the start time). A live holder is `busy`, and a dead pid's lock is taken over. With `--parent-pid`, a run whose parent is gone stops within 5 s and removes its `.partial`.
- **Commands:**

| Command | Does |
|---|---|
| `run --reason daily\|manual\|update` | Needs a place and an active sheet, or it is `not_set_up`. It exports a REPEATABLE READ snapshot, counts every table in it, and runs `pg_dump -Fc --snapshot=<id>` to stdout. It packs the referenced files and the key, verifies the whole `.partial`, renames it, then keeps the newest 14 good backups with this `installId` and removes this install's own `.partial` files older than 24 h. It deletes nothing else. Free space below the estimate × 1.1 is `place_full` before anything is written. |
| `test` | Opens the newest good backup with the lock's keys and drops any stale `rampart_restore_test_*` first. It streams the dump into `pg_restore --no-owner --no-privileges --exit-on-error` on a new `rampart_restore_test_<8 hex>` owned by `rampart_backup`, compares every table's count with the manifest, runs `verifyAuditChain`, and hash-checks every file entry. It always drops the scratch database. |
| `relock` | `relockAll` on the place; slots it can't reach stay pending in the state |
| `list [--place <folder>]` | `listBackups` of the place or the folder |
| `stage-restore --file <path>` | stdin `{"method":"sheet","words":[6]}`, `{"method":"password","password":"…"}` or `{"method":"this-computer"}`. It unlocks, then prints `{"phase":"unlocked"}`. A newer schema is `newer_version` before anything is written. Then it writes **The staged restore**. The swap itself is `installer/setup/restore.ts`, run by the restore task. |

- **`<dataDir>\backup\state.json`** (`engineStateSchema`, written through a temp file and a rename):
  ```json
  { "schema": 1,
    "lastBackup": { "at", "outcome": "ok|failed", "kind", "file": null, "bytes": null, "code": null, "message": null } | null,
    "lastGood": { "at", "file", "backupId" } | null,
    "lastTest": { "at", "outcome", "backupId", "code", "message" } | null,
    "lastGoodTest": { "at", "backupId" } | null,
    "relock": { "at", "outcome", "pending": <n> } | null }
  ```
- **The app's runner** (O1, `apps/api/src/ops/runners.ts`):
  - **How it starts the engine:** `process.execPath`, with `backup.js` beside `server.js`, `--data-dir` and `--parent-pid`.
  - **Its environment:** `SystemRoot`, `TEMP`, `TMP`, `PATH` (System32 only) and, when set, `RAMPART_PG_BIN` and `RAMPART_BACKUP_DATABASE_URL`.
  - **Rules:** an argument array, no shell, and the secret on stdin. One command at a time, so a second is `busy`.
  - **Time limits:** `run` 6 h, `test` 2 h, `stage-restore` 2 h, `relock` 5 min, `list` 1 min. Past one, the child is killed and the answer is `internal`.
  - **What it reads:** each progress line goes to `onLine`. A last line that isn't JSON, or fails its schema, is `internal`.

### The staged restore and the restore task (E2 writes, R1 applies)
- **`<dataDir>\restore\staged\`:**
  - `staged.json`: `{ schema: 1, backupId, createdAt, rampartVersion, schema: { applied, hash }, tables, files, stagedAt, unlockedWith }`
  - `database.dump`
  - `files\<2 hex>\<sha256>`
  - `key\rampart-secret.key`
  - `key\backup-lock.json`, when unlocked with the words: the sheet is adopted, with this PC's password slot
  - `key\backup-password`, when unlocked with the password: it is adopted
- **The task** `\Rampart\Rampart restore` (R1's `tasks.ts`, registered by N4):
  - runs as SYSTEM, has no trigger, at most 2 h, `IgnoreNew`
  - **Its action:** `<app>\node\node.exe <app>\setup\restore.ts apply --data-dir <dir> --app-dir <app>`
  - **Its security descriptor:** `D:P(A;;FA;;;SY)(A;;FA;;;BA)(A;;GRGX;;;<NT SERVICE\Rampart's SID>)`
  - **How the app starts it:** `%SystemRoot%\System32\schtasks.exe /run /tn "\Rampart\Rampart restore"`
- **`restore.ts apply`** (as SYSTEM). It changes nothing until step 4.
  1. Check `staged.json`, the dump and every file's name against its SHA-256, or refuse.
  2. Refuse a schema newer than this build's migrations.
  3. Stop only `Rampart`: Caddy keeps serving the offline page, and Postgres keeps running.
  4. As the admin, end the connections to `rampart`, drop any old `rampart_before_restore`, and rename `rampart` to `rampart_before_restore`.
  5. Create `rampart` (owner `rampart_owner`, template0, UTF8, locale C), revoke everything from PUBLIC, and grant CONNECT to `rampart_app` and `rampart_backup`.
  6. `pg_restore --no-owner --no-privileges --exit-on-error --single-transaction` as **`rampart_owner`, never the superuser**.
  7. Compare every table's count with `staged.json`, then run `migrate.js --app-role rampart_app` as the owner.
  8. Add the staged files that are missing (an existing file must hash-equal).
  9. Replace each staged key file, keeping the old one as `<name>.before-restore`. Each new file is made empty, locked to `NT SERVICE\Rampart` and Administrators, then written.
  10. Start `Rampart` and wait up to 120 s for its loopback health.

  - **Afterwards:** it writes `<dataDir>\restore\result.json` (`{ schema: 1, outcome: 'restored' | 'rolled-back' | 'refused', backupId, at, message }`) and deletes `staged\`.
  - **A failure after step 4:** drop the new `rampart`, rename the old one back, put the `.before-restore` key files back, start `Rampart`, and record `rolled-back` in plain words.

### Updates (N3 runs, N4 calls)
- **`installer/setup/update.ts`**, run as administrator by Setup with `--data-dir --app-dir`.
- **`<dataDir>\update\update.json`:** `{ schema: 1, from, to, startedAt, state: 'preparing' | 'prepared' | 'done' | 'rolled-back', previousDir, dbCopy, backup }`. Its versions cross: version N's `prepare` writes it, and version N+1's `finish` reads it.
- **`prepare --to <v>`** (the installed version's script):
  1. Refuse while `update.json` says an earlier update didn't end in `done` or `rolled-back`.
  2. Stop RampartCaddy, then Rampart.
  3. Run the installed `backup.js run --reason update`.
     - **Not set up (`not_set_up`):** go on, recording `backup: null`.
     - **Any other failure:** start what it stopped, remove `update.json`, and exit 1 with the engine's words.
  4. As the admin, end the connections, drop any old copy, and run `CREATE DATABASE rampart_before_update TEMPLATE rampart OWNER rampart_owner`.
  5. Copy `<dataDir>\config` to `update\config-before\`, then mirror `<app>` to `<previousDir>` (`Rampart-previous`, beside `<app>`).
  6. Stop RampartPostgres, and set the state to `prepared`.

  A failure at any step undoes what it did and exits 1 in plain words.
- **`finish`** (the new version's): drop `rampart_before_update`, set `done`, and write `<dataDir>\config\update-result.json` (`{ schema: 1, outcome: 'updated' | 'rolled-back', from, to, at, reason, backup }`). `Rampart-previous` is kept.
- **`recover`** (run from `<previousDir>`), for any state but `done`:
  1. Stop Caddy and Rampart.
  2. Mirror `<previousDir>` back to `<app>`. It never trusts Inno's own file rollback.
  3. Start Postgres.
  4. Drop `rampart`, rename the copy, put CONNECT back for the app and backup roles, and revoke everything from PUBLIC.
  5. Put `config\` back.
  6. Start Rampart and Caddy, and wait for health.
  7. Set `rolled-back`, and write the result with plain words.

  A rerun continues from where the last one stopped.
- **Setup.exe** (N4):
  - **`InitializeSetup`:** an unfinished `update.json` runs `recover` first; if that fails, Setup stops in its words.
  - **The installed version:** none is a first install, the same is Repair, and older is an update. An update needs `{app}\setup\update.ts`, or Setup stops with "too old to update this way". Newer refuses and changes nothing.
  - **`PrepareToInstall`:** an update runs `prepare`, and its failure is the returned message (Inno's exit 7, nothing changed).
  - **`SetUpRampart`:** runs the steps as today, plus `tasks.ts register` after `register`. On an update, `finish` comes last.
  - **On an update failure:** no `RestartStopped` or `UndoFirstInstall`. Setup marks the failure, shows the message and calls `Abort`, so it exits 5. `DeinitializeSetup` then runs `<previousDir>\node\node.exe <previousDir>\setup\update.ts recover`.
  - **Uninstall:**
    1. Remove the services, then run `tasks.ts unregister`, `firewall remove` and `untrust`.
    2. Remove `Rampart-previous`.
    3. Show "Also delete my data", unticked; silent, it is `/DELETEDATA=yes`. When ticked, run `data-folder.ts remove`, then delete the `DataDir` value.

    It says that backups in the backup place are not deleted.
  - **Test hook:** `/DTestFailAt=rampart` (after migrate) is CI's forced failure.

### Data folder and database changes (Q2)
- **New folders, protected as before:**
  - `backup\`: `NT SERVICE\Rampart` Modify
  - `restore\`: Rampart Modify
  - `update\`: Administrators and SYSTEM only
  - `key\setup\` gains SYSTEM: Read (for the restore task)
- **New password files** (made empty, locked, then written; an existing file is never changed):
  - `key\backup-database-password`: 48 `[A-Za-z0-9]`, Rampart read
  - `key\backup-password`: 32 Crockford base32 characters, Rampart read
- **`rampart_backup`:** LOGIN, INHERIT, CREATEDB, NOSUPERUSER, NOCREATEROLE, NOREPLICATION, NOBYPASSRLS, a member of `pg_read_all_data` only, with CONNECT on `rampart`.
  - `database.ts provision` makes or repairs it on every run, also for an existing database, through `db:provision --backup-role rampart_backup` (`RAMPART_DB_BACKUP_PASSWORD`).
  - `checkBackupRole(db)` names any other right.
  - `checkAppRole` is unchanged.
- **`data-folder.ts remove`:** deletes exactly the folder that holds a `config\install.json` naming it, and only when it equals the recorded `DataDir`. It refuses a drive root, `%SystemRoot%` or Program Files. A missing folder exits 0.
- **Setup's steps table, now:**

| File | Commands |
|---|---|
| `install-file.ts`, `ports.ts`, `vcredist.ts`, `https.ts`, `firewall.ts` | as before |
| `services.ts` | `configure --data-dir --app-dir` (renders the three service files, guards the Postgres port, prints `address`, `health`, `app-health`), `wait-running`, `wait-health` |
| `data-folder.ts` (Q2) | `acl`, `remove` |
| `database.ts` (Q2) | `init`, `provision` (now with the backup role and both new password files), `migrate` |
| `update.ts` (N3) | `prepare --to`, `recover`, `finish` |
| `restore.ts` (R1) | `apply` |
| `tasks.ts` (R1) | `register`, `unregister` (a missing task is fine) |

### Ops api
O1 writes the whole contract in `contract/ops.ts`. Wave 2 adds no new shape there; U2 changes only `WIZARD_STEPS`.
- **Seams (O1):** `ops/routes.ts` calls `registerBackupRoutes` (`ops/backup-routes.ts`, A3) and `registerRestoreRoutes` (`ops/restore-routes.ts`, A4). `route-matrix.ts` spreads `BACKUP_ROUTE_MATRIX` (`ops/backup-matrix.ts`) and `RESTORE_ROUTE_MATRIX` (`ops/restore-matrix.ts`). O1 creates all four empty.
  - **Runners for `buildApp` and the harness:** `deps.ops = { engine, restoreTask, updateFeed, scheduler: boolean }`. The harness gives fakes that record calls, with `scheduler: false`.
  - **Settings:** `settings.ts` exports `readOpsSetting` and `writeOpsSetting` (audited per key). `markWizardStep` takes any `WizardStepId`.
- **Wizard:** `WIZARD_STEP_IDS = ['account', 'two-step', 'helper', 'backup-place', 'recovery-sheet', 'trust']`, and the stored `done` and the answers use it. `WIZARD_STEPS` stays four until U2 sets it to `WIZARD_STEP_IDS`, so wave 1's wizard keeps working.
- **New `ops_settings` keys:**
  - `backupPlace` `{ kind: 'usb' | 'network' | 'folder', path, savedAt }`
  - `recoverySheet` `{ sheetId, confirmedAt, checkedAt, helperCopyAt }`
  - `updateCheck` `{ checkedAt, state, latest, url }`
  - `updateDismissed` `{ at, resultAt }`
- **Routes**, all inside the guard with matrix entries. Every guarded GET answers 200 in a local harness, with `available: false` when there's nothing to show.

| Route | Access | Owner | Answer |
|---|---|---|---|
| `GET /api/ops/backups` | admin | A3 | `{ available, place, placeReachable, running, lastBackup, lastGood, lastTest, backups: listBackups[] }` |
| `GET /api/ops/backups/places` | admin | A3 | `{ drives: { root, label, kind: 'usb' \| 'disk' \| 'network', freeBytes, totalBytes }[] }`, from one fixed PowerShell script using .NET `DriveInfo` (A2's probe rules) |
| `PUT /api/ops/backups/place` | admin | A3 | body `{ kind, path }`; checks, write test, save, audit, marks `backup-place` |
| `POST /api/ops/backups/run` | admin | A3 | 202 `{ running }`; 409 `backup_busy` or `backups_not_ready`; audit `ops.backup_started` |
| `GET /api/ops/recovery-sheet` | admin | A3 | `{ state: 'none' \| 'pending' \| 'active', activeSince, checkedAt, checkDue, checkPosition, helperCopyAt }`, never words |
| `POST /api/ops/recovery-sheet` | admin | A3 | 201 `{ sheetId, words[6], qr: { path, size }, confirm: [a, b] }`, `cache-control: no-store`; audit `ops.recovery_sheet_started` |
| `POST /api/ops/recovery-sheet/confirm` | admin | A3 | body `{ sheetId, words: { "<pos>": word } }` (exactly the two); 409 `recovery_sheet_not_pending` |
| `POST /api/ops/recovery-sheet/check` | admin | A3 | body `{ position, word }`; audit `ops.recovery_sheet_checked` |
| `POST /api/ops/recovery-sheet/helper-copy` | admin | A3 | records `helperCopyAt`; audit `ops.recovery_sheet_helper_copy` |
| `GET /api/ops/restore[?place=]` | admin | A4 | `{ available, place, backups }` |
| `POST /api/ops/restore` | admin | A4 | body `{ place?, file, unlock }`; 202 at `unlocked`; audit `ops.restore_started` |
| `GET /api/ops/restore/result` | public | A4 | `{ state: 'idle' \| 'staging' \| 'applying' \| 'restored' \| 'rolled-back' \| 'refused' \| 'failed', at, message }` |
| `GET /api/setup/restore[?place=]` | public | A4 | `{ available, drives, backups }`; only on an installed Rampart with no user, else 404 `restore_unavailable` |
| `POST /api/setup/restore` | public, `skipCsrf` | A4 | as the admin route, same window; both setup routes join `AUTH_LIMITED_ROUTES` |
| `POST /api/ops/updates/check` | admin | A4 | `{ state: 'up-to-date' \| 'available' \| 'offline' \| 'unavailable', installed, latest, url, checkedAt }`; audit `ops.update_checked` |
| `POST /api/ops/updates/dismiss` | admin | A4 | audit `ops.update_failure_dismissed` |

- **The place:** `X:\…` or `\\server\share\…`, at most 200 characters, with no `..`, no device name and no `\\?\` or `\\.\`.
  - **Refused (400 `backup_place_unusable`, `details.reason`):** `invalid`, `too_long`, `inside_rampart` (in the data folder), `same_disk` (on the data folder's drive letter), `not_found`, `not_writable`.
  - **The write test:** as the Rampart account, make the folder if its parent exists, write and fsync a `rampart-write-test-<hex>.tmp`, then delete it.
- **The Recovery Sheet:**
  - **Creating:** generates the words, writes `pending` (its key and checks), and picks two positions. A second create replaces the pending sheet, and no log line holds a word.
  - **Confirming:** the right two words make `pending` the active `sheet`, dropping the old one; update `recoverySheet`, mark the step done, audit `ops.recovery_sheet_confirmed` once, then run `relock`, then `run --reason daily` (the first daily backup; changed at the wave 2 check, since `manual` labels it "Made with Back up now" though nobody clicked). A wrong answer is 400 `recovery_words_wrong` with `details.positions`, and nothing changes.
  - **The yearly check:** due 365 days after `checkedAt`. `checkPosition` is random 1–6, chosen at each GET.
- **Restore** (A4):
  - **Staging:** `stage-restore` with the secret on stdin. The answer comes at `unlocked` (202), or as `restore_unlock_failed` (400), `restore_newer_version` (409), `backup_busy` (409) or `backup_not_found` (404).
  - **Handing over:** once staged, start the restore task. A task that won't start is 500 `restore_task_failed`, and `staged\` is removed.
  - **The result:** `GET /api/ops/restore/result` reads `restore\result.json` after the restart.
- **The schedule** (A3, installed mode only): every 15 min, and 60 s after start.
  - **In this order:** a pending re-lock; a backup when the last good one is 24 h old or more (or there is none), with at least 1 h after a failed attempt; a test when the last good test is 7 days old or more (or there is none) and a good backup exists.
  - **One run at a time.** It stops on close.
- **Check for updates (A4):** `UPDATE_FEED_URL` (contract, `null` now) is GitHub's `releases/latest` JSON.
  - **Its rules:** https only, 10 s, a body of at most 1 MiB, redirects not followed, User-Agent `Rampart`, nothing sent.
  - **Reading it:** the tag `^v?\d+(\.\d+){0,2}$`, compared with `install.json`'s `version`.
  - **No other outbound request anywhere.** A null URL is `unavailable`, "Rampart can't check for updates yet. Ask the person who helps you."
- **Status checks:** `STATUS_CHECKS = ['running', 'backup', 'backup-test', 'recovery-sheet', 'network', 'disk-encrypted', 'updates']`. The answer is still the first NO GO in that order. Outside installed mode the four new checks are `na`.

| Check | GO | NO GO (action) | — |
|---|---|---|---|
| `backup` | last good ≤ 48 h | not set up (`link` `/backups`); the last attempt failed with the last good older than 48 h or none (`steps` `backup-drive` for `place_unreachable` or `place_full`, else `link` `/backups`); last good > 48 h | the first backup is on its way |
| `backup-test` | the last good test ≤ 8 days | the last test failed, or the last good test > 8 days (`link` `/backups`) | no test yet |
| `recovery-sheet` | active, checked ≤ 365 days ago | none or pending (`link` `/backups/recovery-sheet`); check due (`link` `/backups/check`) | — |
| `updates` | the last check is up to date, and no undismissed failure | `rolled-back` newer than the last dismissal (`steps` `update-failed`); a newer version (`steps` `update-install`) | never checked |

- **Actions:** `{ kind: 'steps', steps, label }` or `{ kind: 'link', to: '/backups' | '/backups/recovery-sheet' | '/backups/check', label }`. `STEPS_IDS` adds `backup-drive`, `update-install` and `update-failed`.
- **New error codes:** `backup_place_unusable` 400, `backups_not_ready` 409, `backup_busy` 409, `backup_not_found` 404, `recovery_words_wrong` 400, `recovery_sheet_not_pending` 409, `restore_unlock_failed` 400, `restore_newer_version` 409, `restore_unavailable` 404, `restore_task_failed` 500.
- **New audit actions, with their labels:**
  - `ops.backup_place_changed`: "Backup place changed"
  - `ops.backup_started`: "Backup started"
  - `ops.recovery_sheet_started`: "Recovery Sheet made"
  - `ops.recovery_sheet_confirmed`: "Recovery Sheet confirmed"
  - `ops.recovery_sheet_checked`: "Recovery Sheet checked"
  - `ops.recovery_sheet_helper_copy`: "Helper's copy printed"
  - `ops.restore_started`: "Restore started"
  - `ops.update_checked`: "Checked for updates"
  - `ops.update_failure_dismissed`: "Update problem dismissed"

  A restore started before the first admin writes no event.
- **`HELPER_COPY_NOTE`** (contract): "Your helper can now open your backups. Name them in your SSP as someone with access to your backups."

### Screens
- **Wizard** (U2): "STEP 4 OF 6 · Where should Rampart save backups?"
  - **The choices:** each USB drive found (recommended), "A folder on another computer" (typed), or "Another place" (typed).
  - **A refusal** says what to do, in words per reason.
- **"STEP 5 OF 6 · Your Recovery Sheet":**
  - **The sheet:** the Look's design (an ink band "KEEP THIS SAFE", the 6 numbered words in Space Mono, the QR, and two sentences: "Anyone with these words can open your backups." and "Keep it where you keep important papers.").
  - **Then:** Print, then "Type word a" and "word b".
  - **Telling the shop:** "Print two copies: one for your safe. You can give the second to the person who helps you."
- **Backups** (`/backups`, admins, in the nav; U2):
  - **The page:** where backups go and Change; the last backup and test in words; the list; Back up now.
  - **Links:** "Make a new Recovery Sheet" (`/backups/recovery-sheet`, which warns that the old sheet will stop working, then prints and confirms) and "Check your Recovery Sheet" (`/backups/check`).
  - **Restore** (U4) is added in wave 3.
- **Restore** (U4):
  - **This computer's backups:** a confirm only.
  - **Another Rampart's backups:** the 6 words, with the backup password under "Details for your IT helper".
  - **New PC:** "Restore from a backup" on the Setup page leads to choose a drive or folder, then a backup, then the words.
  - **While it runs:** "Restoring… Rampart will be back in a few minutes", polling `/api/health`, then `/api/ops/restore/result`, then "Sign in".
- **Status** (U3): the new tiles and actions, and "Check for updates" (admins). A rolled-back update shows "OK, got it" (dismiss).
- **The backup warning** (U3): every signed-in user, on every page, sees a strip with the `backup` line and whom to tell (the helper's name, if any) while `backup` is NO GO. It asks once per page load, and a failed fetch shows nothing.
- **Plain words:** no new screen shows a `PLAIN_WORDS_BANNED` word outside "Details for your IT helper". The look is the installer sprint's L1 controls and tokens only.

### Conventions (everyone)
- **The installer sprint's conventions hold:**
  - never touch the human's install (3800–3809, 5432, `apps/api/data/`, `D:/Projects/Rampart-install/`, `rampart-install`), or a process you didn't start
  - on this machine, never register a service or task, add a firewall rule, trust a root, stop a service, or run a built Setup.exe
  - install tests only with `CI=true` and `RUNNER_OS=Windows`
- **New on this machine:** service control, `schtasks` and the engine call in `update.ts` and `restore.ts` are injectable, and the tests inject them.
- **Ports** (run `netsh interface ipv4 show excludedportrange protocol=tcp` first; waves don't overlap):

  | Wave 1 | App | PG | Wave 2 | App | PG | Wave 3 | App | PG |
  |---|---|---|---|---|---|---|---|---|
  | O1 | 3200–3209 | 5461 | E2 | 3250–3259 | 5465 | N4 | 3200–3209 | 5461 |
  | E1 | 3210–3219 | — | A3 | 3260–3269 | 5466 | U4 | 3210–3219 | 5471 |
  | Q2 | 3220–3229 | 5462 | A4 | 3270–3279 | 5467 | F1 | 3220–3229 | 5472 |
  | N3 | 3230–3239 | 5463 | U2 | 3280–3284 | 5468 | X3 | — | — |
  | R1 | 3240–3249 | 5464 | U3 | 3285–3289 | 5469 | | | |
  (Wave 3: U4 and F1 moved off 5462 and 5463, which the setup-data and setup-update tests always use.)

  e2e uses 3810–3813 when the defaults are reserved.
- **Scratch backup places:** a folder under your temp folder. In CI, the runner's `D:\rampart-backups` (the data folder is on C:).
- **CI before the wave PR:** only U2 (the wizard spec) and N4 may use throwaway draft PRs. Use `<slice-branch>-ci-base` at the wave's starting commit, never into `main` or a wave head. Close the PR and `git push origin --delete` both branches. U2's spec needs A3 and E2, so its real proof is the wave PR.
- **Carried over:**
  - the lockfile is unchanged, and `corepack pnpm` only
  - spawned tests get `{ timeout: 120_000 }`, and a 0xC0000409 file is rerun alone
  - `gitleaks:allow` on each fake credential's line
  - existing test names stay
  - no output line holds a password, a key, a slot key, a Recovery Sheet word or a URL with a password
  - a new audit action needs its label in `auditLabels.ts`

### Undo commands
- **Q2:** as a superuser on each install that ran it, run the commands below. Keep `key\backup-password`, because backups made with it still need it or the sheet.
  ```sql
  -- first drop each database it owns:
  SELECT datname FROM pg_database WHERE datname LIKE 'rampart_restore_test_%';
  REVOKE CONNECT ON DATABASE rampart FROM rampart_backup;
  DROP ROLE rampart_backup;
  ```
  Then delete `key\backup-database-password`, and run `icacls <dataDir>\key\setup /remove:g *S-1-5-18`.
- **R1 and N4:** `schtasks /delete /tn "\Rampart\Rampart restore" /f`.
  - **After a restore:** to go back, stop Rampart, then `ALTER DATABASE rampart RENAME TO rampart_restored; ALTER DATABASE rampart_before_restore RENAME TO rampart;` and put back each `.before-restore` key file.
- **N3:** `DROP DATABASE IF EXISTS rampart_before_update;`, then delete `Rampart-previous` and `<dataDir>\update\`.

## Per-slice detail

### O1: Ops contract for backups, restore and updates; the engine runner and route seams
- **Scope:** write the whole **Ops api** contract, the engine I/O shapes (`engineStateSchema`, the result line, `ENGINE_ERROR_CODES`, staged, update and restore results), the error codes, audit actions and labels, `WIZARD_STEP_IDS` (keep `WIZARD_STEPS` at four), `UPDATE_FEED_URL`, `HELPER_COPY_NOTE`. Write `runners.ts` (engine runner, restore task trigger, update feed) and the injection through `buildApp`, `ApiDeps` and the harness. Add the generic settings reader and writer. Add the four empty seams and their calls. No route behaviour.
- **Files owned:** `apps/api/src/contract/ops.ts`, `apps/api/src/contract/ops.test.ts`, `apps/api/src/contract/audit.ts`, `apps/api/src/contract/error.ts`, `apps/api/src/contract/contract.test.ts`, `apps/api/src/contract/schemas.test.ts`, `apps/api/src/ops/settings.ts`, `apps/api/src/ops/ops.test.ts`, `apps/api/src/ops/runners.ts` (new), `apps/api/src/ops/runners.test.ts` (new), `apps/api/src/ops/backup-routes.ts` (new), `apps/api/src/ops/restore-routes.ts` (new), `apps/api/src/ops/backup-matrix.ts` (new), `apps/api/src/ops/restore-matrix.ts` (new), `apps/api/src/ops/routes.ts`, `apps/api/src/security/route-matrix.ts`, `apps/api/src/app.ts`, `apps/api/src/routes/index.ts`, `apps/api/src/testing/harness.ts`, `apps/web/src/pages/settings/auditLabels.ts`, `apps/web/src/pages/settings/AuditLog.test.tsx`
- **Success criteria:**
  - `[test]` every new shape's example parses, and the key bad cases fail (a slot with N 2^21, a state with an unknown outcome, a link to another path) — apps/api/src/contract/ops.test.ts › the backup, restore and update shapes
  - `[test]` `STATUS_CHECKS`, `STEPS_IDS` and both action kinds are the contract's, in order, and `WIZARD_STEPS` is still four — apps/api/src/contract/ops.test.ts › the status checks and actions for backups and updates
  - `[test]` each new error code has its status, and each new action has its label on the Audit Log page — apps/web/src/pages/settings/AuditLog.test.tsx › every backup and update action has a label
  - `[test]` the engine runs by `process.execPath` with an argument array, no shell and the contract's env. The secret goes only to stdin, never to args or env. A second run is `busy`, and a timeout kills the child and answers `internal`. A non-JSON or schema-failing last line is `internal`, and progress lines reach `onLine` — apps/api/src/ops/runners.test.ts › the engine runs one command at a time with its secret on stdin
  - `[test]` the task trigger runs System32 `schtasks.exe /run /tn "\Rampart\Rampart restore"` by absolute path, and a non-zero exit is `restore_task_failed` — apps/api/src/ops/runners.test.ts › the restore task is started by its fixed name
  - `[test]` the feed does nothing until called. It refuses http and redirects, stops at 10 s and at 1 MiB, parses the tag, answers `offline` on a network failure, and `unavailable` when the URL is null — apps/api/src/ops/runners.test.ts › the update check reaches only its feed, only when asked
  - `[test]` a stored `backupPlace` or `recoverySheet` that fails its schema reads as unset, naming the key. `backup-place` and `recovery-sheet` can be marked done, and the wizard still finishes on its four steps — apps/api/src/ops/ops.test.ts › the backup settings read safely and the wizard keeps its four steps
- **Depends on:** —
- **One-way door:** the shapes of the new settings stored in a shop's database, and of the engine's state file and the update and restore result files on its disk, are ones every later Rampart must keep reading. No shop has them until a Setup.exe ships. Until then, undo: revert the slice's merge commit.
- **Model:** opus

### E1: Backup file format 1, the Recovery Sheet code, the backup password and the lock file
- **Scope:** everything in **Backup file, format 1** and **The Recovery Sheet code…**, as pure functions in `apps/api/ops/backup/`: write and read a backup from streams, `relock` with its journal, `listBackups`, `relockAll`, the words, the password, the word checks and the lock file. Download the EFF list, and record its URL, date, SHA-256 and licence. Add `ops/**/*.ts` to the api's tsconfig. No database, no CLI. Queue a PENDING for sprint cui-and-open: the wordlist's CC BY attribution goes in the notices.
- **Files owned:** `apps/api/tsconfig.json`, `apps/api/ops/backup/format.ts` (new), `apps/api/ops/backup/slots.ts` (new), `apps/api/ops/backup/stream.ts` (new), `apps/api/ops/backup/entries.ts` (new), `apps/api/ops/backup/relock.ts` (new), `apps/api/ops/backup/folder.ts` (new), `apps/api/ops/backup/sheet.ts` (new), `apps/api/ops/backup/lock-file.ts` (new), `apps/api/ops/backup/index.ts` (new), `apps/api/ops/backup/wordlist/eff-large.txt` (new), `apps/api/ops/backup/wordlist/SOURCES.md` (new), `apps/api/ops/backup/testing/make-sample.ts` (new), `apps/api/ops/backup/testing/format-1-sample.rampart` (new), `apps/api/ops/backup/testing/format-1-sample.json` (new), `apps/api/ops/backup/format.test.ts` (new), `apps/api/ops/backup/folder.test.ts` (new), `apps/api/ops/backup/sheet.test.ts` (new), `apps/api/ops/backup/lock-file.test.ts` (new)
- **Success criteria:**
  - `[test]` a written backup reads back every entry byte for byte, with the words and with the password — apps/api/ops/backup/format.test.ts › a backup opens with either unlock method
  - `[test]` a wrong secret is `unlock_failed` and yields no plaintext — apps/api/ops/backup/format.test.ts › a wrong secret opens nothing
  - `[test]` each of these is refused: a flipped byte in the fixed part, a slot, any chunk or a tag; a truncated file; a dropped final chunk; a trailing byte; two chunks swapped; an entry out of order — apps/api/ops/backup/format.test.ts › any change to a backup is refused
  - `[test]` L > 4080, a bad magic, `format` 2 (`newer_version`) and KDF settings out of bounds are refused before scrypt runs — apps/api/ops/backup/format.test.ts › the header is checked before any slow step
  - `[test]` the slot key matches a known scrypt vector at the recorded settings — apps/api/ops/backup/format.test.ts › the slot key comes from scrypt with the recorded settings
  - `[test]` re-locking changes only bytes 0–4095. The old sheet stops opening, the new one opens, the password still opens, and the payload's SHA-256 is unchanged — apps/api/ops/backup/format.test.ts › re-locking changes only the header
  - `[test]` a journal left after step 1 is applied on the next open, and a torn journal is deleted, leaving the old header — apps/api/ops/backup/format.test.ts › an interrupted re-lock is finished or undone, never half-done
  - `[test]` the committed sample opens with its words and with its password and gives its recorded entries — apps/api/ops/backup/format.test.ts › the format 1 sample still opens
  - `[test]` `relockAll` re-wraps 14 backups in under 5 s and skips current files. It leaves other installs' files and non-backups untouched. `listBackups` reads only headers and marks a damaged file — apps/api/ops/backup/folder.test.ts › re-locking a folder takes seconds and touches only this install's backups
  - `[test]` a code is 6 list words. Typed input ignores case, spaces, commas and numbering, and an unknown word names its position. The list has 7,776 unique words and the SHA-256 in SOURCES.md — apps/api/ops/backup/sheet.test.ts › the Recovery Sheet code is six words from the pinned list
  - `[test]` the right word at its position passes, and the same word at another position fails. Neither the lock file nor any output holds a word — apps/api/ops/backup/sheet.test.ts › one word can be checked without keeping the words
  - `[test]` the password is 32 Crockford characters in 8 groups, reads back with O→0, I and L→1, dashes and spaces, and its id is stable — apps/api/ops/backup/sheet.test.ts › the backup password reads back however it's typed
  - `[test]` the lock file is locked before it holds a key (Windows: only the account and Administrators), and replaced with the lock kept. A garbled file or `schema` 2 is `lock_unreadable` — apps/api/ops/backup/lock-file.test.ts › the lock file is locked before it holds a key
- **Depends on:** —
- **One-way door:** the backup file format and the `key\backup-lock.json` layout are what every later Rampart must read, for as long as a shop keeps a backup. No shop has one until a Setup.exe ships. Until then, undo: revert the slice's merge commit.
- **Model:** opus

### Q2: Setup's data steps: backup folders, the backup database role, the backup password, "delete my data"
- **Scope:** **Data folder and database changes**, and the relative-path guard in `data-folder.ts`'s `runTool`, matching M1's `run.ts`. The role's rules live in `roles.ts` (`ensureBackupRole`, `checkBackupRole`) and in `db:provision --backup-role`. Real tests run with `RAMPART_PACKAGE_DIR` on 5462, and your own account stands in for the service accounts.
- **Files owned:** `installer/setup/data-folder.ts`, `installer/setup/database.ts`, `tests/repo/setup-data.test.ts`, `apps/api/db/pg/roles.ts`, `apps/api/db/pg/roles.test.ts`, `apps/api/db/pg/roles.pg.test.ts`, `apps/api/db/provision.ts`, `apps/api/db/provision.pg.test.ts`
- **Success criteria:**
  - `[test]` `backup\`, `restore\` and `update\` get the contract's ACLs, and `key\setup\` gains SYSTEM read. A rerun gives the same SDDL and keeps files — tests/repo/setup-data.test.ts › the data folder gets exactly the contract's ACLs
  - `[test]` `runTool` refuses a relative program path before spawning — tests/repo/setup-data.test.ts › Setup's tools run only by absolute path
  - `[test]` `provision` makes `rampart_backup` with the contract's attributes and CONNECT, on a new database and on an existing one. A rerun changes nothing, and a deleted password file resets that role's password only — tests/repo/setup-data.test.ts › the backup role is made on new and existing databases
  - `[test]` the backup role reads every table and sequence, and can't insert, update, delete, alter, or disable a trigger. It can make, restore into and drop its own database. `checkBackupRole` names an added right — apps/api/db/pg/roles.pg.test.ts › the backup role reads everything and changes nothing
  - `[test]` `key\backup-password` is 32 Crockford characters, locked for Rampart and Administrators, and kept byte for byte by every later run — tests/repo/setup-data.test.ts › the backup password is made once and never changed
  - `[test]` `remove` deletes only the recorded data folder. It refuses a drive root, `%SystemRoot%`, Program Files, a mismatched `DataDir`, or a folder whose `install.json` names another; a missing one exits 0 — tests/repo/setup-data.test.ts › delete my data removes only Rampart's data folder
  - `[test]` no new password reaches an argument or output, and `db:provision --backup-role` prints names only — tests/repo/setup-data.test.ts › no password reaches an argument or an output
- **Depends on:** —
- **One-way door:** every install gets a new database login that can read all of Rampart's data and make its own scratch databases, its password file, and read access for Windows' SYSTEM account to the folder holding the database's admin passwords. Undo: revert the slice's merge commit, then on each install that ran it, run the Q2 commands under "Undo commands".
- **Model:** opus

### N3: Setup's update runner: prepare, recover, finish
- **Scope:** `installer/setup/update.ts` per **Updates**, with the Setup steps' rules: `node:` imports only, absolute tools, no shell, and the admin password only in `PGPASSWORD`. Service control, the engine call and health are injectable. Real tests use a scratch Postgres from `RAMPART_PACKAGE_DIR` on 5463, temp folders as `<app>` and `<previousDir>`, and a test-only migration for the schema-change case.
- **Files owned:** `installer/setup/update.ts` (new), `tests/repo/setup-update.test.ts` (new)
- **Success criteria:**
  - `[test]` `prepare` runs in the contract's order: the copy database exists, `config-before` and the previous folder match, Postgres is stopped last, and the state is `prepared` — tests/repo/setup-update.test.ts › prepare backs up, copies and stops in order
  - `[test]` `not_set_up` goes on with `backup: null`. `place_unreachable` (or any other failure) starts what it stopped, drops a copy it made, removes `update.json`, and exits 1 with the engine's words — tests/repo/setup-update.test.ts › an update never starts without its backup
  - `[test]` `prepare` refuses while `update.json` is `prepared` or `preparing` — tests/repo/setup-update.test.ts › an unfinished update must be recovered first
  - `[test]` after a real schema change, `recover` mirrors the previous folder back, restores the copy (the test table is gone, and the rows and audit head are as before), puts back `config\` and CONNECT, starts services, and writes `rolled-back`. A second run changes nothing — tests/repo/setup-update.test.ts › recover puts the previous version and its data back
  - `[test]` `finish` drops the copy, writes `updated`, and keeps the previous folder — tests/repo/setup-update.test.ts › finish records the update
  - `[test]` every tool runs by absolute path with no shell, and no password is in an argument or output — tests/repo/setup-update.test.ts › update steps keep Setup's rules
- **Depends on:** —
- **One-way door:** when an update fails, the runner replaces Rampart's database with the copy it made just before, so anything written in between is gone (the app is stopped then, so nothing is). After a good update it deletes that copy, and `update.json` is a file each version must read from the one before it. Undo: revert the slice's merge commit, then the N3 commands under "Undo commands".
- **Model:** opus

### R1: Setup's restore step and the restore task
- **Scope:** `installer/setup/restore.ts apply` and `installer/setup/tasks.ts`, per **The staged restore and the restore task**. Service control, the SID lookup and `schtasks` are injectable. Real tests run Postgres, `pg_restore` and `migrate.js` from `RAMPART_PACKAGE_DIR` on 5464, with a staged folder the test builds with `pg_dump`.
- **Files owned:** `installer/setup/restore.ts` (new), `installer/setup/tasks.ts` (new), `tests/repo/setup-restore.test.ts` (new), `tests/repo/setup-tasks.test.ts` (new)
- **Success criteria:**
  - `[test]` `apply` follows steps 1–10. Rows match, the old database is `rampart_before_restore`, new files are added and existing ones kept, the key files are swapped with `.before-restore` kept and locked to the Rampart account and Administrators, the result is `restored`, and `staged\` is gone — tests/repo/setup-restore.test.ts › apply swaps in the staged backup and keeps what it replaced
  - `[test]` a bad staged file, a missing dump or a newer schema is `refused`, and nothing changes — tests/repo/setup-restore.test.ts › apply refuses a staged restore it can't trust
  - `[test]` a failure at pg_restore, at the count check, or at health puts the database and keys back, starts Rampart, and records `rolled-back` in plain words — tests/repo/setup-restore.test.ts › a failed restore puts everything back
  - `[test]` a staged dump holding `COPY … TO PROGRAM` or `ALTER ROLE` fails as not permitted and rolls back — tests/repo/setup-restore.test.ts › the staged dump never runs as the superuser
  - `[test]` the task XML is UTF-16 with a BOM: SYSTEM, no trigger, the fixed action by absolute paths, 2 h, `IgnoreNew`, and the contract's SDDL with the Rampart SID. `register` runs System32 `schtasks /create /xml … /f`, and `unregister` of a missing task exits 0 — tests/repo/setup-tasks.test.ts › the restore task runs one fixed command as SYSTEM and only Rampart may start it
- **Depends on:** —
- **One-way door:** a restore replaces the shop's live database and key with a backup's, from a Windows task that runs as SYSTEM and that Rampart's own account may start. The data from before is kept as `rampart_before_restore` until the next restore. Undo: revert the slice's merge commit, then the R1 commands under "Undo commands".
- **Model:** opus

### E2: The backup engine's commands: back up, keep 14, test, stage a restore
- **Scope:** the CLI and commands in **The engine**, on E1's functions. Add the tsup entry, `assemble.ts`'s `BUNDLES`, and the package scripts `backup`. Export `describeDatabaseError` from `logger.ts`, and use it in the engine and in `auth/mfa/cli.ts` (replacing `asLogged`). Tests use your scratch Postgres on 5465, a backup role from Q2's `ensureBackupRole`, and a temp place.
- **Files owned:** `apps/api/ops/backup/cli.ts` (new), `apps/api/ops/backup/engine.ts` (new), `apps/api/ops/backup/run.ts` (new), `apps/api/ops/backup/retention.ts` (new), `apps/api/ops/backup/test-restore.ts` (new), `apps/api/ops/backup/stage.ts` (new), `apps/api/ops/backup/state.ts` (new), `apps/api/ops/backup/engine-lock.ts` (new), `apps/api/ops/backup/pg-tools.ts` (new), `apps/api/ops/backup/engine.pg.test.ts` (new), `apps/api/ops/backup/cli.test.ts` (new), `apps/api/tsup.config.ts`, `apps/api/package.json`, `installer/assemble.ts`, `tests/repo/installer-assemble.test.ts`, `apps/api/src/logger.ts`, `apps/api/src/logger.test.ts`, `apps/api/src/auth/mfa/cli.ts`
- **Success criteria:**
  - `[test]` `run` writes one verified file. The manifest's counts are the snapshot's even with writes during the dump, and it holds every referenced file and the key. The state's `lastGood` is set — apps/api/ops/backup/engine.pg.test.ts › a backup holds the database, every file and the key
  - `[test]` the file holds no row text, no file bytes and no key hex — apps/api/ops/backup/engine.pg.test.ts › nothing in a backup file reads without a secret
  - `[test]` each of these gives its code and plain words, leaves no file and records a failed `lastBackup`: no place, no sheet, a missing place, too little space, the database down — apps/api/ops/backup/engine.pg.test.ts › a backup that can't be made says why and leaves nothing behind
  - `[test]` a 15th good backup removes the oldest of this install's. Other installs' files, damaged files, other names and fresh `.partial` files stay; this install's `.partial` files older than 24 h go — apps/api/ops/backup/engine.pg.test.ts › 14 backups are kept and nothing else is touched
  - `[test]` `test` restores into a scratch database as the backup role, checks the counts, the audit chain and the files, and drops it on success and on failure. A stale scratch database is dropped first, and a manifest whose counts disagree fails — apps/api/ops/backup/engine.pg.test.ts › the weekly test restores into a scratch database and drops it
  - `[test]` `stage-restore` prints `unlocked` before decrypting and writes the staged layout. The words stage the sheet's lock file, and the password stages `backup-password`. A wrong secret or a newer schema writes nothing — apps/api/ops/backup/engine.pg.test.ts › stage-restore unpacks a backup for the restore step
  - `[test]` a second command is `busy`, a dead pid's lock is taken over, and a vanished parent stops a run and removes its `.partial` — apps/api/ops/backup/engine.pg.test.ts › one engine command at a time
  - `[test]` exit codes and the last JSON line follow the contract, and no output holds a word, the password, a slot key or a database password — apps/api/ops/backup/cli.test.ts › the engine speaks one JSON line and never a secret
  - `[test]` the build makes `backup.js` beside the four, and the folder holds it — tests/repo/installer-assemble.test.ts › tsup builds server, migrate, provision and reset-mfa
  - `[test]` `describeDatabaseError` gives the logger's fields, and `reset-mfa` prints by it — apps/api/src/logger.test.ts › describeDatabaseError gives the logged fields
- **Depends on:** O1, E1, Q2
- **One-way door:** every day Rampart deletes the oldest of its own backups beyond 14 in the shop's backup place, and deleted backups can't come back. Undo: revert the slice's merge commit.
- **Model:** opus

### A3: Ops api: where backups go, the Recovery Sheet, Back up now and the schedule
- **Scope:** fill `backup-routes.ts` and `backup-matrix.ts` with A3's routes, the place rules, the drive probe, the sheet flow (in-process with E1, the lock file under the running account), and the schedule. Re-locks and backups go through `deps.ops.engine`. Don't assume `WIZARD_STEPS`' length.
- **Files owned:** `apps/api/src/ops/backup-routes.ts`, `apps/api/src/ops/backup-matrix.ts`, `apps/api/src/ops/backups.ts` (new), `apps/api/src/ops/recovery-sheet.ts` (new), `apps/api/src/ops/scheduler.ts` (new), `apps/api/src/ops/places-probe.ts` (new), `apps/api/src/ops/backups.test.ts` (new), `apps/api/src/ops/recovery-sheet.test.ts` (new), `apps/api/src/ops/scheduler.test.ts` (new), `apps/api/src/ops/places-probe.test.ts` (new)
- **Success criteria:**
  - `[test]` every refusal reason is given on its path, and the write test leaves no file. An unwritable folder is `not_writable`. Saving is audited once per change and marks `backup-place` — apps/api/src/ops/backups.test.ts › where backups go is checked before it is saved
  - `[test]` the drive list is one fixed script by absolute path with no modules and 10 s, and empty off Windows — apps/api/src/ops/places-probe.test.ts › the drive list comes from one fixed script
  - `[test]` Back up now is 202, then `backup_busy` while running; `backups_not_ready` with no place or sheet; audited. `GET` is `available: false` outside installed mode — apps/api/src/ops/backups.test.ts › Back up now starts one backup
  - `[test]` create answers six words once with `no-store`. GET never shows them, a second create replaces the pending sheet, and no log line holds a word — apps/api/src/ops/recovery-sheet.test.ts › a new Recovery Sheet's words are shown once
  - `[test]` a wrong word names its positions and changes nothing. The right two activate the sheet, drop the old one, set `recoverySheet`, mark the step, audit once, then call `relock` and `run` in that order — apps/api/src/ops/recovery-sheet.test.ts › the sheet counts only once its words are typed back
  - `[test]` the check passes for the right word and refuses a wrong one, it is due 365 days after `checkedAt`, and the helper copy is recorded and audited — apps/api/src/ops/recovery-sheet.test.ts › the yearly check asks for one word
  - `[test]` with a fake clock, the schedule runs re-lock first, then a backup at 24 h (hourly after a failure), then a test at 7 days. It never runs two at once, never runs outside installed mode, and stops on close — apps/api/src/ops/scheduler.test.ts › backups run every day, the test every week, one at a time
- **Depends on:** O1, E1
- **One-way door:** none
- **Model:** opus

### A4: Ops api: the new status checks, restore, Check for updates
- **Scope:** the four new checks in `status.ts` (reading the state and result files and the settings) and the restore and update routes in `restore-routes.ts` and `restore-matrix.ts`. Add the two setup routes to `AUTH_LIMITED_ROUTES`. Every outbound request goes through `deps.ops.updateFeed`.
- **Files owned:** `apps/api/src/ops/status.ts`, `apps/api/src/ops/status.test.ts`, `apps/api/src/ops/restore-routes.ts`, `apps/api/src/ops/restore-matrix.ts`, `apps/api/src/ops/restore.ts` (new), `apps/api/src/ops/updates.ts` (new), `apps/api/src/ops/restore.test.ts` (new), `apps/api/src/ops/updates.test.ts` (new), `apps/api/src/security/rate-limit.ts`, `apps/api/src/security/rate-limit.test.ts`
- **Success criteria:**
  - `[test]` each row of the status table gives its state, line and action at its edges (48 h, 8 days, 365 days), and the answer is the first NO GO in the new order — apps/api/src/ops/status.test.ts › backups, the test, the Recovery Sheet and updates read as GO, NO GO or —
  - `[test]` a missing or unreadable state or result file reads as nothing yet, logged by name — apps/api/src/ops/status.test.ts › a missing or unreadable result file reads as nothing yet
  - `[test]` the existing four status tests still pass, with the new checks `na` outside installed mode — apps/api/src/ops/status.test.ts › only an installed Rampart on Windows checks the PC
  - `[test]` restore answers at `unlocked` with 202. It refuses with `restore_unlock_failed`, `restore_newer_version`, `backup_busy` and `backup_not_found`. Once staged it starts the task, and a task failure is 500 with `staged\` removed. Audited once — apps/api/src/ops/restore.test.ts › a restore unlocks, stages, then hands over to the restore task
  - `[test]` the setup routes work only on an installed Rampart with no user, are 404 `restore_unavailable` after setup, and need no CSRF. `/result` is public — apps/api/src/ops/restore.test.ts › before the first admin, anyone at the shop can restore, and only then
  - `[test]` the 11th setup-restore request in a minute is 429 — apps/api/src/security/rate-limit.test.ts › the setup restore routes are limited like setup
  - `[test]` check answers each state, stored and audited, and offline says everything else works. A harness run of every route makes no outbound request except the clicked check — apps/api/src/ops/updates.test.ts › Check for updates reaches out only when clicked
  - `[test]` a rolled-back result is NO GO until dismissed, then shows again for a newer failure — apps/api/src/ops/updates.test.ts › a failed update stays on the page until dismissed
- **Depends on:** O1
- **One-way door:** before the first admin account exists on an installed Rampart, anyone on the shop's network can list a backup folder and restore a backup they hold the words for: the same window the setup page already has. Undo: revert the slice's merge commit.
- **Model:** opus

### U2: Screens: the wizard's backup steps, the Recovery Sheet and the Backups page
- **Scope:** set `WIZARD_STEPS = WIZARD_STEP_IDS` and update the wizard tests that pin four steps. Build the two wizard steps, the Recovery Sheet (a printable component with the QR from `qr.path`, and print CSS showing only the sheet), `/backups`, `/backups/recovery-sheet` and `/backups/check`, and Backups in the nav for admins. Update the CI wizard spec: the place is `D:\rampart-backups`, and the words come from the page. Stub fetches in unit tests.
- **Files owned:** `apps/api/src/contract/ops.ts`, `apps/api/src/contract/ops.test.ts`, `apps/api/src/ops/ops.test.ts`, `apps/web/src/pages/wizard/WizardGate.tsx`, `apps/web/src/pages/wizard/wizard.test.tsx`, `apps/web/src/pages/wizard/BackupPlaceStep.tsx` (new), `apps/web/src/pages/wizard/RecoverySheetStep.tsx` (new), `apps/web/src/pages/backups/BackupsPage.tsx` (new), `apps/web/src/pages/backups/PlaceChooser.tsx` (new), `apps/web/src/pages/backups/RecoverySheet.tsx` (new), `apps/web/src/pages/backups/RecoverySheetPage.tsx` (new), `apps/web/src/pages/backups/CheckPage.tsx` (new), `apps/web/src/pages/backups/backups.module.css` (new), `apps/web/src/pages/backups/backups.test.tsx` (new), `apps/web/src/pages/backups/recovery-sheet.test.tsx` (new), `apps/web/src/shell/routes.tsx`, `apps/web/src/shell/Shell.test.tsx`, `e2e/look.spec.ts`, `tests/installed/wizard.spec.ts`
- **Success criteria:**
  - `[test]` the wizard has the six steps, and finishing needs both backup steps — apps/api/src/ops/ops.test.ts › the wizard finishes once, after its steps
  - `[test]` "STEP 4 OF 6" lists USB drives first and recommended, plus the typed choices. Each refusal reason reads in plain words, and Next saves — apps/web/src/pages/wizard/wizard.test.tsx › the backup place step offers the USB drive first and explains a refusal
  - `[test]` "STEP 5 OF 6" shows 6 numbered words, the QR and Print, then asks the two positions. A wrong word says which, and a reload makes a new sheet (the words are never fetched again) — apps/web/src/pages/wizard/wizard.test.tsx › the Recovery Sheet step prints, then asks two words back
  - `[test]` a reload resumes at the first step not done, across six steps — apps/web/src/pages/wizard/wizard.test.tsx › the wizard resumes at the first step not done
  - `[test]` the Backups page shows the place with Change, the last backup and test in words, the list, and Back up now (with its busy and not-ready words) — apps/web/src/pages/backups/backups.test.tsx › the Backups page shows where backups go, the last ones, and Back up now
  - `[test]` "Make a new Recovery Sheet" warns that the old sheet stops working, and replaces it only after the words are typed back. The check asks the api's position. The helper copy shows `HELPER_COPY_NOTE` — apps/web/src/pages/backups/recovery-sheet.test.tsx › a new Recovery Sheet replaces the old one only after its words are typed back
  - `[test]` no banned word on any of these screens outside IT details — apps/web/src/pages/backups/backups.test.tsx › the backup screens use no technical words
  - `[test]` the nav lists Backups for admins and not for contributors — apps/web/src/shell/Shell.test.tsx › the nav lists Backups for admins
  - `[test]` the Backups page and the Recovery Sheet hold the look — e2e/look.spec.ts › the backup pages hold the look
  - `[test]` (CI, wave PR) chromium walks all six steps to `/status` — tests/installed/wizard.spec.ts › the wizard runs in a browser with no certificate warning
  - `[manual]` the printed sheet fits one A4 and one Letter page, with the ink band, the Space Mono words, the QR and the two sentences — print preview from an installed run behind the local Caddy
  - `[manual]` the wizard steps and the Backups page match look B at 375 px and 1280 px — agent-browser at 375×812 and 1280×800
- **Depends on:** O1
- **One-way door:** none
- **Model:** opus

### U3: Screens: the new status tiles, the backup warning for everyone, Check for updates
- **Scope:** the status page's seven tiles, `link` actions, "Show me how" steps for `backup-drive`, `update-install` (download, check the SHA-256, run Setup) and `update-failed` (what happened, then ask the helper), Check for updates, dismiss, and the warning strip mounted in `Shell.tsx`.
- **Files owned:** `apps/web/src/pages/status/StatusPage.tsx`, `apps/web/src/pages/status/show-me-how.ts`, `apps/web/src/pages/status/status.module.css`, `apps/web/src/pages/status/status.test.tsx`, `apps/web/src/shell/Shell.tsx`, `apps/web/src/shell/BackupWarning.tsx` (new), `apps/web/src/shell/BackupWarning.module.css` (new), `apps/web/src/shell/backup-warning.test.tsx` (new)
- **Success criteria:**
  - `[test]` seven tiles in order, each in words. A `link` todo's button opens its page, and the new steps are numbered — apps/web/src/pages/status/status.test.tsx › the status page shows one answer, then every check in words
  - `[test]` Check for updates (admins only) words each state, with the version and link when one is available — apps/web/src/pages/status/status.test.tsx › Check for updates says what it found
  - `[test]` "OK, got it" dismisses a rolled-back update and refetches — apps/web/src/pages/status/status.test.tsx › a failed update can be dismissed
  - `[test]` no banned word in any new tile, step or message — apps/web/src/pages/status/status.test.tsx › no technical words on the main screens
  - `[test]` the strip shows for any signed-in user while `backup` is NO GO, naming the helper. It is hidden on GO or —, asks once per page load, and shows nothing when the fetch fails — apps/web/src/shell/backup-warning.test.tsx › everyone sees when backups are behind
  - `[manual]` the seven tiles and the strip match look B at 375 px (2 columns) and 1280 px (3) — agent-browser behind the local Caddy
- **Depends on:** O1
- **One-way door:** none
- **Model:** sonnet

### N4: Setup.exe: updates with rollback, the restore task, "delete my data"; CI proof end to end
- **Scope:** change `Rampart.iss` per **Updates** (Setup.exe) and **Data folder…**, in plain words with no banned word. In the package job, build version 1, version 2 and version 2 with `TestFailAt=rampart`, and run the new install tests. Keep each job under 60 min, and move the backup and update tests to a new windows job using the package artifact if needed. Keep `clean-windows`. If CI shows `NT SERVICE\Rampart` can't start the task, queue it BLOCKED and stop. The fallback is a Start-menu "Finish restoring Rampart" shortcut run as administrator. Use the throwaway-PR rule.
- **Files owned:** `installer/inno/Rampart.iss`, `installer/build-setup.ts`, `installer/README.md`, `tests/repo/installer-setup.test.ts`, `tests/repo/installer-update.test.ts` (new), `tests/repo/installer-backup.test.ts` (new), `.github/workflows/pod-ci.yml`, `tests/repo/ci-workflow.test.ts`
- **Success criteria:**
  - `[test]` the script follows the contract: version rules, `prepare` in `PrepareToInstall`, `finish` last, an update failure without Repair's undo, `recover` from `DeinitializeSetup` and first in `InitializeSetup`, `tasks.ts register` and `unregister`, the unticked delete box and `/DELETEDATA`, and no banned word — tests/repo/installer-setup.test.ts › the script installs by its steps and rolls back on failure
  - `[test]` (CI) version 2 over 1: an `update` backup appears in the place, version 2 serves the same rows, the copy database is gone, `Rampart-previous` holds version 1, and the result is `updated` — tests/repo/installer-update.test.ts › a newer Setup backs up, updates and keeps the previous version
  - `[test]` (CI) the fail-at version 2 over 1 exits 5 with "Rolling back changes.". Version 1 serves the same rows and audit head, `install.json` says version 1, and the Updates tile is NO GO saying Rampart went back — tests/repo/installer-update.test.ts › a failed update puts the previous version and its data back
  - `[test]` (CI) an `update.json` left `prepared` makes the next Setup recover before anything else — tests/repo/installer-update.test.ts › Setup finishes an interrupted update's rollback first
  - `[test]` (CI) version 1 over 2 exits non-zero and changes nothing — tests/repo/installer-setup.test.ts › another version refuses and changes nothing
  - `[test]` (CI) the wizard done through the api, with the place on D:, gives a first backup with no plaintext. A new sheet makes the old words fail and the new ones stage — tests/repo/installer-backup.test.ts › a backup is made, unreadable, and re-locked by a new sheet
  - `[test]` (CI) then uninstall with delete, which removes the data folder, `DataDir`, the task and `Rampart-previous` and keeps the place. Reinstall, then `/api/setup/restore` with the words. The task runs as SYSTEM, started by the Rampart account. Rows and file hashes match, `/api/audit/verify` is ok, and a TOTP sign-in works. Again with the backup password — tests/repo/installer-backup.test.ts › a backup restores onto a fresh install with only the Recovery Sheet or only the backup password
  - `[test]` (CI) the installed engine's `test` passes — tests/repo/installer-backup.test.ts › the restore test runs on the installed Rampart
  - `[test]` (CI) uninstall without the box keeps the data, and a reinstall finds it — tests/repo/installer-setup.test.ts › uninstall keeps the data and a reinstall finds it
  - `[test]` jobs, steps, timeouts, artifacts and pins follow the contract — tests/repo/ci-workflow.test.ts › package job builds, smoke-tests and trial-installs Setup.exe on windows
- **Depends on:** N3, R1, Q2, E2, A3, A4, U2
- **One-way door:** Setup now updates an installed Rampart in place (with the backup, copy and rollback above), registers a Windows task that runs as SYSTEM, and its uninstall can delete all of a shop's Rampart data when "Also delete my data" is ticked. Undo: revert the slice's merge commit, then remove the task with the command under "Undo commands" on any machine that ran it.
- **Model:** opus

### U4: Screens: restore on this computer and on a new one
- **Scope:** the restore flows in **Screens**: Restore on each backup in `BackupsPage.tsx`, and "Restore from a backup" after the Setup page's form. The Setup page sends no extra request, so its existing tests see the same page. Poll `/api/health`, then `/api/ops/restore/result`.
- **Files owned:** `apps/web/src/pages/restore/RestoreFlow.tsx` (new), `apps/web/src/pages/restore/WordsInput.tsx` (new), `apps/web/src/pages/restore/Restoring.tsx` (new), `apps/web/src/pages/restore/restore.module.css` (new), `apps/web/src/pages/restore/restore.test.tsx` (new), `apps/web/src/pages/backups/BackupsPage.tsx`, `apps/web/src/auth/SetupPage.tsx`, `e2e/look.spec.ts`
- **Success criteria:**
  - `[test]` this computer's backup asks only to confirm. Another's asks for the 6 words, with the password under IT details. A wrong word and a newer version each read in plain words, and Restoring waits through the restart and shows the result — apps/web/src/pages/restore/restore.test.tsx › restoring on this computer asks only what it needs
  - `[test]` from the Setup page: a drive or folder, then a backup, then the words, then Restoring, then "Sign in". `available: false` says restore needs an installed Rampart — apps/web/src/pages/restore/restore.test.tsx › a new computer can restore before anyone signs in
  - `[test]` no banned word outside IT details — apps/web/src/pages/restore/restore.test.tsx › the restore screens use no technical words
  - `[test]` the restore screens hold the look — e2e/look.spec.ts › the restore screens hold the look
  - `[manual]` both flows match look B at 375 px and 1280 px — agent-browser behind the local Caddy
- **Depends on:** U2, A4
- **One-way door:** none
- **Model:** sonnet

### F1: Fix-next screens: the database-down screen, the wizard gate, the Windows trust steps
- **Scope:** do the following.
  - Drop the gate's protocol condition: every admin asks `/api/ops/wizard`, and test fakes answer it. Test the 409 `wizard_incomplete` path.
  - Replace "Can't load your session…" with plain words. When `/api/health` says the database is down: Rampart can't reach its data, wait a minute, restart the computer Rampart is on if it lasts, and Get help. Otherwise, "Rampart isn't answering". Never "API".
  - Get help falls back to "Ask the person who set up Rampart" when it can't load.
  - The Windows trust steps name "Open File - Security Warning" (Run), then the certificate question (Yes), with SmartScreen's "More info, Run anyway" only if it appears.
- **Files owned:** `apps/web/src/pages/wizard/WizardGate.tsx`, `apps/web/src/pages/wizard/wizard.test.tsx`, `apps/web/src/pages/wizard/trust-steps.ts`, `apps/web/src/auth/Gate.tsx`, `apps/web/src/auth/auth.module.css`, `apps/web/src/help/GetHelp.tsx`, and these test files, whose fakes may need the wizard answer: `apps/web/src/auth/gate.test.tsx`, `apps/web/src/help/help.test.tsx`, `apps/web/src/pages/status/status.test.tsx`, `apps/web/src/shell/Shell.test.tsx`, `apps/web/src/pages/settings/AuditLog.test.tsx`, `apps/web/src/pages/settings/sign-in-notice-settings.test.tsx`, `apps/web/src/pages/settings/UsersPanel.test.tsx`, `apps/web/src/auth/sign-in-notice.test.tsx`, `apps/web/src/pages/evidence/upload.test.tsx`, `apps/web/src/pages/policies/list.test.tsx`, `apps/web/src/auth/change-password.test.tsx`, `apps/web/src/auth/mfa-challenge.test.tsx`, `apps/web/src/auth/mfa-enroll.test.tsx`, `apps/web/src/auth/recovery-codes.test.tsx`, `apps/web/src/auth/setup-password.test.tsx`, `apps/web/src/App.test.tsx`, `apps/web/src/pages/ssp/ssp.test.tsx`, `apps/web/src/pages/assessment/fields.test.tsx`, `apps/web/src/pages/dashboard/dashboard.test.tsx`, `apps/web/src/pages/policies/links.test.tsx`, `apps/web/src/pages/settings/AssessmentSettings.test.tsx`, `apps/web/src/pages/poam/form.test.tsx`, `apps/web/src/pages/poam/list.test.tsx`, `apps/web/src/pages/evidence/links.test.tsx`, `apps/web/src/pages/evidence/list.test.tsx`, `apps/web/src/pages/poam/closeout.test.tsx`, `apps/web/src/pages/assessment/whatif.test.tsx`, `apps/web/src/look/inspection.test.tsx`, `apps/web/src/pages/assessment/browse.test.tsx`, `apps/web/src/pages/assessment/editing.test.tsx`, `apps/web/src/auth/forms.test.tsx`, `apps/web/src/auth/lock-screen.test.tsx`
- **Success criteria:**
  - `[test]` the gate asks for any admin whatever the page's address; `required: false` gives the app — apps/web/src/auth/gate.test.tsx › an unfinished installed Rampart shows its admin the wizard
  - `[test]` no source file under `apps/web/src` reads `window.location.protocol` — apps/web/src/auth/gate.test.tsx › the wizard gate never looks at the page's address
  - `[test]` finishing early (409 `wizard_incomplete`) goes back to the step not done — apps/web/src/pages/wizard/wizard.test.tsx › finishing early goes back to the step not done
  - `[test]` with the database down, the screen says Rampart can't reach its data, what to do, with Get help and Retry. Another failure says Rampart isn't answering, with no "API" and no banned word — apps/web/src/auth/gate.test.tsx › a stopped database gets plain words and Get help
  - `[test]` Get help still says whom to ask when its request fails — apps/web/src/help/help.test.tsx › Get help still says who to ask when Rampart can't answer
  - `[test]` the Windows steps name both boxes and their answers — apps/web/src/pages/wizard/wizard.test.tsx › the trust step gives each kind of computer its download and steps
  - `[manual]` the database-down screen at 375 px and 1280 px — stop your scratch Postgres under a local installed run, and view it behind the local Caddy
- **Depends on:** U2, U3
- **One-way door:** none
- **Model:** sonnet

### X3: Docs: the brief, feature details, SECURITY.md
- **Scope:** bring the docs up to this sprint, citing only files and tests merged by wave 2, and describe N4's from this contract.
  - **The brief:** the Parts (the engine, the update and restore steps), the Smoke recipe (a local backup against a scratch Postgres into a temp place; never the human's data), and the Key URLs.
  - **New:** `backups.md` and `updates.md`.
  - **Updated:** `installed-mode.md`, `first-run-wizard.md` (six steps), `status-page.md`.
  - **SECURITY.md:** STRIDE rows "backups and the Recovery Sheet", "the restore task" and "updates". Known gaps gain the SYSTEM task, the backup role's create-database right, the pre-setup restore window, and network folders that need a password.
  - **Not here:** USER-GUIDE.md stays sprint cui-and-open's, and features.md is unchanged.
- **Files owned:** `pod-docs/codebase-structure.md`, `pod-docs/feature-details/installed-mode.md`, `pod-docs/feature-details/first-run-wizard.md`, `pod-docs/feature-details/status-page.md`, `pod-docs/feature-details/backups.md` (new), `pod-docs/feature-details/updates.md` (new), `SECURITY.md`, `tests/repo/security-md.test.ts`, `tests/repo/docs-installed.test.ts`, `README.md`
- **Success criteria:**
  - `[test]` the three new STRIDE rows cite, in each cell, a path that exists — tests/repo/security-md.test.ts › the backup-update sprint's rows cite what exists
  - `[test]` Known gaps names the four new gaps, with the earlier ones — tests/repo/security-md.test.ts › names every known gap
  - `[test]` the brief and the six feature docs cite only paths, `file › test` names and error codes that exist — tests/repo/docs-installed.test.ts › the backup and update docs cite only what exists
- **Depends on:** E2, A3, A4, U2, U3
- **One-way door:** none
- **Model:** sonnet

## Sprint summary

- **Synced with merge-target:** up to date. This plan's branch `self-hosted-foundation` is the merge-target; nothing merged into it from elsewhere during the sprint.
- **Slices shipped:**
  - **Wave 1:** O1, E1, Q2, N3 and R1. PR #98 (4861be4), merged at the human's word after the gate 6 hold for its one-way slices.
  - **Wave 2:** E2, A3, A4, U2 and U3. PR #100 (178f341), auto-merged under the decision of 2026-12-04, after a gate 3 halt.
  - **Wave 3:** N4, U4, F1 and X3. PR #102 (93645b4), auto-merged under the same decision.
- **Queue entries:** 32 for this sprint, with 15 resolved or acknowledged and 17 deferred, all in `pod-docs/handoff-queue.md`.
  - **For the human:**
    - a failed restore that can't put everything back (R1);
    - a damaged `key\backup-password` (Q2);
    - an update whose safety copy can't be deleted (N3);
    - the backup tile's NO GO after 48 h (A4);
    - the hourly retry of a failed weekly test (A3);
    - a missing stored file left out of a backup (E2);
    - backups waiting for a new sheet after a password-only restore (N4).
  - **For the sprint-planner:**
    - R1's power-loss and Task Scheduler history notes;
    - Q2's `key\setup` SYSTEM read;
    - N3's recover-from-previousDir note;
    - E1's third-party notices for cui-and-open, and its re-lock journal reader;
    - X3's docs written from the contract, to check against `Rampart.iss`;
    - U4's restore-screen choices;
    - F1's test fakes outside its list;
    - N4's notes.
- **Slice log** (all medium; one-way: O1, E1, Q2, N3, R1, E2, A4 and N4):
  - **O1:** opus · medium · one-way · test-first yes · runtime: the contract's schemas and stand-ins · BLOCKED once on four wave 2 files (the human chose stand-ins) · time lost: the block.
  - **E1:** opus · medium · one-way · test-first yes · runtime: format-1 sample written and read back, re-lock · gitleaks fingerprints needed (wave fix) · time lost: none.
  - **Q2:** opus · medium · one-way · test-first yes · runtime: Setup's data steps from the assembled folder · time lost: none.
  - **N3:** opus · medium · one-way · test-first yes · runtime: prepare, recover and finish against a scratch cluster · time lost: none.
  - **R1:** opus · medium · one-way · test-first yes · runtime: the restore step against a staged folder · staged.json shape settled with O1 · time lost: none.
  - **E2:** opus · medium · one-way · test-first yes · runtime: the bundled `backup.js` against Postgres 17 · NOTEs for N4 and X3 · time lost: none.
  - **A3:** opus · medium · test-first yes · runtime: place, sheet, Back up now through the api · time lost: none.
  - **A4:** opus · medium · one-way · test-first yes · runtime: the four status checks, restore and update routes · time lost: none.
  - **U2:** opus · medium · test-first yes · runtime: the wizard's six steps and Backups at 375 and 1280 px · time lost: CI rounds on the installed spec.
  - **U3:** sonnet · medium · test-first yes · runtime: the 7 tiles, the steps and the strip at 375 and 1280 px · time lost: none.
  - **N4:** opus · medium · one-way · test-first partly (the install-only checks first ran green on CI) · runtime: Setup.exe update, rollback, recover, uninstall with delete and restores through the SYSTEM task on CI (throwaway PR #101) · 6 NOTEs, 1 PENDING · time lost: none past the CI wait.
  - **U4:** sonnet · medium · test-first partly (red on the missing wiring; the look test was never red) · runtime: both restore flows against a fake api in agent-browser · 7 NOTEs · time lost: none.
  - **F1:** sonnet · medium · test-first yes for 5 of 6 (the Get help fallback was already green) · runtime: the database-down screen with a stopped scratch Postgres at 375 and 1280 px · 1 PENDING (fakes outside its list), 5 NOTEs · time lost: none.
  - **X3:** sonnet · medium · test-first yes · runtime: n/a (docs; break tests for a bad path, test name and code) · 7 NOTEs · time lost: none.
  - **Wave 1 fix:** the installed Status test found tiles by position and count; now by id, with 120 s cleanup hooks. Three CI rounds.
  - **Wave 2 fix:** six defects from the live check:
    - the Backups routes and nav;
    - the fake-api tests;
    - drives wired into setup restore;
    - the db passed to the status checks;
    - the first backup `daily`;
    - the engine suite fails on Windows CI without pg_dump 17.
    
    Then a gate 3 halt: the Windows trust watcher's posted click on "Open File - Security Warning" was lost. bc8649e presses again while a box stays open; the human picked "Harden the test".
  - **Wave 3 fix:** the Status Recovery Sheet tile follows the backup lock (f8d36e0), so a password-only restore reads "Backups are waiting for a new Recovery Sheet".
- **Agent context at hand-back:** wave 3, 776k (X3 213k, U4 193k, F1 141k, N4 229k). This is each agent's final context size, not tokens billed. N4 also used an earlier context window, by its estimate about 450k in all. Waves 1 and 2 were not recorded.
