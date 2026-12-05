# Restore

## What it is

A shop gets its data back from a backup, on the same PC (Backups page) or on a new one (the Setup page's "Restore from a backup", before any admin exists). The shop picks a backup and unlocks it with this computer's own keys, the six words of the Recovery Sheet, or the backup password. Rampart then restarts on the restored data, and everyone signs in again with the accounts the backup held. Installed Rampart only.

## How it works

Staging is the app's job and the swap is a Windows task's, because the swap replaces the database the app is using. Full account: [backups](backups.md#restore).

```mermaid
flowchart LR
  P[Picker: drive, backup, secret] --> R[restore routes]
  R --> E[backup.js stage-restore]
  E --> S[restore\staged]
  R --> T[SYSTEM task: Rampart restore]
  T --> A[restore.ts apply]
  A --> X[result.json]
  X --> Pg[Done screen: Sign in]
```

- **Routes:** `apps/api/src/ops/restore.ts` and `restore-routes.ts` (admin routes and the public `/api/setup/restore`, answering only while no user exists).
- **The swap:** `installer/setup/restore.ts apply` renames the database to `rampart_before_restore`, restores the dump, migrates, adds files, replaces key files (old ones kept as `.before-restore`), starts Rampart. A failure after the rename puts everything back and records `rolled-back`.
- **Screens:** `apps/web/src/pages/restore/`, opened from `apps/web/src/auth/SetupPage.tsx` and the Backups page.
- **Example:** a PC dies. On the new one the shop installs Rampart, presses "Restore from a backup" on Setup, picks the USB drive and the newest backup, types the six words, and sees "Restoring… Rampart will be back in a few minutes", then "Sign in".

## Why it's this way

- A Windows task as SYSTEM does the swap, not the app, so a restore can replace the running database. The turned-down option was swapping inside the app process.
- A restore that can't undo itself reports `rolled-back` with a warning, not a new state ([decisions.md](../decisions.md), 2026-12-04, "A restore that can't put things back").
- After a password-only restore, backups wait for a new sheet (same file, 2026-12-04), because the words were never typed here.

## Watch out

- **Open item, before hosting:** before the first admin exists, setup restore takes any `X:\` or `\\server\share\` path from any client on the LAN. The server opens it as its service account, which can leak its NTLM login. Fix: limit it to the drives `listDrives` reports, or to loopback. See `pod-docs/handoff-queue.md`.
- A restore from before the first admin writes no audit event.
- The swap's tests that run the real task are CI-only (the installed job). Locally only the staging and the screens run.

## History

- 2026-12-04 · plan self-hosted-foundation · sprint backup-update: staging, the swap, the result file and the restore screens (R1, A4, U4) · [report](../reports/self-hosted-foundation.html)
