# Plan: Self-hosted foundation: Rampart on a shop's own Windows PC

_Generated: 2026-11-30 · Status: archived · Grilled-with: pod (fast)_

Port base: 3200

## Goal
A small machine shop with no IT person installs Rampart on its own Windows PC by double-clicking `Setup.exe`. Every PC on the shop's network then uses it in a browser over HTTPS. The shop's data stays on its own network, backups run daily and are proven restorable, and updates back up first and can roll back. Every status is readable by a non-technical person from the screen alone.

## Why
- **The human's new objective (2026-11-30):** Rampart becomes open source (AGPL-3.0), for anyone to run at their own cost, instead of a service the human hosts. It is for small machine shops and small defense subcontractors. They're often overcharged by consultants who then go quiet and let the compliance project die. The human: "a self host app in their own network that each client will set up and store data on their own". And: "Make the system that even a dumb person can still understand it". The human wants to "polish the app first", with a strong foundation before it goes public.
- **Research:** [self-hosted-foundation](../research/self-hosted-foundation.md).
  - **The gap:** no open-source CMMC tool was found that is multi-user, server-based and installs natively on Windows. CISO Assistant, the closest in licence, needs Docker, and its native Windows install is "EXPERIMENTAL".
  - **Costs:** the DoD's small-entity Level 2 estimate is about $102k, excluding consulting. 62% of small firms budget under $50k, and DIY rose from 46% to 55%.
  - **Scope:** under 32 CFR 170.19, a tool that stores CUI is a CUI Asset (all 110 requirements), and one holding only compliance data is arguably a Security Protection Asset.
  - **The hard part:** HTTPS on a local network means every client trusts a root once.
- **What exists today:**
  - **Starting and serving:** one Node 24 process, started with `pnpm start`, serves the built web app and `/api`, and binds only `127.0.0.1`.
  - **Data and files:** Postgres 17 is the only engine. Files go to local disk (`STORAGE_PATH`) or an S3 bucket.
  - **Modes:** `HOSTED` mode already expects one local reverse proxy on `127.0.0.1` that terminates HTTPS. It also requires the bucket and a TLS database URL.
  - **CUI and the key:** evidence marked `containsCui` refuses files. The master key is a file that, on Windows, inherits its folder's ACLs (an open queue item).
  - **Install:** today's install path is Docker Compose plus a PowerShell runbook, which is too hard for a shop.
- **Success:**
  - On a clean Windows 11 Pro PC, `Setup.exe` installs Rampart, and its wizard finishes with no command line and no manual.
  - A second PC on the network opens `https://<server-name>` with no certificate warning after one "Trust Rampart" click.
  - A backup made by the schedule is restored onto a fresh PC with only the Recovery Sheet. An update rolls back cleanly.
  - A non-technical person completes install, backup and restore by following only what is on screen.
  - The human's own install runs on the native installer with their data intact.

## Scope
**In scope:**
- **Installed mode** (a new mode beside local and hosted):
  - the app binds `127.0.0.1`, and Caddy serves HTTPS to the shop's private network
  - Postgres runs on the same machine over loopback, with files on local disk under `C:\ProgramData\Rampart` (the path is recorded, so an update can't lose it)
  - the app connects as its own limited database role that owns no tables
  - the master key is locked to the service account
  - `statement_timeout` and `idle_in_transaction_session_timeout` are set
- **Packaging, built in CI:** `node.exe` plus the built app folder, the Postgres 17 Windows zip binaries, Caddy and WinSW 2.x, assembled into one Inno Setup `Setup.exe`. It's built on every PR and installed and smoke-tested on a Windows runner.
- **Installer:**
  - registers three Windows services (Postgres, Rampart, Caddy) that start at boot
  - adds a Windows Firewall rule limited to the private network
  - uses port 443 when free, otherwise another port it shows
  - offers Repair and Uninstall, and uninstalling keeps the data unless "also delete my data" is ticked
- **HTTPS:**
  - Caddy's internal certificate authority issues a certificate for the server's computer name and IP addresses
  - the installer trusts the root on the server
  - the wizard gives a "Make this computer trust Rampart" download for each other PC (a double-click for Windows), with written steps for Macs and phones
  - "use your own certificate" is an advanced option
- **First-run wizard** (one question per screen):
  - the first admin, with the MFA setup that exists today
  - "Who helps you with Rampart" (name, phone, email)
  - where backups go: a USB drive, a network folder or another place
  - the Recovery Sheet, printed, then 2 of its words typed back
  - trusting the other PCs
- **Status page** (look B):
  - one big answer on top: "All OK", or the one thing to do with a button that does it
  - GO / NO GO blocks below: running, last good backup, backup test, disk encrypted (BitLocker), Recovery Sheet check, updates
  - "Details for your IT helper" behind a link
  - a "Get help" button on every screen, showing the helper entered at setup, then the project's public links
- **Backups:**
  - daily, to the chosen place, with 14 kept
  - each backup is encrypted with its own key, and that key is locked twice: under the 6-word Recovery Sheet code and under the backup password (either one opens it)
  - the master key travels inside each backup
  - a weekly automatic restore test into a scratch database
  - everyone is warned when the last good backup is more than 2 days old
  - one-click restore, including onto a new PC
  - "Make a new Recovery Sheet" re-locks every existing backup in seconds while the server works
  - a yearly "type word N" check-in
  - an optional trusted-helper copy of the sheet, with a one-sentence note on what that means for their SSP
- **Updates:**
  - running a newer `Setup.exe` backs up first, keeps the previous version, runs migrations, and rolls back on failure
  - a "Check for updates" button contacts GitHub only when clicked
  - Rampart contacts nothing outside the shop otherwise
- **CUI files:**
  - an install-wide option, off by default; each file is encrypted on disk with AES-256-GCM under the master key
  - turning it on shows in plain words that Rampart becomes a CUI Asset in their assessment, and applies the stricter checklist
- **Hardening guide:**
  - for running Rampart inside the shop's own CMMC scope: BitLocker on, Windows Defender on (encrypted files can't be scanned), admin accounts, backup media handling
  - paste-ready SSP text for Rampart as an asset
  - an External Service Provider service description and responsibility matrix for a helper who gives guidance over a screen share the shop controls
- **The "no IT person" principle,** across every new screen:
  - GO / NO GO, and one thing to do at a time
  - no technical words on screen ("Recovery Sheet", not "backup password"; "Make this computer trust Rampart", not "certificate")
  - every warning says what to do
  - technical detail only under "Details for your IT helper"
- **Open-source groundwork:**
  - `LICENSE` (AGPL-3.0) with a section 7(b) term requiring the plain-text attribution "Created by Hao Phan" to be kept, shown in the footer and on an About page
  - a DCO sign-off rule in `CONTRIBUTING.md`
  - a draft trademark policy with the name still a placeholder (Nextcloud model)
  - a third-party notices file for bundled Node, Postgres, Caddy and WinSW
  - an audit of history and files ahead of a fresh public repo made from a cleaned snapshot
  - deciding whether `pod-docs/` goes public
- **The human's own install:** at plan end, move it from Docker Compose (Postgres plus the RustFS bucket) to the native installer: a dump into the native Postgres and the bucket's files copied to local disk. It's a one-way door that stops for the human, with a backup and the Docker install kept as the rollback.
- **Docs:**
  - `USER-GUIDE.md` rewritten for the installer, in plain words
  - a short install guide for the shop
  - a helper's guide for the person setting a shop up

**Out of scope** (later plans):
- **Publishing:** the interactive project website (its own plan, next), publishing the public repo, and code signing (releases carry SHA-256 hashes until then; SignPath needs a prior release).
- **Parked ideas:** virus scanning of uploads (it stays in `pod-docs/ideas/upload-virus-scanning.md`), and signing in with Windows or Entra accounts.
- **Platforms:** ARM PCs, and macOS and Linux installers.
- **Postgres major-version upgrades:** the plan only records that they're a dump and restore.
- **Moving from SQLite:** the SQLite-to-Postgres migration tool is not shipped in the installer. New shops start on Postgres, and the human's install is already there.

This is one plan of several: the website, then publishing, follow.

## How it fits together
The app stays one Node process on `127.0.0.1`. The installer adds the pieces around it: Postgres and Caddy as services beside it, a scheduler for backups, and the Windows-facing glue (firewall, trust, shortcuts). The new screens live in the existing web app and talk to new `/api` routes. Backups and updates are separate commands the services and the installer call, so they also work when the app is stopped.

**Parts:**

| Part | New or changed | Where (existing folder or module) | Does |
|------|----------------|-----------------------------------|------|
| Installed mode | changed | `apps/api/src/security/`, `apps/api/src/config` | A third mode: trusts Caddy on loopback, local disk files, a loopback Postgres without TLS, its own DB role, a key file locked to the service account |
| File store, encrypted | changed | `apps/api/storage/` | The local-disk store gains per-file AES-256-GCM for CUI files; `containsCui` files are allowed when the install option is on |
| Ops api | new | `apps/api/src/ops/` | `/api/ops/*`: status checks, backup settings, Recovery Sheet, restore, helper contact, update check, CUI option; admin-only writes, every change audited |
| Backup engine | new | `apps/api/ops/backup/` | `rampart-backup` command: `pg_dump` plus the files and the key into one envelope-encrypted file, retention, restore test, restore, re-lock |
| Update runner | new | `apps/api/ops/update/` | Called by the installer: backup first, swap the app folder, migrate, health check, roll back on failure |
| Status and wizard screens | new | `apps/web/src/pages/` | First-run wizard, status page (look B), backup and Recovery Sheet screens, Get help, About with the credit line |
| Windows package | new | `installer/` (repo root) | Inno Setup script, WinSW service files, Caddyfile template, firewall and trust scripts, the CI build that assembles `Setup.exe` |
| CI install test | new | `.github/workflows/` | Builds `Setup.exe` on every PR, installs it silently on `windows-latest`, and checks services, HTTPS, a backup, a restore, an update with rollback, and uninstall |
| Open-source files | new | repo root, `docs/` | LICENSE with the 7(b) term, NOTICE and third-party notices, trademark policy draft, DCO rule, hardening guide, SSP and ESP texts, history audit |

**How they connect:**

