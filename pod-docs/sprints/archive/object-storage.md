# Sprint: Object storage: the S3 file store, hash-checked reads, RustFS in CI and e2e

_From plan: pod-docs/plans/postgres-object-storage.md · Slug: object-storage · Status: complete · Generated: 2026-11-29 · Completed: 2026-11-29_

<!-- autopilot-run: started=2026-11-28T10:00:00-08:00 sprints=2 waves=2 -->

## Status board

| Wave | Slice | Title | Branch | PR | Status | Confidence | Depends on |
|------|-------|-------|--------|----|--------|------------|------------|
| 1 | A1 | S3 file store: SigV4 on node:crypto, hash-checked reads, bounded retries | object-storage-A1 | #70 | done | 40c35bc | — |
| 1 | E1 | e2e and CI on RustFS: the run's bucket, a TLS endpoint for the hosted server | object-storage-E1 | #70 | done | 40c35bc | — |
| 2 | W1 | The app keeps its files in the bucket: store choice, startup check, hosted rule, proof | object-storage-W1 | #73 | done | 254f531 | A1, E1 |
| 2 | D1 | Docs: the S3 settings, a local bucket in the Smoke recipe, feature details, decisions | object-storage-D1 | #73 | done | 254f531 | A1, E1 |

## Shared contract

Everything in the earlier contracts (pg-foundation and pg-port included) still holds, except where this section changes it.

### Where things stand (the plan is out of date here)
- **The file store is `apps/api/storage/`**, not the plan's `apps/api/src/files`.
  - **The interface:** `FileStore { put(bytes); get(key, sha256) }`, content-addressed: `key === sha256`, 64 lowercase hex.
  - **Errors:** `StorageError` has the kinds `missing | integrity | invalid_key`. The first two reach the client as 500 `file_integrity_failed`.
  - **Keys stay the SHA-256.** The plan's "keyed by owner, version and SHA-256" is out of date.
- **Nothing reads `config.s3`.** pg-foundation K1 validates it, but the app always uses the local folder.
- **RustFS, not MinIO** (decisions.md 2026-11-28):
  - **Compose:** `127.0.0.1:${RUSTFS_PORT:-5446}`, console `${RUSTFS_CONSOLE_PORT:-5447}`. Root `rampart` / `rampart-dev-secret`, region `us-east-1`, private bucket `rampart` from `rustfs-init`.
  - **CI:** verify runs it on ubuntu only, with `TEST_S3_*` and `TEST_S3_REQUIRED=true`. CI e2e has none, and the hosted e2e server's S3 settings are placeholders that nothing contacts.
- **Not here:**
  - the migration tool, `USER-GUIDE.md` and the human's app (data-migration)
  - an R2 or Tigris account (production-launch)
- **Queue:** no `BLOCKED` entry, and nothing folded in. The open entries are for data-migration, production-launch or someday, and the postgres.js crash entry waits for the lockfile to open.

### Decisions
1. **The S3 client is in-repo SigV4 on node:crypto, with Node's `fetch`.** No slice adds a dependency or touches `pnpm-lock.yaml`.
   - **Why:** the app needs three requests (PUT object, GET object, HEAD bucket) on fixed-shape names, and C1's signer already reproduces AWS's published example.
   - **Not chosen:**
     - `@aws-sdk/client-s3`: about a hundred transitive packages under every supply-chain gate, and its 2025 default upload checksums broke several S3-compatible stores until switched off.
     - aws4fetch or a similar signer: a lockfile change and a review, for code we already have.
   - **If RustFS refuses our signatures** and the cause can't be found, stop and queue it. Don't add a dependency.
2. **The bucket whenever `config.s3` is set, in any mode;** otherwise the local folder. That is local mode only, since hosted mode requires S3.
   - **At startup:** one signed HEAD of the bucket, after the startup rules and the key and before Postgres. A failure exits 1.
   - **Why:** a wrong key, bucket, region or endpoint shows at start, with its reason, not as a 500 on the first upload.
   - **Not chosen:**
     - failing on first use
     - a STORAGE_PATH fallback on a miss: two sources of truth, and hosted mode must never read the folder. The data-migration tool moves files.
3. **Objects are `files/<sha256>`, path-style:** `<endpoint>/<bucket>/files/<sha256>`, which RustFS, R2 and Tigris all take.
   - **Writes:** each `put` is one PUT signed with the body's SHA-256, so it is idempotent and repairs a changed object.
   - **Reads:** each read is hash-checked.
   - **Secrets and privacy:** no credential or signature in any error or log line. No presigned URL is made, and the bucket stays private.
