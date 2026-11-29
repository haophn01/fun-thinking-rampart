# Norton Antivirus re-signs loopback TLS from Node on the human's machine

_Found: 2026-11-29 · by: E1 (object-storage) · plan: postgres-object-storage_

**What happens:** on the human's Windows machine, Norton's Web/Mail Shield intercepts every TLS connection that Node makes, loopback included, on any port. A certificate the test run made for 127.0.0.1 arrives issued by "Norton Web/Mail Shield Self-signed Root", which nothing in the run trusts. The machine also sets `NODE_EXTRA_CA_CERTS` to Norton's root, `wscert.pem` under `C:/ProgramData/Norton/Antivirus/`, so Node trusts Norton for outbound TLS. Norton re-signs Docker Desktop's outbound TLS too.

**What it breaks, locally only:**
- **The TLS-client repo tests skip.** Four tests in `tests/repo/e2e-tls.test.ts` and one in `tests/repo/e2e-object-store.test.ts` skip, naming Norton. They skip only when the certificate that arrives provably differs from the run's own, so a bug in our certificate still fails. With `CI=true` they never skip, so **don't set `CI=true` for a local `pnpm verify`** on this machine.
- **The hosted e2e check fails when the run has a bucket.** `pnpm e2e` with `TEST_S3_*` set fails `hosted mode` with "TLS to 127.0.0.1 is re-signed on this machine by … Norton …". Without `TEST_S3_*`, the hosted checks skip, as on Windows CI.

**What it doesn't touch:**
- Production, which runs on Linux.
- CI: ubuntu runs the hosted checks against RustFS, and windows runs without a bucket.
- The human's own app: locally it reaches Postgres and RustFS without TLS.

**Workaround:** ubuntu CI is the gate for the bucket-backed hosted e2e. To run it locally, use a Linux container on the compose network. E1's scripts for that were kept in the session scratchpad: they trust Norton's root only for installs, because Docker Desktop's downloads are re-signed too.

**Fix, the human's call:** a Norton exclusion for `node.exe` or for 127.0.0.1 would let the check run locally. It isn't recommended, because it weakens the machine's protection to save a check CI already runs.
