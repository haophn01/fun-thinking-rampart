# Installed mode

## What it is

Installed mode is how Rampart runs on a shop's own Windows PC: one app, one Postgres and one Caddy, all on that PC, with the data in one folder (`C:\ProgramData\Rampart` by default). It is the groundwork for the Windows installer. This sprint (shop-mode) built the mode, its start checks, the limited database role, the locked key file, the pinned components and the app folder. No screen changed. The real installer (three services, Repair, the update runner) is the next sprint's, and the human's live install still runs on `docker-compose.install.yml` until sprint cui-and-open moves it.

The mode is `INSTALLED=true` with `RAMPART_DATA_DIR` set. It serves as if behind HTTPS, because Caddy terminates TLS on this PC and proxies to the app on `127.0.0.1`.

## How it works

- **Settings** (`apps/api/src/config.ts`, `apps/api/src/security/mode.ts`): `INSTALLED` is exactly `true` or `false` (default `false`). `RAMPART_DATA_DIR` is an absolute local path; a relative, UNC (`\\server\share`) or `\\?\` path is a `ConfigError` that names the key and not the value. Installed mode fixes its paths: files in `<dataDir>/files` and the key at `<dataDir>/key/rampart-secret.key`. `STORAGE_PATH`, `SECRET_KEY_PATH` and `DATABASE_PATH` are refused beside it.
- **As if behind HTTPS:** `servesOverHttps(config)` is `hosted || installed`. It turns on the `__Host-rampart_session` Secure cookie, HSTS and the hosted web CSP (`upgrade-insecure-requests`), and makes the app trust `X-Forwarded-For` only from the peer `127.0.0.1`. So each shop PC has its own sign-in limit (10 a minute per PC) and each account still locks after 5 wrong passwords. Hosted-only rules stay hosted-only (the env key, S3, TLS to the database).
- **Startup rules, static** (`apps/api/src/security/startup.ts`): these startup rules run before anything opens, and each breaks alone with its id. `one-mode-only` (HOSTED and INSTALLED together), `installed-needs-data-dir`, `data-dir-needs-installed`, `installed-needs-serve-web`, `installed-real-rate-limits`, `installed-log-level` (not debug or trace), `installed-key-file-only` (no `RAMPART_SECRET_KEY`, which would sit in a service file in plain text), `installed-no-object-store` (no `S3_` settings) and `installed-database-loopback` (the database host is loopback, TLS or not). `database-remote-needs-tls` refuses a non-loopback database without an encrypting `sslmode`; it is quiet in hosted mode, where `hosted-database-tls` already refuses the same URLs.
- **Startup rules, runtime** (`apps/api/src/security/installed-start.ts`): these startup rules run in installed mode only, in this order, before the server listens. The first failure logs one fatal `api failed to start` line with the rule id and what to do, and exits 1.
  1. `installed-data-dir`: `<dataDir>\config\install.json` is missing, unreadable, not JSON, has a `schema` other than `1`, or names another folder.
  2. The key is read, or created locked (see **The key file**).
  3. `installed-key-not-locked`: the key file's ACL (or mode) has more than the running account and Administrators.
  4. The file store opens.
  5. The pool opens on `DATABASE_URL`.
  6. `installed-limited-role`: the role is a superuser, owns anything, belongs to another role, or can UPDATE, DELETE or TRUNCATE `audit_event`. The advice is "run Setup again and choose Repair".
  7. `installed-schema-not-current`: the database holds fewer, more or other migrations than this build (it says which).
- **Installed mode never migrates or backfills at start.** The installer runs `db:migrate --app-role` as the owner. Local and hosted mode start exactly as before. `database ready` carries `mode: 'local' | 'hosted' | 'installed'`.
- **`install.json`:** `{ "schema": 1, "dataDir": "<absolute path>" }`, UTF-8 (a byte-order mark is accepted). Other keys are ignored. The installer writes it; the app only reads it.
- **The key file** (`apps/api/src/security/key-acl.ts`, `apps/api/src/security/secret-key.ts`): in every mode, on Windows, a new key file is created readable only by the running account and Administrators (both full control, no inherited entries), and its temp file is locked before the key is written, so the key never sits in a file with the folder's ACL. Existing key files are only read, never re-locked: installed mode checks them instead. See [two-step sign-in](mfa.md).
- **The database roles** (`apps/api/db/pg/roles.ts`, `apps/api/db/provision.ts`): `db:provision` (needs `DATABASE_ADMIN_URL`, a superuser on this PC at Postgres 16 or later, and a password for each role in the environment) makes the database `rampart` and the roles `rampart_owner` and `rampart_app`, and prints names, never a password. `db:migrate --app-role rampart_app` migrates as the owner, chains the audit log, then grants the app role exactly the table matrix and revokes CREATE from PUBLIC. The app role can't DISABLE TRIGGER, UPDATE or TRUNCATE `audit_event`, set `session_replication_role` or CREATE. Installed databases use the citext locale `C`. More in [the Postgres data layer](postgres-data-layer.md).
- **The pinned components** (`installer/components.json`, `installer/COMPONENTS.md`): Node 24.22.3, Postgres 17.12 (EDB 17.12-2), Caddy 2.11.9, WinSW 2.12.0 and Inno Setup 6.7.4, each pinned by version, size and SHA-256 with its licence recorded. `node installer/fetch.ts` downloads and verifies them into `installer\.cache`; a wrong hash, an oversize body, a redirect to http or a zip entry outside the target is refused.
- **The app folder** (`installer/assemble.ts`): `node installer/assemble.ts` writes `installer\out\Rampart` (about 344 MB) from the built repo and the verified cache: `node\`, `app\api\dist\{server,migrate,provision,reset-mfa}.js`, a production-only `app\api\node_modules` with no links, `app\web\dist`, the six Postgres tools Rampart runs in `pgsql\`, `caddy\`, `winsw\`, `licenses\`, `VERSION` and `MANIFEST.sha256`. It replaces only a folder it made (it holds the marker `.rampart-assemble`) and keeps the last good folder when a run fails.
- **The trial Setup.exe and the CI `package` job** arrive with N1 (this sprint's third wave): a trial `Setup.exe` built by Inno Setup that installs the folder and a placeholder service, tested on CI's Windows runner only. Until it merges, this doc and the brief don't describe them further.
- **Example:** a shop PC's service runs `node.exe app\api\dist\server.js` with `INSTALLED=true`, `RAMPART_DATA_DIR`, `SERVE_WEB=true` and a `DATABASE_URL` for `rampart_app`. It finds `install.json`, the locked key and a current schema, logs `database ready` with `mode: "installed"`, and listens on `127.0.0.1`. Caddy in front serves it over HTTPS.

## Why it's this way

- A limited role, because the app as the Postgres superuser or owner could switch off the audit triggers or rewrite `audit_event`, which the audit chain exists to prevent. An owner or superuser start is refused (`installed-limited-role`).
- No migrations at start in installed mode, because the app role can't create or alter anything, and a shop's update should be a step the installer runs and can roll back, not a side effect of starting.
- A key locked at creation, because Windows ignores mode 0600, and a key in the folder's ACL could be read by other local accounts. Existing files are never re-locked, so an upgrade can't change a file's permissions behind the shop's back.
- Every component pinned by SHA-256, so the folder a shop installs is exactly what was checked, and a moved download tag can't change it.
- `database-remote-needs-tls` is quiet in hosted mode, a documented departure from the sprint contract's "every mode": `hosted-database-tls` already refuses those URLs, and listing one rule instead of two keeps the error plain.

## Watch out

- **Caddy must proxy to `127.0.0.1`, not `localhost`.** The app trusts `X-Forwarded-For` only from the peer `127.0.0.1`, and `localhost` may connect from `::1`, which would put every PC under one sign-in limit.
- **The pages need Caddy.** Installed mode's CSP upgrades every request to https, so the pages load only behind Caddy. Drive the API over HTTP in checks, and the pages in a browser only through Caddy.
- **Windows writes the built-in Administrator (RID 500) as `LA` in a file's SDDL**, and Guest as `LG`. The key check resolves `LA` and `LG` to their real SIDs before comparing, or a PC running Rampart as the built-in Administrator would refuse to start (CI's Windows runner is exactly that).
- **FAT and exFAT refuse at first start:** a filesystem with no ACLs can't lock the key, and the error says so. Installed data lives on NTFS.
- **Key files made before this sprint keep their folder's ACL.** To lock one, run `icacls` on it by hand. To undo the lock on a new key file, run `icacls <the key file> /reset` as an administrator.
- **The key check runs `icacls /save`, which writes to `os.tmpdir()`:** the service account needs a writable `TEMP`.
- **An unreachable Postgres gives a plain local-mode error** (`ECONNREFUSED`), with no advice. The installer's service dependency on Postgres is queued for sprint installer.
- **The bundled Postgres needs the Visual C++ 2015–2022 runtime** (`vcruntime140.dll`, `msvcp140.dll`), which the zip doesn't carry. It runs on CI and on a PC that has it. A clean shop PC may not: sprint installer's `Setup.exe` installs it when missing.
- **The Postgres zip ships two LGPL libraries** (`libintl-9.dll`, `libiconv-2.dll`). The third-party notices must carry a source offer before any `Setup.exe` is given out (sprint cui-and-open). Inno Setup asks, but doesn't require, commercial users to buy a licence.
- **`docker-compose.install.yml` is unchanged** and still runs the human's live install as the superuser until the move in sprint cui-and-open. Don't assume the live install gets these protections.
- **Provisioning needs a superuser admin on Postgres 16 or later** and refuses a database or role that exists. The app role lacks the audit backfill's UPDATE, so `db:migrate` as the owner chains the audit log first.
- **To change a component,** update `installer/components.json` and `installer/COMPONENTS.md` together. `tests/repo/installer-components.test.ts` fails when they differ.

## Tests

- Static rules: `apps/api/src/security/startup.test.ts` › installed-mode rules, each alone; `apps/api/src/security/startup.test.ts` › one mode only; `apps/api/src/security/startup.test.ts` › installed mode keeps its database on this computer; `apps/api/src/security/startup.test.ts` › a database on another computer needs TLS in every mode.
- Settings: `apps/api/src/config.test.ts` › installed mode fixes its paths under RAMPART_DATA_DIR.
- HTTPS behaviour: `apps/api/src/security/installed.test.ts` › installed mode serves as if behind HTTPS; `apps/api/src/security/installed.test.ts` › rate limits count each client behind Caddy.
- Runtime start checks: `apps/api/src/security/installed-start.test.ts` › the installed checks run in order and stop at the first; `apps/api/src/security/installed-start.pg.test.ts` › an installed server starts on its limited role; `apps/api/src/security/installed-start.pg.test.ts` › installed-limited-role refuses the owner and a superuser; `apps/api/src/security/installed-start.pg.test.ts` › installed-schema-not-current.
- The key file: `apps/api/src/security/secret-key.test.ts` › a new key file is locked to its account (Windows); `apps/api/src/security/secret-key.test.ts` › an existing key file is only read; `apps/api/src/security/key-acl.test.ts` › the built-in Administrator, written LA, is this account (Windows).
- The roles: `apps/api/db/pg/roles.pg.test.ts` › the app role gets exactly the matrix; `apps/api/db/pg/roles.pg.test.ts` › the app role can't turn the audit guard off; `apps/api/db/provision.pg.test.ts` › db:provision prints no password.
- The components and the folder: `tests/repo/installer-components.test.ts` › every component is pinned by version, size and SHA-256; `tests/repo/installer-assemble.test.ts` › the folder has exactly the contract's layout.
- These docs: `tests/repo/docs-installed.test.ts` › installed-mode.md cites only files and tests that exist.

## History

- 2026-11-29 · plan self-hosted-foundation · sprint shop-mode, wave 1: components pinned by SHA-256 (C1); installed mode's settings, rules and HTTPS behaviour (I1); the locked key file (K1, one-way); the limited database role (D1); time limits (T1) · [PR #83](https://github.com/haophn01/fun-thinking-rampart/pull/83)
- 2026-11-29 · plan self-hosted-foundation · sprint shop-mode, wave 2: the installed start (S1) and the app folder (P1) · [PR #84](https://github.com/haophn01/fun-thinking-rampart/pull/84)
