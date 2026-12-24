# Rampart

**CMMC Level 2 readiness for the small defense shop: free, self-hosted, and in plain words.**

Rampart helps a small defense contractor (a 5 to 50 person machine shop, say) get ready for a
CMMC Level 2 assessment without a consultant on retainer or a cloud GRC subscription. It runs on
one Windows computer in your shop. Your answers, evidence and plans stay there.

![The Rampart dashboard: a live SPRS score of 37 out of 110 on a ruler from -203 to 110, a HOLD stamp with 21 blockers, and the Conditional status check listing what stands in the way](docs/images/dashboard.png)

<sub>Screenshots use a made-up shop, Quillfeather Machining. None of it is real data.</sub>

## Why Rampart

CMMC Level 2 asks a contractor to show it meets the 110 requirements of NIST SP 800-171 Rev 2,
checked through 320 assessment objectives. Big companies hire a compliance team for that. A small
shop has an owner, a quality lead and maybe a part-time IT helper. Rampart is built for them.

- **It tells you where you stand, right now.** Mark each objective Met or Not Met and the SPRS
  score moves as you go, from -203 to 110. The dashboard says whether you could get Conditional
  status today, and if not, exactly which requirements are in the way and why, with the rule cited.
- **It explains each requirement in plain words.** Every one of the 110 requirements has reviewed
  help: what it asks, an example to adapt, the usual evidence, and the common mistakes assessors
  find. The 10 requirements most often found not met are marked OFTEN FAILED.
- **It keeps your POA&M honest.** Rampart knows the rules in 32 CFR 170: which requirements can
  never go on a POA&M, the point limit, the 180-day closeout clock. It refuses an item the rules
  don't allow, before an assessor does.
- **It writes the paperwork with you.** Fill in the System Security Plan as you work: roles, assets,
  service providers and who is responsible for what. A pre-export check catches weak statements,
  then Rampart exports the SSP as a Word document.
- **It keeps your evidence and policies in one place,** linked to the requirements they prove,
  with versions, an audit log and a virus check that asks the antivirus already on your PC.

![Assessment: the Access Control family, its requirements marked GO and NO GO, and the plain-words help for AC.L2-3.1.1 open beside it](docs/images/assessment-plain-words.png)

## Your data stays in your shop

- **Local-only.** Rampart runs on your computer. There is no Rampart cloud, no account to make with
  us, and nothing sent home. Everyone else in the shop opens it in their browser.
- **Secure by default.** Two-step sign-in is required for every admin, sessions are protected
  against cross-site attacks, sign-ins are rate-limited, and the master key is readable only by the
  Rampart service. [SECURITY.md](SECURITY.md) shows how Rampart itself meets NIST 800-171.
- **CUI files are off by default.** Evidence that contains CUI is stored as a note of where the file
  lives, not as the file, until an admin turns on **CUI files** (Settings › CUI files, installed
  Rampart only). Then each CUI file is sealed with AES-256-GCM and the computer counts as a CUI
  Asset in an assessment. Read [USER-GUIDE.md](USER-GUIDE.md) first.
- **Backups you can actually restore.** Rampart backs up to a USB drive, encrypted, and prints a
  Recovery Sheet that a person can use to bring it back on a new computer.
- **Optional AI drafts that never leave the building.** If you install Ollama and a small model,
  Rampart can draft SSP statements on your own computer, guided by the reviewed help. A person
  reads and accepts every draft. With no AI installed, everything else works the same.

![POA&M: open items with their plans, due dates, days left and milestones, and the closeout clock](docs/images/poam.png)

## Easy to set up and run

- **One Windows Setup program.** About 15 minutes, no IT knowledge needed: Setup installs Rampart
  as a Windows service with its own database and https, and a first-run wizard walks you through
  the rest. See [docs/install-guide.md](docs/install-guide.md).
- **Updates and rollback** by running a newer Setup over the old one. If an update fails, Rampart
  goes back to the version that worked.
- **Works on a phone or tablet too,** for a quick look from the shop floor.

<img src="docs/images/phone.png" width="300" alt="The dashboard on a phone: the SPRS score, the HOLD stamp and the ruler stacked in one column">

## Built with AI, to help small businesses

Rampart was made by one developer with AI coding tools ("vibe coding", with Claude Code as the
pair programmer). That is how a free tool like this can exist at all: work that would take a
software team months is within reach of one person, so small businesses don't have to pay
enterprise prices to stay in the defense supply chain.

Vibe coding doesn't mean careless. Every change goes through tests (more than 2,900 automated tests,
plus browser tests), a review before it merges, and checks that the help, the scoring rules and
the security claims match their sources. The code is open, so anyone can check it.

## What Rampart is not

Rampart is a readiness tool, not a certification. It doesn't replace a C3PAO assessment, a
registered practitioner or your own judgment, and a score in Rampart is not a score in SPRS until
you submit it there. "Rampart" is a placeholder name; the code spells it only once, as
`PRODUCT_NAME` in `@rampart/api/contract`.

---

# For developers

The rest of this page is for people who build or run Rampart from source.

## Setup

