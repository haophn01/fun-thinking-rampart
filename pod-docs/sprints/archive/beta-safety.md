# Sprint: Beta safety: the restore journal and recovery, first admin and restore from this PC only, the network edge, security headers, HTTPS-only pages, and the log guard

_From plan: pod-docs/plans/beta-install.md · Slug: beta-safety · Status: active · Generated: 2026-12-05_

<!-- autopilot-run: started=2026-12-05T09:15:25Z sprints=0 waves=2 -->

## Status board

| Wave | Slice | Title | Branch | PR | Status | Confidence | Depends on |
|------|-------|-------|--------|----|--------|------------|------------|
| 1 | J1 | Restore journal: journal each step, recover a cut restore, the journal folder | beta-safety-j1 | https://github.com/haophn01/fun-thinking-rampart/pull/106 | done | medium | — |
| 1 | A1 | App side of recovery: hold the start and call the restore task; the Status sentence | beta-safety-a1 | https://github.com/haophn01/fun-thinking-rampart/pull/106 | done | medium | — |
| 1 | P1 | Before the first admin: setup and restore from this PC only, local drives only | beta-safety-p1 | https://github.com/haophn01/fun-thinking-rampart/pull/106 | done | medium | — |
| 1 | E1 | The network edge: firewall local subnet, Caddy's headers, HTTPS-only pages, headers on every answer | beta-safety-e1 | https://github.com/haophn01/fun-thinking-rampart/pull/106 | done | medium | — |
| 1 | G1 | Log guard: no password, key, word or token in any log line | beta-safety-g1 | https://github.com/haophn01/fun-thinking-rampart/pull/106 | done | medium | — |
| 2 | C1 | CI proof, package job: listeners, Postgres logins, firewall readback, key lock, every page in a browser | beta-safety-c1 | https://github.com/haophn01/fun-thinking-rampart/pull/109 | done | high | J1, A1, P1, E1, G1 |
| 2 | C2 | CI proof, backup-update job: a power cut at each step, and the log scan | beta-safety-c2 | https://github.com/haophn01/fun-thinking-rampart/pull/109 | done | medium | J1, A1, P1, E1, G1 |
| 2 | X1 | Docs: install guide, user guide, SECURITY.md, feature details, the brief | beta-safety-x1 | https://github.com/haophn01/fun-thinking-rampart/pull/109 | done | medium | J1, A1, P1, E1, G1 |

## Shared contract

Every earlier contract (cui-and-open, backup-update, installer, shop-mode and before) still holds, except where this section changes it.

### Where things stand
- **Queue:** no pending `BLOCKED`. **Taken here:**
  - R1's power loss mid-restore (fix next): J1, A1, proven by C2.
  - R1's "the restore task keeps no details": J1 writes `restore.log`.
  - The reviewer's "setup restore takes any path before the first admin": P1.
  - N1's `setup-https.test.ts` port defaults inside the slices' range: E1 moves them to 3296/3297.
  - U1's `admin:reset-mfa` printing errors: G1 prints them by `describeDatabaseError`.
- **Already fixed, entries still pending** (the orchestrator resolves them):
  - 2025-11-25 "`pnpm start` serves pages from Vite with no CSP": the production path serves the built pages with the web CSP.
  - 2026-11-30 "`logger.ts` doesn't export its database-error rule": `describeDatabaseError` is exported.
