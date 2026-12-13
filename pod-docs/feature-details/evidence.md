# Evidence upload and CUI refusal

## What it is
Evidence items linked to objectives. Each item holds file versions with a SHA-256. An item flagged "contains CUI" holds a reference to where the file really lives, or, when an admin has turned on CUI files, the file itself, stored sealed (see [CUI files](cui-files.md)).

## How it works
```mermaid
flowchart TD
  U[POST /api/evidence/:id/versions] --> R{readUpload: name, type, size, content}
  R -- refused --> Q[400 / 413 / 415, nothing stored]
  R -- ok --> F{item contains CUI?}
  F -- yes --> O{CUI files on?}
  O -- no --> X[409 cui_file_refused]
  O -- yes --> P[putSealed: AES-256-GCM, stored under the sealed bytes' hash]
  F -- no --> S[file store put: S3 object or folder, by hash]
  S --> V[evidence_version row: key, sha256, size, audit event]
  P --> V
```
- **CUI files (sprint cui-and-open):** a file sent to a CUI item is sealed when CUI files are on, and refused with 409 `cui_file_refused` when they are off ("This item contains CUI, and CUI files are off, so it holds no file. Record where the file lives instead, or an admin can turn CUI files on."). A sealed version has `contains_cui` true, a `file_name`, and a `storage_key` (the sealed bytes' hash) that differs from its `sha256` (the plaintext's, which the card shows). Its download is hash-checked, opened with `getSealed`, and sent with `cache-control: no-store`. Files of an item that is not CUI are stored plain, as always. The sealed store, the setting and the screens are in [CUI files](cui-files.md).
- **Migration tool (data-migration):** the files move before Postgres is written. Each evidence or policy version's file is put in the bucket under its SHA-256, read back and compared byte for byte, as an upload is. Before that, every stored file is checked against its version row: a missing, unreadable, wrong-size or changed file refuses the run and is named (up to 50 are listed), and nothing is written. The tool predates CUI files and knows no sealed file, so it isn't made for a source that holds one. After the commit each object is read back once more.
- **The virus check (sprint scan):** after `readUpload` and the CUI check, and before anything is stored, the bytes (a CUI file's plaintext, before sealing) are asked of the PC's antivirus. A threat is 422 `upload_threat_found` and a `refused_upload` record, nothing stored; no answer is stored as not checked, or 409 `upload_not_checked` when an admin turned refusing on. Each version shows its `scan`, and a file later found with a threat answers 409 `file_threat_blocked` on download. See [virus check](virus-check.md).
- Uploads are a raw `application/octet-stream` body with the name in `x-file-name` (`uploads/upload.ts`).
- `readUpload` checks, in order: an octet-stream body (415), the name header (400), `sanitizeFileName` (bidi and zero-width characters removed, `< > : " | ? *` as `_`, a `_` before a Windows device name; nothing left gives 400), the extension (415 `unsupported_file_type`; only `.csv .docx .jpeg .jpg .pdf .png .txt .xlsx`), empty (400), size (413), then the content (415 `file_refused`, `uploads/file-check.ts`): the bytes must really be that type, .docx and .xlsx pass the zip guard (no macros, no encryption, at most 1,000 parts, 100 MiB and 100:1), and .txt/.csv must be UTF-8 text with no control characters or web markup. The sanitized name is what is stored, returned, downloaded and audited.
- The refusal's message is `fileRefusedMessage` (for a renamed program: "This file's contents aren't a real PDF file. It looks like a program."), and `details` carries `{ reason, extension, detected? }`. The web shows the message as it is.
- Files sit in the bucket as `files/<sha256>` when the `S3_` settings are set (then `STORAGE_PATH` is never read), and otherwise at `<STORAGE_PATH>/<first 2 hex>/<sha256>`, written to `tmp/` then renamed, so a reader never sees half a file. The database holds only key, hash, size and version. Either way a download is hashed again: a missing or changed file is 500 `file_integrity_failed`, and a bucket that can't answer is 500 `internal_error`, never `file_integrity_failed`. A failed upload stores no version and no event.
- References (`POST .../references`) are accepted only on CUI-flagged items, whether CUI files are on or off.
- Files: `apps/api/src/evidence/`, `apps/api/storage/`, `apps/web/src/pages/evidence/`. The web offers "Add file" on a CUI item only while CUI files are on (a failed read of the setting counts as off), and shows the 409's words as they are.
- Example: the download is byte-identical, and the card shows the full 64-hex SHA-256.
- **Motion (sprint morph):** each card's content sits in one `OpenBox` (`look/ListMotion.tsx`, class `rp-open`, 220 ms); **Details** and **Hide details** toggle inside `startTransition`, so the card eases open and shut, and `aria-expanded` follows. Only that card's box moves. Uploads still wait for the server.

## Why it's this way
- CUI files are an option, off by default, because holding CUI changes what an assessor must scope (see [CUI files](cui-files.md)). The sealed store sits on the `FileStore` interface, so it works over the folder and the bucket alike.
- Content-addressed storage dedupes identical bytes. A sealed CUI file isn't deduplicated, because each one gets a random nonce.

## Watch out
- `containsCui` can't change after creation.
- A whitespace-only `STORAGE_PATH` is refused at startup; an empty one means the default.
- With the `S3_` settings set, files left in the old `STORAGE_PATH` folder read as missing (500 `file_integrity_failed`) until they are copied into the bucket; `corepack pnpm migrate:sqlite-to-postgres` copies them into the bucket (see How it works).
- Hosting CUI needs FedRAMP Moderate equivalency (DFARS 252.204-7012); not done. CUI files are for a shop's own computer, as a CUI Asset in its own assessment, not for a hosted Rampart.
- A sealed file is ciphertext at rest, so Defender's real-time protection can't scan it. The checklist says to scan a file before adding it; the virus check also asks the antivirus about the plaintext before sealing and in each re-check ([virus check](virus-check.md)).
- Turning CUI files off keeps the files already held readable; it only refuses new ones.
- The content check runs before the CUI check, so a fake file to a CUI item is 415 `file_refused`, not 409.
- Files stored before the guard are never re-checked: they still list, download byte-identical and link as diagrams. Tests seed them with `h.seedFileVersion`, since an upload of those bytes is refused now.
- The web's pre-check (`uploadProblem`) checks only the name and size; the content verdict comes from the api.

## History
- 2026-11-25 · plan cmmc-l2-grc · built (poam-evidence sprint, PRs #7 to #9) · [report](../reports/cmmc-l2-grc.html)
- 2026-11-27 · plan security-hardening · uploads checked by content: the allowed list narrowed to eight types, `file_refused`, the zip guard and sanitized names (sec-integrity sprint, U2)
- 2026-11-27 · plan security-hardening · plan complete: byte-based upload checks merged to main; a .txt starting <body><script> is still accepted (queued, someday) · [report](../reports/security-hardening.html) · [PR #45](https://github.com/haophn01/fun-thinking-rampart/pull/45)
- 2026-11-29 · plan postgres-object-storage · files in the S3 bucket when the `S3_` settings are set, with hash-checked reads and the 500 answers above (object-storage sprint, A1 and W1)
- 2026-11-29 · plan postgres-object-storage · the migration tool moves the stored files into the bucket and refuses one that is lost or changed (data-migration sprint, wave 1, PR #76)
- 2026-11-29 · plan postgres-object-storage · plan complete: files in the bucket, and the human's files moved and checked by SHA-256 · [report](../reports/postgres-object-storage.html) · [PR #81](https://github.com/haophn01/fun-thinking-rampart/pull/81)
- 2026-12-04 · plan self-hosted-foundation · sprint cui-and-open: a CUI item can hold a sealed file while CUI files are on (C1, migration 0003), with its screens (W1); docs (X1)
- 2026-12-12 · plan installer-ux · sprint scan: every upload asked of the PC's antivirus, threats refused, blocked downloads (U1, wave 2), the upload tracker and the version marks (W1, wave 3); docs (X1). See [virus check](virus-check.md)
- 2026-12-13 · plan responsive · sprint responsive: upload, create and link failures say so inline and in Recent; rows fade in and out; waits show a placeholder; docs (X1)
- 2026-12-13 · plan installer-ux · sprint morph: an evidence card eases open on Details and shut on Hide details (C1); docs (X1)
