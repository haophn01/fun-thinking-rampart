# Sprint: Beta on my PC: the pre-install check, the clean uninstall, "Check before you trust it", and the move rehearsal, proven on a clean Windows in CI

_From plan: pod-docs/plans/beta-install.md · Slug: beta-on-my-pc · Status: active · Generated: 2026-12-05_

## Status board

| Wave | Slice | Title | Branch | PR | Status | Confidence | Depends on |
|------|-------|-------|--------|----|--------|------------|------------|
| 1 | K1 | The pre-install check: read the PC, pick safe ports or stop, never listen beyond loopback | beta-on-my-pc-k1 | https://github.com/haophn01/fun-thinking-rampart/pull/111 | done | medium | — |
| 1 | U1 | The clean uninstall, the leftover scan, and the beta-pc CI job | beta-on-my-pc-u1 | https://github.com/haophn01/fun-thinking-rampart/pull/111 | done | high | — |
| 2 | C1 | Setup runs the check first; proven beside a Postgres on 5432 and with every port taken | beta-on-my-pc-c1 | [#114](https://github.com/haophn01/fun-thinking-rampart/pull/114) | done | medium | K1, U1 |
| 2 | M1 | The move rehearsal: the runbook's own blocks on a copy, in CI | beta-on-my-pc-m1 | [#114](https://github.com/haophn01/fun-thinking-rampart/pull/114) | done | medium | U1 |
| 2 | X1 | Docs: "Check before you trust it", what Setup changes, the README and the brief | beta-on-my-pc-x1 | [#114](https://github.com/haophn01/fun-thinking-rampart/pull/114) | done | medium | K1, U1 |

## Shared contract

Every earlier contract (beta-safety and before) still holds, except where this section changes it.

### Where things stand
- **Queue:** no pending `BLOCKED`. **Taken here:** M1's runbook `$Branch` (fix next) by M1; the reviewer's "moving your own install" (fix next): agents rehearse it on CI (M1), and the human still runs the real move.
- **Not here:** Q1's `runTool` relative-path guard (someday), X1's untested VPN rule and scram recipe (before hosting), and every other before-hosting and someday entry.
- **Deviations from the plan, with the reasons:**
  - **`ports pick` stops listening on all addresses while it picks** (beta-safety E1 kept that bind). A listen on all addresses from Setup's `node.exe` can make Windows ask whether to let `node.exe` through its firewall. "Allow" would add a rule that outlives Rampart. `netstat` already lists every listener on any address, and Caddy's own start still fails Setup in plain words if the port is taken.
  - **The move rehearsal's Docker install is a stand-in.** Windows runners can't run Linux containers. The stand-in has the same data in the same shape: Postgres 17 (`--locale=C`, UTF8) signed in to as its superuser, a key file, and a folder file store (`STORAGE_PATH`) in place of RustFS. The export reads both through the same `FileStore`. The runbook's Docker blocks and its download are held by `runbook-move.test.ts`, not run.
  - **What stays after uninstall:**
    - Without "Also delete", `HKLM\SOFTWARE\Rampart\DataDir` stays too. It records where the data is, so a reinstall finds it, as today.
    - Both kinds keep the backup place, Setup's own logs in the TEMP folder of the account that ran it, and the Visual C++ runtime, which other programs share.
  - **"No database login":** Rampart's logins exist only in its own Postgres, inside the data folder. CI checks that another Postgres on the PC gains none.
- **Planner defaults (override anytime):**
  - the check runs before the welcome page, and a stop exits 1, like the other "Setup changed nothing" refusals;
  - an antivirus that re-signs loopback TLS is logged, and Setup goes on. Setup never changes the antivirus;
  - a PC whose reserved ranges or listeners can't be read stops Setup;
  - the runbook's `$Branch` is `main`, since the human merges the plan's final PR before the real move.
- **Human answers in use:**
  - standing consent to merge this plan's one-way wave PRs when CI is green;
  - port base 3200;
  - this PC is the human's daily machine (see Conventions).

### The pre-install check (K1 builds it; C1 wires it into Setup)
- **The command:** `installer/setup/check.ts run --data-dir <dir>`. It follows `run.ts`'s rules: `node:` imports only, Windows tools by absolute path, and on exit 1 one `rampart-setup check.ts run: <plain words>` line, then `Details:` lines.
- **It only reads.** These are its only tools, each by `systemTool`:
  - `netsh interface ipv4 show excludedportrange protocol=tcp`;
  - `netstat -a -n -o`;
  - `tasklist /FI "PID eq <n>" /FO CSV /NH`, only for a listener on 5432.

  It also reads `<dir>\config\install.json` when it's there. It never:
  - writes a file, a registry value or an environment variable;
  - runs any other program;
  - connects to any port but its own TLS probe;
  - listens anywhere but `127.0.0.1`.
- **Ports:**
  - The check and `ports pick` share one reader (`readPortFacts`: reserved ranges, and listeners with their pids) and `pickPorts`, so they pick the same ports.
  - Candidates are bind-checked on `127.0.0.1` only, `https` included.
  - **Recorded ports** in `install.json` count as Rampart's own: their listeners are ignored, since a Repair or an update runs the check while Rampart still runs. A recorded port that Windows reserves is still skipped.
  - A missing or unreadable `install.json` counts as no record.
- **Postgres on 5432:**
  - Each listener on port 5432, IPv4 or IPv6, is named by its program from `tasklist`, or "an unknown program" when `tasklist` fails.
  - It is never connected to, stopped, reused or reconfigured. Rampart's own Postgres always gets its own port in 41180–41199.
- **Loopback TLS:**
  - **The probe:** a TLS listener on `127.0.0.1` on an ephemeral port, with a throwaway self-signed certificate made in memory. Copy the DER builder from `e2e/helpers/tls.ts`, since Setup's steps can't import `e2e/`.
  - **The connection:** one, which reads the certificate that arrives without trusting it and sends nothing.
  - **The result:**
    - the same fingerprint is `unchanged`;
    - another fingerprint is `re-signed by <issuer CN>`;
    - no handshake within 10 s, or a listener that won't start, is `not checked: <reason>`.
  - It never stops Setup.
- **What it decides:**

  | Finding | Exit | Shop's words |
  |---|---|---|
  | Every kind has a free port | 0 | — |
  | No free port for one kind | 1 | `CHECK_WORDS.noRoom` |
  | `netsh` or `netstat` fails | 1 | `CHECK_WORDS.cantCheck` |
  | 5432 taken, TLS re-signed or not checked | 0 (logged only) | — |

- **Its stdout lines, in this order:**
  - `check: ports https <n>, app <n>, postgres <n>` (on exit 0 only);
  - `check: skipped <n> for <kind>: reserved by Windows` or `…: in use`;
  - `check: 5432 has another program's listener: <program> (pid <n>); Setup leaves it alone`, or `check: nothing listens on 5432`;
  - `check: loopback TLS unchanged`, `check: loopback TLS re-signed by <issuer>` or `check: loopback TLS not checked: <reason>`;
  - last, `check: changed nothing`.

  No line holds a secret.
- **The words** (one sentence each; they must pass `bannedWordsIn`):
  - **`noRoom`:** "Setup changed nothing, because other programs on this computer are using every connection point Rampart can use: ask your IT helper, and send them Setup's log."
  - **`cantCheck`:** "Setup changed nothing, because it couldn't check this computer: restart the computer and run Setup again, and if this appears again, ask your IT helper."
- **Repeats:** the check keeps no state, so two runs on an unchanged PC print the same lines.

### Setup runs the check first (C1)
- **When:** in `InitializeSetup`, after the unfinished-update recovery and the version decision, and before the welcome page. It runs on every first install, Repair and update, and never on uninstall.
- **From where:** Setup's own temp folder. `node.exe` and `setup\*.ts` go in as `dontcopy` `[Files]` entries under `{tmp}`, because Inno can't expand `{app}` that early. They are extracted into the `node\` and `setup\` layout and run with `RunNodeIn`. Every stdout line goes to Setup's log. `{tmp}` is gone when Setup ends, and a `{tmp}` destination is not a change to the PC.
- **The outcome:**
  - **Exit 0:** Setup goes on.
  - **Exit 1, or a check that couldn't be extracted or started:** one message box with the check's words (or `cantCheck`), then Setup exits 1. Nothing changed: no file, folder, registry key, service, task, rule or root.
- **`ports pick`** stays the step that decides. On a first install its `ports: https …` line names the same ports as the check's.

### What Setup changes, and what uninstall leaves (U1 proves it; X1 lists it)
| What | Made by | Uninstall | With "Also delete my data" |
|---|---|---|---|
| `C:\Program Files\Rampart` | `[Files]`, `configure` | removed | removed |
| `Rampart-previous` beside it | `update.ts prepare` | removed | removed |
| `C:\ProgramData\Rampart` (the data, its Postgres and its logins `rampart_owner`, `rampart_app` and `rampart_backup`) | `[Dirs]`, `install-file`, `ports`, `acl`, `init`, `provision`, `migrate`, `caddyfile` | kept | removed |
| `HKLM\SOFTWARE\Rampart` `DataDir` | `[Registry]` | kept | removed |
| The uninstall entry `{0EF8D47F-…}_is1` | Inno | removed | removed |
| Services `RampartPostgres`, `Rampart` and `RampartCaddy`, and what Windows makes for their accounts | `register` | removed | removed |
| Task `\Rampart\Rampart restore` and its `\Rampart` folder | `task` | removed | removed |
| Firewall rule `Rampart HTTPS` | `firewall` | removed | removed |
| Caddy's root in `LocalMachine\Root` | `trust` | removed | removed |
| `Rampart.url` in the Start menu and on the desktop | `CreateShortcuts` | removed | removed |
| Listeners: Caddy's https port (TCP only), the app and Postgres on `127.0.0.1` | `postgres`, `rampart`, `caddy` | gone | gone |
| The Visual C++ runtime, only if it was missing | `vcredist` | kept | kept |

`health` changes nothing. The backup place is the wizard's, not Setup's, and uninstall never touches it.

### The leftover scan (U1 builds it; C1 uses it)
- **The helper:** `tests/repo/helpers/machine-snapshot.ts`, `node:` imports only. It only reads. It can be run as `node tests/repo/helpers/machine-snapshot.ts --out <file>`.
- **What it reads:**
  - services and their image paths;
  - scheduled tasks and task folders;
  - firewall rules with their program filters;
  - `LocalMachine` `Root`, `CA` and `My`;
  - one level of `HKLM\SOFTWARE`, `HKLM\SOFTWARE\WOW6432Node`, both Uninstall keys, `HKLM\SYSTEM\CurrentControlSet\Services` (with `EventLog\Application`) and `ProfileList`;
  - the top level of `Program Files`, `Program Files (x86)`, `ProgramData` and `C:\Windows\ServiceProfiles`;
  - the common and the running account's Start menu Programs and Desktop;
  - TCP and UDP listeners with their process paths.
- **What counts as Rampart's:**
  - a name holding `rampart` (any case);
  - a path under the program folder, `Rampart-previous` or the data folder;
  - the SID of `NT SERVICE\RampartPostgres`, `\Rampart` or `\RampartCaddy`;
  - a certificate whose subject or issuer holds `Caddy Local Authority`.
- **A leftover** is a Rampart's entry not in the baseline. Anything else that differs is logged and never fails a test, since runners change on their own.

### The move rehearsal (M1)
- **Blocks:** `tests/repo/helpers/runbook-blocks.ts` parses the runbook's `powershell` blocks, as `runbook-move.test.ts` does now. The rehearsal runs the chosen blocks in order in one Windows PowerShell 5.1 session, as the human's window would. The only edit is the four placeholders set to the rehearsal's folders.
- **Run:**
  - the top-of-window block and the env check;
  - step 1's `$Move` and ports checks;
  - step 4's export;
  - step 5's grant;
  - step 8's unlock-file delete and grant removal.

  Each must print `OK:` and no `STOP:`.
- **Not run, each pinned with its reason:**
  - step 1's room check, step 2 and step 8's `docker compose stop`: Docker;
  - step 3's download: `gh`. The rehearsal uses the job's own `Rampart-Setup-2.exe` and checks it against its `.sha256`, as the block would;
  - step 3's `Start-Process`: the rehearsal runs Setup silently;
  - step 6's Notepad block: the rehearsal reads the unlock file;
  - "Going back".
- **Step 6:** done through the same api calls the Setup page makes, from loopback (`/api/setup/restore`), with the place `$Move`, the export's backup and the six words.
- **Step 7, counted:**
  - every table's rows match the source's, except each table the backup or the restore leaves out, named in the test with its reason;
  - every source file is in the install, by SHA-256;
  - `GET /api/audit/verify` is ok, and the source's newest hash is in the chain;
  - the source admin signs in with their password and TOTP.
- **The source and its env:**
  - Its Postgres runs from the app folder's `pgsql`, scram, on CI port 5491.
  - The env file has the runbook's shape: `DATABASE_URL` as the superuser, `STORAGE_PATH`, `SECRET_KEY_PATH`, `WEB_PORT`, and `RAMPART_INSTALL_VOLUME_PREFIX=rampart-rehearsal`, never `rampart-install`.
  - The source is seeded through the built api (`apps/api/dist/server.js`, local mode): an admin with MFA, a second user, objective statuses, two evidence files, a policy file and a POA&M item.

### CI jobs (`.github/workflows/pod-ci.yml`)
- **`beta-pc (windows)`** (U1 adds it), `windows-latest`, 60 minutes:
  1. Build as `package` does, through `build-setup.ts --version 2`.
  2. Take the baseline: `node tests/repo/helpers/machine-snapshot.ts --out "$env:RUNNER_TEMP\rampart-baseline.json"`.
  3. Run `pnpm exec vitest run --project repo --no-file-parallelism tests/repo/installer-beta-`, with `RAMPART_SETUP_DIR`, `RAMPART_PACKAGE_DIR` and `RAMPART_BASELINE`. The filter matches the prefix as a substring, so C1's file joins without editing the workflow.
  4. Upload `test-results/beta-pc/` as `beta-pc-logs`, `if: always()`, kept for 7 days.

  Each `installer-beta-*` file starts by uninstalling any Rampart with "Also delete", and leaves none behind.
- **`move-rehearsal (windows)`** (M1 adds it), `windows-latest`, 45 minutes:
  1. The same build.
  2. Run `pnpm exec vitest run --project repo tests/repo/installer-move.test.ts`.
  3. Upload `move-rehearsal-logs` the same way.
- **`tests/repo/ci-workflow.test.ts`** pins both jobs. Every `uses:` stays pinned to a SHA.

### Conventions (everyone)
- **This PC is the human's daily machine:**
  - **Never on it:**
    - install, register or start a Windows service, task or firewall rule;
    - trust a root;
    - run a built `Setup.exe` or uninstaller, a `netsh` change (`add excludedportrange` included), or `restore.ts apply`, `update.ts`, `tasks.ts register` or `firewall.ts` for real;
    - start the runner image's PostgreSQL service.
  - **CI only:** those run only in CI's Windows jobs, and install tests run only with `CI=true` and `RUNNER_OS=Windows`. Every new `installer-*` file follows `setupDirFor`'s guard.
  - **Hands off:** compose project `rampart-install`, `D:/Projects/Rampart-install/`, `apps/api/data/`, ports 3800–3809, the human's Postgres 14 on 5432 and its service, and any process you didn't start.
  - **Machine rules:** no force and no recursive deletes. Bind any test Caddy to `127.0.0.1` from its first start. Locally, `check.ts` and its tests listen on `127.0.0.1` only, and only read 5432's listener.
- **Ports.** Run `netsh interface ipv4 show excludedportrange protocol=tcp` first. The fixed test ports from beta-safety stay off limits.

  | Wave 1 | App | PG | Wave 2 | App | PG |
  |---|---|---|---|---|---|
  | K1 | 3200–3209 | — | C1 | 3220–3229 | — |
  | U1 | 3210–3219 | — | M1 | 3230–3239 | 5486 |
  | | | | X1 | — | — |

- **CI-only proof (U1, C1, M1):**
  1. Push `<slice-branch>-ci-base` at the wave's start.
  2. Open a draft PR into it, never into `main`, a wave head or `beta-install`.
  3. Break each CI check on purpose once and see it go red, then revert every probe before hand-back.
  4. The final round runs the final tree.
  5. Close the PR, and `git push origin --delete` both branches.

  Budget about 3 rounds of about 20 minutes. If the last round is still running at your time limit, hand back with its run ID and what it is proving.
- **Carried over:**
  - **Postgres:** local api tests need a Postgres that checks passwords (scram), not trust.
  - **Node and TLS:**
    - Node reads the certificate store once per process, so an HTTPS request after Setup trusts its root comes from a fresh node.
    - Pooled `fetch` connections reset after a restart.
  - **Start-up:** a server that fails to start ends with `exitCode = 1`. Never add `process.exit` to a start-up failure path.
  - **Caddy:** it listens on HTTP/1.1 and HTTP/2 only, so expect no UDP listener.
  - **Tests and output:**
    - the lockfile is unchanged, and `corepack pnpm` only;
    - spawned tests get `{ timeout: 120_000 }`, and a 0xC0000409 vitest file is rerun alone;
    - `gitleaks:allow` goes on each fake credential's line;
    - existing test names stay;
    - no output line holds a secret;
    - plain words on the shop's screens.

### Undo commands
- **U1** (one-way): revert the merge commit. What an uninstall already removed on a PC was Rampart's own, and a reinstall makes it again.
- **K1, C1, M1, X1:** revert the merge commit.

## Per-slice detail

### K1: The pre-install check: read the PC, pick safe ports or stop, never listen beyond loopback
- **Scope:**
  - **`check.ts`:** builds everything in **The pre-install check**, with injected deps (`run`, `bind`, `tls`, `postgresPort` defaulting to 5432).
  - **`ports.ts`:** shares `readPortFacts` and `pickPorts`, and bind-checks `127.0.0.1` only.
  - **Don't touch** `Rampart.iss` (U1's this wave; C1 wires it in).
- **Files owned:**
  - `installer/setup/check.ts` (new)
  - `installer/setup/ports.ts`
  - `tests/repo/setup-check.test.ts` (new)
  - `tests/repo/setup-machine.test.ts`
  - `tests/repo/runbook-move.test.ts`: the one line reading the port groups from `ports.ts` → `check.ts` (orchestrator, 2026-12-05: the groups moved with `pickPorts`)
- **Success criteria:**
  - `[test]` The check's `ports` line equals what `pickPorts` picks from the same facts, with reserved, listening and unbindable ports skipped — `tests/repo/setup-check.test.ts › the check picks the ports ports pick will pick`
  - `[test]` On a Repair, recorded ports' listeners are ignored, a recorded port Windows reserves is skipped, and a missing or garbled `install.json` counts as no record — `tests/repo/setup-check.test.ts › Rampart's own recorded ports count as its own`
  - `[test]` No free port in one kind exits 1 with `noRoom`, naming the kind and each skip in `Details`; `netsh` or `netstat` failing exits 1 with `cantCheck` — `tests/repo/setup-check.test.ts › the check stops when Rampart has no room, and says why once`
  - `[test]` A real listener on 3201, standing in for 5432 (IPv4, then `[::]`), is named by its program and gets zero connections. A failed `tasklist` names "an unknown program". No listener prints "nothing listens" — `tests/repo/setup-check.test.ts › another Postgres is named and never touched`
  - `[test]` The tool calls are exactly the contract's three, binds are on `127.0.0.1` only, and a scan of `check.ts` and its imports finds no write, rename, delete, registry or shell call — `tests/repo/setup-check.test.ts › the check only reads this computer`
  - `[test]` The TLS probe:
    - direct is `unchanged`;
    - through a re-signing test proxy, it names the proxy's issuer;
    - a listener that never handshakes is `not checked` after 10 s, faked by the clock;
    - every case exits 0.

    — `tests/repo/setup-check.test.ts › the check finds an antivirus that re-signs loopback TLS`
  - `[test]` A real run on Windows: twice, with the same lines in the contract's forms, and the given data folder unchanged byte for byte. With `CI=true` the TLS line is `unchanged`. With `RAMPART_PACKAGE_DIR` set, it runs on the folder's `node.exe` from a temp copy of `setup\*.ts` — `tests/repo/setup-check.test.ts › the check runs on this computer and changes nothing`
  - `[test]` Both sentences pass `bannedWordsIn` and are one sentence each — `tests/repo/setup-check.test.ts › the check's words are plain`
  - `[test]` `ports pick` binds every candidate on `127.0.0.1` only — `tests/repo/setup-machine.test.ts › ports pick listens only on this computer while it picks`
- **Depends on:** —
- **One-way door:** none
- **Model:** top

### U1: The clean uninstall, the leftover scan, and the beta-pc CI job
- **Scope:**
  - **Prove the table:** prove **What Setup changes, and what uninstall leaves** on CI.
  - **Fix leftovers:** fix each leftover the scan finds, removing only by exact name or by a SID derived from a service name. Never use a wildcard, a recursive delete outside the program folder, or anything Setup didn't make.
  - **Build the tooling:** add the scan helper and the `beta-pc` job.
  - **Don't touch** the install steps' order or what they change.
- **Files owned:**
  - `installer/inno/Rampart.iss` (uninstall routines only)
  - `installer/setup/tasks.ts`
  - `tests/repo/setup-tasks.test.ts`
  - `installer/setup/data-folder.ts` (only `remove`)
  - `tests/repo/setup-data.test.ts`
  - `tests/repo/installer-setup.test.ts` (the Setup-script pins for the routines you change)
  - `tests/repo/helpers/machine-snapshot.ts` (new)
  - `tests/repo/installer-beta-uninstall.test.ts` (new)
  - `.github/workflows/pod-ci.yml`
  - `tests/repo/ci-workflow.test.ts`
- **Success criteria:**
  - `[test]` From fixtures, the scan finds a Rampart's entry in each place it reads (a name, a path, a service SID, Caddy's root) and ignores unrelated churn — `tests/repo/installer-beta-uninstall.test.ts › a leftover of Rampart's is found wherever Windows keeps it`
  - `[test]` CI: install, then uninstall without "Also delete". Against the job's baseline only the data folder (a marker file intact) and `DataDir` remain, and no Rampart's listener, TCP or UDP — `tests/repo/installer-beta-uninstall.test.ts › uninstall keeps only the data`
  - `[test]` CI: a reinstall finds the data and the marker; then uninstall with `/DELETEDATA=yes` leaves no leftover at all — `tests/repo/installer-beta-uninstall.test.ts › uninstall with "Also delete my data" leaves nothing of Rampart's`
  - `[test]` Each uninstall routine you change is pinned, and every removal names its target exactly — `tests/repo/installer-setup.test.ts › the script installs by its steps and rolls back on failure`
  - `[test]` Outside a CI Windows runner the file refuses before any install — `tests/repo/installer-beta-uninstall.test.ts › the beta install checks run only on a CI windows runner`
  - `[test]` The `beta-pc` job's steps, baseline, filter, file parallelism off, artifact and time limit are pinned — `tests/repo/ci-workflow.test.ts › the beta-pc job runs the beta install checks after a baseline`
- **Depends on:** —
- **One-way door:** Yes. Uninstalling Rampart now removes more from a PC: the `\Rampart` task folder and whatever Windows made for Rampart's three service accounts, each by its exact name. A revert can't bring back what an uninstall already removed, but it was only Rampart's own. Undo: revert the slice's merge commit.
- **Model:** top

### C1: Setup runs the check first; proven beside a Postgres on 5432 and with every port taken
- **Scope:**
  - **Wire the check:** wire in **Setup runs the check first**.
  - **Prove Verification 5** in the `beta-pc` job.
  - **Fix the check** in `check.ts` only if CI shows a bug.
  - **Clean up on the runner:** each scenario puts the runner back afterwards (the range deleted, the listeners closed, the PostgreSQL service stopped and its start type restored).
- **Files owned:**
  - `installer/inno/Rampart.iss`
  - `tests/repo/installer-setup.test.ts` (the Setup-script pins)
  - `installer/setup/check.ts`
  - `tests/repo/setup-check.test.ts`
  - `tests/repo/installer-beta-check.test.ts` (new)
  - `tests/repo/helpers/machine-snapshot.ts` (additions only)
- **Success criteria:**
  - `[test]` The script runs the check as the contract says: from `{tmp}` in `InitializeSetup`, after the recovery and the version decision, with one box with its words and exit 1 on failure, and no `{app}` use before it — `tests/repo/installer-setup.test.ts › Setup checks the computer before it changes anything`
  - `[test]` CI: with test listeners on 443, 8443, 9443 and 10443, Setup exits 1 with `noRoom` in its log, and the scan, `ProgramData` and `Program Files` show nothing changed, `{tmp}` included — `tests/repo/installer-beta-check.test.ts › with every connection point taken, Setup stops and changes nothing`
  - `[test]` CI: with the runner's PostgreSQL service on 5432, 41080–41082 reserved and 443 taken:
    - Setup installs with https 8443, app 41083 and postgres 41180;
    - the `check:` and `ports:` lines name them, and so does `install.json`;
    - the 5432 server keeps its postmaster start time, `postgresql.conf` and `pg_hba.conf` hashes, roles (no `rampart*`), service state and start type;
    - Rampart answers on `https://<name>:8443` from a fresh node.

    — `tests/repo/installer-beta-check.test.ts › Setup installs beside another Postgres and says which ports it used`
  - `[test]` CI: a Repair over that install runs the check, keeps its recorded ports and goes on — `tests/repo/installer-beta-check.test.ts › a Repair's check counts Rampart's own ports as its own`
  - `[test]` CI: `check.ts` alone, from a temp copy, exits 0 with `loopback TLS unchanged`, and the scan is unchanged — `tests/repo/installer-beta-check.test.ts › the check alone changes nothing on a clean Windows`
  - `[test]` Outside a CI Windows runner it refuses before anything — `tests/repo/installer-beta-check.test.ts › the check's install tests run only on a CI windows runner`
- **Depends on:** K1, U1
- **One-way door:** none
- **Model:** top

### M1: The move rehearsal: the runbook's own blocks on a copy, in CI
- **Scope:**
  - **The rehearsal:** everything in **The move rehearsal**.
  - **The runbook:** step 3's `$Branch` becomes `main`. Change it only where the rehearsal shows a block is wrong, and keep it the human's runbook.
  - **The CI job:** add `move-rehearsal`.
  - **Don't edit** `installer-backup.test.ts`; import only what it exports.
- **Files owned:**
  - `docs/runbook-move-to-installer.md`
  - `tests/repo/runbook-move.test.ts`
  - `tests/repo/helpers/runbook-blocks.ts` (new)
  - `tests/repo/installer-move.test.ts` (new)
  - `.github/workflows/pod-ci.yml`
  - `tests/repo/ci-workflow.test.ts`
- **Success criteria:**
  - `[test]` The runbook still names only what exists, and step 3's `$Branch` is `main` — `tests/repo/runbook-move.test.ts › the move runbook names only what exists and keeps the Docker install`
  - `[test]` The run list and the skip list cover every block exactly once, each skip with its reason, and the run is the doc's text with only the placeholders replaced — `tests/repo/installer-move.test.ts › the rehearsal runs the runbook's own blocks`
  - `[test]` CI: the export, the grant, the restore, the counts, the files, the audit head, the sign-in and the clean-up all match, and every run block prints `OK:` — `tests/repo/installer-move.test.ts › the runbook moves a copy of a Docker install onto Setup's Rampart with every record`
  - `[test]` CI: with one stored file deleted from the source, the export block prints `STOP:`, and a fresh `$Move` stays empty — `tests/repo/installer-move.test.ts › an export that finds a missing file stops and writes nothing`
  - `[test]` Outside a CI Windows runner it refuses before anything — `tests/repo/installer-move.test.ts › the rehearsal runs only on a CI windows runner`
  - `[test]` The `move-rehearsal` job is pinned — `tests/repo/ci-workflow.test.ts › the move-rehearsal job runs the runbook on a copy`
- **Depends on:** U1 (the workflow file)
- **One-way door:** none
- **Model:** top

### X1: Docs: "Check before you trust it", what Setup changes, the README and the brief
- **Scope:**
  - **The install guide:**
    - **Step 2:** it becomes `## 2. Check before you trust it`, in plain words. It covers the SHA-256 steps (keep today's), what SmartScreen's "unknown publisher" means for an unsigned beta, and a plain list of what Setup changes, one line per row of the contract's table.
    - **The IT helper section** gains `### What Setup changes, exactly`: the table with each thing named as the code names it, plus the pre-install check. That covers what it reads, never touching another Postgres, exit 1 and its log lines, and what to send back if Setup stops (Setup's log in `%TEMP%`).
  - **The rest:**
    - `installer/README.md` (the check, the uninstall table, the `beta-pc` and `move-rehearsal` jobs);
    - `USER-GUIDE.md`'s uninstall lines;
    - `installed-mode.md`;
    - the brief's CI section.
  - **Citations:** cite only files that exist after wave 1.
- **Files owned:**
  - `docs/install-guide.md`
  - `USER-GUIDE.md`
  - `installer/README.md`
  - `pod-docs/feature-details/installed-mode.md`
  - `pod-docs/codebase-structure.md`
  - `tests/repo/install-guide-changes.test.ts` (new)
  - `tests/repo/docs-guides.test.ts`
  - `tests/repo/docs-installed.test.ts`
- **Success criteria:**
  - `[test]` The IT table equals the contract's rows. Each row's name matches the code (`RULE_NAME`, `TASK_NAME`, `SERVICE_IDS`, the AppId, `DefaultDirName`, `DefaultDataDir`, `PREVIOUS_FOLDER`, the role names). Every `SETUP_STEPS` entry, `[Files]`, `[Dirs]` and `[Registry]` entry maps to a row; `{tmp}` destinations count as no change. A new step or entry fails the test — `tests/repo/install-guide-changes.test.ts › the guide lists exactly what Setup changes`
  - `[test]` The plain list and the IT table match row for row, in order — `tests/repo/install-guide-changes.test.ts › the plain list and the IT list match row for row`
  - `[test]` "Check before you trust it" has `Get-FileHash -Algorithm SHA256`, the `.sha256` compare, **More info**, **Run anyway** and "unsigned" — `tests/repo/install-guide-changes.test.ts › Check before you trust it says how to check the download`
  - `[test]` The guides stay in plain words outside the IT sections — `tests/repo/docs-guides.test.ts › the shop's guides use plain words and cite what exists`
  - `[test]` These docs cite only files, tests and names that exist — `tests/repo/docs-installed.test.ts › the beta-on-my-pc docs cite only what exists`
- **Depends on:** K1, U1
- **One-way door:** none
- **Model:** sonnet

## Sprint summary

- **Synced with merge-target:** up to date (`main` has nothing the plan branch lacks)
- **Slices shipped:** K1, U1 (wave 1, PR #111, a88d5f2); C1, M1, X1 (wave 2, PR #114, f878b73)
- **Queue entries:** resolved 9, deferred 5. Deferred, all in `pod-docs/handoff-queue.md` under `sprint: beta-on-my-pc`:
  - U1: needs your decision, the three service-account profiles Windows keeps;
  - U1: fix next, `UndoFirstInstall` doesn't run `forget-accounts`;
  - U1: someday, where `forget-accounts` lives;
  - C1: fix next (watch), the one-off `pg_dump` exit-0-no-output failure;
  - M1: fix next (watch), the one-off 120 s service-stop failure.
- **Slice log:**
  - K1: top · medium · test-first yes · runtime `check.ts run` for real on the dev PC (read-only; changed nothing) · 3 NOTEs · time lost: one CI round, on a test proxy that counted at the TLS level (fixed 87a1c36)
  - U1: top · high · test-first yes · runtime Setup and uninstall on CI windows runners (4 rounds) · 3 NOTEs · time lost: the held profiles, which Windows wouldn't release; default taken and queued
  - C1: top · medium · test-first yes · runtime Setup.exe on CI windows runners: every port taken, beside a Postgres on 5432, a Repair (3 rounds) · 2 NOTEs · time lost: none beyond CI waits
  - M1: top · medium · test-first partly (the coverage test was written with its helper; red checks stand in) · runtime the runbook's blocks on a CI windows runner, plus the export on a scratch Postgres on 5486 · 2 NOTEs · time lost: none beyond CI waits
  - X1: sonnet · medium · test-first yes · runtime n/a (docs; tests read the real script and code) · 3 NOTEs · time lost: none
  - Wave 1 fix: none. CI fix: K1's test proxy (87a1c36, 4a404cd).
  - Wave 2 fix (901b058): the docs called `move-rehearsal` "planned"; the docs test no longer accepts it.
  - Reviewed: a harness "Security Test Removal" warning on C1. No test was removed; the assertions moved to `DecideVersion`.
- **Agent context at hand-back:** about 1.09 M tokens (K1 242 085, U1 137 452, C1 281 583, M1 288 059, X1 144 762). This is each agent's final context size, not tokens billed.