- **Not here:** the pre-install check, the clean uninstall, "Check before you trust it" and the move rehearsal (sprint beta-on-my-pc, which also takes M1's runbook `$Branch` fix-next). Every before-hosting and someday entry.
- **Deviations from the plan, with the reasons:**
  - **The journal lives with the swap it records,** in `installer/setup/restore.ts`, not `apps/api/ops/backup/`. Backup-update made the swap a Setup step run as SYSTEM, because it needs the admin's password. The engine is unchanged.
  - **"On the next start" means the app calls the existing restore task.** Only SYSTEM can swap databases, so the app finds the journal, starts `\Rampart\Rampart restore`, and its `apply` recovers first. There is no new task, trigger, service or firewall rule.
  - **"From the PC itself (loopback)" also counts this PC's own addresses.** A browser on the Rampart PC that opens `https://<its name>` reaches Caddy from the PC's own address. Windows never accepts a connection from another computer claiming that address, so it is as safe as loopback.
  - **"HTTPS only" is about pages.** `/api` on the loopback port stays plain http, because Setup, the restore task and health checks use it, and only this PC can reach it.
- **Planner defaults (override anytime):**
  - the journal folder is `restore-journal\`, made by Setup;
  - the Status sentence shows for 7 days;
  - a plain-http page gets a 308 redirect to the https address;
  - the pre-admin refusals reuse `forbidden` and `restore_unavailable`, so there are no new error codes;
  - the this-PC rule applies in installed mode only;
  - Caddy's own page gets a CSP pinned to its style block's hash, and no `Server` header.
- **Human answers in use:** the usage hold is lifted for this plan. Port base 3200. This PC is the human's daily machine (see Conventions).

### The restore journal (J1 writes and recovers; A1 reads)
- **Where:** `<dataDir>\restore-journal\journal.json`.
  - **The folder:** Setup's `data-folder.ts acl` makes it. It is protected, with Administrators and SYSTEM at full control and `NT SERVICE\Rampart` at read and traverse. Rampart's account can read the journal but never write, rename or delete it. A rerun gives the same SDDL.
  - **A missing folder:** an install that hasn't been repaired since this version. `apply` refuses before anything changes, with `CANT_START`.
- **Shape:** UTF-8 JSON, written through a temp file in the same folder, flushed, then renamed:
  ```json
  { "schema": 1, "backupId": "<uuid>", "startedAt": "<ISO>", "at": "<ISO>", "step": "<step>",
    "added": ["<sha256>", …], "keys": [{ "name": "rampart-secret.key", "kept": true }, …] }
  ```
- **The steps:** each is written before the step it names runs, in this order:

  | Step | Written before | Recovery |
  |---|---|---|
  | `stopping` | step 3 (stop Rampart) | nothing changed: start Rampart; `rolled-back`, "nothing changed" sentence |
  | `renaming` | step 4 | if `rampart` exists, it is the live data: leave both databases. Else rename `rampart_before_restore` back |
  | `creating`, `restoring` | steps 5, then 6–7 | roll back |
  | `files` | step 8; `added` lists every staged file missing from `files\`, computed first | roll back |
  | `keys` | step 9; first delete every `<name>.before-restore` an earlier restore left, then list each key with `kept` | roll back |
  | `starting` | step 10 (all data in place) | roll forward: start Rampart and wait 120 s for health; healthy is `restored`, else roll back |
  | `rolling-back` | a failure's put-back (now, or in a recovery) | roll back |

- **Roll back:**
  1. Write `rolling-back`, then stop Rampart.
  2. If `rampart_before_restore` exists, drop `rampart` and rename it back. If it's gone and `rampart` exists, the data is already back. If neither exists, the data can't be put back.
  3. Put back each `keys` entry: `.before-restore` over the key, or delete it when `kept` is false.
  4. Remove each `added` file that is there.
  5. Write `result.json`, delete the journal, then start Rampart.

  Every part can run twice with the same end state.
- **A normal run:**
  - **Success:** `result.json` (`restored`), then delete the journal.
  - **Failure:** roll back as above.
  - **The order:** the journal is gone before step 10's start only on a failure. On success it is deleted after health. A `result.json` already naming this `backupId`, dated after `startedAt`, means the run ended: recovery then only deletes the journal.
- **`apply` checks the journal first,** before `staged\`. A journal present means recover, delete `staged\`, and stop: there's no new restore in the same run.
- **A journal it can't trust changes nothing.** That is not a plain file with one name, bad JSON, `schema` ≠ 1, or an unknown step. It is renamed to `journal.unreadable-<UTC yyyyMMddTHHmmssZ>.json`, and the outcome is `refused` with the "couldn't tell" sentence.
- **`result.json`** gains `"cutShort": true` on every recovery outcome. `restoreResultFileSchema` takes it as optional, so old files still parse.
- **The sentences** (plain words, no `PLAIN_WORDS_BANNED` word):
  - **Put back:** "A restore was cut short before it finished, so Rampart put your data back as it was before the restore."
  - **Nothing changed:** "A restore was cut short before it changed anything, so your data is as it was."
  - **Finished:** "A restore was cut short after the backup's data was in place, so Rampart finished it: you're using the backup made <YYYY-MM-DD>."
  - **Couldn't tell:** "A restore was cut short, and Rampart couldn't tell how far it got, so it changed nothing more. Ask your IT helper before using Rampart."
  - **Can't put back:** the existing `NOT_PUT_BACK`.
- **`restore.log`:** in the same folder. Every stderr line of `apply` is written there with a UTC time, plain words and `Details:` lines (passwords masked as today). The file is capped at 1 MiB, then moved to `restore.log.1`.
- **For tests only:** `RestoreDeps.checkpoint?: (step) => void` runs after each journal write and is a no-op in production. A test cuts the run by throwing from it, or by exiting the process.

### The installed start (A1)
- **A new runtime rule:** `installed-restore-unfinished`, second in `INSTALLED_START_RULE_IDS`, right after `installed-data-dir`. It runs before the key checks, because a cut at `keys` can leave the key missing.
- **When the journal exists** (any file at the path, or the path can't be read):
  - **Any step but `starting`:** start the restore task once (the runners' `createRestoreTask`, `schtasks /run`), then refuse: "a restore was cut short and Rampart is putting your data right; it will start by itself in a few minutes. If it hasn't started in 10 minutes, ask your IT helper". It reads no key and opens no pool.
  - **A task that won't start:** still refused, naming it.
  - **At `starting`:** start the task and go on with the start. A task that won't start is one warning line.
- **Local and hosted mode** never look.

### The Status sentence (A1)
- **`statusResponseSchema`** gains `restoreNotice: { outcome: 'restored' | 'rolled-back' | 'refused', at, message } | null`.
- **When it's set:** in installed mode, when `<dataDir>\restore\result.json` parses with `cutShort: true` and `at` is under 7 days old (a future `at` counts as new). Otherwise it is null: no file, bad JSON, not cut short, older, or not installed.
- **The web:** a client or fake without the field reads it as null.
- **The page:** the Status page shows `message` as one sentence above the tiles, with an existing look control. It uses no new token or component.

### This computer (P1)
- **`isThisComputer(ip, interfaces = os.networkInterfaces())`** (`apps/api/src/security/this-computer.ts`), read on every call. It is true for:
  - `127.0.0.0/8`, `::1` and `::ffff:127.x.x.x`;
  - any address of this PC's interfaces, with IPv4-mapped addresses normalised and zone ids stripped.
- **`request.ip`** is the existing trust rule: `X-Forwarded-For` counts only from the peer `127.0.0.1` (Caddy), last hop only.
- **In installed mode while no user exists:**
  - **`POST /api/setup` from another computer:** 403 `forbidden`, "Make the first admin on the computer Rampart is installed on." It writes nothing.
  - **`GET` and `POST /api/setup/restore` from another computer:** 404 `restore_unavailable`, "Restoring before the first admin works only on the computer Rampart is installed on." The drives aren't listed and no place is read.
  - **A pre-admin place must be on a local drive:** a letter drive that `listDrives` reports as `usb` or `disk`. A UNC path, `\\?\` or `\\.\`, a `network` drive or a letter it doesn't report is 404 `restore_unavailable`, "Before the first admin exists, Rampart restores only from a drive in this computer or plugged into it." The place is never touched.
  - **`GET /api/session`** adds `setupHere: false` (optional field, `z.literal(false).optional()`) when setup is required and the request isn't from this computer. Otherwise the field is absent.
- **Unchanged:**
  - local and hosted mode;
  - everything after the first admin exists, including an admin's restore from a network place;
  - the rate limits.
- **Tests:** use `203.0.113.0/24` for "another computer", never an address the machine might have.

### The network edge (E1)
- **The firewall rule:** `firewall.ts allow` adds `remoteip=localsubnet` to today's rule: inbound, TCP, the https port, `profile=private`, `program=<caddy.exe>`. It still deletes before adding, so a Repair or an update narrows an older rule.
- **Caddy's own answers:** the offline page at 502, 503 and 504 carries these headers. Every proxied answer keeps the app's headers unchanged, with no second CSP. No answer carries a `Server` header.
  - `Content-Security-Policy: default-src 'none'; style-src 'sha256-<hash of the page's one style block>'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`. `https.ts caddyfile` computes the hash from the installed page.
  - `Strict-Transport-Security: max-age=31536000; includeSubDomains`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Permissions-Policy` = `PERMISSIONS_POLICY`, and `Cache-Control: no-store`.
- **HTTPS-only pages** (installed mode): a non-`/api` request whose `request.protocol` isn't `https` (that is, not through Caddy) gets a 308 to `https://<first serverName>[:<https port unless 443>]<path and query>`.
  - **No names:** with no names in `install.json`, it is 403 `forbidden`.
  - **`/api/*`** over plain loopback http is unchanged.
  - **Local and hosted** are unchanged.
- **Headers on every app answer:** CSP (api or web), nosniff, frame deny, `no-referrer` and `Permissions-Policy` on every route and error answer, plus HSTS when installed. This covers every `ROUTE_MATRIX` route, a page, an asset, and 404, 413, 415, 429 and 500.
- **Listeners (proven by C1):**
  - Postgres stays `listen_addresses = '127.0.0.1'` with loopback-only `pg_hba.conf`.
  - The api stays on `127.0.0.1`.
  - Caddy's https port is the only one open beyond this PC, and nothing listens on port 80.
  - `ports.ts`'s momentary test bind of the https port on all addresses stays.

### The log guard (G1)
- **`apps/api/src/security/secret-values.ts`:**
  - **`rememberSecret(value)`** ignores values under 16 characters.
  - **On every line:** every pino line and every engine log line has each remembered value replaced by `[Redacted]` before it is written: in the message, nested fields, error message and stack, and urls.
  - **The backup password** is also remembered in its grouped form, with dashes.
- **What is remembered as it's read:**
  - the password of every pool `openPgDb` opens;
  - the master key, as hex;
  - the backup database password and the backup password in the engine.
- **Never values:** sheet words, codes and session tokens are redacted by key path only:
  - `REDACT_PATHS` adds `words`, `unlock`, `backupPassword` and `sheet`, top level and one down;
  - the cookie and set-cookie paths stay as they are.
- **`validation_failed`** never logs the values it received.

### Wave 1 changes to this contract (orchestrator, 2026-12-05, PR #106)
- **A fourth restore outcome:** `result.json`'s `outcome` and the restore state can be `not-put-back` (the restore task couldn't put everything back). The Status notice and the restore result screen show it in the error tone. Older files with the first three outcomes still parse. C2: `tests/repo/installer-backup.test.ts` (~line 534) must also stop waiting on `not-put-back`. X1: the guides and feature details name it.
- **The new-computer restore's typed choice** is "Another folder on this computer". X1: the guides use that label.
- **Caddy runs HTTP/1.1 and HTTP/2 only** (`servers { protocols h1 h2 }`): no UDP listener, and no `Via`, `Alt-Svc` or `Server` header. C1: count UDP listeners too, and expect none on the https port.
- **The restore task's error codes** are logged as `taskCode` and `engineCode`.
- **Local api tests need a Postgres that checks passwords** (scram); the MFA CLI test refuses a `trust` server.
- **Any Caddy run on the dev PC** binds `127.0.0.1` from its first start (add `bind 127.0.0.1` to the test copy, never the template).

