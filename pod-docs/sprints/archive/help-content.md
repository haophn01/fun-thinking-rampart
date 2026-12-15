# Sprint: help-content — the other eleven families drafted, shared tests that follow the data, docs, and the 110-of-110 check

_From plan: pod-docs/plans/plain-words-help.md · Slug: help-content · Status: done · Generated: 2026-12-14_

Built on the plan branch `plain-words-help` after sprint help-frame (ed421b2, closed in 888d658). Help is static data in `@rampart/catalog`. Nothing here touches the api, the database, the installer or the AI prompts, and nothing changes the schema, the loader, the fold, the About section or the review and approve scripts that help-frame built.

**Approvals are not slice work.** The human approves a family by replying "approve <CODE>" (or sends changes) on its review page, and the orchestrator then runs `help:approve` and regenerates that page. No slice waits on an approval, runs `help:approve`, or sets `reviewedBy`/`reviewedOn`. AC, AT and AU are not yet approved, and any family may be stamped at any time between waves, so **no test may assume a family is unreviewed, undrafted, or drafted beyond the families it owns** (T1 makes the existing tests follow that rule; every new test keeps it).

**This machine:** never touch `C:\Program Files\Rampart`, `C:\ProgramData\Rampart`, the Docker projects `rampart-install` and `rampart-demo`, ports 3800–3809, 3460, 5460, 5432, 11434, `apps/api/data/` or `D:\Rampart-demo`. No installs, services, scheduled tasks or firewall changes. No new dependency; the lockfile stays frozen. Each engineer runs `pnpm install --frozen-lockfile` in their own worktree and never links the parent's `node_modules`. Leftovers go to `D:\Delete` and are never deleted. No slice needs a server or a port.

