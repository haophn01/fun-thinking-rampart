# CUI files

## What it is

An option that lets an evidence item flagged "contains CUI" hold the file itself, not only a note of where the file lives. It is **off by default**, it can be turned on only on a Rampart installed by Setup, and only by an admin who has read what it means. While it is on, a CUI file is stored sealed (locked) with a key kept on the same computer.

In the shop's words: "You can keep CUI files in Rampart if you turn this on. They are locked on this computer. Your assessor then counts this computer as a CUI Asset, so tell them first." The shop owner reads it in `USER-GUIDE.md` (Part 6, "CUI files"); an admin turns it on at Settings › CUI files.

Sprint cui-and-open built it: the sealed store, the setting and migration 0003 (C1), the screens (W1) and these docs (X1).

## How it works

- **The setting** (`apps/api/src/ops/cui-files.ts`): the `ops_settings` row `cuiFiles` holds `{ on, changedAt, changedBy }`. With no row, or a row that doesn't read, it is off (the log names the key, never the value). Once stored, the setting decides in every mode, but only an installed Rampart can change it.
- **The routes** (`apps/api/src/ops/cui-routes.ts`, each with its `ROUTE_MATRIX` entry in `apps/api/src/ops/cui-matrix.ts`):
  - `GET /api/ops/cui-files`: any signed-in user. Answers `{ available, on, changedAt }`, where `available` is true only for an installed Rampart. It answers 200 in a local harness.
  - `PUT /api/ops/cui-files`: admins only. The body is `{ on: true, understood: true }` or `{ on: false }`, and anything else is 400 `validation_failed`. Outside an installed Rampart it is 404 `cui_files_unavailable`, after the role and the body are checked. A change writes the row and the audit event `ops.cui_files_changed` ("CUI files setting changed", with the setting before and after) in one `writeTx`. A repeat of the current value is 200 and writes nothing.
- **The words** (`apps/api/src/contract/ops.ts`): `CUI_ASSET_NOTE` says that Rampart then counts as a CUI Asset, all 110 requirements apply to it, its backups and the people who look after it, and that the assessor should be told first. `CUI_CHECKLIST` is the stricter list: BitLocker on for the drive the data is on; Defender on, and files scanned **before** they are added, because the sealed files can't be scanned; admin accounts on this computer only for the people who need them; backup drives handled like CUI; and this computer listed in the SSP as a CUI Asset. The screen shows the note, then the list, then a tick "I understand" before "Turn on CUI files", and the list stays while the option is on. Neither text holds a word from `PLAIN_WORDS_BANNED`.
- **The sealed store** (`apps/api/storage/encrypted.ts`): it wraps any `FileStore` (the folder, the bucket or the memory store).
  - **The key** is `deriveKeys(master).cuiFile` (`apps/api/src/security/secrets.ts`): HKDF-SHA-256 of the master key with the info string `rampart cui-file v1`. The string is pinned, so a changed one (a new key) needs a new version. It differs from the two-step and recovery-code keys.
  - **The stored bytes** are the ASCII magic `RCUI`, the byte `1`, a 12-byte random nonce, the AES-256-GCM ciphertext, then the 16-byte tag. The associated data is `rampart-cui-file-v1:` plus the plaintext's SHA-256 in hex, so sealed bytes open only as the file their version row names.
  - **`putSealed`** answers `{ storageKey, sha256, size }`: `storageKey` is the SHA-256 of the stored (sealed) bytes, which is what the file store keeps them under, and `sha256` and `size` are the plaintext's, which users and the SSP see.
  - **`getSealed`** reads the stored bytes hash-checked, opens them, and checks the plaintext against `sha256`. A bad magic, a bad version, a failed tag or a wrong hash is `StorageError('integrity')`, which reaches the client as 500 `file_integrity_failed`. No log line holds plaintext.
  - **No deduplication:** each file gets a fresh random nonce, so two uploads of one file are two stored objects with two `storage_key`s.
