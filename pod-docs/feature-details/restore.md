# Restore

## What it is

A shop gets its data back from a backup, on the same PC (Backups page) or on a new one (the Setup page's "Restore from a backup", before any admin exists). The shop picks a backup and unlocks it with this computer's own keys, the six words of the Recovery Sheet, or the backup password. Rampart then restarts on the restored data, and everyone signs in again with the accounts the backup held. Installed Rampart only.

## How it works

Staging is the app's job and the swap is a Windows task's, because the swap replaces the database the app is using. The task writes each step to a journal first, so a power cut can be repaired on the next start. Full account: [backups](backups.md#restore).

```mermaid
flowchart LR
  P[Picker: drive, backup, secret] --> R[restore routes]
  R -->|before first admin: this PC, local drives only| G[this-computer.ts]
  R --> E[backup.js stage-restore]
  E --> S[restore\staged]
  R --> T[SYSTEM task: Rampart restore]
  T --> J[(restore-journal\journal.json)]
  T --> A[restore.ts apply]
  A --> X[result.json]
  X --> Pg[Done screen: Sign in]
  J -.->|on start, if unfinished| H[installed-restore-unfinished]
  H --> T
```

- **Routes:** `apps/api/src/ops/restore.ts` and `restore-routes.ts` (admin routes and the public `/api/setup/restore`, answering only while no user exists, only from this computer, and only for this computer's own drives; a `\server` path gets 404).
- **The swap:** `installer/setup/restore.ts apply` writes the journal step, then renames the database to `rampart_before_restore`, restores the dump, migrates, adds files, replaces key files (old ones kept as `.before-restore`), starts Rampart. A failure after the rename puts everything back and records `rolled-back`.
- **Recovery:** the start rule `installed-restore-unfinished` (`apps/api/src/security/installed-start.ts`) runs the task once. A cut returns to the old data, or to the finished new data when the journal shows it completed. `apps/api/src/ops/restore-notice.ts` gives Status one sentence about how it ended, kept 7 days; red when it could not put everything back.
- **Screens:** `apps/web/src/pages/restore/`, opened from `apps/web/src/auth/SetupPage.tsx` and the Backups page.
- **Example:** a power cut after the rename. The next start finds the journal at `renaming`, runs the task, which restores the old database from `rampart_before_restore`. Status says the restore did not finish and the old data is back.

## Why it's this way

- A Windows task as SYSTEM does the swap, not the app, so a restore can replace the running database. The turned-down option was swapping inside the app process.
- A restore that can't undo itself reports `rolled-back` with a warning, not a new state ([decisions.md](../decisions.md), 2026-12-04, "A restore that can't put things back").
- After a password-only restore, backups wait for a new sheet (same file, 2026-12-04), because the words were never typed here.
- A cut restore goes back to the old data unless the journal shows the new data finished (plan beta-install default). The turned-down option was always finishing forward, which needs the staged backup to survive.
- Before the first admin, only this PC and its own drives are accepted. The turned-down option was any LAN client with any path, which could leak the service's NTLM login ([report](../reports/beta-install.html)).

## Watch out

- The journal (`restore-journal\journal.json`, schema 1) is one-way state every later Rampart must read. Never delete it by hand: it is the only record of how far a restore got.
- If Rampart won't start and the log says `installed-restore-unfinished`, let the task work. A recovery that can't reach Postgres within 120 s changes nothing and keeps the journal.
- A restore from before the first admin writes no audit event.
- Off Windows no pre-admin restore is possible (the drive list is empty).
- The swap's and the cut tests that run the real task are CI-only (the installed job). In plan beta-install's review (round 1) the restore-cut test had a race with Windows' 10 s service restart; its fix was in progress when this was written.

## History

- 2026-12-04 · plan self-hosted-foundation · sprint backup-update: staging, the swap, the result file and the restore screens (R1, A4, U4) · [report](../reports/self-hosted-foundation.html)
- 2026-12-05 · plan beta-install · sprint beta-safety: the restore journal and its recovery (J1), the Status sentence (A1), pre-admin restore from this PC and its own drives only (P1); CI cuts a real restore at each of 8 steps · [PR #106](https://github.com/haophn01/fun-thinking-rampart/pull/106), [PR #109](https://github.com/haophn01/fun-thinking-rampart/pull/109), [report](../reports/beta-install.html)