4. **The S3 suites and the bucket-backed e2e run on ubuntu only,** because Windows CI has no S3 (this extends C1's decision). Windows e2e keeps the non-hosted servers on their run-folder stores, the Windows-sensitive ones, and skips the hosted checks.
   - **Why:**
     - The adapter is OS-independent HTTP, and its logic runs on both OSes through injected-fetch tests.
     - The human's Windows machine runs RustFS as a Linux container under Docker Desktop, so a native Windows RustFS would test a setup nobody runs. A Windows build of the pinned version is also unverified.
   - **Not chosen:** an in-process S3 double. It only proves the code agrees with itself.
5. **Every e2e server keeps its files in the run's bucket when there is one.** The hosted server reaches it over https, through a TLS endpoint its spec starts in front of RustFS. The run makes the certificate, and the server trusts it through `NODE_EXTRA_CA_CERTS`.
   - **Why:**
     - Hosted mode refuses http (`hosted-s3-https`).
     - The endpoint passes the bytes through unchanged, so the Host header and the signature still match.
     - No TLS switch enters the app.
6. **Data-migration needs no row rewrite:** `put` answers exactly what the local store answers for the same bytes. The tool can `put` each file, then `get(key, sha256)` it.
   - **An install with files still in STORAGE_PATH** reads them as missing once it sets `S3_*`, until they're uploaded. Nothing is deleted, and unsetting `S3_*` goes back.

### Conventions (everyone)
- **Ports:**
  - **Never:** 3800, the human's app or `apps/api/data/`, nor the reserved ranges 2679–3478, 3508–3707, 4442–4443, 5357, 13508, 50000–50059 and 50131. Check `netsh interface ipv4 show excludedportrange protocol=tcp` first.
  - **e2e:** `E2E_WEB_PORT=3810 E2E_AUTH_PORT=3811 E2E_LOOK_API_PORT=3812 E2E_HOSTED_PORT=3813 corepack pnpm e2e`.
  - **Postgres:** the Smoke recipe's portable one, with `-c max_connections=200`. A1 5441, E1 5442, W1 5443, D1 5444.
    - **For e2e (E1, W1):** after `initdb`, run `& "C:\Program Files\Git\usr\bin\openssl.exe" req -new -x509 -days 2 -nodes -subj "/CN=127.0.0.1" -keyout <data>\server.key -out <data>\server.crt`. Start with `-c ssl=on`, and set `TEST_DATABASE_TLS=true`.
  - **RustFS:** one compose project each. A1 `rampart-a1` on 5450/5451, E1 `rampart-e1` on 5452/5453, W1 `rampart-w1` on 5454/5455.
    - **Start (PowerShell):** `$env:RUSTFS_PORT='<api>'; $env:RUSTFS_CONSOLE_PORT='<console>'; docker compose -p <project> up -d --wait rustfs`, then `docker compose -p <project> run --rm rustfs-init`.
    - **Stop:** `docker compose -p <project> down -v` when done. Never run compose without your `-p`.
    - **Test settings:** `TEST_S3_ENDPOINT=http://127.0.0.1:<api>`, `TEST_S3_BUCKET=rampart`, `TEST_S3_ACCESS_KEY=rampart`, `TEST_S3_SECRET=rampart-dev-secret`, `TEST_S3_REGION=us-east-1`.
    - **Without Docker:** the S3 suites skip locally, and ubuntu CI is their gate.
  - **Stub servers and TLS endpoints:** OS-assigned ports.
- **Verify:** `corepack pnpm verify` with `TEST_DATABASE_URL` set. Run it once with `TEST_S3_*` set and once without.
- **e2e:** only E1 (wave 1) and W1 (wave 2) run `pnpm e2e` and read the wave PR's CI. Each runs it with `TEST_S3_*` set and without.
- **Lockfile:** no slice changes it.
- **Carried over:**
  - no control bytes or U+FFFD in source
  - `// nosemgrep: <rule> — <reason>` on secret-looking test literals
  - `gitleaks:allow` on the same line as each fake credential, in the commit that adds it (the action scans every commit)
  - `corepack pnpm` only, with the shims on PATH for scripts
  - the Windows vitest exit 3221226505: rerun the crashed files alone; CI is unaffected
  - spawned-process tests get `{ timeout: 120_000 }`
  - existing test names and paths stay, because SECURITY.md cites them

### The S3 store (A1)
- **Signer, `apps/api/storage/sigv4.ts`:** `signS3Request({ method, url, region, accessKeyId, secretAccessKey, now, payloadSha256, headers? })`.
  - **It gives** the headers to send: the given ones plus `x-amz-date`, `x-amz-content-sha256` and `authorization` (AWS4-HMAC-SHA256, service `s3`).
  - **It signs** `host` (from the URL, with its port unless that is the default), the payload hash, the date and the given headers.
  - **Encoding:** each path segment is RFC 3986-encoded, and query pairs are sorted.
  - **It is pure,** and nothing it throws holds a credential. `EMPTY_PAYLOAD_SHA256` is exported.
- **Store, `apps/api/storage/s3.ts`:** `createS3Store(config: S3Config, options?: S3StoreOptions): S3FileStore`.
  - **The type:** `S3FileStore = FileStore & { checkBucket(): Promise<void>; objectName(key): string }`.
  - **Options** are test seams and never come from env:
    - `fetch`, `now`, `sleep`
    - `attempts`: 3
    - `timeoutMs`: 20,000 per attempt, covering headers and body
    - `maxObjectBytes`: `UPLOAD_MAX_BYTES` (`src/contract/files.ts`). Every stored file is at most that size, since uploads have been capped there from the start.
    - `prefix`: `files/`. Lowercase letters, digits, `-` and `/`, ending in `/`.
  - **Exports:** `S3_OBJECT_PREFIX` and `ObjectStoreError`, also through `storage/index.ts`.
  - **`put(bytes)`:** one `PUT <endpoint>/<bucket>/<prefix><sha256>` with the bytes, `content-type: application/octet-stream` and `x-amz-content-sha256: <sha256>`.
    - It never sends an ACL header or a query, and never makes a presigned URL.
    - A 2xx gives `{ key: sha256, sha256, size }`. Repeated or concurrent puts of the same bytes give the same answer.
  - **`get(key, sha256)`:** `assertKey` first, so an invalid key sends nothing. Then a `GET`:
    - **200:** read at most `maxObjectBytes`, then `assertIntact`. A bigger `content-length`, or a body that grows past it, is `integrity`, and the rest is never read.
    - **404:** `missing`, unless the body's `<Code>` is `NoSuchBucket`, which is an `ObjectStoreError`.
  - **`checkBucket()`:** a signed `HEAD <endpoint>/<bucket>`. A 200 resolves; anything else is an `ObjectStoreError`.
  - **Retries**, for put, get and check alike:
    - **When:** a fetch rejection, a timeout, 429, 500, 502, 503 or 504.
    - **How:** up to `attempts`, waiting 200 ms and then 800 ms. Each attempt is signed again with its own date.
    - **Final at once:** any other answer. Redirects are never followed (`redirect: 'manual'`).
  - **`ObjectStoreError`** is not a `StorageError`, so it reaches the client as 500 `internal_error`, never `file_integrity_failed`. Its fields:
    - `operation`: `put`, `get` or `check`
    - `status`: the last HTTP status, or null
    - `code`: the S3 `<Code>` from at most 8 KiB of an error body (`[A-Za-z0-9.]{1,64}`), or the network error's code, or `timeout`, or null
    - `attempts`

    **Its message** names the operation, the bucket, the object, the status or code, and the attempts. No message or property holds the access key id, the secret, the authorization header, a signature or the response body.

    **It has no `cause`.** Disable `preserve-caught-error` on that line with the reason, as `e2e/helpers/databases.ts` does.
- **Test helpers.** These don't import vitest, so e2e can use them.
  - **`apps/api/storage/testing/s3-env.ts`:** `s3TestGate(env)` gives `{ state: 'run', config: S3Config } | { state: 'skip' } | { state: 'fail', message }`, by C1's rule:
    - **Run:** all five `TEST_S3_*` are set. The endpoint loses its trailing slashes.
    - **Skip:** any of them is unset or empty.
    - **Fail:** the same when `TEST_S3_REQUIRED === 'true'`, with `<first missing> is not set; TEST_S3_REQUIRED=true needs the S3 tests to run`.
  - **`apps/api/storage/testing/s3-objects.ts`:** each helper has a 10 s timeout.
    - `putRawObject(config, objectName, bytes)`, signed with `signS3Request`
    - `getRawObject(config, objectName)`, signed, giving `{ status, bytes }`
    - `anonymousStatus(config, path, method?)`, unsigned

### Choosing and opening the store (W1)
- **`apps/api/storage/select.ts`,** also exported through `storage/index.ts`:
  - **`createFileStore(config: Pick<Config, 's3' | 'storagePath'>, options?)`** gives the S3 store when `config.s3` is set, otherwise `createLocalStore(config.storagePath)`. It does no I/O.
  - **`openFileStore(config, options?)`** is the same, then `await checkBucket()` for S3. For the folder it does nothing more, and the folder still appears only on the first put.
- **`server.ts`** starts in this order:
  1. config, then `assertSafeStartup`
  2. the secret key
  3. `await openFileStore(config)`
  4. `openPgDb`, then `prepareDatabase`
  5. `buildApp({ …, store })`, then listen

  A failed check exits 1 through the existing fatal log, before any database connection.
- **`buildApp`'s default store** is `createFileStore(config)`. The harness still passes its memory store.
- **`hosted-needs-object-store`** is broken when hosted and `s3 === null`, whatever `databaseUrl` is.
  - **Its explanation:** "HOSTED=true needs the S3_ settings; a hosted app never keeps files in STORAGE_PATH".
  - **Hosted with neither setting:** it lists `database-url-required`, then `hosted-needs-object-store`.
- **With S3 set, nothing reads or writes STORAGE_PATH.**
  - **A failed upload:** if its put fails, the upload answers 500 `internal_error` and stores no version and no event (the put comes before the `writeTx`).
  - **A failed download:** if its get fails with an `ObjectStoreError`, it answers 500 `internal_error`.
  - **A missing or changed file:** `missing` and `integrity` stay 500 `file_integrity_failed`.

### e2e and CI on RustFS (E1)
- **The run's bucket:** `e2eBucket(env = process.env): S3Config | null`, in `e2e/helpers/object-store.ts`, by the gate's rule.
  - **Its answer:** the bucket when all five `TEST_S3_*` are set, otherwise null. With `TEST_S3_REQUIRED=true`, it throws instead, naming the first missing one.
  - **At config load:** `playwright.config.ts` calls it while it loads, so a required bucket that is missing stops the run before the build.
  - **The probe:** `setupE2eBucket(env, log)` (`e2e/global-setup.ts`) runs once, in the main process. Workers see a marker in the env and skip it.
    - **It sends** an anonymous HEAD of the bucket. Any HTTP answer passes; a connection error stops the run, naming `TEST_S3_ENDPOINT`.
    - **It logs** one line: the bucket in use, or that there is none and the hosted checks skip.
- **Each server's S3 env:** `serverS3Env(bucket)` gives the five `S3_*` keys.
  - **The values:** the bucket's, or `''` each when there is none, so a shell's `S3_*` never reaches a server.
  - **Where:** the config server, `auth.spec.ts` and `look.spec.ts` spread it after `...process.env`. Every env block keeps `STORAGE_PATH`.
- **The hosted server's env:** `hostedEnv(databaseUrl, bucket, tls: { url, caFile })` gives `DATABASE_URL` with `sslmode=require`, `serverS3Env({ ...bucket, endpoint: tls.url })`, and `NODE_EXTRA_CA_CERTS: caFile`. The placeholders go.
- **The hosted describe** in `security.spec.ts`:
  - **It skips** without a bucket: "hosted mode needs an https bucket: set TEST_S3_* (RustFS), as ubuntu CI does".
  - **`beforeAll`:**
    1. makes a certificate and writes only the certificate, to `<run>/hosted/s3-ca.pem`
    2. starts the TLS endpoint in front of the bucket's host and port
    3. probes it over https, trusting only that certificate (any HTTP answer passes)
    4. starts the server
  - **`afterAll`** stops the server, then the endpoint.
- **`e2e/helpers/tls.ts`,** on node:crypto, net and tls only:
  - **`selfSignedCertificate({ ip = '127.0.0.1', days = 2, now })`** gives `{ cert, key }` as PEM: a P-256 key, and an X.509 v3 certificate with a SAN for the IP and a critical CA:TRUE, signed ecdsa-with-SHA256 and valid from an hour before `now`.
  - **`startTlsEndpoint({ cert, key, target: { host, port } })`** gives `{ url, port, connections(), close() }`, with `url` = `https://127.0.0.1:<port>`.
    - **Forwarding:** it listens on 127.0.0.1 and passes each connection's bytes to the target unchanged. A dead target ends the client's connection.
    - **Closing:** `close()` is idempotent and ends the open sockets. The server is unref'd.
- **The CI e2e job:**
  - **ubuntu only:** `docker compose up -d --wait rustfs` and `docker compose run --rm rustfs-init`, before the Postgres step.
  - **Job env:** verify's ubuntu `TEST_S3_*` values (`''` on windows, in the same matrix form), plus `TEST_S3_REQUIRED`: `'true'` on ubuntu, `'false'` on windows.
  - **The rest** is unchanged.

## Per-slice detail

### A1: S3 file store: SigV4 on node:crypto, hash-checked reads, bounded retries
- **Scope:**
  - **The contract's S3 store section:** the signer, the store and both test helpers.
  - **`store.test.ts`:** an `s3` subject when the gate runs. Each `make` uses its own random prefix, so it starts empty; when the gate fails, `make` throws the gate's message.
  - **`tests/repo/ci-services.test.ts`:** drops its own signer and gate for the shared ones, keeping its test names.
  - **Don't:** wire the store into the app (W1), or change `local.ts` or `memory.ts`.
- **Files owned:**
  - `apps/api/storage/index.ts`, `apps/api/storage/store.test.ts`
  - new: `apps/api/storage/sigv4.ts`, `apps/api/storage/sigv4.test.ts`, `apps/api/storage/s3.ts`, `apps/api/storage/s3.test.ts`, `apps/api/storage/s3-live.test.ts`
  - new: `apps/api/storage/testing/s3-env.ts`, `apps/api/storage/testing/s3-objects.ts`
  - `tests/repo/ci-services.test.ts`
- **Tests first:** `sigv4.test.ts` against AWS's two published examples (copy each request, key and signature from AWS's S3 SigV4 examples page, and cite its URL), then `s3.test.ts` against the missing module.
- **Success criteria:**
  - `[test] AWS's published GET Object example (with its range header) gives its published Authorization — apps/api/storage/sigv4.test.ts › signs AWS's GET Object example`
  - `[test] AWS's published PUT Object example (a $ in the path, date and x-amz-storage-class headers, its body's hash) gives its published signature — apps/api/storage/sigv4.test.ts › signs AWS's PUT Object example`
  - `[test] host is signed with a non-default port and without a default one, and only host, the payload hash, the date and the given headers are signed — apps/api/storage/sigv4.test.ts › signs host and the x-amz headers`
  - `[test] put sends one PUT to <endpoint>/<bucket>/files/<sha256> with x-amz-content-sha256 equal to the SHA-256, octet-stream, no ACL header and no query, and answers what createLocalStore answers for the same bytes — apps/api/storage/s3.test.ts › put is one signed path-style PUT`
  - `[test] get returns matching bytes; other bytes or a wrong expected sha256 are integrity; a 404 with NoSuchKey or no body is missing; a 404 with NoSuchBucket is an ObjectStoreError; store.test.ts's bad keys are invalid_key with no request — apps/api/storage/s3.test.ts › get checks the hash and maps 404`
  - `[test] with maxObjectBytes 16, a 16-byte object reads; a content-length of 17 is integrity with the body unread; a 17-byte body with no content-length is integrity; the default is UPLOAD_MAX_BYTES — apps/api/storage/s3.test.ts › refuses an object larger than any upload`
  - `[test] for put, get and checkBucket: 503, 503, 200 succeeds on the 3rd request after sleeps of 200 and 800 ms; three 503s, three fetch rejections, or three attempts whose headers or body outlast timeoutMs give ObjectStoreError with attempts 3 (code timeout for the last) and no 4th request; each attempt has its own x-amz-date — apps/api/storage/s3.test.ts › retries at most 3 times`
  - `[test] 400, 403, 409, 301, and a 404 on put or check, each send one request and give ObjectStoreError with that status; fetch always gets redirect 'manual' — apps/api/storage/s3.test.ts › a final answer is never retried`
  - `[test] checkBucket sends one signed HEAD of <endpoint>/<bucket>; 200 resolves, 403 and 404 reject with that status — apps/api/storage/s3.test.ts › checkBucket is a signed HEAD`
  - `[test] a 403 whose body holds the access key id, a StringToSign and a signature gives an error whose message, properties and JSON hold none of them, nor the secret or the authorization header, only the Code, and that has no cause — apps/api/storage/s3.test.ts › errors never carry a credential`
  - `[test] on RustFS, the S3 store passes every shared case: round trip, empty and binary bytes, its own copy, integrity, missing, key validation, concurrent puts — apps/api/storage/store.test.ts › s3 store`
  - `[test] on RustFS: a put lands at files/<sha256> with the same bytes; after a raw PUT of other bytes there, get is integrity and the next put repairs it; an object over maxObjectBytes is integrity; an unknown key is missing — apps/api/storage/s3-live.test.ts › objects in the bucket are checked on every read`
  - `[test] on RustFS, an anonymous GET of a stored object and an anonymous HEAD of the bucket answer 403 — apps/api/storage/s3-live.test.ts › the bucket is private`
  - `[test] on RustFS, checkBucket resolves for the bucket, and rejects with 404 for a missing bucket and 403 for a wrong secret, an error whose text lacks that secret — apps/api/storage/s3-live.test.ts › checkBucket tells the problems apart`
  - `[test] on RustFS, the S3 and local stores answer the same StoredFile for the same bytes, and get with that key and SHA-256 reads the object — apps/api/storage/s3-live.test.ts › keys match the local store's`
  - `[test] the S3 test gating cases keep their names and run on s3TestGate and signS3Request, with S3Config field names — tests/repo/ci-services.test.ts › S3 test gating`
  - `[test] pnpm verify green with TEST_S3_* set and unset — pnpm verify`