### Conventions (everyone)
- **This PC is the human's daily machine:**
  - **Never on it:** install, register or start a Windows service, task or firewall rule; trust a root; run a built `Setup.exe`; run `restore.ts apply`, `update.ts`, `tasks.ts register` or `firewall.ts` for real.
  - **CI only:** they run only in CI's `package`, `backup-update` and `clean-windows` jobs, and install tests run only with `CI=true` on a Windows runner.
  - **Hands off:** the compose project `rampart-install`, `D:/Projects/Rampart-install/`, `apps/api/data/`, ports 3800–3809, the human's Postgres 14 on 5432, and any process you didn't start.
- **Ports.** Run `netsh interface ipv4 show excludedportrange protocol=tcp` first.
  - **Off limits:** the fixed test ports 5462, 5463, 5464 and 5467, the scratch range 5441–5459, and 5041–5140.
  - **Default test ports:** `setup-restore.test.ts` keeps 5464 (J1 only). `setup-https.test.ts` defaults to 3296/3297.

  | Wave 1 | App | PG | Wave 2 | App | PG |
  |---|---|---|---|---|---|
  | J1 | 3200–3209 | 5477 | C1 | 3250–3259 | 5482 |
  | A1 | 3210–3219 | 5478 | C2 | 3260–3269 | 5483 |
  | P1 | 3220–3229 | 5479 | X1 | — | — |
  | E1 | 3230–3239 | 5480 | | | |
  | G1 | 3240–3249 | 5481 | | | |

  e2e uses 3810–3813 when its defaults are reserved.