**Gate: no CI on wave work** (the human's rule). Engineers can't start Postgres, so each slice runs `pnpm lint`, `pnpm typecheck`, `pnpm build` (which runs the help build check) and the catalog, web and repo tests (`pnpm exec vitest run packages/catalog apps/web tests/repo`). The orchestrator runs the full `pnpm verify` with `TEST_DATABASE_URL` on each wave head before it merges to `plain-words-help`. A vitest worker crash on Windows (`known-issues/vitest-worker-crash-windows.md`) is re-run, not fixed here. Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. If a push is refused by the permission check, stop and report it; don't reword content to get around it.

## Status board

| Wave | Slice | Title | Branch | PR | Status | Confidence | Depends on |
|------|-------|-------|--------|----|--------|------------|------------|
| 1 | T1 | Shared help tests follow the data; the family-check helper | help-content-T1 | merged | done | high | — |
| 2 | C3 | CM and IA help drafted (9 + 11 entries) | help-content-C3 | merged | done | high | T1 |
| 2 | C4 | SC help drafted (16 entries) | help-content-C4 | merged | done | high | T1 |
| 2 | C5 | SI, RA and CA help drafted (7 + 3 + 4 entries) | help-content-C5 | merged | done | medium | T1 |
| 2 | C6 | MP and PE help drafted (9 + 6 entries) | help-content-C6 | merged | done | high | T1 |
| 2 | C7 | IR, MA and PS help drafted (3 + 6 + 2 entries) | help-content-C7 | merged | done | high | T1 |
| 3 | D1 | Docs, and the 110-of-110 check | help-content-D1 | merged | done | medium | C3, C4, C5, C6, C7 |

Wave heads: `help-content-w1`, `help-content-w2`, `help-content-w3`. T1 goes first because today's About, fold and loader tests pin "34 of 110", "0 reviewed" and CM as undrafted, so any content slice or approval would turn them red.

## Shared contract

### What exists (help-frame; read the code, don't change it)

- Data: `packages/catalog/data/help/<CODE>.json`, `{ "family": "<CODE>", "entries": [ … ] }`, 2-space indent, trailing newline. Entry shape: `RequirementHelp` in `packages/catalog/src/help.ts`. Every rule (complete family in catalog order, text limits, blanks, review stamp pair, baseline, no 8-word run shared with the NIST text or an objective, the misleading-words and future-tense lists) is enforced by `helpProblems` there and described in `packages/catalog/README.md` › Plain-words help. `loadHelp()` throws on any problem, so a broken file breaks every consumer.
- `often-failed.json`: the ten ids `SC.L2-3.13.11`, `IA.L2-3.5.3`, `SI.L2-3.14.1`, `RA.L2-3.11.1`, `RA.L2-3.11.2`, `AU.L2-3.3.3`, `AU.L2-3.3.4`, `AU.L2-3.3.5`, `IR.L2-3.6.3`, `CM.L2-3.4.1`.
- Scripts: `pnpm --filter @rampart/catalog help:review -- --out <folder>` writes `<CODE>.html` for **every** drafted family into the folder (no family filter); `help:approve` is the orchestrator's.

### The family-check helper (T1 builds it; C3–C7 and D1 use it)

```ts
// packages/catalog/src/help-family-checks.ts — test support, not exported from the package root,
// imports no test framework.
export function familyChecks(codes: FamilyCode[], index?: HelpIndex): string[]; // [] when good
```
`index` defaults to `loadHelp()`. For each code it returns one message per problem, each starting with the requirement id (or the family code for a family-level problem):
- the family's entries are exactly its catalog requirements, in catalog order (an undrafted family is a problem here);
- `reviewedBy` and `reviewedOn` are both null or both set; **a stamped entry is fine**;
- `baseline` is `HELP_BASELINE`;
- the example has at least one `splitBlanks` blank and a first-person word (`we`, `our` or `us`, whole word, any case);
- `asks` is 1 to 3 sentences (`longSentences(asks, 0).length`);
- no `helpWarnings` entry for the family's requirements;
- for each of the family's ids in `oftenFailed.ids`, the joined `commonMistakes` contain `DIBCAC` (any case).

An unknown code is one problem (`XX: unknown family`). An empty `codes` gives `[]`.

### Content rules (C3–C7)

- Write each entry **in your own words**, from only the requirement text and its 800-171A objective text in `packages/catalog/data/nist-800-171-r2.json`. Never copy or closely paraphrase the DoD Assessment Guide, the Cyber AB or any vendor's guide; don't open or fetch any of them. Don't restate the NIST text (the 8-word rule catches long runs; short paraphrase is the reviewer's check).
- **asks:** 1–3 short sentences to a small shop owner that cover every lettered objective of the requirement. **Example:** first person (`we`, `our`), what is in place **today**, present tense, with a `[bracketed]` blank for every shop-specific fact (names, systems, counts, frequencies, tools, dates). No real vendor or product names, no deadlines, no promises; never `[a]`-style objective letters in the example (every bracket pair there is a blank). **Evidence:** 1–6 items an assessor usually asks to see. **Mistakes:** 1–5 common gaps.
- **Often failed:** every often-failed id in this sprint has a reason in the research (`pod-docs/research/plain-words-help.md`, the DIBCAC line). Its mistakes include one item that says it is among the requirements DIBCAC most often found not met **and** gives that reason in your words. Where a future family's research has no reason, say only that it is among DIBCAC's most often not-met. The reasons and what each slice's test checks (case-insensitive, over the joined mistakes):

  (In the table, `\|` is the regex `|`, escaped for the table.)

  | Id | Research's reason | Test matches |
  |----|-------------------|--------------|
  | SC.L2-3.13.11 | encryption missed on mobile devices, removable media, backups and file transfers | `/backup/` and `/(usb\|removable)/` and `/(phone\|laptop\|mobile)/` and `/transfer/` |
  | IA.L2-3.5.3 | MFA on email but not on remote access (VPN) or local admin accounts | `/vpn\|remote/` and `/admin/` |
  | SI.L2-3.14.1 | no set time frames for fixes, no records of them | `/(time frame\|timeframe\|within)/` and `/record/` |
  | RA.L2-3.11.1 | a vulnerability scan mistaken for a risk assessment | `/scan/` |
  | RA.L2-3.11.2 | no written scan frequency | `/(how often\|frequency\|schedule)/` |
  | IR.L2-3.6.3 | incident response tests with no dated records | `/date/` and `/record/` |
  | CM.L2-3.4.1 | baselines and inventory out of date, firmware left out | `/(out of date\|outdated)/` and `/firmware/` |