You need Node 24 or later. pnpm comes from corepack, pinned by the `packageManager` field in
`package.json`, so everyone runs the same version.

Rampart keeps its data in PostgreSQL 17, and the api needs `DATABASE_URL` in every mode: it refuses
to start without one (the rule `database-url-required`). For a local start, point it at a Postgres
you can use. The compose file in this repo starts a dev one with throwaway credentials, and
`docker compose down -v` deletes its data:

```sh
docker compose up -d --wait postgres
export DATABASE_URL=postgres://rampart:rampart@127.0.0.1:5432/rampart   # PowerShell: $env:DATABASE_URL=...
```

From a clean clone, one command installs, builds, migrates and starts the app (PowerShell or
bash):

```sh
corepack pnpm start
```

It runs `pnpm install --frozen-lockfile`, then `pnpm build`, then `pnpm db:migrate`, then the
built api with `SERVE_WEB=true`, and stops at the first step that fails with that step's exit
code. This is the production serving path: one server answers both the built pages and `/api` on
`WEB_PORT` (default 3000), with the strict Content-Security-Policy on every page. Open
http://127.0.0.1:3000: a new database shows Setup, where you create the first admin. Stop it with
Ctrl+C. `corepack pnpm` needs no `corepack enable`, so it works even where that command fails.
Port 3001 isn't used by `pnpm start`: it sets the api's `API_PORT` to `WEB_PORT`.

```sh
WEB_PORT=3010 corepack pnpm start                    # bash
$env:WEB_PORT=3010; corepack pnpm start              # PowerShell
```

For development, `pnpm dev` is unchanged (it needs `DATABASE_URL` too): it starts the api (`tsx watch`) on
http://127.0.0.1:3001 and the web app (Vite, with hot reload) on http://127.0.0.1:3000, and Vite
proxies `/api` to the api. Both bind to `127.0.0.1` only. Vite serves no CSP, so check anything
CSP-related with `pnpm start` or `pnpm e2e`. Change the ports with `API_PORT` and `WEB_PORT`:

```sh
API_PORT=3011 WEB_PORT=3010 pnpm dev                 # bash
$env:API_PORT=3011; $env:WEB_PORT=3010; pnpm dev     # PowerShell
```

