# Sprint: CUI files and open source: encrypted CUI files, the move off Docker, licence and credit, notices, the public-snapshot audit, and the guides

_From plan: pod-docs/plans/self-hosted-foundation.md · Slug: cui-and-open · Status: archived · Generated: 2026-12-04_
<!-- autopilot-run: started=2026-12-04T19:02:46-08:00 sprints=1 waves=2 -->

## Status board

| Wave | Slice | Title | Branch | PR | Status | Confidence | Depends on |
|------|-------|-------|--------|----|--------|------------|------------|
| 1 | C1 | CUI files: the sealed store, the setting, migration 0003, evidence and diagrams | cui-and-open-c1 | #103 | merged | high | — |
| 1 | M1 | The move off Docker: `backup.js export`, packing by storage key, the runbook | cui-and-open-m1 | #103 | merged | medium | — |
| 1 | G1 | Licence and credit: LICENSE with the 7(b) term, DCO, trademark draft, footer and About | cui-and-open-g1 | #103 | merged | medium | — |
| 1 | H1 | The public-snapshot audit: history and files, the snapshot list and its guard test | cui-and-open-h1 | #103 | merged | high | — |
| 2 | W1 | Screens: the CUI files setting and files on CUI evidence | cui-and-open-screens | #104 | merged | high | C1 |
| 2 | N1 | Third-party notices: the file, and the app folder's licences | cui-and-open-n1 | #104 | merged | medium | G1 |
| 2 | X1 | Docs for the shop: USER-GUIDE.md, the install guide, the brief, feature details | cui-and-open-x1 | #104 | merged | medium | C1, M1, G1, H1 |
| 2 | X2 | Docs for the helper and the assessor: helper's guide, hardening guide, SSP and ESP texts, SECURITY.md | cui-and-open-x2 | #104 | merged | medium | C1, G1, H1 |

## Shared contract

Every earlier contract (backup-update, installer, shop-mode and before) still holds, except where this section changes it.

### Where things stand
- **Queue:** no pending `BLOCKED`. **Taken here:**
  - shop-mode C1's LGPL source for `libintl-9.dll` and `libiconv-2.dll`, and backup-update E1's EFF wordlist attribution: both go into the notices (N1).
  - X3's NOTE that `updates.md` and `installed-mode.md` were written from the contract: X1 checks them against `installer/inno/Rampart.iss`.
  - The 2026-11-29 entry on `docker-compose.install.yml` running as the superuser: the move (M1's runbook) puts the human on the native install's limited role. It resolves when the human has moved.
- **Not here:** every "someday" entry, R1's power-loss journal and Task Scheduler log, Q2's `key\setup` SYSTEM read, and the WMI grant for BitLocker.
- **Planner defaults (override anytime):**
  - Only an installed Rampart can turn CUI files on. After that the stored setting decides, in every mode.
  - "The stricter checklist" is `CUI_CHECKLIST`. It is shown when the option is turned on and while it stays on, and the hardening guide carries the same list. No new status check.
  - CUI files aren't deduplicated, because each one gets a random nonce. Turning the option off keeps existing CUI files readable.
  - The footer is on every signed-in Shell page. About is `/about`, linked from the footer and not in the nav.
  - The SPDX id is `AGPL-3.0-only`. DCO sign-off is a CONTRIBUTING rule, with no CI check.
  - The notices give the LGPL libraries' exact upstream source links and SHA-256. They write no offer text: how the source is offered is the publishing plan's job. Caddy's compiled-in Go modules are covered by a link to its release SBOM.
  - The public snapshot leaves out `pod-docs/` until the human decides.
  - The move runs through `export`, then the Setup page's restore with the 6 words. `export` refuses any missing or changed file, where a daily backup would skip it.
- **Human answers in use:** the Visual C++ runtime stays bundled, and is named in the notices. The rest are as in backup-update.

### CUI files (C1)
- **The setting:** `ops_settings` key `cuiFiles` = `{ on: boolean, changedAt: ISO, changedBy: <user id> }`. With no row it is off.
- **Routes**, inside the guard, in `ops/cui-routes.ts` with `ops/cui-matrix.ts` spread into `ROUTE_MATRIX`:

| Route | Access | Answer |
|---|---|---|
| `GET /api/ops/cui-files` | any signed-in user | `{ available, on, changedAt }`. `available` is `config.installed`. 200 in a local harness |
| `PUT /api/ops/cui-files` | admin, installed only (else 404 `cui_files_unavailable`) | body `{ on: true, understood: true }` or `{ on: false }`. Anything else is 400 `validation_failed`. Answers like the GET |

  - **Writing:** a change writes the row and the audit event `ops.cui_files_changed` ("CUI files setting changed", entity `ops_settings`, key `cuiFiles`, before and after) in one `writeTx`. A repeat of the current value is 200 and writes nothing.
- **Contract words** (`contract/ops.ts`, plain words, no `PLAIN_WORDS_BANNED` word; C1 may polish the wording, not the meaning):
  - `CUI_ASSET_NOTE`: "With this on, Rampart keeps CUI. Your assessment then counts this computer as a CUI Asset: all 110 requirements apply to it, to its backups and to the people who look after it. Tell your assessor before you turn it on."
  - `CUI_CHECKLIST`: BitLocker on for the drive Rampart keeps its data on. Microsoft Defender on, and files scanned before you add them, because Rampart's CUI files are locked and can't be scanned. Admin accounts on this computer only for the people who need them. Backup drives handled like CUI: labelled, and locked away when not in use. This computer listed in your SSP as a CUI Asset.
- **The sealed store** (`apps/api/storage/encrypted.ts`). It wraps any `FileStore`, so it works with the folder, the bucket and the memory store.
  - **Key:** `deriveKeys(master).cuiFile`, HKDF-SHA-256 with info `rampart cui-file v1`, by `secrets.ts`'s own HKDF rule.
  - **Stored bytes:** ASCII `RCUI`, the byte `1`, a 12-byte random nonce, the AES-256-GCM ciphertext, then the 16-byte tag. AAD is `rampart-cui-file-v1:` plus the plaintext SHA-256 in hex.
  - **`putSealed(store, key, plaintext)`:** answers `{ storageKey, sha256, size }`. `storageKey` is the stored bytes' SHA-256, `sha256` the plaintext's, and `size` the plaintext's length.
  - **`getSealed(store, key, storageKey, sha256)`:** reads the stored bytes hash-checked (`store.get(storageKey, storageKey)`), then opens them and checks the plaintext against `sha256`. A bad magic, a bad version, a failed tag or a wrong hash is `StorageError('integrity')`, which reaches the client as 500 `file_integrity_failed`. No log line holds plaintext.
- **Migration 0003** (`apps/api/db/pg/schema.ts`, generated with drizzle-kit): `evidence_version_kind_check` keeps its name and allows three row kinds:
  - **A file:** `contains_cui` false, the four file columns set, no reference. As today.
  - **A CUI file:** `contains_cui` true, `file_name`, `size >= 1`, a 64-hex `sha256` and `storage_key` set, both reference columns null.
  - **A reference:** `contains_cui` true, the file columns null, `reference_location` set. As today.
  - **A CUI file's columns:** `storage_key` names the sealed bytes, and `sha256` and `size` are the plaintext's, which users and the SSP see.
- **Evidence rules:**
  - **A file upload to a CUI item:**
    - with `cuiFiles.on`, it goes through `putSealed` (201, the same version answer as any file);
    - with it off, it is 409 `cui_file_refused` as today, with a message that also says an admin can turn CUI files on.
  - **A file upload to any other item:** stored plain, as today.
  - **Mapping rows to versions:** a row with `file_name` set is kind `file`, otherwise `reference`. References on CUI items work as before.
  - **Downloading a CUI file:** `GET /api/evidence/:id/versions/:version/file` goes through `getSealed` and adds `cache-control: no-store`.
- **Diagrams and the SSP:** a diagram link to a CUI item's file version resolves to its file name and SHA-256. It is never embeddable, and the store is never read for it (`isEmbeddable` and `checkDiagramImages` check the item's flag first).
- **New error code:** `cui_files_unavailable` 404.

