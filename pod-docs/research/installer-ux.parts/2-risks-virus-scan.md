# Research: Virus scanning of uploaded files in Rampart (risks angle)

_Generated: 2026-12-12 · Depth: standard · Researchers: 1 · Searches: 6 · Pages read: 16 fetched (13 returned usable content; the NIST 800-171r2 PDF and a ClamAV FAQ URL returned nothing usable). Over the single-angle budget of 6 searches and 5 reads, because the brief listed about 10 sub-risks._

**Assumptions:** Focus is `risks` only, so there is no market survey of existing products. Rampart would call `MpCmdRun.exe` (or the Defender PowerShell module) from the Node service, running as a non-admin service account on Windows 10/11 Home or Pro, with no Defender for Endpoint onboarding and no domain or Intune. "Passive mode" is read per Microsoft's docs. Items marked "(own idea)" or "(inference)" are mine, not from a page.

## What exists
| Name | Link | What it does | Alive? | License | How close to the idea |
|------|------|--------------|--------|---------|-----------------------|
| MpCmdRun.exe custom scan | [MS Learn](https://learn.microsoft.com/en-us/defender-endpoint/command-line-arguments-microsoft-defender-antivirus) | `-Scan -ScanType 3 -File <path>` scans one file or folder. Exit 0 = clean or remediated, 2 = malware not remediated or scan error. `-DisableRemediation` takes no action and writes no event log entry, and the detection appears in the command output. | Documented page updated 2026-12-05 | Part of Windows | Closest fit: no new install, local only |
| ClamAV | [README](https://raw.githubusercontent.com/Cisco-Talos/clamav/main/README.md) | Open-source scanner with MSI/ZIP Windows builds | Active upstream | GPLv2 | Would be a new install or bundled binary, and it needs signature updates |
| Windows Security Center WMI (`root/SecurityCenter2` `AntiVirusProduct`) | [OPSWAT article](https://www.opswat.com/blog/windows-security-center-fooling-wmi-consumers) | Lists registered AV products with a `productState` number | Old (2013 article) | n/a | Detection aid only; weak (see Gaps) |

## Gaps and angles

**Does MpCmdRun work when Defender is off, passive, or replaced?**
- On Windows 10 or newer, Defender goes passive automatically when a non-Microsoft antimalware product is installed and registered. Passive mode "disables Microsoft Defender Antivirus scheduled scans unless specific configurations are applied". Microsoft's passive-mode page lists device onboarding to Defender for Endpoint as a prerequisite. — [passive mode](https://learn.microsoft.com/defender-endpoint/microsoft-defender-passive-mode)
- no evidence found, from Microsoft pages, that `MpCmdRun -Scan` still works on demand in passive mode or with the service disabled. The only related hint is the error `0x800106BA` ("The Microsoft Defender Antivirus service is disabled") for `-ValidateMapsConnection`, and `-WdEnable` exists to re-enable Defender. This needs a hands-on test on a VM with a third-party AV. — [MpCmdRun](https://learn.microsoft.com/en-us/defender-endpoint/command-line-arguments-microsoft-defender-antivirus)
- A community thread reports non-onboarded machines with third-party AV show "Not running" rather than "Passive". This is unofficial. — search lead only; the thread was not fetched, so I treat it as unverified.

**Detection of Defender state**
- `Get-MpComputerStatus` exposes `AMRunningMode` (Normal / Passive / EDR Block Mode), `AMServiceEnabled`, `AntivirusEnabled`, `RealTimeProtectionEnabled`, `AntivirusSignatureAge`, `IoavProtectionEnabled`. — [passive mode](https://learn.microsoft.com/defender-endpoint/microsoft-defender-passive-mode), [cmdlet](https://learn.microsoft.com/en-us/powershell/module/defender/get-mpcomputerstatus)
- Microsoft says do not stop or modify `wscsvc`, `WinDefend`, `MsMpEng`. — [passive mode](https://learn.microsoft.com/defender-endpoint/microsoft-defender-passive-mode)
- Security Center's `productState` values "are undocumented" and WMI consumers can be spoofed with a MOF file (needs admin to write). Third-party products register through a private API. Use it to name the product ("Sophos is registered"), never as a health verdict. — [OPSWAT](https://www.opswat.com/blog/windows-security-center-fooling-wmi-consumers)
- no evidence found: whether a non-admin service account can read `Get-MpComputerStatus` or `root/SecurityCenter2`. The OPSWAT article shows ordinary WQL reads with no admin mention, but that is not proof for a service account. Test it.

**Permissions**
- Microsoft says to run MpCmdRun "in an elevated Command Prompt". The one error example given (`hr=80070005`) is for `-ValidateMapsConnection`, not `-Scan`. no evidence found that a custom `-Scan -File` works from a non-admin service account. Must be tested as the real service account. — [MpCmdRun](https://learn.microsoft.com/en-us/defender-endpoint/command-line-arguments-microsoft-defender-antivirus)
- `Set-MpPreference` (changing cloud settings) also needs an elevated session. The Rampart service should therefore only read these settings, never change them. — [cloud protection config](https://learn.microsoft.com/en-us/defender-endpoint/cloud-protection-configure)

**Cloud submission of CUI (the big one)**
- Cloud protection is on by default, and the default sample setting is "Send safe samples automatically". "Safe" means types not commonly holding PII (`.bat`, `.scr`, `.dll`, `.exe`). Files likely to contain PII prompt the user. Office documents with macros are only submitted if "Send all samples automatically" is chosen. So under the defaults, a CUI Word or PDF file is not auto-uploaded, but an executable is. — [sample submission](https://learn.microsoft.com/en-us/defender-endpoint/cloud-protection-microsoft-antivirus-sample-submission)
- Even with "Do not send", metadata is sent for detections, and block-at-first-sight is disabled. The metadata includes hashes, file name and size, and hashed paths; Microsoft says filenames are hashed and no PII is included. In Windows 10/11, "Basic" and "Advanced" MAPS reporting are the same level. — [sample submission](https://learn.microsoft.com/en-us/defender-endpoint/cloud-protection-microsoft-antivirus-sample-submission), [cloud protection config](https://learn.microsoft.com/en-us/defender-endpoint/cloud-protection-configure)
- `-DisableRemediation` is documented as not applying actions or writing event log entries. It says nothing about sample submission. no evidence found that an on-demand scan can avoid submission by itself. The only documented controls are the machine-wide settings `MAPSReporting` and `SubmitSamplesConsent`. — [MpCmdRun](https://learn.microsoft.com/en-us/defender-endpoint/command-line-arguments-microsoft-defender-antivirus)
- Microsoft treats samples as customer data, with geography and retention honoured per Defender for Endpoint onboarding. A standalone small shop has no such onboarding. — [sample submission](https://learn.microsoft.com/en-us/defender-endpoint/cloud-protection-microsoft-antivirus-sample-submission)
- Turning submission off "lowers the protection state"; tamper protection can ignore changes to these settings. Rampart should not change them for the customer. It should detect and report them (`Get-MpPreference | Select MAPSReporting, SubmitSamplesConsent`). — [cloud protection config](https://learn.microsoft.com/en-us/defender-endpoint/cloud-protection-configure)
- no evidence found: an official Microsoft statement on whether CUI files may be auto-submitted. This is a C3PAO / counsel question.

**Races with real-time protection**
- Real-time AV can delete or quarantine files a scanning tool is working on, giving "file does not exist" scan failures. OPSWAT's fix is excluding the temp upload path, which a CMMC shop may not want to do. — [OPSWAT KB](https://www.opswat.com/docs/mdcore/v5.24.0/knowledge-base/how-to-mitigate-scan-failures-in-metadefender-core-triggered-by-)
- When Defender queries the cloud it blocks the file for 10 seconds by default (extendable to 60 s), so a read in that window may fail or stall. — [cloud block timeout](https://learn.microsoft.com/en-us/defender-endpoint/configure-cloud-block-timeout-period-microsoft-defender-antivirus)
- Passive mode: "Passive mode disables ... scheduled scans" and a third-party AV also does its own on-access handling. Both paths can quarantine the file. — [passive mode](https://learn.microsoft.com/defender-endpoint/microsoft-defender-passive-mode)

**Timeouts and size**
- Custom scans default to a 1-day timeout (max 30); `-CpuThrottling` defaults to 50%. These are not suited to a per-upload request. Rampart needs its own kill timer and a size cap. — [MpCmdRun](https://learn.microsoft.com/en-us/defender-endpoint/command-line-arguments-microsoft-defender-antivirus)
- `-DisableRemediation` scans archives. Deep archives and large files raise scan time (inference).

**False positives on macro documents**
- Cloud blocking level High / High+ / Zero tolerance "increases the chance of false positives". That is a customer-set Defender setting. — [cloud protection config](https://learn.microsoft.com/en-us/defender-endpoint/cloud-protection-configure)
- no evidence found for a rate of false positives on Office macro files. Treat as an unknown to test with real shop documents.

**CMMC / NIST 800-171 expectations**
- 3.14.2 text: "Provide protection from malicious code at designated locations within organizational systems." Designated locations are system entry and exit points such as workstations and servers. Mechanisms include antivirus signatures. Rev 2 objectives (per a secondary site) are only that locations are identified and protection is provided there. — [StigViewer 3.14.2](https://www.stigviewer.com/controls/nist-800-171/3.14.2)
- 3.14.5 discussion (via a consultant's page): periodic scans of systems and real-time scans of files from external sources as downloaded, opened, or executed. That page does not say whether uploaded files count as "external sources", and itself asks whether to include them. — [Truyo 3.14.5](https://releases.truyo.com/si-l1-3-14-5-cmmc-assessment-discussions)
- Conclusion: nothing found requires per-upload scanning. Endpoint AV on the PC that stores the files probably satisfies the control by itself. A per-upload scan is defence in depth plus an assessment artifact, not a stated requirement. I did not read NIST's official 800-171A text (the PDF fetch returned binary), so this rests on secondary sources.

**ClamAV**
- ClamAV is GPLv2. UnRAR is loaded at run time because its license conflicts with GPLv2. — [ClamAV README](https://raw.githubusercontent.com/Cisco-Talos/clamav/main/README.md)
- The FSF says pipes, sockets and command-line arguments are normally communication between separate programs, but intimate data exchange can make a combined work. It is a legal question and "not legal advice". Calling a separately installed or shipped `clamscan.exe` as a child process is the lower-risk shape. Linking libclamav would not be. — [GPL FAQ](https://www.gnu.org/licenses/gpl-faq.en.html)
- I could not verify from a fetched page whether GPLv2-only code is compatible with AGPL-3.0 in one combined work (the FAQ page was truncated before that answer). Do not assume it.
- FreshClam needs internet access. It returns 429 when rate limited, and explicitly blocks scripted curl/wget. Offline distribution is only hinted at via cvdupdate; I found no air-gap procedure. — [FreshClam FAQ](https://docs.clamav.net/faq/faq-freshclam.html), [signature management](https://docs.clamav.net/manual/Usage/SignatureManagement.html)
- It breaks "no new install" and "files never leave the PC" only partly: signatures come in, no files go out. It still adds a binary and a scheduled updater.

## Best practices
- Read-only detection, never change AV settings. Report `AMRunningMode`, `AntivirusEnabled`, `RealTimeProtectionEnabled`, signature age, and `MAPSReporting`/`SubmitSamplesConsent`, so the customer decides. — [cloud protection config](https://learn.microsoft.com/en-us/defender-endpoint/cloud-protection-configure), [passive mode](https://learn.microsoft.com/defender-endpoint/microsoft-defender-passive-mode)
- Do not stop or tamper with Defender services. — [passive mode](https://learn.microsoft.com/defender-endpoint/microsoft-defender-passive-mode)
- Scan custom targets with `-ScanType 3 -File <path> -DisableRemediation` so the app, not Defender, decides what happens to the file, and parse exit codes 0 and 2. Use `-ReturnHR` for detail. — [MpCmdRun](https://learn.microsoft.com/en-us/defender-endpoint/command-line-arguments-microsoft-defender-antivirus)
- Use `Get-MpComputerStatus` for Defender and Security Center only for a vendor name. — [OPSWAT](https://www.opswat.com/blog/windows-security-center-fooling-wmi-consumers)
- Run an external scanner as a separate process, not linked. — [GPL FAQ](https://www.gnu.org/licenses/gpl-faq.en.html)
- Keep uploads in a staging folder until scanned and allow for locks and deletion by real-time AV (retry, treat "vanished" as a distinct state). — [OPSWAT KB](https://www.opswat.com/docs/mdcore/v5.24.0/knowledge-base/how-to-mitigate-scan-failures-in-metadefender-core-triggered-by-), [cloud block timeout](https://learn.microsoft.com/en-us/defender-endpoint/configure-cloud-block-timeout-period-microsoft-defender-antivirus)

## Ideas to consider
- (own idea) Four stored scan states per file: `clean`, `infected`, `not_scanned` (with reason), `scan_error`. Never show "clean" when no scan ran. Grows from the passive/disabled-Defender gap.
- (own idea) "Protection status" panel on the admin page: Defender mode, real-time on/off, signature age, registered third-party AV name, cloud/sample submission setting, with plain-English text. Grows from the detection gap.
- (own idea) CUI-aware warning: if `SubmitSamplesConsent` is "Send all samples" (value 3) or cloud protection is on, show a notice that Defender may upload suspicious files, and let the admin acknowledge it. Grows from the cloud submission gap. Pairs with a note for the SSP.
- (own idea) Fail-closed for files flagged `infected` and for `scan_error`; fail-open-with-visible-flag for "no scanner available" (file stored but marked `not_scanned`, downloadable only after an admin acknowledges). Reason: a hard block would stop a small shop from uploading evidence on a PC where it is covered by a third-party AV.
- (own idea) Log each scan to the app's audit trail (file hash, result, scanner, signature version) as assessor evidence for 3.14.2.
- (own idea) Skip ClamAV in v1. It conflicts with the no-install constraint and needs internet signature updates and a legal review for AGPL. Re-evaluate only as an opt-in.
- (own idea) Do not hold the upload request open. Accept, mark `pending`, scan in a worker with a short timeout and a size cap, and expose the status.

## Questions for the plan
- Fail open or closed when no scanner works? — why it matters: passive mode with a third-party AV may leave MpCmdRun unusable (no evidence either way), and a hard block would block evidence uploads in shops where it is fine — options: A closed (reject) / B open with `not_scanned` flag and admin acknowledgement / C open, admin-configurable per policy type
- Does MpCmdRun `-Scan -File` work for the non-admin service account, in each of Defender-on, passive, and off? — why it matters: the docs say elevated, and no page covers passive — options: A test on a VM matrix before planning / B run the scan as a separate elevated helper task (adds attack surface) / C use the service-account install as LocalSystem
- How should Rampart handle cloud submission of CUI? — why it matters: default is safe-samples-only, but any customer with "all samples" uploads documents to Microsoft; no official statement on CUI — options: A detect and warn only / B require admin acknowledgement and write it into the SSP template / C tell customers to disable it, with exact instructions (needs elevation, and tamper protection can block it)
- Is per-upload scanning a product requirement or a "nice to have"? — why it matters: sources show 3.14.2/3.14.5 are endpoint-level and ambiguous about uploads — options: A feature with an honest status page / B skip, rely on endpoint AV and document it / C ask a C3PAO
- What happens when Defender removes a file mid-write or mid-scan? — why it matters: real-time AV can delete files and the scanner then reports "not found" — options: A stage to a temp folder and retry / B treat vanished as `infected-by-AV` and tell the user / C ask customers to exclude the staging folder (weakens protection)
- What are the scan limits? — why it matters: default Defender timeout is 1 day, not suited to uploads — options: A 60 s timeout and 100 MB cap / B async worker with a long timeout / C archive depth limits

## Suspect pages
- none

## Sources
- Use the command line to manage Microsoft Defender Antivirus — https://learn.microsoft.com/en-us/defender-endpoint/command-line-arguments-microsoft-defender-antivirus — updated 2026-12-05
- Cloud protection and sample submission — https://learn.microsoft.com/en-us/defender-endpoint/cloud-protection-microsoft-antivirus-sample-submission — updated 2026-12-05
- Defender Antivirus passive mode — https://learn.microsoft.com/defender-endpoint/microsoft-defender-passive-mode — updated 2026-12-05
- Configure cloud protection — https://learn.microsoft.com/en-us/defender-endpoint/cloud-protection-configure — updated 2026-11-17
- Configure cloud block time-out — https://learn.microsoft.com/en-us/defender-endpoint/configure-cloud-block-timeout-period-microsoft-defender-antivirus — updated 2026-12-05
- Get-MpComputerStatus — https://learn.microsoft.com/en-us/powershell/module/defender/get-mpcomputerstatus — 2025-05-14
- NIST 800-171 v2 3.14.2 (StigViewer) — https://www.stigviewer.com/controls/nist-800-171/3.14.2 — undated
- SI.L1-3.14.5 discussion (Truyo) — https://releases.truyo.com/si-l1-3-14-5-cmmc-assessment-discussions — undated
- Windows Security Center, fooling WMI consumers (OPSWAT) — https://www.opswat.com/blog/windows-security-center-fooling-wmi-consumers — 2013
- OPSWAT MetaDefender: scan failures from real-time protection — https://www.opswat.com/docs/mdcore/v5.24.0/knowledge-base/how-to-mitigate-scan-failures-in-metadefender-core-triggered-by- — undated
- ClamAV README — https://raw.githubusercontent.com/Cisco-Talos/clamav/main/README.md — undated
- ClamAV FreshClam FAQ — https://docs.clamav.net/faq/faq-freshclam.html — undated
- ClamAV signature management — https://docs.clamav.net/manual/Usage/SignatureManagement.html — undated
- GNU GPL FAQ — https://www.gnu.org/licenses/gpl-faq.en.html — undated
