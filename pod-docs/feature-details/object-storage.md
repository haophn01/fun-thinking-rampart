# Object storage

## What it is

Evidence and policy files live in an S3-compatible bucket, so the server keeps no files. RustFS stands in for S3 in development and CI; Cloudflare R2 or Tigris is planned for production. Without the `S3_` settings, local mode keeps using the `STORAGE_PATH` folder.

## How it works

- `apps/api/storage/select.ts` picks the bucket whenever the `S3_` settings are set, in any mode. Hosted mode requires them (`hosted-needs-object-store`) and requires https (`hosted-s3-https`).
- At start, the api sends one signed HEAD of the bucket, after the startup rules and before Postgres. A wrong key, bucket or endpoint exits 1 with its reason. The api then logs `file store opened` (store, bucket, endpoint origin; never a key).
- `apps/api/storage/s3.ts` makes three kinds of request (PUT object, GET object, HEAD bucket) over `fetch`, signed by `sigv4.ts` on `node:crypto`. No S3 SDK is a dependency.
- A file is the object `files/<sha256>`, path-style. A write is one PUT signed with the body's SHA-256, so the bucket refuses a body that changed on the way. A read is checked against the SHA-256 it was asked for.
- Each request has bounded retries and 20 s per attempt, body included.
- **Outage and tampering are different answers.** A changed or missing object is a 500 `file_integrity_failed`. A bucket that is down, a body that breaks off, or an unexpected answer is a 500 `internal_error`.
- Example: upload a PDF and the card shows its SHA-256. Download it and the bytes match. Change the object in the bucket and the next download fails with `file_integrity_failed`.
- Tests: `apps/api/storage/*.test.ts` (injected-fetch tests on both OSes; live RustFS suites on ubuntu with `TEST_S3_*`).

## Why it's this way

- In-repo SigV4, because three requests don't justify about 100 SDK packages. [decision](../decisions.md#2026-11-29--the-s3-client-is-in-repo-sigv4-on-nodecrypto-and-fetch-no-dependency-object-storage-a1)
- Content addressing, so equal bytes share one object and a write can repair a changed one. [decision](../decisions.md#2026-11-29--objects-are-filessha256-path-style-each-write-is-one-signed-put-each-read-is-hash-checked-object-storage-a1)
- No fallback to the folder on a miss: that is two sources of truth, and hosted must never read the folder. [decision](../decisions.md#2026-11-29--the-bucket-whenever-the-s3_-settings-are-set-checked-at-start-the-production-keys-permissions-object-storage-w1)
- RustFS, because MinIO's community images are gone. [decision](../decisions.md#2026-11-28--rustfs-replaces-minio-as-the-dev-and-ci-s3-stand-in-human)

## Watch out

- Switching an install to the bucket leaves its `STORAGE_PATH` files unread until the migration tool copies them. They read as `file_integrity_failed` meanwhile. Nothing is deleted.
- The app never deletes a file. Whoever holds the S3 keys can replace or delete one: reads refuse it, but nothing restores it. Back up the bucket with the database and the key. No encryption header is sent.
- Production key: PutObject, GetObject and HeadBucket on its one bucket. Without HeadBucket startup fails. A key without ListBucket may get a 403 for a missing object on AWS S3, which reads as `internal_error`. Check R2 and Tigris. A 25 MiB upload needs about 10.5 Mbit/s to meet the 20 s limit. Bucket versioning is queued.
- The S3 suites and hosted e2e run on ubuntu only. On the human's machine a Norton shield re-signs loopback TLS ([known issue](../known-issues/norton-loopback-tls.md)).

## History

- 2026-11-29 · plan postgres-object-storage · the S3 store, SigV4, hash-checked reads, RustFS in dev and CI (object-storage, PR #70)
- 2026-11-29 · plan postgres-object-storage · the app keeps its files in the bucket and checks it at startup (object-storage, PR #73); startup lines (PR #76)
- 2026-11-29 · plan postgres-object-storage · plan complete: the human's files moved to the bucket · [report](../reports/postgres-object-storage.html) · [PR #81](https://github.com/haophn01/fun-thinking-rampart/pull/81)