- **CI-only tests:** before pushing, grep `tests/installed/*`, `tests/repo/installer-*` and `tests/repo/setup-*` for whatever the slice changes. Run the `setup-*` files locally with `RAMPART_PACKAGE_DIR` (the assembled folder, as a backslash path). Only C1 and C2 may use throwaway draft PRs:
  1. Push `<slice-branch>-ci-base` at the wave's start.
  2. Open a draft PR into it, never into `main`, a wave head or `beta-install`.
  3. Close the PR, and `git push origin --delete` both branches.
- **TLS clients** skip only when `loopbackInterceptor` sees Norton, and never with `CI=true`.
- **Carried over:**
  - the lockfile is unchanged, and `corepack pnpm` only;
  - spawned tests get `{ timeout: 120_000 }`, and a 0xC0000409 vitest file is rerun alone;
  - `gitleaks:allow` goes on each fake credential's line;
  - existing test names stay;
  - no output line holds a secret;
  - plain words on the shop's screens.

### Undo commands
- **J1** (PowerShell as administrator, on a PC that ran it, after the revert):
  1. If `<dataDir>\restore-journal\journal.json` exists, a restore was cut short. Stop `Rampart`.
  2. Unless the journal's step is `renaming` and `rampart` exists, run as the admin: `ALTER DATABASE rampart RENAME TO rampart_restored; ALTER DATABASE rampart_before_restore RENAME TO rampart;` (the first statement only when `rampart` exists).
  3. Put back each `<dataDir>\key\<name>.before-restore` the journal lists.
  4. Then `Remove-Item -LiteralPath "<dataDir>\restore-journal" -Recurse` and start `Rampart`.
- **E1:** `netsh advfirewall firewall set rule name="Rampart HTTPS" new remoteip=any`, or run Setup's Repair after the revert.
- **A1, P1, G1, C1, C2, X1:** revert the merge commit.

## Per-slice detail

### J1: Restore journal: journal each step, recover a cut restore, the journal folder
- **Scope:**
  - **`restore.ts apply`:** journals and recovers per **The restore journal**, writes `cutShort` results and `restore.log`, and adds the `checkpoint` dep.
  - **`data-folder.ts acl`:** makes `restore-journal\` with its ACL.
  - **Don't touch:** the task, `Rampart.iss`, the engine, or the app.
  - Keep `staged\`'s link and junction checks as they are.
- **Files owned:**
  - `installer/setup/restore.ts`
  - `installer/setup/data-folder.ts`
  - `tests/repo/setup-restore.test.ts`
  - `tests/repo/setup-data.test.ts`
  - `apps/api/ops/backup/engine.pg.test.ts`: only `r1Accepts`, making the `restore-journal` folder before it runs `restore.ts apply` (given by the orchestrator 2026-12-05, since J1's journal-folder refusal breaks it and no slice owns it)
- **Success criteria:**
  - `[test]` Each journal step is written, in order, before the step it names runs — `tests/repo/setup-restore.test.ts › apply journals each step before it runs it`
  - `[test]` A cut after each step (by `checkpoint`), then `apply` again, ends with the step's recovery and sentence, `cutShort: true`, no journal and no `staged\`. It ends on the old data with the keys and files as they were, or, at `starting`, on the new data, healthy. At `renaming`, both orders of drop and rename are covered — `tests/repo/setup-restore.test.ts › a restore cut short at any step recovers to the old data or the new`
  - `[test]` At `starting`, a Rampart that won't get healthy is rolled back — `tests/repo/setup-restore.test.ts › a cut restore whose new data won't start is put back`
  - `[test]` A recovery cut at any point finishes on the next run, with the same end state — `tests/repo/setup-restore.test.ts › a recovery cut short itself finishes on the next run`
  - `[test]` A journal it can't trust (a link, bad JSON, schema 2, an unknown step) changes no database, key or file, and is renamed aside with the `refused` sentence — `tests/repo/setup-restore.test.ts › a journal it can't read changes nothing and is moved aside`
  - `[test]` A journal plus a staged restore: the journal is recovered, `staged\` is deleted, and nothing new is restored — `tests/repo/setup-restore.test.ts › a leftover journal is recovered before any staged restore`
  - `[test]` An earlier restore's `.before-restore` key never comes back in a recovery — `tests/repo/setup-restore.test.ts › an earlier restore's kept keys never come back`
  - `[test]` A missing `restore-journal\` refuses before anything changes — `tests/repo/setup-restore.test.ts › apply refuses when the journal folder is missing`
  - `[test]` A finished restore and a failed one each leave no journal, and a finished one's `result.json` has no `cutShort` — `tests/repo/setup-restore.test.ts › a restore that ends leaves no journal`
  - `[test]` `restore.log` gets every stderr line with its time, rolls at 1 MiB and holds no password — `tests/repo/setup-restore.test.ts › apply writes its words and details to restore.log, never a password`
  - `[test]` Every recovery sentence passes `bannedWordsIn` — `tests/repo/setup-restore.test.ts › every recovery sentence uses plain words`
  - `[test]` The ACL table with `restore-journal\`, the same on a rerun — `tests/repo/setup-data.test.ts › the data folder gets exactly the contract's ACLs`
  - `[test]` The folder's SDDL gives Rampart's SID read and traverse only — `tests/repo/setup-data.test.ts › the restore journal folder grants Rampart's account read only`
