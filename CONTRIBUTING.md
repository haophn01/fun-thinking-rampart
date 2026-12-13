# Contributing

## Before every pull request

Run `pnpm verify`. It runs lint, typecheck, test and build, in that order, and stops at the first
failure. CI runs the same command on Ubuntu and Windows, plus a gitleaks secret scan over the full
history. A red check blocks the merge.

CI also runs `pnpm e2e` (Playwright, Chromium) on both OSes. Run it locally when you change a
page or a route the end-to-end specs drive; it needs `pnpm exec playwright install chromium` once.
Specs live in `e2e/*.spec.ts` and Vitest never collects them.

## Commits

Use [Conventional Commits](https://www.conventionalcommits.org/), scoped by the area of code:
`feat(rules): …`, `fix(api): …`, `test(catalog): …`, `build(repo): …`, `ci: …`.

- One change per commit, so a reviewer can read them in order. A test goes in the same commit as
  the code it covers. A rename or move is a commit of its own.
- Docs that record a change go in that change's commit.

## Sign off your commits

Every commit to the public repository carries a `Signed-off-by:` line with the author's name and
email. `git commit -s` adds it:

```text
Signed-off-by: Your Name <you@example.com>
```

The sign-off certifies the Developer Certificate of Origin 1.1 below, word for word from
<https://developercertificate.org/>. Contributions stay under `AGPL-3.0-only`, the licence in
`LICENSE`.

```text
Developer Certificate of Origin
Version 1.1

Copyright (C) 2004, 2006 The Linux Foundation and its contributors.

Everyone is permitted to copy and distribute verbatim copies of this
license document, but changing it is not allowed.


Developer's Certificate of Origin 1.1

By making a contribution to this project, I certify that:

(a) The contribution was created in whole or in part by me and I
    have the right to submit it under the open source license
    indicated in the file; or

(b) The contribution is based upon previous work that, to the best
    of my knowledge, is covered under an appropriate open source
    license and I have the right under that license to submit that
    work with modifications, whether created in whole or in part
    by me, under the same open source license (unless I am
    permitted to submit under a different license), as indicated
    in the file; or

(c) The contribution was provided directly to me by some other
    person who certified (a), (b) or (c) and I have not modified
    it.

(d) I understand and agree that this project and the contribution
    are public and that a record of the contribution (including all
    personal information I submit with it, including my sign-off) is
    maintained indefinitely and may be redistributed consistent with
    this project or the open source license(s) involved.
```

## Test first

- Write the test before the code and watch it fail on an assertion. A test that passes before the
  code exists tests nothing.
- Test through the public interface. Mock only what the app doesn't control; the local database
  is the app's own, so use a real one.
- Never weaken a test to make it pass.
- Keep logic out of glue (entry files, wiring, route handlers) so tests can reach it.
- The migration tool's tests (`apps/api/db/sqlite-to-postgres/`) build their SQLite fixtures in temp folders. No database, key or customer file is ever committed.

## Database changes: migrations only

Never change the database by hand or edit an applied migration. Change `apps/api/db/pg/schema.ts`,
run `pnpm --filter @rampart/api db:generate:pg`, and commit both; never edit one after commit. The
SQLite schema under `apps/api/db/` is legacy, kept for the data-migration tool: no change goes there.

App code writes to the database only inside `writeTx` (`apps/api/src/db/`).

## Regulatory changes: data, tests, citation

The SPRS points, POA&M limits, barred requirements and closeout window are data, not code
(`packages/catalog/data` and `packages/rules/src/poam/regulation.ts`). A change to any of them is:

1. a data edit,
2. a test that pins the new value, and
3. a citation to the paragraph of 32 CFR 170 (or the NIST publication) that says so.

## Dependencies: the lockfile is frozen

`pnpm-lock.yaml` changes only in a pull request whose purpose is to change dependencies. CI
installs with `pnpm install --frozen-lockfile`, so a lockfile that disagrees with a
`package.json` fails the build. Install with pnpm only (through corepack); never add a second
lockfile. New versions must be at least a day old (`minimumReleaseAge` in `pnpm-workspace.yaml`).

## Bundled components: pin and document together

The Windows package bundles Node, Postgres, Caddy, WinSW and Inno Setup. A change to any of them
(a version, a URL, a hash) updates `installer/components.json` and `installer/COMPONENTS.md`
together, in the same commit: the version, the size, the SHA-256, the licence and the date its
redistribution terms were checked. Take the SHA-256 from the vendor's published sums where there is
one, and say so when you computed it yourself. `tests/repo/installer-components.test.ts` fails when
the two files disagree. Run `node installer/fetch.ts` to prove the new pin downloads and verifies.

## Supply chain

- **Actions are pinned by commit.** Every `uses:` in `.github/workflows/` names a full 40-hex
  commit SHA with a `# v<version>` comment, and every container image is pinned
  `@sha256:<digest>`. A tag or a branch can be moved after review; a SHA can't. Look the SHA up
  from the release (`git ls-remote --tags https://github.com/<owner>/<repo>`; for an annotated
  tag take the `^{}` line); never type one from memory. `tests/repo/ci-workflow.test.ts` fails on
  an unpinned line.
- **pnpm guards** (`pnpm-workspace.yaml`): only the packages in `allowBuilds` (`better-sqlite3`,
  `@node-rs/argon2`, `esbuild`) run install scripts, and `strictDepBuilds` fails the install when
  any other one has a build script. Review that package before adding it to the list.
  `koffi` is listed as `false`, reviewed and refused: its script only checks its prebuilt binary,
  which comes from `@koromix/koffi-win32-x64` (no script), so nothing runs at install.
  `minimumReleaseAge` holds back versions under a day old, `trustPolicy: no-downgrade` refuses a
  version published with weaker provenance than an earlier one, and `blockExoticSubdeps` refuses
  transitive dependencies from git or tarball URLs.
- **Audit gate** (`node scripts/audit-gate.ts`, the `audit` CI job): `pnpm audit` fails the build
  on any high or critical advisory. Moderate, low and info pass. Output it can't read (not JSON,
  a network error) fails too. Fix a finding by upgrading the package within its range. If no fix
  exists, add `{ "id": "<GHSA id>", "reason": "<why it's safe for now>", "until": "YYYY-MM-DD" }`
  to `audit-allowlist.json`, with `until` at most 30 days ahead. After that UTC date the entry
  fails the gate until it is fixed, renewed or removed. An entry that matches nothing passes with
  a warning; remove it. CI also runs the gate with `--expect-findings` on
  `tests/fixtures/supply-chain/vulnerable`, a lockfile with a known high advisory, to prove the
  gate still fails. Never install that fixture.
- **Semgrep** (the `semgrep` CI job): the OSS CLI with the `p/default`, `p/typescript` and
  `p/react` rulesets fails on any ERROR-severity finding. Fix the code. When a rule is wrong for
  this code, add `--exclude-rule <id>` to the job with a comment saying why. Skipped paths are in
  `.semgrepignore`. CodeQL isn't used: it needs paid GitHub Advanced Security on a private repo.

## No CUI

Never commit, upload or paste Controlled Unclassified Information, real or sample. V1 is not built
to hold it. Use made-up data in tests and screenshots.
