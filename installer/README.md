# The Windows package

Everything that turns the repo into a Windows `Setup.exe`. Setup installs Rampart on a shop's own PC as three Windows services (its Postgres, Rampart itself, and Caddy for HTTPS), trusts Caddy's local root, opens the HTTPS port to the shop's private network, and offers Repair and uninstall.

| File                               | What it is                                                                                                                  |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `components.json`, `COMPONENTS.md` | The pinned components (Node, Postgres, Caddy, WinSW, Inno Setup, the Visual C++ runtime), each with its SHA-256 and licence |
| `fetch.ts`                         | Downloads the components into `.cache/` and checks each one's SHA-256                                                       |
| `assemble.ts`                      | Builds the app folder, `out/Rampart/`, from the built repo and the verified cache                                           |
| `notices.ts`                       | Called by `assemble.ts`: writes the app folder's `licenses/rampart/LICENSE` and `licenses/THIRD-PARTY-NOTICES.txt`          |
| `build-setup.ts`                   | Installs Inno Setup (portable) and compiles `Setup.exe` from the app folder                                                 |
| `inno/Rampart.iss`                 | The Inno Setup script                                                                                                       |
| `setup/*.ts`                       | Setup's steps, each run by the installed `node.exe` (sprint installer's contract, "Setup's steps")                          |
| `setup/check.ts`                   | The pre-install check: reads the PC and changes nothing (see "The pre-install check" below)                                 |
| `services/*.xml`                   | The three services' WinSW files, filled in by `setup/services.ts configure`                                                 |
| `caddy/`                           | Caddy's configuration template and the offline page                                                                         |

`.cache/` and `out/` are git-ignored.

## Building Setup.exe

On Windows, from the repo root:

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm build
node installer/fetch.ts                    # about 480 MB the first time
node installer/assemble.ts                 # installer/out/Rampart
node installer/build-setup.ts --install-inno
node installer/build-setup.ts --version 1
```

- **`--install-inno`** checks the cached Inno Setup installer's SHA-256 again, then installs it in portable mode for this account only, into `out/innosetup/`. Portable mode writes no uninstaller, no registry entry and no file association. Nothing else on the machine changes.
- **`--version <v>`** compiles `out/setup/Rampart-Setup-<v>.exe` and writes `Rampart-Setup-<v>.exe.sha256` beside it, in `sha256sum` format (`<hex>  <name>`). The version is numbers and dots, such as `1` or `2.0.1`.
- **`--default-data-dir <folder>`** changes the data folder a first install uses, for example `{commonappdata}\RampartOther`.
- **`--test-fail-at <step>`** builds a test Setup for CI, `Rampart-Setup-<v>-fail-<step>.exe`, that fails at that step (one of `SETUP_STEPS` in `build-setup.ts`). A release build has no such hook.

**Never run a built Setup.exe on your own machine.** It registers Windows services, adds a firewall rule and trusts a root certificate. Only CI's `package` job runs one, on a throwaway runner. The install tests refuse to run anywhere else.

## What Setup does

Setup needs an administrator and x64 Windows 10 1809 (build 17763) or later. Its pages are welcome, working, and finish with Rampart's address and "Open Rampart". There's no folder or ready page.

- **The program folder:** the app folder goes to `C:\Program Files\Rampart`, with Setup's steps in `setup\`, Caddy's template and offline page in `caddy\`, and the services in `services\` (WinSW copied as `RampartPostgres.exe`, `Rampart.exe` and `RampartCaddy.exe`, the templates in `services\templates\`).
- **One AppId:** `{0EF8D47F-2113-40E7-B2A4-0D0F1CD968CF}`, the same in every build, so Windows lists one Rampart. Never change it.
- **The data folder:** a first install uses `C:\ProgramData\Rampart` (`{commonappdata}\Rampart`). It records the folder as `HKLM\SOFTWARE\Rampart\DataDir`, and every later Setup uses the recorded folder, whatever its own default is.
- **The steps** run while Inno expands the `DataDir` `[Registry]` entry's key (`{code:SetUpRampart}`), after every file, so a failure rolls Setup back. Inno 6 swallows a failure in any `BeforeInstall`, `AfterInstall` or `Check` function and goes on installing, so the steps can't run from one. A failure shows the step's own plain words once, then Setup rolls back and exits with code 5:
  1. `vcredist ensure`, `install-file write`, `ports pick`, then `services configure` (the service files and the address).
  2. The three services are registered, so their virtual accounts exist, then `tasks register` adds the restore task (`\Rampart\Rampart restore`: SYSTEM runs `setup\restore.ts apply` when Rampart's own account starts it, and never on a schedule).
  3. `data-folder acl` and `database init`.
  4. RampartPostgres starts, then `database provision` and `database migrate`.
  5. Rampart starts, and Setup waits for its health on loopback.
  6. `https caddyfile`, RampartCaddy starts, then `https trust`.
  7. `firewall allow`, then Setup waits for `https://<first name>:<port>/api/health`, trusting the system store alone.
  8. Setup writes the Start menu and desktop shortcut "Rampart" (`Rampart.url`), which open the address.
  9. On an update, `update.ts finish`.
