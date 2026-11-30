# Sprint: Shop mode: installed mode, the limited role, the locked key, and a trial Setup.exe

_From plan: pod-docs/plans/self-hosted-foundation.md · Slug: shop-mode · Status: archived · Generated: 2026-11-30 · Completed: 2026-11-30_

## Status board

| Wave | Slice | Title | Branch | PR | Status | Confidence | Depends on |
|------|-------|-------|--------|----|--------|------------|------------|
| 1 | C1 | Components pinned by SHA-256; the Postgres zip's tools and every licence checked | shop-mode-c1 | merged | done | medium | — |
| 1 | I1 | Installed mode: its settings, startup rules and HTTPS behaviour behind Caddy | shop-mode-i1 | merged | done | medium | — |
| 1 | K1 | The key file locked to the account that runs Rampart | shop-mode-k1 | merged | done | medium | — |
| 1 | D1 | The app's own limited database role: provisioning, grants and checks | shop-mode-d1 | merged | done | medium | — |
| 1 | T1 | Time limits: statements, idle transactions and the write queue | shop-mode-t1 | merged | done | medium | — |
| 2 | S1 | The installed start: data folder, locked key, limited role, current schema | shop-mode-s1 | merged | done | medium | I1, K1, D1 |
| 2 | P1 | The app folder: bundled Node, Postgres, Caddy and WinSW, built from the pins | shop-mode-p1 | merged | done | medium | C1, D1 |
| 3 | N1 | Trial Setup.exe: install, upgrade over itself and uninstall, in CI on windows | shop-mode-n1 | merged | done | medium | S1, P1 |
| 3 | X1 | Docs: the brief, feature details, SECURITY.md, README | shop-mode-x1 | merged | done | medium | S1, P1, T1 |

## Shared contract

Everything in the earlier contracts (pg-foundation, pg-port, object-storage, data-migration) still holds, except where this section changes it.

### Where things stand
- **Queue:** no `BLOCKED` entry.
  - **Closed here:** the Windows key-file ACL (2026-11-26, sec-mfa C1) by K1 and S1; the app as the Postgres superuser (2026-11-29 reviewer) by D1 and S1, for installed mode; and the missing timeouts plus the unbounded write queue (2026-11-29 reviewer) by T1.
  - **`docker-compose.install.yml` is not changed.** The human's live install runs on it, and it moves to the native installer in sprint cui-and-open. Until then it keeps today's single role.
  - **Folded in:** the stale `rampart_t_*` role sweep (D1); one `parseUrl` instead of two (I1); the spawned-server helper reporting `result.signal` and `result.error` (I1, the 2026-11-29 watch item); `admin:reset-mfa` errors printed by the database-error rule (P1); and the citext locale, which is `C` for installed databases (D1).
  - **Everything else** stays for later.
- **Parts:** the Installed mode part also reaches `apps/api/db/` (provisioning, grants, the schema level), beside `db/migrate.ts`, because `src/` is the running app. The Windows package is `installer/`, and the CI install test lives in `.github/workflows/`.
- **No UI this sprint.** L1 (the look) comes with sprint installer's first screen.
- **Planner defaults (override anytime):**
  - the timeout values in **Time limits**
  - the role names `rampart_owner` and `rampart_app`
  - HSTS in installed mode
  - `database-remote-needs-tls` in every mode
  - new key files locked on Windows in every mode
  - services under per-service virtual accounts (N1 proves this)