```mermaid
flowchart LR
  Browser[Shop PC browser] -->|HTTPS 443| Caddy
  Caddy -->|HTTP on 127.0.0.1| App[Rampart app]
  App -->|SQL over loopback, limited role| PG[(Postgres 17)]
  App -->|encrypted CUI files, other files| Disk[(C:\ProgramData\Rampart)]
  Scheduler[Windows task scheduler] -->|daily, weekly test| Backup[rampart-backup]
  Backup -->|pg_dump| PG
  Backup -->|envelope-encrypted backup| Media[(USB drive or network folder)]
  App -->|status, re-lock, restore| Backup
  Setup[Setup.exe] -->|services, firewall, trust root| Windows[Windows]
  Setup -->|backup first, swap, migrate, roll back| Update[Update runner]
  Update -->|before swap| Backup
  App -->|only when clicked| GitHub[GitHub releases]
```

**Main flow:** a shop installs Rampart and makes its first backup.

```mermaid
sequenceDiagram
  actor Owner
  Owner->>Setup.exe: double-click, Next
  Setup.exe->>Windows: install Postgres, Rampart, Caddy services, firewall rule, trust root
  Setup.exe->>Owner: open https://SHOP-PC in the browser
  Owner->>Wizard: create first admin, set up MFA
  Owner->>Wizard: who helps you, backup place (USB drive found)
  Wizard->>Backup engine: make the Recovery Sheet, first backup
  Wizard->>Owner: print the Recovery Sheet
  Owner->>Wizard: type words 3 and 5
  Wizard->>Owner: download "Trust Rampart" for the other PCs
  Owner->>Status page: All OK
```

