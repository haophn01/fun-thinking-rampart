# Research: Rampart Setup 4 — (A) virus scanning of uploads, (B) a more interactive web UI

_Generated: 2026-12-12 · Depth: standard (parts exceeded the single-angle budget on the risks angle) · Researchers: 3 · Searches: 18 · Pages read: 36_

**Assumptions:**
- Both features are local-only on the shop's one Rampart PC: no new software to install, nothing hosted or cloud.
- Windows 10/11 Home or Pro with Defender present; no Defender for Endpoint onboarding, no domain or Intune.
- The Node service runs as a non-admin service account, not LocalSystem.
- Linux dev/CI uses a fake scanner.
- Rampart's own code was not read. React 19.3 and the existing 120–220 ms motion tokens are taken from the brief.
- No source shows late-2026 browser versions. Baseline data is from Oct 2025 only.

---

# Feature A — Virus scanning of uploaded files

## What exists
| Name | Link | What it does | Alive? | License | How close to the idea |
|------|------|--------------|--------|---------|-----------------------|
| Defender `MpCmdRun.exe` custom scan | [MS Learn](https://learn.microsoft.com/en-us/defender-endpoint/command-line-arguments-microsoft-defender-antivirus) | `-Scan -ScanType 3 -File <p> -DisableRemediation` scans one file. Archives are scanned, exclusions ignored, no action taken, detections go to command output. Exit 0 = clean; 2 = malware not remediated OR scan errors. `-ReturnHR` gives the real HRESULT. | Docs updated 2026-12-05; ships with Windows | Proprietary, part of Windows | Closest fit: nothing to install |
| AMSI `AmsiScanBuffer` | [MS Learn](https://learn.microsoft.com/en-us/windows/win32/api/amsi/nf-amsi-amsiscanbuffer) | In-process buffer scan answered by whichever AV is registered. Needs a native addon or PowerShell from Node. | Docs 2024-02 | Windows API | Fits the in-memory buffers, but a native-addon build is needed |
| Meziantou.Framework.Win32.Amsi | [article](https://www.meziantou.net/using-windows-antimalware-scan-interface-in-dotnet.htm) | .NET wrapper and AMSI flow; EICAR returns true. A reference for an addon design. | no evidence found | no evidence found | Reference only |
| ClamAV | [mirror docs](https://docs.clamav.net/appendix/CvdPrivateMirror.html), [README](https://raw.githubusercontent.com/Cisco-Talos/clamav/main/README.md) | Open-source scanner. freshclam updates signatures. A private mirror needs a web server with HTTP Range; cvdupdate needs Python. MSI/ZIP Windows builds exist. | Active upstream per README | GPLv2 | Poor fit: needs internet or a mirror host, and means installing software |
| Nextcloud Antivirus app | [docs](https://docs.nextcloud.com/server/stable/admin_manual/configuration_server/antivirus_configuration.html) | ClamAV via clamd socket/network or clamscan per file; scans during upload. Deletes, refuses and logs detections. | no evidence found | no evidence found | Pattern to copy, not a component |
| Windows Security Center WMI (`root/SecurityCenter2 AntiVirusProduct`) | [OPSWAT 2013](https://www.opswat.com/blog/windows-security-center-fooling-wmi-consumers) | Lists registered AV with `productState`. | 2013 article | n/a | Detection aid only (to name a third-party product) |

## Gaps and angles
- Whether `-Scan -ScanType 3 -File` works from a non-admin service account: **no evidence found**. Microsoft says to run MpCmdRun elevated. The documented error example is `-ValidateMapsConnection` (hr=80070005 when not elevated). Must be tested. — [MS Learn](https://learn.microsoft.com/en-us/defender-endpoint/command-line-arguments-microsoft-defender-antivirus)
- Exit code 2 conflates malware found with scan errors. Use `-ReturnHR` or parse the output. — [MS Learn](https://learn.microsoft.com/en-us/defender-endpoint/command-line-arguments-microsoft-defender-antivirus)
- Concurrency: in an MS Q&A thread, a SYSTEM service saw about 70% of parallel calls fail with exit 2. It was not reproduced one-at-a-time or as a regular user, and there is no accepted answer. Serialize scans. — [MS Q&A](https://learn.microsoft.com/en-us/answers/questions/1164115/windows-defender-command-line-tool-(mpcmdrun-exe))
- MpCmdRun lives in the newest folder under `%ProgramData%\Microsoft\Windows Defender\Platform\`, else `%ProgramFiles%\Windows Defender`. It is not on PATH. Per-file speed: no evidence found. — [MS Learn](https://learn.microsoft.com/en-us/defender-endpoint/command-line-arguments-microsoft-defender-antivirus)
- Defender passive, off or replaced: on Win 10+ Defender goes passive automatically when a non-Microsoft AV registers. Passive mode "disables Microsoft Defender Antivirus scheduled scans unless specific configurations are applied". Microsoft documents Defender for Endpoint onboarding as a prerequisite for that page. No evidence from Microsoft that MpCmdRun `-Scan` works on demand in passive mode or with the service disabled. The only hint is error 0x800106BA "service is disabled" for `-ValidateMapsConnection`. Needs a VM test. — [passive mode](https://learn.microsoft.com/defender-endpoint/microsoft-defender-passive-mode)
- Detecting Defender state: `Get-MpComputerStatus` exposes AMRunningMode, AMServiceEnabled, AntivirusEnabled, RealTimeProtectionEnabled, AntivirusSignatureAge, IoavProtectionEnabled. Microsoft says not to stop or modify wscsvc, WinDefend or MsMpEng. Security Center `productState` values are undocumented and can be spoofed (needs admin). Whether a non-admin account can read either: no evidence found. — [Get-MpComputerStatus](https://learn.microsoft.com/en-us/powershell/module/defender/get-mpcomputerstatus), [OPSWAT 2013](https://www.opswat.com/blog/windows-security-center-fooling-wmi-consumers)
- Cloud submission of CUI: cloud protection is on by default. The default sample setting is "Send safe samples automatically". "Safe" means file types not commonly holding PII (.bat, .scr, .dll, .exe). Files likely to hold PII prompt the user. Office docs with macros are submitted only under "Send all samples automatically". So by default a CUI Word/PDF is not auto-uploaded but an executable is. Even with "Do not send", metadata for detections is sent (hashes, file name/size, hashed paths) and block-at-first-sight is disabled. Nothing says `-DisableRemediation` avoids submission. There is no official Microsoft statement on CUI auto-submission (a C3PAO/counsel question). Turning submission off "lowers the protection state", and tamper protection can ignore changes. Rampart should detect and report, never change. — [sample submission](https://learn.microsoft.com/en-us/defender-endpoint/cloud-protection-microsoft-antivirus-sample-submission), [cloud protection config](https://learn.microsoft.com/en-us/defender-endpoint/cloud-protection-configure)
- Races: real-time AV can delete or quarantine a file a scanner is working on, giving "file does not exist" failures. OPSWAT's fix is excluding the temp path. Defender's cloud query blocks the file 10 s by default (up to 60 s). — [OPSWAT KB](https://www.opswat.com/docs/mdcore/v5.24.0/knowledge-base/how-to-mitigate-scan-failures-in-metadefender-core-triggered-by-), [cloud block timeout](https://learn.microsoft.com/en-us/defender-endpoint/configure-cloud-block-timeout-period-microsoft-defender-antivirus)
- Timeouts: custom scans default to a 1-day timeout (max 30) and `-CpuThrottling` defaults to 50%. Rampart needs its own kill timer and size cap. — [MS Learn](https://learn.microsoft.com/en-us/defender-endpoint/command-line-arguments-microsoft-defender-antivirus)
- AMSI: the answering engine is whatever AV is registered. Results 16384–20479 are admin-blocked, so treat that range and any non-zero HRESULT as "scan failed". File-size limits: no evidence found. — [Meziantou](https://www.meziantou.net/using-windows-antimalware-scan-interface-in-dotnet.htm)
- Passwords and encryption: ClamAV may report OK for encrypted archives (AlertEncrypted* options flag them). Defender's behaviour: no evidence either way. — [Nextcloud](https://docs.nextcloud.com/server/stable/admin_manual/configuration_server/antivirus_configuration.html)
- False positives: higher cloud block levels (High, High+, Zero tolerance) increase them. Macro-doc false-positive rate: no evidence found. — [cloud protection config](https://learn.microsoft.com/en-us/defender-endpoint/cloud-protection-configure)
- ClamAV is a poor fit. It needs internet (freshclam returns 429 when rate limited and blocks scripted curl/wget) or a mirror host. No air-gap procedure found, and no Windows install guide or size was found. — [FreshClam FAQ](https://docs.clamav.net/faq/faq-freshclam.html), [signature management](https://docs.clamav.net/manual/Usage/SignatureManagement.html)
- ClamAV licence: GPLv2, with UnRAR loaded at run time because of a licence conflict. Per the FSF FAQ, pipes, sockets and command-line args are normally separate programs. Intimate data exchange can make a combined work. A child-process `clamscan.exe` is the lower-risk shape; linking libclamav is not. Whether GPLv2-only is compatible with AGPL-3.0 in a combined work: could not verify. This is not legal advice. — [README](https://raw.githubusercontent.com/Cisco-Talos/clamav/main/README.md), [GNU GPL FAQ](https://www.gnu.org/licenses/gpl-faq.en.html)
- CMMC/NIST: nothing found requires per-upload scanning. 3.14.2 says "Provide protection from malicious code at designated locations within organizational systems", where designated locations are entry/exit points such as workstations and servers. The 3.14.5 discussion covers periodic scans plus real-time scans of files from external sources, and does not say whether uploads count. Both are secondary sources; the official 800-171A PDF was unreadable. Endpoint AV likely satisfies the control, and per-upload scanning is defence in depth plus an assessment artifact. — [StigViewer 3.14.2](https://www.stigviewer.com/controls/nist-800-171/3.14.2), [Truyo 3.14.5](https://releases.truyo.com/si-l1-3-14-5-cmmc-assessment-discussions)
- Paperless-ngx, GitLab, Seafile, Immich and Mattermost: no evidence found (no page fetched).

## Best practices
- Scan before the file becomes visible. Nextcloud, on detection, deletes the file, refuses the upload and logs it. — [Nextcloud](https://docs.nextcloud.com/server/stable/admin_manual/configuration_server/antivirus_configuration.html)
- Rescan in the background after signature updates. Nextcloud defaults to every 28 days in three passes. — [Nextcloud](https://docs.nextcloud.com/server/stable/admin_manual/configuration_server/antivirus_configuration.html)
- Scan the whole file, because partial scans miss signatures. — [Nextcloud](https://docs.nextcloud.com/server/stable/admin_manual/configuration_server/antivirus_configuration.html)
- A process start per file is slow. Nextcloud calls clamscan-per-upload "slow and not always reliable". MpCmdRun per file is probably similar, but this is an inference and unmeasured. — [Nextcloud](https://docs.nextcloud.com/server/stable/admin_manual/configuration_server/antivirus_configuration.html)
- Test with EICAR (68-byte string; 184/308-byte zip variants) and build it at runtime so the AV doesn't quarantine the test file itself. — [EICAR](https://www.eicar.org/download-anti-malware-testfile/)
- Scan with `-ScanType 3 -File -DisableRemediation` so Rampart decides what happens; parse 0/2 and use `-ReturnHR`. — [MS Learn](https://learn.microsoft.com/en-us/defender-endpoint/command-line-arguments-microsoft-defender-antivirus)
- Detect read-only and never tamper with Defender. Report AMRunningMode, AntivirusEnabled, RealTimeProtectionEnabled, signature age, MAPSReporting and SubmitSamplesConsent. Use Get-MpComputerStatus for Defender and Security Center only for a vendor name. — [passive mode](https://learn.microsoft.com/defender-endpoint/microsoft-defender-passive-mode), [Get-MpComputerStatus](https://learn.microsoft.com/en-us/powershell/module/defender/get-mpcomputerstatus)
- Run any external scanner as a separate process. Stage uploads until scanned, and allow for locks and deletion (retry, a "vanished" state). — [GNU GPL FAQ](https://www.gnu.org/licenses/gpl-faq.en.html), [OPSWAT KB](https://www.opswat.com/docs/mdcore/v5.24.0/knowledge-base/how-to-mitigate-scan-failures-in-metadefender-core-triggered-by-)

## Ideas to consider
- A `Scanner` interface returning clean / infected(name) / error(reason). Ship a fake (EICAR→infected) for Linux and CI, and a `DefenderCli` on Windows. Hook it into the shared `upload.ts` path. — grows from the Nextcloud pattern and the MpCmdRun exit codes (own idea on the shape)
- Four scan states, `clean`, `infected`, `not_scanned(reason)` and `scan_error`, and never show "clean" without a real scan. — grows from the exit-2 ambiguity and the passive/off gap (own idea)
- Don't hold the upload request open. Accept, mark pending, scan in a single-slot worker queue with timeout and size cap, and move infected files to a quarantine folder with a status column. — grows from the concurrency, timeout and race gaps (own idea)
- A startup self-check that scans a runtime-built EICAR as the service account, and an admin "Protection status" panel with the Defender state. — grows from the non-admin and passive-mode gaps (own idea)
- A CUI-aware warning when SubmitSamplesConsent is "Send all samples" or cloud protection is on. The admin acknowledges it, with an SSP note. — grows from the sample-submission gap (own idea)
- Audit each scan (hash, result, scanner, signature version) as evidence for 3.14.2. — grows from the NIST gap (own idea)
- Skip ClamAV in v1. — grows from the internet/mirror, install and GPL gaps
- An optional Windows-only CI job or manual release gate for the real Defender test. — (own idea)

## Questions for the plan (Feature A)
- **When no scanner is usable (Defender missing, off, passive, or scan errors), do we fail closed or open?** Why it matters: passive/off behaviour is unverified, and exit 2 is ambiguous. Options: block uploads / accept and mark `not_scanned` with admin acknowledgement before download / admin setting or per policy type.
- **Does MpCmdRun `-Scan` work from the non-admin service account in Defender-on, passive and off states?** Why it matters: no evidence either way, and Microsoft says to run it elevated. Options: a VM matrix test first / an elevated helper scheduled task / run as LocalSystem / AMSI fallback.
- **CLI only, or AMSI as well?** Why it matters: AMSI needs a native addon but avoids process starts. Options: CLI only / AMSI too / CLI now and AMSI later.
- **Sync with timeout, or async with a pending state?** Why it matters: the cloud block runs 10–60 s and parallel calls fail. Options: sync with a 60 s timeout and 100 MB cap / async with long timeout / archive-depth limits.
- **How do we handle CUI cloud submission?** Why it matters: defaults can send executables, and there is no official CUI statement. Options: detect and warn / admin acknowledgement plus SSP template / tell customers to disable, with instructions.
- **Is per-upload scanning required, or nice to have?** Why it matters: nothing found requires it, though endpoint AV likely covers 3.14.2. Options: ship with an honest status / skip and document / ask a C3PAO.
- **What happens when a file vanishes mid-scan?** Why it matters: real-time AV can remove it. Options: stage and retry / treat as infected-by-AV / exclude the staging folder.
- **On detection, quarantine or refuse?** Options: quarantine with a status column / delete and refuse as Nextcloud does.
- **Drop ClamAV entirely?** Why it matters: it needs internet or a mirror, and has GPLv2 and AGPL questions. Options: drop / revisit later as an optional child-process scanner.

---

# Feature B — A more interactive web UI

## What exists
| Name | Link | What it does | Alive? | License | How close to the idea |
|------|------|--------------|--------|---------|-----------------------|
| React `<ViewTransition>` | [react.dev](https://react.dev/reference/react/ViewTransition) | Wraps a tree. React calls `startViewTransition` itself when a Transition, Suspense reveal or `useDeferredValue` changes the DOM. Has enter/exit/update/share/default props, name and types. Docs examples pin 19.3.0 and 19.3.0-canary; the page states no stability level. | React 19.3 | no evidence found | Closest: Rampart already uses it for page fades |
| `document.startViewTransition` + CSS `view-transition-name` / `-class` | [MDN](https://developer.mozilla.org/en-US/docs/Web/API/View_Transition_API) | Browser API. Baseline Newly available since 2025-10-14. React says not to call it yourself when using `<ViewTransition>`. | Baseline 2025-10 | Web standard | The engine under the React component |
| React `useOptimistic` | [react.dev](https://react.dev/reference/react/useOptimistic) | A temporary value while an Action runs. | React 19.x | no evidence found | Direct fit for the SPRS score |
| CSS `@starting-style` + `transition-behavior: allow-discrete` | [MDN](https://developer.mozilla.org/en-US/docs/Web/CSS/@starting-style) | Entry transitions, and exit for display/top-layer elements (dialog, popover). | Baseline 2024 | Web standard | Fits dialogs and popovers |
| Chrome skeleton guide | [Chrome](https://developer.chrome.com/docs/modern-web-guidance/guides/ui-components/skeleton) | A skeleton pattern in plain HTML/CSS/JS with ARIA. | no evidence found | n/a | Pattern for loading placeholders |

## Gaps and angles
- React docs state no browser support or fallback beyond reduced motion, so Rampart must test its own matrix. — [react.dev](https://react.dev/reference/react/ViewTransition)
- React does not disable animations for reduced motion. Rampart's tokens must cover the `::view-transition-*` pseudo-elements (inference from the docs' "Always add @media (prefers-reduced-motion) rules"). — [react.dev](https://react.dev/reference/react/ViewTransition)
- Back (popstate) navigations skip React view-transition animations. — [react.dev](https://react.dev/reference/react/ViewTransition)
- Firefox 144 shipped same-document view transitions. — angles disagree: web.dev says it shipped without view-transition types, while Chrome's same-document view transitions page lists types as supported in Firefox 144. `view-transition-class` is supported in Firefox 144 per web.dev. — [web.dev](https://web.dev/blog/same-document-view-transitions-are-now-baseline-newly-available)
- Many named elements cost performance. WebKit bug 274739 (2024-05) found style resolution grew quadratically with the number of names (4 pseudo-elements per name). It was fixed in May 2024, but related bugs are open. No benchmark for a 110-row list. — [WebKit](https://bugs.webkit.org/show_bug.cgi?id=274739)
- Skeletons: few screen readers honor `aria-busy`, and Roselli calls skeletons "a bit of an anti-pattern". — adrianroselli.com skeleton page (fetched in the check pass; exact URL not passed to the merge)
- Skeleton show-after-delay threshold: no fetched source gives one. Chrome's guide only shows an illustrative 100 ms. — [Chrome guide](https://developer.chrome.com/docs/modern-web-guidance/guides/ui-components/skeleton)
- Toasts are hard to make accessible. Disappearing messages are the worst WCAG 2.2.1 risk, and many users miss them. — [Roselli](https://adrianroselli.com/2020/01/defining-toast-messages.html)
- Browser versions beyond Oct 2025 Baseline data: no evidence found.

## Best practices
- Trigger tab/filter transitions with `startTransition`, because plain `setState` doesn't animate. Put `<ViewTransition>` before any DOM node in its component. — [react.dev](https://react.dev/reference/react/ViewTransition)
- Lists: use a stable key, with `<ViewTransition>` as the direct child of the list. A wrapper div per item makes the whole list cross-fade. — [react.dev](https://react.dev/reference/react/ViewTransition)
- Set `default="none"` and opt in per trigger, and use `update="none"` to exclude a subtree. — [react.dev](https://react.dev/reference/react/ViewTransition)
- Suspense: `<ViewTransition>` around `<Suspense>` cross-fades fallback to content. One in the fallback and one around the content gives separate exit/enter. React waits for data and stylesheets, and up to 500 ms for fonts/images. — [react.dev](https://react.dev/reference/react/ViewTransition)
- Name only what needs it. Use unique per-item names (`item-${id}`), since duplicates throw, and group styling with `view-transition-class`. — [react.dev](https://react.dev/reference/react/ViewTransition), [MDN](https://developer.mozilla.org/en-US/docs/Web/API/View_Transition_API)
- Outside React, feature-detect `document.startViewTransition` and apply the change directly when it's missing (the MDN example is illustrative). — [MDN](https://developer.mozilla.org/en-US/docs/Web/API/View_Transition_API)
- Dialogs/popovers: transition opacity/transform plus display and overlay with `allow-discrete`. Put the entry state in `@starting-style`. `::backdrop` needs a standalone `@starting-style` block. — [MDN](https://developer.mozilla.org/en-US/docs/Web/CSS/@starting-style)
- Use skeletons for content with known layout, spinners for unknown or short waits, and progress bars for measurable progress. — [Chrome guide](https://developer.chrome.com/docs/modern-web-guidance/guides/ui-components/skeleton)
- Skeleton accessibility: `aria-busy="true"` on the container, `inert` and `aria-hidden` on placeholders, and an empty `role="status"` element outside the container filled later. Run shimmer only under `prefers-reduced-motion: no-preference`. — [Chrome guide](https://developer.chrome.com/docs/modern-web-guidance/guides/ui-components/skeleton)
- Optimistic updates: call the setter inside `startTransition` or an Action, and prefer a reducer or relative update. Rollback is automatic when the Action throws; catch the error to show a plain message. — [react.dev](https://react.dev/reference/react/useOptimistic)
- Toasts: don't steal focus, and never make them the only place for errors. Avoid auto-dismiss for important messages. Use a persistent messages holder or static messages, and pre-render the live region. — [Roselli](https://adrianroselli.com/2020/01/defining-toast-messages.html)
- Browser support: same-document view transitions are Baseline as of 2025-10-14 (all four engines, incl. Firefox 144). `@starting-style`/`allow-discrete` are Baseline 2024. All of it is pure enhancement, since older browsers skip the animation. — [MDN](https://developer.mozilla.org/en-US/docs/Web/API/View_Transition_API), [web.dev](https://web.dev/blog/same-document-view-transitions-are-now-baseline-newly-available)

## Ideas to consider
- Tab and filter changes via `startTransition` with a short `update` cross-fade on the existing 120–220 ms tokens. — grows from the React ViewTransition practices (own idea on durations)
- Don't name all 110 rows. Cross-fade the list body as one unit on filter change and name only added or removed rows. — grows from the WebKit named-element cost gap (own idea)
- Skeleton rows only after a delay, keeping row heights. Start around 200 ms and tune. — grows from the skeleton guidance, but no source gives a threshold (own idea)
- Native `<dialog>` with `@starting-style` and `allow-discrete`. — grows from the MDN dialog practice
- Optimistic SPRS score with `useOptimistic` and a delta reducer, reverting with an inline message on error. — grows from the useOptimistic practice
- Inline status messages or a persistent message area, with toasts only for low-stakes confirmations. — grows from the Roselli toast gap (own idea on scope)
- Make the existing motion tokens cover `::view-transition-*` under reduced motion. — grows from the reduced-motion gap
- Skip Framer Motion. — (own idea, as the platform covers the cases found)

## Questions for the plan (Feature B)
- **Is `<ViewTransition>` stable in the shipped React build?** Why it matters: the docs state no stability level. Options: confirm in release notes / test a production build / fall back to hand-rolled `startViewTransition`.
- **Animate rows individually?** Why it matters: named elements cost performance and a 110-row list is unmeasured. Options: list as one unit / name only added or removed rows / measure 110 rows in Safari first.
- **Toasts or inline messages?** Why it matters: WCAG 2.2.1 and screen-reader risk. Options: inline only / persistent message area / short success-only toasts.
- **What skeleton delay?** Why it matters: no fetched source gives a threshold. Options: 200 ms / 300 ms / measure.
- **Must Back navigation animate?** Why it matters: popstate skips React view-transition animations. Options: accept none / Navigation API.
- **Firefox and view-transition types?** Why it matters: the sources disagree. Options: avoid types / use a `transitionHelper` fallback.

## Suspect pages
- none

## Sources
All fetched by the part researchers on 2026-12-12 unless a date is shown.
- MS Learn, MpCmdRun command-line arguments — https://learn.microsoft.com/en-us/defender-endpoint/command-line-arguments-microsoft-defender-antivirus — 2026-12-05
- MS Learn, AmsiScanBuffer — https://learn.microsoft.com/en-us/windows/win32/api/amsi/nf-amsi-amsiscanbuffer — 2024-02-22
- Meziantou, AMSI in .NET — https://www.meziantou.net/using-windows-antimalware-scan-interface-in-dotnet.htm
- ClamAV private mirror — https://docs.clamav.net/appendix/CvdPrivateMirror.html
- ClamAV install packages (no Windows content) — https://docs.clamav.net/manual/Installing/Packages.html
- ClamAV README — https://raw.githubusercontent.com/Cisco-Talos/clamav/main/README.md
- FreshClam FAQ — https://docs.clamav.net/faq/faq-freshclam.html
- ClamAV signature management — https://docs.clamav.net/manual/Usage/SignatureManagement.html
- Nextcloud antivirus configuration — https://docs.nextcloud.com/server/stable/admin_manual/configuration_server/antivirus_configuration.html
- MS Q&A, MpCmdRun under SYSTEM — https://learn.microsoft.com/en-us/answers/questions/1164115/windows-defender-command-line-tool-(mpcmdrun-exe)
- EICAR test file — https://www.eicar.org/download-anti-malware-testfile/
- MS Learn, Defender passive mode — https://learn.microsoft.com/defender-endpoint/microsoft-defender-passive-mode — 2026-12-05
- MS Learn, sample submission — https://learn.microsoft.com/en-us/defender-endpoint/cloud-protection-microsoft-antivirus-sample-submission — 2026-12-05
- MS Learn, configure cloud protection — https://learn.microsoft.com/en-us/defender-endpoint/cloud-protection-configure — 2026-11-17
- MS Learn, cloud block timeout — https://learn.microsoft.com/en-us/defender-endpoint/configure-cloud-block-timeout-period-microsoft-defender-antivirus — 2026-12-05
- MS Learn, Get-MpComputerStatus — https://learn.microsoft.com/en-us/powershell/module/defender/get-mpcomputerstatus — 2025-05-14
- StigViewer, NIST 800-171 3.14.2 — https://www.stigviewer.com/controls/nist-800-171/3.14.2
- Truyo, 3.14.5 CMMC discussion — https://releases.truyo.com/si-l1-3-14-5-cmmc-assessment-discussions
- OPSWAT, Security Center and WMI — https://www.opswat.com/blog/windows-security-center-fooling-wmi-consumers — 2013
- OPSWAT MetaDefender KB, scan failures (URL as received was truncated; trailing words missing) — https://www.opswat.com/docs/mdcore/v5.24.0/knowledge-base/how-to-mitigate-scan-failures-in-metadefender-core-triggered-by-
- GNU GPL FAQ — https://www.gnu.org/licenses/gpl-faq.en.html
- React, ViewTransition — https://react.dev/reference/react/ViewTransition
- React, useOptimistic — https://react.dev/reference/react/useOptimistic
- MDN, View Transition API — https://developer.mozilla.org/en-US/docs/Web/API/View_Transition_API
- MDN, @starting-style — https://developer.mozilla.org/en-US/docs/Web/CSS/@starting-style
- Chrome, skeleton guide — https://developer.chrome.com/docs/modern-web-guidance/guides/ui-components/skeleton
- Roselli, Defining toast messages — https://adrianroselli.com/2020/01/defining-toast-messages.html — 2020-01
- Roselli, skeleton page (fetched in check pass; exact URL not passed to the merge) — adrianroselli.com
- web.dev, same-document view transitions Baseline — https://web.dev/blog/same-document-view-transitions-are-now-baseline-newly-available — 2025-10-16
- Chrome, same-document view transitions page (fetched in check pass; exact URL not passed to the merge)
- WebKit bug 274739 — https://bugs.webkit.org/show_bug.cgi?id=274739 — 2024-05
