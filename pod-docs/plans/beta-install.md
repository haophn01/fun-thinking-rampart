# Plan: Beta install — safe on my own PC

_Generated: 2026-12-05 · Status: active_

Port base: 3200

<!-- autopilot-run: started=2026-12-05T09:15:25Z sprints=0 waves=0 -->

## Goal
Make Setup.exe safe for its first real install: on the human's own daily Windows PC, next to their own Postgres and Norton, with their real data. When the plan is done:
- a restore survives a power cut;
- the installed app passes a security pass;
- Setup checks the PC before it changes anything, and uninstalls cleanly;
- the install guide says how to check the download and exactly what Setup changes;
- moving the human's own Docker install onto Setup.exe has been rehearsed on a copy.

## Why
- **Where things stand:** plan self-hosted-foundation built Setup.exe, but it has only ever run on CI's Windows runners. The human is about to install it on the PC they use every day and move their own Rampart data onto it.
- **The direction (2026-12-05):** the public release is on hold. The next step is a beta the human tests and uses themselves, made safe and secure first. AI features come in the plan right after this one.
- **Success:**
  - The human installs Setup.exe on their daily PC, and nothing they already run is touched: Postgres 14 on 5432, Norton, other services.
  - The human uses the installed beta with real data, and can back it up, restore it and uninstall it without surprises.
  - Every claim in **Verification** is proven by a test or a CI job, not only by a hand check.
- **Constraints:**
  - The production standard: Rampart is a real product with paying customers.
  - CI stays required.
  - The look is unchanged.
  - **The human's rule (2026-12-05): "don't break my computer or invite hackers".** Every change to what Setup does on a PC is proven on CI's clean Windows first, every network-facing change is listed in the install guide, and anything that would open more of the PC to the network is a one-way door the human approves.
  - Agents never touch the human's running Docker install (compose project `rampart-install`), `apps/api/data/`, or their Postgres service.
  - No agent installs a Windows service, task or firewall rule on this machine. Setup does those on a clean Windows runner in CI.
  - The build starts after the usage week resets on 2026-12-06.

