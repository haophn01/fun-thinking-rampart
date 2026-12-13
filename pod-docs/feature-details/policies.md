# Policy upload and link

## What it is
A policy library. Each policy keeps versioned files (with SHA-256) and is linked to the requirements it covers.

## How it works
- `POST /api/policies` creates the policy; `POST .../versions` uploads a file (same raw-body protocol, `readUpload` checks and the same file store as evidence: only `.csv .docx .jpeg .jpg .pdf .png .txt .xlsx`, and the bytes must really be that type, or 415 `file_refused`); `PUT .../requirements` replaces the whole set of linked requirements.
- **The virus check (sprint scan):** a policy upload is asked of the PC's antivirus exactly as an evidence upload is: a threat is refused (422 `upload_threat_found`), no answer is stored as not checked or refused by the admin's setting (409 `upload_not_checked`), and a policy file later found with a threat can't be downloaded (409 `file_threat_blocked`). See [virus check](virus-check.md).
- A refused file shows the api's message in the policy's alert (`failureText` in `usePolicies.ts`).
- **Migration tool (data-migration):** policy versions are moved the same way as evidence, with the same check before the copy and the read-back after it (see evidence). Policies have no CUI reference, so every policy file is moved and checked.
- Files go to the same file store as evidence: the bucket when the `S3_` settings are set, otherwise `STORAGE_PATH`, with the same hash checks and 500 answers (see evidence).
- Each change writes an audit event in the same transaction.
- The Policies page shows the latest file with its hash and "N requirements linked".
- Files: `apps/api/src/policies/`, `apps/web/src/pages/policies/`; the SSP export reads policies for its per-requirement text.
- Example: tick a requirement, Save, reload: "1 requirement linked" with the box still ticked.

## Why it's this way
- Same storage interface as evidence, so one later change adds encryption for both.
- Links are a full-set replace, so the UI and the server can't drift.

## Watch out
- Evidence uses "KiB" and Policies uses "KB" for file sizes (two `formatSize` copies; queued as someday cleanup).
- Policy files are not CUI-checked: V1 isn't approved for CUI.
- Markdown (`.md`) policies can't be uploaded any more; save them as `.txt`. Policy files stored before the guard keep working.

## History
- 2026-11-25 · plan cmmc-l2-grc · built (poam-evidence sprint, PRs #8 and #9) · [report](../reports/cmmc-l2-grc.html)
- 2026-11-27 · plan security-hardening · uploads checked by content and `file_refused` shown on the policy (sec-integrity sprint, U2)
- 2026-11-27 · plan security-hardening · plan complete: byte-based upload checks merged to main · [report](../reports/security-hardening.html) · [PR #45](https://github.com/haophn01/fun-thinking-rampart/pull/45)
- 2026-11-29 · plan postgres-object-storage · files in the S3 bucket when the `S3_` settings are set, with the same hash-checked reads as evidence (object-storage sprint, A1 and W1)
- 2026-11-29 · plan postgres-object-storage · the migration tool moves policy files into the bucket with the same refusal as evidence (data-migration sprint, wave 1, PR #76)
- 2026-11-29 · plan postgres-object-storage · plan complete: files in the bucket, and the human's files moved and checked by SHA-256 · [report](../reports/postgres-object-storage.html) · [PR #81](https://github.com/haophn01/fun-thinking-rampart/pull/81)
- 2026-12-12 · plan installer-ux · sprint scan: policy uploads asked of the PC's antivirus and blocked downloads (U1, wave 2), the upload tracker and the version marks (W1, wave 3); docs (X1). See [virus check](virus-check.md)
- 2026-12-13 · plan responsive · sprint responsive: create and link failures say so inline and in Recent; rows fade in and out; waits show a placeholder; docs (X1)
