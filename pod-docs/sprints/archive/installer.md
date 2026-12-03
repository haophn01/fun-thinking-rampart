merged | done |merged | done |merged | done |# Sprint: Installer: Setup.exe with three services and local HTTPS, the first-run wizard, the status page and Get help

_From plan: pod-docs/plans/self-hosted-foundation.md · Slug: installer · Status: done · Generated: 2026-11-30_


## Status board

| Wave | Slice | Title | Branch | PR | Status | Confidence | Depends on |
|------|-------|-------|--------|----|--------|------------|------------|
| 1 | L1 | Look: the answer block, gauge tiles, wizard frame, choices and IT details | installer-l1 | merged | done | high | — |
| 1 | A1 | Ops api: the contract, `ops_settings`, the helper, Get help and wizard progress | installer-a1 | merged | done | high | — |
| 1 | S2 | Installed start: the database password file, plain rule ids, waiting for the database | installer-s2 | merged | done | medium | — |
| 1 | M1 | Setup's machine steps: install.json, ports, the Visual C++ runtime, Caddy and its root, the firewall rule | installer-m1 | merged | done | medium | — |
| 1 | Q1 | Setup's data steps: the data folder's ACLs, the Postgres cluster, roles and password files | installer-q1 | merged | done | medium | — |
| 2 | N2 | Setup.exe: three services, first install, Repair and uninstall, tested on CI | installer-n2 | merged | done | medium | S2, M1, Q1 |
| 2 | A2 | Ops api: the status checks and the trust downloads | installer-a2 | merged | done | medium | A1 |
| 2 | U1 | Screens: the wizard, the status page, Get help and the trust page | installer-u1 | merged | done | medium | L1, A1 |
| 3 | V1 | CI proof: a Windows without the runtime, a fresh trust store, the wizard in a browser | installer-v1 | merged | done | medium | N2, A2, U1 |
| 3 | X2 | Docs: the brief, feature details, SECURITY.md | installer-x2 | merged | done | high | N2, A2, U1 |

## Shared contract

Every earlier contract (shop-mode and before) still holds, except where this section changes it.

