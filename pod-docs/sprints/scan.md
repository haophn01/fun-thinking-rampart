# Sprint: scan — uploads checked by the PC's antivirus (AMSI), re-checks, the Status tile, refused uploads, the upload tracker

_From plan: pod-docs/plans/installer-ux.md · Slug: scan · Status: done · Generated: 2026-12-12_

Built on the plan's Key decisions ("support, never replace"): Rampart only asks the PC's antivirus through AMSI; it never starts, stops, configures or excludes anything in any antivirus, has no engine of its own, keeps no copy of a refused file and has no "release".

**This machine:** the human's PC runs Norton. Never scan EICAR here, never run the real-AMSI tests here (they run only with `CI=true` on Windows), never write the EICAR string to a file. The antivirus probe only reads and may be run here. Never touch `C:\Program Files\Rampart`, `C:\ProgramData\Rampart`, the Docker projects `rampart-install` and `rampart-demo`, ports 3800–3809, 3460, 5460, 5432, 11434, `apps/api/data/` or `D:\Rampart-demo`. No installs, services, tasks, firewall rules or `netsh` writes; never run a built Setup.exe. Leftovers go to `D:\Delete`, never deleted. Port base 3600: status-board row *i* (1–12) uses 3600+10*i* and 3601+10*i*; check `known-issues/windows-excluded-port-ranges.md` first. Browser checks use agent-browser. Postgres-backed tests run on a scratch Postgres (smoke recipe) or in CI.

**No `L1`:** the plan keeps Look C · Inspection exactly as it is, and the tokens, fonts and controls exist in `apps/web/src/look/`. UI slices use only those tokens and the `--rp-dur-*` / `--rp-ease-*` motion tokens (direction B: 120 / 200 / 220 ms, reduced motion 0 ms).

<!-- autopilot-run: started=2026-12-13T00:34:13Z sprints=1 waves=3 -->

## Status board

| Wave | Slice | Title | Branch | PR | Status | Confidence | Depends on |
|------|-------|-------|--------|----|--------|------------|------------|
| 1 | C1 | Contract: scan views, words, errors, audit, settings, route stubs | scan-C1 | merged | done | high | — |
| 1 | S1 | Scanner: AMSI through koffi, the fake, one at a time, the seams | scan-S1 | merged | done | medium | — |
| 1 | D1 | Store: migration 0005, scan records and refused uploads | scan-D1 | merged | done | medium | — |
| 1 | P1 | Antivirus probe: registered antivirus and Windows Security's sample setting, read-only | scan-P1 | merged | done | medium | — |
| 2 | U1 | Upload path: scan, refuse, mark, block downloads | scan-U1 | merged | done | medium | C1, S1, D1 |
| 2 | V1 | Virus-check setting, refused uploads and blocked files api | scan-V1 | merged | done | medium | C1, D1 |
| 2 | R1 | Re-check: "Check all files now" and the monthly night pass | scan-R1 | merged | done | medium | C1, S1, D1 |
| 2 | A1 | Status: the antivirus and stored-files checks | scan-A1 | merged | done | medium | C1, S1, D1, P1 |
| 3 | W1 | Upload tracker on FileField, and the version marks | scan-W1 | https://github.com/haophn01/fun-thinking-rampart/pull/132 | merged | done | U1 |
| 3 | W2 | Status page: the warning line and "Check all files now" | scan-W2-status | https://github.com/haophn01/fun-thinking-rampart/pull/132 | merged | done | A1, R1 |
| 3 | W3 | Settings › Virus check and the refused uploads screen | scan-W3 | https://github.com/haophn01/fun-thinking-rampart/pull/132 | merged | done | V1 |
| 3 | X1 | Docs: user guide, install guide, SECURITY.md, feature details | scan-X1 | https://github.com/haophn01/fun-thinking-rampart/pull/132 | merged | done | U1, V1, R1, A1 |

## Shared contract

**Ground rules.** Every write runs in one `writeTx` with its audit event, through `recordAudit`; a refusal that keeps its audit event returns an outcome from the `writeTx` and throws after the commit. No `writeTx` is held while the scanner runs. A new audit action gets a label in `apps/web/src/pages/settings/auditLabels.ts`. A multi-row read whose order reaches a response ends its `ORDER BY` with the primary key. Screen words outside "Details for your IT helper" hold no `PLAIN_WORDS_BANNED` word. The upload limit stays 25 MiB. Test temp folders use `suiteTempDir()`.

**One dependency (S1 only):** `koffi` (MIT), exact-pinned in `apps/api/package.json`, the plan's Key decision overriding the frozen-lockfile convention for this one package. If it runs an install script, add it to `pnpm-workspace.yaml`'s allowed builds. If it can't pass the supply-chain gates (`scripts/audit-gate.ts`, `minimumReleaseAge`) or can't load from the assembled app folder, S1 builds the plan's fallback instead (a long-lived `powershell.exe`, by absolute path with the probe's environment rules, calling the same AMSI functions over stdin/stdout) behind the same `Scanner`, and says so in the PR.

**The scanner** (S1, `apps/api/src/uploads/scan.ts`):
```ts
type ScanResult = { kind: 'clean' } | { kind: 'threat'; threat: string } | { kind: 'unavailable'; reason: string };
interface Scanner { scan(bytes: Uint8Array, contentName: string): Promise<ScanResult> }
const SCAN_TIMEOUT_MS = 30_000;
```
- **AMSI:** `AmsiInitialize("Rampart")` once, `AmsiScanBuffer` on the bytes in memory with content name `Rampart upload: <file name>`, no session, called through koffi's async form (off the main thread). `AMSI_RESULT` 0–1 → clean; 16384–20479 → threat `"Blocked by your antivirus's policy"`; ≥ 32768 → threat `"Malware found"`. AMSI gives no threat name, so the name is never invented. A failing HRESULT → unavailable, reason holding it in hex (`0x80070015`).
- **Lazy:** koffi and `amsi.dll` load on the first scan (a dynamic `import('koffi')`), never at import; only `uploads/amsi.ts` imports koffi. Not Windows → unavailable `"not Windows"`, nothing loaded. A failed load or `AmsiInitialize` → unavailable, retried by a scan at least 60 s later.
- **One at a time:** scans queue in arrival order. The 30 s limit counts from a scan's start; past it the scan answers unavailable `"the antivirus took longer than 30 s"`. While that native call hasn't returned, every scan answers unavailable `"the antivirus is still busy with an earlier file"` at once; when it returns, scanning resumes.
- **EICAR:** never committed. `apps/api/src/uploads/testing/eicar.ts` builds it at run time from pieces. The fake (`uploads/testing/fake-scanner.ts`) answers threat `"EICAR test file"` for bytes that start with it, clean otherwise, and takes a set answer (`next(result)`, `always(result)`) and a hang; it records `calls`.

