# vitest worker sometimes crashes on Windows (exit 3221226505)

_Found: 2026-11-26 · by: T1 and the orchestrator (sec-baseline) · plan: security-hardening_

**What happens:** now and then a vitest fork worker, or the e2e api process, exits with code `3221226505` (`0xC0000409`, STATUS_STACK_BUFFER_OVERRUN, a native crash) partway through a run. vitest reports `Worker exited unexpectedly … while running test file …` (seen on `apps/api/src/security/web-app.test.ts`). It also once left an orphaned e2e api on port 3291.

**It isn't a test failure:** rerunning passes. The crashing file passed 5 of 5 times alone, and the full `pnpm verify` passed on rerun. CI on windows-latest hasn't shown it.

**Workaround:** rerun `pnpm verify` or `pnpm e2e` once. If an orphaned process holds 3290/3291/3293/3294, stop only that process, after checking it belongs to your worktree.

**Fix someday:** likely a native module (better-sqlite3 or @node-rs/argon2) racing at worker exit under Windows forks. Try vitest `pool: 'threads'` or `--no-file-parallelism` for the api project if it becomes frequent.

## Update 2026-11-29: the Postgres switch made it more frequent, and the cause is narrower

After pg-port X1 (the api suite on Postgres), every local `pnpm verify` on this machine loses 1–2 api test files to the crash (exit 3221226505 / 0xC0000409), where SQLite runs saw none in 5. X1 reproduced it **with no app code**: a postgres.js 4.1.1 connect → query → `end()` loop on Node 24.15 crashes in about half of 40-second runs. Not the cause: one long-lived pool (1.2M queries, no crash), a raw `net` socket loop (no crash), postgres.js `onread: false` (still crashes). CI's windows-latest runners have never shown it, and the crashed files pass alone.

**Workaround:** rerun the crashed files alone (`corepack pnpm exec vitest run <file>`), or rerun `pnpm verify`. CI is the gate.

**Fix someday:** a postgres.js or Node change (the lockfile is frozen in pg-port), or keep each vitest worker's pools open across database leases, which changes the lease contract (`harness-db.pg.test.ts › close releases once`). Queued in handoff-queue.md (2026-11-29).

## Update 2026-11-29: it can hit a Playwright worker too

In the data-migration wave 1 check, `pnpm e2e` lost one test to the same exit code 3221226505: `look.spec.ts › auth screens hold the look` failed in 0 ms with "worker process exited unexpectedly". The e2e helpers open Postgres through the same driver, so the e2e workers share the cause. Rerunning `pnpm e2e` passed 28 of 28 (the 2 hosted checks skip without a bucket). Treat a 0 ms failure with that exit code as this crash, and rerun once; a failure with an assertion is a real failure.

## 2026-12-15 — `setup.test.ts` › "local and hosted setup are unchanged" times out under the full gate

- **Seen:** plan plain-words-help, waves 1 and 2: `pnpm verify` on this machine with a scratch Postgres failed this one test with `Test timed out in 30000ms`, alongside the worker crash above. Run alone it passes in about 4 s (9/9).
- **Cause:** load, not code: the test boots the app twice (local and hosted) and starves when every api suite runs at once on the laptop. Both waves only changed `packages/catalog` help data.
- **Do:** re-run the file alone (`pnpm exec vitest run apps/api/src/auth/setup.test.ts` with `TEST_DATABASE_URL` set); a pass there clears it. Don't raise the timeout in a slice that doesn't own the file.

## 2026-12-15 — more tests that time out under load on this laptop

- **Seen:** plan plain-words-help, sprint help-content: under the full gate (or five engineers' runs at once) these failed once and passed alone: `apps/web/src/pages/evidence/virus-check.test.tsx` › "a clean answer adds the version…" (`expected ['Version 1'] to deeply equal ['Version 2','Version 1']`, a slow re-read), the tsx-spawning script tests (`approve-help.test.ts`, `check-help.test.ts`, `review-pages.test.ts`), `tests/repo/ai-bench-ci.test.ts` (5 s), and `setup-data.test.ts` (10 s hook).
- **Do:** re-run the file alone; a pass clears it. None of these changed in that sprint, which only added help data.