- **Depends on:** —
- **One-way door:** none. Nothing uses the store yet; revert the slice's merge commit.
- **Model:** opus

### E1: e2e and CI on RustFS: the run's bucket, a TLS endpoint for the hosted server
- **Scope:**
  - **The contract's e2e and CI section.**
  - **The hosted env:** it leaves `e2e/helpers/databases.ts`, without the placeholders, and its tests move from `e2e-databases.test.ts` to `e2e-object-store.test.ts`.
  - **Pins:** update the e2e pins in `ci-workflow.test.ts` (including `e2e job gets a TLS Postgres on both OSes`, for the new env) and the agreement in `compose.test.ts`, keeping their names.
  - **decisions.md:** entries for decisions 4 and 5, including that the hosted e2e checks now run on ubuntu only.
  - **The app still ignores S3 in this wave,** so only the probe uses the TLS endpoint.
  - **Don't:** touch `apps/api/`.
- **Files owned:**
  - `playwright.config.ts`, `e2e/global-setup.ts`, `e2e/helpers/databases.ts`
  - new: `e2e/helpers/object-store.ts`, `e2e/helpers/tls.ts`
  - `e2e/auth.spec.ts`, `e2e/look.spec.ts`, `e2e/security.spec.ts`, `.github/workflows/pod-ci.yml`
  - `tests/repo/ci-workflow.test.ts`, `tests/repo/compose.test.ts`, `tests/repo/e2e-databases.test.ts`, `tests/repo/e2e-servers.test.ts`
  - new: `tests/repo/e2e-object-store.test.ts`, `tests/repo/e2e-tls.test.ts`
  - `pod-docs/decisions.md`