### Modes and settings (I1)
- **`INSTALLED`:** exactly `true` or `false`, default `false`, read into `config.installed`.
- **`RAMPART_DATA_DIR`:** an absolute local path, read into `config.dataDir` (or null). `loadConfig` refuses a relative path, a UNC path (`\\server\share`) and a `\\?\` path, naming the key but not the value.
- **Installed paths are fixed:** `storagePath` is `<dataDir>/files` and `secretKeyPath` is `<dataDir>/key/rampart-secret.key`. Setting `STORAGE_PATH`, `SECRET_KEY_PATH` or `DATABASE_PATH` while `INSTALLED=true` is a `ConfigError` that names each one: "is set by RAMPART_DATA_DIR in installed mode".
- **`servesOverHttps(config)`** (`security/mode.ts`) is `hosted || installed`. It decides `trustProxy: '127.0.0.1'`, the `__Host-rampart_session` Secure cookie, HSTS and the hosted web CSP (`upgrade-insecure-requests`). The other hosted-only rules stay hosted-only: the env key, S3 and TLS to the database.
- **`isLoopbackHost(host)`** (`security/database-url.ts`) is true for exactly `127.0.0.1`, `::1` and `localhost` (in any case), the migration tool's set. `config.ts` imports `parseUrl` from there and drops its own copy.

### Startup rules
**Static rules** (I1, in `STARTUP_RULES`). They come after `fips-required-not-enabled`, in this order, except `database-remote-needs-tls`, which comes right after `hosted-database-tls`:

| id | broken when |
|----|-------------|
| `database-remote-needs-tls` | in every mode, the DATABASE_URL host isn't loopback and its sslmode doesn't always encrypt |
| `one-mode-only` | HOSTED and INSTALLED are both true |
| `installed-needs-data-dir` | installed, with no RAMPART_DATA_DIR |
| `data-dir-needs-installed` | RAMPART_DATA_DIR is set but INSTALLED isn't |
| `installed-needs-serve-web` | installed without SERVE_WEB |
| `installed-real-rate-limits` | installed with a multiplier other than 1 |
| `installed-log-level` | installed at debug or trace |
| `installed-key-file-only` | installed with RAMPART_SECRET_KEY set (an env var would sit in a service file in plain text) |
| `installed-no-object-store` | installed with the S3_ settings |
| `installed-database-loopback` | installed, with a database host that isn't loopback, TLS or not |

- **Loopback without TLS** is fine outside hosted mode. Hosted mode keeps `hosted-database-tls`, which applies even on loopback.

**Runtime checks** (S1, `security/installed-start.ts`). They run in installed mode only, in this order, before listen:
1. **`installed-data-dir`:** `<dataDir>/config/install.json` is missing, unreadable or not JSON, its `schema` isn't exactly `1`, or its `dataDir` resolves to another folder (compared case-insensitively on Windows).
2. **The key:** `loadSecretKey` reads the key, or creates it locked.
3. **`installed-key-not-locked`:** `checkKeyFileLocked` fails. The error names each extra SID, or the file's mode.
4. **The file store:** the folder store opens, and the `file store opened` line is logged.
5. **The pool:** the pool opens on DATABASE_URL.
6. **`installed-limited-role`:** `checkAppRole` names any problem.
7. **`installed-schema-not-current`:** `readSchemaLevel` answers `behind`, `ahead` or `changed`, and the message says which.

What the runtime checks guarantee:
- **One stop:** the first failure logs one fatal line, `api failed to start`, with the rule id and what to do (for example "run Setup again and choose Repair"). The process exits 1, holding no secret.
- **Installed mode never migrates or backfills at start.** The installer and the update runner run `db:migrate --app-role` with the owner's URL. Local and hosted start exactly as today.
- **`database ready`** gains `mode: 'local' | 'hosted' | 'installed'`.

### The data folder
- **Layout:** `<dataDir>` (`C:\ProgramData\Rampart` when installed) holds `files\`, `key\rampart-secret.key`, `config\install.json`, `logs\` and later `data\` (the Postgres cluster, in sprint installer).
- **`install.json`:** `{ "schema": 1, "dataDir": "<absolute path>" }`, UTF-8. Other keys are allowed and ignored, because the installer adds the port and the Caddy state later.
- **Who writes it:** the installer (N1's trial, and sprint installer) and the tests. The app only reads it.
- **Folder ACLs** are sprint installer's.

### The key file (K1)
- **`security/key-acl.ts`** exports:
  - `currentAccountSid(): string` (Windows)
  - `lockKeyFile(path): void`
  - `checkKeyFileLocked(path): { ok: true } | { ok: false; problems: string[] }`
- **Locked on Windows:** a protected DACL (no inherited entries) whose only entries are allow entries for the account the process runs as (at least read) and Administrators, `S-1-5-32-544` (full). Any other SID (SYSTEM, Users, Everyone, Authenticated Users, CREATOR OWNER) means it isn't locked.
  - The ACL is read as SDDL, with SIDs, never as localized names.
  - `icacls.exe` and `whoami.exe` run from `%SystemRoot%\System32\` by absolute path, with argument arrays and no shell.
- **Locked elsewhere:** owned by the process's uid, with `mode & 0o077 === 0`.
- **Creation, in every mode** (`loadSecretKey`):
  1. Make an empty temp file (`wx`, 0600).
  2. Lock it.
  3. Write the key.
  4. Link it to the path.
  5. Remove the temp name.

  The key bytes never sit in a file with the folder's ACL. If the lock fails, a `SecretKeyFileError` says "can't be locked to this account" and gives icacls's exit code, and no key or temp file is left behind.
- **Existing key files are only read.** They are never re-locked in any mode: installed mode checks them instead. `RAMPART_SECRET_KEY` is unchanged.

### Database roles (D1)
- **Names:** database `rampart`, owner `rampart_owner`, app `rampart_app` (defaults). A role name matches `^[a-z_][a-z0-9_]{0,62}$`, isn't `postgres` and doesn't start with `pg_`, and the owner isn't the app role.
- **Provisioning:** `provisionDatabase(adminUrl, { database, owner, ownerPassword, app, appPassword })`, or `corepack pnpm db:provision --database rampart --owner rampart_owner --app rampart_app` with `DATABASE_ADMIN_URL`, `RAMPART_DB_OWNER_PASSWORD` and `RAMPART_DB_APP_PASSWORD`. Each password is 32 to 128 characters of `[A-Za-z0-9]`.
  - **Roles:** both are LOGIN roles with NOSUPERUSER, NOCREATEDB, NOCREATEROLE, NOREPLICATION and NOBYPASSRLS, and the app role is also NOINHERIT.
  - **Database:** OWNER `rampart_owner`, TEMPLATE template0, ENCODING UTF8, LOCALE `C`. `REVOKE ALL ON DATABASE … FROM PUBLIC`, and `GRANT CONNECT` to the app role only, with no TEMP.
  - **Refuses and changes nothing** when the database or either role exists, a name or password breaks the rules, or the admin URL's host isn't loopback. If `CREATE DATABASE` fails, the roles this run made are dropped.
  - **Prints:** names only, never a password or a URL.
- **`APP_ROLE_PRIVILEGES`** (`db/pg/roles.ts`): each table in `public` maps to its subset of SELECT, INSERT, UPDATE and DELETE.
  - `audit_event` gets exactly SELECT and INSERT.
  - `drizzle.__drizzle_migrations` gets SELECT.
  - Schemas get USAGE only.
  - Nothing gets TRUNCATE, REFERENCES, TRIGGER or CREATE.
- **`grantAppRole(ownerUrl, app)`** runs in one transaction: revoke everything from the app role, then grant the matrix. A rerun does the same. A table that isn't in the matrix refuses the run before anything is granted, naming the table.
- **`corepack pnpm db:migrate --app-role <name>`** (with DATABASE_URL set to the owner's URL) runs `prepareDatabase`, then `grantAppRole`. Without the flag, `db:migrate` is unchanged. An unknown flag exits 1 with the usage.
  - `db/migrate.ts` finds the migrations at `../db/pg/migrations` from its own file, so the bundle (`dist/migrate.js`) finds them too.
- **`checkAppRole(db): string[]`** checks `current_user`, and names each of these:
  - a superuser, createrole, createdb, replication or bypassrls attribute
  - an object it owns in the database
  - membership in any other role
  - UPDATE, DELETE or TRUNCATE on `audit_event`
- **`readSchemaLevel(db, migrationsFolder)`** compares `drizzle.__drizzle_migrations` with the folder's journal, by count and hash. It returns `{ state: 'current' | 'behind' | 'ahead' | 'changed', applied, expected }`.
- **Test roles** are named `rampart_t_<epoch>_<8 hex>_<label>`. The global setup drops ones older than 6 h, after their databases.

### Time limits (T1)
- **`openPgDb` options:** `statementTimeoutMs` (default 30 000) and `idleInTransactionTimeoutMs` (default 60 000), sent as the startup parameters `statement_timeout` and `idle_in_transaction_session_timeout`. 0 turns a limit off. Any other value must be a positive integer, or a `RangeError` is thrown before anything connects.
- **Exceptions:** `runPgMigrations` keeps no limits, as today. The SQLite-to-Postgres tool's pools pass 0 for both, because its one transaction can sit between statements while it checks.
- **`writeTx` option `queueTimeoutMs`** (default 30 000) limits the wait in the pool's queue.
  - **Past it:** the writer rejects with `WriteQueueTimeoutError` before `fn` runs, and writes nothing. It never runs later. Its place passes on when the writer ahead of it finishes, so writers stay one at a time and in order.
  - **To the client:** a generic 500 `internal_error`, logged by the error's name.
  - **The lock wait:** `lockTimeoutMs` (10 s) still governs it.

### Components (C1)
- **`installer/components.json`:** one entry per component, `{ name, version, url, sha256, bytes, kind: 'zip' | 'file', licence }`. Each URL is https on the vendor's own host.
  - `node`: win-x64 zip, Node 24
  - `postgres`: the 17.x Windows x64 binaries zip
  - `caddy`: windows amd64 zip
  - `winsw`: 2.x x64 exe
  - `innosetup`: 6.x installer, used for builds only
- **`node installer/fetch.ts [--only <name>]`:**
  - **Fetching:** it downloads into `installer/.cache/downloads/`. A redirect is followed only to https. A body past `bytes` is aborted.
  - **Checking:** a SHA-256 mismatch deletes the file and exits 1, naming the component and both hashes. A network failure exits 1, naming the component.
  - **The cache:** a cached file is used only when its hash matches. A file that doesn't match is fetched once more.
  - **Unpacking:** a zip is unpacked into `installer/.cache/<name>/`, with a `.verified` stamp holding its SHA-256. An entry that would land outside the target (`..`, absolute, a drive letter) refuses before anything is written.
- **The Postgres tools Rampart runs:** `postgres.exe`, `initdb.exe`, `pg_ctl.exe`, `pg_dump.exe`, `pg_restore.exe` and `psql.exe`.
  - **One is missing:** use the plan's fallback (the EDB installer run silently), and record it in COMPONENTS.md with a PENDING note.
  - **Terms that forbid bundling:** queue it as BLOCKED for the human and stop.
- **`installer/COMPONENTS.md`** records, for each component: source, version, SHA-256, licence, and the redistribution terms with links and the date checked (the PostgreSQL Licence and EDB's terms for the zip, the libraries inside the zip, and the terms for Inno Setup's stub inside a built Setup.exe). It also lists the Postgres zip's tools.
- **Kept out of the toolchain:** `installer/.cache/` and `installer/out/` are git-ignored and excluded from eslint, tsc, prettier and semgrep. `installer/**/*.ts` is in the root tsconfig.

### The app folder (P1)
`node installer/assemble.ts` reads only the built repo and the verified cache, and writes `installer/out/Rampart/`:
```
node\node.exe, node\LICENSE
app\api\dist\{server,migrate,provision,reset-mfa}.js (+ .map), app\api\package.json
app\api\db\pg\migrations\…   app\api\node_modules\… (production only)   app\web\dist\…
pgsql\bin\… (the six tools and their DLLs), pgsql\lib\…, pgsql\share\…
caddy\caddy.exe   winsw\WinSW-x64.exe   licenses\<component>\…   VERSION   MANIFEST.sha256
```
- **Entry points:** tsup builds the entries `{ server: 'src/server.ts', migrate: 'db/migrate.ts', provision: 'db/provision.ts', 'reset-mfa': 'src/auth/mfa/cli.ts' }`. `dist/server.js` keeps its path.
- **Left out:** pgAdmin, StackBuilder, `doc`, `include` and `symbols`. No devDependency is packed, nothing from `apps/api/data/`, and no `*.key`, `*.env` or `*.sqlite`.
- **Requirements:** `@node-rs/argon2` must load with the bundled `node.exe`. Nothing runs pnpm or reaches the network.
- **`MANIFEST.sha256`** lists every other file, in `sha256sum` format.
- **Replacing an output:** an existing `out\Rampart` is replaced only when it holds assemble's own marker. Otherwise assemble refuses.

### The trial Setup.exe and the package job (N1)
- **`installer/inno/Rampart.iss`:**
  - **Identity:** a fixed `AppId` GUID that never changes. `AppVersion` comes from `/DAppVersion=`, and the output is `Rampart-Setup-<version>.exe` with a `.sha256` beside it.
  - **Install rules:** `PrivilegesRequired=admin`, x64 only, `MinVersion=10.0.17763`. The program files go to `{autopf}\Rampart`.
  - **The data folder:** `{commonappdata}\Rampart` by default (`/DDefaultDataDir=`). It is recorded as `HKLM\SOFTWARE\Rampart\DataDir` and reused on every later install. `[Dirs]` gives it `uninsneveruninstall`. `install.json` is written only if it doesn't exist.
  - **Uninstall** keeps the data and the `DataDir` value.
- **Trial service `RampartTrial`:** WinSW runs the bundled `node.exe installer\trial\hold.mjs`, under its virtual account `NT SERVICE\RampartTrial` with no stored password. It holds a file open in `{app}`, and answers its version and account on `127.0.0.1:3271`.
  - **On upgrade:** it is stopped before files are replaced and started after.
  - **On uninstall:** it is stopped and removed.
  - **It's a placeholder:** sprint installer replaces it with the three real services.
- **Install tests:** these run only when `CI=true`, `RUNNER_OS=Windows` and `RAMPART_TRIAL_SETUP` are all set. With `RAMPART_TRIAL_SETUP` set and either of the others missing, they fail with "refusing to install outside CI". Nothing installs on a developer's machine.
- **The `package` job** (`pod-ci.yml`) runs on windows-latest with a 45-minute timeout and `contents: read`:
  1. Checkout, Node 24, corepack, and a frozen install.
  2. `pnpm build`.
  3. The `installer/.cache` restored by `actions/cache`, keyed on the hash of `components.json`.
  4. `node installer/fetch.ts`.
  5. `node installer/assemble.ts`.
  6. The folder tests (`RAMPART_PACKAGE_DIR`).
  7. Inno Setup installed portable from the cache.
  8. Setup.exe built at two versions, then the trial install tests.
  9. The Setup.exe files and their `.sha256` uploaded as an artifact, kept 7 days.

  Every `uses:` is pinned to a commit SHA with a `# v<version>` comment.