## Scope
**In scope:**
- **Restore safety:**
  - a restore journal, so a power cut in the middle of a restore recovers on the next start to either the old data or the new, never a half-restored database (the queue's "fix next" entry from R1);
  - before the first admin exists, a restore is accepted only from the PC Rampart runs on, and only from folders on its own drives, never a network path. Today anyone on the network can restore in that window (A4's one-way door, narrowed).
- **The security pass on the installed app:**
  - CSP and security headers on every page Caddy or the API serves, not just `/api`;
  - the key file stays locked;
  - no secret ever reaches a log: database passwords, the master key, Recovery Sheet words or session tokens;
  - app pages are reachable over HTTPS only.
- **Nothing on this PC is opened to the network beyond one port:**
  - Postgres, the API and Setup's helpers listen on the PC itself (loopback) only, and Postgres accepts loopback logins only;
  - the one network-facing port is Caddy's HTTPS port;
  - Setup's firewall rule stays TCP on that port, for `caddy.exe`, on the private profile only, and now also from the local subnet only;
  - before the first admin exists, making the first admin is accepted only from the PC itself, as the restore is. Today anyone on the network could claim the admin account in that window.
- **Setup's pre-install check:** before Setup changes anything, it checks the PC. It finds an existing Postgres on 5432 (and never stops or reuses it), Windows' reserved port ranges, a port already in use, and antivirus that re-signs loopback TLS (Norton). Then it either picks a safe choice or stops with one plain sentence and changes nothing.
- **A clean uninstall:**
  - without "Also delete", only the data folder and the backup place remain;
  - with it, nothing remains: no service, scheduled task, firewall rule, folder, registry key or database login;
  - CI proves both.
- **"Check before you trust it"** in `docs/install-guide.md`:
  - how to check the download's SHA-256;
  - what the SmartScreen "unknown publisher" warning means, for an unsigned beta;
  - the full list of what Setup changes on the PC. A repo test keeps that list equal to `Rampart.iss` and Setup's steps.
- **Rehearse the move off Docker:** `docs/runbook-move-to-installer.md` is run end to end in CI on a copy made in the Docker install's export format, and its data counts must match. The human runs the real move themselves, and an agent never does.

**Out of scope:**
- **The public release:** the public repo, signing, the website, the name check, the domain, DCO or CLA, the export-control check, an LLC, and website terms. These are parked in `pod-docs/ideas/publish-and-signing.md`, for the human and a lawyer.
- **AI features:** the next plan, `local-ai`. Its decisions are already recorded (see Key decisions).
- **Switching the VC++ runtime** to Microsoft's official redistributable package. It's a before-public item.
- **The Mac, iPhone and Android trust steps on real devices,** and the other "before hosting" and "someday" items in the queue.
- **Any new screen or new look.**

## How it fits together

**Parts:**

| Part | New or changed | Where (existing folder or module) | Does |
|------|----------------|-----------------------------------|------|
| Pre-install check | new | `installer/setup/` | Checks ports, an existing Postgres and loopback TLS before Setup changes anything; picks a safe choice or stops with one sentence |
| Setup.exe | changed | `installer/inno/`, `installer/setup/` | Runs the pre-install check first; its uninstall removes everything it made (or keeps only the data when asked) |
| Restore journal | new | `apps/api/ops/backup/` | Writes each restore step to a journal in the data folder before doing it |
| Restore step | changed | `apps/api/ops/backup/`, `apps/api/src/ops/` | Recovers from the journal on start; before the first admin, takes requests only from this PC, and only local folders |
| Security headers | changed | `apps/api/src/security/`, `installer/caddy/` | CSP and security headers on every page; HTTPS only for app pages |
| Network exposure | changed | `installer/setup/`, `installer/caddy/`, `apps/api/src/` | Loopback-only listeners, a firewall rule scoped to the local subnet, and first-admin setup from this PC only |
| Log guard | changed | `apps/api/src/logger.ts`, `apps/api/ops/` | Redacts every secret before a line is written |
| Install guide | changed | `docs/install-guide.md` | "Check before you trust it": SHA-256, SmartScreen, what Setup changes |
| Move rehearsal | changed | `docs/runbook-move-to-installer.md`, CI | Runs the move on a copy in CI and checks the counts |
| CI proof | changed | `.github/workflows/pod-ci.yml` | Clean-Windows jobs for the check, the uninstall, the power-cut restore and the move |

**How they connect:**

```mermaid
flowchart LR
  Setup[Setup.exe] -->|runs first| Check[Pre-install check]
  Check -->|safe ports, or stop| Setup
  Setup -->|installs| App[Installed Rampart]
  App -->|restore request| Restore[Restore step]
  Restore -->|each step first| Journal[(Restore journal)]
  App -->|on start| Recover[Recover from journal]
  Recover -->|reads| Journal
  App -->|every page| Headers[Security headers]
  App -->|every log line| Guard[Log guard]
  Guide[Install guide] -.->|lists what| Setup
  CI[CI proof] -->|tests| Setup
  CI -->|tests| Restore
  CI -->|rehearses| Move[Move off Docker runbook]
```

**Main flow:** the human installs the beta on their daily PC.

```mermaid
sequenceDiagram
  actor Human
  participant Guide as Install guide
  participant Setup as Setup.exe
  participant Check as Pre-install check
  participant App as Rampart
  Human->>Guide: Check before you trust it (SHA-256, SmartScreen)
  Human->>Setup: run
  Setup->>Check: ports, Postgres on 5432, loopback TLS
  Check-->>Setup: safe port choices (or stop with one sentence, nothing changed)
  Setup->>App: install services, own database, data folder
  Human->>App: first admin, wizard, Recovery Sheet
  Human->>App: restore a backup
  App->>App: journal each step, then restore
  Note over App: power cut → next start recovers from the journal
```

**Data:**
- **The restore journal:** one small file in the data folder, written by the restore step and read on start.
- **Nothing else new** is stored. There's no migration, and the backup format is unchanged.

## Sprint sequence

| Sprint | Goal | Status | Depends on |
|--------|------|--------|------------|
| beta-safety | The restore journal and recovery, first admin and restore from this PC only, loopback-only listeners and the tighter firewall rule, the security headers on every page, HTTPS only, and the log guard | planned | — |
| beta-on-my-pc | The pre-install check, the clean uninstall, "Check before you trust it", and the move rehearsal, proven on a clean Windows in CI | planned | beta-safety |

## Look
The human kept the app's look, **C · Inspection**, unchanged ([cmmc-l2-grc](cmmc-l2-grc.md#look), with self-hosted-foundation's gauge-panel layout B): "Reuse your existing look". This plan adds no new screen. Any new message, such as a refused restore or Setup's stop sentence, uses the existing components and words.
- **Thesis:** one answer you can read across the room.
- **Palette:** Vellum `#F2F1EC` background, Sheet `#FFFFFF` surfaces, Ink `#111111` text, Graphite `#6B6B66` muted, Signal Red `#E10600` NO GO and the primary button, Draft Blue `#1F4BFF` GO.
- **Type:** Space Grotesk 700 for display, Inter 400/500/600 for body, Space Mono for IDs and GO / NO GO; self-hosted; the smallest text is 16 px.
- **Layout:** unchanged. The Status page is the answer block over the gauge tiles; the wizard is one question per screen.
- **Signature detail:** the full-width answer block.
- **Rules out:** colours beyond the six, dark mode, rounded cards, shadows, gradients, default browser controls, and technical words on the main screens.
- **Draft:** `pod-docs/design-drafts/self-hosted-foundation-look.html` (layout B picked).

## Key decisions
- **The public release is on hold.** This plan is a beta for the human's own PC (the human, 2026-12-05). Research: `pod-docs/research/name-legal-ai.md`.
- **One plan or two:** two plans in a row. This beta first, then `local-ai`, so the beta is reviewed and merged before the AI work starts.
- **The name stays "Rampart" for the private beta.** The name check, the domain and the legal list wait for the public release. The research found live software uses of "Rampart" (rampart.dev, Rampart AI, Rampart Communications), and the USPTO status is unverified.
- **The VC++ runtime stays bundled** for the beta (the human's own machine). Switching to Microsoft's official redistributable is a before-public item, as Microsoft recommends it.
- **The move off Docker:** agents rehearse it on a copy in CI, and the human runs the real move.
- **The look is reused** unchanged.
- **The `local-ai` plan's decisions (recorded now, in `pod-docs/decisions.md`):**
  - AI is local only, through Ollama on the same PC, and off until an admin turns it on;
  - Rampart detects an installed Ollama and guides the human to install it, and Setup never bundles it;
  - the model sees only the NIST requirement text and the shop's own short answers, never uploaded files;
  - the first feature is SSP narrative drafts, made as overnight background jobs, each marked "AI draft — not reviewed" until a person accepts it;
  - the plan starts by benchmarking 3–4B models on the human's PC.
- **(default) Making the first admin, like a pre-admin restore, is accepted only from the PC itself.** The first-run wizard opens on that PC.
- **(default) The firewall rule adds `remoteip=localsubnet`.** A shop reaching Rampart over a VPN or another subnet adds its own rule; the install guide says how.
- **(default) The pre-install check never stops, reuses or reconfigures an existing Postgres.** Rampart always gets its own server on its own port.
- **(default) When a needed port is taken or reserved,** Setup picks the next free port in its own range and says which. It stops only if none is free.
- **(default) A restore interrupted by a power cut goes back to the old data,** kept as `rampart_before_restore`, unless the journal shows the new data finished. The Status page then says what happened in one sentence.
- **(default) Before the first admin exists, `/api/setup/restore` answers** only requests from the PC itself (loopback), and only for folders on its local drives, never a network path. The first-run wizard opens on that PC, so a new-computer restore still works.

## Known risks
- **The human's PC differs from CI's runners** (Norton, Postgres 14, reserved ports): the pre-install check is tested on a runner set up with a Postgres on 5432 and a reserved range, and the guide says what to send back if Setup stops.
- **An unsigned Setup.exe triggers SmartScreen:** the guide explains it, and the SHA-256 check is the trust step until signing comes with the public release.
- **The restore journal is new one-way state** that every later Rampart must read: its format is versioned from the start, and it's flagged as a one-way door in its PR.
- **Uninstall "Also delete" removes a shop's data:** it keeps its existing confirmation, and CI proves that without the tick the data stays.
- **A security header can break a page,** for example a CSP blocking a font or the QR code: the installed-mode browser checks open every page with the headers on.

## Open questions
- None from the interview. The VC++ licensing for a public build, the LGPL source offer and the export check are for the public-release plan.

## Verification
1. A restore interrupted at each step (simulated in CI on a clean Windows) recovers on the next start to the old data or the completed new data, never a half-restored database, and the Status page says which.
2. Before the first admin exists, a restore request from another computer, or naming a network path, is refused with a plain message. Tests cover both.
3. Every HTML page and API response of the installed app carries CSP and the security headers, and app pages aren't served over plain HTTP. Tests cover this, and the installed-mode browser check opens every page with no CSP errors.
4. After a full CI run of install, wizard, backup, restore and uninstall, no log file contains the database password, the master key, a Recovery Sheet word or a session token.
5. On a clean Windows runner with a Postgres already on 5432 and a reserved port range, Setup installs without changing that Postgres, and says which ports it used. With every port taken, it stops with one sentence and changes nothing.
6. An uninstall without "Also delete" leaves only the data folder and the backup place. With it, nothing remains: no service, task, firewall rule, folder, registry key or database login. CI proves both.
7. `docs/install-guide.md` has "Check before you trust it" with the SHA-256 steps, the SmartScreen explanation and the list of what Setup changes. A repo test fails if that list and Setup's steps differ.
8. CI runs `docs/runbook-move-to-installer.md` on a copy made in the Docker install's export format, and the record counts match after the move.
9. After an install on a clean Windows runner, the only port listening on a non-loopback address is Caddy's HTTPS port. Postgres accepts loopback logins only, and CI checks both.
10. CI reads back Setup's firewall rule: TCP on Caddy's HTTPS port only, for `caddy.exe`, on the private profile, from the local subnet. There's no rule on the public profile.
11. Before the first admin exists, a request to make the first admin from another computer is refused. A test covers it.
