# The Windows package

Everything that turns the repo into a Windows `Setup.exe`. Today it builds a **trial** Setup: it installs the app folder and one placeholder service, and proves that install, upgrade over itself and uninstall work. Sprint installer replaces the placeholder with Rampart's three real services (Postgres, Rampart, Caddy), the firewall rule, local HTTPS and the first-run wizard.

| File                                       | What it is                                                                                          |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| `components.json`, `COMPONENTS.md`         | The pinned components (Node, Postgres, Caddy, WinSW, Inno Setup), each with its SHA-256 and licence |
| `fetch.ts`                                 | Downloads the components into `.cache/` and checks each one's SHA-256                               |
| `assemble.ts`                              | Builds the app folder, `out/Rampart/`, from the built repo and the verified cache                   |
| `build-setup.ts`                           | Installs Inno Setup (portable) and compiles `Setup.exe` from the app folder                         |
| `inno/Rampart.iss`                         | The Inno Setup script                                                                               |
| `trial/RampartTrial.xml`, `trial/hold.mjs` | The trial service: its WinSW file and its program                                                   |

`.cache/` and `out/` are git-ignored.

## Building Setup.exe

On Windows, from the repo root:

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm build
node installer/fetch.ts                    # about 460 MB the first time
node installer/assemble.ts                 # installer/out/Rampart
node installer/build-setup.ts --install-inno
node installer/build-setup.ts --version 1
```

- **`--install-inno`** checks the cached Inno Setup installer's SHA-256 again, then installs it in portable mode for this account only, into `out/innosetup/`. Portable mode writes no uninstaller, no registry entry and no file association. Nothing else on the machine changes.
- **`--version <v>`** compiles `out/setup/Rampart-Setup-<v>.exe` and writes `Rampart-Setup-<v>.exe.sha256` beside it, in `sha256sum` format (`<hex>  <name>`). The version is numbers and dots, such as `1` or `2.0.1`.
- **`--default-data-dir <folder>`** changes the data folder a first install uses, for example `{commonappdata}\RampartTrialOther`. CI builds version 2 this way, to show that an upgrade keeps the folder already recorded.

**Never run a built Setup.exe on your own machine.** It installs a Windows service. Only CI's `package` job runs one, on a throwaway runner. The install tests refuse to run anywhere else.

## What Setup does

- **The program folder:** the app folder goes to `C:\Program Files\Rampart`. Setup needs an administrator and x64 Windows 10 1809 (build 17763) or later.
- **One AppId:** `{0EF8D47F-2113-40E7-B2A4-0D0F1CD968CF}`, the same in every build, so a newer Setup upgrades in place and Windows lists one Rampart. Never change it.
- **The data folder:** a first install uses `C:\ProgramData\Rampart` (`{commonappdata}\Rampart`). It records the folder as `HKLM\SOFTWARE\Rampart\DataDir`, and every later Setup uses the recorded folder, whatever its own default is.
- **`config\install.json`:** `{ "schema": 1, "dataDir": "<folder>" }`, UTF-8 without a BOM. Setup writes it only when the data folder has none, and never changes one that exists.
- **Uninstall:** removes the service, the program folder and the uninstall entry. It keeps the data folder and the `DataDir` value, so a reinstall finds the data again.

### The trial service

`RampartTrial` is WinSW 2.12 (`{app}\trial\RampartTrial.exe`, a renamed `WinSW-x64.exe`) running the folder's own `node.exe` on `hold.mjs`:

- **Its account:** the virtual account `NT SERVICE\RampartTrial`, set in the service file. It has no password to store. If WinSW ever sets another account, Setup sets this one with `sc.exe config`. The account can read the program folder, and Setup lets it change only `{app}\trial\work\`, which holds its logs and its temp folder (`TEMP` and `TMP` point there).
- **Its files:** it holds `{app}\trial\hold.mjs` open with an exclusive lock, so an upgrade that replaced files before stopping the service would fail.
- **Its port:** it answers on `127.0.0.1:3271`. `GET /` gives `{ service, version, account, sid, pid }`.
- **`GET /installed-start`:** runs the folder's `server.js` once in installed mode, as the service's account, in a scratch data folder with no database. The answer is what the server logged. It shows that the key is made and locked to the virtual account, and that the key check passes under it.
- **Upgrade:** Setup stops the service (`stopwait`) before it replaces any file, and starts it again after.
- **Uninstall:** Setup stops and removes the service before the files go.

## CI

The `package` job in `.github/workflows/pod-ci.yml` runs on `windows-latest`:

1. Build the repo, then restore `installer/.cache` keyed on `components.json`.
2. Run `fetch.ts`, then `assemble.ts`.
3. Run `tests/repo/installer-folder.test.ts` on the folder (local mode, and installed mode on the limited role).
4. Install Inno Setup and build Setup.exe at versions 1 and 2.
5. Run `tests/repo/installer-trial.test.ts`. It installs, upgrades, reinstalls, uninstalls and reinstalls, and checks the files, the service and its account, the registry and the data folder each time.
6. Upload both Setup.exe files and their `.sha256`, kept for 7 days.

## Not yet

These belong to sprint installer:

- the real services, the firewall rule, HTTPS through Caddy, and the wizard
- the data folder's own ACLs
- the Visual C++ runtime that the bundled Postgres needs (`vcruntime140.dll`, `msvcp140.dll`), which `windows-latest` already has

One more gap: if Setup fails after it stopped the service, it rolls its files back but leaves the service stopped.