### Conventions (everyone)
- **Never touch the human's install:**
  - the app on 127.0.0.1:3800, its Postgres on 3801 and its bucket on 3802 (stay off ports 3800–3809)
  - `apps/api/data/`
  - `D:/Projects/Rampart-install/` (never print the env file)
  - the compose project `rampart-install` and its volumes
- **Never on this machine:** register a Windows service, add a firewall rule or a trust root, or run a built Setup.exe. Those run only on CI's windows-latest. Changing the ACL of a file in a temp folder is fine.
- **Ports** (run `netsh interface ipv4 show excludedportrange protocol=tcp` first):
  - app servers: I1 3210–3219, S1 3250–3259, P1 3260–3269, N1 3270–3279
  - e2e: the default ports 3290, 3293, 3294 and 3295
  - scratch Postgres: D1 5441, S1 5442, T1 5443, P1 5444, I1 5445
- **Postgres for tests:** your own scratch Postgres from the EDB zip in your temp folder (Smoke recipe, "Without Docker"), running as its superuser, so roles can be created. Stop it and delete it when done.
- **Verify:** `corepack pnpm verify` with `TEST_DATABASE_URL` and without `TEST_S3_*` (Norton). I1, S1 and T1 also run `pnpm e2e` and read the wave PR's CI. Never set `CI=true` locally.
- **Carried over:**
  - the lockfile isn't changed
  - spawned tests get `{ timeout: 120_000 }`
  - a vitest file that crashes on Windows (0xC0000409) is rerun alone
  - `gitleaks:allow` goes on each fake credential's own line
  - `corepack pnpm` only
  - existing test names stay
  - no line of output holds a password, a key or a URL with a password