- **Tests first:** `e2e-tls.test.ts`, then `e2e-object-store.test.ts`.
- **Success criteria:**
  - `[test] the certificate parses as X.509 with a SAN for IP 127.0.0.1 and CA true, verifies with its own public key, starts no later than now and ends at most 2 days after — tests/repo/e2e-tls.test.ts › makes a self-signed certificate for 127.0.0.1`
  - `[test] through the endpoint, trusting only the certificate, an http target sees the method, path, body and Host header as sent, and its answer comes back whole; connections() counts each connection; close() twice resolves — tests/repo/e2e-tls.test.ts › the TLS endpoint passes bytes unchanged`
  - `[test] a child node process fetching through the endpoint succeeds with NODE_EXTRA_CA_CERTS set to the certificate, and fails with a certificate error without it — tests/repo/e2e-tls.test.ts › trusted only through NODE_EXTRA_CA_CERTS`
  - `[test] with the target's port closed, a request through the endpoint fails within 5 s — tests/repo/e2e-tls.test.ts › a dead target ends the connection`
  - `[test] all five TEST_S3_* give the bucket, without the endpoint's trailing slash; unset, empty or partial give null; TEST_S3_REQUIRED=true with one missing throws naming it and no value — tests/repo/e2e-object-store.test.ts › the run has a bucket only when all five TEST_S3_* are set`
  - `[test] serverS3Env(null) gives the five S3_ keys as ''; with a bucket, the bucket's values — tests/repo/e2e-object-store.test.ts › servers without a bucket get the S3 keys blank`
  - `[test] the hosted env passes loadConfig and assertSafeStartup with HOSTED, SERVE_WEB and the key, carrying sslmode=require, an https S3_ENDPOINT on 127.0.0.1 and NODE_EXTRA_CA_CERTS; with the bucket's http endpoint, hosted-s3-https fires — tests/repo/e2e-object-store.test.ts › the hosted env passes the hosted startup rules`
  - `[test] the probe passes on a 403 and throws naming TEST_S3_ENDPOINT on a closed port — tests/repo/e2e-object-store.test.ts › the bucket probe needs an answer`
  - `[test] every server's env block spreads serverS3Env( or hostedEnv( (after ...process.env where it has one) and keeps STORAGE_PATH — tests/repo/e2e-servers.test.ts › take their S3 settings from the run, never the shell`
  - `[test] the e2e steps are checkout, setup-node, the two compose steps (ubuntu only), setup-postgres with ssl, corepack, install, the playwright install, pnpm e2e and the upload — tests/repo/ci-workflow.test.ts › e2e job installs chromium and runs pnpm e2e on both OSes`
  - `[test] the e2e env adds verify's TEST_S3_* on ubuntu and '' on windows, and TEST_S3_REQUIRED true only on ubuntu; TEST_DATABASE_URL and TEST_DATABASE_TLS are unchanged; no step has env — tests/repo/ci-workflow.test.ts › e2e job gets RustFS on ubuntu only`
  - `[test] the e2e job's ubuntu TEST_S3_* equal verify's and the compose RustFS's — tests/repo/compose.test.ts › CI and compose agree`
  - `[test] pnpm e2e green with TEST_S3_* set (the hosted checks run) and unset (they skip), with no rampart_t_*_s_e2e* database left after either — pnpm e2e`
  - `[manual] on the wave PR, ubuntu verify runs the s3 store cases and s3-live.test.ts while windows skips them; ubuntu e2e logs its bucket and runs the hosted checks, windows logs none and skips them — read the CI logs`
