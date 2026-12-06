# The status page

## What it is

The page a shop looks at to see whether Rampart is fine. It is the "Status" item in the nav, at `/status`, and it gives one answer in big words: a blue "ALL OK", or a red "1 THING TO DO" with one button that shows how to fix it. Under the answer, one tile per check says GO, NO GO or "—" (couldn't check), each in words. "Details for your IT helper" holds the technical facts, closed until asked for. It is for the person at the shop, so it uses no technical word outside those details.

## How it works

- **The api** (`GET /api/ops/status`, any signed-in user, `apps/api/src/ops/status.ts`): answers `{ answer, checks, details }`. The checks, in order (`STATUS_CHECKS`), are `running` (always GO: if you can read the page, Rampart is running), `backup`, `backup-test`, `recovery-sheet`, `network` ("Other computers can reach Rampart"), `disk-encrypted` ("Disk is encrypted") and `updates`. Sprint backup-update added the four that are not about this PC's settings; the table below says what each reads. Each is `{ id, state: 'go' | 'nogo' | 'na', line, details }`. The answer is `{ kind: 'ok' }`, or, for the first NO GO in that order, `{ kind: 'todo', check, title, text, action }` where the action is either `{ kind: 'steps', steps, label }`, with `steps` one of `network-private`, `bitlocker-on`, `backup-drive`, `update-install` or `update-failed`, or `{ kind: 'link', to, label }`, with `to` one of `/backups`, `/backups/recovery-sheet` or `/backups/check` (the answer block's button then goes to that page). A `na` check (the tile says "—") is never the answer.
- **The four new checks** read the backup engine's `state.json`, the Recovery Sheet's dates in `ops_settings` (trusted only for the sheet `key\backup-lock.json` names: a lock with no sheet, as after a restore opened with the backup password, reads "Backups are waiting for a new Recovery Sheet"), the update check and `config\update-result.json` (a missing or unreadable file reads as nothing yet):

  | Check | GO | NO GO (action) | — |
  |---|---|---|---|
  | `backup` | the last good backup is 48 hours old or less | not set up (link `/backups`); the last attempt failed and the last good one is older than 48 hours or there is none (steps `backup-drive` when the place can't be reached or is full, else link `/backups`); the last good backup is more than 48 hours old | the first backup is on its way (up to 48 hours after setup) |
  | `backup-test` | the last good test is 8 days old or less | the last test failed, or the last good test is older than 8 days (link `/backups`) | no test yet |
  | `recovery-sheet` | active, and checked in the last 365 days | none or pending (link `/backups/recovery-sheet`); the yearly check is due (link `/backups/check`) | none |
  | `updates` | the last check says up to date and no failure is undismissed | an update rolled back after the last dismissal (steps `update-failed`); a newer version exists (steps `update-install`) | never checked |

  The all-"—" rule is unchanged: a check that can't be read is never the answer.
- **Only an installed Rampart on Windows checks the PC.** Local, hosted or non-Windows runs give `running` GO and the other checks `na`, the four new ones included.
- **The PC probe** (`apps/api/src/ops/probes.ts`): one fixed PowerShell script, run as `%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe -NoProfile -NonInteractive -Command` with an argument array and no shell, for the data folder's validated drive letter. It only reads, and needs no administrator.
  - **BitLocker:** the shell's `System.Volume.BitLockerProtection` for the data folder's drive: 1 is GO, 2 is NO GO, anything else is "—", with the raw value in the details.
  - **Network:** `Get-NetConnectionProfile`: any Public profile is NO GO, all Private or DomainAuthenticated is GO, none is "—".
  - **Each part runs alone,** side by side, with its own 10 s limit (`PART_TIMEOUT_MS`), so one that hangs never costs the other its answer.
- **Timing:** results are cached for 5 minutes. A fresh check (`?fresh=true`, what "I did it. Check again" sends) runs at most once every 10 s, and requests that arrive together share one run. A probe still running after 15 s is stopped, and its checks are "—", "Couldn't check".
- **The words** come from the api (`line`, `title`, `text`, the details); the "Show me how" steps are the web's (`apps/web/src/pages/status/show-me-how.ts`, numbered, in the words Windows itself shows). Nothing the page shows outside the IT details uses a word from `PLAIN_WORDS_BANNED`.
- **A cut-short restore's sentence** (`restoreNotice`, `apps/api/src/ops/restore-notice.ts`): when the restore task recovers a restore that was cut short, it writes `<dataDir>\restore\result.json` with `cutShort: true`. For 7 days after its `at` (a result dated in the future counts as new), `GET /api/ops/status` answers `restoreNotice: { outcome, at, message }` with the task's own plain words, and the page shows the message in an alert above the checks: red for `not-put-back` ("Ask your IT helper before using Rampart.") and `refused`, calm for `restored` and `rolled-back`. A missing or unreadable file reads as no notice. It doesn't change the big answer.
- **The details** hold the version, the mode, the ports, the server names and the data folder, and no password and no URL with one.
- **The page** (`apps/web/src/pages/status/StatusPage.tsx`) is built from the look's `AnswerBlock`, `GaugeGrid` and `GaugeTile` (2 tile columns, 3 from 768 px), `StepsList` and `ITDetails`. A todo shows "Show me how", then the numbered steps ending in "I did it. Check again"; when the check still fails, the steps stay open. A failed fetch says so in plain words, with Retry.
- **Check for updates** (admins, on this page): see [updates](updates.md). A failed update shows "An update didn’t work" with steps and the button "OK, got it" (`POST /api/ops/updates/dismiss`).
- **The backup warning strip:** every signed-in user, on every page, sees a strip with the `backup` line and whom to tell (the helper's name, if there is one) while `backup` is NO GO. It asks once per page load, and a failed fetch shows nothing. See [backups](backups.md).
- **Example:** a PC whose network is set to Public shows "1 THING TO DO", with the title and one sentence saying other computers can't reach Rampart. The button opens five steps ending in the network type "Private network". After the shop does them and presses "I did it. Check again", the page asks for a fresh check, the tile turns GO and the block turns blue.

## Why it's this way

- One answer, then the checks: a shop owner wants to know whether anything needs doing, and what the one next thing is, not a list of tests.
- A "—" is never the answer and never a false GO, because a check that couldn't run says nothing about the PC. When every check reads "—", the big answer is still "ALL OK" (the contract's rule) with each tile saying why it couldn't check; the alternative, an answer that says nothing could be checked, is the human's to choose.
- The probe is one fixed script that only reads, so a status request can't be turned into running anything of the caller's.
- Results are cached and a fresh check is rate-limited, because starting PowerShell is slow and the page can be open on every PC.

## Watch out

- **The PC probe must never auto-load a PowerShell module and never inherit `PSModulePath`.** A trimmed environment made every cold PowerShell start analyse every module on the path (18 to 37 seconds on windows-latest, the same for a new service account), and a module planted on the caller's path would have run in place of Windows' own. The script turns auto-loading off, imports the two modules it uses from PowerShell's own folder by path, and sets `PSModulePath` to that folder alone. Don't add a command that needs another module.
- **As the Rampart service, BitLocker usually reads "—".** Run as a non-admin service account in session 0, Windows' shell gives protection `0` (unknown) for a disk an administrator reads as `2` (off); only an interactive user gets the real value. The page is honest (a "—", never a false GO, with the raw value under the IT details), but the "Disk is encrypted" tile will often say it couldn't check. Making it readable without admin rights would need a WMI read grant, which is waiting for the human's decision. Don't change the answer to hide it.
- **A PC that reports no network profile reads "—",** and with no other NO GO the answer is "ALL OK". That is the contract's rule, flagged to the human.
- **The details are for IT, not secrets,** but keep them free of any password or URL with one; the test scans for them.
- **When the database stops,** every signed-in page, this one included, shows the older "Can't load your session" screen, not a plain explanation, although `/api/health` reports the database correctly. This is known and a fix is queued; this page doesn't yet explain it.
- **The status page is in the nav and is a normal signed-in page.** The probe never runs for a request that isn't signed in, and never outside an installed Rampart on Windows.
- **The CI test of the probes** (`tests/repo/installer-https.test.ts`, as `NT SERVICE\Rampart`) checks on the Windows runner that `network` and `disk-encrypted` come from the probe, not "Couldn't check".
- **The backup tile's values are in use, not confirmed by the human:** NO GO 48 hours after setup with no backup (`FIRST_BACKUP_GRACE_MS`), a good backup counts for 48 hours (`BACKUP_FRESH_MS`) and a good test for 8 days (`BACKUP_TEST_FRESH_MS`), all in `apps/api/src/ops/status.ts`.

## Tests

- The checks: `apps/api/src/ops/status.test.ts` › the top answer is the first NO GO, or All OK; `apps/api/src/ops/status.test.ts` › only an installed Rampart on Windows checks the PC; `apps/api/src/ops/status.test.ts` › the checks are cached, and a slow probe never holds the page; `apps/api/src/ops/status.test.ts` › status speaks plain words and keeps detail for the helper.
- The probe: `apps/api/src/ops/probes.test.ts` › probe answers map to GO, NO GO or —; `apps/api/src/ops/probes.test.ts` › the probe runs one fixed script; `apps/api/src/ops/probes.test.ts` › the probe reads this PC without admin rights; it runs on Windows only.
- The new checks: `apps/api/src/ops/status.test.ts` › backups, the test, the Recovery Sheet and updates read as GO, NO GO or —; `apps/api/src/ops/updates.test.ts` › a failed update stays on the page until dismissed; `apps/api/src/ops/status.test.ts` › the sheet tile follows the backup lock, as after a restore opened with the password.
- The page: `apps/web/src/pages/status/status.test.tsx` › the status page shows one answer, then every check in words; `apps/web/src/pages/status/status.test.tsx` › no technical words on the main screens; `apps/web/src/pages/status/status.test.tsx` › Check for updates says what it found; `apps/web/src/pages/status/status.test.tsx` › a failed update can be dismissed.
- The restore notice: `apps/api/src/ops/status.test.ts` › a restore cut short shows on the status for seven days; `apps/api/src/ops/status.test.ts` › a missing or unreadable result file reads as nothing yet; `apps/web/src/pages/status/status.test.tsx` › the status page says how a cut-short restore ended.
- These docs: `tests/repo/docs-installed.test.ts` › the installer docs cite only what exists; `tests/repo/docs-installed.test.ts` › the backup and update docs cite only what exists; `tests/repo/docs-installed.test.ts` › the beta-safety docs cite only what exists.

## History

- 2026-11-30 · plan self-hosted-foundation · sprint installer: the status checks and the PC probe (A2, wave 2), the page and its look (L1, U1), the probe's module and environment fix (wave 2 fix); docs (X2)
- 2026-12-04 · plan self-hosted-foundation · sprint backup-update: the `backup`, `backup-test`, `recovery-sheet` and `updates` checks (A4, wave 2), their tiles, Check for updates and the backup strip (U3, wave 2); docs (X3)
- 2026-12-05 · plan beta-install · sprint beta-safety: the Status sentence for a cut-short restore, shown for 7 days, in red when the restore couldn't put everything back or was refused (E1); docs (X1)