## Per-slice detail

### C1: Components pinned by SHA-256; the Postgres zip's tools and every licence checked
- **Scope:** do this first: download the real Postgres 17 zip into your scratch folder, list its `pgsql\bin`, and read EDB's and the PostgreSQL terms. Then pin the five components, write the fetch script and COMPONENTS.md, and keep the cache and output folders out of the toolchain (contract **Components**). Take each SHA-256 from the vendor's published sums where one exists (Node's SHASUMS256, Caddy's checksums); otherwise compute it from your verified download and say so. Don't assemble or build anything.
- **Files owned:** `installer/components.json` (new), `installer/fetch.ts` (new), `installer/COMPONENTS.md` (new), `tests/repo/installer-components.test.ts` (new), `.gitignore`, `tests/repo/gitignore.test.ts`, `tsconfig.json`, `eslint.config.js`, `.semgrepignore`
- **Success criteria:**
  - `[test]` every component has an https URL, a 64-hex SHA-256, its bytes, a version and a licence, and node's major version is 24 — tests/repo/installer-components.test.ts › every component is pinned by version, size and SHA-256
  - `[test]` a download with another SHA-256 is deleted, and the run exits 1 naming the component and both hashes — tests/repo/installer-components.test.ts › a wrong hash is refused and removed
  - `[test]` a body longer than the pinned bytes is aborted — tests/repo/installer-components.test.ts › a download over its pinned size is refused
  - `[test]` a cached file with the right hash isn't fetched again; one with the wrong hash is fetched once more — tests/repo/installer-components.test.ts › the cache is used only when its hash matches
  - `[test]` an http URL or a redirect to http is refused — tests/repo/installer-components.test.ts › only https, redirects included
  - `[test]` a zip entry with `..`, an absolute path or a drive letter is refused before anything is written — tests/repo/installer-components.test.ts › an entry outside the target is refused
  - `[test]` a failed download exits 1 naming its component — tests/repo/installer-components.test.ts › a failed download names its component
  - `[test]` with `RAMPART_COMPONENTS_DIR` set, the unpacked Postgres zip holds the six tools and each reports 17.x — tests/repo/installer-components.test.ts › the Postgres zip has every tool Rampart runs
  - `[test]` COMPONENTS.md names every component in components.json, with its version, SHA-256 and licence — tests/repo/installer-components.test.ts › COMPONENTS.md matches components.json
  - `[test]` git ignores `installer/.cache/` and `installer/out/` — tests/repo/gitignore.test.ts › keeps installer downloads and builds out of the repo
- **Depends on:** —
- **One-way door:** none
- **Model:** opus