To type plain `pnpm …`, run `corepack enable` once. If it fails with `EPERM` (Node is installed in
a folder you can't write to), either run it from an elevated shell, put the shims in a folder of
your own that is on your `PATH` (`corepack enable --install-directory <folder> pnpm`), or keep
prefixing commands with `corepack`.

### End-to-end tests

`pnpm e2e` runs the Playwright specs in `e2e/` in Chromium. It needs the browser once per machine:

```sh
pnpm exec playwright install chromium
pnpm e2e
```

Each run builds the app (`pnpm build`), then starts one server on the production path: the built
api with `SERVE_WEB=true`, serving the built pages and `/api` on `127.0.0.1:E2E_WEB_PORT` (default
3290), with a new Postgres database on `TEST_DATABASE_URL` and a new file store and secret key in a fresh temporary folder (`E2E_RUN_DIR`), so it never
touches `apps/api/data`. There is no Vite in the run. `TEST_DATABASE_URL` must name a Postgres 17 with TLS (`ssl=on`), or the run stops before the build; the global setup makes and drops one database per server on it. Its rate limits are the real ones raised a
hundredfold (`RATE_LIMIT_MULTIPLIER=100`) so the suite's own traffic never trips them. The build
makes the first start slow; the server gets 300 s to answer. A failing test keeps its
trace and screenshot in `test-results/`, and the HTML report goes to `playwright-report/`. Vitest
never collects `e2e/`, so `pnpm verify` needs no browser.

The specs, in the order Playwright runs them (file name order):

- `auth.spec.ts` drives this sprint's sign-in rules in the browser, on a server of its own: the
  built api with `SERVE_WEB=true` on 3295 (`E2E_AUTH_PORT` overrides it), a fresh Postgres database
  on `TEST_DATABASE_URL`, `LOG_LEVEL=warn` and `RATE_LIMIT_MULTIPLIER=100`. An admin sets a sign-in notice
  in Settings, and sign-in shows it with no form until **Acknowledge and continue** (the api
  refuses a sign-in without its digest); the audit log then shows "Sign-in notice acknowledged".
  An admin-created user must change the temporary password at first sign-in, where a too-common
  and a reused password are refused, then the app opens. With `page.clock`, 15 minutes without
  input lock the app behind the lock screen (the api answers 423), a wrong password is refused,
  and the right one unlocks with a draft intact.
- `look.spec.ts` checks the Look, signed in, on every route in the nav (plus a requirement's
  detail and the phone menu) at 1280 and 375 px: no visible text under 16 px, only the six palette
  colours (or transparent) for text, backgrounds and borders, every text pair at 4.5:1 (3:1 for
  large text), and no horizontal scroll at 375 px. Because the specs after it need a fresh
  install, it starts a second api of its own on 3293 (`E2E_LOOK_API_PORT` overrides it)
  with its own Postgres database, fills every page through that api, and routes the
  browser's `/api` calls to it. The pages still come from the run's server, under its CSP, and
  every page records zero CSP violations (a `securitypolicyviolation` listener). Every SSP tab is
  measured with its data, Lint & export with its findings on screen, and a seeded future-tense
  statement shows its finding there. The auth screens get the same checks at both widths: the
  sign-in notice and the form after it, the forced password change and its refusal, the lock
  screen and a wrong password, Change password, Settings with a notice on, and the shell's 429.
- `security.spec.ts` checks the security headers on the production path. On the run's server it
  only reads, signed out: `/` and `/assessment` carry the exact web CSP, `nosniff`,
  `no-referrer`, the Permissions-Policy and `X-Frame-Options: DENY` and no HSTS; `/api/health`
  carries the api CSP; the page loads only hashed `/assets/` files (immutable) and nothing from
  Vite; and the app loads with no CSP violation. It also starts a hosted server of its own on
  3294 (`HOSTED=true`, `SERVE_WEB=true`, real rate limits, so only a few requests;
  `E2E_HOSTED_PORT` overrides it) and checks HSTS and that setup's cookie is
  `__Host-rampart_session` with `Secure; HttpOnly; SameSite=Strict; Path=/` and no `Domain`, read
  from the `Set-Cookie` header (a browser keeps `__Host-` cookies only over TLS).
- `shell.spec.ts` checks that a fresh install shows Setup.
- `smoke.spec.ts` walks the plan's Verification path: create the admin, reach 72 with
  AC.L2-3.1.20 Not Met (HOLD, its blocker, and the POA&M refusal), fix it and reach ACCEPT with
  eligible POA&M items, upload evidence and see its SHA-256 (a CUI item refuses a file while CUI files are off), upload and
  link a policy, fill the system profile and export the SSP (its text holds the profile and every
  requirement's status and statement inside section 3). Then it fills the SSP workspace (a role
  through the UI; the SSP profile, one asset per category, a provider named on an ESP matrix row,
  a PNG and a PDF diagram, the CUI item as the data flow and a dated approval through the api),
  checks that the pre-export check on Lint & export matches `GET /api/ssp/lint`, exports again and
  reads the v2 document back (the ten headings in order, the role, one embedded PNG, the PDF and
  CUI reference lines, the export's own record-of-changes row, which the api then stores as an
  `export` revision, the signature lines and both appendices), and reads the audit log. Scores
  are planned from the catalog's points, never typed in.

## Scripts

Run these from the repo root.

| Script                                                                       | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm start`                                                                 | Frozen install, build, `db:migrate`, then serve all on `WEB_PORT` (3000)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `pnpm dev`                                                                   | Development: the api (`tsx watch`) and the web app (Vite) in parallel                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `pnpm lint`                                                                  | `eslint .`, then `prettier --check .`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `pnpm format`                                                                | `prettier --write .`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `pnpm typecheck`                                                             | `tsc --noEmit` in every workspace package                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `pnpm test`                                                                  | `vitest run` across every package plus the repo checks in `tests/`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `pnpm build`                                                                 | Bundles the api with tsup and the web app with Vite                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `pnpm verify`                                                                | lint, typecheck, test, build, in that order, stopping at the first failure                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `pnpm e2e`                                                                   | Playwright specs in `e2e/` against a fresh production build (see above)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `pnpm db:migrate`                                                            | Applies pending migrations to the Postgres at `DATABASE_URL` (the api also does so on start)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `pnpm db:migrate --app-role <name>`                                          | With `DATABASE_URL` set to the owner's URL (installed mode): migrates, chains the audit log, then grants the app role exactly the tables the app writes and revokes CREATE from PUBLIC                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `pnpm db:provision [--database <name>] [--owner <name>] [--app <name>]`      | Installed mode: makes the database and the roles `rampart_owner` and `rampart_app` on the Postgres at `DATABASE_ADMIN_URL` (a superuser on this computer, Postgres 16 or later), with passwords from `RAMPART_DB_OWNER_PASSWORD` and `RAMPART_DB_APP_PASSWORD`. Prints names, never a password                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `node installer/fetch.ts [--only <name>]`                                    | Downloads the Windows package's components (Node, Postgres, Caddy, WinSW, Inno Setup) into `installer/.cache`, each checked against its SHA-256 in `installer/components.json`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `node installer/assemble.ts`                                                 | After `pnpm build` and `fetch`: builds the app folder `installer/out/Rampart` (about 344 MB), with a `VERSION` and a `MANIFEST.sha256`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `pnpm migrate:sqlite-to-postgres --sqlite <file> --files <folder> [--check]` | Copies a Rampart SQLite install into an empty Postgres and S3 bucket, then checks the copy row by row and file by file. Flags: `--sqlite <file>` the old app's SQLite database (its `DATABASE_PATH`), as an absolute path; `--files <folder>` the old app's files folder (its `STORAGE_PATH`), as an absolute path; `--check` runs every check, then stops with nothing written; `--help`. Env: `DATABASE_URL` the empty Postgres to copy into (on another computer, `sslmode=require`, `verify-ca` or `verify-full`); `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_REGION` the bucket for the files (on another computer, https); `RAMPART_SECRET_KEY`, or else the key file at `SECRET_KEY_PATH` (only read). It exits 0 only after `RESULT: OK`, or with `--check` after `RESULT: CHECK OK`. The steps are in [the runbook](docs/runbook-sqlite-to-postgres.md) |
| `pnpm admin:reset-mfa <email>`                                               | Resets one user's two-step sign-in on this machine, for when no admin can sign in                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |

Run `pnpm verify` before you open a pull request; CI runs the same command, and runs `pnpm e2e`
in a job of its own on Ubuntu and Windows.

`pnpm --filter @rampart/api db:generate:pg` writes a new SQL migration into
`apps/api/db/pg/migrations` from `apps/api/db/pg/schema.ts`. The database changes only through
migrations: change the schema, generate, commit the SQL, and never edit a migration once it is
committed.

## Configuration

The api reads these environment variables and refuses to start (exit code 1) if any is invalid,
naming every bad one:

| Variable                | Default                   | Rules                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ----------------------- | ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `API_PORT`              | `3001`                    | An integer from 1 to 65535                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `DATABASE_URL`          | unset                     | **Required.** The Postgres 17 URL the app keeps its data in: `postgres://` or `postgresql://`, exactly one database, a user, one host by name or IP address, and a port (5432 when it has none). Its query may hold at most one each of `sslmode` (`disable`, `allow`, `prefer`, `require`, `verify-ca` or `verify-full`), `channel_binding` (`disable`, `prefer` or `require`; Neon's URLs carry `require`) and `application_name`; any other parameter is refused, naming it. The client and the migrations connect only to that URL's own host, port and database, and no query parameter or `PG*` variable changes where they connect or whether they use TLS. Only an empty password still falls back to `PGPASSWORD`, as libpq's does. Unset, the api refuses to start. Its password is never logged. |
| `DATABASE_PATH`         | `data/rampart.sqlite`     | The old app's SQLite file. The app never opens it; the migration tool takes this path as `--sqlite`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `LOG_LEVEL`             | `info`                    | A pino level: `fatal`, `error`, `warn`, `info`, `debug`, `trace` or `silent`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `STORAGE_PATH`          | `data/files`              | The evidence and policy file folder, used only while no `S3_` setting is set (see Object storage below). Relative paths are resolved from `apps/api`; the folder is created on the first upload; whitespace only is refused                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `HOSTED`                | `false`                   | Exactly `true` or `false`. `true` means the api sits behind one local reverse proxy on 127.0.0.1 that terminates HTTPS: HSTS, the `__Host-rampart_session` Secure cookie, `upgrade-insecure-requests` in the page CSP, and `X-Forwarded-For` honoured only from 127.0.0.1                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `INSTALLED`             | `false`                   | Exactly `true` or `false`. `true` is installed mode, the app on a shop's own Windows PC behind Caddy: it serves as if behind HTTPS like hosted mode (HSTS, the `__Host-rampart_session` cookie, `X-Forwarded-For` trusted only from 127.0.0.1, so each PC has its own sign-in limit), needs `RAMPART_DATA_DIR`, `SERVE_WEB=true`, a key file instead of `RAMPART_SECRET_KEY`, a database on this PC and no `S3_` settings, and never migrates at start. Never with `HOSTED=true`. See `pod-docs/feature-details/installed-mode.md`                                                                                                                                                                                                                                                                          |
| `RAMPART_DATA_DIR`      | unset                     | An absolute local path (not relative, UNC or `\?\`), needed by and only with `INSTALLED=true`. Files live in `files` and the key in `key/rampart-secret.key` under it, so `STORAGE_PATH`, `SECRET_KEY_PATH` and `DATABASE_PATH` are refused beside it. `config/install.json` there must name the folder, or the start stops (`installed-data-dir`)                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `SERVE_WEB`             | `false`                   | Exactly `true` or `false`. `true` serves the built web app (`WEB_DIST_PATH`) from the api; a missing `index.html` stops the start (run `pnpm build` first). `pnpm start` sets it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `WEB_DIST_PATH`         | `../web/dist`             | The built web app's folder. Relative paths are resolved from `apps/api`. Read once at start: files added later aren't served                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `RATE_LIMIT_MULTIPLIER` | `1`                       | Digits only, 1 to 1000. Multiplies every rate limit's maximum (600 requests a minute per IP, and 10 a minute per IP each for setup, sign-in, change password, unlock and the three two-step routes). Tests and e2e raise it; hosted mode needs 1                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `RAMPART_SECRET_KEY`    | unset                     | The master key that seals two-step secrets and recovery-code hashes: 64 hex characters (any case), not 32 equal bytes. When set, it wins and the key file is never read or written. Hosted mode needs it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `SECRET_KEY_PATH`       | `data/rampart-secret.key` | The key file used when `RAMPART_SECRET_KEY` is unset. Relative paths are resolved from `apps/api`. Created on the first local start (64 hex characters), locked to the account that runs Rampart: on Windows only that account and Administrators, elsewhere mode 0600. An existing file is never re-locked and never regenerated: a file that isn't a key stops the start                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `S3_ENDPOINT`           | unset                     | The S3-compatible store's address: an `http://` or `https://` origin with no path, query or credentials. Hosted mode needs `https://`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `S3_BUCKET`             | unset                     | The private bucket that holds the files: 3 to 63 lowercase letters, digits, dots or hyphens, no `..`, not an IPv4 address                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `S3_ACCESS_KEY_ID`      | unset                     | The key ID the api signs requests with: 1 to 128 characters, no whitespace                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `S3_SECRET_ACCESS_KEY`  | unset                     | Its secret: 8 to 256 characters, no whitespace. Never logged                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `S3_REGION`             | `auto`                    | The signing region: `us-east-1` for the compose RustFS, `auto` for Cloudflare R2 and Tigris. 1 to 32 lowercase letters, digits or hyphens                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

An empty value counts as unset. The host is always `127.0.0.1`. With `HOSTED=true` the api also
refuses to start (exit code 1, before it opens the database) unless `SERVE_WEB=true`,
`RATE_LIMIT_MULTIPLIER` is 1, `LOG_LEVEL` isn't `debug` or `trace`, and the `S3_` settings are set with an `https://` endpoint, naming every rule broken.
A request over a rate limit gets 429 `too_many_attempts` with `Retry-After`. On start the api
runs the startup rules, loads the secret key (above), checks the S3 bucket when the `S3_` settings are set, then opens the Postgres pool at `DATABASE_URL`, applies pending
migrations, chains any audit events written before the hash chain (once), and listens. Two info lines say where the data lives, each logged once its step has passed and before the listen: `file store opened` with the bucket and its endpoint's origin (`{"store":"s3","bucket":"rampart","endpoint":"http://127.0.0.1:5452","msg":"file store opened"}`), or with no `S3_` setting the absolute folder (`{"store":"folder","path":"<absolute STORAGE_PATH>","msg":"file store opened"}`); and `database ready` with the host, port and database, and `tls`, which says whether `DATABASE_URL` requires TLS (`{"database":"127.0.0.1:5442/s1smoke","tls":false,"msg":"database ready"}`). Neither line holds a key, a secret, a password or a URL. There is no seed data yet.

**Object storage (S3).** The five `S3_` settings go together: set all four of `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY`, or none, and `S3_REGION` alone is refused. Once they are set, the api keeps every file in that bucket and never reads or writes `STORAGE_PATH`, in local mode and hosted alike. The bucket stays private: the api makes no presigned URL and sends no ACL. At start, after the startup rules and the secret key and before the database opens, the api sends one signed HEAD of the bucket. A refusal (a wrong key, bucket, region or endpoint, or no answer) stops the start with exit code 1 and its reason. A production key (Cloudflare R2 or Tigris) needs PutObject, GetObject and HeadBucket on that one bucket and no delete permission; without HeadBucket the startup check fails. The local bucket is the compose RustFS: the Smoke recipe in `pod-docs/codebase-structure.md` has its commands.

**Back up the key with the database.** Once anyone has set up two-step sign-in, back up
`apps/api/data/rampart-secret.key` (or keep `RAMPART_SECRET_KEY`) together with
the Postgres database at `DATABASE_URL` (take a `pg_dump` of it). The secrets in the database open only with that key: restoring
the database without it, or losing the key, means every user's two-step sign-in must be reset
(`pnpm admin:reset-mfa <email>`, below) before they can sign in again. For an install run from `docker-compose.install.yml`, the IT appendix in [USER-GUIDE.md](USER-GUIDE.md) gives the backup steps.

Uploaded files are content-addressed: each is stored once under its SHA-256. With the `S3_`
settings set, the bucket holds it as the object `files/<sha256>`. Without them it sits at
`<STORAGE_PATH>/<first two hex characters>/<sha256>`, written through `<STORAGE_PATH>/tmp/` and
renamed into place. Either way a write is checked by its hash (the bucket refuses a body that
changed on the way), and each download is hashed again, so a missing or altered file is reported
instead of served: 500 `file_integrity_failed`. A bucket that can't answer is 500 `internal_error`,
never `file_integrity_failed`. Rampart doesn't encrypt files itself: at rest they rely on the folder's disk encryption or the bucket provider's setting (`SECURITY.md`, Known gaps). The api never deletes them.
Back up the bucket together with the database and the key, or the `STORAGE_PATH` folder when you
use the folder.

**Switching an install.** An install with files in `STORAGE_PATH` that then sets the `S3_`
settings reads those files as missing (500 `file_integrity_failed`) until they are in the bucket.
Nothing is deleted, and unsetting the `S3_` settings brings the folder back. `corepack pnpm migrate:sqlite-to-postgres` copies a SQLite install's data and its files into
Postgres and the bucket; [the runbook](docs/runbook-sqlite-to-postgres.md) gives the steps.

The api logs JSON lines (pino) with the request's id on every line; cookies, `authorization` and
`set-cookie` are redacted. A database error is logged by its class, its SQLSTATE code and its constraint, table and column names, never its SQL text, parameters, `detail` or message. Every error response has the same shape,
`{ "error": { "code", "message", "requestId", "details"? } }`, and the `x-request-id` header
carries the same id.

## Sign-in and security defaults

The first run has no users: open the web app and **Setup** creates the first admin (any email, a
password of 12 to 128 characters that isn't on the common-password list) and the
self-assessment. After that, setup answers 409 and admins add people under Settings.

To report a vulnerability, follow [SECURITY.md](SECURITY.md) (GitHub private vulnerability
reporting, never a public issue). It also holds the threat model, the NIST SP 800-171 self-mapping
with its tests, and the known gaps.

- **Every api route needs a signed-in user** except `GET /api/health`, `GET /api/session`,
  `POST /api/setup`, `POST /api/session` (sign in) and `DELETE /api/session` (sign out).
- **Two-step sign-in (3.5.3), for every account:** the password is only the first step. Setup and
  every sign-in start a session that waits for the second, and `GET /api/session` reports it as
  `mfa`: `enroll` for an account without an authenticator app, `challenge` for one with, `none`
  once done. Until then every route but lock, unlock and the three two-step routes answers 403
  `mfa_required`.
  - **Enroll:** "Set up two-step sign-in" shows a QR code and the key in groups of 4 for any TOTP
    app (RFC 6238: SHA-1, 6 digits, 30 seconds); the first code confirms it
    (`POST /api/session/mfa/enroll`, then `POST /api/session/mfa/enroll/confirm` `{ code }`). Ten
    recovery codes are shown once, right after. A user with a temporary password enrolls first,
    then changes the password.
  - **Each sign-in after that:** "Enter your code" takes the app's current code, or "Use a
    recovery code" takes one of the ten (`POST /api/session/mfa/verify` `{ code }` or
    `{ recoveryCode }`). Each code's 30-second step is accepted once, so a code can't be replayed,
    and each recovery code works once. A wrong code counts toward the lockout, like a wrong
    password.
  - **Accounts from before two-step sign-in** keep their password. Their next sign-in, or their
    next click if already signed in, shows "Set up two-step sign-in".
  - **Reset:** an admin's **Reset two-step sign-in** under Settings › Users
    (`POST /api/users/:id/mfa/reset`) clears the user's app and recovery codes and ends their
    sessions; they set it up again at their next sign-in. With no admin able to sign in, stop the
    app or leave it running and use `pnpm admin:reset-mfa <email>` on the machine.
  - The secret is stored sealed with AES-256-GCM under the secret key (see Configuration), and
    recovery codes only as keyed hashes. Neither, nor any code, ever appears in a log line or the
    audit log.
- **Passwords** are hashed with Argon2id (`@node-rs/argon2` defaults). Passwords, hashes and
  session tokens never appear in a response, a log line or the audit log.
- **Sessions** live in the database; the browser holds a random token in the `rampart_session`
  cookie (`HttpOnly; SameSite=Strict; Path=/; Max-Age=28800`), and the database stores only its
  SHA-256. Locally there is no `Secure` flag, because the app serves plain http on `127.0.0.1`;
  with `HOSTED=true` the cookie is `__Host-rampart_session` with `Secure`. A session ends 30
  minutes after its last request or 8 hours after sign-in, whichever comes first. Sign-in always
  starts a new session. Changing your password rotates your session (same 8-hour start) and ends
  your others. Deactivating a user, resetting their password or changing their role ends all
  their sessions.
- **Session lock (3.1.10):** after 15 minutes with no keyboard, pointer, wheel or touch input in
  any tab (shared through `localStorage['rampart.lastInputAt']`), the web app shows the lock
  screen, keeps the page and its drafts hidden behind it, and posts `POST /api/session/lock`
  (204). A locked session answers 423 `session_locked` to every route but lock, unlock and the
  public ones (sign-out included), and its idle clock stops, so it still ends 30 minutes after its
  last unlocked request. `POST /api/session/unlock` `{ password }` unlocks it (200, or 401
  `invalid_credentials`, shown as "Password is incorrect."). Input sends a keep-alive at most
  every 5 minutes; there is none without input.
- **Passwords:** 12 to 128 characters. Whenever a password is set (setup, a change, an admin's
  temporary password) it is checked against a bundled offline list of about 46,000 common
  passwords, ignoring case (400 `password_too_common`), and a change also refuses your current
  password and your last four (400 `password_reused`). Sign-in never applies these rules, so
  existing passwords keep working. Change yours with **Change password** in the masthead
  (`/account/password`; `POST /api/session/password` `{ currentPassword, newPassword }`).
- **Temporary passwords:** a password an admin sets, adding a user or resetting one, is
  temporary. That user's next sign-in shows only **Change password** (with Sign out) until they
  choose their own; until then every other route answers 403 `password_change_required`.
- **Sign-in notice (3.1.9):** an admin sets it under Settings › Sign-in notice
  (`PUT /api/settings/sign-in-notice` `{ text }`, at most 4000 characters; blank or `null` turns
  it off). While it is on, sign-in shows it first and the form only after **Acknowledge and
  continue**. `GET /api/session` sends it with its `digest` (the SHA-256 hex of the text), and a
  sign-in without that `noticeDigest` gets 400 `notice_not_acknowledged`, counting no failure.
  Each acknowledged sign-in is audited.
- **CSRF:** every `POST`, `PUT`, `PATCH` and `DELETE` made with a session must send the
  session's token (from `GET /api/session`) in the `x-csrf-token` header. Bodies must be
  `application/json`, so a cross-site form can't post.
- **Lockout:** the 5th wrong password or two-step code in a row, counted across sign-in, unlock,
  change password and the sign-in code (not the enrollment's confirm), locks the account for 15
  minutes (429 with `Retry-After`). When the 5th comes from a session (unlock, change or the
  code), all that user's sessions end too. Unknown emails, wrong
  passwords and inactive users all get the same 401.
- **Roles:** `admin` manages users and assessment settings; `contributor` records results. The
  last active admin can't be demoted or deactivated. Users are never deleted.
- **Audit log:** every change is written to an append-only `audit_event` table in the same
  transaction; `GET /api/audit` pages through it newest first. Password changes, session lock and
  unlock, notice acknowledgements, settings changes, two-step set up and verified (with the
  method), and an admin's two-step reset are audited too.

## API endpoints

Every route below needs a signed-in user, and every write needs the `x-csrf-token` header and a
JSON body. Request bodies are strict: an unknown key gives 400.

| Route                                               | Who      | What it does                                                                                                                                        |
| --------------------------------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/assessment`                               | any user | The assessment, its stored objective results and requirement state (catalog order), the evaluation, and the POA&M closeout clock (or `null`)        |
| `PATCH /api/assessment`                             | admin    | `{ type?, conditionalStatusDate? }`; a `null` date clears it. Answers with the whole view                                                           |
| `PUT /api/assessment/objectives/:objectiveId`       | any user | `{ status, note }`, with `status` exactly `met`, `not_met`, `na` or `not_assessed`. URL-encode the ID (`3.1.1%5Ba%5D`). Answers with the evaluation |
| `PATCH /api/assessment/requirements/:requirementId` | any user | `{ implementationStatement?, implementationLevel?, ownerId? }`; `null` unsets. Answers with the evaluation                                          |
| `GET /api/system-profile`                           | any user | `{ profile }`: the SSP's system characteristics, every field `null` until the first save                                                            |
| `PATCH /api/system-profile`                         | any user | Any of the profile fields; blank becomes `null`, a CAGE code is 5 letters or digits, `{}` gives 400. Answers with `{ profile }`                     |
| `GET /api/ssp/lint`                                 | any user | The pre-export check: `{ version, findings, counts: { errors, warnings } }`, findings in rule order. Writes nothing                                 |
| `GET /api/ssp/export`                               | any user | The System Security Plan as a `.docx` download, `SSP-<system identifier>-<UTC date>.docx`. Appends one `export` entry to the record of changes      |

- **One evaluation:** every response's `evaluation` is `evaluateAssessment` from `@rampart/rules`
  over the stored rows, the same function the web app runs for its live and what-if scores. A
  missing objective result means not assessed.
- **Implementation level** is only for the partial-credit requirements (3.5.3 and 3.13.11); on
  any other requirement it gives 400. `null` means the worst case.
- **Owner:** `ownerId` must be an active user (400 otherwise). An owner deactivated later stays
  assigned and shows `active: false`.
- **Closeout clock:** "today" is the UTC date of the api's clock.
- **Audit:** each write and its audit event commit in one transaction; only changed fields are
  recorded, and a write that changes nothing answers 200 and records nothing.
- Unknown objectives and requirements give 404; with no assessment row (before setup) every
  assessment route gives 404.
- **Conditional status** needs a score of at least 88 and an open POA&M item for every Not Met
  requirement (32 CFR 170.24(c)(2)(i)(B)(6)); a Not Met requirement with no open item is a
  `poam_missing` blocker.
- **SSP export:** the document follows the NIST SP 800-171 SSP outline: 1 System identification
  (with 1.1 Roles and users), 2 System environment (with 2.1 Diagrams), the CMMC CUI description,
  asset inventory and service providers with the responsibility matrix, 3 Requirements (each with
  its NIST status, points, owner, current and planned implementation, N/A rationale, policies,
  evidence and open POA&M item), 4 Record of changes, Approvals (signature lines), Appendix A
  (assessment status, SPRS, POA&M) and Appendix B (all 320 objectives). Up to 10 PNG or JPEG
  diagrams not flagged CUI are embedded; the rest are referenced by file name and SHA-256, or by
  where a CUI file is kept. Each export appends `Exported as <file name>` to the record of
  changes, after the document renders and before it is sent. Fill the data on the SSP workspace
  tabs or through the `/api/ssp/*` routes.
- **Pre-export check:** `GET /api/ssp/lint` runs `lintSspFrom` from `@rampart/rules` over the
  assessment, assets, diagram links and document control: errors (the SSP requirement isn't Met,
  no assets, an out-of-scope asset without a justification, no network diagram, review overdue,
  empty statements, Not Met without a POA&M item) and warnings (N/A without a rationale,
  future-tense statements, SSP and POA&M disagree, large images, images over the embed limit).
  The web app runs the same function on Lint & export. Findings never block the export.

## The dashboard

The Dashboard (`/`) reads the saved assessment. It shows the SPRS score on a ruler from the lowest
possible score to 110 with the Conditional line at 88, a feature control frame (`IN TOL` at 88 or
more), and the inspector's stamp: **ACCEPT** when Conditional or Final status is reachable,
otherwise **HOLD** with the number of blockers. Beside it are the Conditional check (each blocker
with its citation, the open POA&M count and the 180-day closeout clock), objective counts, family
progress and a "Needs attention" list, and under them the inspection strip. The SSP workspace
(`/ssp`) has six tabs; its Lint & export tab shows how ready the SSP is, the pre-export check and
the **Export SSP (.docx)** link.

## Parts

| Package            | Folder                                                                   | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------ | ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@rampart/catalog` | `packages/catalog`                                                       | The NIST SP 800-171 Rev 2 catalog as versioned data: families, requirements, objectives and SPRS points                                                                                                                                                                                                                                                                                                                                                   |
| `@rampart/rules`   | `packages/rules`                                                         | Pure functions: requirement status, SPRS score, POA&M eligibility, Conditional check, 180-day clock, and the SSP pre-export check (`ssp-lint`)                                                                                                                                                                                                                                                                                                            |
| `@rampart/api`     | `apps/api`                                                               | Fastify HTTP API on `/api`, the only writer of the Postgres database; also owns the shared contract                                                                                                                                                                                                                                                                                                                                                       |
| (part of the api)  | `apps/api/ssp`                                                           | Export v2: a pure outline in the NIST SSP order from the catalog, profiles, SSP workspace data, assessment, POA&M, policies and evidence, rendered as a `.docx` with embedded diagrams and signature lines                                                                                                                                                                                                                                                |
| `@rampart/web`     | `apps/web`                                                               | React app built with Vite                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| (not a package)    | `installer`                                                              | The Windows package: `components.json` pins Node, Postgres, Caddy, WinSW, Inno Setup and the Visual C++ runtime by SHA-256, `fetch.ts` downloads them, `assemble.ts` builds the app folder, `build-setup.ts` compiles `Setup.exe` (never run it on your own PC), and `setup/`, `services/` and `caddy/` hold Setup's steps (including the update with its rollback, the restore and the restore task), the three Windows services and Caddy's local HTTPS |
| (part of the api)  | `apps/api/src/ops`                                                       | The ops api under `/api/ops`: Get help, the first-run wizard's progress, the status checks, the trust downloads, backups, the Recovery Sheet, restore and Check for updates for an installed Rampart                                                                                                                                                                                                                                                      |
| (part of the api)  | `apps/api/ops/backup`                                                    | The backup engine: encrypted backup files, the Recovery Sheet code, the weekly test restore and the staged restore (`pnpm --filter @rampart/api backup <command>`, and `backup.js` in the installed app folder)                                                                                                                                                                                                                                           |
| (part of the web)  | `apps/web/src/pages/wizard`, `status`, `backups` and `apps/web/src/help` | The first-run wizard, the status page at `/status`, the Backups page at `/backups`, the trust step at `/trust` and Get help                                                                                                                                                                                                                                                                                                                               |

## How they connect

- The browser talks only to the web app's origin. In dev, Vite proxies `/api` to the api.
- The web app imports `@rampart/api/contract` (zod schemas and constants, nothing server-side),
  `@rampart/catalog` and `@rampart/rules`, so it can show a live what-if score without a round trip.
- The api imports `@rampart/rules` to derive status, score and eligibility, and the rules read
  points and objective lists from `@rampart/catalog`.
- Internal packages export their TypeScript source. Only the apps build: tsup bundles the
  workspace packages into the api, and Vite does the same for the web app.

## Guides

- [`docs/install-guide.md`](docs/install-guide.md): what to download, checking its SHA-256, the
  Windows (SmartScreen) warning, Setup and the first-run wizard, in plain words for a shop.
- [`USER-GUIDE.md`](USER-GUIDE.md): the manual for a shop: Setup, the wizard, the Status page,
  backups and restore, updates, CUI files and About, with "Details for your IT helper" (Repair,
  uninstall) at the end.
- [`docs/runbook-move-to-installer.md`](docs/runbook-move-to-installer.md): moving an older Docker
  install to a Setup install.
- [`SECURITY.md`](SECURITY.md): the security design, how Rampart meets NIST 800-171, and the known gaps.

## Licence

Rampart is free software under the GNU Affero General Public License, version 3
(`AGPL-3.0-only`), with the additional term in [`LICENSE`](LICENSE) that keeps the author's credit
in the footer and the About page. The notices for the parts it includes are in
`THIRD-PARTY-NOTICES.md`, and in the `licenses` folder of an installed Rampart. Contributions need a
sign-off, as [CONTRIBUTING.md](CONTRIBUTING.md) says. [`TRADEMARKS.md`](TRADEMARKS.md) is a draft
and isn't in force.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Report security problems as [SECURITY.md](SECURITY.md)
says, not in an issue.