- **Depends on:** —
- **One-way door:** Yes. It adds the restore journal, a file every later Rampart must read, and a new protected folder that Setup makes in the data folder. After a power cut, the restore task now drops a half-restored database and renames the old one back by itself. Undo: revert the slice's merge commit, then run the J1 steps in the Shared contract's Undo commands on any PC that ran it.
- **Model:** top

### A1: App side of recovery: hold the start and call the restore task; the Status sentence
- **Scope:** `installed-restore-unfinished` per **The installed start**, `cutShort` in `restoreResultFileSchema`, `restoreNotice` in the status answer, and the sentence on the Status page. The task starter is injected through `startInstalled`'s steps. Don't change `ops/restore.ts` or `restore-routes.ts` (P1's).
- **Files owned:**
  - `apps/api/src/security/installed-start.ts`
  - `apps/api/src/security/installed-start.test.ts`
  - `apps/api/src/security/installed-start.pg.test.ts`
  - `apps/api/src/contract/ops.ts`
  - `apps/api/src/contract/ops.test.ts`
  - `apps/api/src/ops/status.ts`
  - `apps/api/src/ops/status.test.ts`
  - `apps/api/src/ops/restore-notice.ts` (new)
  - `apps/web/src/pages/status/StatusPage.tsx`
  - `apps/web/src/pages/status/status.test.tsx`
  - `tests/repo/docs-installed.test.ts`: only the startup-rule list, adding `installed-restore-unfinished` (given to A1 by the orchestrator 2026-12-05, since A1's new rule breaks it and X1 is in wave 2; X1 keeps the rest of the file)
  - `pod-docs/feature-details/installed-mode.md`: only one line naming `installed-restore-unfinished` among the startup rules, which the same test requires (given by the orchestrator 2026-12-05; X1 keeps the rest of the file)
- **Success criteria:**
  - `[test]` The rule order has `installed-restore-unfinished` second, and with no journal the start is unchanged — `apps/api/src/security/installed-start.test.ts › the installed checks run in order and stop at the first`
  - `[test]` A journal at any step but `starting` starts the task once and refuses with the rule, reading no key and opening no pool — `apps/api/src/security/installed-start.test.ts › an unfinished restore starts the restore task and holds the start`
  - `[test]` A journal at `starting` starts the task and the start goes on — `apps/api/src/security/installed-start.test.ts › a restore at its last step lets Rampart start`
  - `[test]` A task that won't start: refused, naming it, or one warning line at `starting` — `apps/api/src/security/installed-start.test.ts › a restore task that won't start`
  - `[test]` A garbled or unreadable journal holds the start — `apps/api/src/security/installed-start.test.ts › a journal Rampart can't read holds the start`
  - `[test]` Local and hosted starts never read the path — `apps/api/src/security/installed-start.test.ts › local and hosted starts never read a restore journal`
  - `[test]` `result.json` with and without `cutShort` parses, and other values are refused — `apps/api/src/contract/ops.test.ts › result.json may say a restore was cut short`
  - `[test]` `restoreNotice` follows the 7-day rule and its edges (no file, bad JSON, not cut short, 7 days plus 1 s, a future `at`, not installed) — `apps/api/src/ops/status.test.ts › a restore cut short shows on the status for seven days`
  - `[test]` The page shows the sentence above the tiles, and nothing for a null or missing field — `apps/web/src/pages/status/status.test.tsx › the status page says how a cut-short restore ended`
  - `[manual]` The sentence on `/status` at 1280 px and 375 px uses only the look's tokens, with nothing overflowing — installed-mode run from source, with a `result.json` written by hand
- **Depends on:** —
- **One-way door:** none
- **Model:** top

### P1: Before the first admin: setup and restore from this PC only, local drives only
- **Scope:**
  - **The api:** `isThisComputer` and its use per **This computer**, with `setupHere` on the session.
  - **The web:** the Setup page tells someone at another computer where to go, and the new-PC restore shows the server's refusal sentence.
  - **Don't touch:** the routes after the first admin.
- **Files owned:**
  - `apps/api/src/security/this-computer.ts` (new)
  - `apps/api/src/security/this-computer.test.ts` (new)
  - `apps/api/src/auth/routes.ts`
  - `apps/api/src/auth/setup.test.ts`
  - `apps/api/src/contract/auth.ts`
  - `apps/api/src/contract/sec-auth.test.ts`
  - `apps/api/src/ops/restore-routes.ts`
  - `apps/api/src/ops/restore.ts`
  - `apps/api/src/ops/restore.test.ts`
  - `apps/web/src/auth/SetupPage.tsx`
  - `apps/web/src/auth/session.tsx`
  - `apps/web/src/pages/restore/RestoreFlow.tsx`
  - `apps/web/src/auth/setup-here.test.tsx` (new)
- **Success criteria:**
  - `[test]` Every loopback form and this PC's own addresses (IPv4, IPv6 with a zone, IPv4-mapped) are this computer. `203.0.113.7` isn't. Interfaces are read on each call — `apps/api/src/security/this-computer.test.ts › this computer is loopback or one of its own addresses`
  - `[test]` In installed mode with no user, setup from another computer is 403 `forbidden` with no user made; from loopback and from an own address it is 201 — `apps/api/src/auth/setup.test.ts › before the first admin, only this computer can make one`
  - `[test]` `X-Forwarded-For: 127.0.0.1` from the peer `203.0.113.7` is refused. Caddy's last hop counts — `apps/api/src/auth/setup.test.ts › a forwarded address counts only from Caddy`
  - `[test]` Local and hosted setup are unchanged for any address — `apps/api/src/auth/setup.test.ts › local and hosted setup are unchanged`
  - `[test]` `setupHere: false` only while setup is required and from another computer; absent otherwise and after setup — `apps/api/src/contract/sec-auth.test.ts › the session says when setup must happen on this computer`
  - `[test]` The setup restore GET and POST from another computer are 404 `restore_unavailable`, with no drive listing and no place read — `apps/api/src/ops/restore.test.ts › before the first admin, only this computer can restore`
  - `[test]` Before the first admin, a UNC, `\\?\`, network-drive or unreported letter is refused unread, and a `usb` or `disk` drive lists — `apps/api/src/ops/restore.test.ts › before the first admin, a restore reads only this computer's own drives`
  - `[test]` An admin's restore still reads a network place — `apps/api/src/ops/restore.test.ts › an admin's restore still reads a network place`
  - `[test]` With `setupHere: false`, the Setup page shows the sentence and has no form and no restore link — `apps/web/src/auth/setup-here.test.tsx › setup from another computer says where to go`
  - `[test]` The new-PC restore shows the server's `restore_unavailable` sentence — `apps/web/src/auth/setup-here.test.tsx › the new-computer restore shows why a place was refused`
  - `[manual]` The Setup page from another computer at 1280 px and 375 px uses the look's controls and plain words — a fake session with `setupHere: false`
- **Depends on:** —
- **One-way door:** Yes. It changes who may make the first admin, or restore a backup, before the first admin exists: only someone at the Rampart PC. Requests from other computers are refused. Undo: revert the slice's merge commit.
- **Model:** top

### E1: The network edge: firewall local subnet, Caddy's headers, HTTPS-only pages, headers on every answer
- **Scope:** everything in **The network edge** except the listener proof (C1's). Also move `setup-https.test.ts`'s default ports to 3296/3297. Don't touch `ports.ts`, `database.ts` or `Rampart.iss`.
- **Files owned:**
  - `installer/setup/firewall.ts`
  - `installer/setup/https.ts`
  - `installer/caddy/Caddyfile.template`
  - `tests/repo/setup-machine.test.ts`
  - `tests/repo/setup-https.test.ts`
  - `apps/api/src/app.ts`
  - `apps/api/src/security/headers.ts`
  - `apps/api/src/security/headers.test.ts`
  - `apps/api/src/security/https-only.ts` (new)
  - `apps/api/src/security/https-only.test.ts` (new)
  - `apps/api/src/security/installed.test.ts`
- **Success criteria:**
  - `[test]` netsh gets exactly delete, then add, with `remoteip=localsubnet`, `profile=private`, TCP, the https port and caddy.exe — `tests/repo/setup-machine.test.ts › the firewall rule allows only the HTTPS port on private networks`
  - `[test]` The rendered Caddyfile gives the offline page the contract's headers, with its style hash computed from the page, and removes `Server` — `tests/repo/setup-machine.test.ts › Caddy's own page carries the security headers`
  - `[test]` Through a real Caddy, the offline page and a proxied page each carry their headers once, with no `Server` (CI; skips locally only under Norton) — `tests/repo/setup-https.test.ts › every answer through Caddy carries the security headers`
  - `[test]` Every `ROUTE_MATRIX` route, a page, an asset, and 404, 413, 415, 429 and 500 carry the headers, plus HSTS when installed — `apps/api/src/security/headers.test.ts › every route and error answer carries the security headers`
  - `[test]` An installed page over plain http, GET or HEAD, gets a 308 to the https address with the query kept. Through Caddy it is 200. `X-Forwarded-Proto: https` from `203.0.113.7` is still redirected. No names is 403 — `apps/api/src/security/https-only.test.ts › installed pages answer only through Caddy`
  - `[test]` `/api/health` and other `/api` routes still answer on plain loopback http — `apps/api/src/security/https-only.test.ts › the api and health still answer on loopback`
  - `[test]` Local and hosted pages are unchanged — `apps/api/src/security/https-only.test.ts › local and hosted pages are unchanged`
  - `[test]` The installed page checks go through Caddy's forwarded headers — `apps/api/src/security/installed.test.ts › installed mode serves as if behind HTTPS`
- **Depends on:** —
- **One-way door:** Yes. Setup's firewall rule now lets in only computers on the same local network, so a computer on a VPN or another network loses access until someone adds a rule for it. On the Rampart PC, plain-http page requests are sent to the https address. Undo: revert the slice's merge commit, then run Setup's Repair (or the E1 command in the Shared contract's Undo commands) on each PC that got it.
- **Model:** top

### G1: Log guard: no password, key, word or token in any log line
- **Scope:** everything in **The log guard**: the guard module, remembering secrets where they're read, the new redact paths, the engine's log through the guard, and `admin:reset-mfa` printing a database error by `describeDatabaseError`. Don't touch `installed-start.ts` (A1's): the pool's password is remembered in `openPgDb`.
- **Files owned:**
  - `apps/api/src/security/secret-values.ts` (new)
  - `apps/api/src/security/secret-values.test.ts` (new)
  - `apps/api/src/logger.ts`
  - `apps/api/src/logger.test.ts`
  - `apps/api/src/security/redaction.test.ts`
  - `apps/api/src/security/secret-key.ts`
  - `apps/api/db/pg/client.ts`
  - `apps/api/src/server.ts`
  - `apps/api/ops/backup/engine.ts`
  - `apps/api/ops/backup/cli.test.ts`
  - `apps/api/src/auth/mfa/cli.ts`
  - `apps/api/src/auth/mfa/cli.test.ts`