- Every entry is written with `reviewedBy` and `reviewedOn` null and `baseline` `"NIST SP 800-171 Rev 2"`, and gives no readability warning (no sentence over 25 words; a blank counts as one word).
- **Review pages:** run `help:review` with an **absolute** `--out` pointing at a scratch folder outside the repo (for example under `%TEMP%`), then copy only your own families' `<CODE>.html` into `pod-docs/reviews/plain-words-help/` and commit those. Never commit another family's page. (No test can check these pages: the public-snapshot guard refuses any code that names a `pod-docs/` path.)

### Test rules (every slice)

- No test hard-codes which families are drafted beyond the ones the test's own slice owns, a total count of drafted entries, or that a bundled entry is unreviewed. A test that needs an undrafted family, a draft or a reviewed entry builds it (a mocked file, a spread `{ ...help, reviewedBy: null, reviewedOn: null }`, or a hand-built `HelpSummary`).
- Each content slice's test file is `packages/catalog/src/help-<families>.test.ts` and touches only its own families.

## Per-slice detail

### T1: Shared help tests follow the data; the family-check helper
- **Scope:** add `familyChecks` exactly as **The family-check helper** states it, with its own tests on hand-built indexes (built through `parseHelp` with entries like `help-load.test.ts`'s `entry()`). Then make the existing tests keep the **Test rules**, without weakening what they prove:
  - `help-load.test.ts` › lookups: drop the fixed `getHelp('CM.L2-3.4.2')` check; prove "undrafted gives undefined" by mocking all 14 family files empty, and "drafted gives its own entry" by mocking all 14 fully drafted (extend `MOCKED` to every family for these two tests).
  - `help-ac.test.ts` and `help-at-au.test.ts`: replace the per-entry null-stamp and blank checks with `familyChecks` (AC; AT, AU), keeping their other assertions (counts, the schema check, AU's DIBCAC reasons). Keep the test names.
  - `about.test.tsx` › review state from the data: build the expected sentence and family lines from `helpSummary()`, not from literals. › review state edges: hand-built summaries only (none drafted; AT 1 of 3; AT 3 of 3 and AU 9 of 9 → `12 of 110 … all of them are reviewed.`).
  - `plain-words.test.tsx` › draft label and review date: spread the bundled entry to an unreviewed one before checking the draft label. › no help, no fold: stub `getHelp` (a partial `vi.mock` of `@rampart/catalog`) so `CM.L2-3.4.2` has no help; the fold and the draft label are absent. Other tests in the file stay as they are.

  Change no data, no app code and no script. Before handing back, prove the rule once by hand and say so in the report: with a scratch `help:approve` on AC and a scratch fill of one more family (both reverted, never committed), the five changed test files still pass.
- **Files owned:** `packages/catalog/src/help-family-checks.ts` (new), `packages/catalog/src/help-family-checks.test.ts` (new), `packages/catalog/src/help-load.test.ts`, `packages/catalog/src/help-ac.test.ts`, `packages/catalog/src/help-at-au.test.ts`, `apps/web/src/pages/about/about.test.tsx`, `apps/web/src/pages/assessment/plain-words.test.tsx`, `packages/catalog/scripts/approve-help.test.ts`, `packages/catalog/scripts/review-pages.test.ts` (both added 2026-12-15: they assumed CM undrafted and AT unapproved)
- **Success criteria:**
  - `[test] a complete unreviewed family and a complete stamped family both give [] — help-family-checks.test.ts › good families pass, stamped or not`
  - `[test] an undrafted family, a half stamp, a wrong baseline, an example with no blank or no first-person word, and asks of 0 or 4 sentences each give one message naming the id — help-family-checks.test.ts › each problem is named`
  - `[test] a 26-word sentence gives a message and 25 words gives none — help-family-checks.test.ts › long sentences`
  - `[test] an often-failed entry without DIBCAC in its mistakes gives a message, with it gives none, and a family with no often-failed id never asks for it — help-family-checks.test.ts › often-failed reasons`
  - `[test] an unknown code gives "XX: unknown family" and [] codes give [] — help-family-checks.test.ts › codes`
  - `[test] with all 14 families mocked empty, getHelp is undefined for all 110 ids and isOftenFailed is unchanged — help-load.test.ts › with every family undrafted, no requirement has help`
  - `[test] with all 14 mocked drafted, getHelp gives each of the 110 ids its own entry and helpSummary counts 110 — help-load.test.ts › with every family drafted, every requirement has its own entry`
  - `[test] AC, and AT and AU, pass familyChecks — help-ac.test.ts › AC entries are drafts with blanks; help-at-au.test.ts › AT and AU entries are drafts with blanks`
  - `[test] the About sentence and family lines match helpSummary() of the bundled data — about.test.tsx › review state from the data`
  - `[test] none drafted, some reviewed and all reviewed give their own sentences from hand-built summaries — about.test.tsx › review state edges`
  - `[test] a requirement whose getHelp is stubbed to undefined shows no fold and no draft label — plain-words.test.tsx › no help, no fold`
  - `[test] the draft label and the review date show from spread entries, whatever the bundled stamp — plain-words.test.tsx › draft label and review date`
- **Depends on:** —
- **One-way door:** none
- **Model:** top

### C3: CM and IA help drafted (9 + 11 entries)
- **Scope:** fill `CM.json` and `IA.json` under **Content rules**; CM.L2-3.4.1 and IA.L2-3.5.3 are often failed. Commit their review pages. Change no code.
- **Files owned:** `packages/catalog/data/help/CM.json`, `packages/catalog/data/help/IA.json`, `packages/catalog/src/help-cm-ia.test.ts` (new), `pod-docs/reviews/plain-words-help/CM.html` (new), `pod-docs/reviews/plain-words-help/IA.html` (new)
- **Success criteria:**
  - `[test] CM has its 9 and IA its 11 requirements, in catalog order — help-cm-ia.test.ts › CM and IA are complete`
  - `[test] familyChecks(['CM','IA']) is [] — help-cm-ia.test.ts › CM and IA pass the family checks`
  - `[test] CM.L2-3.4.1 and IA.L2-3.5.3 mistakes give DIBCAC's reasons (the contract's matches) — help-cm-ia.test.ts › the often-failed CM and IA entries give DIBCAC's reasons`
  - `[manual] CM.html and IA.html open offline and show every entry with its blanks and the draft state — open both committed files`
- **Depends on:** T1
- **One-way door:** none
- **Model:** top

### C4: SC help drafted (16 entries)
- **Scope:** fill `SC.json` under **Content rules**; SC.L2-3.13.11 is often failed. Commit its review page. Change no code.
- **Files owned:** `packages/catalog/data/help/SC.json`, `packages/catalog/src/help-sc.test.ts` (new), `pod-docs/reviews/plain-words-help/SC.html` (new)
- **Success criteria:**
  - `[test] SC has its 16 requirements, in catalog order — help-sc.test.ts › SC is complete`
  - `[test] familyChecks(['SC']) is [] — help-sc.test.ts › SC passes the family checks`
  - `[test] SC.L2-3.13.11 mistakes give DIBCAC's reasons (the contract's matches) — help-sc.test.ts › the often-failed SC entry gives DIBCAC's reasons`
  - `[manual] SC.html opens offline and shows every entry with its blanks and the draft state — open the committed file`
- **Depends on:** T1
- **One-way door:** none
- **Model:** top

### C5: SI, RA and CA help drafted (7 + 3 + 4 entries)
- **Scope:** fill `SI.json`, `RA.json` and `CA.json` under **Content rules**; SI.L2-3.14.1, RA.L2-3.11.1 and RA.L2-3.11.2 are often failed. Commit their review pages. Change no code.
- **Files owned:** `packages/catalog/data/help/SI.json`, `packages/catalog/data/help/RA.json`, `packages/catalog/data/help/CA.json`, `packages/catalog/src/help-si-ra-ca.test.ts` (new), `pod-docs/reviews/plain-words-help/SI.html` (new), `pod-docs/reviews/plain-words-help/RA.html` (new), `pod-docs/reviews/plain-words-help/CA.html` (new)
- **Success criteria:**
  - `[test] SI has its 7, RA its 3 and CA its 4 requirements, in catalog order — help-si-ra-ca.test.ts › SI, RA and CA are complete`
  - `[test] familyChecks(['SI','RA','CA']) is [] — help-si-ra-ca.test.ts › SI, RA and CA pass the family checks`
  - `[test] SI.L2-3.14.1, RA.L2-3.11.1 and RA.L2-3.11.2 mistakes give DIBCAC's reasons (the contract's matches) — help-si-ra-ca.test.ts › the often-failed SI and RA entries give DIBCAC's reasons`
  - `[manual] SI.html, RA.html and CA.html open offline and show every entry with its blanks and the draft state — open the committed files`
- **Depends on:** T1
- **One-way door:** none
- **Model:** top

### C6: MP and PE help drafted (9 + 6 entries)
- **Scope:** fill `MP.json` and `PE.json` under **Content rules** (no often-failed id). Commit their review pages. Change no code.
- **Files owned:** `packages/catalog/data/help/MP.json`, `packages/catalog/data/help/PE.json`, `packages/catalog/src/help-mp-pe.test.ts` (new), `pod-docs/reviews/plain-words-help/MP.html` (new), `pod-docs/reviews/plain-words-help/PE.html` (new)
- **Success criteria:**
  - `[test] MP has its 9 and PE its 6 requirements, in catalog order — help-mp-pe.test.ts › MP and PE are complete`
  - `[test] familyChecks(['MP','PE']) is [] — help-mp-pe.test.ts › MP and PE pass the family checks`
  - `[manual] MP.html and PE.html open offline and show every entry with its blanks and the draft state — open the committed files`
- **Depends on:** T1
- **One-way door:** none
- **Model:** top

### C7: IR, MA and PS help drafted (3 + 6 + 2 entries)
- **Scope:** fill `IR.json`, `MA.json` and `PS.json` under **Content rules**; IR.L2-3.6.3 is often failed. Commit their review pages. Change no code.
- **Files owned:** `packages/catalog/data/help/IR.json`, `packages/catalog/data/help/MA.json`, `packages/catalog/data/help/PS.json`, `packages/catalog/src/help-ir-ma-ps.test.ts` (new), `pod-docs/reviews/plain-words-help/IR.html` (new), `pod-docs/reviews/plain-words-help/MA.html` (new), `pod-docs/reviews/plain-words-help/PS.html` (new)
- **Success criteria:**
  - `[test] IR has its 3, MA its 6 and PS its 2 requirements, in catalog order — help-ir-ma-ps.test.ts › IR, MA and PS are complete`
  - `[test] familyChecks(['IR','MA','PS']) is [] — help-ir-ma-ps.test.ts › IR, MA and PS pass the family checks`
  - `[test] IR.L2-3.6.3 mistakes give DIBCAC's reasons (the contract's matches) — help-ir-ma-ps.test.ts › the often-failed IR entry gives DIBCAC's reasons`
  - `[manual] IR.html, MA.html and PS.html open offline and show every entry with its blanks and the draft state — open the committed files`
- **Depends on:** T1
- **One-way door:** none
- **Model:** top

### D1: Docs, and the 110-of-110 check
- **Scope:**
  - **The check:** `help-complete.test.ts` over the bundled data: all 14 families pass `familyChecks`, every one of the 110 requirements has exactly one entry, `helpSummary().withHelp` is 110, and all ten often-failed entries carry DIBCAC in their mistakes. It holds whatever is approved.
  - **USER-GUIDE.md:** in Part 5 Step 3, a short "Plain words" part: the fold under the NIST text (closed until opened, remembered), its four parts, `[your facts]` blanks to replace and never paste, DRAFT — NOT YET REVIEWED versus Reviewed `<date>`, the OFTEN FAILED mark and its source and age, and the note quoted verbatim from `notes.json`'s `fold`. In "About Rampart", one line on the About this help section. Shop words only (it must keep passing `tests/repo/docs-guides.test.ts`); the review and approve commands are not for the shop and stay out of the guide.
  - **`pod-docs/feature-details/plain-words-help.md` (new):** the data and its rules (point at `help.ts` and the README rather than copying), the fold, About this help, the often-failed list and its source, the review pages and `help:review`, approval with `help:approve` (who runs it and when), the build check, and the tests that prove each, by file › name.
  - **`pod-docs/feature-details/about-and-credit.md`:** one paragraph on the About this help section, pointing at the new file.
  - **`packages/catalog/README.md`:** a "Review and approve" subsection with both commands, `--out` required and absolute, `--family/--by/--on`, and what each refuses.

  - **Public snapshot:** `docs-plain-words.test.ts` reads the feature details under `pod-docs/`, so, like `tests/repo/docs-ai.test.ts`, it gets an `exclude` entry in `scripts/public-snapshot.json` and an `excluded` row in `docs/public-release-audit.md`'s Findings table (`tests/repo/public-snapshot.test.ts` checks both).

  Don't touch `pod-docs/features.md` (the orchestrator's).
- **Files owned:** `packages/catalog/src/help-complete.test.ts` (new), `USER-GUIDE.md`, `pod-docs/feature-details/plain-words-help.md` (new), `pod-docs/feature-details/about-and-credit.md`, `packages/catalog/README.md`, `tests/repo/docs-plain-words.test.ts` (new), `scripts/public-snapshot.json`, `docs/public-release-audit.md`
- **Success criteria:**
  - `[test] every family passes familyChecks and all 110 requirements have exactly one entry — help-complete.test.ts › every requirement has its help`
  - `[test] all ten often-failed entries name DIBCAC in their mistakes — help-complete.test.ts › every often-failed entry says why`
  - `[test] the user guide's Plain words part names the fold's four parts, the draft label, OFTEN FAILED, and quotes notes.fold verbatim — docs-plain-words.test.ts › the user guide explains the help`
  - `[test] the user guide's Plain words part holds no PLAIN_WORDS_BANNED word and no help:review or help:approve — docs-plain-words.test.ts › the user guide's Plain words part is in plain words`
  - `[test] every test file › name the feature details cite exists — docs-plain-words.test.ts › the plain-words docs cite only what exists`
  - `[test] the README's two commands match the catalog's package.json script names and the flags the scripts read — docs-plain-words.test.ts › the README's commands are the real ones`
  - `[test] the new test is excluded from the snapshot with its audit row — public-snapshot.test.ts › every audit finding has a resolution (unchanged test, still green)`
- **Depends on:** C3, C4, C5, C6, C7 (and T1 through them)
- **One-way door:** none
- **Model:** sonnet
<!-- autopilot-run: started=2026-12-15T06:08:39Z sprints=2 waves=6 -->

## Sprint summary

- **Synced with merge-target:** up to date (main has no commits the plan branch lacks)
- **Slices shipped:** T1, C3, C4, C5, C6, C7, D1 — waves merged to `plain-words-help` on the full local gate (no CI on waves): fc6f8fa, e64796e, 4d4467a. All 110 requirements drafted; 0 reviewed (approval is the human's, per family)
- **Queue entries:** resolved 1 (T1's two script tests that assumed CM undrafted and AT unapproved: added to T1 and fixed), deferred 0
- **Slice log:**
  - `T1: top · high · test-first yes (helper); existing tests proven red in a scratch approve-and-fill state · runtime real help:approve on scratch data, reverted · 2 NOTEs · time lost none; follow-up fixed approve-help and review-pages tests`
  - `C3: top · high · test-first yes · runtime build check 54/110, CM/IA review pages offline · 3 NOTEs · time lost ~3 min (pnpm on PATH)`
  - `C4: top · high · test-first yes · runtime build check, SC review page offline · 2 NOTEs · time lost none`
  - `C5: top · medium · test-first yes · runtime SI/RA/CA review pages offline · 3 NOTEs · time lost ~2 min`
  - `C6: top · high · test-first yes · runtime MP/PE review pages offline · 2 NOTEs · time lost none`
  - `C7: top · high · test-first yes · runtime IR/MA/PS review pages offline · 2 NOTEs · time lost <5 min (timeout re-runs)`
  - `D1: sonnet · medium · test-first yes (docs tests); help-complete proven by mutation (data already complete) · runtime none (docs) · 4 NOTEs · time lost none`
  - No wave fix, no stalls. Gate: waves 1 and 2 hit only the known load timeouts (setup.test.ts, virus-check.test.tsx), passing alone; wave 3 fully green (2917 tests). Look: no UI change this sprint (content only; the fold and About were checked in help-frame).
- **Agent context at hand-back:** ~935k tokens — *each agent's final context size, not tokens billed*