**The antivirus facts** (P1 builds them; S1 declares the same interface in `scan.ts`, so A1's wiring type-checks):
```ts
interface AntivirusFacts {
  products: { name: string; on: boolean | null }[];  // root/SecurityCenter2 AntiVirusProduct
  productsError: string | null;                       // e.g. no SecurityCenter2 (Windows Server)
  defender: { active: boolean | null; sampleConsent: 0 | 1 | 2 | 3 | null; error: string | null };
  checkedAt: string;                                  // ISO
}
interface AntivirusInfo { get(): Promise<AntivirusFacts> }    // never rejects
```
- `on` is `((productState >> 12) & 0xf) === 1`, `false` for 0, else null. `defender.active` is true when `AMRunningMode` is `Normal` and real-time protection is on. `sampleConsent` is Windows Security's `SubmitSamplesConsent`.
- `antivirusName(facts)`: the names of products that are on, joined `", "`. If none is on but some are listed, all their names; else `"Windows Security"` when Defender is active; else null.
- `noneOn(facts)`: true only when the products were read, none is on, and Defender is read as not active.
- The probe only reads: one fixed PowerShell script (`Get-CimInstance`, `Get-MpComputerStatus`, `Get-MpPreference`, modules imported from `$PSHOME` by path, no auto-loading), run by `runProbeCommand` with the probe's environment rules, 10 s per part. Each part that can't be read names why in its error field; nothing is ever written to any antivirus.

**The seams** (S1): `ApiDeps.scanner: Scanner` and `ApiDeps.antivirus: AntivirusInfo`. `buildApp({ scanner?, antivirus? })` defaults to `createScanner()` and, until A1, a stub with no products and every error `"not read"`; A1 makes the default P1's `createAntivirusInfo()`. `createHarness({ scanner?, antivirus? })` defaults to the fake (clean) and the stub; `h.scanner` is the fake, `h.antivirus.set(facts)` sets what the stub answers.

**The store** (D1, migration `0005_virus_check`, Postgres only, app role SELECT, INSERT and UPDATE, never DELETE):
- `file_scan`: `sha256` text PK (64 lower hex), `state` in `SCAN_STATES = ['clean', 'not_checked', 'threat']`, `antivirus` text null, `threat` text (non-empty when `threat`, null otherwise), `checked_at` text. No row reads `not_checked`.
- `refused_upload`: `id` uuid PK, `file_name`, `sha256` (hex), `size` ≥ 1, `threat` non-empty, `antivirus` null, `place` in `('evidence', 'policy')`, `item_id`, `uploaded_by` FK user, `uploaded_at`, `reviewed_by` FK user null and `reviewed_at` null (both or neither). No file bytes, ever.
- `uploads/scan-store.ts` is the only writer. `recordScan(tx, { sha256, state, antivirus, threat, at })` → the state before (or null). `not_checked` never replaces `clean` or `threat`; `clean` and `threat` replace anything. `scanStates(db, sha256s)` → a Map. `threatFiles(db)` → each `threat` row with its uses. `insertRefused`, `listRefused(db)` (newest first: `uploaded_at desc, id`), `markReviewed(tx, id, by, at)` → the row, `'already'` or null. `storedFiles(db)` → each distinct stored file `{ sha256, storageKey, sealed, uses: { place, itemId, itemTitle, version, fileName }[] }`; CUI references hold no file and are left out.

**The upload path** (U1, for `POST /api/evidence/:id/versions` and `POST /api/policies/:id/versions`, CUI evidence files included, scanned as plaintext before sealing):
1. `readUpload` as today: every existing refusal happens before any scan.
2. `scanner.scan(bytes, fileName)`. A `clean` answer while `noneOn(await antivirus.get())` counts as unavailable `"Windows reports no antivirus turned on"`.
3. **Threat:** one `writeTx` inserts the `refused_upload` row and records `upload.threat_refused` (entity `refused_upload`; after: fileName, sha256, size, threat, antivirus, place, itemId). Then 422 `upload_threat_found`, details `{ threat, sha256 }`. Nothing is stored.
4. **Unavailable with `virusCheck.refuseUnavailable` on:** `upload.unchecked_refused` (entity the item; after: fileName, sha256, reason). Then 409 `upload_not_checked`. Nothing is stored.
5. **Otherwise:** the repository stores the version as today and, in the same `writeTx`, calls `recordScan` (`clean` or `not_checked`, the antivirus from `antivirusName`). The `*.version_added` event's after gains `virusCheck: { state, antivirus, reason? }`. A repeat of the latest bytes (200) is scanned and recorded too.
- **Views:** `fileVersionSchema` gains `scan: { state, antivirus, threat, checkedAt }`, defaulting to `not_checked` with nulls, read from `file_scan` by sha256.
- **Downloads:** a version whose sha256 is `threat` answers 409 `file_threat_blocked` before any byte is read. Other states download as today. An SSP export never embeds a `threat` diagram.

**The re-check** (R1, `apps/api/src/ops/recheck.ts`): `createRecheck({ db, store, keys, scanner, antivirus, installed, now, hourOf, log })` → `{ start, stop, round, runNow(by) , state() }`.
- **A pass** scans each of `storedFiles` once, reading sealed bytes through `getSealed`. It writes each answer with `recordScan`: newly `threat` → `file.threat_found` (entity `stored_file`, id the sha256, after: threat, antivirus, uses); `threat` → `clean` → `file.threat_cleared`. `unavailable` changes nothing and counts as `notChecked`. A missing or changed file counts as `missing`, logged by sha256. It deletes nothing and writes no file.
- **At the end** `writeOpsSetting(…, 'fileCheck', { lastPass: { startedAt, finishedAt, checked, clean, threats, notChecked, missing, by } }, 'ops.files_checked', …)`; `by` is null for the night pass.
- One pass at a time: `runNow` while one runs starts nothing.
- **Night pass:** only installed, rounds every 10 min on `unref`'d timers. A pass starts when the local hour is 1–4 and the last pass started at least 30 days ago, or none ever ran.
- **Routes** (admin, `RECHECK_ROUTE_MATRIX`): `POST /api/ops/files/check` → 202 `fileCheckStateSchema = { running, lastPass | null }`; `GET /api/ops/files/check` → 200, same shape.

**The setting and the review api** (V1, admin, `VIRUS_CHECK_ROUTE_MATRIX`):
- `GET /api/ops/virus-check` → `{ refuseUnavailable, changedAt }`. `PUT` takes the strict `{ refuseUnavailable: boolean }`, through `writeOpsSetting(…, 'virusCheck', …, 'ops.virus_check_changed', …)`. A PUT that changes nothing writes no event. Stored value: `{ refuseUnavailable, changedAt, changedBy }`; no row or an unreadable one is off (the plan's `scan_refuse_unavailable`).
- `GET /api/ops/refused-uploads` → `{ uploads: RefusedUpload[] }` = `{ id, fileName, sha256, size, threat, antivirus, place, itemId, itemTitle, uploadedBy: { id, displayName }, uploadedAt, reviewedAt, reviewedBy }`, newest first.
- `POST /api/ops/refused-uploads/:id/reviewed` → `{ upload }` and `upload.refusal_reviewed`. A second call answers 200 unchanged, with no event; an unknown id is 404.
- `GET /api/ops/blocked-files` → `{ files: { sha256, threat, antivirus, checkedAt, uses }[] }`.

**Status** (A1): `STATUS_CHECKS` becomes `running, backup, backup-test, recovery-sheet, stored-files, antivirus, network, disk-encrypted, updates`. `statusCheckSchema` gains `warning: string | null` (default null), shown under the line. Both new checks run in every mode; the antivirus one uses the probe cache rules (5 min, `fresh` every 10 s).
- **`antivirus`:**
  - not Windows → — "Not checked: uploads are checked only on Windows".
  - a status scan of a harmless buffer answers, and `noneOn` is false → GO "Uploads are checked by <name>", or "Uploads are checked by this computer's antivirus" when there is no name.
  - unavailable, or `noneOn` → NO GO "No antivirus is checking uploads", todo "Turn on your antivirus" with steps `antivirus-on`.
  - `warning` = `ANTIVIRUS_SAMPLE_WARNING` when `defender.active` and `sampleConsent === 3`.
  - details name each product and state and each read error.
- **`stored-files`:**
  - any `threat` row → NO GO "N stored files were found with a threat and can't be downloaded", todo link `/settings/virus-check` "Review them".
  - none and a `lastPass` → GO "No stored file has a threat (checked <ago>)".
  - no pass ever → — "Stored files haven't been re-checked yet".

**Contract module** (C1, `apps/api/src/contract/virus-check.ts`, exported from `index.ts`):
- The schemas above, and the URLs.
- `SCAN_STAMPS = { clean: 'SCANNED · CLEAN', threat: 'REFUSED · THREAT FOUND', not_checked: 'NOT CHECKED', blocked: 'BLOCKED · THREAT FOUND' }`.
- `UPLOAD_STEPS = ['Upload', 'Virus check', 'Saved']`.
- Words:
  - `THREAT_REFUSED_TEXT(name)`: "Your antivirus found a threat in <name>, so Rampart didn't save it. The Audit log records it."
  - `NOT_CHECKED_TEXT`: "Saved, but no antivirus on this computer answered, so it wasn't checked for viruses."
  - `UNCHECKED_REFUSED_TEXT`: "No antivirus on this computer answered, and an admin chose to refuse files that can't be checked, so Rampart didn't save it."
  - `BLOCKED_TEXT`: "Your antivirus later found a threat in this file, so nobody can download it. An admin can see it under Settings › Virus check."
  - `REFUSED_NEXT_STEPS`: Rampart kept no copy; open Windows Security › Virus & threat protection › Protection history, or your own antivirus's history (Norton: Security History); your antivirus decides what happens to the file.
  - `ANTIVIRUS_SAMPLE_WARNING`: "Windows Security is set to send every sample file to Microsoft. If you keep CUI on this computer, set it to send none automatically."
- Errors (`contract/error.ts`): `upload_threat_found` 422, `upload_not_checked` 409, `file_threat_blocked` 409.
- Audit: the actions `upload.threat_refused`, `upload.unchecked_refused`, `upload.refusal_reviewed`, `file.threat_found`, `file.threat_cleared`, `ops.virus_check_changed` and `ops.files_checked`, and the entity types `refused_upload` and `stored_file`.
- Ops settings: `opsSettingSchemas.virusCheck` and `fileCheck`.
- Route stubs: C1 adds empty `registerVirusCheckRoutes` / `registerRecheckRoutes` (`ops/virus-check-routes.ts`, `ops/recheck-routes.ts`) and empty matrices (`ops/virus-check-matrix.ts`, `ops/recheck-matrix.ts`), called from `ops/routes.ts` and spread into `ROUTE_MATRIX`. V1 and R1 then fill only their own files.

**The tracker** (W1): while the request is out, Upload is on and the status line reads "Uploading, then checking with your antivirus…" (`aria-live="polite"`). On the answer the steps fill in order, 200 ms apart (`--rp-dur-*`):
- **saved:** all three Ink, stamp `SCANNED · CLEAN`, "Checked by <antivirus> just now".
- **not checked:** Upload and Saved Ink, Virus check dashed Graphite, stamp `NOT CHECKED`, `NOT_CHECKED_TEXT`.
- **threat:** Upload Ink, Virus check Red, Saved empty, Red stamp `REFUSED · THREAT FOUND`, `THREAT_REFUSED_TEXT`.
- **refused, unchecked:** Virus check Red, `UNCHECKED_REFUSED_TEXT`.
- **any other error:** today's message.
- Reduced motion fills at once.

### Undo commands
- **D1:** on each database that ran 0005, as its owner, after the revert:
  ```sql
  DROP TABLE refused_upload;
  DROP TABLE file_scan;
  DELETE FROM drizzle.__drizzle_migrations WHERE id = (SELECT max(id) FROM drizzle.__drizzle_migrations);
  DELETE FROM ops_settings WHERE key IN ('virusCheck', 'fileCheck');
  ```
  Audit events stay (the chain keeps them).

## Per-slice detail

### C1: Contract: scan views, words, errors, audit, settings, route stubs
- **Scope:** the **Contract module**, the two ops settings, the audit labels and the empty route stubs. It adds no route, no table and no screen, and it leaves `STATUS_CHECKS` alone (that is A1's).
- **Files owned:** `apps/api/src/contract/virus-check.ts` (new), `apps/api/src/contract/virus-check.test.ts` (new), `apps/api/src/contract/index.ts`, `apps/api/src/contract/ops.ts`, `apps/api/src/contract/ops.test.ts`, `apps/api/src/contract/audit.ts`, `apps/api/src/contract/error.ts`, `apps/api/src/contract/contract.test.ts`, `apps/api/src/contract/schemas.test.ts`, `apps/api/src/ops/virus-check-routes.ts` (new), `apps/api/src/ops/virus-check-matrix.ts` (new), `apps/api/src/ops/recheck-routes.ts` (new), `apps/api/src/ops/recheck-matrix.ts` (new), `apps/api/src/ops/routes.ts`, `apps/api/src/security/route-matrix.ts`, `apps/web/src/pages/settings/auditLabels.ts`, `apps/web/src/pages/settings/AuditLog.test.tsx`
- **Success criteria:**
  - `[test]` the scan view, refused upload, blocked file, setting and file-check shapes parse; a `threat` view without a threat, a size of 0, a sha256 of 63 characters or upper case, and an unknown place are refused — apps/api/src/contract/virus-check.test.ts › the virus check shapes
  - `[test]` the setting request refuses `{}`, an extra key and a non-boolean; no stored row reads as off — apps/api/src/contract/virus-check.test.ts › the virus check setting
  - `[test]` every word constant and stamp holds no banned word, and the steps are exactly Upload, Virus check, Saved — apps/api/src/contract/virus-check.test.ts › the virus check words are plain
  - `[test]` `virusCheck` and `fileCheck` parse a stored value and refuse a missing `changedBy` — apps/api/src/contract/ops.test.ts › the virus check settings are ops settings
  - `[test]` the three error codes have their statuses — apps/api/src/contract/contract.test.ts › the virus check error codes
  - `[test]` the seven actions and two entity types are in the lists — apps/api/src/contract/schemas.test.ts › the virus check audit actions
  - `[test]` each of the seven actions has a label — apps/web/src/pages/settings/AuditLog.test.tsx › every virus check action has a label
- **Depends on:** —
- **One-way door:** none
- **Model:** top

### S1: Scanner: AMSI through koffi, the fake, one at a time, the seams
- **Scope:** **The scanner**, the fake and the EICAR builder, the `koffi` dependency (or its fallback), **The seams**, and the app folder carrying koffi's Windows x64 build only. It does not touch the upload routes.
- **Files owned:** `apps/api/package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `apps/api/src/uploads/scan.ts` (new), `apps/api/src/uploads/scan.test.ts` (new), `apps/api/src/uploads/amsi.ts` (new), `apps/api/src/uploads/amsi.test.ts` (new), `apps/api/src/uploads/testing/fake-scanner.ts` (new), `apps/api/src/uploads/testing/eicar.ts` (new), `apps/api/src/app.ts`, `apps/api/src/routes/index.ts`, `apps/api/src/testing/harness.ts`, `installer/assemble.ts`, `tests/repo/installer-assemble.test.ts`, `tests/repo/no-eicar.test.ts` (new), `tests/repo/supply-chain.test.ts` and `CONTRIBUTING.md` (added by the orchestrator: the `allowBuilds` pin and its list gain `koffi: false`)
- **Success criteria:**
  - `[test]` with an injected binding, AMSI results 0 and 1 are clean, 16384 and 20479 are the policy threat, and 32768 is "Malware found"; a failing HRESULT is unavailable naming it in hex — apps/api/src/uploads/scan.test.ts › AMSI answers become scan results
  - `[test]` two scans at once run one after the other, in arrival order — apps/api/src/uploads/scan.test.ts › one scan at a time
  - `[test]` a hung call answers unavailable at the limit; scans meanwhile answer "still busy" at once; scanning resumes when it returns — apps/api/src/uploads/scan.test.ts › the time limit
  - `[test]` a failed load is unavailable, not retried at 59 s and retried at 60 s; off Windows nothing loads; importing `scan.ts` loads no koffi, and only `amsi.ts` imports it — apps/api/src/uploads/scan.test.ts › loading the binding
  - `[test]` the fake answers threat for EICAR bytes, clean for EICAR inside other bytes, and a set answer — apps/api/src/uploads/scan.test.ts › the fake scanner
  - `[test]` on Windows CI only, the real AMSI answers threat for EICAR built at run time and clean for a plain buffer; EICAR inside a PDF and a zip is logged as whatever it answers — apps/api/src/uploads/amsi.test.ts › the real antivirus answers through AMSI
  - `[test]` no tracked file holds the EICAR string — tests/repo/no-eicar.test.ts › EICAR is never committed
  - `[test]` the app folder holds koffi's `win32_x64` build and no other platform's, and `server.js` reaches koffi only by a dynamic import — tests/repo/installer-assemble.test.ts › the folder carries the AMSI binding for Windows only
  - `[test]` `createHarness()` scans with the fake, and `h.antivirus.set` changes what the stub answers — apps/api/src/uploads/scan.test.ts › the harness seams
- **Depends on:** —
- **One-way door:** none
- **Model:** top

### D1: Store: migration 0005, scan records and refused uploads
- **Scope:** **The store**: the schema, a drizzle-kit migration, the grants, the Postgres-only lists the parity, role, lease and migration-tool tests keep, and `uploads/scan-store.ts`. It adds no route.
- **Files owned:** `apps/api/db/pg/schema.ts`, `apps/api/db/pg/migrations/0005_virus_check.sql` (new), `apps/api/db/pg/migrations/meta/0005_snapshot.json` (new), `apps/api/db/pg/migrations/meta/_journal.json`, `apps/api/db/pg/migrate.pg.test.ts`, `apps/api/db/pg/schema.test.ts`, `apps/api/db/pg/parity.pg.test.ts`, `apps/api/db/pg/roles.ts`, `apps/api/db/pg/roles.test.ts`, `apps/api/db/pg/testing/shape.ts`, `apps/api/db/sqlite-to-postgres/tables.ts`, `apps/api/db/sqlite-to-postgres/migrate.pg.test.ts`, `apps/api/src/testing/pg/databases.pg.test.ts`, `apps/api/src/db/tables.ts`, `apps/api/src/uploads/scan-store.ts` (new), `apps/api/src/uploads/scan-store.test.ts` (new), `apps/api/db/pg/constraints.pg.test.ts` (added by the orchestrator: its Postgres-only table list gains the two new tables)
- **Success criteria:**
  - `[test]` after 0005 both tables exist; a `threat` row without a threat, a clean row with one, an upper-case sha256, a size of 0, `reviewed_at` without `reviewed_by` and an unknown place are refused — apps/api/db/pg/migrate.pg.test.ts › 0005 adds the virus check store
  - `[test]` the app role has exactly SELECT, INSERT and UPDATE on both, and no DELETE — apps/api/db/pg/roles.test.ts › the virus check tables are granted no delete
  - `[test]` both tables are Postgres-only and the migration tool leaves them alone — apps/api/db/pg/parity.pg.test.ts › the tables only in postgres
  - `[test]` `not_checked` never replaces clean or threat; clean and threat replace anything; each write returns the state before — apps/api/src/uploads/scan-store.test.ts › a scan record keeps the antivirus's last real answer
  - `[test]` `markReviewed` marks once, answers `'already'` the second time and null for an unknown id; `listRefused` is newest first, then by id — apps/api/src/uploads/scan-store.test.ts › refused uploads
  - `[test]` `storedFiles` lists each sha256 once with every use, sealed CUI files marked sealed, references left out; `threatFiles` lists only threat rows — apps/api/src/uploads/scan-store.test.ts › the stored files and the threats
- **Depends on:** —
- **One-way door:** Every database this runs on gets two new tables (the scan records and the refused uploads list). Undo: revert the slice's merge commit, then run the D1 commands under "Undo commands" on each database that ran it.
- **Model:** top

### P1: Antivirus probe: registered antivirus and Windows Security's sample setting, read-only
- **Scope:** `createAntivirusInfo({ platform, run?, now, cacheMs = 600_000, partTimeoutMs = 10_000 })`, `antivirusName` and `noneOn` as in **The antivirus facts**, with the probe's shared parts factored out of `probes.ts` where needed (its behaviour unchanged). It is not wired into the app (A1 does that).
- **Files owned:** `apps/api/src/ops/antivirus-probe.ts` (new), `apps/api/src/ops/antivirus-probe.test.ts` (new), `apps/api/src/ops/probes.ts`, `apps/api/src/ops/probes.test.ts`
- **Success criteria:**
  - `[test]` products with productState 397568 read on, 393472 off and 0x2000 unknown; no SecurityCenter2 fills `productsError`; Defender's running mode, real-time state and consent 0–3 parse; an answer that isn't JSON or has the wrong shape names why — apps/api/src/ops/antivirus-probe.test.ts › what the probe reads
  - `[test]` `antivirusName` gives the on products' names, else every listed name, else "Windows Security" while Defender is active, else null; `noneOn` is true only when everything was read and nothing is on — apps/api/src/ops/antivirus-probe.test.ts › naming the antivirus
  - `[test]` the script uses only the allowed read commands, and the module holds no Set-, Add-, Remove-, New-, Start-, Stop-, Enable-, Disable- or Update- command — apps/api/src/ops/antivirus-probe.test.ts › the probe only reads
  - `[test]` within 10 min one run serves every call, calls during a run share it, a part past its limit names the limit, `get` never rejects, and off Windows nothing runs — apps/api/src/ops/antivirus-probe.test.ts › the probe's cache and limits
  - `[test]` on Windows CI the real probe answers its shape, every field read or its error named — apps/api/src/ops/antivirus-probe.test.ts › the real probe on Windows
  - `[test]` the network and disk checks answer exactly as before (expectations unchanged) — apps/api/src/ops/probes.test.ts › probe answers map to GO, NO GO or —
- **Depends on:** —
- **One-way door:** none
- **Model:** top

### U1: Upload path: scan, refuse, mark, block downloads
- **Scope:** **The upload path** for both upload routes, the scan views on versions, blocked downloads and the export's diagrams. Folded in from the queue (reviewer, 2026-11-27): `file-check.ts` refuses text that starts with `<` and a tag name, as `detectFileType` does.
- **Files owned:** `apps/api/src/uploads/checked-upload.ts` (new), `apps/api/src/uploads/checked-upload.test.ts` (new), `apps/api/src/uploads/blocked-download.test.ts` (new), `apps/api/src/uploads/file-check.ts`, `apps/api/src/uploads/file-check.test.ts`, `apps/api/src/contract/files.ts`, `apps/api/src/evidence/routes.ts`, `apps/api/src/evidence/repository.ts`, `apps/api/src/policies/routes.ts`, `apps/api/src/policies/repository.ts`, `apps/api/src/ssp-data/diagrams/embeddable.ts`, `apps/web/src/pages/evidence/list.test.tsx`, `apps/web/src/pages/evidence/upload.test.tsx`, `apps/web/src/pages/evidence/cui-upload.test.tsx`, `apps/web/src/pages/policies/list.test.tsx`, `apps/web/src/api/client.test.ts` (the web tests only where typecheck needs `scan`), plus (added by the orchestrator after U1's BLOCKED, fixture and expectation changes only unless named) `apps/web/src/pages/ssp/tabs/environment.test.tsx`, `apps/api/src/contract/schemas.test.ts`, `apps/api/src/evidence/versions.test.ts`, `apps/api/src/evidence/cui-files.test.ts`, `apps/api/src/uploads/scan-store.ts` (point SCAN_STATES/REFUSED_PLACES at the contract enums), `tests/repo/installer-folder.test.ts` (koffi loads from the assembled folder)
- **Success criteria:**
  - `[test]` a fake threat on the evidence, policy and CUI evidence routes answers 422 `upload_threat_found`; no version row and no stored object exist; one refused row and one `upload.threat_refused` hold the name, sha256, size and threat; Verify is ok — apps/api/src/uploads/checked-upload.test.ts › a threat is refused on every upload route
  - `[test]` clean stores the version with scan clean and the antivirus's name, and `*.version_added` carries `virusCheck`; repeating the latest bytes scans and records again — apps/api/src/uploads/checked-upload.test.ts › a clean upload is saved with its scan record
  - `[test]` unavailable stores as `not_checked` with the setting off; with it on, the answer is 409 `upload_not_checked`, nothing is stored, and `upload.unchecked_refused` is recorded — apps/api/src/uploads/checked-upload.test.ts › no answer is saved as not checked, or refused by the setting
  - `[test]` a clean answer while the facts say no antivirus is on is saved as `not_checked` — apps/api/src/uploads/checked-upload.test.ts › a clean answer with no antivirus on isn't trusted
  - `[test]` a renamed program, an empty file and a missing CSRF token never reach the scanner — apps/api/src/uploads/checked-upload.test.ts › the old checks come first
  - `[test]` while the scanner hangs, `PATCH /api/assessment/requirements/<id>` answers within 2 s — apps/api/src/uploads/checked-upload.test.ts › a scan holds no write lock
  - `[test]` a version with no record lists as `not_checked` — apps/api/src/uploads/checked-upload.test.ts › versions show their scan
  - `[test]` a `threat` version's download is 409 `file_threat_blocked`, while its other versions and `not_checked` files download — apps/api/src/uploads/blocked-download.test.ts › a file found with a threat can't be downloaded
  - `[test]` a `threat` diagram is left out of the SSP export's images — apps/api/src/uploads/blocked-download.test.ts › the export never embeds a blocked diagram
  - `[test]` a `.txt` starting `<body><script>` is refused `file_refused` — apps/api/src/uploads/file-check.test.ts › text starting with any tag is refused
- **Depends on:** C1, S1, D1
- **One-way door:** none
- **Model:** top

### V1: Virus-check setting, refused uploads and blocked files api
- **Scope:** the routes in **The setting and the review api**, in C1's `ops/virus-check-routes.ts` and `ops/virus-check-matrix.ts` only.
- **Files owned:** `apps/api/src/ops/virus-check-routes.ts`, `apps/api/src/ops/virus-check-matrix.ts`, `apps/api/src/ops/virus-check.ts` (new), `apps/api/src/ops/virus-check.test.ts` (new)
- **Success criteria:**
  - `[test]` an admin reads and turns the setting on with one `ops.virus_check_changed`, and a repeat writes none; a contributor gets 403 on all five routes; a bad body is 400 — apps/api/src/ops/virus-check.test.ts › the setting is an admin's
  - `[test]` the list is newest first with the uploader's name and item title, and holds no bytes field — apps/api/src/ops/virus-check.test.ts › the refused uploads list
  - `[test]` marking reviewed records one `upload.refusal_reviewed`; a second answers 200 unchanged with no event; an unknown id is 404 — apps/api/src/ops/virus-check.test.ts › marking a refusal reviewed
  - `[test]` blocked files list each threat file with every evidence and policy use — apps/api/src/ops/virus-check.test.ts › the blocked files
- **Depends on:** C1, D1
- **One-way door:** none
- **Model:** top

### R1: Re-check: "Check all files now" and the monthly night pass
- **Scope:** **The re-check**: the pass, the night schedule and its two routes, in C1's `ops/recheck-routes.ts` and `ops/recheck-matrix.ts`. The schedule starts on `onReady` and stops on `onClose`, from inside `registerRecheckRoutes`.
- **Files owned:** `apps/api/src/ops/recheck.ts` (new), `apps/api/src/ops/recheck.test.ts` (new), `apps/api/src/ops/recheck-routes.ts`, `apps/api/src/ops/recheck-matrix.ts`
- **Success criteria:**
  - `[test]` a pass scans each stored file once (a sealed CUI file as its plaintext); a new threat records `file.threat_found` once, and a second pass adds none; threat then clean records `file.threat_cleared` — apps/api/src/ops/recheck.test.ts › a pass records what the antivirus says now
  - `[test]` unavailable and missing files change nothing and are counted; after the pass every row and stored object is still there — apps/api/src/ops/recheck.test.ts › a pass deletes nothing
  - `[test]` the pass ends with `fileCheck.lastPass` and one `ops.files_checked`, `by` the admin or null — apps/api/src/ops/recheck.test.ts › the pass is recorded
  - `[test]` POST answers 202 and starts a pass; a second POST during it starts none; GET reports running then the last pass; a contributor gets 403 — apps/api/src/ops/recheck.test.ts › check all files now
  - `[test]` installed at hour 2 with no pass, one runs; at hour 5 none; 30 days minus 1 ms after the last start none, at 30 days one; not installed, rounds never run — apps/api/src/ops/recheck.test.ts › the monthly night pass
  - `[test]` while a pass waits on a hung scan, an upload of another file still answers — apps/api/src/ops/recheck.test.ts › a pass holds no write lock
- **Depends on:** C1, S1, D1
- **One-way door:** none
- **Model:** top

### A1: Status: the antivirus and stored-files checks
- **Scope:** **Status**: the two checks, their order, `warning`, the `antivirus-on` steps' words, `/settings/virus-check` in `STATUS_LINKS`, and the app's default `antivirus` set to P1's real probe (passed to the status checks with the scanner). The installed CI run proves the tile as `NT SERVICE\Rampart` sees it (the plan's service-account risk).
- **Files owned:** `apps/api/src/contract/ops.ts`, `apps/api/src/contract/ops.test.ts`, `apps/api/src/ops/status.ts`, `apps/api/src/ops/status.test.ts`, `apps/api/src/ops/status-virus.test.ts` (new), `apps/api/src/ops/routes.ts`, `apps/api/src/app.ts`, `apps/web/src/pages/status/show-me-how.ts`, `apps/web/src/pages/status/status.test.tsx`, `apps/web/src/shell/backup-warning.test.tsx`, `e2e/look.spec.ts`, `tests/installed/wizard.spec.ts`, `apps/api/src/uploads/scan.test.ts` (the buildApp-default test only) and `.github/workflows/pod-ci.yml` (the package job's Windows Security step only) (added by the orchestrator after A1's BLOCKED; plus `tests/repo/ci-workflow.test.ts` if its package-job pin needs it)
- **Success criteria:**
  - `[test]` on Windows a status scan answering clean gives GO naming Norton 360, or the generic line with no name; unavailable or `noneOn` gives NO GO with "Turn on your antivirus"; off Windows it is — — apps/api/src/ops/status-virus.test.ts › the antivirus check
  - `[test]` the warning shows for active Defender with consent 3, and not for consent 0–2 or when Defender isn't active — apps/api/src/ops/status-virus.test.ts › the sample warning
  - `[test]` one threat file gives NO GO with the count and the Review link; none after a pass gives GO; never passed gives — — apps/api/src/ops/status-virus.test.ts › the stored-files check
  - `[test]` with stored-files and antivirus both NO GO, the answer is stored-files; within 5 min the probe and status scan run once, and `fresh` re-runs after 10 s — apps/api/src/ops/status-virus.test.ts › order and cache
  - `[test]` the `antivirus-on` steps exist and hold no banned word — apps/web/src/pages/status/status.test.tsx › every steps id has its words
  - `[test]` on the package job, after the wizard, the antivirus tile read by the Rampart service is GO (Windows Security answers AMSI), and the stored-files tile is — — tests/installed/wizard.spec.ts › the wizard runs in a browser with no certificate warning
- **Depends on:** C1, S1, D1, P1
- **One-way door:** none
- **Model:** top

### W1: Upload tracker on FileField, and the version marks
- **Scope:** `UploadTracker` in the look (the **tracker** rules, `UPLOAD_STEPS`, `InspectionStamp` for the stamps), shown by `FileField` through an optional `tracker` prop, used by Evidence and Policies. The versions show a `NOT CHECKED` mark, and a blocked version shows `BLOCKED · THREAT FOUND` with `BLOCKED_TEXT` instead of its Download link. It adds no api change and no new colour.
- **Files owned:** `apps/web/src/look/UploadTracker.tsx` (new), `apps/web/src/look/UploadTracker.module.css` (new), `apps/web/src/look/upload-tracker.test.tsx` (new), `apps/web/src/look/FileField.tsx`, `apps/web/src/look/FileField.module.css`, `apps/web/src/look/files.test.tsx`, `apps/web/src/look/index.ts`, `apps/web/src/look/Specimen.tsx`, `apps/web/src/look/motion-controls.test.ts`, `apps/web/src/pages/evidence/EvidenceItem.tsx`, `apps/web/src/pages/evidence/evidence.module.css`, `apps/web/src/pages/evidence/useEvidence.ts`, `apps/web/src/pages/evidence/virus-check.test.tsx` (new), `apps/web/src/pages/policies/PolicyItem.tsx`, `apps/web/src/pages/policies/policies.module.css`, `apps/web/src/pages/policies/usePolicies.ts`, `apps/web/src/pages/policies/virus-check.test.tsx` (new), `e2e/smoke.spec.ts`
- **Success criteria:**
  - `[test]` in flight, only Upload is on with the status line; a clean answer fills all three and stamps SCANNED · CLEAN naming the antivirus — apps/web/src/look/upload-tracker.test.tsx › a clean upload fills Upload, Virus check, Saved
  - `[test]` a threat leaves Saved empty, marks Virus check red and stamps REFUSED · THREAT FOUND; not checked stamps NOT CHECKED; unchecked-refused and other errors show their words — apps/web/src/look/upload-tracker.test.tsx › refusals and not checked
  - `[test]` the steps fill 200 ms apart and at once under reduced motion; no literal time is in the CSS — apps/web/src/look/upload-tracker.test.tsx › the fill follows the motion tokens
  - `[test]` an Evidence upload answered 422 shows the refusal and keeps the version list unchanged; a policy upload answered clean shows the stamp — apps/web/src/pages/evidence/virus-check.test.tsx › the evidence upload tracker
  - `[test]` a `not_checked` version shows NOT CHECKED, and a `threat` version shows BLOCKED with no Download link — apps/web/src/pages/policies/virus-check.test.tsx › versions show their virus check
  - `[manual]` the tracker and stamps match the draft's C tracker (`pod-docs/design-drafts/installer-ux-look.html`, row "Upload + virus check") in Look C tokens at 1280 px and 375 px — the production-path start on a scratch database: a clean upload (real AMSI, Norton answers), then a threat and a not-checked answer by routing the upload's response in agent-browser
- **Depends on:** U1
- **One-way door:** none
- **Model:** sonnet

### W2: Status page: the warning line and "Check all files now"
- **Scope:** a tile's `warning` under its line, in Red text on the Sheet; for admins, "Check all files now" under the stored-files tile, posting `POST /api/ops/files/check`, then "Checking…" until GET says done, then the last pass's counts in plain words. It adds no api change.
- **Files owned:** `apps/web/src/pages/status/StatusPage.tsx`, `apps/web/src/pages/status/status.module.css`, `apps/web/src/pages/status/file-check.test.tsx` (new)
- **Success criteria:**
  - `[test]` a check's warning shows under its line, and a null warning shows nothing — apps/web/src/pages/status/file-check.test.tsx › a tile shows its warning
  - `[test]` an admin sees the button, which posts once, shows Checking…, then the counts; a contributor sees no button; a failed post shows plain words — apps/web/src/pages/status/file-check.test.tsx › check all files now
  - `[manual]` the warning and button match the Look at 1280 px and 375 px — installed-mode recipe as an admin, the Status page
- **Depends on:** A1, R1
- **One-way door:** none
- **Model:** sonnet

### W3: Settings › Virus check and the refused uploads screen
- **Scope:** an admin section "Virus check" in Settings (the refuse switch with plain words, and a link to the screen), and the admin page `/settings/virus-check`: Refused uploads (name, fingerprint in mono, threat, who, when, `REFUSED_NEXT_STEPS`, "Mark reviewed" or "Reviewed by …"), then Blocked stored files with their uses. It adds no api change.
- **Files owned:** `apps/web/src/pages/settings/VirusCheckPanel.tsx` (new), `apps/web/src/pages/settings/VirusCheckPanel.module.css` (new), `apps/web/src/pages/settings/SettingsPage.tsx`, `apps/web/src/pages/virus-check/VirusCheckPage.tsx` (new), `apps/web/src/pages/virus-check/VirusCheckPage.module.css` (new), `apps/web/src/pages/virus-check/virus-check.test.tsx` (new), `apps/web/src/App.tsx`, plus (added by the orchestrator after W3's BLOCKED, fake-api fallback and section-order expectations only) `apps/web/src/pages/settings/AuditLog.test.tsx`, `apps/web/src/pages/settings/UsersPanel.test.tsx`, `apps/web/src/pages/settings/ai-drafts.test.tsx`
- **Success criteria:**
  - `[test]` an admin sees the section and turns refusing on (PUT sent); a contributor sees neither the section nor the page — apps/web/src/pages/virus-check/virus-check.test.tsx › who sees Virus check
  - `[test]` each refusal shows its name, fingerprint, threat, uploader, time and next steps; Mark reviewed posts and shows "Reviewed by" — apps/web/src/pages/virus-check/virus-check.test.tsx › reviewing refused uploads
  - `[test]` blocked files list each use, and empty lists say so plainly — apps/web/src/pages/virus-check/virus-check.test.tsx › blocked stored files
  - `[test]` the page's text outside "Details for your IT helper" holds no banned word — apps/web/src/pages/virus-check/virus-check.test.tsx › the virus check screens are in plain words
  - `[manual]` the section and page match the Look at 1280 px and 375 px — installed-mode recipe, a refused row inserted through the store
- **Depends on:** V1
- **One-way door:** none
- **Model:** sonnet

### X1: Docs: user guide, install guide, SECURITY.md, feature details
- **Scope:**
  - **`USER-GUIDE.md`:** Virus check: what the tracker and stamps mean, Not checked, refused uploads and where to look in your antivirus, blocked files, the refuse setting, "Check all files now", and the Status tiles. AMSI only under "Details for your IT helper".
  - **`docs/install-guide.md`:** Rampart uses the antivirus the PC already has and changes none of its settings; how to turn Windows Security back on; the sample-sending warning.
  - **`SECURITY.md`:** a `###` in the threat model. It says Rampart supports and never replaces the antivirus, that AMSI gives no threat name, and that AMSI's depth on large PDFs and zips is unknown, so the PC's real-time protection still covers stored files. It cites the tests.
  - **Feature details:** `virus-check.md` (new), plus `status-page.md`, `evidence.md` and `policies.md`.
  - **The brief:** the parts line, and a Smoke recipe line: never scan EICAR on the dev PC.
- **Files owned:** `USER-GUIDE.md`, `docs/install-guide.md`, `SECURITY.md`, `pod-docs/feature-details/virus-check.md` (new), `pod-docs/feature-details/status-page.md`, `pod-docs/feature-details/evidence.md`, `pod-docs/feature-details/policies.md`, `pod-docs/codebase-structure.md`, `tests/repo/docs-virus-check.test.ts` (new)
- **Success criteria:**
  - `[test]` every file and test name the three docs cite about the virus check exists — tests/repo/docs-virus-check.test.ts › the virus check docs cite only what exists
  - `[test]` the threat model names the antivirus as a component Rampart only asks, under a `###` heading, and the install guide says no antivirus setting is changed — tests/repo/docs-virus-check.test.ts › support, never replace
  - `[test]` the user guide's virus check section, outside "Details for your IT helper", holds no banned word — tests/repo/docs-virus-check.test.ts › the user guide's virus check section is in plain words
- **Depends on:** U1, V1, R1, A1
- **One-way door:** none
- **Model:** top