- **Success criteria:**
  - `[test]` A remembered value in a message, a nested field, an error's message or stack, or a url is written as `[Redacted]`. A value under 16 characters is ignored — `apps/api/src/security/secret-values.test.ts › a known secret never reaches a log line`
  - `[test]` A pool's password and the master key are remembered when read, and a forced error that names them logs neither — `apps/api/src/security/redaction.test.ts › the database password and the master key never reach a log`
  - `[test]` Setup, sign-in, MFA, password change, the Recovery Sheet's confirm and check, and restore with words or a password, each accepted and each refused with a bad body, log none of the secret they were sent, a 400's values included — `apps/api/src/security/redaction.test.ts › no request's secret reaches a log, accepted or refused`
  - `[test]` The new key paths are redacted at the top level and one down — `apps/api/src/logger.test.ts › sheet words and unlock secrets are redacted by key`
  - `[test]` `engine.log` holds no database password, backup password (grouped or not), key or word after a run and a failed unlock — `apps/api/ops/backup/cli.test.ts › engine.log holds no password, key or word`
  - `[test]` `admin:reset-mfa` prints a database error by its code, never its values — `apps/api/src/auth/mfa/cli.test.ts › a database error prints by its code, never its values`
- **Depends on:** —
- **One-way door:** none
- **Model:** top

