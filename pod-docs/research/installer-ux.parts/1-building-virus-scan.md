# Research: Virus scanning of uploaded files in Rampart (angle: building)

_Generated: 2026-12-12 · Depth: standard · Researchers: 1 · Searches: 6 · Pages read: 8_

**Assumptions:** Defender is present and active on the shop PC (Windows 10/11 default); the shop has no third-party AV. Rampart's service account is not LocalSystem (WinSW service account). Findings are on the "building" angle only. Dev/CI on Linux uses a fake scanner.

## What exists
| Name | Link | What it does | Alive? | License | How close to the idea |
|------|------|--------------|--------|---------|-----------------------|
| MpCmdRun.exe custom scan | [MS Learn](https://learn.microsoft.com/en-us/defender-endpoint/command-line-arguments-microsoft-defender-antivirus) | `-Scan -ScanType 3 -File <p> -DisableRemediation` scans one file or folder with Defender. Archives are scanned, exclusions ignored, no action taken, and detections print to the command output. Exit 0 = clean (or remediated); 2 = malware not remediated OR scanning errors. `-ReturnHR` returns the real HRESULT. | Doc updated 2026-12-05 | Ships with Windows | Closest fit to the no-install rule |
| AMSI (`AmsiScanBuffer`) | [MS Learn](https://learn.microsoft.com/en-us/windows/win32/api/amsi/nf-amsi-amsiscanbuffer) | In-process call: pass a buffer, length and content name; the registered AV provider answers. Needs Windows 10 desktop apps and amsi.dll. | Doc dated 2024-02 | Windows API | Works, but needs a native addon or PowerShell. Buffer-based. |
| Meziantou.Framework.Win32.Amsi (.NET wrapper) | [article](https://www.meziantou.net/using-windows-antimalware-scan-interface-in-dotnet.htm) | Shows the AMSI flow (context, session, read bytes, IsMalware). EICAR returns true. | no evidence found | no evidence found | Reference for a Node addon design |
| ClamAV | [private mirror docs](https://docs.clamav.net/appendix/CvdPrivateMirror.html) | Open-source engine. freshclam updates signatures. A private mirror is supported (cvdupdate or freshclam on a mirror host, any web server with HTTP Range support). | Docs current | no evidence found on a fetched page (GPL-2 is only a search-result claim) | Meets the AV need but adds a daemon, signatures and an update path |
| Nextcloud Antivirus app | [admin docs](https://docs.nextcloud.com/server/stable/admin_manual/configuration_server/antivirus_configuration.html) | ClamAV via clamd socket, clamd over network, or clamscan per file. Scans during upload. | Docs current | no evidence found | Best-documented pattern for "how self-hosted apps do it" |

## Gaps and angles
- MpCmdRun docs say to run it from an elevated prompt (shown for ValidateMapsConnection, which fails with `hr=80070005` when not elevated). Whether `-Scan -ScanType 3` works from a non-admin service account is **not documented**: no evidence found. It must be tested on a real shop-like machine. — [MS Learn](https://learn.microsoft.com/en-us/defender-endpoint/command-line-arguments-microsoft-defender-antivirus)
- Exit code 2 conflates "malware found" with "scanning errors", so a scan failure can look like a detection. `-ReturnHR`, or parsing the output, is needed to tell them apart. — [MS Learn](https://learn.microsoft.com/en-us/defender-endpoint/command-line-arguments-microsoft-defender-antivirus)
- Concurrency: a Q&A report has a SYSTEM service calling this exact command. About 70% of calls failed with exit 2 when run in parallel. It did not reproduce one-at-a-time or under a regular user account. No accepted answer. Serialize scans (queue of 1) until proven otherwise. — [MS Q&A](https://learn.microsoft.com/en-us/answers/questions/1164115/windows-defender-command-line-tool-(mpcmdrun-exe))
- MpCmdRun location: the newest folder under `%ProgramData%\Microsoft\Windows Defender\Platform\`, else `%ProgramFiles%\Windows Defender`. It is not on PATH. Speed per file: no evidence found. — [MS Learn](https://learn.microsoft.com/en-us/defender-endpoint/command-line-arguments-microsoft-defender-antivirus)
- AMSI: the answering engine is whatever AV is registered, not necessarily Defender. Results of 16384–20479 are admin-blocked and not flagged by the wrapper's helper. Handle that range and any non-zero HRESULT as "scan failed". File-size limits: no evidence found. — [Meziantou](https://www.meziantou.net/using-windows-antimalware-scan-interface-in-dotnet.htm)
- ClamAV is a poor fit for the hard constraint. freshclam needs the internet or a private mirror host (a mirror needs a web server with Range support, and cvdupdate needs Python). A Windows install guide was not found (docs URL returned 404). Windows size: no evidence found. — [ClamAV mirror](https://docs.clamav.net/appendix/CvdPrivateMirror.html)
- ClamAV may report OK for password-protected archives and encrypted files; AlertEncrypted* options in clamd.conf flag them. Expect the same blind spot with Defender: no evidence found either way. — [Nextcloud](https://docs.nextcloud.com/server/stable/admin_manual/configuration_server/antivirus_configuration.html)
- Paperless-ngx, GitLab, Seafile, Immich, Mattermost: no evidence found of their scanning design (no page fetched).

## Best practices
- Scan before the file becomes visible. Nextcloud scans during upload. On detection it deletes the file, refuses the upload and logs the event. — [Nextcloud](https://docs.nextcloud.com/server/stable/admin_manual/configuration_server/antivirus_configuration.html)
- Rescan old files in the background after signature updates. Nextcloud's default is every 28 days, in three passes (unscanned, modified, outdated). — [Nextcloud](https://docs.nextcloud.com/server/stable/admin_manual/configuration_server/antivirus_configuration.html)
- Partial scans leave blind spots. Nextcloud's segment splitting can miss a signature that spans a boundary, and a prefix-only limit misses later malware. Scan the whole file. — [Nextcloud](https://docs.nextcloud.com/server/stable/admin_manual/configuration_server/antivirus_configuration.html)
- Per-file process start is slow. Nextcloud calls clamscan-per-upload "slow and not always reliable" and prefers a daemon. Expect a similar cost spawning MpCmdRun per file (my inference, not measured). — [Nextcloud](https://docs.nextcloud.com/server/stable/admin_manual/configuration_server/antivirus_configuration.html)
- Test with EICAR: a 68-byte string, with 184-byte and 308-byte zip variants for archive paths. Most AVs flag it, and the scanner may quarantine the file, so build it from the string at runtime. — [EICAR](https://www.eicar.org/download-anti-malware-testfile/)
- Scan with `-DisableRemediation`. It is documented as taking no action after detection, so Rampart decides quarantine or refuse. — [MS Learn](https://learn.microsoft.com/en-us/defender-endpoint/command-line-arguments-microsoft-defender-antivirus)

## Ideas to consider
- Define a `Scanner` interface returning `clean | infected(name) | error(reason)`, with a fake (EICAR bytes → infected) for Linux/CI and a `DefenderCli` implementation on Windows. Fail closed on `error`. — grows from the exit-2 ambiguity above
- Single-slot scan queue (concurrency 1) in front of MpCmdRun. — grows from the parallel-failure report ([MS Q&A](https://learn.microsoft.com/en-us/answers/questions/1164115/windows-defender-command-line-tool-(mpcmdrun-exe)))
- Quarantine folder inside the Rampart data dir with a status column ("pending scan / clean / blocked / scan unavailable"), so uploads are not lost when Defender is off. (own idea)
- Startup self-check: scan a runtime-built EICAR file as the service account and show the result on an admin page ("virus scanning: working / not available"). (own idea)
- Show "scanning unavailable" in the UI rather than silently passing when Defender is off or replaced. (own idea)
- Run the real Defender test as an optional Windows-only CI job or a manual release gate. (own idea)

## Questions for the plan
- Fail closed or open when Defender is missing, disabled or the scan errors? — why it matters: exit 2 mixes detection and errors. — options: block upload / accept and mark "unscanned" / admin setting
- Detection: quarantine for admin review or refuse outright? — why it matters: Nextcloud deletes and refuses; evidence files may need review. — options: refuse / quarantine / admin setting
- Is a spike proving MpCmdRun works from the non-admin service account a gate before building? — why it matters: no documentation covers it, and the SYSTEM-account report shows context-dependent failures. — options: spike on a clean Win 11 first / design a fallback (AMSI addon)
- CLI only (Defender), or also AMSI? — why it matters: AMSI needs a native addon or PowerShell, and asks whichever AV is registered. — options: CLI only / AMSI later / both
- Scan synchronously in the request, or accept then scan asynchronously? — why it matters: per-file latency is unmeasured. — options: sync with timeout / async with pending state
- Drop ClamAV for this product? — why it matters: it conflicts with "no new install, nothing hosted" since signatures need the internet or a mirror. — options: drop / optional advanced mode

## Suspect pages
- none

## Sources
- Use the command line to manage Microsoft Defender Antivirus — https://learn.microsoft.com/en-us/defender-endpoint/command-line-arguments-microsoft-defender-antivirus — updated 2026-12-05
- AmsiScanBuffer function — https://learn.microsoft.com/en-us/windows/win32/api/amsi/nf-amsi-amsiscanbuffer — 2024-02-22
- Antivirus scanner (Nextcloud admin manual) — https://docs.nextcloud.com/server/stable/admin_manual/configuration_server/antivirus_configuration.html — undated
- ClamAV private mirror — https://docs.clamav.net/appendix/CvdPrivateMirror.html — undated
- Using Windows AMSI in .NET (Meziantou) — https://www.meziantou.net/using-windows-antimalware-scan-interface-in-dotnet.htm — undated
- MS Q&A, MpCmdRun under SYSTEM — https://learn.microsoft.com/en-us/answers/questions/1164115/windows-defender-command-line-tool-(mpcmdrun-exe) — undated
- EICAR test file — https://www.eicar.org/download-anti-malware-testfile/ — undated
- ClamAV install packages — https://docs.clamav.net/manual/Installing/Packages.html — undated (no Windows content)