- **Migration 0003** (`apps/api/db/pg/schema.ts`, `apps/api/db/pg/migrations/0003_cui_files.sql`): the check `evidence_version_kind_check` keeps its name and allows three kinds of row: a file (`contains_cui` false, the four file columns), a CUI file (`contains_cui` true, `file_name`, `size >= 1`, a 64-hex `sha256` and `storage_key` set, no reference) and a reference (`contains_cui` true, no file columns, a `reference_location`). A row with `file_name` set is a file, otherwise a reference.
- **Evidence** (`apps/api/src/evidence/`): an upload to a CUI item goes through `putSealed` while the option is on (201, the same version answer as any file), and is 409 `cui_file_refused` while it is off, with words that also say an admin can turn it on. An upload to any other item is stored plain, as before. A download of a CUI file goes through `getSealed` and adds `cache-control: no-store`. References on CUI items work as before.
- **Diagrams and the SSP:** a diagram link to a CUI file version resolves to its file name and SHA-256. It is never embeddable, and the store is never read for it.
- **The screens** (`apps/web/src/pages/settings/CuiFilesPanel.tsx`, `apps/web/src/pages/evidence/`): the panel shows off, turning on (the note, the list, the tick), on (the list and "Turn off", which says that files already kept stay readable), and "available: false" ("works only on an installed Rampart") with a retry on a failed load. A CUI item offers "Add file" only while the option is on; a failed read of the setting counts as off.
- **Backups** carry sealed files as they are, packed by `storage_key`, and the master key travels with them (see [backups](backups.md)). A backup of a Rampart with CUI files on is therefore CUI too.
- **Example:** an admin on an installed Rampart opens Settings › CUI files, reads the note and the list, ticks "I understand" and turns it on (`PUT /api/ops/cui-files` with `{ on: true, understood: true }`, one `ops.cui_files_changed` event). A contributor opens a CUI evidence item, adds a drawing, and it is stored sealed under a new `storage_key`. The card shows the drawing's own SHA-256. Later the admin turns the option off: the drawing still downloads, and a new file to the item is 409 `cui_file_refused`.

## Why it's this way

- **Off by default, installed only.** Holding CUI changes what the assessor must scope. A shop should choose it, after reading what it costs, and only on a computer that Setup has hardened (locked key, limited database role, HTTPS on its own names).
- **Sealed with the master key, not a per-file key,** so nothing new has to be backed up: the key a backup already carries opens every sealed file, and a restore brings the files back readable.
- **A key derived with its own info string,** so the same master key never seals two kinds of secret under one derived key.
- **Turning it off keeps files readable.** Hiding evidence the shop already holds would be worse than keeping it. The option only stops new files.
- **The plaintext hash is what users see,** so a shop can show an assessor the fingerprint of a drawing without opening the stored bytes.

## Watch out

- **Defender can't scan sealed files.** They are ciphertext at rest. This is why the checklist says to scan a file before it is added, and the hardening guide repeats it.
- **The key sits on the same computer as the files.** Whoever can read `key\rampart-secret.key` in the data folder and `files\` can open every sealed file. The key file is locked to the Rampart account and Administrators, and the backups carry it, so the backup drive and the Recovery Sheet need the same care as the CUI.
- **Losing the key loses the sealed files.** A backup is the only other copy of the key. A restore from a backup brings back both.
- **The CUI asset category follows the option:** with CUI files on, Rampart is a CUI Asset in the shop's SSP, otherwise a Security Protection Asset. The SSP text for each is `docs/ssp-rampart.md`, and the hardening steps are `docs/hardening-guide.md`.
- **The content check runs before the CUI check,** so a renamed program sent to a CUI item is 415 `file_refused`, not 409.
- **Never log a CUI file's name or bytes.** The refusal message for a failed open never repeats the file, its name or its hash.
- **An old Rampart can't read sealed files.** Reverting migration 0003 while any CUI file exists strands them: download them first.
- **A new audit action needs its label** in `apps/web/src/pages/settings/auditLabels.ts`; `ops.cui_files_changed` has one.

## Tests

- The sealed store: `apps/api/storage/encrypted.test.ts` › a CUI file is sealed with the master key and read back hash-checked; `apps/api/src/security/secrets.test.ts` › the CUI file key is its own.
- The schema: `apps/api/db/pg/migrate.pg.test.ts` › 0003 lets a CUI item hold a file version.
- Evidence: `apps/api/src/evidence/cui-files.test.ts` › with CUI files on, a CUI file is stored sealed and reads back whole; `apps/api/src/evidence/cui-files.test.ts` › with CUI files off, CUI items refuse files as today; `apps/api/src/evidence/cui-files.test.ts` › a stored setting decides in any mode.
- The setting: `apps/api/src/ops/cui-files.test.ts` › CUI files turn on only on an installed Rampart, by an admin who read the note; `apps/api/src/ops/cui-files.test.ts` › a stored setting that does not read is off, and only its key is logged; `apps/api/src/contract/ops.test.ts` › the CUI files setting and its words.
- The audit label: `apps/web/src/pages/settings/AuditLog.test.tsx` › every CUI files action has a label.
- Diagrams: `apps/api/src/ssp-data/diagrams/diagrams.test.ts` › a diagram that is a CUI file is listed but never read or embedded.
- The screens: `apps/web/src/pages/settings/cui-files.test.tsx` › an admin turns CUI files on only after reading what it means; `apps/web/src/pages/evidence/cui-upload.test.tsx` › a CUI item takes files only when they are turned on.
- These docs: `tests/repo/docs-installed.test.ts` › the cui-and-open docs cite only what exists.

## History

- 2026-12-04 · plan self-hosted-foundation · sprint cui-and-open, wave 1: the sealed store, the setting, migration 0003 and the evidence and diagram rules (C1, one-way)
- 2026-12-04 · plan self-hosted-foundation · sprint cui-and-open, wave 2: the Settings › CUI files panel and files on CUI evidence (W1); docs (X1)