- **An older installed version** that has `setup\update.ts` is an **update**: the welcome page says Setup keeps the data and saves a backup first. Before it replaces any file, the installed version's own `update.ts prepare --to <version>` stops Rampart, makes a backup (none when backups aren't set up yet), copies the database to `rampart_before_update` and the program folder to `Rampart-previous` beside it. Then every step runs, and `update.ts finish` drops the copy. `Rampart-previous` stays until the next update.
- **A failed update:** Setup stops Rampart, rolls back its own file changes and exits with code 5, then runs `Rampart-previous\setup\update.ts recover`, which puts the previous program folder, database and settings back and starts Rampart again. The Updates tile then says the update didn't work and Rampart went back.
- **An unfinished update** (Setup or the PC stopped halfway): the next Setup, of any version, runs `recover` first, before it compares versions, so the previous version is back before anything else changes.
- **Another installed version** (newer, or too old to have `update.ts`): Setup stops before anything changes and says so. The same version is a **Repair**: Setup stops RampartCaddy, Rampart and RampartPostgres before it replaces any file, so the ports Rampart's own services held are free and kept, then runs every step again. Once the cluster exists, its Postgres port never changes: if `ports pick` moved it, `configure` puts the cluster's port back in `install.json` and Setup stops.
- **On failure:** a failed first install removes the services, the firewall rule and the root it added, and keeps the data folder, so a retry succeeds. A failed Repair starts every service that was running before.
- **Uninstall:** asks first, with "Also delete my data" unticked. It stops and removes the three services and the restore task, then removes the firewall rule, the root and `Rampart-previous`. It removes the program folder and the shortcuts, and keeps the data folder and the `DataDir` value, so a reinstall finds the data again. With "Also delete my data" ticked (`/DELETEDATA=yes` when silent), `data-folder remove` deletes the data folder and Setup deletes `DataDir`. Backups are never deleted: they are outside the data folder. Uninstall also runs `tasks.ts forget-accounts` after the services are gone: it removes the event sources `Rampart`, `RampartPostgres` and `RampartCaddy`, the `\Rampart` task folder (only when empty) and each service account's profile where Windows lets go of it. Windows keeps `C:\Windows\ServiceProfiles\RampartPostgres`, `\Rampart` and `\RampartCaddy` and their `ProfileList` keys, by SID, because it holds a removed service's profile loaded; uninstall logs "Windows still holds NT SERVICE\<name>'s profile (<SID>); it stays, and is Windows' own record of a removed service account". That is a recorded default and no failure.

### The pre-install check

`installer/setup/check.ts run --data-dir <dir>` looks at the PC before Setup changes anything. Setup runs it first, on a first install, a Repair and an update, and never on uninstall; its stdout goes to Setup's log. It only reads:

- `netsh interface ipv4 show excludedportrange protocol=tcp`, `netstat -a -n -o` and, for a listener on 5432 only, `tasklist`;
- `config\install.json` when it is there (a recorded port counts as Rampart's own, so a Repair or an update passes while Rampart runs);
- it listens on `127.0.0.1` only: a bind check for each port, and one throwaway TLS listener.

It picks the ports `ports pick` will pick. Another Postgres on 5432 is named and left alone, and an antivirus that re-signs loopback TLS is logged. Exit 1 is only for no free port (`CHECK_WORDS.noRoom`) or a PC it can't read (`CHECK_WORDS.cantCheck`), with nothing changed; its last line otherwise is `check: changed nothing`. Tests: `tests/repo/setup-check.test.ts`.

### What Setup changes, and what uninstall leaves

`docs/install-guide.md` lists every row, in plain words for the shop and by code name for the IT helper, and `tests/repo/install-guide-changes.test.ts` fails when a Setup step or a script entry has no row. In short:

| What                                                                                                                                     | Uninstall | With "Also delete my data" |
| ---------------------------------------------------------------------------------------------------------------------------------------- | --------- | -------------------------- |
| `C:\Program Files\Rampart` and `Rampart-previous`                                                                                        | removed   | removed                    |
| The data folder (`C:\ProgramData\Rampart` by default) and `HKLM\SOFTWARE\Rampart` `DataDir`                                              | kept      | removed                    |
| The uninstall entry, the three services, the restore task and its folder, the firewall rule `Rampart HTTPS`, Caddy's root, the shortcuts | removed   | removed                    |
| The Visual C++ runtime (only if it was missing), the backup place, Setup's logs                                                          | kept      | kept                       |
| The three service accounts' profiles under `C:\Windows\ServiceProfiles`, held by Windows                                                 | kept      | kept                       |

### The services

Each is WinSW 2.12 under its own virtual account, `NT SERVICE\<id>`, with no stored password. Each starts with Windows, has its own `TEMP` and `TMP` under `<dataDir>\temp\<id>`, logs to `<dataDir>\logs\<id>` (rolled by size, 3 files kept), and is restarted 10 s after a failure, the count reset after an hour.

| Service           | Runs                                                      | Notes                                                                               |
| ----------------- | --------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `RampartPostgres` | `pgsql\bin\postgres.exe -D <dataDir>\data`                | Stops with `pg_ctl stop -m fast -w`, within 60 s. Listens on 127.0.0.1 only         |
| `Rampart`         | `node\node.exe app\api\dist\server.js`                    | After RampartPostgres. Installed mode; its settings hold no password and no key     |
| `RampartCaddy`    | `caddy\caddy.exe run --config <dataDir>\config\Caddyfile` | The only part that listens beyond this PC: HTTPS on one port, private networks only |

## CI

The `package` job in `.github/workflows/pod-ci.yml` runs on `windows-latest`, within 60 minutes:

1. Build the repo, then restore `installer/.cache` keyed on `components.json`.
2. Run `fetch.ts`, then `assemble.ts`.
3. Run `tests/repo/installer-folder.test.ts` and every `tests/repo/setup-*.test.ts` on the folder.
4. Install Inno Setup, and build Setup.exe at versions 1 and 2, and version 2's two fail-at builds (`health` and `acl`).
5. Run `tests/repo/installer-setup.test.ts` with `RAMPART_SETUP_DIR`. On the runner it installs version 2: it fails a first install and retries it, fails a Repair, checks the services, the restore task, HTTPS, the trusted root, `install.json` and the ACLs, kills the database and Rampart's node process, repairs over a running install (twice, once with the app's password file deleted), refuses version 1 over it, and uninstalls and reinstalls. The network edge is read back too:
   - only Caddy's HTTPS port listens beyond this computer (every socket of the program folder's processes, TCP and UDP, IPv4 and IPv6), no process has UDP on that port, and nothing of Rampart's listens on port 80, with port 80 compared against a baseline taken before any install;
   - Postgres takes logins from this computer only (`listen_addresses` and the loaded `pg_hba.conf`);
   - the firewall rule is read back: one rule, TCP on the HTTPS port for `caddy.exe`, private networks and the local subnet only;
   - pages answer only over HTTPS, and the offline page carries the headers;
   - the key file stays locked after install and after Repair, and the key itself is unchanged by Repair.
6. Run the browser step, `tests/installed/wizard.spec.ts`, in Chromium on a fresh install of version 1 (the wizard to the status page, then every page carries the headers with no CSP errors), then `tests/repo/installer-https.test.ts`.
7. Upload the release Setup.exe files and their `.sha256`, kept for 7 days, and the browser's screenshots and traces (`installed-screens`), kept for 7 days.

The `backup-update` job runs beside it on its own `windows-latest` runner, within 60 minutes. It builds the app folder and Setup.exe the same way, at versions 1 and 2 and version 2 failing at `rampart` (after migrate), then:

1. `tests/repo/installer-update.test.ts`: version 1 with its backups set up through the api; a failed update to 2 put back (exit 5, the same rows and audit chain); an update stopped after `prepare` put back by the next Setup; then a good update that backs up first and keeps `Rampart-previous`, after which the key file is still locked.
2. `tests/repo/installer-backup.test.ts`: a fresh version 1, the wizard's backup steps through the api with the place `D:\rampart-backups`, a first backup with no plain text in it, a new Recovery Sheet the old words no longer open, the restore test, then uninstall with "Also delete my data" and a restore onto a fresh install by the restore task, once with the sheet's words and once with the backup password. The key file is still locked after the restore. A restore cut short at each step of its journal, as a power cut leaves it, comes back as the old data or the new. Last, a scan of the logs: none holds a password, the key, a Recovery Sheet word or a session token.
3. Upload each Setup's and uninstall's log as the `backup-update-logs` artifact, after a failure too, kept for 7 days.

The `beta-pc` job (sprint beta-on-my-pc) runs on its own `windows-latest` runner, within 60 minutes. It builds Setup.exe at version 2, takes a baseline of the runner with `tests/repo/helpers/machine-snapshot.ts` (which only reads), then runs `tests/repo/installer-beta-check.test.ts` (Setup with every connection point taken, Setup beside another Postgres on 5432, a Repair, and the check alone) and `tests/repo/installer-beta-uninstall.test.ts`: an install, an uninstall that keeps the data, a reinstall, and an uninstall with "Also delete my data", each compared against the baseline so nothing of Rampart's is left but what is listed above. It uploads each log as `beta-pc-logs`. The `move-rehearsal` job (sprint beta-on-my-pc) runs on its own `windows-latest` runner, within 45 minutes. It builds Setup.exe at version 2 and runs `tests/repo/installer-move.test.ts`: the move runbook's own `powershell` blocks, on a stand-in copy of a Docker install named `rampart-rehearsal`, onto the Rampart Setup installed. The blocks it cannot run there (Docker and `gh`) are listed in the test, each with its reason. It uploads each block's output as `move-rehearsal-logs`.

## Not yet

These belong to later sprints:

- code signing, so SmartScreen doesn't warn about Setup.exe
