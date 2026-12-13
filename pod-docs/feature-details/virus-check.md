# Virus check

## What it is

Every evidence or policy file uploaded is checked by the antivirus the PC already has (Windows Security, Norton or another registered one) before it is stored, and every stored file is checked again ("Check all files now" and a monthly night pass). Rampart only asks, through Windows' Antimalware Scan Interface (AMSI): it never starts, stops, configures or excludes anything in an antivirus, has no engine of its own, keeps no copy of a refused file and has no "release". A threat is refused and listed for an admin; no answer is stored as "not checked" unless an admin turned on refusing it; a stored file later found with a threat can't be downloaded. The Status page has a tile for the antivirus and one for the stored files.

The shop reads it in `USER-GUIDE.md` (Part 6, "Virus check"); `docs/install-guide.md` ("Your antivirus") and `SECURITY.md` ("The virus check: Rampart only asks the PC's antivirus") hold the install and threat-model sides. Plan installer-ux built it in sprint scan; the later sprints made its switch save instantly and gave it the stamp.

## How it works

```mermaid
flowchart LR
  Up[Upload] --> Chk[checked-upload.ts]
  Chk -->|bytes in memory| Scan[scan.ts + amsi.ts]
  Scan -->|AmsiScanBuffer| AV[PC's antivirus]
  Chk -->|clean or not checked| Store[(file_scan + version)]
  Chk -->|threat| Ref[(refused_upload, 422)]
  Re[recheck.ts] -->|each stored file| Scan
  Re -->|threat| Block[download blocked, 409]
```

- **Contract** (`apps/api/src/contract/virus-check.ts`): the addresses (`/api/ops/virus-check`, `/api/ops/refused-uploads`, `/api/ops/blocked-files`, `/api/ops/files/check`), `SCAN_STATES` (`clean`, `not_checked`, `threat`), each version's `scan` view, the setting, the words (`SCAN_STAMPS`, `UPLOAD_STEPS`, `THREAT_REFUSED_TEXT`, `NOT_CHECKED_TEXT`, `BLOCKED_TEXT`, `REFUSED_NEXT_STEPS`) and the errors `upload_threat_found` 422, `upload_not_checked` 409, `file_threat_blocked` 409.
- **Scanner** (`apps/api/src/uploads/scan.ts`, binding `amsi.ts`): `scan(bytes, name)` never rejects and loads `koffi` and `amsi.dll` (from `%SystemRoot%\System32`) on the first scan. AMSI 0 to 1 is clean, 16384 to 20479 is a policy threat, 32768 and up is malware; anything else is never read as clean. AMSI gives no threat name. Scans run one at a time with a 30 s limit; a "not ready" answer is asked again twice. Off Windows every scan is unavailable.
- **Antivirus probe** (`apps/api/src/ops/antivirus-probe.ts`): a read-only PowerShell read of the registered products and Windows Security's sample setting, re-read at most every 10 s. `noneOn(facts)` is true only when none is on.
- **Upload path** (`apps/api/src/uploads/checked-upload.ts`, evidence and policies): the older checks (type, size, CUI) first; then the scan with no `writeTx` open (CUI files as plaintext, before sealing). Threat: a `refused_upload` row, `upload.threat_refused`, 422, nothing stored. Unavailable with the refuse switch on: `upload.unchecked_refused`, 409. Otherwise the version is stored and `recordScan` writes `clean` or `not_checked` in the same `writeTx`.
- **Store** (`apps/api/src/uploads/scan-store.ts`, migration `0005_virus_check.sql`): `file_scan` is one row per SHA-256; `not_checked` never replaces `clean` or `threat`. `refused_upload` holds name, fingerprint, threat, uploader and review, never bytes. Downloads call `assertNotBlocked` first.
- **Setting and review api** (`apps/api/src/ops/virus-check.ts`, admin only): the refuse switch, the refused list with "Mark reviewed" (audited once), the blocked files.
- **Re-check** (`apps/api/src/ops/recheck.ts`): one pass at a time; a new threat records `file.threat_found`, a threat turned clean `file.threat_cleared`; after 3 unanswered files in a row it stops asking. The night pass is a timer inside an installed Rampart (hour 1 to 4, 30 days after the last), with no Windows task.
- **Status checks** (`apps/api/src/ops/status.ts`): `antivirus` scans a harmless buffer, never a user's file; `stored-files` is NO GO while any threat file exists.
- **Tracker** (`apps/web/src/look/UploadTracker.tsx`): Upload → Virus check → Saved, ending in the stamp. It says "Checked by <antivirus> just now" only for a check within 2 minutes of the browser's clock; an earlier record of the same bytes reads "on <date and time>", and a record with no time says no time.
- **Example:** an admin uploads `report.pdf` on a PC with an antivirus on. It answers clean; the version is stored, `file_scan` holds `clean` with the antivirus's name, and the tracker stamps `SCANNED · CLEAN`, "Checked by <name> just now."