**Data:**
- **Postgres:** as today, plus new rows for settings in the single-row settings table or a new `ops_settings` table: backup place, helper contact, CUI option, Recovery Sheet check date, last backup and test results. Only the app writes them, through `writeTx`, audited.
- **Disk** (`C:\ProgramData\Rampart`):
  - `data\` holds the Postgres cluster
  - `files\` holds the content-addressed files, with CUI ones encrypted
  - `key\` holds the master key, readable only by the service account
  - `logs\` holds the logs
  - `config\` holds the recorded paths, port and Caddy state
- **A backup file** is one archive: a header holding the backup's random key locked twice (the Recovery Sheet code and the backup password, each through a slow key-derivation step), then the encrypted `pg_dump`, files and master key. Re-locking rewrites only the header.

```mermaid
erDiagram
  BACKUP_FILE ||--|| HEADER : has
  HEADER ||--|{ KEY_SLOT : "two slots"
  KEY_SLOT }o--|| UNLOCK_METHOD : "Recovery Sheet code or backup password"
  BACKUP_FILE ||--|| PAYLOAD : "encrypted with the backup's key"
  PAYLOAD ||--|| PG_DUMP : contains
  PAYLOAD ||--|{ FILE : contains
  PAYLOAD ||--|| MASTER_KEY : contains
```

## Sprint sequence

| Sprint | Goal | Status | Depends on |
|--------|------|--------|------------|
| shop-mode | Installed mode, limited DB role, locked key file, and a CI-built app folder with Node, Postgres and Caddy, plus a trial Inno Setup build | done | — |
| installer | `Setup.exe` with services, firewall, local HTTPS and trust; first-run wizard; status page (look B); Get help | done | shop-mode |
| backup-update | Envelope-encrypted backups with the Recovery Sheet, restore test, restore, re-lock, yearly check; updates with rollback; Check for updates; uninstall | done | installer |
| cui-and-open | Encrypted CUI files, hardening guide and SSP/ESP texts, licence and 7(b) credit, DCO, trademark draft, notices, history audit; the human's install moved | done | backup-update |

## Look
The human kept the app's look, **C · Inspection** ([cmmc-l2-grc](cmmc-l2-grc.md#look)), unchanged for the new screens, and picked layout **B · Gauge panel** for them: "B".
- **Thesis:** one answer you can read across the room. The top says "All OK" or the one thing to do, and big GO / NO GO gauge blocks show the rest.
- **Palette** (C · Inspection's six, nothing added):
  - Vellum `#F2F1EC`: background
  - Sheet `#FFFFFF`: surfaces and inputs
  - Ink `#111111`: text and rules
  - Graphite `#6B6B66`: muted text
  - Signal Red `#E10600`: the "1 thing to do" block, NO GO and the primary button
  - Draft Blue `#1F4BFF`: the "All OK" block, GO and the finish button
  - The contrast rule from C stands: red text at body sizes only on Sheet, or white on a red block.
- **Type:**
  - Space Grotesk 700 for display (the top answer 30 px on phone, 48 px on desktop; titles 28 px)
  - Inter 400/500/600 for body
  - Space Mono 400/700 for GO / NO GO, step counters and IDs
  - all self-hosted through @fontsource, and the smallest text is 16 px
- **Layout:**
  - **Status page:** the masthead with Get help, then a full-width answer block (red for "1 THING TO DO" with its one button, blue for "All OK"), then a grid of square gauge tiles, each a solid GO or NO GO plug over one plain line. It's 2 columns on phone and 3 on desktop.
  - **Wizard:** one question per screen, with the step counter and a graduated progress scale on top, full-width tap-sized choices with the recommended one outlined in blue, and one primary button.
  - **Recovery Sheet:** an ink header band "KEEP THIS SAFE", 6 numbered words in Space Mono, a QR code and two plain sentences.
- **Signature detail:** the full-width answer block. Its colour and one sentence tell the shop everything before they read anything else.
- **Rules out:**
  - C's rules: no colour beyond the six, no dark mode, no rounded cards, shadows, gradients or default browser controls
  - more than one "thing to do" at a time on top
  - technical words on the main screens
  - status shown only by colour (every block carries GO, NO GO or a word)
- **Draft:** `pod-docs/design-drafts/self-hosted-foundation-look.html` (layout B picked).

## Key decisions
- **Open source and self-hosted, not a hosted service (human, 2026-11-30).** This replaces the `production-launch` direction (Fly.io, then AWS). The AWS cost notes stay in the conversation record. Hosted mode and the S3 store stay in the code for anyone who wants them.
- **AGPL-3.0 with a 7(b) plain-text credit and a DCO (human, Q8).** The research recommends keeping 7(b) to text, with logo and name rules in a separate trademark policy (Nextcloud's account; no court ruling found). The DCO means contributions can't later be relicensed. Paid setup, support and hosting all work under AGPL.
- **A native Windows installer, no Docker (human).** Inno Setup `Setup.exe` (Q4), proven by a trial build in sprint shop-mode. `node.exe` plus the app folder, not a single executable application: SEA is "active development", can't load native addons (`@node-rs/argon2`) from its VFS, and `--build-sea` needs Node 25.5+ (default). Services run under WinSW 2.x (MIT; 3.x is pre-release) (default). Postgres 17 comes from the official Windows zip binaries, which postgresql.org offers for bundling (default).
- **The shop network over HTTPS through a bundled Caddy (Q3, Q12, Q13).** Caddy's internal CA covers the computer name and IP addresses. Its auto-trust may fail as an unprivileged service, so the installer trusts the root itself. A shop's own certificate is the advanced option. The app keeps binding `127.0.0.1`, consistent with today's rule that everything binds loopback.
- **Installed mode is a third mode (default).** It keeps hosted mode's proxy trust (Caddy on loopback). It replaces hosted's bucket and database-TLS rules with local disk and a loopback-only database URL, and `startup.ts` refuses a non-loopback database host without TLS. It adds to the rules in `pod-docs/decisions.md` (2026-11-29, "A database URL means exactly what it says") and contradicts none of them.
- **The app's limited database role (default).** This closes the queue item about `docker-compose.install.yml` running as the superuser, who can disable the audit triggers. `statement_timeout` and `idle_in_transaction_session_timeout` close the review's timeout item.
- **The key file is locked to the service account (default).** This closes the 2026-11-26 queue item: on Windows the key inherited its folder's ACLs.
- **Backups (Q5, Q14, Q16):**
  - daily, 14 kept, a weekly restore test, a warning after 2 days
  - envelope encryption with two key slots (the 6-word Recovery Sheet code and the backup password), so re-locking rewrites only the header
  - the master key inside each backup
- **The Recovery Sheet design is the human's (Q16).** They asked how a shop that loses the code can get it back, given low IT skills. Decision: **the author never holds any shop's keys**. Holding one would make the author an External Service Provider in every shop's assessment, and a single point of breach for all shops. Recovery instead comes from:
  - the printed sheet, checked by typing words back, with two copies
  - two unlock methods
  - re-locking while the server works
  - a yearly check-in
  - an optional trusted-helper copy that the shop chooses
- **"Get help" shows the helper entered at setup (Q16).** No personal contact is hard-coded in the open-source code: forks would copy it, and shops set up by others would see the wrong person.
- **CUI files are an opt-in, encrypted (Q2).** The parked idea [cui-storage-hosting](../ideas/cui-storage-hosting.md) becomes planned here. The hosting answer is "self-hosted inside the contractor's enclave".
- **Offline by default (Q6).** Only the "Check for updates" button contacts GitHub, and only when clicked. No telemetry (default).
- **The helper's role is guidance over a screen share the shop controls (Q7).** The project ships a service description and responsibility matrix for their SSP.
- **Virus scanning stays parked (Q15).** The byte allowlist refuses programs, scripts and pages. The guide says to keep Defender on, and that encrypted files can't be scanned on disk.
- **A fresh public repo from a cleaned snapshot (Q9).** This private repo stays as the archive. Publishing itself is out of scope.
- **Platform:** Windows 10 and 11 Pro and Windows Server 2019+, x64 only (default). Port 443 when free (default). The firewall rule allows only the private profile (default). Uninstall keeps the data (default).
- **The password blocklist is publishable:** its MIT source and hash are recorded in `apps/api/src/auth/blocklist/SOURCES.md`, enforced by `blocklist.test.ts` (checked 2026-11-30).
- **The name stays "Rampart" as a placeholder.** `rampart.com` belongs to an unrelated company, and the trademark check is the human's (pending). Only `PRODUCT_NAME` and the installer's display name spell it.

## Known risks
- **Unverified bundle contents:** whether the Postgres zip includes `pg_dump` and `psql`, and its redistribution terms, weren't verified by the research. Sprint shop-mode checks the zip first. If either is missing, the fallback is the EDB installer run silently, at the cost of a heavier bundle.
- **Caddy trust as a service:** the root's auto-trust can fail. The installer runs the trust step itself, elevated, and the CI install test checks that a client fetch succeeds with the exported root.
- **Inno Setup and services:** WiX has native service rollback and Inno Setup doesn't. Rampart's own update runner does the backup and rollback, and the trial build in sprint 1 proves install, upgrade and uninstall before sprint 2 builds on it.
- **Windows CI time and flakes:** a full install test on `windows-latest` adds minutes, and the known postgres.js worker crash on Windows (`pod-docs/known-issues/`) may hit the new suites. Keep the install test its own job, with its own timeout.
- **Unsigned releases:** until signing, SmartScreen warns on `Setup.exe`. The install guide shows the warning and how to check the SHA-256. Signing is a publishing-plan item.
- **The backup password and Recovery Sheet both lost, with the server dead:** those backups can't be restored. That's by design, and the screens say so in plain words.
- **CUI scope:** whether SSP and POA&M content is itself CUI is unresolved by the research. The hardening guide says to treat the whole install as sensitive and to ask their assessor (C3PAO).
- **Moving the human's install** is a one-way door. It's a dump and file copy with verified counts and hashes, the Docker install kept as the rollback, and a stop for the human first.

## Open questions
- **The project's final name and domain,** after the human's trademark search. Not blocking, since the name sits in a few strings.
- **Whether `pod-docs/` goes into the public repo:** the history audit in sprint cui-and-open recommends, and the human decides.
- **Where the project's public help links point** (a website, GitHub Discussions) until the website plan exists. The default is the GitHub repo's Discussions.

## Verification
- **Install:** on a clean Windows 11 Pro machine (the CI runner, and once by the human), the silent and the clicked `Setup.exe` both end with three running services that start again after a reboot. `https://<computer-name>` and `https://<ip>` serve Rampart, and nothing listens on the network except Caddy.
- **HTTPS:** a second machine, or a fresh client trust store in CI, trusts the server after running only the "Trust Rampart" download, with no certificate warning.
- **Wizard:** a non-technical person completes the wizard, prints the Recovery Sheet, sees "All OK", restores a backup and reads a NO GO correctly, by following only the screen. The human runs this walkthrough, and the result is recorded.
- **Backups:**
  - a scheduled backup appears in the chosen folder and is unreadable without a code
  - it restores onto a fresh install with only the Recovery Sheet words, and with only the backup password, with matching row counts, file hashes, and audit-chain Verify ok
  - after "Make a new Recovery Sheet", the old code no longer opens any existing backup and the new one does
  - the weekly test result and the 2-day warning show on the status page
- **Updates:** installing a newer `Setup.exe` backs up first and migrates. A forced failure during migration rolls back to the previous version with the data unchanged.
- **Roles and the key:** the app's database role can't disable triggers or alter tables. The key file's ACL allows only the service account and Administrators.
- **CUI:** with the option on, a CUI file is stored encrypted (its bytes on disk don't contain the plaintext), reads back hash-checked, and the warning is shown when the option is turned on. With it off, CUI files are refused as today.
- **Offline:** with networking blocked outside the LAN, every feature works except "Check for updates", which says so in plain words.
- **Open-source files:** `LICENSE` is AGPL-3.0 with the 7(b) term, and the credit line shows in the footer and on About. The third-party notices list every bundled component's licence. `CONTRIBUTING.md` requires DCO sign-off. The history audit report exists with its findings resolved.
- **Look:** every new screen follows look B within C · Inspection: the six tokens only, 16 px minimum, one thing to do at a time, no colour-only status. Look tests pin them.
- **The human's install:** it runs on the native installer with all tables and files matching and Verify ok, and the human confirms.
- **CI:** CI is green on ubuntu and windows, including the new installer job.

## Queue log

This plan's resolved queue entries, moved out of `pod-docs/handoff-queue.md` when plan beta-install started (2026-12-05).

- `[2026-11-29 · PENDING · engineer → sprint-planner · plan: self-hosted-foundation · sprint: shop-mode · slice: C1]` for sprint cui-and-open (third-party notices): the bundled Postgres 17.12 zip ships two LGPL libraries, `libintl-9.dll` and `libiconv-2.dll`. Distributing them in binary form requires offering their source (LGPL-3.0 §4, via GPL-3.0 §6), so the notices must carry a written source offer or a link to EDB's exact sources before any `Setup.exe` is shipped to anyone. Written up in `installer/COMPONENTS.md`. **Resolution:** resolved 2026-12-04 at plan close: N1 (#104) lists both DLLs with their version, upstream source link and SHA-256 in `THIRD-PARTY-NOTICES.md`; how the source is offered is the public-release decision of 2026-12-04
- `[2026-11-29 · PENDING · engineer → sprint-planner · plan: self-hosted-foundation · sprint: shop-mode · slice: T1]` for X1 (docs, wave 3): in hosted mode behind a connection pooler (Neon's `-pooler` endpoint, PgBouncer), the new startup settings `statement_timeout` and `idle_in_transaction_session_timeout` are either refused, so connections fail, or silently dropped. The direct endpoint, which the docs already recommend, is fine. `pod-docs/feature-details/postgres-data-layer.md` must say so under "Watch out", and replace its line "No `statement_timeout` is set, and the queue has no wait limit" with the new limits (30 s statements, 60 s idle transactions, 30 s write-queue wait). **Resolution:** 2026-11-30 — done by X1 (a51f711): `postgres-data-layer.md` "Watch out" now states the three limits, the pooler caveat, the 2147483647 ms cap, and which tools run under the limits.
- `[2026-11-29 · PENDING · orchestrator → human · plan: self-hosted-foundation · sprint: shop-mode · slice: K1]` one-way door in PR #83 — on Windows, every new master key file is created readable only by the account that runs Rampart and by Administrators, in every mode (existing key files, including yours in `apps/api/data`, are never changed), undo: `git revert -m 1 af2fe62` then `git revert -m 1 c81c458`, then as an administrator run `icacls` with `/reset` on each key file created while the code was in. **Resolution:** 2026-11-29 — accepted, PR #83 merged (443e651)
- `[2026-11-29 · PENDING · orchestrator → human · plan: self-hosted-foundation · sprint: shop-mode]` gate 6 (escalation-valve): wave 1 PR https://github.com/haophn01/fun-thinking-rampart/pull/83 withheld, one-way door (K1, the locked key file). CI is 7/7 green on its head af2fe62 and GitHub says it is clean to merge; only you can take the door. Merge it with a merge commit (not squash), then reply `continue` and autopilot starts wave 2 (S1, the installed start; P1, the app folder). **Resolution:** 2026-11-29 — acknowledged: the human merged PR #83 and replied "merged and continue"
- `[2026-11-30 · BLOCKED · engineer → orchestrator · plan: self-hosted-foundation · sprint: shop-mode · slice: S1]` `apps/api/src/startup-log.test.ts` (not in S1's files) pins the exact fields of the `database ready` log line, which the contract gives a new `mode` field, so two of its tests fail with `+ "mode"`; the fix is adding `'mode'` to both field lists. **Resolution:** 2026-11-30 — the policy's one gate-1 exception: the file is a test no other slice owns, so it was given to S1 to edit and S1 was resumed.
- `[2026-11-30 · PENDING · engineer → sprint-planner · plan: self-hosted-foundation · sprint: shop-mode · slice: S1]` for sprint installer: in installed mode, the start's key, file-store and database steps fail with their local-mode errors (`SecretKeyFileError`, `ObjectStoreError`, a database error code) and no rule id or advice, so a shop whose Postgres isn't up yet gets one fatal line with `ECONNREFUSED` and nothing to do. Give the Rampart service a dependency on the Postgres service (or a restart policy), and give these failures plain rule ids and advice (for example `installed-database-unreachable`, `installed-key-unreadable`) in the status page's words. **Resolution:** 2026-12-03 — done in sprint installer: S2 gave the installed start plain rule ids and advice and has it wait for its database; N2 made the Rampart service depend on RampartPostgres with a 10 s restart policy, and CI proved recovery after the database service was killed (PR #91).
- `[2026-11-30 · PENDING · engineer → sprint-planner · plan: self-hosted-foundation · sprint: shop-mode · slice: P1]` for sprint installer (before any shop installs it): the bundled Postgres tools import `vcruntime140.dll`, and its ICU libraries import `msvcp140.dll`, both from the Microsoft Visual C++ 2015–2022 Redistributable, which the EDB zip doesn't ship. It runs on this PC and on windows-latest only because both already have the runtime, so on a clean Windows PC the bundled Postgres may not start. `Setup.exe` must install `vc_redist.x64.exe` (pinned in `installer/components.json` and `COMPONENTS.md`) when it's missing, or ship app-local copies, and the CI install test should prove a start without it. **Resolution:** 2026-12-03 — done in sprint installer: M1's Setup step installs the pinned `VC_redist.x64.exe` when it is missing (PR #87), and V1's `clean-windows` job proves the bundled Postgres fails without the runtime and starts after the step (PR #96). The redistribution terms are still the human's entry from M1.
- `[2026-11-30 · PENDING · orchestrator → sprint-planner · plan: self-hosted-foundation · sprint: shop-mode · slice: P1]` fix next (a CI flake waiting to happen): `apps/api/src/security/startup.test.ts › server checks its bucket before it opens the database` asserts the server's output has no `5999`, and every log line carries an epoch-ms `time`, so the test fails whenever a timestamp contains `5999` (P1 hit it for 17 minutes while the clock read 1795999xxxxxx). Make the assertion look only where the secret would appear, not across the whole output. **Resolution:** 2026-12-03 — fixed in sprint installer wave 1 (S2, PR #87).
- `[2026-11-30 · PENDING · engineer → sprint-planner · plan: self-hosted-foundation · sprint: shop-mode · slice: N1]` for sprint installer (the update runner): if an upgrade fails after Setup has stopped the service, Inno Setup rolls the files back but leaves the service stopped, so the shop's Rampart stays down until someone starts it. The real update runner must start the previous version again on any failure, and the status page must say so. Written up in `installer/README.md`. **Resolution:** resolved 2026-12-04 at plan close: N3's and N4's update runner (#98, #102) starts the previous version again on any failure, and Status says so
- `[2026-11-30 · PENDING · engineer → sprint-planner · plan: self-hosted-foundation · sprint: shop-mode · slice: N1]` for sprint installer: lessons from the trial for the real services. (1) A virtual account can't write `%SystemRoot%\Temp`, so each service needs its own writable folder for `TEMP`/`TMP` and its logs; the trial grants `NT SERVICE\RampartTrial` Modify on `{app}\trial\work` only, and the installed start's key check works under the virtual account only with `TEMP` set. (2) WinSW 2.12 takes the virtual account straight from the XML (`<serviceaccount><domain>NT SERVICE</domain>…`), and reports START_PENDING for up to ~20 s after `start`. (3) A failure in a `[Registry]` entry's `AfterInstall` rolls Setup back, but one in `CurStepChanged(ssPostInstall)` doesn't (Setup still exits 0). (4) The trial is x64-only and refuses Arm64. **Resolution:** 2026-12-03 — applied by N2 (PR #91): each service has its own writable TEMP and log folder, WinSW takes its virtual account from the XML, and Setup waits past START_PENDING. Lesson (3) was wrong: Inno ignores errors in `AfterInstall`, see N2's entry on running the steps in `{code:SetUpRampart}`.
- `[2026-11-30 · PENDING · orchestrator → sprint-planner · plan: self-hosted-foundation · sprint: shop-mode · slice: N1,X1]` for sprint installer's docs slice: X1 and N1 were built in parallel, so `pod-docs/codebase-structure.md` (Parts and CI) and `pod-docs/feature-details/installed-mode.md` still say the trial `Setup.exe` (`installer/inno/`) and the CI `package` job "arrive with N1". Replace those lines with what N1 built (the `package` job on windows-latest, `installer/build-setup.ts`, the trial service). **Resolution:** 2026-11-30 — X2 (installer-x2 a01c0a7) replaced every "arrives with N1" line; `tests/repo/docs-installed.test.ts` fails if one comes back.
- `[2026-11-30 · BLOCKED · engineer → orchestrator · plan: self-hosted-foundation · sprint: installer · slice: A1]` adding `ops_settings`, two error codes and three audit actions breaks seven files no slice owns: six tests that pin the old lists, and `apps/web/src/pages/settings/auditLabels.ts`, which labels every audit action on the Audit Log page. **Resolution:** 2026-11-30 — the six tests were given to A1 under the gate-1 exception; for the web file the human answered "Yes, with these labels" ("Helper changed", "Setup step done", "Setup finished", entity "Setup settings"), and A1 was resumed.
- `[2026-11-30 · BLOCKED · engineer → orchestrator · plan: self-hosted-foundation · sprint: installer · slice: S2]` `tests/repo/docs-installed.test.ts` (X2's in wave 3) pins the installed start's old four runtime rule ids; S2 adds the contract's four new ones. **Resolution:** 2026-11-30 — the gate-1 exception: the one expectation was given to S2 (no wave-1 slice owns the file), and S2 was resumed.
- `[2026-11-30 · PENDING · engineer → sprint-planner · plan: self-hosted-foundation · sprint: installer · slice: M1,Q1]` for N2 (now, wave 2): a Repair can move Rampart's ports. `ports.ts pick` keeps a recorded port only while it's free, so if Rampart's own services are still running when Repair calls it, its ports look busy and move, which changes the shop's address. Q1 found the same bug from the database side: `database.ts init` never touches an existing cluster, so the Postgres port in `postgresql.conf` is fixed at first install, and if `ports.postgres` moves, the app and the cluster end up on different ports. N2 must stop Rampart's services before `ports pick` on Repair (or the pick must keep a port held by Rampart's own service), and once a cluster exists its recorded Postgres port must never change. **Resolution:** 2026-11-30 — N2 (installer-n2 899e804): a Repair stops RampartCaddy, Rampart and RampartPostgres before any file is replaced and before `ports pick`, and `services.ts configure` puts the cluster's own Postgres port back into install.json if they differ; CI run 46365466818 checks the stop order and that ports, password files and the root are unchanged across a Repair.
- `[2026-11-30 · PENDING · engineer → human · plan: self-hosted-foundation · sprint: installer · slice: M1]` before any `Setup.exe` carrying it is given to anyone: the Microsoft Visual C++ runtime (`VC_redist.x64.exe`, pinned 14.52.37029.0) may be redistributed only by a licensed Visual Studio user, under conditions. Its own licence forbids redistribution, and Microsoft says "Redistribution is permitted only for licensed Visual Studio users"; the right comes from Visual Studio 2026 Community's "Distributable Code" terms (free, and an organisation may use it for OSI-licensed apps such as Rampart). The distributor must (1) have end users agree to terms that protect the runtime at least as much as Microsoft's (Setup has no licence page yet), (2) indemnify Microsoft, and (3) not use Microsoft's marks. The other option: Setup downloads the same pinned URL on the shop's PC and checks its SHA-256, which needs the internet there. Quotes and links are in `installer/COMPONENTS.md`. Value in use until you decide: bundle it (nothing is distributed before publishing). **Resolution:** 2026-12-04 — default recorded: Setup bundles the runtime; settle it before any Setup.exe goes to anyone; override anytime (pod-docs/decisions.md)
- `[2026-11-30 · PENDING · orchestrator → human · plan: self-hosted-foundation · sprint: installer · slice: A1]` one-way door in PR #87 — migration 0002 adds one new, empty table, `ops_settings`, to every database it runs on (your install gets it the next time it starts from code that contains it; no existing table or row changes), undo: `git revert -m 1 b5ff267`, then as a superuser on each database that ran it, only when `SELECT count(*) FROM drizzle.__drizzle_migrations;` answers 3: `DROP TABLE ops_settings;` and `DELETE FROM drizzle.__drizzle_migrations WHERE id = (SELECT max(id) FROM drizzle.__drizzle_migrations);`. **Resolution:** 2026-11-30 — accepted: the human replied "you merge it", and the orchestrator merged PR #87 (2446cde)
- `[2026-11-30 · PENDING · orchestrator → human · plan: self-hosted-foundation · sprint: installer]` gate 6 (escalation-valve): wave 1 PR https://github.com/haophn01/fun-thinking-rampart/pull/87 withheld, one-way door (A1, the new `ops_settings` table). CI is 8/8 green on its head faf0c9d, the `package (windows)` job included, and GitHub says it is clean to merge; only you can take the door. Merge it with a merge commit (not squash), then reply `continue` and autopilot starts wave 2 (N2, the real Setup.exe with three services; A2, the status checks and trust downloads; U1, the wizard and status screens). **Resolution:** 2026-11-30 — acknowledged: the human replied "you merge it"; merged as 2446cde
- `[2026-11-30 · BLOCKED · engineer → orchestrator · plan: self-hosted-foundation · sprint: installer · slice: A2]` `apps/api/src/security/route-matrix.test.ts` (no slice's file) requires every guarded GET without a `:param` to answer 200 in a local harness, but the contract makes `GET /api/ops/trust/windows` and `GET /api/ops/trust/root.crt` answer 404 `trust_unavailable` unless Rampart is installed with its root ready. **Resolution:** 2026-11-30 — the gate-1 exception: the test was given to A2 for its `onlyInstalled` hunk, and A2 was resumed (also told to refuse an expired root, its own PENDING).
- `[2026-11-30 · PENDING · engineer → human · plan: self-hosted-foundation · sprint: installer · slice: A2]` when every check of the PC reads "—" (couldn't check, for example a PC that reports no network profile), the status page's big answer is "ALL OK", because the contract says a "—" is never the answer. A shop would then see ALL OK above tiles that say "Couldn't check". Value in use: as the contract says (ALL OK, with each "—" tile saying why in words). The alternative: when nothing about the PC could be checked, the answer says so ("Rampart is running, but it couldn't check this computer"). **Resolution:** 2026-12-04 — default recorded: ALL OK, each "—" tile saying why; override anytime (pod-docs/decisions.md)
- `[2026-11-30 · PENDING · engineer → sprint-planner · plan: self-hosted-foundation · sprint: installer · slice: A2]` for V1 (wave 3): the "Make this computer trust Rampart" download is a `.cmd` sent as an attachment (`application/octet-stream`); Edge, Chrome and SmartScreen will probably warn on a downloaded `.cmd`. V1 should record what a fresh Windows shows, and the trust page's words should prepare the shop for it. **Resolution:** 2026-12-03 — checked by V1 on CI (run 46389807236): Windows shows "Open File - Security Warning… Run / Cancel" and then the certificate question, and no SmartScreen window appeared on Windows Server 2025. The wording fix for the trust steps is V1's fix-next entry; Windows 10/11 needs a person on a real PC.
- `[2026-11-30 · PENDING · engineer → sprint-planner · plan: self-hosted-foundation · sprint: installer · slice: U1]` fix next: the wizard gate (`apps/web/src/pages/wizard/WizardGate.tsx`) asks `/api/ops/wizard` only when the page is served over https (`window.location.protocol === 'https:'`), because about 30 web test files outside U1's scope have fetch fakes that don't answer that route. Production is unaffected (an installed Rampart is reached only over https through Caddy, and the api answers `required: false` outside installed mode), but tying the check to the protocol is fragile. Give those test fakes a one-line `/api/ops/wizard` answer and drop the protocol condition. U1 also left the 409 `wizard_incomplete` path without a unit test. **Resolution:** resolved 2026-12-04 at plan close: F1 (#102) dropped the https condition and gave the test fakes the wizard answer; a 409 `wizard_incomplete` shows "One more step comes first."
- `[2026-11-30 · PENDING · engineer → human · plan: self-hosted-foundation · sprint: installer · slice: N2]` when Setup fails, the shop sees one message box with the failed step's own plain words, and Setup exits with code 5 ("cancelled") after rolling back. The other choice is exit code 4 ("failed"), but then Inno adds a second box headed "Runtime error (at x:y)". Value in use: one plain box, exit code 5. Reply if you want exit code 4 and the second box. **Resolution:** 2026-12-04 — default recorded: one plain box, exit code 5; override anytime (pod-docs/decisions.md)
- `[2026-11-30 · PENDING · engineer → human · plan: self-hosted-foundation · sprint: installer · slice: N2]` a Repair now stops if another program took Rampart's database port while Rampart was stopped. It puts the database's own port back in install.json and shows: "Another program on this computer is using what Rampart needs to keep its data… Restart the computer, then run Setup again." Moving the database to a new port instead would be riskier. Value in use: stop with that message. Unit-tested only, not run end to end. **Resolution:** 2026-12-04 — default recorded: stop with the restart message; never move the port; override anytime (pod-docs/decisions.md)
- `[2026-11-30 · PENDING · engineer → sprint-planner · plan: self-hosted-foundation · sprint: installer · slice: N2]` for the next contract: `installer/setup/services.ts` has a third command, `configure --data-dir --app-dir`, besides `wait-running` and `wait-health`. It renders the three service files, guards the Postgres port, and prints the `address`, `health` and `app-health` lines Setup reads. Also: WinSW 2.12's `refresh` exits -1 on a stopped service under a virtual account, so a Repair re-applies the service settings with `sc.exe`. **Resolution:** resolved 2026-12-04 at plan close: the backup-update contract was written with it
- `[2026-11-30 · PENDING · engineer → sprint-planner · plan: self-hosted-foundation · sprint: installer · slice: N2]` fix next (a CI flake): `tests/repo/installer-assemble.test.ts` has file-heavy tests on vitest's default 5 s budget; they timed out on `verify (windows)` in runs 46360994256 and 46363756222 when the runner was slow (433 ms normally, 5024 ms then). Give them `{ timeout: 120_000 }` as N2 did for its own. **Resolution:** 2026-12-03 — the wave 2 fix gave the app-folder tests 120 s (35ee3df, PR #91).
- `[2026-11-30 · PENDING · orchestrator → sprint-planner · plan: self-hosted-foundation · sprint: installer]` fix next (found at the wave 2 check): when Rampart's database stops, every signed-in page, the status page included, shows the older screen "Can't load your session. Check that the API is running, then retry." (`apps/web/src/auth/`, from bdd5302). A shop doesn't know what "the API" is, and the status page can't say what is wrong, though `/api/health` reports `db_unavailable` correctly and Rampart recovers about a second after the database is back. That screen should say in plain words that Rampart can't reach its data, to restart the computer if it lasts, and show Get help. **Resolution:** resolved 2026-12-04 at plan close: F1 (#102): the database-down screen says "Rampart can't reach its data", with Get help, seen in the wave 3 live check
- `[2026-11-30 · PENDING · engineer → human · plan: self-hosted-foundation · sprint: installer · slice: wave 2 fix]` the "Disk is encrypted" tile will probably read "—" (couldn't check) at every real shop. Run as the Rampart service (a non-admin service account in session 0), Windows' shell gives BitLocker protection `0` (unknown) for a disk an administrator reads as `2` (off); only an interactive user gets the real value (`1`, on, on your laptop). The page is honest and fast, never a false OK, and shows the raw value under IT details. Making it readable without admin would need a machine change: Setup could grant `NT SERVICE\Rampart` read access on the WMI namespace `root\cimv2\Security\MicrosoftVolumeEncryption`, and uninstall remove it. Value in use: "—" with the raw value. Not checked on a BitLocker-on PC as the service, since CI runners have no BitLocker. **Resolution:** 2026-12-04 — default recorded: "—" with the raw value; no WMI grant; override anytime (pod-docs/decisions.md)
- `[2026-11-30 · PENDING · engineer → sprint-planner · plan: self-hosted-foundation · sprint: installer · slice: wave 2 fix]` for X2 (docs, wave 3): the PC probe must never auto-load a PowerShell module and never inherit PSModulePath. A trimmed environment without `PSModuleAnalysisCachePath` made every cold PowerShell start analyse every module on the path (18–37 s on windows-latest, the same for a new service account), and a module planted on the caller's path would run in place of Windows' own. Put this in the status feature's "Watch out" and in the brief. **Resolution:** 2026-11-30 — X2 (installer-x2 a01c0a7) put it in `pod-docs/feature-details/status-page.md` and the brief, with the 10 s per part and the BitLocker "—" limitation.
- `[2026-11-30 · BLOCKED · engineer → orchestrator · plan: self-hosted-foundation · sprint: installer · slice: V1]` `tsconfig.json` (no slice's file) must list `playwright.installed.config.ts` in `include`, or `pnpm lint` fails ("was not found by the project service"); V1's file list fixes that file's name. **Resolution:** 2026-11-30 — the human granted `tsconfig.json` to V1 for that one line ("Yes, add it, then shut down").
- `[2026-11-30 · PENDING · engineer → sprint-planner · plan: self-hosted-foundation · sprint: installer · slice: V1]` fix next, in U1's `apps/web/src/pages/wizard/trust-steps.ts`: the Windows steps prepare the shop for SmartScreen ("More info", then "Run anyway") but never mention what CI actually showed. Chromium marks every download as from the internet, so opening the `.cmd` from Explorer first shows "Open File - Security Warning: The publisher could not be verified… Run / Cancel", then Windows' "Do you want to install this certificate? Yes / No". Name both boxes and the answers (Run, then Yes). SmartScreen's own window didn't appear on Windows Server 2025; whether it does on Windows 10/11 needs a person on a real PC. Screenshots: artifact `installed-screens` of run 46389807236. **Resolution:** resolved 2026-12-04 at plan close: F1 (#102): the Windows trust steps name "Open File - Security Warning" → Run, then "Security Warning" → Yes
- `[2026-12-03 · PENDING · engineer → sprint-planner · plan: self-hosted-foundation · sprint: backup-update · slice: R1]` contract conflict (for wave 2, E2 and O1): the contract's `staged.json` uses the key `schema` twice (`{ schema: 1, …, schema: { applied, hash } }`). R1's `installer/setup/restore.ts` reads `schema` as `{ applied, hash }` with no version key, `files` as `[{ sha256, bytes }]`, `tables` as `{ "<table>" | "<schema.table>": rows }`, `backupId` as a uuid and `createdAt` as an ISO date, and ignores unknown keys. E2 must write that shape, or every restore is refused. **Resolution:** 2026-12-03 — O1's `stagedRestoreSchema` matches R1's reader (wave 1 check); passed to E2 at wave 2 dispatch.
- `[2026-12-03 · PENDING · engineer → human · plan: self-hosted-foundation · sprint: backup-update · slice: R1]` when a restore fails and Rampart then can't put everything back as it was, the restore writes `rolled-back` with "Rampart couldn't restore this backup, and couldn't put everything back as it was. Ask your IT helper before using Rampart." The contract has no outcome for this case, and the restore result already has a `failed` state that could be used instead. Value in use: `rolled-back` with that message. **Resolution:** 2026-12-04 — default recorded: `rolled-back` with the "Ask your IT helper" message; override anytime (pod-docs/decisions.md)
- `[2026-12-03 · PENDING · engineer → human · plan: self-hosted-foundation · sprint: backup-update · slice: Q2]` if `key\backup-password` is damaged, Setup's provision step stops with plain words and never makes a new one: backups made with the old password still need it, or the Recovery Sheet. A Repair or update then fails at that step until the file is restored. Value in use: stop, never replace. **Resolution:** 2026-12-04 — default recorded: stop, never replace; override anytime (pod-docs/decisions.md)
- `[2026-12-03 · BLOCKED · engineer → orchestrator · plan: self-hosted-foundation · sprint: backup-update · slice: O1]` growing the status check list to 7 checks and 5 step lists, plus the `link` action kind, breaks four files owned by wave 2 slices, none of them being edited yet: `apps/api/src/ops/status.ts` and `status.test.ts` (A4), and `apps/web/src/pages/status/show-me-how.ts` and `StatusPage.tsx` (U3). **Resolution:** 2026-12-03 — the human chose "Give O1 the 4 files for stand-ins". O1 adds minimal stand-ins, each marked for A4 or U3 to replace: the four new checks read "—", and the step lists are placeholders.
- `[2026-12-03 · PENDING · engineer → sprint-planner · plan: self-hosted-foundation · sprint: backup-update · slice: O1]` for wave 2 (E2, A3, A4): O1 fixed choices the sprint doc left open. Read `apps/api/src/contract/ops.ts` for them:
  - **Engine result shapes:** `run` `{file, backupId, bytes}`, `test` `{backupId, tables, files}`, `relock` `{relocked, current, pending}`, `list` `{backups}`, `stage-restore` `{backupId, rampartVersion, stagedAt}`.
  - **Update result:** `update-result.json`'s `backup` is a file name or null.
  - **Restore answers:** 202 `{state:'staging'}`; `GET /api/ops/backups` and `/restore` are discriminated on `available`.
  - **Recovery Sheet answers:** strict objects, so a stray `words` key fails.
  - **Backup place:** A3 applies the place rules itself and refuses with `backup_place_unusable`.
  - **Audit and wizard:** backup and restore audit events use entity `ops_settings` with the setting's key; the backup wizard steps are marked by A3's own routes, not by `POST /wizard/steps/:step`.
  - **Engine location:** the engine is `dist/backup.js` beside `server.js`, so a source run (`pnpm dev`) answers `internal` for engine commands.

  At the wave check, check N3 and R1 against `updateResultFileSchema`, `restoreResultFileSchema` and `stagedRestoreSchema`. **Resolution:** 2026-12-03 — checked at the wave 1 check (they match); the choices passed to E2, A3 and A4 at dispatch.
- `[2026-12-03 · PENDING · engineer → human · plan: self-hosted-foundation · sprint: backup-update · slice: N3]` if an update works but Rampart can't then delete its safety copy of the database (`rampart_before_update`), for example because Postgres doesn't answer within 60 s, the update counts as failed and Setup rolls back to the previous version. That is safe, because the copy still exists, but it undoes an update that otherwise worked. The other choice is to keep the update and show a warning. Value in use: roll back. **Resolution:** 2026-12-04 — default recorded: roll back; override anytime (pod-docs/decisions.md)
- `[2026-12-03 · PENDING · engineer → sprint-planner · plan: self-hosted-foundation · sprint: backup-update · slice: N3]` for N4 (wave 3): run recover as `<previousDir>\node\node.exe <previousDir>\setup\update.ts recover --data-dir … --app-dir {app}`. With `previousDir: null` in `update.json`, `{app}\setup\update.ts recover` works too. recover also stops RampartPostgres, since the mirror replaces `pgsql\bin\postgres.exe`. The mirror includes Inno's `unins000.*`, so a rollback also restores the previous uninstaller. During prepare the engine runs elevated with `--parent-pid`, and the files it makes take the backup folders' inherited ACLs. **Resolution:** resolved 2026-12-04 at plan close: N4 (#102) runs recover this way
- `[2026-12-03 · PENDING · engineer → sprint-planner · plan: self-hosted-foundation · sprint: backup-update · slice: O1]` for A4 and U3 (wave 2): O1's stand-ins are marked `// stand-in for A4` or `// stand-in for U3`. Replace them:
  - **A4, in `apps/api/src/ops/status.ts`:** `NOT_CHECKED_YET_LINE`, `notCheckedYet()` (the four new checks are always "—"), and the partial `TODOS` that `answerFor` skips.
  - **A4, in `status.test.ts`:** the `NOT_YET` spread.
  - **U3, in `show-me-how.ts`:** the placeholder steps for `backup-drive`, `update-install` and `update-failed`.
  - **U3, a link action:** in `StatusPage.tsx` it is still one button that calls `navigate(action.to)`, because `look/AnswerBlock.tsx` allows only one todo button. U3 decides whether it becomes a real link, which needs `AnswerBlock` changes.
  - **A4's other items:** the setup routes still need adding to `AUTH_LIMITED_ROUTES`, and `ROUTE_MATRIX`'s `onlyInstalled.code` may be `restore_unavailable`. **Resolution:** 2026-12-03 — passed to A4 and U3 at wave 2 dispatch.
- `[2026-12-03 · PENDING · engineer → sprint-planner · plan: self-hosted-foundation · sprint: backup-update · slice: E1]` for E2 (wave 2): the bundles must ship the wordlist. `apps/api/ops/backup/sheet.ts` reads `new URL('./wordlist/eff-large.txt', import.meta.url)`, which in a build is `dist/wordlist/eff-large.txt`. E2 owns `tsup.config.ts` and `assemble.ts`, and must copy `apps/api/ops/backup/wordlist/eff-large.txt` to `apps/api/dist/wordlist/`, for both `server.js` (A3 makes sheets in-process) and `backup.js`. Otherwise making a Recovery Sheet in the installed app fails with ENOENT. E1 proved both outcomes with a tsup bundle. **Resolution:** 2026-12-03 — passed to E2 at wave 2 dispatch.
- `[2026-12-03 · PENDING · engineer → sprint-planner · plan: self-hosted-foundation · sprint: backup-update · slice: E1]` for sprint cui-and-open (third-party notices): the EFF large wordlist is CC BY 3.0 US, and its attribution line is in `apps/api/ops/backup/wordlist/SOURCES.md`. It must go into the shipped notices. **Resolution:** resolved 2026-12-04 at plan close: N1 (#104): the notices carry the EFF wordlist's CC BY 3.0 US attribution, equal to `SOURCES.md`
- `[2026-12-03 · PENDING · orchestrator → sprint-planner · plan: self-hosted-foundation · sprint: backup-update · slice: wave 1 CI]` for wave 2 (A4, U3, E2) and wave 3 (N4): PR #98's `package (windows)` job failed three times, all on tests only that job runs. Wave 2 must head this off:
  - `tests/installed/wizard.spec.ts` (runs only after a real install on CI) checks the Status page. It finds each tile by `STATUS_CHECKS` id and expects backup, backup-test, recovery-sheet and updates to be `na` "Not checked yet". **U2 owns that file** (it already walks the wizard there), so U2 updates the status block too: each tile's expected state on a fresh CI install after all six steps, read from A4's status table (place set and sheet made; no update feed). A4 and U3 don't edit it; any state they settle differently goes to U2 as a NOTE.
  - Any vitest hook that stops a Postgres cluster must pass its own timeout, e.g. `afterEach(…, 120_000)`. pg_ctl allows itself 90 s, and the default 10 s hook limit timed out on the busy Windows runner.
  - Before pushing, grep the CI-only tests for whatever the slice changes (counts, orders, names, paths, routes): `tests/installed/*`, `tests/repo/installer-https`, `installer-setup`, `installer-clean`, `setup-*`. Run the `setup-*` and `installer-folder` files locally with `RAMPART_PACKAGE_DIR` set to the assembled folder as a backslash Windows path; without it they skip silently. **Resolution:** 2026-12-03 — passed to every wave 2 dispatch; N4 gets it in wave 3.
- `[2026-12-03 · PENDING · orchestrator → human · plan: self-hosted-foundation · sprint: backup-update]` gate 6 (escalation-valve): wave 1 PR https://github.com/haophn01/fun-thinking-rampart/pull/98 withheld, one-way door. CI passed on all 9 checks, and GitHub says it can merge.
  - **What's one-way:** each slice writes something to a shop's disk or database that every later Rampart must still read. That is the backup file format and `key\backup-lock.json` (E1); new settings and four result files (O1); the `rampart_backup` login and two password files (Q2); the update runner, which swaps the database back on failure (N3); and the restore, which runs as SYSTEM (R1).
  - **Undo:** no shop gets any of this until a `Setup.exe` carrying it ships in wave 3, so until then, revert this PR's merge commit. Each slice's exact undo is in the PR and in the sprint doc's "Undo commands".
  - **CI needed three test-only wave fixes:**
    - the installed Status test counted 3 tiles, and finds them by id now (fdc86f4, 67edcb7);
    - cleanup hooks that stop Postgres had vitest's 10 s limit, and have 120 s now (b4529c1).
  - **To go on:** merge #98 yourself, or reply "you merge it". Then wave 2 starts (E2, A3, A4, U2, U3). **Resolution:** 2026-12-03 — accepted, PR #98 merged (4861be4) on the human's "you merge it"; wave 1 torn down.
- `[2026-12-04 · PENDING · engineer → human · plan: self-hosted-foundation · sprint: backup-update · slice: A4]` **The backup tile turns NO GO 48 hours after setup if no backup has been made.** The sprint table says it should read "—" ("the first backup is on its way") until the first backup.
  - **Why A4 chose this:** a schedule that has silently died would otherwise show "—" forever.
  - **What the shop sees:** NO GO "No backup has been made yet", with a link to Backups.
  - **Value in use:** NO GO after 48 hours. Say if "—" should stay until the first backup instead. **Resolution:** 2026-12-04 — default recorded: NO GO after 48 hours; override anytime (pod-docs/decisions.md)
- `[2026-12-04 · PENDING · engineer → human · plan: self-hosted-foundation · sprint: backup-update · slice: A3]` **A weekly backup test that fails is retried every hour,** the same rule as backups (the contract doesn't say).
  - **The cost:** each try restores the whole database into a scratch copy, so a backup that always fails its test costs one full restore an hour.
  - **Value in use:** hourly. The other choice is a slower retry, e.g. every 6 or 24 hours. **Resolution:** 2026-12-04 — default recorded: hourly; override anytime (pod-docs/decisions.md)
- `[2026-12-04 · PENDING · engineer → human · plan: self-hosted-foundation · sprint: backup-update · slice: E2]` **A stored file that is missing or changed on disk is left out of the backup.** The backup is still made, and the engine logs `a stored file is missing: <sha>`. The contract is silent on this.
  - **Why:** stopping every backup over one bad file would leave the shop with no backups at all.
  - **The risk:** a restore from that backup lacks that one file, and only the engine log says so.
  - **Value in use:** leave it out, log it, and still back up. The other choice is to fail the backup, which turns the tile NO GO. **Resolution:** 2026-12-04 — default recorded: leave it out, log it, still back up; override anytime (pod-docs/decisions.md)
- `[2026-12-04 · PENDING · engineer → sprint-planner · plan: self-hosted-foundation · sprint: backup-update · slice: E2]` for wave 3 (U4, N4), **must be fixed before the plan completes:** after a restore unlocked with the **backup password**, only `key\backup-password` is staged, as the contract says.
  - **What stays behind:** the PC's old `key\backup-lock.json`, with its old installId, old password key and old sheet.
  - **The effect:** later backups get a password slot whose password is no longer on disk, so they open only with the old Recovery Sheet. Keep-14 also follows the old installId.
  - **What's needed:** someone must reconcile the lock after such a restore, either by staging the backup's lock or by re-locking with the restored password at the first start. **Resolution:** resolved 2026-12-04 in wave 3 (PR #102): N4 stages the backup's own lock with the restored password and no sheet (e2136ed), Setup refuses a staged password without its lock, and the wave fix (f8d36e0) makes the Status tile ask for a new sheet. Proven on CI (installer-backup.test.ts) and in status.test.ts.
- `[2026-12-04 · PENDING · engineer → sprint-planner · plan: self-hosted-foundation · sprint: backup-update · slice: A4]` **for U4 (wave 3):** the restore answers 202 `{state:'staging'}` as soon as the engine prints `unlocked`. Staging and the task start finish after the answer.
  - A task that won't start then shows in `GET /api/ops/restore/result` as `failed` ("Rampart couldn’t start the restore. Nothing was changed."), and `staged\` is removed.
  - A 500 `restore_task_failed` happens only when staging ends without `unlocked`.
  - **U4 must poll `/api/ops/restore/result` while staging, not only `/api/health`.**
  - **Codes with no answer in the contract**, and A4's values:

    | Engine code | Answer |
    |---|---|
    | `backup_damaged` | 404 `backup_not_found` with `details.reason: 'damaged'` |
    | `place_unreachable` | 404 `backup_not_found` |
    | `not_set_up` | 404 `restore_unavailable` |
    | others | 500 `internal_error` with the engine's plain words |
  - **Other behavior to know:**
    - `POST /api/setup/restore` needs `place` in the body.
    - The `/result` states are `idle`, `staging`, `applying`, `restored`, `rolled-back`, `refused` and `failed`.
    - A leftover `restore\staged\` from a killed engine reads as `applying`, and new restores get 409 `backup_busy` until it is removed. **Resolution:** resolved 2026-12-04 in wave 3 (PR #102): U4's Restoring polls /api/ops/restore/result while staging and maps these codes; the live wave check ended on the real "couldn’t start the restore. Nothing was changed."
- `[2026-12-04 · NOTE · engineer → sprint-planner · plan: self-hosted-foundation · sprint: backup-update · slice: A4]` `POST /api/setup/restore` doesn't set `skipCsrf`. It needs none: the guard checks CSRF only when a session exists, and this route answers only while no user exists. The test sends an anonymous POST with no token. Adding `skipCsrf` would break O1's pinned `CSRF_EXEMPT` list in `route-matrix.ts`. **Resolution:** acknowledged 2026-12-04: no change needed; U4 sends the anonymous POST without a token.
- `[2026-12-04 · NOTE · engineer → sprint-planner · plan: self-hosted-foundation · sprint: backup-update · slice: A3]` **A3 creates `key\backup-lock.json` when the first Recovery Sheet is made,** from Setup's `key\backup-password` and a new random `installId`. The contract didn't name an owner. E2's engine only reads it.
  - A missing password file → 409 `backups_not_ready`.
  - An unreadable lock file → 500, and it is never overwritten.
  - **Someday:** `ApiDeps` could carry the master key, which A3 now reads once with `readSecretKey(deps.config)`. **Resolution:** acknowledged 2026-12-04: X3 documented the lock file's owner in backups.md (PR #102); passing the master key in ApiDeps stays a someday.
- `[2026-12-04 · NOTE · engineer → sprint-planner · plan: self-hosted-foundation · sprint: backup-update · slice: E2]` **for N4 and X3:**
  - **The engine log:** the engine's `Details:` go to stderr and to `<dataDir>\backup\engine.log`, rotated at 1 MiB. That log is the one an IT helper reads, since the app's runner discards stderr.
  - **The lock:** an engine lock older than 7 h is taken over even if its pid is alive (a reused pid). The longest command is stopped at 6 h.
  - **An adopted sheet's `createdAt`** is the backup's `createdAt`.
  - **The schema stamp:** `applied` is the number of rows in `drizzle.__drizzle_migrations`, and `hash` is the SHA-256 of their hashes, joined by `\n`.
  - **No root `backup` script:** the root `package.json` has none; `apps/api` has one. **Resolution:** acknowledged 2026-12-04: X3 wrote these into backups.md and the brief (PR #102).
- `[2026-12-04 · NOTE · engineer → sprint-planner · plan: self-hosted-foundation · sprint: backup-update · slice: U2]` **for F1 (wave 3):**
  - `gate.test.tsx`, `status.test.tsx` and `look/gauge.test.tsx` still fake a four-step wizard. They pass because the web counts steps from the api's answer.
  - The helper's-copy button is on the Backups page and the new-sheet done screen, not in the wizard.
  - The installed spec doesn't click Print, because headless printing is risky. **Resolution:** resolved 2026-12-04 in wave 3 (PR #102): F1 moved gate.test.tsx and status.test.tsx to the six-step wizard (gauge.test.tsx has no steps).
- `[2026-12-04 · NOTE · engineer → sprint-planner · plan: self-hosted-foundation · sprint: backup-update · slice: U3]` **for U4 and F1:**
  - **The backup warning strip** shows on every Shell page, including wizard and restore screens inside the Shell.
  - **`link` todos stay one button** calling `navigate(action.to)`, because `look/AnswerBlock.tsx` allows only one todo button.
  - **The update-install steps** name no command for checking the SHA-256 while the feed URL is null. **Resolution:** acknowledged 2026-12-04: U4 and F1 kept one todo button and the strip as described (PR #102).
- `[2026-12-04 · BLOCKED · orchestrator → human · plan: self-hosted-foundation · sprint: backup-update · slice: wave 2 (gate 3, auto-merge-fail)]` **PR #100 isn't merged: `package (windows)` failed twice on the same test, and a re-run didn't clear it.** The other 8 checks pass; GitHub says MERGEABLE, UNSTABLE.
  - **The test:** `tests/repo/installer-https.test.ts` › the Windows file makes this user trust Rampart once Windows asks. Its watcher pressed **Run** on "Open File - Security Warning". Then `smartscreen.exe` started, the `.cmd` never ran (no `cmd.exe`), no "Security Warning" appeared, and the root wasn't trusted within 120 s.
  - **Why it looks like the runner, not wave 2:** wave 2 changes no trust, HTTPS or Caddy file (only `installer/assemble.ts`'s file list); the test is unchanged since 32aa07f. Wave 1's green run (#47288818467) used runner image `windows-2025-vs2026 20261129.326.1`, where Run went straight to `cmd.exe`. Both red runs (#47304564283, attempts 1 and 2) got the older `20261123.321.1`, where SmartScreen steps in and shows nothing the watcher can see.
  - **To resume, pick one:**
    1. **Re-run** the failed job (`gh run rerun 47304564283 --failed`) until it lands on the newer image, then merge with `gh pr merge 100 --merge --match-head-commit 85d00d5`, and `/pod:autopilot` carries on with wave 3 (its context is ready).
    2. **Harden the watcher** (a small test-only change on PR #100): when `smartscreen.exe` holds the file, answer SmartScreen's "More info" then "Run anyway", or skip the double-click part with a plain reason when no SmartScreen window ever shows. This matches F1's planned trust steps ("More info, Run anyway" only if it appears).
  - **The product question behind it:** on a shop PC, SmartScreen may show "Windows protected your PC" for the downloaded `.cmd`; F1 (wave 3) already adds those words to the Windows trust steps. **Resolution:** resolved 2026-12-04 by the human's pick, "Harden the test". The cause was not SmartScreen: the run's screenshot showed "Open File - Security Warning" still open at 20 s after the watcher's Run, so a posted click was lost (`smartscreen.exe` was only its idle helper). bc8649e presses a box again while it stays open. The next run passed on image 20261129.326.1, and its log shows the retry was needed there too (`pressed again: Open File - Security Warning (Run, try 2)`), so wave 1's green run was luck. PR #100 merged as 178f341. One-way slices E2 and A4 merged under the decision of 2026-12-04 (autopilot may merge one-way wave PRs).
- `[2026-12-04 · NOTE · engineer → sprint-planner · plan: self-hosted-foundation · sprint: backup-update · slice: X3]` **N4's and U4's parts of the docs come from the contract, not the code.**
  - **Files:** `updates.md`, `installed-mode.md` and `backups.md`'s restore screens.
  - **N4's tests:** `installed-mode.md` and `updates.md` cite two `installer-setup.test.ts` tests by name. If N4 renames either, `docs-installed.test.ts` goes red.
  - **Values in use, not yet confirmed by the human:** the NO GO after 48 h, the hourly test retry and the skipped missing file are written as they are now, in `backups.md` and `status-page.md`. Update them if the human changes them.
  - **SECURITY.md:** the stale "Setup refuses an upgrade" gap is removed, and prettier realigned the STRIDE table. **Resolution:** resolved 2026-12-04 at plan close: acknowledged; `docs-installed` stays green on the plan head, and the three values are recorded as decisions
- `[2026-12-04 · NOTE · engineer → sprint-planner · plan: self-hosted-foundation · sprint: backup-update · slice: U4]` **The restore screens' behavior choices:**
  - **Results:** Restoring ignores a finished `/api/ops/restore/result` whose `at` equals the one read before the POST, so an earlier restore's result isn't taken for this one.
  - **Slow restores:** after 20 minutes it says "taking longer than it should… ask the person who helps you" and keeps polling. The task's limit is 2 h.
  - **Damaged backups** are hidden from "Which backup?".
  - **Styles:** the Restore button and the Setup page's offer use `restore.module.css`. The backups and auth CSS weren't U4's.
  - **Unproven:** the real api, task and restart path is proven only by N4's CI. **Resolution:** resolved 2026-12-04 at plan close: acknowledged; the real path is proven by N4's CI on #102
- `[2026-12-04 · NOTE · engineer → sprint-planner · plan: self-hosted-foundation · sprint: backup-update · slice: F1]` **F1 edited test fakes outside its owned list.**
  - **Why:** dropping the gate's https condition makes every admin ask `GET /api/ops/wizard`. Every fake that 404'd it blocked the app, and 224 tests failed until the fakes answered `{required:false, steps:[], finishedAt:null}`.
  - **The files:**
    - `api/client.test.ts`
    - `pages/ssp/kit/testing.tsx`
    - `shell/backup-warning.test.tsx`
    - the assessment, dashboard, evidence, poam and settings tests
    - the forms, lock-screen and sign-in-notice tests
    - `look/inspection.test.tsx`
  - **The planner should list `pages/ssp/kit/testing.tsx`-style shared fakes** in any slice that changes what the Shell asks on load.
  - **Behavior:**
    - the database-down screen asks `/api/health` once on mount;
    - a 409 `wizard_incomplete` now shows "One more step comes first." above every step;
    - the Windows trust steps name "Open File - Security Warning" → Run, then the second "Security Warning" → Yes, with SmartScreen's More info → Run anyway only if it shows. **Resolution:** resolved 2026-12-04 at plan close: acknowledged; the advice stands for later plans
- `[2026-12-04 · NOTE · engineer → sprint-planner · plan: self-hosted-foundation · sprint: backup-update · slice: N4]` **N4's lock reconcile, and what follows from it:**
  - **The lock it stages:** a restore opened with the backup password now stages the backup's own lock: the backup's installId, the restored password under the backup slot's own id and salt, and `sheet: null` (`apps/api/ops/backup/stage.ts`).
  - **The refusal:** `installer/setup/restore.ts` refuses a staged password without its lock.
  - **After such a restore,** backups wait for a new Recovery Sheet. The wave fix (f8d36e0) makes the Status tile say "Backups are waiting for a new Recovery Sheet". Making the sheet re-locks the old backups to it.
  - **CI:** the new `backup-update (windows)` job builds its own Setup.exe files, versions 1, 2 and 2 failing at `rampart`. `installer-setup`'s install checks now install version 2.
  - **"Backup started" timing:** Back up now's "Backup started" audit event is written while the backup runs, so that backup may or may not hold it.
  - **"Too old to update"** is checked only in the script's text. **Resolution:** resolved 2026-12-04 at plan close: acknowledged
- `[2026-12-04 · PENDING · engineer → human · plan: self-hosted-foundation · sprint: backup-update · slice: N4]` **After a restore with only the backup password, backups stop until someone makes a new Recovery Sheet.**
  - **Why:** the sheet's words were never typed on this computer.
  - **What the shop sees:** the Status page says "Backups are waiting for a new Recovery Sheet", and its todo opens the sheet's page.
  - **Value in use:** wait for a new sheet. The other choice is to keep backing up locked to the password alone, with no sheet, until one is made. **Resolution:** 2026-12-04 — default recorded: wait for a new sheet; override anytime (pod-docs/decisions.md)
- `[2026-12-04 · PENDING · sprint-planner → human · plan: self-hosted-foundation · sprint: cui-and-open]` **Four questions before the public release.** None blocks a slice; each has a safe default in use:
  1. **Does `pod-docs/` go into the public repo?** Default: left out of the snapshot. H1's report recommends, and lists the tests that read `pod-docs/`.
  2. **The 7(b) wording, and `AGPL-3.0-only` vs `-or-later`.** Default: the sprint doc's wording and `-only`. Review before publishing; publishing isn't in this sprint.
  3. **How the LGPL source for `libintl-9.dll`/`libiconv-2.dll` is offered.** Default: the notices give the exact upstream source links and SHA-256, and invent no offer text. Settle it before any `Setup.exe` goes to anyone, with the Visual C++ runtime entry.
  4. **Caddy's compiled-in Go modules.** Default: a link to Caddy's release SBOM, not shipped licence texts. Confirm that's enough before release. **Resolution:** 2026-12-04 — default recorded: the four public-release defaults as listed; override anytime (pod-docs/decisions.md)
- `[2026-12-04 · PENDING · sprint-planner → human · plan: self-hosted-foundation · sprint: cui-and-open]` **Shop-facing defaults in cui-and-open** (override anytime):
  - CUI files can be turned on only in an installed Rampart.
  - "The stricter checklist" shows when the option is turned on and while it stays on, and the hardening guide repeats it.
  - Turning it off keeps existing CUI files readable.
  - The credit footer is on signed-in pages, and About is at `/about`, not in the nav.

  **After the sprint, you run the move runbook** (`docs/runbook-move-to-installer.md`). No agent touches your live install. **Resolution:** 2026-12-04 — default recorded: the CUI files defaults as listed; the move runbook is yours to run; override anytime (pod-docs/decisions.md)
- `[2026-12-04 · PENDING · engineer → human · plan: self-hosted-foundation · sprint: cui-and-open · slice: X2]` **Two wordings to read before publishing:**
  1. **FIPS:** sealed CUI files use AES-256-GCM through standard Node, which has no FIPS-validated module on Windows. `docs/hardening-guide.md` and `docs/ssp-rampart.md` (version B) tell the shop to settle it with its C3PAO and never to claim it.
  2. **The helper's sheet copy:** a helper holding a Recovery Sheet copy can restore a backup, which holds the key and every file. With CUI files on, that is access to CUI. The helper guide, the ESP text and the SSP text say to list the helper in the personnel and media controls, or to keep both copies in the shop. The wizard's "print two copies, one for your helper" wording may want a CUI-files-on variant (a later sprint). **Resolution:** 2026-12-04 — default recorded: the docs' FIPS and helper-copy wording; a CUI-on variant of the wizard's two-copies step is someday; override anytime (pod-docs/decisions.md)
- `[2026-12-04 · NOTE · engineer → sprint-planner · plan: self-hosted-foundation · sprint: cui-and-open · slice: X2]` **The helper and assessor docs:**
  - `docs/esp-helper.md` leaves the question of whether a helper counts as an ESP to the shop and its assessor. Its rows: 8 are Organization and 6 are Shared, and none is ESP.
  - SECURITY.md's "No encryption at rest" gap now names CUI files as the one exception.
  - `TRADEMARKS.md` is cited nowhere, and a test guards that.
  - The screen is named "Settings, CUI files", matching W1's panel. **Resolution:** resolved 2026-12-04 at plan close: acknowledged
- `[2026-12-04 · NOTE · engineer → sprint-planner · plan: self-hosted-foundation · sprint: cui-and-open · slice: W1]` **CUI screens:**
  - **Policies:** `PoliciesPage.tsx` still says "Don't upload CUI…". That is right, since policies never hold CUI; only the Evidence banner follows the option.
  - **`e2e/smoke.spec.ts`** runs in local mode, where the option reads off, so its "no Upload a file on a CUI card" check still holds.
  - **Settings sections:** for admins there are now 5, and CUI files is the fourth.
  - **Not exercised in a browser:** the contributor and 409 paths (unit-tested only). **Resolution:** resolved 2026-12-04 at plan close: acknowledged
- `[2026-12-04 · NOTE · engineer → sprint-planner · plan: self-hosted-foundation · sprint: cui-and-open · slice: X1]` **The shop's docs:**
  - **The old Docker appendix stays in `USER-GUIDE.md`.** `## Appendix: for your IT administrator` is pinned by `runbook.test.ts` and cited by the move and SQLite runbooks. `## Details for your IT helper` (the installed Rampart) sits before it.
  - **Setup's steps** in the install guide come from `Rampart.iss` and were never run on a PC.
  - **`features.md`** needs rows for CUI files and About; that is the reporter's job at plan complete.
  - **X1's "planned file" allowances** in its two citation tests were removed by the wave 2 fix: every file they named now exists. **Resolution:** resolved 2026-12-04 at plan close: acknowledged; the features.md rows are written at the plan's close-out, and the Docker appendix stays until your install has moved
- `[2026-12-04 · PENDING · orchestrator → human · plan: self-hosted-foundation · sprint: backup-update]` one-way door in PR #100 — E2 deletes the shop's own backups beyond 14 daily, and A4 lets anyone on the network restore a backup they hold the words for before the first admin exists. **Resolution:** accepted 2026-12-04 under the decision "Autopilot may merge one-way wave PRs" (pod-docs/decisions.md); merged as 178f341
- `[2026-12-04 · PENDING · orchestrator → human · plan: self-hosted-foundation · sprint: backup-update · slice: N4]` one-way door in PR #102 — Setup.exe updates in place with rollback, registers the SYSTEM restore task, and its uninstall can delete all of a shop's data when "Also delete" is ticked. **Resolution:** accepted 2026-12-04 under the decision "Autopilot may merge one-way wave PRs" (pod-docs/decisions.md); merged as 93645b4
- `[2026-12-04 · PENDING · orchestrator → human · plan: self-hosted-foundation · sprint: cui-and-open · slice: C1]` one-way door in PR #103 — migration 0003 lets CUI evidence hold files, sealed with the install's master key, which older code can't read. **Resolution:** accepted 2026-12-04 under the decision "Autopilot may merge one-way wave PRs" (pod-docs/decisions.md); merged as b44b563
- `[2026-12-04 · NOTE · reviewer → reporter · plan: self-hosted-foundation]` **`pod-docs/features.md` has no row for this plan's features:** the wizard, Status, Backups and the Recovery Sheet, restore, CUI files, About and the credit, and Get help. Without them, the plan-end check won't catch a later plan that breaks them. **Resolution:** resolved 2026-12-04 at close-out: the plan report added 9 rows (installed mode and Setup.exe, the wizard, Status, Backups and the Recovery Sheet, restore, updates, CUI files, About and the credit, Get help) and the restore, about-and-credit and get-help feature details
- `[2026-12-04 · NOTE · orchestrator → human · plan: self-hosted-foundation]` plan self-hosted-foundation complete — final PR https://github.com/haophn01/fun-thinking-rampart/pull/105, review pass, 23 open entries sorted in the hand-back (5 before hosting plus 2 from the reviewer, 3 fix next, 13 someday); 15 agent defaults recorded in pod-docs/decisions.md. Report: `pod-docs/reports/self-hosted-foundation.html`. **Resolution:** 2026-12-05 — final PR merged (#105, a0cf089)
- `[2026-12-04 · PENDING · orchestrator → human · plan: self-hosted-foundation]` gate 6 (escalation-valve): final plan PR https://github.com/haophn01/fun-thinking-rampart/pull/105 withheld, by your decision of 2026-12-04 ("Wave PRs, hold final"). The plan carries one-way doors (the key lock, migrations 0002 and 0003, the backup format, Setup's update, restore and uninstall), and merging into `main` is yours. Review: pass. Merge it with a merge commit when you're ready. **Resolution:** 2026-12-05 — final PR merged (#105, a0cf089)
- `[2026-11-30 · PENDING · engineer → sprint-planner · plan: self-hosted-foundation · sprint: shop-mode · slice: P1]` someday: `logger.ts` doesn't export its database-error rule, so `apps/api/src/auth/mfa/cli.ts` reaches it by logging the error to a captured stream and reading the `err` fields back (`asLogged`). Export a `describeDatabaseError` from `logger.ts` and use it in the CLIs. **Sorted (2026-12-04):** someday. **Resolution:** 2026-12-05 — already fixed in 2373c83 (found by beta-safety's sprint-planner and G1)
- `[2026-12-03 · PENDING · engineer → sprint-planner · plan: self-hosted-foundation · sprint: backup-update · slice: R1]` someday (a later sprint): if the PC loses power in the middle of a restore, after the live database was renamed, the data sits safely in `rampart_before_restore`. But Rampart won't start, and nothing recovers it automatically: the next restore refuses, and someone must run the undo commands by hand. A journal and a recover step would fix it. **Sorted (2026-12-04):** fix next: a restore journal and a recover step for a power loss mid-restore. **Resolution:** 2026-12-05 — fixed by plan beta-install: the restore journal and its recover step (J1, PR #106); CI cuts a real restore at each of its 8 steps (PR #109)
- `[2026-12-04 · NOTE · engineer → sprint-planner · plan: self-hosted-foundation · sprint: cui-and-open · slice: C1]` **What C1 leaves for the others:**
- `[2026-12-04 · NOTE · engineer → sprint-planner · plan: self-hosted-foundation · sprint: cui-and-open · slice: H1]` **`tests/repo/public-snapshot.test.ts` now runs in `pnpm verify`.**
- `[2026-12-04 · NOTE · engineer → sprint-planner · plan: self-hosted-foundation · sprint: cui-and-open · slice: G1]` **G1's notes for the other slices:**
- `[2026-12-04 · NOTE · engineer → sprint-planner · plan: self-hosted-foundation · sprint: cui-and-open · slice: M1]` **M1's notes:**
- `[2026-12-04 · PENDING · reviewer → human · plan: self-hosted-foundation]` **Setup restore takes any path before the first admin exists** (`apps/api/src/ops/restore-routes.ts:124-147`). Any client on the LAN can name an `X:\…` or `\server\share\…` folder. The server then connects to that share as its service account, which can leak its NTLM login, and the answers show whether a folder exists. It is the same window as the open setup page, and #105's Door line names it. Fix: limit setup restore to the drives `listDrives` reports, or to loopback. **Sorted (2026-12-04):** before hosting (before any Setup.exe goes to a shop or the repo goes public). **Resolution:** 2026-12-05 — fixed by plan beta-install: before the first admin exists, setup restore answers only this computer and reads only its own drives (P1, PR #106)
- `[2026-12-04 · PENDING · engineer → human · plan: self-hosted-foundation · sprint: cui-and-open · slice: H1]` **Before anything goes public:**
- `[2026-12-04 · PENDING · engineer → human · plan: self-hosted-foundation · sprint: cui-and-open · slice: G1]` **Review before publishing:**
- `[2026-12-04 · PENDING · engineer → human · plan: self-hosted-foundation · sprint: cui-and-open · slice: N1]` **Before publishing, re-check the notices' outside facts:**
