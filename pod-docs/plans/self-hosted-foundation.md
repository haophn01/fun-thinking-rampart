# Plan: Self-hosted foundation: Rampart on a shop's own Windows PC

_Generated: 2026-11-30 · Status: active · Grilled-with: pod (fast)_

Port base: 3200
<!-- autopilot-run: started=2026-11-29T14:38:34-08:00 sprints=1 waves=3 -->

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
| installer | `Setup.exe` with services, firewall, local HTTPS and trust; first-run wizard; status page (look B); Get help | planned | shop-mode |
| backup-update | Envelope-encrypted backups with the Recovery Sheet, restore test, restore, re-lock, yearly check; updates with rollback; Check for updates; uninstall | planned | installer |
| cui-and-open | Encrypted CUI files, hardening guide and SSP/ESP texts, licence and 7(b) credit, DCO, trademark draft, notices, history audit; the human's install moved | planned | backup-update |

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