- **Depends on:** —
- **One-way door:** none. CI and test tooling only; revert the slice's merge commit.
- **Model:** opus

### W1: The app keeps its files in the bucket: store choice, startup check, hosted rule, proof
- **Scope:**
  - **The contract's Choosing and opening section,** with the startup tests updated for the rule change and their names kept.
  - **The api-level proof:** drive `buildApp` without a store on `createHarnessDb()`, with `signInThroughApi` and `HARNESS_SECRET_KEY`.
  - **The e2e checks** below.
  - **Fold-in:** `e2eBucket` now answers through `s3TestGate`.
  - **`SECURITY.md`, the STRIDE file-store row:**
    - **Tampering:** the hash check on every read (`apps/api/storage/s3.ts`).
    - **Information disclosure:** a private bucket, no ACL or presigned URL, files only through the guarded routes, https when hosted.
    - **Denial of service:** the per-attempt timeout and the 3 attempts.
  - **`SECURITY.md`, Known gaps:**
    - the bucket's encryption at rest is the provider's setting
    - whoever holds the S3 keys can replace objects: reads catch it, but nothing restores the object, so back the bucket up
- **Files owned:**
  - new: `apps/api/storage/select.ts`, `apps/api/storage/select.test.ts`, `apps/api/src/bucket.test.ts`
  - `apps/api/storage/index.ts`, `apps/api/src/server.ts`, `apps/api/src/app.ts`
  - `apps/api/src/security/startup.ts`, `apps/api/src/security/startup.test.ts`
  - `e2e/helpers/object-store.ts`, `e2e/security.spec.ts`, `e2e/smoke.spec.ts`, `tests/repo/e2e-object-store.test.ts`
  - `SECURITY.md`