### Where things stand
- **Queue:** no pending `BLOCKED`. **Closed here:** the Visual C++ runtime (M1 pins and installs it, N2 runs it, V1 proves a start without it); S1's plain ids and the Postgres dependency (S2, N2); N1's service lessons (N2, **Services**); the "arrives with N1" lines (X2); the `5999` flake (S2); D1's loopback copy in `roles.ts` (A1).
- **Not here:** a failed *upgrade* leaving the service stopped lands in sprint backup-update with the update runner. This sprint's Setup never upgrades: it refuses any other installed version and changes nothing, and Repair restarts whatever it stopped if it fails (N2).
- **WinSW stays 2.12.0** (the human hasn't answered).
- **Sprint backup-update's:** the backup engine, the "Where backups go" and Recovery Sheet wizard steps, the backup, Recovery Sheet and Updates tiles, Check for updates, and uninstall's "also delete my data".
- **Planner defaults (override anytime):**
  - the trust file is carried to other PCs by hand (USB stick, shared folder, email); there's no plain-HTTP trust page
  - server names are fixed at Setup and Repair
  - the ports below
  - `ops_settings` as key/value rows
  - the database password file
  - the extra tile "Other computers can reach Rampart"
  - the wizard only in installed mode
  - `PROJECT_HELP_LINKS` empty until the public repo exists (plan open question)
- **Known risk, for the human:** the Caddy root that every shop PC trusts can sign for any name. Its key is readable only by `NT SERVICE\RampartCaddy` and Administrators. A name-constrained root is a later option.

### The data folder (Q1 applies, N2 runs)
Every folder below is protected (no inherited entries), with Administrators (`S-1-5-32-544`) and SYSTEM at full control, plus:

| Path under `<dataDir>` | Extra entries |
|---|---|
| `.` (this folder only) | each of the three service accounts: read and traverse |
| `data\` (the cluster) | `NT SERVICE\RampartPostgres`: Modify |
| `files\` | `NT SERVICE\Rampart`: Modify |
| `key\` | `NT SERVICE\Rampart`: Modify (it creates `rampart-secret.key`, locked by K1) |
| `key\setup\` | none (Administrators only, SYSTEM removed) |
| `config\`, with `config\trust\` | `Rampart` and `RampartCaddy`: read |
| `caddy\` | `RampartCaddy`: Modify |
| `logs\<service>\`, `temp\<service>\` | that service's account: Modify |

- **Never on any entry:** Users, Everyone or Authenticated Users. Every SID is read from SDDL.
- **Password files**, each 48 characters of `[A-Za-z0-9]`, made like K1's key: an empty file (`wx`), locked, then written.
  - `key\database-password`: the app role's password, for `NT SERVICE\Rampart` (read) and Administrators only, so it passes `checkKeyFileLocked` under that account.
  - `key\setup\database-admin-password` and `key\setup\database-owner-password`: Administrators only.
- **`install.json`** stays `schema: 1`. Setup writes the keys below on every run, keeping `schema` and `dataDir` exactly. It refuses a file naming another `dataDir`, or one that isn't JSON, and writes nothing then. It writes UTF-8 with no BOM, through a temp file and a rename.
  ```json
  { "schema": 1, "dataDir": "C:\\ProgramData\\Rampart", "version": "1.0.0",
    "ports": { "https": 443, "app": 41080, "postgres": 41180 },
    "serverNames": ["SHOP-PC", "shop-pc.local", "192.168.1.20"],
    "root": { "sha1": "<40 hex>", "sha256": "<64 hex>" },
    "database": { "name": "rampart", "owner": "rampart_owner", "app": "rampart_app", "createdAt": "<ISO>" } }
  ```
  The app reads it, and may lack any key but `schema` and `dataDir`.

### Setup's steps (M1, Q1, N2)
- **How they run:** each step is a Node 24 script in `installer/setup/`, with `node:` imports and erasable TypeScript only. Setup installs them to `{app}\setup\` and runs them as `{app}\node\node.exe {app}\setup\<file>.ts <command> --data-dir <dir> …`.
- **Exit codes:** 0 is done. 1 prints one line on stderr, `rampart-setup <file> <command>: <plain words for the shop>`, then `Details: …` lines for the log.
- **Tools:** Windows tools run from `%SystemRoot%\System32` by absolute path, and bundled tools from `{app}`, always with argument arrays and `shell: false`.
- **Secrets** go to children only through the environment (`PGPASSWORD`, `DATABASE_URL`, `DATABASE_ADMIN_URL`, `RAMPART_DB_*_PASSWORD`). Never in an argument, a log or the output.
- **Q1 imports nothing from M1:** each file is self-contained.

| File | Commands | Does |
|---|---|---|
| `install-file.ts` (M1) | `write --version` | The keys above |
| `ports.ts` (M1) | `pick` | **https:** 443, then 8443, 9443 and 10443, checked on 0.0.0.0. **app:** 41080–41099 and **postgres:** 41180–41199, checked on 127.0.0.1. A port in `netsh interface ipv4 show excludedportrange protocol=tcp` or busy is skipped. A recorded port is kept while it is free. With none left, it exits 1. |
| `vcredist.ts` (M1) | `ensure --installer <exe>` | Reads `HKLM\SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\x64` (`Installed`, `Version`). Missing or older than the pin: check the exe's SHA-256 against the pin, then run `/install /quiet /norestart`. 0, 1638 and 3010 are success (3010 prints `restart-later`). |
| `https.ts` (M1) | `caddyfile --app-dir`, `trust`, `untrust` | See **HTTPS** |
| `firewall.ts` (M1) | `allow --caddy <exe>`, `remove` | **allow:** deletes, then adds the inbound rule `Rampart HTTPS`: TCP, the https port, `profile=private`, `program=<caddy.exe>`. **remove:** a missing rule is fine. |
| `data-folder.ts` (Q1) | `acl` | The table above. A rerun gives the same SDDL, and existing files are kept. |
| `database.ts` (Q1) | `init --pgsql <dir>`, `provision --app-dir`, `migrate --app-dir` | See **Database** |
| `services.ts` (N2) | `wait-running <name>`, `wait-health <url>` | **wait-running:** up to 60 s, past WinSW's START_PENDING. **wait-health:** a GET, up to 60 s, with an https URL trusted only through `--use-system-ca`. |

**Database (Q1).**
- **`init`:** with no cluster and no `database.createdAt`, it runs `initdb -U postgres --pwfile <admin file> -A scram-sha-256 -E UTF8 --locale=C`. Then it writes `listen_addresses = '127.0.0.1'`, the port, and a `pg_hba.conf` holding only `host all all 127.0.0.1/32 scram-sha-256` and the `::1/128` twin.
  - **A recorded database whose cluster is gone:** it exits 1 ("Rampart's data is missing") and makes nothing.
  - **An existing cluster:** left untouched.
- **`provision`:** waits up to 60 s for Postgres through `psql`. It runs D1's `provision.js` only when the database is missing, then records `createdAt`. A missing app or owner password file: that role gets a new password (`ALTER ROLE` as the admin) and a new file. A missing admin file: exit 1 ("ask your IT helper").
- **`migrate`:** `migrate.js --app-role rampart_app` with the owner's URL, on every run.

**The Setup.exe flow (N2).**
- **Before anything changes:** x64 and `MinVersion` as N1 set them. Any installed version other than this one stops Setup with a plain message, changing nothing. The same version is Repair.
- **Order:**
  1. Run `vcredist ensure`, then `install-file write` and `ports pick`.
  2. Register the three services, so their virtual accounts exist.
  3. Run `data-folder acl` and `database init`.
  4. Start RampartPostgres, then run `provision` and `migrate`.
  5. Start Rampart, and `wait-health` it on loopback.
  6. Run `caddyfile`, start RampartCaddy, then run `trust`.
  7. Run `firewall allow`, then `wait-health https://<first name>:<https>/api/health`.
  8. Add the Start menu and desktop shortcut "Rampart".
  9. The finish page says "Open Rampart", with the address.
- **On failure:** the steps run from a `[Files]` or `[Registry]` `AfterInstall`, never `CurStepChanged(ssPostInstall)`, so a failure rolls Setup back.
  - **A failed first install** removes the services, the rule and the root it added. It keeps the data folder, and a retry succeeds.
  - **A failed Repair** starts every service that was running before.
- **The CI-only failure hook:** a build with `/DTestFailAt=<step>` fails at that step. A release build has no hook.
- **Uninstall** stops and removes the three services, then runs `firewall remove` and `untrust`. It removes the program folder and the shortcuts, and keeps the data folder and `DataDir`.

### Services (N2)
- **The three services:** WinSW 2.12 files in `installer/services/`, each under its virtual account `NT SERVICE\<id>`, with no stored password.
  - **`RampartPostgres`:** runs `pgsql\bin\postgres.exe -D <dataDir>\data`. It stops with `pg_ctl stop -m fast -w`, within 60 s.
  - **`Rampart`:** runs `node\node.exe app\api\dist\server.js`, with `<depend>RampartPostgres</depend>`. Its environment:
    - `INSTALLED=true`, `RAMPART_DATA_DIR`, `SERVE_WEB=true` and `API_PORT=<app>`
    - `DATABASE_URL=postgres://rampart_app@127.0.0.1:<postgres>/rampart`, with no password
    - `LOG_LEVEL=info`
  - **`RampartCaddy`:** runs `caddy\caddy.exe run --config <dataDir>\config\Caddyfile --adapter caddyfile`, with `XDG_DATA_HOME` and `XDG_CONFIG_HOME` under `<dataDir>\caddy`.
- **Every service:**
  - starts `Automatic`
  - sets `TEMP` and `TMP` to `<dataDir>\temp\<id>`
  - logs to `<dataDir>\logs\<id>`, rolled by size, 3 files kept
  - restarts on failure after 10 s, reset after 1 hour
- **N1's lessons hold:** WinSW takes the account from the XML, and START_PENDING can last about 20 s.

### HTTPS (M1)
- **Server names:**
  - the computer name, plus `<name>.local`
  - its FQDN when the PC is in a domain
  - each up IPv4 address that isn't loopback or 169.254
- **Dropped names:** a name that isn't a valid DNS name (an underscore, a non-ASCII letter) is dropped. With no name left, Setup exits 1.
- **The Caddyfile** (`installer/caddy/Caddyfile.template`, rendered to `<dataDir>\config\Caddyfile`):
  - **Global options:** `admin off`, `auto_https disable_redirects`, `skip_install_trust`, `storage file_system <dataDir>/caddy`, `https_port <https>`, and a rolled log in `logs\RampartCaddy`.
  - **The site:** one block for every name on the https port, with `tls internal` and `reverse_proxy 127.0.0.1:<app>`. It's never `localhost`.
  - **When the app is down:** `handle_errors 502 503 504` serves `{app}\caddy\offline\index.html`, with the status code kept.
  - **Nothing else:** nothing listens on 80, and there's no admin port.
  - **Escaping:** names and paths reach the file only after validation, and a quote, brace or newline can't get in.
- **`trust`:**
  - **Waiting for the root:** up to 60 s for `<dataDir>\caddy\pki\authorities\local\root.crt`. Anything but a CA certificate is refused.
  - **Then:** copies it to `config\trust\root.crt` and runs `certutil -addstore -f Root` (LocalMachine). It records `root.sha1` and `root.sha256`.
  - **On a rerun:** the same root runs no certutil, and a changed root deletes the old one by its sha1 first.
- **`untrust`** deletes the root by its recorded sha1. With none recorded, it does nothing.
- **The offline page** (`installer/caddy/offline/index.html`, M1) is static HTML outside the React app.
  - **The look:** only the six `COLORS` from `apps/web/src/look/tokens.ts`, and text at 16 px or more. The token font stacks fall back to system fonts, because the app's fonts are down with it.
  - **Nothing loaded:** no script and no external URL.
  - **What it says:** "Rampart isn't answering". It tells the shop to restart the computer Rampart is on, then to ask the person who helps them, with IT details below.

### Installed start (S2)
- **Static rule `installed-database-url-no-password`:** an installed config whose `DATABASE_URL` has a password is refused, naming the key and never the value, beside `installed-key-file-only`.
- **Runtime rules, in this order** (`INSTALLED_START_RULE_IDS`): `installed-data-dir`, `installed-key-unreadable`, `installed-key-not-locked`, `installed-file-store`, `installed-database-password`, `installed-database-unreachable`, `installed-limited-role`, `installed-schema-not-current`.
  - **`installed-key-unreadable`:** a `SecretKeyFileError`.
  - **`installed-file-store`:** the folder store won't open.
  - **`installed-database-password`:** `key\database-password` is missing, unreadable, not locked to this account, or not 32–128 `[A-Za-z0-9]` (one trailing newline is allowed), or the server answers 28P01, which is never retried.
  - **`installed-database-unreachable`:** a connection is refused or reset, or times out, or the server answers 57P03. Each is retried every 1 s for up to 60 s, logging `waiting for the database` once. Past that, the rule names `host:port`. Any other error code fails at once with this rule, naming the code.
- **Advice:** every message ends with what to do: "restart the computer; if that doesn't fix it, run Setup again and choose Repair". The password never reaches a log line.

### Ops api (A1, then A2)
`apps/api/src/contract/ops.ts` (A1) holds every shape below, the error codes `wizard_incomplete` (409) and `trust_unavailable` (404), `WIZARD_STEPS`, `STATUS_CHECKS`, `STEPS_IDS`, `PROJECT_HELP_LINKS` and `PLAIN_WORDS_BANNED`.

- **Storage (A1):**
  - **The table:** `ops_settings (key text COLLATE "C" PRIMARY KEY, value text NOT NULL (JSON), updated_by text NULL REFERENCES "user", updated_at text NOT NULL)`, migration 0002 by drizzle-kit.
  - **Its rules:** it is Postgres-only. `PINNED_DIFFERENCES` gains `ops_settings: table only in postgres`. The SQLite tool skips it, and accepts an empty one in its target. The app role gets SELECT, INSERT and UPDATE on it.
  - **Keys:** `helper` → `{ name, phone, email }`, and `wizard` → `{ done: WizardStep[], finishedAt: string | null }`.
  - **Writes:** every write runs in `writeTx` with `recordAudit` (entity `ops_settings`, the key as id, before and after). Saving an equal value writes nothing.
  - **A stored value that fails its schema** reads as unset, and the log names the key, never the value.
- **Routes**, all inside the guard, each with its `ROUTE_MATRIX` entry:

| Route | Access | Owner | Answer |
|---|---|---|---|
| `GET /api/ops/help` | public | A1 | `{ helper: Helper \| null, links: PROJECT_HELP_LINKS }` |
| `PUT /api/ops/helper` | admin | A1 | body `{ name, phone, email }`, each `string \| null`, all null clears; `{ helper }`; audit `ops.helper_updated`; marks `helper` done |
| `GET /api/ops/wizard` | admin | A1 | `{ required, steps: { id, done }[], finishedAt }` |
| `POST /api/ops/wizard/steps/:step` | admin | A1 | `helper` or `trust`, done; a repeat changes nothing; audit `ops.wizard_step_done` |
| `POST /api/ops/wizard/finish` | admin | A1 | 409 `wizard_incomplete` with `details.steps` until every step is done; audit `ops.wizard_finished` once |
| `GET /api/ops/status[?fresh=true]` | session | A2 | see Status |
| `GET /api/ops/trust` | session | A2 | `{ available: true, address, names, rootSha256, windowsFile, otherFile }` or `{ available: false, reason: 'not_installed' \| 'not_ready' }` |
| `GET /api/ops/trust/windows` | session | A2 | `Trust-Rampart-<name>.cmd`, attachment |
| `GET /api/ops/trust/root.crt` | session | A2 | `Rampart-<name>.crt`, PEM, `application/x-x509-ca-cert`, attachment |

- **Helper rules:**
  - **name:** 1–100 characters after trimming and NFC, with no control characters
  - **phone:** 3–40 of `[0-9+().\- ]`, with at least one digit
  - **email:** at most 254 characters, `local@domain`
  - **contact:** a name needs a phone or an email
- **Wizard:**
  - **Steps:** `WIZARD_STEPS = ['account', 'two-step', 'helper', 'trust']`. `account` and `two-step` are always done for a full admin session.
  - **When it shows:** `required` is `config.installed && finishedAt === null`. Backup-update inserts its steps before `trust`.
- **Status (A2):**
  - **Checks**, in `STATUS_CHECKS` order: `running` (always GO), `network` ("Other computers can reach Rampart") and `disk-encrypted` ("Disk is encrypted").
  - **Each check** answers `{ id, state: 'go' | 'nogo' | 'na', line, details: string[] }`.
  - **The answer:** `{ kind: 'ok' }`, or `{ kind: 'todo', check, title, text, action: { kind: 'steps', steps: 'network-private' | 'bitlocker-on', label } }` for the first NO GO in check order. An `na` check is never the answer.
  - **Outside installed mode on Windows,** `network` and `disk-encrypted` are `na`.
  - **The probe:** one fixed PowerShell script, run as `%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe -NoProfile -NonInteractive -Command`, for the data folder's validated drive letter.
    - **BitLocker** (shell property `System.Volume.BitLockerProtection`): 1 is GO, 2 is NO GO, and anything else is `na`, with the raw value in the details.
    - **Network** (`Get-NetConnectionProfile`): any Public profile is NO GO, all Private or DomainAuthenticated is GO, and none is `na`.
  - **Timing:** results are cached for 5 minutes. `fresh=true` runs the probe at most once every 10 s, and concurrent requests share one run. A probe running past 15 s is killed, and its checks are `na`, "Couldn't check".
  - **Details** hold the version, the mode, the ports, the names and the data folder. They hold no password and no URL with one.
- **Trust (A2):**
  - **Not installed** is `not_installed`. A missing, garbled or non-CA `config\trust\root.crt` is `not_ready`, logged.
  - **Names** come from `install.json` and are revalidated. `address` is `https://<first name>`, with `:<port>` unless the port is 443.
  - **The `.cmd`** is ASCII with CRLF. It echoes only the PEM's lines (base64) into `%TEMP%\rampart-root-<16 hex>.crt`, then runs `"%SystemRoot%\System32\certutil.exe" -user -addstore Root` on it (no admin needed: Windows asks once). It deletes the temp file and prints plain words.
- **Plain words:** `PLAIN_WORDS_BANNED` = certificate, SSL, TLS, HTTPS, port, database, Postgres, Caddy, service, firewall, DNS, IP address, root, CA. No main screen and no status `line`, `title` or `text` shows one, as a whole word in any case. Text inside "Details for your IT helper", and an address shown as an address, are exempt.

### Screens (U1, on L1)
- **The wizard:**
  - **When it shows:** for an admin whose `GET /api/ops/wizard` says `required`, it replaces the app after sign-in and two-step, at the first step not done, "STEP n OF 4".
  - **Who helps you:** "Someone helps us" (recommended) or "No one yet".
  - **Other computers:** Windows, Mac, iPhone or iPad, Android, or "Only this computer". Each gives its download or written steps.
  - **The end:** "Finish" (blue) leads to `/status`.
- **The status page** (`/status`, in the nav as "Status"): the answer block, the tiles, "Details for your IT helper", and "Show me how" steps ending in "I did it. Check again" (`fresh=true`).
- **`/trust`** reuses the trust step, without a counter.
- **Get help** sits in the masthead and on every pre-sign-in and wizard screen. It shows the helper (name, `tel:` and `mailto:` links), or "No helper is set up yet. Ask the person who set up Rampart.", then any links.

### Conventions (everyone)
- **Never touch the human's install:**
  - 127.0.0.1:3800–3809, and 5432 (the human's own Postgres service; never stop a process you didn't start)
  - `apps/api/data/` and `D:/Projects/Rampart-install/` (never print the env file)
  - the compose project `rampart-install`
- **Never on this machine:** register a service, add a firewall rule, trust a root, or run a built Setup.exe. Install tests run only with `CI=true` and `RUNNER_OS=Windows` (N1's guard). An ACL change on a file in your temp folder is fine.
- **Ports** (run `netsh interface ipv4 show excludedportrange protocol=tcp` first):

  | Slice | App servers | Scratch Postgres |
  |---|---|---|
  | L1 | 3200–3201 | — |
  | A1 | 3210–3219 | 5461 |
  | S2 | 3220–3229 | 5462 |
  | M1 | 3230–3239 | — |
  | Q1 | 3240–3249 | 5463 |
  | N2 | 3250–3259 | 5464 |
  | A2 | 3260–3269 | 5465 |
  | U1 | 3270–3279 | 5466 |
  | V1 | 3280–3284 | 5467 |
  | X2 | 3285–3289 | 5468 |

  e2e uses 3810–3813 when the defaults are reserved.
- **Seeing installed pages locally:**
  1. Follow the brief's installed run from source.
  2. Write the app password to `<dir>\key\database-password` and lock it: `icacls <file> /inheritance:r /grant:r "<you>:(R)" "*S-1-5-32-544:(F)"`.
  3. Set `DATABASE_URL` with no password.
  4. Run `node installer/fetch.ts --only caddy`, then `installer/.cache/caddy/caddy.exe run` in the foreground. Its Caddyfile has the global options above, `storage` in your temp folder, and `https://localhost:<port>, https://127.0.0.1:<port>` with `tls internal` and `reverse_proxy 127.0.0.1:<app>`.
  5. Point agent-browser there, ignoring certificate errors, at 375×812 and 1280×800.
  6. Stop Caddy by its pid. Never trust its root here.

  The real trust is proven on CI and later by the human.
- **CI before the wave PR:** only N2 and V1 may get CI early, because their install checks run only on CI.
  - Push `<slice-branch>-ci-base` at the wave's starting commit, and open a **draft** PR `[throwaway CI] <slice>` from the slice branch into it. Never into `main` or the wave head.
  - When done, close it and run `git push origin --delete` on both throwaway branches. Put the run URL in your report.
  - Every other slice gets its first CI from the wave PR.
- **CI traps:**
  - the windows runner is the RID-500 Administrator (`LA` in SDDL)
  - the repo path contains `fun-thinking-rampart`, so a leak check must not match on "rampart"
  - CI's Postgres is `rampart:rampart` on 5432; installed Postgres uses its own port
  - semgrep's `react-insecure-request` blocks a literal `fetch('http://…')`, so build loopback URLs from a port constant
  - every `uses:` is SHA-pinned, and `tests/repo/ci-workflow.test.ts` pins every job
- **TLS clients in tests** skip only when `loopbackInterceptor` (`e2e/helpers/tls.ts`) sees Norton's re-signing, and never with `CI=true`. Semgrep can't run locally (Norton).
- **Carried over:**
  - the lockfile isn't changed, and `corepack pnpm` only
  - spawned tests get `{ timeout: 120_000 }`, and a vitest file that crashes with 0xC0000409 is rerun alone
  - `gitleaks:allow` goes on each fake credential's own line
  - existing test names stay, unless their file is replaced
  - no output line holds a password, a key or a URL with a password
- **Undo for A1** (as a superuser, only when `SELECT count(*) FROM drizzle.__drizzle_migrations;` answers 3):
  ```sql
  DROP TABLE ops_settings;
  DELETE FROM drizzle.__drizzle_migrations WHERE id = (SELECT max(id) FROM drizzle.__drizzle_migrations);
  ```

## Per-slice detail

### L1: Look: the answer block, gauge tiles, wizard frame, choices and IT details
- **Scope:** add look B's controls to `apps/web/src/look/` from the plan's Look and the draft's B column:
  - `AnswerBlock` (todo red with one white button, or ok blue with none)
  - `GaugeGrid` and `GaugeTile` (GO, NO GO or — over one line; 2 columns, 3 from 768 px)
  - `WizardFrame` (the "STEP n OF m" counter, a graduated scale, a 28 px title, one primary button)
  - `ChoiceList` (a full-width radio group, 48 px targets, the recommended choice outlined in blue)
  - `ITDetails` ("Details for your IT helper", a button with `aria-expanded`)
  - `StepsList` (numbered balloons)

  Add the answer sizes, 30 px and 48 px, as tokens. Show everything in `Specimen`. No new colour, no data fetching.
- **Files owned:** `apps/web/src/look/tokens.ts`, `apps/web/src/look/tokens.css`, `apps/web/src/look/tokens.test.ts`, `apps/web/src/look/contrast.test.ts`, `apps/web/src/look/index.ts`, `apps/web/src/look/Specimen.tsx`, `apps/web/src/look/Specimen.module.css`, `apps/web/src/look/AnswerBlock.tsx` (new), `apps/web/src/look/AnswerBlock.module.css` (new), `apps/web/src/look/GaugeTile.tsx` (new), `apps/web/src/look/GaugeTile.module.css` (new), `apps/web/src/look/WizardFrame.tsx` (new), `apps/web/src/look/WizardFrame.module.css` (new), `apps/web/src/look/ChoiceList.tsx` (new), `apps/web/src/look/ChoiceList.module.css` (new), `apps/web/src/look/ITDetails.tsx` (new), `apps/web/src/look/StepsList.tsx` (new), `apps/web/src/look/gauge.module.css` (new), `apps/web/src/look/gauge.test.tsx` (new)
- **Success criteria:**
  - `[test]` the six colours are unchanged, the text sizes add 30 and 48, and every size is at least 16 px, mirrored in tokens.css — apps/web/src/look/tokens.test.ts › sets every text size at 16 px or more, with the plan scale, mirrored in tokens.css
  - `[test]` white on Signal Red, white on Draft Blue, Ink and Graphite on Sheet and on Vellum, and Red on Sheet are each at least 4.5:1 — apps/web/src/look/contrast.test.ts › every pair the gauge panel uses is at least 4.5:1
  - `[test]` a todo block has "1 THING TO DO", one title and exactly one button; an ok block has "ALL OK" and no button — apps/web/src/look/gauge.test.tsx › the answer block holds one thing to do and one button
  - `[test]` each tile's text and accessible name carry GO, NO GO or —, never colour alone — apps/web/src/look/gauge.test.tsx › a gauge tile always says its state in words
  - `[test]` the choices are one radio group, arrow keys move the choice, and the recommended choice is marked and named "Recommended" — apps/web/src/look/gauge.test.tsx › choices are one radio group with the recommended one marked
  - `[test]` the frame shows "STEP 3 OF 4", a scale at 3 of 4, and one primary button — apps/web/src/look/gauge.test.tsx › the wizard frame shows its step and one primary button
  - `[test]` IT details stay hidden until the button is pressed, and toggle `aria-expanded` — apps/web/src/look/gauge.test.tsx › IT details stay hidden until asked for
  - `[manual]` the specimen matches draft B at 375 px (2 tile columns, 30 px answer) and 1280 px (3 columns, 48 px) — run `corepack pnpm dev` on 3200 and 3201, open `/look.html`, and check with agent-browser at 375×812 and 1280×800
- **Depends on:** —
- **One-way door:** none
- **Model:** opus

### A1: Ops api: the contract, `ops_settings`, the helper, Get help and wizard progress
- **Scope:** do the following. Leave status and trust to A2.
  - Write `contract/ops.ts`, the whole **Ops api** contract, A2's shapes included.
  - Add the table and migration 0002, its matrix entry, the parity pin, and the tool's skip.
  - Write the settings repository and A1's five routes, with their matrix entries.
  - Switch `roles.ts`'s own `LOOPBACK_HOSTS` to `isLoopbackHost`.
  - Add the audit actions wherever the audit contract lists actions.
- **Files owned:** `apps/api/src/contract/ops.ts` (new), `apps/api/src/contract/ops.test.ts` (new), `apps/api/src/contract/index.ts`, `apps/api/src/contract/error.ts`, `apps/api/src/contract/audit.ts`, `apps/api/db/pg/schema.ts`, `apps/api/db/pg/migrations/0002_ops_settings.sql` (new, generated), `apps/api/db/pg/migrations/meta/_journal.json`, `apps/api/db/pg/migrations/meta/0002_snapshot.json` (new), `apps/api/db/pg/roles.ts`, `apps/api/db/pg/roles.test.ts`, `apps/api/db/pg/parity.pg.test.ts`, `apps/api/db/pg/testing/shape.ts`, `apps/api/db/sqlite-to-postgres/tables.ts`, `apps/api/db/sqlite-to-postgres/target.ts`, `apps/api/db/sqlite-to-postgres/migrate.pg.test.ts`, `apps/api/src/db/tables.ts`, `apps/api/src/ops/settings.ts` (new), `apps/api/src/ops/routes.ts` (new), `apps/api/src/ops/ops.test.ts` (new), `apps/api/src/routes/index.ts`, `apps/api/src/security/route-matrix.ts`
- **Success criteria:**
  - `[test]` `ops_settings` is the one table only in Postgres, with exactly the contract's columns — apps/api/db/pg/parity.pg.test.ts › ops_settings is the one table only in postgres
  - `[test]` the matrix grants `ops_settings` SELECT, INSERT and UPDATE only — apps/api/db/pg/roles.test.ts › ops_settings is granted select, insert and update only
  - `[test]` the tool copies a fixture install and leaves `ops_settings` empty; a target with a row there is refused by name — apps/api/db/sqlite-to-postgres/migrate.pg.test.ts › the tool leaves ops_settings to the app
  - `[test]` the contract's examples parse, and `PLAIN_WORDS_BANNED` is the contract's list — apps/api/src/contract/ops.test.ts › the ops contract's shapes
  - `[test]` the helper's edges: blanks trimmed, all-null clears, a name with no phone or email is refused, and a bad phone or email or a control character is a 400 naming the field — apps/api/src/ops/ops.test.ts › the helper's name, phone and email are checked
  - `[test]` saving the same helper twice writes one audit event; clearing it is audited with before and after — apps/api/src/ops/ops.test.ts › saving the helper is audited once per change
  - `[test]` Get help answers signed out with the helper and the links, or `helper: null` — apps/api/src/ops/ops.test.ts › Get help answers signed out
  - `[test]` a stored value that fails its schema reads as unset, and the log names the key, not the value — apps/api/src/ops/ops.test.ts › an unreadable setting reads as unset
  - `[test]` `required` is true only for an installed config with the wizard unfinished; a contributor gets 403 — apps/api/src/ops/ops.test.ts › the wizard is required only on an unfinished installed Rampart
  - `[test]` marking a step twice changes nothing; finishing early is 409 `wizard_incomplete` naming the steps left; finishing twice writes one event — apps/api/src/ops/ops.test.ts › the wizard finishes once, after its steps
- **Depends on:** —
- **One-way door:** this adds one new, empty table, `ops_settings`, to the database. The human's own install gets it the next time it starts from the updated code, and no existing row or table changes. Undo: revert the slice's merge commit, then remove the table and its migration record with the two commands under "Undo for A1" in this sprint's Shared contract.
- **Model:** opus

### S2: Installed start: the database password file, plain rule ids, waiting for the database
- **Scope:** add the static rule, the runtime ids, the password file and the wait (contract **Installed start**), with injectable steps and a clock. The `5999` fix: assert only where the secret would appear, never across the whole output. Update the two folder and trial expectations so wave 1's `package` job stays green. Local and hosted starts are unchanged.
- **Files owned:** `apps/api/src/security/startup.ts`, `apps/api/src/security/startup.test.ts`, `apps/api/src/security/installed-start.ts`, `apps/api/src/security/installed-start.test.ts`, `apps/api/src/security/installed-start.pg.test.ts`, `tests/repo/installer-trial.test.ts`, `tests/repo/installer-folder.test.ts`
- **Success criteria:**
  - `[test]` installed mode with a password in DATABASE_URL breaks `installed-database-url-no-password`, naming the key, not the value — apps/api/src/security/startup.test.ts › installed mode keeps the database password out of the service file
  - `[test]` a missing, unlocked, empty or ill-formed password file breaks `installed-database-password`, and no pool opens — apps/api/src/security/installed-start.test.ts › installed-database-password refuses a missing or unlocked password file
  - `[test]` an installed server starts on the app role with the file's password, which no log line holds — apps/api/src/security/installed-start.pg.test.ts › an installed server starts with its password from the file
  - `[test]` refused for 3 s then up, the start goes on with one `waiting for the database` line; never up, it ends after 60 s (fake clock) with `installed-database-unreachable` naming host:port — apps/api/src/security/installed-start.test.ts › the installed start waits up to 60 s for its database
  - `[test]` 28P01 is `installed-database-password` at once, with no wait — apps/api/src/security/installed-start.test.ts › a refused password is not retried
  - `[test]` an unreadable key is `installed-key-unreadable`, and a store that won't open is `installed-file-store` — apps/api/src/security/installed-start.test.ts › the key and the file store fail with their own rule ids
  - `[test]` all eight ids run in the contract's order and stop at the first — apps/api/src/security/installed-start.test.ts › the installed checks run in order and stop at the first
  - `[test]` the bucket check no longer fails when a timestamp holds `5999` — apps/api/src/security/startup.test.ts › server checks its bucket before it opens the database
  - `[test]` the trial's installed start stops at `installed-database-password` with its key locked to the service account — tests/repo/installer-trial.test.ts › the installed start locks its key to the service account
  - `[test]` the folder runs installed mode with the password file — tests/repo/installer-folder.test.ts › the folder runs Rampart in installed mode on its limited role
- **Depends on:** —
- **One-way door:** none
- **Model:** opus

### M1: Setup's machine steps: install.json, ports, the Visual C++ runtime, Caddy and its root, the firewall rule
- **Scope:** pin `vcredist` and write M1's step files, the Caddyfile template and the offline page (contract **Setup's steps**, **HTTPS**). Use Microsoft's versioned download URL, never `aka.ms`. Read the redistribution terms and record them in COMPONENTS.md; terms that forbid it go to the queue as BLOCKED, and you stop. Windows tools are injectable, so the tests see each call. The real-Caddy test runs with `RAMPART_PACKAGE_DIR` on loopback ports 3230–3239, with storage in your temp folder.
- **Files owned:** `installer/components.json`, `installer/COMPONENTS.md`, `tests/repo/installer-components.test.ts`, `installer/setup/run.ts` (new), `installer/setup/install-file.ts` (new), `installer/setup/ports.ts` (new), `installer/setup/vcredist.ts` (new), `installer/setup/https.ts` (new), `installer/setup/firewall.ts` (new), `installer/caddy/Caddyfile.template` (new), `installer/caddy/offline/index.html` (new), `tests/repo/setup-machine.test.ts` (new), `tests/repo/setup-https.test.ts` (new)
- **Success criteria:**
  - `[test]` `vcredist` is pinned by version 14.x, size and SHA-256 on Microsoft's own https host, and COMPONENTS.md names it with its terms — tests/repo/installer-components.test.ts › every component is pinned by version, size and SHA-256
  - `[test]` the runtime is installed only when missing or older; 0, 1638 and 3010 succeed (3010 says `restart-later`), another code exits 1 in plain words, and a wrong SHA-256 refuses before running — tests/repo/setup-machine.test.ts › the Visual C++ runtime is installed only when missing
  - `[test]` `write` keeps `schema` and `dataDir`, adds the keys, refuses another `dataDir` or non-JSON without writing, and writes no BOM through a rename — tests/repo/setup-machine.test.ts › install.json keeps its schema and data folder
  - `[test]` a reserved port and a busy port are skipped, a free recorded port is kept, https goes 443 → 8443 → 9443 → 10443, and with none left it exits 1 — tests/repo/setup-machine.test.ts › ports avoid Windows' reserved ranges and busy ports
  - `[test]` names are the computer name, `.local`, the FQDN in a domain and the private IPv4s; loopback, 169.254 and non-DNS names are dropped; none left exits 1 — tests/repo/setup-machine.test.ts › server names are the computer's names and addresses
  - `[test]` the Caddyfile has admin off, no :80, `skip_install_trust`, storage under the data folder, `reverse_proxy 127.0.0.1:<app>`, every name, and the error pages; a quote, brace or newline can't reach it — tests/repo/setup-machine.test.ts › the Caddyfile serves only HTTPS to the app on loopback
  - `[test]` trust waits up to 60 s, refuses a non-CA, copies the root, runs System32 certutil `-addstore -f Root` and records both hashes; the same root runs nothing, a changed one is swapped, and untrust deletes by the recorded sha1 — tests/repo/setup-machine.test.ts › the root is trusted once and removed by its thumbprint
  - `[test]` the rule is deleted, then added for TCP on the https port, private profile, caddy.exe only; removing a missing rule exits 0 — tests/repo/setup-machine.test.ts › the firewall rule allows only the HTTPS port on private networks
  - `[test]` every tool runs by absolute System32 or `{app}` path, with an argument array and no shell — tests/repo/setup-machine.test.ts › steps run Windows tools by absolute path with no shell
  - `[test]` the offline page uses only the six token colours, no script, no external URL, and nothing under 16 px — tests/repo/setup-machine.test.ts › the offline page keeps the look with no script
  - `[test]` with `RAMPART_PACKAGE_DIR`, the real Caddy on the rendered file serves a stub app over HTTPS to a client trusting only its root, by `localhost` (SNI) and `127.0.0.1` (no SNI) with name checks. Nothing answers on 80 or an admin port, and a stopped stub gives the offline page with 502 — tests/repo/setup-https.test.ts › Caddy serves the app over HTTPS from its own root
  - `[manual]` the offline page reads plainly at 375 px and 1280 px — open it through the local Caddy with agent-browser
- **Depends on:** —
- **One-way door:** none
- **Model:** opus

### Q1: Setup's data steps: the data folder's ACLs, the Postgres cluster, roles and password files
- **Scope:** write `data-folder.ts` and `database.ts` (contract **The data folder**, **Database**). Account names are arguments: locally, your own account stands in for each service account. The real tests run with `RAMPART_PACKAGE_DIR` (the folder's `initdb`, `pg_ctl`, `psql`, `provision.js` and `migrate.js`), on 5463 in your temp folder. Add `tests/repo/setup-*.test.ts` to the `package` job's folder-test step. Don't start `server.js`: S2's password file isn't on this branch.
- **Files owned:** `installer/setup/data-folder.ts` (new), `installer/setup/database.ts` (new), `tests/repo/setup-data.test.ts` (new), `.github/workflows/pod-ci.yml`, `tests/repo/ci-workflow.test.ts`
- **Success criteria:**
  - `[test]` each folder gets exactly the contract's protected ACL by SID, with no Users, Everyone or Authenticated Users; a rerun gives the same SDDL and keeps existing files (Windows) — tests/repo/setup-data.test.ts › the data folder gets exactly the contract's ACLs
  - `[test]` each password is written only after its file is locked; the app's passes `checkKeyFileLocked` for its account, the setup ones allow Administrators only, and an existing file is kept byte for byte — tests/repo/setup-data.test.ts › each password is written only into a locked file
  - `[test]` a fresh `init` makes a UTF8, locale-C cluster with scram, `listen_addresses` 127.0.0.1 and a loopback-only hba; a recorded database with no cluster exits 1, making nothing; an existing cluster is untouched — tests/repo/setup-data.test.ts › the cluster is made once and never over lost data
  - `[test]` `provision` and `migrate` make the database, both roles and the matrix, and a rerun changes nothing. A deleted app password file gets a reset password that connects. A deleted admin file exits 1 in plain words — tests/repo/setup-data.test.ts › provision and migrate rerun cleanly and repair a lost password
  - `[test]` no generated password appears in any argument, stdout, stderr or log of a run — tests/repo/setup-data.test.ts › no password reaches an argument or an output
  - `[test]` the package job runs `tests/repo/setup-*.test.ts` with the folder tests — tests/repo/ci-workflow.test.ts › package job builds, smoke-tests and trial-installs Setup.exe on windows
- **Depends on:** —
- **One-way door:** none
- **Model:** opus

### N2: Setup.exe: three services, first install, Repair and uninstall, tested on CI
- **Scope:** rewrite `Rampart.iss` for the contract's flow, write the three service files and `services.ts`, add `--test-fail-at` to `build-setup.ts`, and replace the trial (delete `installer/trial/` and its test). Setup's own pages are plain:
  - welcome, then working, then finish with the address
  - no folder or ready page
  - no word from `PLAIN_WORDS_BANNED`

  The `package` job (60-minute timeout) builds versions 1 and 2 and the fail-at builds, then runs the install tests. Use the throwaway-PR rule for early CI.
- **Files owned:** `installer/inno/Rampart.iss`, `installer/services/Rampart.xml` (new), `installer/services/RampartPostgres.xml` (new), `installer/services/RampartCaddy.xml` (new), `installer/setup/services.ts` (new), `installer/build-setup.ts`, `installer/README.md`, `installer/trial/hold.mjs` (deleted), `installer/trial/RampartTrial.xml` (deleted), `tests/repo/installer-trial.test.ts` (deleted), `tests/repo/installer-setup.test.ts` (new), `.github/workflows/pod-ci.yml`, `tests/repo/ci-workflow.test.ts`
- **Success criteria:**
  - `[test]` the AppId is unchanged; the steps run from `AfterInstall`, never `ssPostInstall`; the fail hook exists only under `TestFailAt`; and no Setup page text holds a banned word — tests/repo/installer-setup.test.ts › the script installs by its steps and rolls back on failure
  - `[test]` each service runs as its virtual account with its own `TEMP`, `TMP` and logs, a restart policy, and Rampart depending on RampartPostgres; Rampart's environment holds no password or `RAMPART_SECRET_KEY` — tests/repo/installer-setup.test.ts › each service runs as its own account with its own folders
  - `[test]` `wait-running` waits past START_PENDING for up to 60 s, and `wait-health` trusts only the system store — tests/repo/installer-setup.test.ts › services are waited for past START_PENDING
  - `[test]` (CI) a silent install leaves three Automatic services running as their accounts, and `https://<computername>:<port>/api/health` 200 with the system store. The private-only rule and the root in LocalMachine Root are there. Only Caddy listens beyond loopback, and install.json and the ACLs match the contract — tests/repo/installer-setup.test.ts › install: three services, HTTPS, firewall, trust
  - `[test]` (CI) Rampart comes back after its database restarts, and after its node process is killed — tests/repo/installer-setup.test.ts › Rampart comes back after its database and after a crash
  - `[test]` (CI) Repair leaves a sentinel row and file, the password files and the root unchanged, with every service running, and a deleted app password file is restored — tests/repo/installer-setup.test.ts › Repair changes no data and restarts everything
  - `[test]` (CI) version 2 over version 1 exits non-zero, changes nothing, and leaves version 1 serving — tests/repo/installer-setup.test.ts › another version refuses and changes nothing
  - `[test]` (CI) a fail-at first install leaves no service, rule or root, and a retry succeeds; a fail-at Repair leaves every service running — tests/repo/installer-setup.test.ts › a failed Setup leaves Rampart as it found it
  - `[test]` (CI) uninstall removes the services, the rule, the root, the program folder and the shortcuts, and keeps the data and `DataDir`; a reinstall serves the same data — tests/repo/installer-setup.test.ts › uninstall keeps the data and a reinstall finds it
  - `[test]` each Setup.exe's `.sha256` matches its bytes — tests/repo/installer-setup.test.ts › Setup.exe ships with its SHA-256
  - `[test]` the package job's steps, timeout, artifacts and pins, with six jobs and permissions unchanged — tests/repo/ci-workflow.test.ts › package job builds, smoke-tests and trial-installs Setup.exe on windows
- **Depends on:** S2, M1, Q1
- **One-way door:** none
- **Model:** opus

### A2: Ops api: the status checks and the trust downloads
- **Scope:** write the status checks, the probe, the trust routes and an `install.json` reader (contract **Status**, **Trust**). Register them in `ops/routes.ts`, and add their matrix entries. Probes and the clock are injectable through `buildApp` and `createHarness`. Status words and details come from the api; the "Show me how" steps are the web's.
- **Files owned:** `apps/api/src/ops/routes.ts`, `apps/api/src/ops/status.ts` (new), `apps/api/src/ops/probes.ts` (new), `apps/api/src/ops/trust.ts` (new), `apps/api/src/ops/install-file.ts` (new), `apps/api/src/ops/status.test.ts` (new), `apps/api/src/ops/probes.test.ts` (new), `apps/api/src/ops/trust.test.ts` (new), `apps/api/src/app.ts`, `apps/api/src/routes/index.ts`, `apps/api/src/testing/harness.ts`, `apps/api/src/security/route-matrix.ts`
- **Success criteria:**
  - `[test]` all GO answers ok; the first NO GO in check order is the one todo; `na` is never the answer — apps/api/src/ops/status.test.ts › the top answer is the first NO GO, or All OK
  - `[test]` local, hosted or non-Windows gives `running` GO and the other checks `na` — apps/api/src/ops/status.test.ts › only an installed Rampart on Windows checks the PC
  - `[test]` results are cached for 5 min, `fresh` runs at most every 10 s, concurrent requests share one run, and a probe past 15 s is killed with its checks `na` — apps/api/src/ops/status.test.ts › the checks are cached, and a slow probe never holds the page
  - `[test]` BitLocker 1, 2 and other values, and Public, Private and no profiles, map to the contract's states — apps/api/src/ops/probes.test.ts › probe answers map to GO, NO GO or —
  - `[test]` the probe is the one fixed script, run by absolute path with no shell, and a drive letter that isn't one refuses — apps/api/src/ops/probes.test.ts › the probe runs one fixed script
  - `[test]` on Windows, unelevated, the real probe answers in a form the parser reads (skipped elsewhere) — apps/api/src/ops/probes.test.ts › the probe reads this PC without admin rights
  - `[test]` no line, title or text holds a banned word; the details hold the version, ports and data folder, and no password — apps/api/src/ops/status.test.ts › status speaks plain words and keeps detail for the helper
  - `[test]` not installed is `not_installed`; a missing, garbled or non-CA root is `not_ready` and logged; the address leaves out `:443` — apps/api/src/ops/trust.test.ts › the trust files exist only for a ready installed Rampart
  - `[test]` the `.cmd` is ASCII and CRLF, echoes only base64 lines, runs System32 certutil `-user -addstore Root`, removes its temp file and carries the same root as `root.crt`; names and file names are validated — apps/api/src/ops/trust.test.ts › the Windows file adds exactly the served root for this user
  - `[test]` `root.crt` is the PEM, as an attachment with its content type — apps/api/src/ops/trust.test.ts › the root downloads as a certificate file for Macs and phones
- **Depends on:** A1
- **One-way door:** none
- **Model:** opus

### U1: Screens: the wizard, the status page, Get help and the trust page
- **Scope:** build the contract's **Screens** on L1's controls, from the contract only (stub fetches in tests). Add the `/status` nav route and the `/trust` route, the masthead's Get help, and the AuthFrame's Get help. Add the status page to `e2e/look.spec.ts` in local mode, routing `/api/ops/status` to a fixture. The "Show me how" steps for `network-private` and `bitlocker-on`, and the trust steps for each kind of computer, are plain numbered steps in `show-me-how.ts` and `trust-steps.ts`.
- **Files owned:** `apps/web/src/help/GetHelp.tsx` (new), `apps/web/src/help/help.module.css` (new), `apps/web/src/help/help.test.tsx` (new), `apps/web/src/pages/wizard/WizardGate.tsx` (new), `apps/web/src/pages/wizard/HelperStep.tsx` (new), `apps/web/src/pages/wizard/TrustStep.tsx` (new), `apps/web/src/pages/wizard/trust-steps.ts` (new), `apps/web/src/pages/wizard/wizard.module.css` (new), `apps/web/src/pages/wizard/wizard.test.tsx` (new), `apps/web/src/pages/status/StatusPage.tsx` (new), `apps/web/src/pages/status/show-me-how.ts` (new), `apps/web/src/pages/status/status.module.css` (new), `apps/web/src/pages/status/status.test.tsx` (new), `apps/web/src/auth/Gate.tsx`, `apps/web/src/auth/gate.test.tsx`, `apps/web/src/auth/auth.module.css`, `apps/web/src/App.tsx`, `apps/web/src/App.test.tsx`, `apps/web/src/shell/Masthead.tsx`, `apps/web/src/shell/Masthead.module.css`, `apps/web/src/shell/routes.tsx`, `apps/web/src/shell/Shell.test.tsx`, `e2e/look.spec.ts`
- **Success criteria:**
  - `[test]` an admin whose wizard is required gets the wizard at the first step not done; a contributor, or `required: false`, gets the app; a failed fetch shows plain words with Retry — apps/web/src/auth/gate.test.tsx › an unfinished installed Rampart shows its admin the wizard
  - `[test]` "STEP 3 OF 4", with "Someone helps us" recommended: Next saves through PUT and shows field errors in plain words; "No one yet" marks the step done — apps/web/src/pages/wizard/wizard.test.tsx › the helper step saves or skips, one question on its screen
  - `[test]` each kind of computer gets its download link or steps; `not_ready` offers "Check again"; Finish marks trust done, finishes and opens `/status` — apps/web/src/pages/wizard/wizard.test.tsx › the trust step gives each kind of computer its download and steps
  - `[test]` a reload resumes at the first step not done — apps/web/src/pages/wizard/wizard.test.tsx › the wizard resumes at the first step not done
  - `[test]` ok shows the blue block with no button; todo shows the red block with one button; "Show me how", then "I did it. Check again", refetches with `fresh=true`; IT details stay hidden until asked — apps/web/src/pages/status/status.test.tsx › the status page shows one answer, then every check in words
  - `[test]` no wizard screen or status state shows a banned word outside IT details and addresses — apps/web/src/pages/status/status.test.tsx › no technical words on the main screens
  - `[test]` Get help is in the masthead and on sign-in, setup and wizard screens, signed out too, showing the helper with tel: and mailto: links, or the no-helper line, then the links — apps/web/src/help/help.test.tsx › Get help shows the shop's helper on every screen
  - `[test]` the nav has Status, and `/status` and `/trust` render their pages — apps/web/src/shell/Shell.test.tsx › the nav lists Status
  - `[test]` the status page holds the look (fonts, 16 px minimum, token colours, no CSP violation), with `/api/ops/status` fulfilled from a contract-shaped todo, because A2's route isn't on this branch — e2e/look.spec.ts › the status page holds the look
  - `[manual]` the wizard (both steps, and each kind of computer) and the status page (ok, and each todo) match draft B at 375 px and 1280 px — an installed run behind the local Caddy (Conventions), with agent-browser at 375×812 and 1280×800
- **Depends on:** L1, A1
- **One-way door:** none
- **Model:** sonnet

### V1: CI proof: a Windows without the runtime, a fresh trust store, the wizard in a browser
- **Scope:** do the following, with the throwaway-PR rule for early CI.
  - Add a `clean-windows` job (windows-latest, 45 min). In a Windows Server Core container matching the runner's build, pinned by digest, mount the app folder and the pinned `vc_redist`, then prove the runtime step. If no such image lacks the runtime, queue it as PENDING and stop that criterion.
  - In the `package` job, after N2's install tests, add the trust test and a Playwright run. Playwright uses chromium with no certificate overrides, on `https://<computername>:<port>/`. It walks setup, two-step (TOTP from the manual key), helper and trust to `/status`, and uploads screenshots at 375 px and 1280 px.
- **Files owned:** `.github/workflows/pod-ci.yml`, `tests/repo/ci-workflow.test.ts`, `tests/repo/installer-clean.test.ts` (new), `tests/repo/installer-https.test.ts` (new), `tests/installed/wizard.spec.ts` (new), `playwright.installed.config.ts` (new)
- **Success criteria:**
  - `[test]` (CI) in the container, with no `vcruntime140.dll`, the bundled `postgres.exe` fails to load; after `vcredist ensure`, `initdb`, a start and `select 1` work — tests/repo/installer-clean.test.ts › the bundled Postgres starts on a Windows without the runtime once Setup's step installs it
  - `[test]` (CI) the `.cmd`'s PEM equals `root.crt` and `config\trust\root.crt`; a client trusting only it reaches every name and IP with name checks, and with no CA it fails — tests/repo/installer-https.test.ts › a fresh trust store trusts Rampart after the download alone
  - `[test]` (CI) under `NT SERVICE\Rampart`, status gives `network` and `disk-encrypted` from the probe, not "Couldn't check" — tests/repo/installer-https.test.ts › the status probes work as the Rampart service
  - `[test]` (CI) chromium, trusting only the system store, loads the page with no certificate error and walks the wizard to the status page — tests/installed/wizard.spec.ts › the wizard runs in a browser with no certificate warning
  - `[test]` the `clean-windows` job, its timeout and image digest, and the package job's new steps, with seven jobs and permissions unchanged — tests/repo/ci-workflow.test.ts › clean-windows job proves the runtime step
- **Depends on:** N2, A2, U1
- **One-way door:** none
- **Model:** opus

### X2: Docs: the brief, feature details, SECURITY.md
- **Scope:** bring the docs up to this sprint, citing only files and tests merged by wave 2. Describe V1's jobs from this contract.
  - **The brief:** the Parts, Stack, CI, Smoke recipe (the password file, the local Caddy, building Setup and never running it here) and Key URLs (`/status`, `/trust`, `/api/ops/*`). Replace every "arrives with N1" line.
  - **`installed-mode.md`:** the services, Setup, the ACLs, HTTPS and the new rules.
  - **New:** `first-run-wizard.md` and `status-page.md`.
  - **`setup-and-sign-in.md`:** the wizard after setup.
  - **SECURITY.md:** STRIDE rows `Setup and its services`, `local HTTPS and trust` and `ops api`. Known gaps gain the root without name constraints, the unsigned Setup.exe, and the trust file carried by hand.
  - **README:** the parts.
  - **Not here:** features.md is unchanged, and USER-GUIDE.md is sprint cui-and-open's.
- **Files owned:** `pod-docs/codebase-structure.md`, `pod-docs/feature-details/installed-mode.md`, `pod-docs/feature-details/first-run-wizard.md` (new), `pod-docs/feature-details/status-page.md` (new), `pod-docs/feature-details/setup-and-sign-in.md`, `SECURITY.md`, `tests/repo/security-md.test.ts`, `tests/repo/docs-installed.test.ts`, `README.md`
- **Success criteria:**
  - `[test]` the three new STRIDE rows cite, in each cell, a path that exists — tests/repo/security-md.test.ts › the installer sprint's rows cite what exists
  - `[test]` Known gaps names the root without name constraints, the unsigned Setup.exe and the trust file carried by hand, with the earlier gaps — tests/repo/security-md.test.ts › names every known gap
  - `[test]` the brief and the four feature docs cite only paths, `file › test` names and rule ids that exist, and no "arrives with N1" is left — tests/repo/docs-installed.test.ts › the installer docs cite only what exists
- **Depends on:** N2, A2, U1
- **One-way door:** none
- **Model:** sonnet

## Sprint summary

- **Synced with merge-target:** up to date (`main` didn't move during the sprint; still bbdd13d).
- **Slices shipped:**
  - L1, A1, S2, M1 and Q1 in wave 1: PR #87, merged at the human's word at gate 6 for A1's one-way door (the `ops_settings` table), 2446cde.
  - N2, A2 and U1 in wave 2: PR #91, auto-merged, b08d675.
  - V1 and X2 in wave 3: PR #96, auto-merged, 6927b67.
- **Queue entries:** resolved 13 (10 from this sprint, 3 carried over from shop-mode), deferred 14. Each deferred entry is in `pod-docs/handoff-queue.md`.
  - **For the human:**
    - the Visual C++ runtime's redistribution terms (M1)
    - the all-"—" ALL OK answer (A2)
    - the device trust steps (U1)
    - Setup's exit code 5 (N2)
    - a Repair that stops when another program has the database port (N2)
    - BitLocker read as the service, and the WMI grant (wave 2 fix)
  - **For the sprint-planner:**
    - the relative-path guard in `runTool` (M1, Q1)
    - the https-only wizard gate (U1)
    - Inno's rollback through `{code:}`, for backup-update's updater (N2)
    - `services.ts configure` for the next contract (N2)
    - the database-down session screen (orchestrator)
    - the trust-steps wording (V1)
    - V1's contract deviation and the `clean-windows` re-pin (V1)
    - carried from shop-mode: a failed upgrade leaving the service stopped (N1, for backup-update's updater)
- **Slice log:**
  - **L1:** opus · high · test-first yes · runtime: the look page at 375 and 1280 px · NOTEs for U1 in PR #87 · time lost: none.
  - **A1:** opus · high · one-way · test-first yes · runtime: local and installed mode on the app role across a restart, `/api/audit/verify` 9/9, the app role's exact rights on `ops_settings` · NOTEs in PR #87 · time lost: one BLOCKED round trip (7 unowned files, given under the gate-1 exception after the human approved the audit labels).
  - **S2:** opus · medium · test-first yes · runtime: a start that waited 6 s for a stopped Postgres, a wrong password refused in 2 s, no password in any log · NOTEs in PR #87 · time lost: two BLOCKED round trips (`docs-installed.test.ts`, then `installed-mode.md`, both given under the gate-1 exception).
  - **M1:** opus · medium · test-first partly (four reds came from mutations or a stub) · runtime: the vcredist fetch and hash, the real Caddy's offline page at 375 and 1280 px, `caddy adapt` · NOTEs for N2 in PR #87 · time lost: its no-shell test refused Q1's runner; M1 fixed the test (c5e8e32).
  - **Q1:** opus · medium · test-first yes (against a stub) · runtime: with the folder's `node.exe`, acl, init, provision and migrate; a deleted password file repaired · NOTEs for N2 in PR #87 · time lost: none.
  - **N2:** opus · medium · test-first yes · runtime: the real `Setup.exe` on CI's windows runner (failed install and Repair rolled back, services killed and recovered, two Repairs, another version refused, uninstall then reinstall) · 5 NOTEs · time lost: four CI rounds of about 25 min, to find that Inno ignores errors in `AfterInstall` and that WinSW's `refresh` fails on a stopped service.
  - **A2:** opus · medium · test-first yes · runtime: the PC checks on the laptop, about 0.8 s · NOTEs for U1 and V1 · time lost: one BLOCKED round trip (`route-matrix.test.ts`, given under the gate-1 exception).
  - **U1:** sonnet · medium · test-first yes · runtime: the Look check at 375 and 1280 px against faked replies, then against A2's real api at the wave check · NOTE for V1 · time lost: none.
  - **V1:** opus · medium · test-first partly (the CI-only criteria prove existing code; their first runs failed on bugs in its own tests) · runtime: the real `Setup.exe` in Chromium with Windows' own store, the downloads used by a TLS client and by Windows, the bundled Postgres in a clean Server Core container · 3 NOTEs · time lost: six CI rounds of 15–17 min, and one BLOCKED (`tsconfig.json`, granted by the human). V1 also used `git branch -D` and `--force-with-lease` on its own throwaway branches, against the run's rules; no other branch was touched.
  - **X2:** sonnet · high · test-first yes · runtime: none needed (docs and doc checks) · 3 NOTEs · time lost: none.
  - **Wave 1 fix** (opus · medium): CI's package job found that the ACL step left a stray explicit `(OI)(CI)` entry from a parent folder that isn't auto-inherited, and that the Caddy test removed its folder before Caddy exited. Fixed test-first (b646744, 92849ae).
  - **Wave 2 fix** (opus · medium): the PC probe never answered on CI. Without `PSModuleAnalysisCachePath`, every cold PowerShell start analysed every module on the path (18–37 s, the same for a new service account). Fixed by never auto-loading and running each part alone with 10 s; proved as `NT SERVICE\Rampart` in the package job (0c532fa and others). The same fix gave the app-folder tests 120 s.
  - **Wave 3 fix** (orchestrator): the audit gate failed on GHSA-ghv9-86vm-4v8m (cross-spawn, through eslint, published 2026-12-01). Lockfile moved to cross-spawn 7.1.2 (564ca95).
  - **Stalls:** none. The run was paused overnight at the human's request after V1, and resumed on 2026-12-03.
- **Agent context at hand-back:** about 4.19 M tokens, the sum of each agent's reported `subagent_tokens`:

  | Agent | Tokens |
  |---|---|
  | sprint planner | 301,855 |
  | L1 | 206,993 |
  | A1 | 340,008 |
  | S2 | 322,262 |
  | M1 | 366,902 |
  | Q1 | 284,270 |
  | wave 1 fix | 160,627 |
  | N2 | 569,894 |
  | A2 | 360,451 |
  | U1 | 349,840 |
  | wave 2 fix | 317,328 |
  | V1 | 399,307 |
  | X2 | 207,793 |

  *These are each agent's final context size, not tokens billed.*
