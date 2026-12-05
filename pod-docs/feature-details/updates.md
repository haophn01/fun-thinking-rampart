# Updates

## What it is

A shop moves from one Rampart version to the next by running the new `Setup.exe` on the PC that holds Rampart. Setup notices the older version, makes a backup first, keeps a copy of the old program and of the data, installs the new version, and checks that it answers. If anything goes wrong, Setup puts the old version back, with the data as it was, and starts it again. The shop never ends up with Rampart switched off and no explanation.

In the shop's words: "Run the new Setup. Rampart saves a copy of everything first, and if the new version doesn't work, it goes back to the old one by itself." A failed update shows on the status page as "An update didn’t work" until an admin presses "OK, got it". Admins also have a "Check for updates" button on the status page; it is the only thing in Rampart that ever calls out to the internet.

Sprint backup-update built the update runner (N3), the update check and its status tile (A4, U3) and Setup's side (N4). Sprint cui-and-open's X1 checked this account of Setup against `installer/inno/Rampart.iss` (the version rules, `InitializeSetup`, `PrepareToInstall`, `SetUpRampart`, `DeinitializeSetup`, the messages and the uninstall order) and found it right; the one place it named a rule without naming its code is the port guard below.

## How it works

- **The runner** (`installer/setup/update.ts`), run by Setup as an administrator, with `--data-dir` and `--app-dir`. Like every Setup step it is a Node 24 script with `node:` imports only, and its service control, its engine call and its health wait can be replaced in tests, so a test on a developer's PC never stops a real service. Its state is `<dataDir>\update\update.json` (`from`, `to`, `startedAt`, `state`, `previousDir`, `dbCopy`, `backup`), and each version reads the one its predecessor wrote.
  - **`prepare --to <version>`** (the installed version's script, before anything is replaced): refuses while an earlier update didn't end in `done` or `rolled-back`; stops RampartCaddy, then Rampart; runs the installed engine's `backup.js run --reason update`; copies the database to `rampart_before_update` as the admin; copies `<dataDir>\config` to `update\config-before\`; mirrors the program folder to `Rampart-previous` beside it; stops RampartPostgres; and records `prepared`. A shop with no backups set up yet goes on with no backup (`backup: null`); any other failure of the backup starts what it stopped and stops the update with the engine's words. A failure at any step undoes what it did.
  - **`finish`** (the new version's script, last of Setup's steps): drops `rampart_before_update`, records `done`, and writes `<dataDir>\config\update-result.json` (`outcome`, `from`, `to`, `at`, `reason`, `backup`). `Rampart-previous` is kept until the next update.
  - **`recover`** (run from `Rampart-previous`, for any state but `done`): stops Caddy and Rampart, mirrors the previous folder back over the program folder (it never trusts Inno's own file rollback), starts Postgres, drops `rampart`, renames the copy back, puts CONNECT back for the app and backup roles, puts `config\` back, starts Rampart and Caddy, waits for health, and records `rolled-back` with plain words for the shop. A rerun continues from where the last one stopped.
- **Setup.exe** (`installer/inno/Rampart.iss`, N4):
  - **Which version:** none installed is a first install, the same version is a Repair, an older one is an update, and a newer one is refused with nothing changed. An update needs `<app>\setup\update.ts` in the installed version, or Setup stops with "too old to update this way".
  - **`InitializeSetup`:** an unfinished `update.json` runs `recover` first; if that fails, Setup stops and says so.
  - **`PrepareToInstall`:** an update runs `prepare`; its failure is the message Setup shows (Inno's exit 7, nothing changed).
  - **`SetUpRampart`:** the steps run as in a first install, plus `tasks.ts register` after `register` (the restore task), and on an update `finish` comes last. Inno swallows exceptions in `BeforeInstall`, `AfterInstall` and `Check`, so the update runs inside the `{code:SetUpRampart}` expansion, as the installer does (see [installed mode](installed-mode.md)).
  - **A failure:** Setup shows the message, calls `Abort` and exits 5 (the same code as any failed step). `DeinitializeSetup` then runs `<previousDir>\node\node.exe <previousDir>\setup\update.ts recover`, from the kept copy, so the undo never depends on files of the version that failed.
  - **The port guard:** an update refuses to move the database port, like Repair. It isn't in `Rampart.iss`: it is `services.ts configure`'s own rule (`installer/setup/services.ts`), that once a cluster exists its Postgres port never changes, so every Setup run that reaches `configure` has it.
  - **What the shop reads:** the welcome page of an update says "Setup will update Rampart <old> to Rampart <new> and keep all of your data. It saves a backup first. If the update doesn't finish, Setup puts Rampart and your data back as they were." A Setup that changed nothing says so ("too old to update this way", or "Rampart <old> is already on this computer, and this Setup is for Rampart <new>").
  - **Uninstall** removes the services, then runs `tasks.ts unregister`, `firewall remove` and `untrust`, removes `Rampart-previous`, and shows "Also delete my data", unticked. Ticked (or silent with `/DELETEDATA=yes`), it runs `data-folder.ts remove`, which deletes only the folder that holds a `config\install.json` naming it and equal to the recorded `DataDir`, and refuses a drive root, the Windows folder or Program Files. It says that backups in the backup place are not deleted.
  - **Test hook:** `/DTestFailAt=rampart` (after the migration) is CI's forced failure; the CI test proves the rollback end to end.
- **Check for updates** (`apps/api/src/ops/updates.ts`, the feed in `apps/api/src/ops/runners.ts`): `POST /api/ops/updates/check` (admin), only when the button is pressed, answers `{ state: 'up-to-date' | 'available' | 'offline' | 'unavailable', installed, latest, url, checkedAt }` and audits `ops.update_checked`. The feed is `UPDATE_FEED_URL` in `apps/api/src/contract/ops.ts`, which is `null` until the public repo exists, so for now every check says "Rampart can't check for updates yet. Ask the person who helps you." When it is set it is GitHub's `releases/latest` JSON, read over https only, in at most 10 s and 1 MiB, with redirects refused, the User-Agent `Rampart` and nothing else sent; the tag must look like `v1.2.3`. No other outbound request exists anywhere in the app.
- **The status tile** (`updates`, see [the status page](status-page.md)): GO when the last check says up to date and no failure is undismissed; NO GO with the steps `update-install` when a newer version exists, or `update-failed` when an update rolled back and nobody has dismissed it (`POST /api/ops/updates/dismiss`, audited `ops.update_failure_dismissed`); "—" when never checked.
- **Example:** a PC runs 1.0.0 and the helper runs Setup 1.1.0. Setup sees the older version, runs 1.0.0's `prepare` (a backup, a database copy, `Rampart-previous`), replaces the program, migrates the database and runs 1.1.0's `finish`. If the migration had failed, Setup would run 1.0.0's `recover` from `Rampart-previous`, exit 5, and the status page would say "An update didn’t work" with Rampart running as before.

## Details for your IT helper

- **Files:** `<dataDir>\update\update.json` (state; Administrators and SYSTEM only), `<dataDir>\update\config-before\` (the config copy), `Rampart-previous` beside the program folder, the database `rampart_before_update` while an update runs, and `<dataDir>\config\update-result.json` after.
- **A stuck update:** if Setup says an earlier update didn't finish, run `<previousDir>\node\node.exe <previousDir>\setup\update.ts recover --data-dir <dir> --app-dir <app>` as an administrator and read its `Details:` lines. It can be run again.
- **Undo (from the sprint's undo commands):** `DROP DATABASE IF EXISTS rampart_before_update;`, then delete `Rampart-previous` and `<dataDir>\update\`.
- **The backup before an update** is a normal backup file with kind `update`, in the backup place; it counts toward the newest 14.

## Why it's this way

- **A Setup step, not an app feature.** The update must run before the program folder is replaced, and again after a failure from the kept copy of the old version. That needs a bare-node script, like every Setup step, not the app (which is stopped, and about to be replaced).
- **The undo runs from the kept copy,** in `DeinitializeSetup`, because Inno's own rollback of files can't be trusted to restore a working program, and it can't be placed in `BeforeInstall`, `AfterInstall`, `Check` or `ssPostInstall`, where Inno swallows errors.
- **No backup, no update** (unless backups were never set up), so a failed update can always be undone from something outside the machine's own disk.
- **Check for updates is a button,** and only reads a public page, so a shop's PC never tells anyone it exists.

## Watch out

- **`UPDATE_FEED_URL` is `null`,** so "Check for updates" says it can't check yet. Setting it is the plan's open question, waiting for the public repo.
- **An update from a version without `setup\update.ts`** (the installer sprint's first Setup) is refused with "too old to update this way": reinstall by hand with a backup.
- **`Rampart-previous` and `rampart_before_update`** are kept until the next update; a second update replaces them. Free disk space of about the program's size (about 344 MB) plus the data.
- **Setup.exe is unsigned,** so Windows warns on every update. The status page can't tell a real Setup from a swapped file; check its `.sha256` against a value you got another way (see SECURITY.md and `docs/install-guide.md`, which tells a shop how, and what the SmartScreen warning looks like).
- **The updated Setup needs an administrator** and the same port rules as Repair. Exit 5 after an update means it rolled back; read `update-result.json` for why.

## Tests

- The runner: `tests/repo/setup-update.test.ts` › prepare backs up, copies and stops in order; `tests/repo/setup-update.test.ts` › an update never starts without its backup; `tests/repo/setup-update.test.ts` › an unfinished update must be recovered first; `tests/repo/setup-update.test.ts` › a prepare that cannot undo itself leaves the update for recover; `tests/repo/setup-update.test.ts` › recover puts the previous version and its data back; `tests/repo/setup-update.test.ts` › a recover that stops partway goes on from there when run again; `tests/repo/setup-update.test.ts` › finish records the update; `tests/repo/setup-update.test.ts` › update steps keep Setup's rules.
- The restore task and Setup's tasks: `tests/repo/setup-tasks.test.ts` › the restore task runs one fixed command as SYSTEM and only Rampart may start it; `tests/repo/setup-tasks.test.ts` › register refuses folders a task command could misread, and a missing restore step.
- The check and the tile: `apps/api/src/ops/updates.test.ts` › Check for updates reaches out only when clicked; `apps/api/src/ops/updates.test.ts` › a failed update stays on the page until dismissed; `apps/api/src/ops/runners.test.ts` › the update check reaches only its feed, only when asked; `apps/api/src/ops/runners.test.ts` › the update check stops waiting after 10 s; `apps/api/src/ops/status.test.ts` › backups, the test, the Recovery Sheet and updates read as GO, NO GO or —; `apps/web/src/pages/status/status.test.tsx` › Check for updates says what it found; `apps/web/src/pages/status/status.test.tsx` › a failed update can be dismissed.
- `Setup.exe` (CI's Windows runner only): `tests/repo/installer-setup.test.ts` › the script installs by its steps and rolls back on failure; the update and its forced failure are N4's tests in the same file.
- These docs: `tests/repo/docs-installed.test.ts` › the backup and update docs cite only what exists.

## History

- 2026-12-04 · plan self-hosted-foundation · sprint backup-update: the update runner (N3, wave 1), the update check and its status tile (A4, U3, wave 2), Setup's update, rollback and "delete my data" (N4, wave 3); docs (X3)
- 2026-12-04 · plan self-hosted-foundation · sprint cui-and-open: checked against `Rampart.iss`, and the shop-facing words and the SHA-256 check written up in `USER-GUIDE.md` and `docs/install-guide.md` (X1)