## Why it's this way

- **Support, never replace:** a shop already pays for and updates an antivirus; ClamAV would be a second engine to update and quarantine on its own. Turned down: a Rampart engine, a quarantine, a "release".
- **AMSI, not Defender's `MpCmdRun`:** on a PC whose antivirus replaced Defender, `MpCmdRun` fails with "disabled"; AMSI answered through the installed antivirus.
- **Refuse a threat, keep no copy:** nothing to release, leak or back up; the fingerprint lets an admin match the antivirus's own history.
- **Not checked is stored by default:** an updating antivirus shouldn't stop a shop's work; turned down: always refuse (the switch does that).
- **Blocked, never deleted:** the audit chain and version history stay whole; a later clean answer unblocks it.
- **No transaction while the antivirus reads:** a scan can take 30 s and a held write lock would stop every other write.
- Choices in `decisions.md`: [koffi's script stays off](../decisions.md#2026-12-12--koffis-install-script-stays-off-agent-default--override-anytime), [unknown answer means not checked](../decisions.md#2026-12-12--an-amsi-answer-rampart-doesnt-know-means-not-checked-agent-default--override-anytime), [10 s re-read](../decisions.md#2026-12-12--the-antivirus-facts-are-re-read-at-most-every-10-s-agent-default--override-anytime), [3 unanswered files](../decisions.md#2026-12-12--the-re-check-stops-asking-after-3-unanswered-files-agent-default--override-anytime).

## Watch out

- **Never scan EICAR on a developer's PC or write it to a file.** The real AMSI tests run only with `CI=true` on Windows; every other test uses the fake scanner. `tests/repo/no-eicar.test.ts` fails if a tracked file holds the string.
- **AMSI misses things.** On CI it caught EICAR plain and in a zip, and answered clean inside a PDF. Never promise that a clean stamp means a file is safe.
- **Files go to the antivirus as they are,** CUI too; the Status page warns only for Windows Security's "send all samples".
- **A clean answer with no antivirus on isn't trusted:** some PCs answer clean with no engine behind it; keep the `noneOn` check in any new caller.
- **The status check never scans a stored file,** and a fresh one runs at most every 10 s.
- **The CUI checklist's words** still say CUI files "can't be scanned": true of the PC's real-time scan, not of Rampart's own check.
- **koffi is the one native dependency,** and only `amsi.ts` imports it.

## Tests

- The scanner: `apps/api/src/uploads/scan.test.ts` › clean, the policy range and malware; `apps/api/src/uploads/scan.test.ts` › a result outside the ranges AMSI names is never read as clean; `apps/api/src/uploads/scan.test.ts` › the bytes go as they are, named as a Rampart upload; `apps/api/src/uploads/scan.test.ts` › two scans at once run one after the other, in arrival order; `apps/api/src/uploads/scan.test.ts` › the limit counts from each scan’s own start; `apps/api/src/uploads/scan.test.ts` › asks again after a short wait, and a clean answer then is clean; `apps/api/src/uploads/scan.test.ts` › off Windows nothing loads; `apps/api/src/uploads/scan.test.ts` › only amsi.ts imports koffi.
- The binding: `apps/api/src/uploads/amsi.test.ts` › opens amsi.dll from System32 and initializes once, as Rampart; `apps/api/src/uploads/amsi.test.ts` › threat for EICAR built at run time, clean for a plain buffer; `apps/api/src/uploads/amsi.test.ts` › EICAR inside a PDF and a zip is logged as whatever it answers.
- The probe: `apps/api/src/ops/antivirus-probe.test.ts` › what the probe reads; `apps/api/src/ops/antivirus-probe.test.ts` › naming the antivirus; `apps/api/src/ops/antivirus-probe.test.ts` › the probe only reads.
- The upload path: `apps/api/src/uploads/checked-upload.test.ts` › a threat is refused on every upload route; `apps/api/src/uploads/checked-upload.test.ts` › a clean upload is saved with its scan record; `apps/api/src/uploads/checked-upload.test.ts` › no answer is saved as not checked, or refused by the setting; `apps/api/src/uploads/checked-upload.test.ts` › a clean answer with no antivirus on isn't trusted; `apps/api/src/uploads/checked-upload.test.ts` › the old checks come first; `apps/api/src/uploads/checked-upload.test.ts` › a scan holds no write lock; `apps/api/src/uploads/checked-upload.test.ts` › not checked never hides an earlier answer.
- Downloads and the export: `apps/api/src/uploads/blocked-download.test.ts` › a file found with a threat can't be downloaded; `apps/api/src/uploads/blocked-download.test.ts` › a sealed CUI file found with a threat can't be downloaded; `apps/api/src/uploads/blocked-download.test.ts` › the export never embeds a blocked diagram.
- The store: `apps/api/src/uploads/scan-store.test.ts` › not_checked never replaces clean or threat, and leaves the row as it was; `apps/api/src/uploads/scan-store.test.ts` › insertRefused stores the record, never the bytes, and answers it.
- The setting and the lists: `apps/api/src/ops/virus-check.test.ts` › an admin reads it, turns it on with one event, and a repeat writes none; `apps/api/src/ops/virus-check.test.ts` › a contributor gets 403 on all five routes, and nothing changes; `apps/api/src/ops/virus-check.test.ts` › lists each threat file with every evidence and policy use.
- The re-check: `apps/api/src/ops/recheck.test.ts` › a pass records what the antivirus says now; `apps/api/src/ops/recheck.test.ts` › a pass deletes nothing; `apps/api/src/ops/recheck.test.ts` › check all files now; `apps/api/src/ops/recheck.test.ts` › runs installed, at night, when none ran in 30 days; `apps/api/src/ops/recheck.test.ts` › a pass holds no write lock.
- The Status checks: `apps/api/src/ops/status-virus.test.ts` › the antivirus check; `apps/api/src/ops/status-virus.test.ts` › the sample warning; `apps/api/src/ops/status-virus.test.ts` › the stored-files check; `apps/api/src/ops/status-virus.test.ts` › order and cache.
- The test file: `tests/repo/no-eicar.test.ts` › no tracked file holds the EICAR string.
- These docs: `tests/repo/docs-virus-check.test.ts` › the virus check docs cite only what exists; `tests/repo/docs-virus-check.test.ts` › support, never replace; `tests/repo/docs-virus-check.test.ts` › the user guide's virus check section is in plain words.

## History

- 2026-12-12 · plan installer-ux · sprint scan: the contract (C1), the AMSI scanner (S1), the store, migration 0005 (D1) and the antivirus probe (P1) in wave 1; the upload path (U1), the setting and review api (V1), the re-check (R1) and the Status checks (A1) in wave 2; the screens (W1, W2, W3) and these docs (X1) in wave 3
- 2026-12-13 · plan responsive · sprint responsive: the "Refuse files no antivirus can check" switch saves instantly (shows at once, then "Saved ✓", undone on failure); "Check all files now" sits inside the stored-files tile; the scan marks use InspectionStamp (ScanStamp removed); docs (X1)
- 2026-12-13 · plan installer-ux · review fix: the tracker says "just now" only for a check within 2 minutes, else "on <date and time>" (an earlier check of the same bytes) · [report](../reports/installer-ux.html)