### C1: CI proof, package job: listeners, Postgres logins, firewall readback, key lock, every page in a browser
- **Scope:** CI-only checks on the `package` job's install, proving Verification 3, 9 and 10 and the key lock. Change no product code. Don't touch `pod-ci.yml` (C2's).
- **Files owned:**
  - `tests/repo/installer-setup.test.ts`
  - `tests/repo/installer-update.test.ts`
  - `tests/installed/wizard.spec.ts`
- **Success criteria:**
  - `[test]` After install, every listening socket of a process under the install folder is loopback, except Caddy's https port. Nothing listens on 80 — `tests/repo/installer-setup.test.ts › only Caddy's HTTPS port listens beyond this computer`
  - `[test]` `listen_addresses` is `127.0.0.1`, `pg_hba.conf` is loopback only, and a login to the runner's own non-loopback address is refused — `tests/repo/installer-setup.test.ts › Postgres takes logins from this computer only`
  - `[test]` Read back with `Get-NetFirewallRule`: one `Rampart HTTPS` rule, TCP, the https port, caddy.exe, Private only, `LocalSubnet`, and no rule on Public — `tests/repo/installer-setup.test.ts › the firewall rule is TCP on the HTTPS port for Caddy, private, local subnet only`
  - `[test]` After install and after a Repair, the key file's DACL is exactly Rampart plus Administrators, and passes `checkKeyFileLocked` as `NT SERVICE\Rampart` — `tests/repo/installer-setup.test.ts › the key file stays locked after install and Repair`
  - `[test]` The same after an update — `tests/repo/installer-update.test.ts › the key file stays locked after an update`
  - `[test]` A page over plain http on the app port gets a 308 to https. With Rampart stopped, Caddy's page carries its headers — `tests/repo/installer-setup.test.ts › pages answer only over HTTPS, and the offline page carries the headers`
  - `[test]` After the wizard, Chromium opens every nav page and `/about`, `/trust` and `/backups/recovery-sheet` through Caddy. Each document has the CSP and headers, with zero `securitypolicyviolation` — `tests/installed/wizard.spec.ts › every page carries the headers with no CSP errors`
- **Depends on:** J1, A1, P1, E1, G1
- **One-way door:** none
- **Model:** top

### C2: CI proof, backup-update job: a power cut at each step, and the log scan
- **Scope:** CI-only proof of Verification 1 and 4 on the `backup-update` job's install, and the key lock after a restore.
  - **The power cut:** a child process runs the repo's `restore.ts` `runRestore` with the real tools and services, and exits at the step's `checkpoint`. Then restart RampartPostgres, Rampart and RampartCaddy in boot order, and the app and task recover.
  - **The job's time:** raise `timeout-minutes` only if needed, and pin it.
- **Files owned:**
  - `tests/repo/installer-backup.test.ts`
  - `tests/repo/helpers/restore-cut.ts` (new)
  - `.github/workflows/pod-ci.yml`
  - `tests/repo/ci-workflow.test.ts`
- **Success criteria:**
  - `[test]` For each journal step:
    - Rampart comes back healthy on the old data, or at `starting` on the new, by the Verify head and a marker row.
    - `result.json` is `cutShort` with the step's sentence, and `GET /api/ops/status` has that `restoreNotice`.
    - No journal is left.

    — `tests/repo/installer-backup.test.ts › a restore cut short at each step comes back as the old data or the new`
  - `[test]` After install, the wizard's steps, a backup, a restore and an uninstall without "Also delete":
    - no file under the data folder's `logs`, `backup\engine.log`, `restore-journal\restore.log`, or Setup's and uninstall's logs holds:
      - a database password from `key\`;
      - the master key;
      - the backup password;
      - the run's six Recovery Sheet words in order, or any one of them as a JSON value;
      - a session token the run held.

    — `tests/repo/installer-backup.test.ts › no log holds a password, the key, a Recovery Sheet word or a session token`
  - `[test]` After a restore, the key file is locked as after install — `tests/repo/installer-backup.test.ts › the key file stays locked after a restore`
  - `[test]` The workflow test pins the backup-update job's steps and time limit as changed — `tests/repo/ci-workflow.test.ts › the backup-update job has time for the restore cuts`
- **Depends on:** J1, A1, P1, E1, G1
- **One-way door:** none
- **Model:** top

### X1: Docs: install guide, user guide, SECURITY.md, feature details, the brief
- **Scope:**
  - **The install guide:** the firewall's local-subnet rule, and how a computer on a VPN or another subnet adds its own rule; make the first admin on the Rampart PC; restoring before the first admin works only from that PC's own drives.
  - **The user guide:** a cut-short restore and the Status sentence, and setup on this computer.
  - **SECURITY.md:** the closed pre-admin window, the journal's trust rule and the guard.
  - **The feature details:** journal and recovery, the start rule, HTTPS-only pages, the firewall and the notice.
  - **The brief:** the restore journal and `restore-journal\`.
  - **Rules:** cite only wave 1's files and tests, and use plain words outside "Details for your IT helper".
- **Files owned:**
  - `docs/install-guide.md`
  - `USER-GUIDE.md`
  - `SECURITY.md`
  - `pod-docs/feature-details/installed-mode.md`
  - `pod-docs/feature-details/backups.md`
  - `pod-docs/feature-details/first-run-wizard.md`
  - `pod-docs/feature-details/status-page.md`
  - `pod-docs/codebase-structure.md`
  - `tests/repo/docs-installed.test.ts`
  - `tests/repo/docs-guides.test.ts`
- **Success criteria:**
  - `[test]` These docs cite only files, tests, rule ids and error codes that exist — `tests/repo/docs-installed.test.ts › the beta-safety docs cite only what exists`
  - `[test]` The guides' new sections pass the plain-words rule, and the firewall section names `localsubnet` only under the IT details — `tests/repo/docs-guides.test.ts › the shop's guides use plain words and cite what exists`
- **Depends on:** J1, A1, P1, E1, G1
- **One-way door:** none
- **Model:** sonnet

## Sprint summary
- **Synced with merge-target:** up to date (`main` has no commits the plan branch lacks)
- **Slices shipped:** J1, A1, P1, E1, G1 (wave 1, PR #106, 5b5c0c9) · C1, C2, X1 (wave 2, PR #109, e0bfb7a)
- **Queue entries:** resolved 21, deferred 2:
  - someday: `security-md.test.ts` pins SECURITY.md's `##` headings, and its older evidence tables can't be read by the docs check (X1);
  - before hosting: the docs' VPN firewall command and the `scram-sha-256` local Postgres recipe are untested end to end (X1).
- **Slice log:**
  - `J1: top · medium · test-first yes · runtime the assembled package's real psql/pg_restore on a real cluster · 2 NOTEs · time lost: one BLOCKED (engine.pg.test.ts r1Accepts, granted)`
  - `A1: top · medium · test-first yes · runtime installed-start.pg on Postgres, the Status sentence at 1280 and 375 · 1 NOTE · time lost: two BLOCKEDs (the docs test's rule list, installed-mode.md, granted)`
  - `P1: top · medium · test-first yes · runtime the wave check through Caddy (403/404 from another computer, 201 from this one) · 2 NOTEs · time lost none`
  - `E1: top · medium · test-first yes · runtime real Caddy 2.11.9 (308, headers, offline page) · 1 NOTE · time lost none; its test Caddy listened on 0.0.0.0 for about a minute (no firewall rule; later waves bind 127.0.0.1)`
  - `G1: top · medium · test-first yes · runtime the wave check's log scan (0 matches) · 1 NOTE · time lost none`
  - `C1: top · high · test-first yes (each check broken on purpose on CI, all red) · runtime 3 CI rounds on a real install, the browser step included · 2 NOTEs · time lost: a time-limit hand-back, a mistaken amend undone without force`
  - `C2: top · medium · test-first partly — the CI-side red was cancelled; 11 local red checks bit · runtime CI round 1 (8 cuts, the log scan, the key lock) and a green final round · 3 NOTEs · time lost: a time-limit hand-back`
  - `X1: sonnet · medium · test-first yes · runtime n/a (docs) · 3 NOTEs · time lost: 10 min of backslash damage, fixed`
  - `Wave 1 fix: top · medium · test-first yes (5 findings, the P1 × G1 test clash, the MFA test's trust server) · runtime real Caddy (no UDP, no Via/Alt-Svc), the restore screen, the api · stalls: 3 CI rounds on PR #106: test time limits and a Windows EPERM cleanup, then a real bug (a refused start deadlocking in Node's process.exit, found with gdb in a Linux container, fixed in f3a21b8)`
  - `Wave 2 fix: sonnet · high · test-first n/a (installer/README.md) · runtime n/a · 0 NOTEs · time lost none`
- **Agent context at hand-back:** about 2.99 M tokens: each agent's final context size as reported (`subagent_tokens`), not tokens billed. That is the sprint-planner, 8 slices and 2 wave fixes; for a resumed agent, its largest report.