- **Tests first:** `select.test.ts`, then `bucket.test.ts`.
- **Success criteria:**
  - `[test] createFileStore with s3 null puts under storagePath; with s3 set, in local or hosted mode, its put goes to the endpoint and nothing appears at storagePath — apps/api/storage/select.test.ts › uses the bucket whenever S3 is set`
  - `[test] openFileStore with S3 sends one signed HEAD before resolving, and rejects with ObjectStoreError on 403, on 404 and when nothing answers; for the folder it sends and creates nothing — apps/api/storage/select.test.ts › openFileStore checks the bucket first`
  - `[test] on RustFS, an app built without a store uploads an evidence PDF and a policy PNG, downloads them byte-identical, keeps them at files/<sha256> in the bucket, and never creates STORAGE_PATH — apps/api/src/bucket.test.ts › files go through the bucket byte-identical`
  - `[test] on RustFS, after a raw PUT of other bytes at files/<sha256>, the evidence and policy downloads answer 500 file_integrity_failed with FILE_INTEGRITY_MESSAGE; so does a version whose object was never put — apps/api/src/bucket.test.ts › a tampered or missing object is file_integrity_failed`
  - `[test] with the bucket answering 503 to everything, an upload answers 500 internal_error and stores no version and no audit event, and a download answers 500 internal_error, not file_integrity_failed; the captured logs hold neither the S3 secret nor "Signature=" — apps/api/src/bucket.test.ts › an unavailable bucket is a 500 that stores nothing`
  - `[test] hosted without S3 breaks hosted-needs-object-store, with or without DATABASE_URL, with the new explanation; the TLS and https cases still hold — apps/api/src/security/startup.test.ts › hosted Postgres and object-store rules`
  - `[test] the every-rule case now lists database-url-required, then hosted-needs-object-store — apps/api/src/security/startup.test.ts › DATABASE_URL is required`
  - `[test] a spawned local server with RAMPART_SECRET_KEY, an unreachable DATABASE_URL and a bucket stub answering 503 exits 1 after the stub's 3 HEADs, naming ObjectStoreError and the bucket, with no database error or S3 secret in its output and no STORAGE_PATH; a stub answering 403 gets one HEAD — apps/api/src/security/startup.test.ts › server checks its bucket before it opens the database`
  - `[test] a spawned hosted server without the S3 settings exits 1 naming hosted-needs-object-store, and with three of the four exits 1 naming the missing key; neither prints the S3 secret or creates anything — apps/api/src/security/startup.test.ts › server refuses a hosted config without the S3 settings`
  - `[test] with a bucket, the uploaded evidence file is at files/<sha256> with the same bytes, and the config server's STORAGE_PATH doesn't exist — e2e/smoke.spec.ts › evidence hash and CUI refusal`
  - `[test] once the hosted server answers health, its TLS endpoint has carried more connections than it had after the spec's own probe: the server's startup check, over https — e2e/security.spec.ts › hosted mode checks its bucket over TLS before it serves`
  - `[test] e2eBucket's answers are unchanged, now from s3TestGate — tests/repo/e2e-object-store.test.ts › the run has a bucket only when all five TEST_S3_* are set`
  - `[test] pnpm verify green with TEST_S3_* set and unset (security-md included); pnpm e2e green with them set (every server on the bucket, the hosted checks running) and unset — pnpm verify, pnpm e2e`
  - `[manual] on the wave PR, ubuntu verify runs bucket.test.ts's RustFS cases while windows skips them; both e2e jobs are green, ubuntu running the hosted and bucket checks — read the CI logs`
