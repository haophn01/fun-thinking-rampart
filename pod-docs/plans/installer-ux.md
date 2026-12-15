# Plan: installer-ux — virus-checked uploads and a responsive UI, for Setup 4

_Generated: 2026-12-12 · Updated: 2026-12-12 (the human: "do all of them" brought in page morphs, Back animation, a review list for refused files; then "the idea of virus scan is to support, not to replace the current tool on windows" took out ClamAV and Rampart-held quarantine) · Status: archived_
Merge target: main · Plan branch: installer-ux · Port base: 3600

## Goal
Every upload is checked by the antivirus the Rampart computer already has before it is saved, and the app answers every click: tabs glide, loading shows placeholders, the SPRS score moves the moment a box is ticked, lists and confirm boxes ease, and an upload shows its progress through the virus check. Everything runs on the one Rampart computer; it ships in Setup 4 once the human has tried it on the localhost demo.

## Why
- The human asked for virus scanning of uploads (parked idea `upload-virus-scanning`) and a better, more interactive UX/UI, for the installer, before local AI resumes (plan `gpu-first-ai`, on hold).
- The motion plan (`ux-motion`, #122) left out tabs, placeholders, list motion, dialogs, messages and instant feedback; this plan builds them.
- **Success:** an infected upload is refused and audited on a PC with Norton (the human's) and on one with Windows Security; a PC with no answering antivirus is told so, plainly; the demo at localhost:3460 shows direction B everywhere, with C's upload tracker; reduced motion still means no movement.
- **Constraints:** Rampart supports the PC's antivirus and never replaces, starts, stops or changes it (the human: "don't replace Windows Security … a support"); nothing hosted, no cloud, no new install on the shop PC; no animation library; Look C · Inspection unchanged; CI only for meaningful changes.

## Scope
**In scope:**
- A scanner in the API that asks Windows' antimalware scan interface (AMSI), so whichever antivirus is registered answers (Norton, Windows Security, others); a fake for tests and Linux CI.
- Scanning in the one shared upload path, so evidence, policies, SSP and ops uploads all get it.
- A refused upload's plain words and audit event; the "Not checked" mark when no antivirus answers; an admin setting to refuse instead.
- Re-checking stored files: a "Check all files now" button on the Status page and a monthly night re-check; a stored file that is later found infected is blocked from download and flagged to admins, never deleted.
- A Status tile naming the antivirus that checks uploads, with a CUI warning when Windows Security is set to send all samples to Microsoft.
- UI direction B: gliding tabs and filters, loading placeholders after 0.2 s on every data page, list rows that ease in and out, confirm boxes on native `<dialog>` that fade and rise, inline messages plus a persistent "Recent" message area (no auto-dismissing toasts), instant (optimistic) check-off, status and switch changes with rollback and plain words on failure; C's three-step upload tracker (Upload → Virus check → Saved).
- Docs: USER-GUIDE.md, docs/install-guide.md, SECURITY.md, the feature details.
- **Refused uploads, for review:** an admin screen lists every refused upload (file name, fingerprint, the threat the PC's antivirus named, who, when) and says what to do next in that antivirus (Windows Security's Protection history, or Norton's own); Rampart keeps no copy of the file, so the PC's antivirus stays the one that decides.
- **Page morphs:** opening an item (a requirement, a POA&M item, an evidence file) morphs its row into the detail page's header, and back.
- **Back button animation:** browser Back and Forward glide like any other page change.
- The localhost demo rebuilt from the plan branch after each sprint, for the human to test.

**Out of scope:**
- Building Setup 4 (done after the human OKs the demo, as with Setup 3).
- Any scanning engine of Rampart's own (ClamAV or other) and any Rampart quarantine or "release": Rampart supports the PC's antivirus, never replaces it (the human).
- Defender's `MpCmdRun` (fails when another antivirus has replaced Defender, as on the human's PC).
- Changing any antivirus setting.
- Cloud hosting, FedRAMP, hosted ideas (later, per the human); local AI (plan `gpu-first-ai`, on hold).

## How it fits together

**Parts:**

| Part | New or changed | Where (existing folder or module) | Does |
|------|----------------|-----------------------------------|------|
| Scanner | new | `apps/api/src/uploads/` (a scan module beside the file check) | Asks AMSI about an upload's bytes in memory: `clean`, `threat(name)` or `unavailable(reason)`; one scan at a time, with a time limit; a fake for tests (EICAR bytes → threat) |
| Upload path | changed | `apps/api/src/uploads/` | After the byte check, scans; a threat → refused (`upload_threat_found`) and audited; unavailable → stored and marked "not checked", or refused when the admin setting says so |
| Scan record | new | `apps/api/src/db/` (a column set on stored files, or one table) | Each stored file's last result, when, and which antivirus |
| Re-check | new | `apps/api/src/ops/` | "Check all files now" and a monthly night pass; a later threat blocks download and raises a Status notice |
| Antivirus status | new | `apps/api/src/ops/` probes | Reads the registered antivirus names and Windows Security's sample setting, read-only; a Status tile |
| Scan setting | changed | `apps/api/src/settings/` (ops settings) | "Refuse uploads when no antivirus can check them", off by default |
| Audit | changed | `apps/api/src/audit/` | `upload.threat_refused`, `file.threat_found`, `upload.not_checked` (names settled in sprint) |
| Motion tokens | changed | `apps/web/src/look/` | Reuses the B timings (120/200/220/400 ms); adds the `::view-transition-*` reduced-motion rules |
| Tabs and filters | changed | `apps/web/src/pages/` (SSP tabs, Assessment filters), `apps/web/src/shell/` | `startTransition` + `<ViewTransition>`; the underline glides, content cross-fades |
| Placeholders | new | `apps/web/src/look/` + every data page | Grey row outlines after 0.2 s, `aria-busy`, a status line for screen readers |
| Lists | changed | `apps/web/src/look/`, list pages | Added rows fade and rise in; removed rows fade and close their gap; a filtered list cross-fades as one |
| Confirm box | new | `apps/web/src/look/` | Native `<dialog>` with `@starting-style`; replaces any browser `confirm()` |
| Messages | new | `apps/web/src/look/`, `apps/web/src/shell/` | Inline message by the action, plus a "Recent" message area; no auto-dismiss |
| Instant feedback | changed | `apps/web/src/pages/assessment/`, `apps/web/src/score/` | `useOptimistic` for check-off, status and switches; rollback + plain words on failure |
| Upload tracker | new | `apps/web/src/look/` (FileField) | Upload → Virus check → Saved; refusal and "not checked" in plain words and the inspection stamp |
| Refused uploads | new | `apps/api/src/uploads/`, `apps/api/src/ops/` + a Settings › Refused uploads screen | The record of each refusal (no file bytes kept); plain next steps in the PC's antivirus; an admin marks each one reviewed (audited) |
| Page morphs | new | `apps/web/src/shell/`, list and detail pages | Shared `<ViewTransition name>` between a row and its detail header |
| Back animation | changed | `apps/web/src/shell/` | Back/Forward routed through a transition so they glide like links |
| Demo | changed | ops only (no code) | Rebuilds `http://127.0.0.1:3460` (Docker project `rampart-demo`, files in `D:\Rampart-demo`) after each sprint |

**How they connect:**

```mermaid
flowchart LR
  Tracker[Upload tracker] -->|file bytes| Upload[Upload path]
  Upload -->|bytes in memory| Scanner
  Scanner -->|AmsiScanBuffer| AV[PC's antivirus: Norton / Windows Security]
  Upload -->|result| Record[Scan record]
  Upload -->|refused / not checked| Audit
  Setting[Scan setting] -->|refuse when unavailable?| Upload
  Recheck[Re-check] -->|stored bytes| Scanner
  Recheck -->|threat found| Record
  AVStatus[Antivirus status] -->|tile| Status[Status page]
  Record -->|blocked files| Status
  Optimistic[Instant feedback] -->|save| API[(API)]
  Upload -->|threat: name, fingerprint, threat| Refused[Refused uploads]
  Refused -->|reviewed, audited| Audit
  AVStatus -->|no antivirus answering: how to turn yours on| Status
  Rows[List rows] -->|shared name| Detail[Detail page header]
```

**Main flow:** someone uploads evidence.

```mermaid
sequenceDiagram
  actor U as User
  participant W as Upload tracker
  participant P as Upload path
  participant S as Scanner
  participant A as PC's antivirus (AMSI)
  U->>W: picks evidence.pdf
  W->>P: bytes (step 1: Upload)
  P->>P: byte check (type, zip bomb)
  W-->>U: step 2: Virus check
  P->>S: scan bytes in memory
  S->>A: AmsiScanBuffer
  A-->>S: clean / threat / no answer
  alt clean
    P->>P: store file + scan record (clean, Norton, time)
    P-->>W: saved
    W-->>U: step 3: Saved · SCANNED · CLEAN
  else threat
    P->>P: audit upload.threat_refused (name, fingerprint, threat)
    P-->>W: refused
    W-->>U: REFUSED · THREAT FOUND, nothing saved
  else no antivirus answered
    P->>P: store + mark not checked (or refuse, per setting)
    P-->>W: saved, not checked
    W-->>U: Saved · NOT CHECKED, and why
  end
```

**Data:** each stored file gains its scan state (`clean`, `not_checked`, `threat`), the antivirus that answered, the threat name if any, and when it was checked; the upload path writes it, the re-check updates it, downloads read it (a `threat` file is not served). Refused uploads: name, fingerprint, threat, uploader, time and whether an admin reviewed it (no file bytes). One ops setting: `scan_refuse_unavailable` (boolean). Audit events as above. No file contents leave the computer; no antivirus setting is written.

## Sprint sequence

| Sprint | Goal | Status | Depends on |
|--------|------|--------|------------|
| scan | Uploads checked by the PC's antivirus through AMSI: scanner, upload path, scan record, re-check, Status tile, setting, audit, the refused-uploads review list, docs; the upload tracker in the UI | done | — |
| responsive | Direction B across the app: tabs and filters, placeholders, lists, confirm box, messages, instant feedback | done | scan |
| morph | Page morphs between rows and detail pages, Back/Forward animation; demo rebuilt for the human | done | responsive |

Sprints run in this order because each later one touches what the earlier built (the upload field and Status page, the lists the morphs start from); the demo is rebuilt after each sprint.

## Look
Look C · Inspection stays exactly as it is (`apps/web/src/look/tokens.css`: Vellum `#f2f1ec` background, Sheet `#ffffff`, Ink `#111111` text, Graphite `#6b6b66`, Red `#e10600`, Blue `#1f4bff` accent; Space Grotesk display, Inter body, Space Mono labels; 1.5 px Ink rules). This plan picks the **interaction direction**:
- **Thesis:** "B · Responsive" — you notice that it answered, not the motion.
- **Timing:** the existing tokens: 120 ms press/hover, 200 ms status/list/dialog, 220 ms page and tab content, 400 ms gauge fill; ease-out `cubic-bezier(0.2, 0, 0, 1)`; reduced motion → 0 ms everywhere, `::view-transition-*` included.
- **Patterns:** the tab underline glides and content cross-fades; grey outlines after 0.2 s, no shimmer; rows fade and rise 4 px in, fade and close out; confirm boxes fade and rise 4 px with a fading backdrop; inline message plus a persistent "Recent" area; the score moves at once, "Saved ✓" follows, failure undoes the tick with plain words.
- **Signature detail (from C, the human's mix):** the upload tracker — three steps, **Upload → Virus check → Saved**, filling in Ink, Red on a refusal — ending in the inspection stamp `SCANNED · CLEAN` or `REFUSED · THREAT FOUND`.
- **Page morphs and Back:** an opened row morphs into the detail header over 220 ms; Back and Forward fade like links.
- **Rules out:** C's slides, shimmer, counting numbers, floating "+5" and auto-dismissing toasts; any animation library; any new colour or font.
- **Draft:** `pod-docs/design-drafts/installer-ux-look.html` (direction **B**, with C's upload + live-check tracker — the human's words: "B but use the interactive of up+live check from C").

## Key decisions
- **AMSI, not `MpCmdRun`, not ClamAV.** On the human's PC (Norton 360 registered, Defender "Not running"), `MpCmdRun -Scan` failed with "Product/Feature disabled" (exit 2, the same code as a detection); AMSI answered through Norton's provider in 8 ms as a normal user, no admin, nothing installed (probe 2026-12-12). ClamAV needs internet signature updates and a GPL/AGPL review. — research `pod-docs/research/installer-ux.md`.
- **Support, never replace:** Rampart reads which antivirus is registered and Windows Security's sample setting; it never starts, stops, configures or excludes anything in any antivirus (the human; Microsoft's guidance not to touch Defender's services).
- **No antivirus answers → store and mark "Not checked"** (Q2 a), NO GO on the Status page; admin setting "Refuse uploads when no antivirus can check them", off by default.
- **A threat → refuse, recorded for review** (Q3 a; the human: "do all of them", then "support, not replace"): the uploader is refused with plain words; nothing is written to disk; an admin's Refused uploads list keeps the name, SHA-256 fingerprint and threat, with the next steps in the PC's own antivirus; no Rampart quarantine and no "release", because overriding the antivirus would replace it.
- **Stored files re-checked** (Q4 a): button plus a monthly night pass; a later threat blocks download and tells admins; the file is not deleted (evidence is the admin's call).
- **Antivirus Status tile and CUI warning** (Q5 yes): names the antivirus; warns when Windows Security sends all samples to Microsoft.
- **Placeholders on every data page after 0.2 s** (Q6); no fetched source gives a threshold, so 0.2 s is ours, tuned on the demo.
- **Instant feedback for check-off, status changes and switches only** (Q7); deletes, uploads and exports wait for the server.
- **Demo before Setup 4** (Q8): the localhost:3460 demo is rebuilt after each sprint; Setup 4 is built only on the human's OK.
- **No ClamAV, no own engine** (the human: "the idea of virus scan is to support, not to replace the current tool on windows"): Rampart only asks the PC's antivirus. When none answers, it says so on the Status page with how to turn Windows Security (or the shop's antivirus) back on, and stores uploads as "Not checked" (or refuses, per the setting).
- **Page morphs and Back (the human):** morphs use React's shared `<ViewTransition name>`; Back/Forward, which React skips, are routed through a transition in the shell (approach chosen in sprint `morph`).
- **How the API calls AMSI (default):** in-process through a small FFI binding to `amsi.dll` (for example `koffi`, MIT, prebuilt for Windows x64, shipped inside the app folder by `installer/assemble.ts`), so no child process and no file on disk; fallback, if the binding can't ship, a long-lived PowerShell helper using the same calls (proven by the probe).
- **Scan in the request (default):** AMSI answered in 8 ms; a 30 s limit per file and one scan at a time; the upload limit stays 25 MiB.
- **Tests (default):** a fake scanner (EICAR bytes → threat) in unit and Linux CI tests; one Windows CI test runs the real AMSI with an EICAR string built at run time (GitHub's Windows runners have Windows Security on).
- **Messages (default):** inline plus a persistent "Recent" area; no auto-dismissing toasts (WCAG 2.2.1 risk — research, Roselli).
- **Lists (default):** a filtered list cross-fades as one unit; only added or removed rows get their own transition (cost of naming 110 rows is unmeasured).
- **`<ViewTransition>` is stable** in the shipped React 19.3.1 (a normal export, checked 2026-12-12).

## Known risks
- **AMSI on large or non-script files:** AMSI is built for script content; how deeply Norton or Windows Security inspects a 25 MiB PDF through it is unknown — test with EICAR inside a PDF and a zip on the Windows CI runner and the human's PC; say in the docs that the PC's own real-time protection still covers the stored files.
- **The service account:** the probe ran as the human's user; Rampart runs as its service account. Verify AMSI answers under the service account on a Setup install before Setup 4 (a read-only check on the demo or a test VM; never on the human's install without their OK).
- **Real-time antivirus racing Rampart:** scanning bytes in memory before writing avoids most of it; a stored file the PC's antivirus removes later shows as missing, in plain words.
- **Shipping a native binding** in the installer adds a file the installer must carry and the update must replace; `installer/assemble.ts` tests cover it.
- **EICAR in the repo:** antivirus on developer PCs (the human's Norton) would quarantine a test file; tests build the string at run time, never commit it.
- **Back animation:** React skips animations on popstate; the shell workaround must not break Back's scroll restore or double-animate — tests cover it, and if no clean approach exists the sprint says so before building a fragile one.
- **Optimistic UI lying:** a save that fails after the score moved must undo visibly; tests cover the rollback.

## Open questions
- None blocking. The AMSI depth on large files and the service account are verified during sprint `scan` (risks above).

## Verification
1. `[test]` A fake-scanner threat refuses the upload on every upload route (evidence, policies, SSP, ops), stores nothing, and writes one audit event with name, fingerprint and threat; clean stores with the scan record; unavailable stores as `not_checked`, or refuses when the setting is on.
2. `[test]` On the Windows CI runner, the real AMSI scanner returns a threat for an EICAR string built at run time and clean for a plain buffer.
3. `[test]` Re-check marks a stored file `threat`, blocks its download and raises the Status notice; it deletes nothing.
4. `[test]` The antivirus status probe only reads (no write calls exist in the module), and the tile shows GO, NO GO with plain words.
5. `[test]` Tabs and filters change inside `startTransition` with `<ViewTransition>`; reduced-motion rules set every `::view-transition-*` animation to none; the motion guard (no literal times) still passes.
6. `[test]` Placeholders appear only after 0.2 s, carry `aria-busy` and a status line; confirm boxes use `<dialog>` with focus returned on close; no `window.confirm` remains.
7. `[test]` Ticking a requirement moves the SPRS score before the server answers; a failed save restores the tick and score and shows the plain message.
8a. `[test]` A refused upload appears in the admin's Refused uploads list with name, fingerprint and threat, and no file bytes are stored; marking it reviewed is audited; non-admins can't see the list.
8c. `[test]` Opening a row and pressing Back both run inside a view transition with matching names; reduced motion skips both.
8. `[test]` The upload field shows Upload → Virus check → Saved, `REFUSED · THREAT FOUND` and `NOT CHECKED` states.
9. `[manual]` On the localhost:3460 demo (the human's PC, Norton): a clean upload is SCANNED · CLEAN; the Status tile names Norton 360; tabs glide, placeholders show on a slow load, the score moves at once; with Windows Animation effects off, nothing moves.
10. The existing unit, contrast, e2e and installer suites stay green; USER-GUIDE.md, docs/install-guide.md, SECURITY.md and the feature details describe the scan, the Status tile and the "Not checked" mark.

## Queue log

- `[2026-12-12 · SOLVED · engineer → orchestrator · plan: installer-ux · sprint: scan · slice: D1]` `constraints.pg.test.ts`'s Postgres-only table list needed the two new tables; the file was added to D1's Files owned and fixed in d37f2a4. **Resolution:** 2026-12-12 — solved inline
- `[2026-12-12 · PENDING · engineer → human · plan: installer-ux · sprint: scan · slice: S1]` now (supply chain): koffi's install script is listed as `koffi: false` in `allowBuilds` ("reviewed and refused") instead of `true`: the prebuilt Windows binary (`@koromix/koffi-win32-x64`, no script) loads without it, and `true` would let the script start a from-source cmake build at install. **Resolution:** 2026-12-12 — default recorded: `koffi: false`; override anytime ([decisions](decisions.md))
- `[2026-12-12 · PENDING · engineer → human · plan: installer-ux · sprint: scan · slice: S1]` now (product choice): an AMSI answer outside the documented ranges (2–16383, 20480–32767, negative) is treated as "the antivirus gave an answer Rampart doesn't know (N)": the upload is saved as Not checked, or refused when the setting is on — never counted clean. **Resolution:** 2026-12-12 — default recorded: unknown answer = not checked; override anytime ([decisions](decisions.md))
- `[2026-12-12 · PENDING · orchestrator → human · plan: installer-ux · sprint: scan]` one-way door in PR #130 — every database this runs on gets two new tables (`file_scan`, `refused_upload`) from migration 0005, undo: `git revert -m 1 e7c9616`, then on each database that ran 0005 the D1 SQL in the sprint doc's Undo commands. **Resolution:** 2026-12-12 — accepted, PR #130 merged
- `[2026-12-12 · PENDING · engineer → human · plan: installer-ux · sprint: scan · slice: W1-fix]` now (needs your decision): GitHub's Windows runner image turns Windows Security off (real-time and script scanning off, passive mode — actions/runner-images Configure-WindowsDefender.ps1), so AMSI answers 0x80070015 "not ready" to every scan and the strict real-AMSI test can't pass there; options: (a) turn Defender back on in CI before the tests (unproven), (b) strict only when an antivirus is on, (c) accept that CI can't check real detection. **Resolution:** 2026-12-12 — (a): the Windows verify job turns Windows Security back on, on the throwaway runner only (exclusions removed, real-time/script/archive scanning on, passive-mode policy removed; cloud reporting and sample sending stay off), commit 1dbfbab on PR #130; pinned by `ci-workflow.test.ts` **Answer (human):** Turn it on in CI
- `[2026-12-12 · PENDING · orchestrator → human · plan: installer-ux · sprint: scan]` now (needs your decision): on GitHub's Windows runner with Windows Security on, AMSI caught the EICAR test string plain and inside a zip, but answered **clean** for EICAR inside a PDF (run 49054099441). Rampart seals stored files, so the PC's own real-time scan can't look inside them later either. Default in use: keep going, say so plainly in the docs ("the antivirus checks what it can see; a threat hidden inside a PDF may pass"). Options to add later: also scan each upload's unsealed copy as a temporary file the PC's antivirus reads on open, or scan PDFs' embedded files separately. **Resolution:** 2026-12-13 — default recorded: keep going; the docs say plainly that the antivirus checks what it can see and a threat hidden inside a PDF may pass; override anytime ([decisions](decisions.md))
- `[2026-12-12 · PENDING · engineer → human · plan: installer-ux · sprint: scan · slice: A1]` now (product choice): the Status page re-reads which antivirus is on at most every 10 s (not P1's 10 min), so "I did it. Check again" shows GO soon after you turn your antivirus on; the cost is one ~0.8 s read when an upload comes more than 10 s after the last one. **Resolution:** 2026-12-12 — default recorded: 10 s; override anytime ([decisions](decisions.md))
- `[2026-12-12 · SOLVED · engineer → orchestrator · plan: installer-ux · sprint: scan · slice: A1]` A1's gate failed on S1's buildApp-default test and the package job lacked Windows Security; both files were added to A1's Files owned. **Resolution:** 2026-12-12 — solved inline
- `[2026-12-12 · PENDING · engineer → human · plan: installer-ux · sprint: scan · slice: R1]` now (product choice): a re-check stops asking the antivirus after 3 unanswered files in a row and counts the rest "not checked" (each unanswered file costs ~0.5 s); a clean answer while Windows says no antivirus is on clears nothing; a failed night pass retries after 24 h. **Resolution:** 2026-12-12 — defaults recorded; override anytime ([decisions](decisions.md))
- `[2026-12-12 · PENDING · engineer → orchestrator · plan: installer-ux · sprint: scan · slice: X1]` now: `pod-docs/features.md` needs a row linking `feature-details/virus-check.md` (reporter at plan end); after W1–W3 merge, check the guide's wording against W3's switch label and W2's "Checking…". **Resolution:** 2026-12-13 — guide wording checked against the screens by responsive X1's test; features.md row left to the reporter at plan end
- `[2026-12-12 · PENDING · engineer → human · plan: installer-ux · sprint: scan · slice: X1]` someday (wording): the CUI checklist in Settings still says CUI files "are locked and can't be scanned" — true for the PC's own real-time scan, but Rampart now asks the antivirus about each file before locking it. Reword? **Resolution:** 2026-12-13 — default recorded: keep the current words until you choose new ones; override anytime ([decisions](decisions.md))
- `[2026-12-12 · PENDING · engineer → orchestrator · plan: installer-ux · sprint: scan · slice: W2]` next sprint (look): the Status page's sample warning and "Check all files now" sit under the tiles, not inside them, because `GaugeTile` takes only a plain line; an optional slot (~5 lines in look/GaugeTile) would put them in the tile — the responsive sprint owns look files. Also: slice branches named like a wave head differing only by case clash on Windows (scan-W2 vs scan-w2); W2 pushed `scan-W2-status`. **Resolution:** 2026-12-13 — solved by responsive G1 (GaugeTile slot; warnings and the button inside their tiles)
- `[2026-12-12 · PENDING · engineer → orchestrator · plan: installer-ux · sprint: scan · slice: W1]` next sprint (look): W1 built `ScanStamp` (Ink clean, dashed NOT CHECKED, Red refusals) instead of extending `InspectionStamp` (ACCEPT/HOLD, always Red); fold them together when the responsive sprint touches the look. A saved repeat of bytes already found with a threat shows BLOCKED · THREAT FOUND (default). **Resolution:** 2026-12-13 — solved by responsive G1 (InspectionStamp is the one stamp; ScanStamp removed)
- `[2026-12-13 · PENDING · engineer → human · plan: installer-ux · sprint: responsive · slice: T1]` now (look): the selected Assessment family has a new 4 px Red bar on its left edge — the mark that glides between families (Red as the SSP tab underline). Keep it or name another mark. **Resolution:** 2026-12-13 — default recorded: keep the 4 px Red bar on the left of the selected family (the mark that glides between families); override anytime ([decisions](decisions.md))
- `[2026-12-13 · PENDING · engineer → orchestrator · plan: installer-ux · sprint: responsive · slice: T1]` someday: React skips view transitions for elements off screen, so at 375 px a family change glides only the marker (the list is below the fold), and a new row below the fold just appears (E1). **Resolution:** 2026-12-13 — accepted (browser rule)
- `[2026-12-13 · PENDING · engineer → human · plan: installer-ux · sprint: responsive · slice: G1]` someday (look): at 375 px "Check all files now" wraps to two lines in its half-width tile (no overflow). **Resolution:** 2026-12-13 — default recorded: leave it wrapping to two lines inside its tile; override anytime ([decisions](decisions.md))
- `[2026-12-13 · PENDING · engineer → human · plan: installer-ux · sprint: responsive · slice: M1]` now (product choice): if a save fails while a newer change waits, both are undone with plain words (the newer one isn't sent); a change still waiting when you leave the page is still sent and a failure goes to Recent. **Resolution:** 2026-12-13 — defaults recorded; override anytime
- `[2026-12-13 · PENDING · engineer → human · plan: installer-ux · sprint: responsive · slice: U1]` someday (wording): the refuse switch's failures now read "Couldn't save, so your change was undone. Try again. <the server's reason>" (the old per-code sentences are gone); AI drafts keeps its own reasons. You can click a switch again while it saves; the last click wins. **Resolution:** 2026-12-13 — default recorded: "Couldn't save, so your change was undone. Try again." plus the server's reason; click again while saving, the last click wins; override anytime ([decisions](decisions.md))
- `[2026-12-13 · PENDING · engineer → human · plan: installer-ux · sprint: responsive · slice: I1]` someday (wording): a failed status save no longer shows the Request ID (UNDONE_TEXT + the server's reason); failed text, note and owner saves still do. **Resolution:** 2026-12-13 — default recorded: UNDONE_TEXT plus the server's reason, by the objective and in Recent; text, note and owner failures keep the Request ID; override anytime ([decisions](decisions.md))
- `[2026-12-13 · PENDING · engineer → human · plan: installer-ux · sprint: responsive · slice: O1]` someday (wording): a general POA&M save failure is now one plain line with the Request ID under it (was a titled alert); Recent says it too. **Resolution:** 2026-12-13 — default recorded: one plain line with the Request ID under it, and the same line in Recent; override anytime ([decisions](decisions.md))
- `[2026-12-13 · PENDING · engineer → orchestrator · plan: installer-ux · sprint: responsive · slice: O1]` morph sprint: closing the last open POA&M item (or the first ever closed) swaps the list at once — React animates only the outer boundary; an enter/exit class on MotionList would fade it. **Resolution:** 2026-12-13 — solved by morph C1 (MotionList fades a whole list in and out)
- `[2026-12-13 · PENDING · orchestrator → orchestrator · plan: installer-ux · sprint: responsive · slice: W2-fix]` solved: useInstantSave held every navigation while a save was out (an async transition open across the request); now it shows from plain state and sends outside any transition, with a per-control queue; useAssessment keeps a departed control's value in the score until its saves settle. Contract text updated. **Resolution:** 2026-12-13 — solved by the wave 2 fix
- `[2026-12-13 · PENDING · orchestrator → orchestrator · plan: installer-ux · sprint: responsive · slice: —]` next briefs: worktrees have no node_modules; S1 and O1 linked the parent's (S1 removed its links; the parent's folders checked intact). Briefs now say `pnpm install --frozen-lockfile` in the worktree, never link the parent's. **Resolution:** 2026-12-13 — briefs updated
- `[2026-12-13 · PENDING · engineer → human · plan: installer-ux · sprint: morph · slice: M1]` now (look): at phone width only, opening a requirement scrolls its detail top into view and "Back to requirements" scrolls you back to the row (so the ID's glide can pair; it also stops phones landing mid-detail). Keep it, or undo commit d12b18d. **Resolution:** 2026-12-13 — default recorded: keep them (and the desktop one from review FIX 1); Back/Forward never scroll this way; override anytime ([decisions](decisions.md))
- `[2026-12-13 · PENDING · engineer → orchestrator · plan: installer-ux · sprint: morph · slice: H1]` solved: restoring the scroll right after Back failed on data pages (still loading) and reloads lost their place; the restore now waits until the page is tall enough, gives up on your scroll/touch/key, a new page change or 3 s. **Resolution:** 2026-12-13 — solved (contract widened, option a)
- `[2026-12-13 · PENDING · engineer → orchestrator · plan: installer-ux · sprint: morph · slice: X1]` solved: at phone width, Forward onto a requirement scrolled down in its detail landed at its top (the phone scroll overrode the restore); both phone scrolls now skip a Back/Forward. **Resolution:** 2026-12-13 — solved by the orchestrator on morph-w2
- `[2026-12-13 · PENDING · engineer → human · plan: installer-ux · sprint: morph · slice: —]` someday: the planner read "an opened POA&M item or evidence file morphs into the detail page's header" as cards easing open in place, since those have no detail pages; real detail pages for them would be new scope. **Resolution:** 2026-12-13 — default recorded: cards ease open in place; no new detail pages; override anytime ([decisions](decisions.md))
- `[2026-12-13 · PENDING · reviewer → human · plan: installer-ux]` someday (product choice): at desktop width the detail of a low requirement now scrolls into view on open (review FIX 1); a sticky detail column beside the list would avoid the scroll. **Resolution:** 2026-12-13 — default recorded: scroll it into view on open; no sticky column; override anytime ([decisions](decisions.md))
- `[2026-12-13 · PENDING · orchestrator → human · plan: installer-ux]` plan installer-ux complete — final PR https://github.com/haophn01/fun-thinking-rampart/pull/133, review pass (round 2), 10 decisions recorded as defaults and 11 later notes sorted in the hand-back. **Resolution:** 2026-12-14 — final PR merged (#133)