### Backups pack by storage key; `export` (M1)
- **Packing by storage key:** `run`'s referenced files become `select storage_key from evidence_version where storage_key is not null union select storage_key from policy_version`. Entries, the manifest's `files`, `test` and `restore.ts` are unchanged, because each entry is named by, and hashed as, its own bytes. A sealed CUI file travels sealed, and the master key travels with it.
- **`export`:** `node <app>\app\api\dist\backup.js export --out <folder> [--pg-bin <dir>]`, or `corepack pnpm --filter @rampart/api backup export …` from source. It runs on the machine of a local-mode or hosted-mode Rampart, with no `--data-dir`.
  - **What it reads**, by the app's own rules: `DATABASE_URL` (`readDatabaseUrl`), the file store (`createFileStore`: the five `S3_` settings, or `STORAGE_PATH`) and the master key (`readSecretKey`). It reads; it never writes to any of them.
  - **How it reads:** one REPEATABLE READ, READ ONLY snapshot gives the table counts and runs `verifyAuditChain`, then `pg_dump -Fc --snapshot=<id>`.
  - **The password:** it reaches `pg_dump` only through its environment, never as an argument.
- **What `export` writes:** one format-1 backup in `<folder>`, made as `run` makes one: a new random `installId`, kind `manual`, `rampartVersion` set to the running build's version. It is written as `.partial` and renamed only after it has been verified.
  - **Its slots:** a sheet slot from 6 fresh words and a password slot from a fresh backup password.
  - **The unlock file:** `<backup file name>.unlock.txt` beside the backup holds the numbered words and the grouped password. It is made empty, locked to the running account and Administrators (K1's `key-acl.ts`), then written. It is never overwritten.
- **Its answer:**
  - **Success:** the last stdout line is `{ "ok": true, "command": "export", "result": { "file", "backupId", "bytes", "tables": { … }, "files": <n>, "audit": { "checked", "headHash" } } }`.
  - **Its refusals** (`ok: false`, exit 1, plain words, no `.partial` left behind):
    - `database_unreachable`;
    - `place_unreachable` or `place_full` for `<folder>`;
    - `not_found`, naming each missing or changed stored file by SHA-256 (it never skips one);
    - `internal`, for an audit chain Verify calls broken;
    - `newer_version`, for a schema newer than this build's migrations.
  - **What it never prints:** a word, the password, a key or a URL's password.

### The move runbook (M1, `docs/runbook-move-to-installer.md`)
The human runs it. No agent runs any of it. It uses placeholders set once at the top of the window: `$Install` (the folder holding the env file), `$Move` (an empty folder on a drive other than C:) and `$App` (Rampart's install folder). It never names the human's own paths or ports.
1. **Before:** check `netsh interface ipv4 show excludedportrange protocol=tcp` and free space. Note Settings › Audit log › Verify's count and newest hash.
2. **Cold copy:** stop the app, then `docker compose -p <prefix> stop`, as in the decision of 2026-11-29: both volumes are tarred with the pinned image, with the key, the env file and `SHA256SUMS.csv`. Then start Postgres and the bucket again, but not the app.
3. **Setup.exe:** take the plan branch's `Setup.exe` from CI's `package` artifact, check its SHA-256, and run it. Stop at the Setup page, without creating an admin.
4. **Export:** load the env file, then `& "$App\node\node.exe" "$App\app\api\dist\backup.js" export --out $Move --pg-bin "$App\pgsql\bin"`. Keep its last line.
5. **Access:** give `NT SERVICE\Rampart` read on `$Move` (`icacls … /grant "NT SERVICE\Rampart:(OI)(CI)RX"`).
6. **Restore:** on the Setup page, Restore from a backup, then `$Move`, then the backup, then the 6 words from the unlock file.
7. **Check:** sign in with the old account and two-step. Audit Verify is ok, with a count at least the one noted. Open some evidence and policy files. Then finish the wizard: helper, backup place, a **new** Recovery Sheet, trust.
8. **After:** delete the unlock file and remove the grant. Stop the Docker containers, never `down -v`. Keep the volumes and the cold copy until the human decides.

- **Going back:** uninstall Rampart, then `docker compose -p <prefix> up -d` and start the app as before. The data is as it was at step 4.
- **Never:** `docker volume rm`, `down -v`, a command that deletes the cold copy, or one that writes to the Docker database.

### Licence and credit (G1)
- **The contract file** `contract/about.ts` exports:
  - `AUTHOR_CREDIT = 'Created by Hao Phan'`
  - `LICENSE_SPDX = 'AGPL-3.0-only'`
  - `LICENSE_NAME = 'GNU Affero General Public License, version 3'`
- **`LICENSE`:** the verbatim text of `https://www.gnu.org/licenses/agpl-3.0.txt` (its SHA-256 and the date read are pinned in the test), then this section and nothing more:
  > Additional term under section 7(b): when you convey this program or a work based on it, you must preserve the author attribution "Created by Hao Phan", as plain text, in the Appropriate Legal Notices that its user interface displays. In this program those are the footer of every signed-in page and the About page.
- **Every `package.json`** (the root, `apps/*`, `packages/*`) gets `"license": "AGPL-3.0-only"` and nothing else. The lockfile doesn't change.
- **The footer** (`shell/Footer.tsx`), on every Shell page: `AUTHOR_CREDIT` as text, then an "About" link. It sends no request.
- **About** (`/about`, static): `PRODUCT_NAME`, `AUTHOR_CREDIT`, and that Rampart is free software under `LICENSE_NAME`. It says the full licence and the notices for the parts Rampart includes come with it: `LICENSE` and `THIRD-PARTY-NOTICES.md` in the source, and the `licenses` folder in an installed Rampart. No banned word.
- **`CONTRIBUTING.md`:**
  - **The DCO:** a "Sign off your commits" section with the Developer Certificate of Origin 1.1, verbatim from developercertificate.org (its SHA-256 pinned).
  - **The rule:** every commit to the public repository carries `Signed-off-by:` with the author's name and email (`git commit -s`), and contributions stay under `AGPL-3.0-only`.
- **`TRADEMARKS.md`:** first line `DRAFT, not in force.` It is a short Nextcloud-model policy in which "Rampart" is a placeholder name. It covers:
  - the uses that need no permission (naming it, unmodified copies);
  - what needs permission (a modified build under the name, the logo);
  - that forks rename.

  Nothing beyond the plan's draft.

### Third-party notices (N1)
- **`THIRD-PARTY-NOTICES.md`** (repo root, hand-written) covers each component in `installer/components.json`, with its licence id and where its text ships:
  - **Node.**
  - **Postgres,** with the zip's library table. Both LGPL DLLs are named with their upstream project, version, source URL and SHA-256.
  - **Caddy,** with its SBOM link. **WinSW.**
  - **The Visual C++ runtime,** with its terms' URL and that it is installed, not bundled into the app.
  - **The Inno Setup stub.**
  - **The EFF large wordlist,** with its CC BY 3.0 US attribution from `apps/api/ops/backup/wordlist/SOURCES.md`.
  - **The password blocklist's MIT source,** from `apps/api/src/auth/blocklist/SOURCES.md`.
- **`installer/notices.ts`,** called by `assemble.ts`, writes into the app folder:
  - `licenses\rampart\LICENSE`: the repo's `LICENSE`.
  - `licenses\THIRD-PARTY-NOTICES.txt`: the root file, then one line per npm package (`name@version`, licence, path of its licence file), in two groups:
    - every package in `app\api\node_modules`;
    - every package of `@rampart/web`'s production tree, whose code is inside `app\web\dist`. Their licence files are copied to `licenses\web\<name>@<version>\`.
  - **A package with neither a `license` field nor a licence file** stops `assemble` and is named.

### The public snapshot (H1; every slice follows it)
- **What it is:** `git ls-files` minus the exclusions in `scripts/public-snapshot.json` (`pod-docs/` among them, by default).
- **No included file may hold:**
  - a Windows user-profile path or a personal project path;
  - an email address other than `noreply`, `example.com`, `example.org` or `.invalid`;
  - a session URL or an AI-session trailer;
  - a PEM private key outside a test fixture;
  - an `.env`, database or key file.

  A file may be allowed one listed match, with its reason in the JSON.
- **New docs** use placeholders, never the human's paths, ports or names, except `AUTHOR_CREDIT`.

### Docs paths (X1, X2)
`docs/install-guide.md` (X1), `docs/helper-guide.md`, `docs/hardening-guide.md`, `docs/ssp-rampart.md` and `docs/esp-helper.md` (X2), plus M1's runbook. Docs may link these paths before they exist. Docs tests check cited code paths, test names and error codes, never doc-to-doc links.

### Conventions (everyone)
- **The installer sprint's conventions hold:**
  - never touch the human's install: Compose project `rampart-install`, `D:/Projects/Rampart-install/`, ports 3800–3809, `apps/api/data/`, Postgres on 5432;
  - never touch a process you didn't start;
  - on this machine, never register a service or task, add a firewall rule, trust a root, or run a built `Setup.exe`;
  - install tests only with `CI=true` on a Windows runner.
- **Ports** (run `netsh interface ipv4 show excludedportrange protocol=tcp` first; the fixed test ports 5462, 5463, 5464 and 5467, the scratch range 5441–5459 and the reserved 5041–5140 are off limits):

  | Wave 1 | App | PG | Wave 2 | App | PG |
  |---|---|---|---|---|---|
  | C1 | 3200–3209 | 5473 | W1 | 3230–3239 | 5476 |
  | M1 | 3210–3219 | 5474 | N1, X1, X2 | — | — |
  | G1 | 3220–3229 | 5475 | | | |
  | H1 | — | — | | | |

  e2e uses 3810–3813 when its defaults are reserved.
- **CI-only tests:** before pushing, grep `tests/installed/*`, `tests/repo/installer-*` and `tests/repo/setup-*` for whatever the slice changes. Run the `setup-*` and `installer-folder` files locally with `RAMPART_PACKAGE_DIR` set to the assembled folder, as a backslash Windows path. Any vitest hook that stops a Postgres cluster passes `120_000`. `engine.pg.test.ts` needs `pg_dump` 17 (`RAMPART_PG_BIN`, the EDB zip's `bin`).
- **Carried over:**
  - the lockfile is unchanged, and `corepack pnpm` only;
  - spawned tests get `{ timeout: 120_000 }`;
  - `gitleaks:allow` goes on each fake credential's line;
  - existing test names stay;
  - no output line holds a secret or a Recovery Sheet word;
  - a new audit action needs its label in `auditLabels.ts`.
- **The web:** a failed or unanswered `GET /api/ops/cui-files` reads as off and blocks nothing, so existing fakes keep working. No slice changes what the Shell asks on load.

### Undo commands
- **C1:** on each database that ran 0003, as a superuser, only while `SELECT count(*) FROM evidence_version WHERE contains_cui AND file_name IS NOT NULL;` answers 0:
  ```sql
  ALTER TABLE evidence_version DROP CONSTRAINT evidence_version_kind_check;
  ALTER TABLE evidence_version ADD CONSTRAINT evidence_version_kind_check CHECK (<the text in 0000_baseline.sql>);
  DELETE FROM drizzle.__drizzle_migrations WHERE id = (SELECT max(id) FROM drizzle.__drizzle_migrations);
  ```
  Then delete the `cuiFiles` row of `ops_settings`. When the count isn't 0, download those files first: the old code can't read them.

## Per-slice detail

### C1: CUI files: the sealed store, the setting, migration 0003, evidence and diagrams
- **Scope:** everything in **CUI files**: the sealed store, `cuiFile` in `deriveKeys`, migration 0003, the setting and its two routes, the words, the error code, the audit action and its label, the evidence upload and download rules, and the diagram resolution. Packing backups by storage key is M1's, and the screens are W1's.
- **Files owned:** `apps/api/storage/encrypted.ts` (new), `apps/api/storage/encrypted.test.ts` (new), `apps/api/storage/index.ts`, `apps/api/src/security/secrets.ts`, `apps/api/src/security/secrets.test.ts`, `apps/api/db/pg/schema.ts`, `apps/api/db/pg/migrations/0003_cui_files.sql` (new), `apps/api/db/pg/migrations/meta/0003_snapshot.json` (new), `apps/api/db/pg/migrations/meta/_journal.json`, `apps/api/db/pg/migrate.pg.test.ts`, `apps/api/db/pg/schema.test.ts`, `apps/api/src/evidence/repository.ts`, `apps/api/src/evidence/routes.ts`, `apps/api/src/evidence/cui-files.test.ts` (new), `apps/api/src/evidence/versions.test.ts`, `apps/api/src/evidence/download.test.ts`, `apps/api/src/contract/evidence.ts`, `apps/api/src/contract/ops.ts`, `apps/api/src/contract/ops.test.ts`, `apps/api/src/contract/audit.ts`, `apps/api/src/contract/error.ts`, `apps/api/src/contract/contract.test.ts`, `apps/api/src/contract/schemas.test.ts`, `apps/api/src/ops/cui-files.ts` (new), `apps/api/src/ops/cui-routes.ts` (new), `apps/api/src/ops/cui-matrix.ts` (new), `apps/api/src/ops/cui-files.test.ts` (new), `apps/api/src/ops/routes.ts`, `apps/api/src/security/route-matrix.ts`, `apps/api/src/security/route-matrix.test.ts`, `apps/api/src/ssp-data/diagrams/repository.ts`, `apps/api/src/ssp-data/diagrams/diagrams.test.ts`, `apps/web/src/pages/settings/auditLabels.ts`, `apps/web/src/pages/settings/AuditLog.test.tsx`
- **Success criteria:**
  - `[test]` sealed bytes round-trip; two puts of one plaintext give two storage keys; a flipped byte, a wrong master key, a bad magic or version, and a wrong `sha256` are each `integrity`; the stored bytes never contain the plaintext — apps/api/storage/encrypted.test.ts › a CUI file is sealed with the master key and read back hash-checked
  - `[test]` `cuiFile` differs from `mfaSecret` and `recoveryCode` and is stable for one master key — apps/api/src/security/secrets.test.ts › the CUI file key is its own
  - `[test]` after 0003 a CUI file row inserts, and a CUI row with both a file and a reference, or a file row without `storage_key`, is refused — apps/api/db/pg/migrate.pg.test.ts › 0003 lets a CUI item hold a file version
  - `[test]` with the option on, a CUI upload is 201. The store holds no plaintext, `storage_key` ≠ `sha256`, the download is byte-equal with `no-store`, and a repeat upload changes nothing — apps/api/src/evidence/cui-files.test.ts › with CUI files on, a CUI file is stored sealed and reads back whole
  - `[test]` off, a CUI upload is 409 `cui_file_refused`. After on then off, the old CUI file still downloads and a new one is refused. A non-CUI item is unchanged both ways — apps/api/src/evidence/cui-files.test.ts › with CUI files off, CUI items refuse files as today
  - `[test]` GET answers any signed-in user, with `available: false` outside installed. PUT outside installed is 404 `cui_files_unavailable`, from a contributor 403, and without `understood` 400. A repeat writes no event, and each change writes one with before and after — apps/api/src/ops/cui-files.test.ts › CUI files turn on only on an installed Rampart, by an admin who read the note
  - `[test]` the shapes parse, the error code has its status, and `CUI_ASSET_NOTE` and every `CUI_CHECKLIST` item hold no banned word — apps/api/src/contract/ops.test.ts › the CUI files setting and its words
  - `[test]` `ops.cui_files_changed` has its label — apps/web/src/pages/settings/AuditLog.test.tsx › every CUI files action has a label
  - `[test]` a diagram linked to a CUI file version lists its name and SHA-256, is not embeddable, and the store is never read for it — apps/api/src/ssp-data/diagrams/diagrams.test.ts › a diagram that is a CUI file is listed but never read or embedded
- **Depends on:** —
- **One-way door:** Every database this runs on starts allowing CUI evidence items to hold files. Any CUI file uploaded while the option is on is stored locked with that install's master key, which the old code can't read. Undo: revert the slice's merge commit, then run the C1 commands under "Undo commands" on each database that ran it, after downloading any CUI files.
- **Model:** opus

### M1: The move off Docker: `backup.js export`, packing by storage key, the runbook
- **Scope:**
  - **Packing:** `run` packs by `storage_key`.
  - **`export`:** the command and its file reader, which takes any `FileStore`.
  - **The runbook,** as in **The move runbook**, with its test.
  - **The schema count:** `engine.pg.test.ts`'s literal `applied` of 3 becomes the journal's count, so C1's 0003 doesn't break it.
  - **Proof:** scratch databases, temp folders and the CI RustFS only. Never run the runbook or point anything at the human's install.
- **Files owned:** `apps/api/ops/backup/run.ts`, `apps/api/ops/backup/export.ts` (new), `apps/api/ops/backup/cli.ts`, `apps/api/ops/backup/cli.test.ts`, `apps/api/ops/backup/engine.pg.test.ts`, `apps/api/ops/backup/export.pg.test.ts` (new), `apps/api/ops/backup/export-files.test.ts` (new), `docs/runbook-move-to-installer.md` (new), `tests/repo/runbook-move.test.ts` (new)
- **Success criteria:**
  - `[test]` a version whose `storage_key` ≠ `sha256` is packed under `storage_key`, and `test` passes on that backup — apps/api/ops/backup/engine.pg.test.ts › a backup packs each stored file by its storage key
  - `[test]` an export from a scratch local-mode install (rows, two folder-store files, a key) is staged back by `stage-restore` with its words and, separately, with its password. Table counts are equal, every file and the key are byte-equal, and `verifyAuditChain` is ok — apps/api/ops/backup/export.pg.test.ts › an export stages back with its words or its password, whole
  - `[test]` a missing file, a changed file, a broken chain, a newer schema, an unreachable database and an unwritable folder each refuse with their code, leaving no `.partial`; the source's counts, audit head and files are unchanged after every run — apps/api/ops/backup/export.pg.test.ts › an export refuses rather than leave anything out
  - `[test]` the unlock file holds the words and password and is locked to the running account and Administrators. No stdout or stderr line holds a word, the password, the URL's password or the key, and `pg_dump`'s arguments hold no password — apps/api/ops/backup/export.pg.test.ts › the unlock file is the only place the words are written
  - `[test]` (S3, ubuntu CI) files put in the bucket are read back hash-checked by the export's reader, and a changed object refuses — apps/api/ops/backup/export-files.test.ts › an export reads each file from the bucket, hash-checked
  - `[test]` `export` is a CLI command with its flags, and it needs no `--data-dir` — apps/api/ops/backup/cli.test.ts › export runs without a data folder
  - `[test]` the runbook's commands and flags exist. It never names `down -v`, `docker volume rm` or the human's paths, and it has a "Going back" section — tests/repo/runbook-move.test.ts › the move runbook names only what exists and keeps the Docker install
- **Depends on:** —
- **One-way door:** none. The code only reads the source. The move it describes is the human's own one-way door, run by them.
- **Model:** opus

### G1: Licence and credit: LICENSE with the 7(b) term, DCO, trademark draft, footer and About
- **Scope:** everything in **Licence and credit**. Write no legal text beyond the term, the DCO rule and the marked trademark draft. Leave a PENDING for the human: review the term, `-only` and the trademark draft before publishing.
- **Files owned:** `LICENSE` (new), `TRADEMARKS.md` (new), `CONTRIBUTING.md`, `package.json`, `apps/api/package.json`, `apps/web/package.json`, `packages/catalog/package.json`, `packages/rules/package.json`, `apps/api/src/contract/about.ts` (new), `apps/api/src/contract/index.ts`, `apps/web/src/shell/Footer.tsx` (new), `apps/web/src/shell/Footer.module.css` (new), `apps/web/src/shell/Shell.tsx`, `apps/web/src/shell/Shell.test.tsx`, `apps/web/src/pages/about/AboutPage.tsx` (new), `apps/web/src/pages/about/about.module.css` (new), `apps/web/src/pages/about/about.test.tsx` (new), `apps/web/src/App.tsx`, `apps/web/src/App.test.tsx`, `e2e/look.spec.ts`, `tests/repo/licence.test.ts` (new)
- **Success criteria:**
  - `[test]` LICENSE is the pinned AGPL-3.0 text followed by exactly the 7(b) section, which names `AUTHOR_CREDIT` — tests/repo/licence.test.ts › LICENSE is the AGPL-3.0 text with the 7(b) credit term
  - `[test]` every `package.json` says `AGPL-3.0-only` — tests/repo/licence.test.ts › every package names the licence
  - `[test]` CONTRIBUTING holds the pinned DCO 1.1 and requires `Signed-off-by:` — tests/repo/licence.test.ts › CONTRIBUTING requires the DCO sign-off
  - `[test]` TRADEMARKS.md opens with the draft line — tests/repo/licence.test.ts › the trademark policy is a marked draft
  - `[test]` every Shell page shows `AUTHOR_CREDIT` as text with an About link, and the Shell makes no new request — apps/web/src/shell/Shell.test.tsx › every page carries the credit
  - `[test]` About shows the product, the credit, the licence name and where the licence and notices are, with no banned word — apps/web/src/pages/about/about.test.tsx › About names the author, the licence and where the notices are
  - `[test]` the footer and About hold the look — e2e/look.spec.ts › the footer and About hold the look
  - `[manual]` the footer and About at 375 px and 1280 px — agent-browser on a local production-path run
- **Depends on:** —
- **One-way door:** none
- **Model:** opus

### H1: The public-snapshot audit: history and files, the snapshot list and its guard test
- **Scope:**
  - **History:** cite the CI `secrets` job (gitleaks over the full history), and list deleted key, env, database and pem files (`git log --all --diff-filter=D`).
  - **The current files,** by **The public snapshot**'s rules.
  - **Each finding gets one resolution:** fixed (only in files no other wave-1 slice owns, each named in the report), excluded, allowed with a reason, or left for the human.
  - **The report recommends** whether `pod-docs/` goes public, naming the tests that read it.
  - **Not here:** publishing anything.
- **Files owned:** `docs/public-release-audit.md` (new), `scripts/public-snapshot.ts` (new), `scripts/public-snapshot.json` (new), `tests/repo/public-snapshot.test.ts` (new), and the finding-holding files named in the report under the rule above
- **Success criteria:**
  - `[test]` the snapshot is `git ls-files` minus the exclusions, and no included file holds a forbidden pattern beyond its listed allowance — tests/repo/public-snapshot.test.ts › the public snapshot holds no private data
  - `[test]` no key, env, database or pem file is included outside test fixtures — tests/repo/public-snapshot.test.ts › no secret file goes public
  - `[test]` every finding in the report's table has one of the four resolutions — tests/repo/public-snapshot.test.ts › every audit finding has a resolution
- **Depends on:** —
- **One-way door:** none
- **Model:** opus

### W1: Screens: the CUI files setting and files on CUI evidence
- **Scope:**
  - **Settings › CUI files** (admins):
    - **Off:** says so and offers "Turn on".
    - **Turning on:** shows `CUI_ASSET_NOTE`, then `CUI_CHECKLIST`, then a tick "I understand", then "Turn on CUI files".
    - **On:** shows the checklist and "Turn off", which says that files already kept stay readable.
    - **`available: false`:** says it works only on an installed Rampart.
    - **A failed load:** says what to do, with Retry.
  - **Evidence:**
    - a CUI item offers "Add file" while the option is on, and references as today;
    - a 409 reads in plain words;
    - a CUI file version downloads like any file.
  - **The look:** the installer sprint's L1 tokens and controls only.
- **Files owned:** `apps/web/src/pages/settings/CuiFilesPanel.tsx` (new), `apps/web/src/pages/settings/CuiFilesPanel.module.css` (new), `apps/web/src/pages/settings/cui-files.test.tsx` (new), `apps/web/src/pages/settings/SettingsPage.tsx`, `apps/web/src/pages/evidence/EvidenceItem.tsx`, `apps/web/src/pages/evidence/EvidenceForm.tsx`, `apps/web/src/pages/evidence/EvidencePage.tsx`, `apps/web/src/pages/evidence/useEvidence.ts`, `apps/web/src/pages/evidence/cui-upload.test.tsx` (new), and these tests, whose fakes may need the new answer: `apps/web/src/pages/evidence/upload.test.tsx`, `apps/web/src/pages/evidence/list.test.tsx`, `apps/web/src/pages/evidence/links.test.tsx`, `apps/web/src/pages/settings/AssessmentSettings.test.tsx`, `apps/web/src/pages/settings/sign-in-notice-settings.test.tsx`, `apps/web/src/pages/settings/UsersPanel.test.tsx`, `apps/web/src/pages/settings/AuditLog.test.tsx`, `apps/web/src/App.test.tsx`
- **Success criteria:**
  - `[test]` an admin sees the note and checklist, can't turn it on without the tick, and sends `{on:true, understood:true}`. On shows the checklist and Turn off. `available: false` and a failed load each read in plain words, and a contributor sees no panel — apps/web/src/pages/settings/cui-files.test.tsx › an admin turns CUI files on only after reading what it means
  - `[test]` the panel holds no banned word — apps/web/src/pages/settings/cui-files.test.tsx › the CUI files panel uses plain words
  - `[test]` a CUI item offers Add file only while the option is on. A failed setting read means off, a 409 reads in plain words, and a CUI file version downloads — apps/web/src/pages/evidence/cui-upload.test.tsx › a CUI item takes files only when they are turned on
  - `[manual]` the panel and a CUI item at 375 px and 1280 px — an installed-mode run from source behind the local Caddy (Smoke recipe)
- **Depends on:** C1
- **One-way door:** none
- **Model:** sonnet

### N1: Third-party notices: the file, and the app folder's licences
- **Scope:** everything in **Third-party notices**. Read the two LGPL DLLs' versions from their version resources in the cached zip, and point `installer/COMPONENTS.md`'s LGPL paragraph at the notices.
- **Files owned:** `THIRD-PARTY-NOTICES.md` (new), `installer/notices.ts` (new), `installer/assemble.ts`, `installer/COMPONENTS.md`, `installer/README.md`, `tests/repo/third-party-notices.test.ts` (new), `tests/repo/installer-assemble.test.ts`, `tests/repo/installer-folder.test.ts`
- **Success criteria:**
  - `[test]` the notices name every `components.json` component with its licence, both LGPL DLLs with version, source URL and SHA-256, and the wordlist's attribution and the blocklist's source, each equal to its `SOURCES.md` — tests/repo/third-party-notices.test.ts › the notices name every bundled part and its licence
  - `[test]` on a fake tree, assemble writes `licenses/rampart/LICENSE` equal to `LICENSE`, and the notices list every api and web package with a copied licence. A package with no licence stops it, named — tests/repo/installer-assemble.test.ts › the app folder carries Rampart's licence and every notice
  - `[test]` (CI, package job) the real folder's notices cover every package in `app\api\node_modules` — tests/repo/installer-folder.test.ts › the app folder's notices cover every package it holds
- **Depends on:** G1
- **One-way door:** none
- **Model:** sonnet

### X1: Docs for the shop: USER-GUIDE.md, the install guide, the brief, feature details
- **Scope:**
  - **`USER-GUIDE.md`,** rewritten in plain words for an installed Rampart: Setup, the wizard, the Status page, backups and restore, updates, CUI files, About. The IT appendix becomes Repair, uninstall and Details for your IT helper. Keep what `runbook.test.ts` pins, or move it with its test.
  - **`docs/install-guide.md`,** short: what to download, checking the SHA-256, SmartScreen's warning, Setup, the wizard.
  - **The brief** (Parts, the Smoke recipe's CUI and export lines, Key URLs), plus `cui-files.md` (new), `evidence.md` and `backups.md`.
  - **Checks against `Rampart.iss`:** `updates.md` and `installed-mode.md`.
  - **README:** the licence and the guides.
  - **Not here:** `features.md`.
- **Files owned:** `USER-GUIDE.md`, `docs/install-guide.md` (new), `README.md`, `pod-docs/codebase-structure.md`, `pod-docs/feature-details/cui-files.md` (new), `pod-docs/feature-details/evidence.md`, `pod-docs/feature-details/backups.md`, `pod-docs/feature-details/updates.md`, `pod-docs/feature-details/installed-mode.md`, `tests/repo/runbook.test.ts`, `tests/repo/docs-installed.test.ts`, `tests/repo/docs-guides.test.ts` (new)
- **Success criteria:**
  - `[test]` the user guide and install guide hold no banned word outside sections for the IT helper, and cite only routes, paths and error codes that exist — tests/repo/docs-guides.test.ts › the shop's guides use plain words and cite what exists
  - `[test]` the install guide shows the SmartScreen warning and how to check the SHA-256 — tests/repo/docs-guides.test.ts › the install guide prepares for the unsigned Setup
  - `[test]` the brief and the five feature docs cite only paths, `file › test` names and codes that exist — tests/repo/docs-installed.test.ts › the cui-and-open docs cite only what exists
- **Depends on:** C1, M1, G1, H1
- **One-way door:** none
- **Model:** sonnet

### X2: Docs for the helper and the assessor: helper's guide, hardening guide, SSP and ESP texts, SECURITY.md
- **Scope:**
  - **`docs/helper-guide.md`:** setting a shop up, and the trusted-helper copy of the sheet.
  - **`docs/hardening-guide.md`,** for Rampart inside the shop's CMMC scope: BitLocker, Defender (sealed files can't be scanned), admin accounts, backup media, the full `CUI_CHECKLIST`. It says to treat the whole install as sensitive and ask the C3PAO.
  - **`docs/ssp-rampart.md`:** paste-ready SSP text for Rampart as an asset, a Security Protection Asset by default and a CUI Asset with CUI files on.
  - **`docs/esp-helper.md`:** the helper's service description (guidance over a screen share the shop controls) and a responsibility matrix with one row per 800-171 family.
  - **SECURITY.md:** a STRIDE row "CUI files". Known gaps add that sealed files can't be scanned and that the master key sits on the same PC.
- **Files owned:** `docs/helper-guide.md` (new), `docs/hardening-guide.md` (new), `docs/ssp-rampart.md` (new), `docs/esp-helper.md` (new), `SECURITY.md`, `tests/repo/security-md.test.ts`, `tests/repo/docs-hardening.test.ts` (new)
- **Success criteria:**
  - `[test]` the hardening guide holds every `CUI_CHECKLIST` item and the scanning sentence; the SSP text names both asset categories by `ASSET_CATEGORY_LABELS` — tests/repo/docs-hardening.test.ts › the hardening guide and SSP text cover the checklist and both categories
  - `[test]` the ESP matrix has one row per catalog family, each with a party from `RESPONSIBILITY_PARTIES` — tests/repo/docs-hardening.test.ts › the ESP matrix has a row per family with a known party
  - `[test]` the CUI files row cites existing paths, and Known gaps names the two new gaps with the earlier ones — tests/repo/security-md.test.ts › the cui-and-open rows cite what exists
- **Depends on:** C1, G1, H1
- **One-way door:** none
- **Model:** sonnet

## Sprint summary

- **Synced with merge-target:** up to date. This plan's branch `self-hosted-foundation` is the merge-target, and nothing merged into it from elsewhere during the sprint.
- **Slices shipped:**
  - **Wave 1:** C1, M1, G1 and H1. PR #103 (b44b563), auto-merged under the decision of 2026-12-04 (C1 one-way). All 10 checks passed on the first push.
  - **Wave 2:** W1, N1, X1 and X2. PR #104 (e1f5113), auto-merged.
- **Queue entries:** 14 for this sprint, all in `pod-docs/handoff-queue.md`. Two notes were settled by wave fixes: M1's duplicated `buildMigrations`, and X1's allowances for files not yet landed.
  - **For the human, before publishing:**
    - the planner's four questions and its shop-facing defaults;
    - H1's history audit: gitleaks has never scanned the full history, never push this history publicly, and `pod-docs/` stays out;
    - G1's licence review: the 7(b) term, AGPL-3.0-only, and the draft trademark policy;
    - X2's FIPS wording and the helper's sheet copy when CUI files are on;
    - N1's two LGPL source hashes, and the stray `D:\tmp_n1_install.log`.
  - **For the sprint-planner:**
    - C1's hand-offs (the untested race between the pre-check and the transaction; CUI files on S3);
    - H1's guard rules;
    - G1's footer position;
    - M1's `export` outside `ENGINE_COMMANDS`, and its runbook placeholders;
    - W1's notes;
    - N1's `setup-https` port defaults;
    - X1's Docker appendix.
- **Slice log** (one-way: C1):
  - **C1:** opus · high · one-way · test-first yes · runtime: installed mode from the built dist with a restart; the data folder checked for plaintext · time lost: none.
  - **M1:** opus · medium · test-first yes (one red was a ZodError) · runtime: the runbook's own PowerShell blocks on a scratch Docker install; export staged back with words and password · not checked: the icacls grant, Setup.exe, the browser restore · time lost: none.
  - **G1:** opus · medium · test-first yes · runtime: footer and About on the production path at 375 and 1280 px · PENDING: the credit on the gate's frame (wave fix) · time lost: none.
  - **H1:** opus · high · test-first yes · runtime: the guard on the real snapshot, a planted address caught without printing it · time lost: none.
  - **W1:** sonnet · high · test-first yes · runtime: installed mode from source behind Caddy; a real upload sealed on disk and downloaded, at 375 and 1280 px · time lost: none.
  - **N1:** sonnet · medium · test-first yes · runtime: `installer-folder` on a real assembled folder (4 of 4, 0 skipped) · time lost: none.
  - **X1:** sonnet · medium · test-first yes · runtime: n/a (docs; red against planted bad citations) · time lost: none.
  - **X2:** sonnet · medium · test-first yes · runtime: n/a (docs) · time lost: none.
  - **Wave 1 fix:**
    - the gate's own frame carries the credit too (be5169b), so the 7(b) term holds on the wizard, the lock, two-step setup and sign-in;
    - one `buildMigrations` for restore and export (9bdc7f3).
  - **Wave 2 fix:**
    - X1's citation tests check every file now that all of them exist (8a03b4c);
    - with CUI files off, a CUI item "takes no new file" rather than "holds no file", because it may hold one kept from before (7337db8). The live check found it.
- **Agent tokens (each agent's own estimate):** C1 about 322k, M1 450k, G1 211k, H1 216k, W1 330k, N1 150k, X1 330k and X2 170k.