- **Depends on:** A1, E1
- **One-way door:** none. An install that sets the S3_ settings now keeps its files in the bucket and checks it at startup. No install sets them yet, the human's app runs from its own checkout without them, and unsetting them goes back to STORAGE_PATH. Revert the slice's merge commit.
- **Model:** opus (it changes a hosted startup rule and the startup order, and owns SECURITY.md)

### D1: Docs: the S3 settings, a local bucket in the Smoke recipe, feature details, decisions
- **Scope:**
  - **`README.md`:**
    - **The settings table:** the five S3_ settings and their rule (the bucket whenever they're set, https when hosted, checked at start). `S3_REGION` is `us-east-1` for the compose RustFS and `auto` for R2 and Tigris. `STORAGE_PATH` applies only without them.
    - **The files paragraph,** in the present tense: decision 3, and back up the bucket with the database and the key.
    - **Switching an install:** decision 6's note.
  - **`codebase-structure.md`:**
    - **Stack:** the file store (the folder, the memory store or the S3 adapter on in-repo SigV4), when each is used, the startup check and the 500s. Drop "the app doesn't use them yet".
    - **Smoke recipe:**
      - **A local bucket:** the compose RustFS, its init and the five values.
      - **e2e with `TEST_S3_*`:** every server on the bucket, and the hosted checks through the run's TLS endpoint. Without the variables the hosted checks skip, as on windows CI.
      - **The key-file line:** each non-hosted e2e server keeps its own key file in the run folder. This replaces the line about the checkout's key.
    - **CI:** the e2e job's RustFS on ubuntu.
  - **`feature-details/evidence.md` and `policies.md`:** where files sit, the hash-checked reads and the 500s, with a History line each.
  - **`feature-details/setup-and-sign-in.md`:** `hosted-needs-object-store` without its DATABASE_URL condition, the startup check, and that S3 credentials never appear in logs or errors, with a History line.
  - **`decisions.md`:** entries for decisions 1, 2, 3 and 6 (E1 recorded 4 and 5). Entry 2 says the production key needs PutObject, GetObject and HeadBucket on the bucket, or the startup check fails.
  - **Don't:** touch `SECURITY.md` (W1) or `features.md`, or edit an existing History line.
- **Files owned:** `README.md`, `pod-docs/codebase-structure.md`, `pod-docs/decisions.md`, `pod-docs/feature-details/evidence.md`, `pod-docs/feature-details/policies.md`, `pod-docs/feature-details/setup-and-sign-in.md`
- **Success criteria:**
  - `[manual] the README settings table lists S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY and S3_REGION with their rule, and the Smoke recipe's local-bucket values match docker-compose.yml — read both against the compose file`
  - `[manual] outside History lines, no doc says files move to a bucket with object-storage, calls MinIO the dev store, says the app doesn't use the S3_ settings yet, or says e2e servers share the checkout's key file — grep the six files for "object-storage", "MinIO", "yet" and "rampart-secret.key" and read each hit`
  - `[test] pnpm verify green, with Prettier formatting the changed Markdown — pnpm verify`
- **Depends on:** A1, E1
- **One-way door:** none
- **Model:** haiku