### I1: Installed mode: its settings, startup rules and HTTPS behaviour behind Caddy
- **Scope:** add `INSTALLED`, `RAMPART_DATA_DIR`, the fixed installed paths, `servesOverHttps`, `isLoopbackHost`, and the static rules in the contract's order (contract **Modes and settings** and **Startup rules**). Use `servesOverHttps` in `app.ts`, `auth/cookie.ts` and `security/headers.ts`. Keep one `parseUrl`. Make the spawned-server helpers in `startup.test.ts` report `result.signal` and `result.error`. Leave `server.ts` and the runtime checks to S1.
- **Files owned:** `apps/api/src/config.ts`, `apps/api/src/config.test.ts`, `apps/api/src/security/database-url.ts`, `apps/api/src/security/database-url.test.ts`, `apps/api/src/security/startup.ts`, `apps/api/src/security/startup.test.ts`, `apps/api/src/security/mode.ts` (new), `apps/api/src/security/installed.test.ts` (new), `apps/api/src/app.ts`, `apps/api/src/auth/cookie.ts`, `apps/api/src/security/headers.ts`, `apps/api/src/security/headers.test.ts`, `apps/api/src/security/hosted.test.ts`, `apps/api/src/testing/harness.test.ts`
- **Success criteria:**
  - `[test]` INSTALLED is exactly true or false; RAMPART_DATA_DIR refuses a relative, UNC or `\\?\` path, naming the key, not the value — apps/api/src/config.test.ts › INSTALLED and RAMPART_DATA_DIR
  - `[test]` installed mode puts files and the key under the data folder, and refuses STORAGE_PATH, SECRET_KEY_PATH and DATABASE_PATH beside it, naming each — apps/api/src/config.test.ts › installed mode fixes its paths under RAMPART_DATA_DIR
  - `[test]` each new rule breaks alone with its id, the ids list in contract order, and a valid installed config passes — apps/api/src/security/startup.test.ts › installed-mode rules, each alone
  - `[test]` HOSTED and INSTALLED together break `one-mode-only` — apps/api/src/security/startup.test.ts › one mode only
  - `[test]` in every mode, a non-loopback database without an encrypting sslmode is refused, and 127.0.0.1, ::1 and localhost pass without TLS outside hosted — apps/api/src/security/startup.test.ts › a database on another computer needs TLS in every mode
  - `[test]` installed mode refuses a non-loopback database host even with sslmode=verify-full — apps/api/src/security/startup.test.ts › installed mode keeps its database on this computer
  - `[test]` isLoopbackHost is true for exactly the three names, in any case for localhost, and false for 127.0.0.2, 0.0.0.0 and `localhost.` — apps/api/src/security/database-url.test.ts › isLoopbackHost knows exactly the loopback names
  - `[test]` installed mode sets `__Host-rampart_session` with Secure, HSTS and the hosted web CSP, and local mode is unchanged — apps/api/src/security/installed.test.ts › installed mode serves as if behind HTTPS
  - `[test]` installed mode reads the client from X-Forwarded-For only when the peer is 127.0.0.1, so each shop PC has its own sign-in limit — apps/api/src/security/installed.test.ts › rate limits count each client behind Caddy
- **Depends on:** —
- **One-way door:** none
- **Model:** opus

### K1: The key file locked to the account that runs Rampart
- **Scope:** write `security/key-acl.ts`, and lock new key files in `loadSecretKey` by the contract's order (contract **The key file**). Make the lock step injectable in tests, so the order can be checked. Leave `readSecretKey` and existing files read-only. Don't decide anything by mode: S1 calls `checkKeyFileLocked`. The no-hard-links half of the 2026-11-26 entry stays open: installed data lives on NTFS.
- **Files owned:** `apps/api/src/security/key-acl.ts` (new), `apps/api/src/security/key-acl.test.ts` (new), `apps/api/src/security/secret-key.ts`, `apps/api/src/security/secret-key.test.ts`
- **Success criteria:**
  - `[test]` on Windows, a new key file has a protected DACL with only the running account and Administrators — apps/api/src/security/secret-key.test.ts › a new key file is locked to its account (Windows)
  - `[test]` elsewhere, a new key file is 0600 and owned by the process — apps/api/src/security/secret-key.test.ts › a new key file is locked to its account (POSIX)
  - `[test]` the lock step sees an empty temp file, and the key is written after it — apps/api/src/security/secret-key.test.ts › the key is written only into a locked file
  - `[test]` a failed lock throws SecretKeyFileError naming the path and the exit code, and leaves no key or temp file — apps/api/src/security/secret-key.test.ts › a key file that can't be locked is not created
  - `[test]` an existing key file's ACL or mode is byte-for-byte unchanged after loadSecretKey — apps/api/src/security/secret-key.test.ts › an existing key file is only read
  - `[test]` two starts racing to create the key both get the one locked key — apps/api/src/security/secret-key.test.ts › racing starts share one locked key
  - `[test]` checkKeyFileLocked passes a locked file and names each problem: an added Users or Everyone entry by SID, inherited entries, a missing file, and mode 0640 — apps/api/src/security/key-acl.test.ts › checkKeyFileLocked names what is wrong
  - `[test]` a path with spaces, non-ASCII letters or a leading dash reaches icacls as one argument, with no shell — apps/api/src/security/key-acl.test.ts › odd paths reach icacls as one argument
  - `[test]` icacls and whoami run by absolute path from System32, never from PATH — apps/api/src/security/key-acl.test.ts › system tools come from System32
- **Depends on:** —
- **One-way door:** On Windows, a new master key file is created readable only by the account that runs Rampart and by Administrators, in every mode. Key files that already exist, including the one in apps/api/data, are never changed. Undo: revert the slice's merge commit. A key file made while it was in keeps its locked permissions until an administrator runs icacls /reset on that file.
- **Model:** opus

### D1: The app's own limited database role: provisioning, grants and checks
- **Scope:** write provisioning, the privilege matrix, the grant, `checkAppRole`, `readSchemaLevel`, the `db:provision` CLI (root and api scripts, both through corepack) and `db:migrate --app-role`, and make `db/migrate.ts` bundle-safe (contract **Database roles**). Fill the matrix from what the code actually writes. Add the stale-role sweep. Don't touch `server.ts` or the compose files.
- **Files owned:** `apps/api/db/pg/roles.ts` (new), `apps/api/db/pg/roles.test.ts` (new), `apps/api/db/pg/roles.pg.test.ts` (new), `apps/api/db/provision.ts` (new), `apps/api/db/provision.pg.test.ts` (new), `apps/api/db/migrate.ts`, `apps/api/db/migrate-cli.pg.test.ts` (new), `apps/api/src/audit/prepare.test.ts`, `apps/api/package.json`, `package.json`, `tests/repo/tooling.test.ts`, `apps/api/src/testing/pg/global-setup.ts`, `apps/api/src/testing/pg/cleanup.test.ts`
- **Success criteria:**
  - `[test]` provisioning makes a UTF8, locale-C database owned by the owner, two roles without any excess attribute, and an app role with CONNECT and no TEMP — apps/api/db/pg/roles.pg.test.ts › provision makes the database and two plain roles
  - `[test]` provisioning refuses and changes nothing when the database or a role exists, a name or password is bad, or the admin host isn't loopback — apps/api/db/pg/roles.pg.test.ts › provision refuses and changes nothing
  - `[test]` the owner (not a superuser) runs every migration on a provisioned database — apps/api/db/pg/roles.pg.test.ts › the owner role can run every migration
  - `[test]` after the grant, `has_table_privilege` for every table and privilege equals the matrix exactly — apps/api/db/pg/roles.pg.test.ts › the app role gets exactly the matrix
  - `[test]` the app role can't disable a trigger, update, delete or truncate `audit_event`, create in `public` or `drizzle`, make a temp table, set `session_replication_role`, or alter or drop a table — apps/api/db/pg/roles.pg.test.ts › the app role can't turn the audit guard off
  - `[test]` a second grant leaves the same privileges, and an unclassified table refuses before any grant — apps/api/db/pg/roles.pg.test.ts › grant reruns cleanly and refuses an unknown table
  - `[test]` every table has a matrix entry, and every insert, update and delete under `apps/api/src/` (builder calls and raw SQL, tests excluded) is allowed by it — apps/api/db/pg/roles.test.ts › every write the app makes is granted
  - `[test]` checkAppRole returns nothing for the app role, and names a superuser, an owned table and a role membership — apps/api/db/pg/roles.pg.test.ts › checkAppRole names each excess right
  - `[test]` readSchemaLevel answers current, behind (a row removed), ahead (an extra row) and changed (a hash altered) — apps/api/db/pg/roles.pg.test.ts › readSchemaLevel tells current from behind, ahead and changed
  - `[test]` `db:migrate --app-role` migrates, chains and grants; without the flag nothing is granted; an unknown flag exits 1 — apps/api/db/migrate-cli.pg.test.ts › db:migrate --app-role grants after migrating
  - `[test]` `db:provision` prints the names it made and no password or URL, and exits 1 on a refusal — apps/api/db/provision.pg.test.ts › db:provision prints no password
  - `[test]` the root `db:provision` calls `corepack pnpm --filter @rampart/api db:provision` — tests/repo/tooling.test.ts › the scripts an IT person runs work without pnpm on PATH
  - `[test]` the global setup drops `rampart_t_*` roles over 6 h old, after their databases, and keeps newer ones — apps/api/src/testing/pg/cleanup.test.ts › stale rampart_t_ roles are dropped after their databases
- **Depends on:** —
- **One-way door:** none
- **Model:** opus

### T1: Time limits: statements, idle transactions and the write queue
- **Scope:** add the two pool limits and the write-queue limit with their edges (contract **Time limits**). Opt the SQLite-to-Postgres tool's pools out. Don't change `runPgMigrations` or `pgConnectionOptions`.
- **Files owned:** `apps/api/db/pg/client.ts`, `apps/api/db/pg/client.pg.test.ts`, `apps/api/src/db/index.ts`, `apps/api/src/db/tx.test.ts`, `apps/api/src/db/races.pg.test.ts`, `apps/api/db/sqlite-to-postgres/migrate.ts`, `apps/api/db/sqlite-to-postgres/migrate.pg.test.ts`
- **Success criteria:**
  - `[test]` an app pool's connection shows statement_timeout 30s and idle_in_transaction_session_timeout 1min — apps/api/db/pg/client.pg.test.ts › the app pool sets its time limits
  - `[test]` a statement over its limit fails with 57014, its writeTx stores nothing, and the next query on the pool succeeds — apps/api/db/pg/client.pg.test.ts › a statement over its limit is cancelled and the pool goes on
  - `[test]` a transaction left idle past its limit is ended by the server, and the next query reconnects — apps/api/db/pg/client.pg.test.ts › a transaction left idle is ended and the pool reconnects
  - `[test]` 0 turns a limit off; negative, fractional and NaN values throw RangeError before connecting — apps/api/db/pg/client.pg.test.ts › time limit options: 0 is off, others must be positive integers
  - `[test]` with the first writer stuck, the second gives up with WriteQueueTimeoutError before its fn and never runs, and the third still runs after the first, in order — apps/api/src/db/tx.test.ts › a writer that waits too long in the queue gives up and the queue goes on
  - `[test]` queueTimeoutMs must be a positive integer — apps/api/src/db/tx.test.ts › queueTimeoutMs must be a positive integer
  - `[test]` a request whose write times out in the queue answers 500 internal_error, and the log names WriteQueueTimeoutError — apps/api/src/db/tx.test.ts › a write queue timeout reaches the client as a 500
  - `[test]` the tool's pools show both limits off — apps/api/db/sqlite-to-postgres/migrate.pg.test.ts › the tool's pools run without the app's time limits
- **Depends on:** —
- **One-way door:** none
- **Model:** opus

### S1: The installed start: data folder, locked key, limited role, current schema
- **Scope:** write `security/installed-start.ts` (the runtime checks, in order, with injectable probes), and wire `server.ts` so installed mode never migrates and logs `mode` (contract **Startup rules** and **The data folder**). Local and hosted starts stay as they are. The spawned tests provision a scratch database with D1's functions on `TEST_DATABASE_URL`, migrate it as the owner with `--app-role`, write `install.json` in a temp data folder, and start `src/server.ts` in installed mode as the app role on ports 3250–3259.
- **Files owned:** `apps/api/src/server.ts`, `apps/api/src/security/installed-start.ts` (new), `apps/api/src/security/installed-start.test.ts` (new), `apps/api/src/security/installed-start.pg.test.ts` (new), `apps/api/src/security/startup.test.ts`
- **Success criteria:**
  - `[test]` an installed server starts on its limited role and logs `database ready` with `mode: 'installed'`, and the schema is untouched by its start — apps/api/src/security/installed-start.pg.test.ts › an installed server starts on its limited role
  - `[test]` over HTTP on the limited role, every flow works: setup and MFA enrolment, an assessment write, a POA&M item, an evidence and a policy upload, an SSP role, the sign-in notice, lock and unlock, sign-out, an admin MFA reset, and Verify ok — apps/api/src/security/installed-start.pg.test.ts › every flow works on the limited role
  - `[test]` a missing, unreadable or schema-2 `install.json`, or one naming another folder, exits 1 with `installed-data-dir` and creates no key file — apps/api/src/security/installed-start.pg.test.ts › installed-data-dir refuses a folder Rampart wasn't installed in
  - `[test]` a key file readable by another account (an added Users entry on Windows, mode 0644 elsewhere) exits 1 with `installed-key-not-locked`, naming it — apps/api/src/security/installed-start.pg.test.ts › installed-key-not-locked
  - `[test]` the owner's URL and a superuser's URL each exit 1 with `installed-limited-role` — apps/api/src/security/installed-start.pg.test.ts › installed-limited-role refuses the owner and a superuser
  - `[test]` a database behind or ahead of the build exits 1 with `installed-schema-not-current`, saying which, and the schema is unchanged — apps/api/src/security/installed-start.pg.test.ts › installed-schema-not-current
  - `[test]` the checks run in the contract's order and stop at the first failure, with nothing later touched — apps/api/src/security/installed-start.test.ts › the installed checks run in order and stop at the first
  - `[test]` a local start still migrates and logs `mode: 'local'` — apps/api/src/security/startup.test.ts › local mode still migrates at start
- **Depends on:** I1, K1, D1
- **One-way door:** none
- **Model:** opus

### P1: The app folder: bundled Node, Postgres, Caddy and WinSW, built from the pins
- **Scope:** add the tsup entries and `installer/assemble.ts` (contract **The app folder**). The folder test runs only when `RAMPART_PACKAGE_DIR` is set, on Windows. It uses the folder's own `initdb`/`pg_ctl` in a temp folder on 5444 and the server on 3260, in local mode. N1 adds installed mode to it. Pick how production `node_modules` are made (for example `pnpm deploy --prod --legacy`) without changing the lockfile. Make `admin:reset-mfa` print a database error by the logger's rule.
- **Files owned:** `apps/api/tsup.config.ts`, `installer/assemble.ts` (new), `tests/repo/installer-assemble.test.ts` (new), `tests/repo/installer-folder.test.ts` (new), `apps/api/src/auth/mfa/cli.ts`, `apps/api/src/auth/mfa/cli.test.ts`
- **Success criteria:**
  - `[test]` from fake inputs, the output has exactly the contract's layout — tests/repo/installer-assemble.test.ts › the folder has exactly the contract's layout
  - `[test]` pgAdmin, StackBuilder, doc, include and symbols are left out, and the six tools are kept — tests/repo/installer-assemble.test.ts › only the Postgres parts Rampart runs are kept
  - `[test]` no devDependency, nothing from `apps/api/data/`, and no `*.key`, `*.env` or `*.sqlite` is packed — tests/repo/installer-assemble.test.ts › nothing from the developer's machine is packed
  - `[test]` MANIFEST.sha256 names every other file with its right SHA-256 — tests/repo/installer-assemble.test.ts › the manifest names every file
  - `[test]` a component without its `.verified` stamp, or with a stamp that differs from components.json, is refused — tests/repo/installer-assemble.test.ts › unverified components are refused
  - `[test]` an existing output is replaced only when it carries assemble's marker — tests/repo/installer-assemble.test.ts › an existing folder is replaced only if assemble made it
  - `[test]` tsup builds server, migrate, provision and reset-mfa, and dist/server.js keeps its path — tests/repo/installer-assemble.test.ts › tsup builds server, migrate, provision and reset-mfa
  - `[test]` node, Postgres (initdb, pg_ctl, postgres, psql, pg_dump, pg_restore), Caddy and WinSW each report their pinned version — tests/repo/installer-folder.test.ts › every bundled tool reports its pinned version
  - `[test]` the folder's node.exe runs `dist/server.js` in local mode on the folder's Postgres: health is 200, `/` carries the CSP, and setup hashes with argon2 — tests/repo/installer-folder.test.ts › the folder runs Rampart in local mode on its own Postgres
  - `[test]` a database error in `admin:reset-mfa` prints its code and never its values — apps/api/src/auth/mfa/cli.test.ts › a database error prints its code, never its values
- **Depends on:** C1, D1
- **One-way door:** none
- **Model:** opus

### N1: Trial Setup.exe: install, upgrade over itself and uninstall, in CI on windows
- **Scope:** write the Inno script, the trial service (WinSW XML and `hold.mjs`), `installer/build-setup.ts` and `installer/README.md`, the guarded install tests, the folder test's installed case, and the `package` job (contract **The trial Setup.exe and the package job**).
  - **The service account:** if WinSW 2.x can't take a virtual account, set it with `sc.exe config` after install. If neither works, use LocalService and queue a PENDING.
  - **The installed case:** the folder's `provision.js`, then `migrate.js --app-role`, then `install.json`, then `server.js` with `INSTALLED=true` on 3270. Then setup over the api, Verify ok, the bundled psql refused `ALTER TABLE audit_event DISABLE TRIGGER` as the app role, and the key passes `checkKeyFileLocked`.
  - **Out of scope:** no real services, Caddy HTTPS, firewall or wizard: those are sprint installer's.
- **Files owned:** `installer/inno/Rampart.iss` (new), `installer/trial/hold.mjs` (new), `installer/trial/RampartTrial.xml` (new), `installer/build-setup.ts` (new), `installer/README.md` (new), `tests/repo/installer-trial.test.ts` (new), `tests/repo/installer-folder.test.ts`, `.github/workflows/pod-ci.yml`, `tests/repo/ci-workflow.test.ts`
- **Success criteria:**
  - `[test]` the script has a fixed AppId, admin, x64, MinVersion 10.0.17763, the recorded DataDir, `uninsneveruninstall` on the data folder, and install.json written only if missing — tests/repo/installer-trial.test.ts › the script keeps data and upgrades by one AppId
  - `[test]` with RAMPART_TRIAL_SETUP set outside CI, the install tests fail before running Setup.exe — tests/repo/installer-trial.test.ts › the install checks refuse to run outside CI
  - `[test]` a silent install puts the files in Program Files, adds one uninstall entry, writes install.json, and starts RampartTrial as `NT SERVICE\RampartTrial`, answering version 1 — tests/repo/installer-trial.test.ts › install: files, service as its virtual account, marker
  - `[test]` version 2 built with another default data folder installs over version 1: it keeps the recorded folder, a sentinel file and install.json, restarts the service on version 2, and keeps one uninstall entry — tests/repo/installer-trial.test.ts › upgrade keeps the recorded data folder and restarts the service
  - `[test]` reinstalling the same version leaves the data folder byte-for-byte unchanged — tests/repo/installer-trial.test.ts › reinstalling the same version changes nothing in the data
  - `[test]` a silent uninstall removes the service, the program folder and the uninstall entry, keeps the data folder and DataDir, and a reinstall finds them — tests/repo/installer-trial.test.ts › uninstall keeps the data and a reinstall finds it
  - `[test]` each Setup.exe's `.sha256` matches its bytes — tests/repo/installer-trial.test.ts › Setup.exe ships with its SHA-256
  - `[test]` the folder runs Rampart in installed mode on its limited role, as the scope says — tests/repo/installer-folder.test.ts › the folder runs Rampart in installed mode on its limited role
  - `[test]` the package job runs on windows-latest with its timeout and steps in order, caches on components.json, uploads the Setup.exe files, and pins every action — tests/repo/ci-workflow.test.ts › package job builds, smoke-tests and trial-installs Setup.exe on windows
  - `[test]` the workflow has six jobs, with permissions unchanged — tests/repo/ci-workflow.test.ts › jobs and permissions
- **Depends on:** S1, P1
- **One-way door:** none
- **Model:** opus

### X1: Docs: the brief, feature details, SECURITY.md, README
- **Scope:** bring each document up to date with this sprint (contract, whole).
  - **`codebase-structure.md`:** the installer part, installed mode and the roles under Stack, the `package` job under CI, and the Smoke recipe: building the folder, and an installed-mode run from source with a provisioned scratch database.
  - **`feature-details/installed-mode.md`** (new).
  - **`postgres-data-layer.md`:** the role and the time limits. Remove the "Watch out" lines this sprint closes.
  - **`mfa.md`:** the key lock.
  - **`SECURITY.md`:** a STRIDE row `installed mode`, and Known gaps updated. The ACL line now says only key files made before this sprint keep their folder's ACL, and the superuser line is closed for installed mode.
  - **README and CONTRIBUTING:** a component change updates components.json and COMPONENTS.md together.
  - **Not here:** USER-GUIDE.md is sprint cui-and-open's, and features.md isn't changed.
- **Files owned:** `pod-docs/codebase-structure.md`, `pod-docs/feature-details/installed-mode.md` (new), `pod-docs/feature-details/postgres-data-layer.md`, `pod-docs/feature-details/mfa.md`, `SECURITY.md`, `tests/repo/security-md.test.ts`, `README.md`, `CONTRIBUTING.md`, `tests/repo/docs-installed.test.ts` (new)
- **Success criteria:**
  - `[test]` SECURITY.md's `installed mode` row cites, in each cell, a path that exists — tests/repo/security-md.test.ts › installed mode's row cites what exists
  - `[test]` Known gaps still names the key ACL and the other gaps — tests/repo/security-md.test.ts › names every known gap
  - `[test]` every path and every `file › test` that installed-mode.md cites exists — tests/repo/docs-installed.test.ts › installed-mode.md cites only files and tests that exist
  - `[test]` every startup rule id the brief and installed-mode.md name is defined in startup.ts or installed-start.ts — tests/repo/docs-installed.test.ts › the docs name only real startup rules
- **Depends on:** S1, P1, T1
- **One-way door:** none
- **Model:** sonnet

## Sprint summary

- **Synced with merge-target:** up to date (`main` didn't move during the sprint; still bbdd13d).
- **Slices shipped:** C1, I1, K1, D1, T1 (wave 1, PR #83, merged by the human at gate 6 for K1's one-way door, 443e651), S1, P1 (wave 2, PR #84, auto-merged, c8f4f26), N1, X1 (wave 3, PR #86, auto-merged, cc01feb).
- **Queue entries:** resolved 4, deferred 10.
  - **Resolved:**
    - K1's one-way door, accepted when PR #83 merged
    - gate 6 for PR #83
    - S1's BLOCKED, `startup-log.test.ts` given to S1 under the gate-1 exception
    - T1's pooler and limits docs, done by X1
  - **Deferred** (each in `pod-docs/handoff-queue.md`):
    - the LGPL source offer (sprint cui-and-open)
    - the WinSW version (human; 2.12.0 in use)
    - D1's loopback set copy (someday)
    - S1's unreachable-database advice and Postgres dependency (sprint installer)
    - P1's Visual C++ runtime (sprint installer)
    - the `5999` timestamp flake in `startup.test.ts` (fix next)
    - `describeDatabaseError` (someday)
    - N1's failed upgrade leaving the service stopped (sprint installer)
    - N1's service lessons (sprint installer)
    - the docs' "arrives with N1" lines (sprint installer's docs slice)
- **Slice log:**
  - C1: opus · medium · test-first yes · runtime: real fetch of all five pins, unpack checked against Python's zipfile, the six Postgres tools at 17.12 · 4 NOTEs · time lost: none
  - I1: opus · medium · test-first yes · runtime: built server refusals, an installed start with HSTS and CSP, browser setup and sign-in, per-PC limits over X-Forwarded-For · 7 NOTEs · time lost: ~40 min of full-suite reruns to settle the pre-existing `web-app.test.ts` timeout
  - K1: opus · medium · test-first yes (one test green first, proven with a mutant) · runtime: built server key creation and restart, POSIX on WSL · 6 NOTEs · time lost: a few minutes (pnpm shim, WSL)
  - D1: opus · medium, then high for its fix · test-first partly (five pg tests went red on missing roles, not their own assertion) · runtime: `db:provision`, `db:migrate --app-role`, psql attacks on the app role · 8 NOTEs · time lost: ~8 min
  - T1: opus · medium · test-first yes · runtime: a 30 s statement limit on the built app under a held lock, browser sign-in, e2e · 8 NOTEs · time lost: ~12 min
  - S1: opus · medium · test-first yes · runtime: an installed start on the limited role, the owner refused · 3 NOTEs · time lost: one BLOCKED round trip (`startup-log.test.ts`), one semgrep fix round (`react-insecure-request` on a test URL)
  - P1: opus · medium · test-first yes · runtime: the folder's Postgres and `node.exe` serving Rampart, browser setup and MFA, `reset-mfa` · 9 NOTEs · time lost: ~8 min waiting out the `5999` clock window
  - N1: opus · medium · test-first partly (two tests passed first; the script was drafted before its tests) · runtime: CI's windows runner (install, upgrade, reinstall, uninstall as `NT SERVICE\RampartTrial`), local compile only · 6 NOTEs · time lost: one CI round (START_PENDING race)
  - X1: sonnet · medium · test-first yes · runtime: the new smoke-recipe steps run for real · 6 NOTEs · time lost: a few minutes (a hung `pg_ctl` pipe, a heredoc); it tried to stop the human's own Postgres service wrapper by mistake, without effect (`pod-docs/known-issues/human-postgres-service.md`)
  - Wave 1 fix (opus · medium): CI found that the key lock refused the RID-500 built-in Administrator (SDDL alias `LA`), and that `db:provision`'s leak check matched the repo path. Both were fixed test-first.
  - Stalls: none.
- **Agent context at hand-back:** about 2.71 M tokens, the sum of each agent's reported `subagent_tokens` (sprint planner 238,870; C1 202,150; I1 278,632; K1 187,867; D1 264,203; T1 262,404; wave fix 151,162; S1 267,925; P1 340,883; N1 341,162; X1 179,305). *These are each agent's final context size, not tokens billed.*
