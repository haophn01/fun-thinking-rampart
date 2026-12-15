# Plain-words help

## What it is

Short help for each of the 110 NIST SP 800-171 Rev 2 requirements, written in a small shop's words. On a requirement it shows as a **Plain words** fold under the NIST text; on the About page it shows as an **About this help** section. Ten requirements carry an **OFTEN FAILED** mark. Every entry says whether a person has reviewed it.

In the shop's words: "Under each requirement, open Plain words to see what it asks, an example to adapt, the evidence an assessor usually wants, and the mistakes shops make." The shop's part is in `USER-GUIDE.md`, Step 3.

Plan plain-words-help built it in sprints help-frame (the format, the fold, About this help, review pages), help-content (all 110 entries, the docs and the 110-of-110 check) and ran the human's review in between. It is static data in `@rampart/catalog`; nothing here touches the api, the database, the installer or the AI prompts.

## How it works

- **The data** is `packages/catalog/data/help/<CODE>.json`, one file per family, plus `often-failed.json` and `notes.json` in the same folder. `packages/catalog/src/help.ts` defines the entry (`RequirementHelp`) and every rule: `helpProblems` lists the problems and `parseHelp` throws on any. The rules are described in `packages/catalog/README.md` under Plain-words help; read them there and in `help.ts` rather than here, so they stay in one place. `packages/catalog/src/help-load.ts` imports the files statically (a new family file needs a new import), validates on first use and caches. Its public calls are `getHelp`, `isOftenFailed`, `helpSummary` and `loadHelp`.
- **The wording of the notes** lives in `packages/catalog/data/help/notes.json`: `fold` (the line at the foot of the fold) and `about` (five paragraphs for About). Counsel can change it without changing code.
- **The fold** is `apps/web/src/pages/assessment/PlainWords.tsx`, used by the requirement detail only when the requirement has help. It sits under the NIST text, closed until opened; the choice (open or closed) is one stored value for every requirement (`rampart.plainWords`), read and written by `useRememberedOpen` and drawn by `FoldSheet`, both in `apps/web/src/look/`. Its four numbered parts are WHAT IT ASKS, EXAMPLE TO ADAPT (each `[blank]` in Blue, brackets kept), USUAL EVIDENCE and COMMON MISTAKES. Its head shows **DRAFT — NOT YET REVIEWED** or **Reviewed `<date>`**.
- **OFTEN FAILED** is a red stamp (`InspectionStamp`, mark `often_failed`) on each requirement named in `packages/catalog/data/help/often-failed.json`, with that file's `source` line under it. Source: one of the 10 requirements DIBCAC most often found not met in 117 assessments, 2019–2022 (government assessments, not CMMC certifications), as relayed by RSI Security (link in the file). Its age is part of the line, so a reader can judge it. Each of the ten entries' common mistakes says that DIBCAC found it often not met, and why.
- **About this help** is `AboutThisHelp` in `apps/web/src/pages/about/AboutPage.tsx`; see [about-and-credit.md](about-and-credit.md). It reads `notes.about`, the baseline, the often-failed `listSource` line (about the whole list; the one-requirement `source` line stays on the detail) and `helpSummary()` (how many of 110 have help, how many are reviewed, per family).
- **The review pages**: `pnpm --filter @rampart/catalog help:review -- --out <absolute folder>` runs `packages/catalog/scripts/review-pages.ts` and writes one `<CODE>.html` per drafted family: the NIST text and objectives next to the help, blanks marked, the state on top and the approve command at the foot. Pages are self-contained and offline. The human reads them (kept under `pod-docs/reviews/plain-words-help/`) before approving.
- **Approval**: `pnpm --filter @rampart/catalog help:approve -- --family <CODE> --by "<name>" --on <YYYY-MM-DD>` runs `packages/catalog/scripts/approve-help.ts`, which stamps `reviewedBy` and `reviewedOn` on every entry of one family and changes nothing else. **Only the human runs it, on the real data, after reading that family's page.** No agent runs it on real data; tests run it on a copy (`--dir`). Until a family is approved its entries read DRAFT — NOT YET REVIEWED, in the fold and in About's count. Commands and what each refuses: `packages/catalog/README.md`, Review and approve.
- **The build check**: `packages/catalog/scripts/check-help.ts` is the catalog package's build, so `pnpm build` and `pnpm verify` stop on any invalid help file. It prints a warning for each sentence over 25 words and a summary line.
- **The 110-of-110 check**: `packages/catalog/src/help-family-checks.ts` (`familyChecks`, test support) lists each family's problems, and `help-complete.test.ts` runs it over all 14 families. It holds whatever is approved.
- **Example:** open Assessment, open `SC.L2-3.13.11`, see the red OFTEN FAILED stamp and its source line, open Plain words, read the four parts, then reload and see the fold still open.

## Why it's this way

- It is written in Rampart's own words from the NIST requirement and objective text only, never from the DoD Assessment Guide, the Cyber AB or a vendor's guide, and the 8-word rule in `help.ts` catches copied runs. It is guidance, not legal advice (the fold's note).
- The example says what is in place **today**, in the first person, with a blank for every shop fact; promises and plans are refused by the checks. Shops adapt the example and never paste it, because an assessor rejects statements that don't match the shop.
- Review is a person's act with a name and a date, not a flag in code, so a draft can never read as checked.
- The fold's open state is one value for every requirement, so a shop reading many in a row isn't made to reopen it.

## Watch out

- A broken help file breaks every consumer, because `loadHelp()` throws. Run the catalog build after any edit.
- No test may hard-code which entries are reviewed or a count of drafts: approval changes the data. Build a draft or a reviewed entry in the test.
- `help:review` writes into the folder you give it; use an absolute folder outside the repo, because `pnpm --filter` runs in the package folder.
- `tests/repo/docs-plain-words.test.ts` reads this file, so it is excluded from the public snapshot (`scripts/public-snapshot.json`, with its row in `docs/public-release-audit.md`).
- The guide's Plain words part quotes `notes.fold` word for word; changing the note in `notes.json` fails that test until the guide matches.

## Tests

- The entries and the 110 of 110: `packages/catalog/src/help-complete.test.ts` › every requirement has its help; `packages/catalog/src/help-complete.test.ts` › every often-failed entry says why
- The rules: `packages/catalog/src/help.test.ts` › text limits; `packages/catalog/src/help.test.ts` › example blanks; `packages/catalog/src/help.test.ts` › review stamp pairs; `packages/catalog/src/help.test.ts` › nist text is not copied; `packages/catalog/src/help.test.ts` › misleading words
- The loader: `packages/catalog/src/help-load.test.ts` › bundled help loads; `packages/catalog/src/help-load.test.ts` › summary counts
- The family checks: `packages/catalog/src/help-family-checks.test.ts` › each problem is named; `packages/catalog/src/help-family-checks.test.ts` › often-failed reasons
- The fold: `apps/web/src/pages/assessment/plain-words.test.tsx` › the fold sits under the NIST text, closed; `apps/web/src/pages/assessment/plain-words.test.tsx` › draft label and review date; `apps/web/src/pages/assessment/plain-words.test.tsx` › blanks are marked; `apps/web/src/pages/assessment/plain-words.test.tsx` › open state is remembered
- OFTEN FAILED: `apps/web/src/pages/assessment/plain-words.test.tsx` › often failed, and only those; `apps/web/src/pages/assessment/plain-words.test.tsx` › all ten often-failed requirements carry the stamp and source line; `apps/web/src/look/inspection.test.tsx` › often failed mark
- About this help: `apps/web/src/pages/about/about.test.tsx` › about this help says what it is and is not; `apps/web/src/pages/about/about.test.tsx` › review state from the data; `apps/web/src/pages/about/about.test.tsx` › review state edges
- Review pages: `packages/catalog/scripts/review-pages.test.ts` › a family page holds every entry; `packages/catalog/scripts/review-pages.test.ts` › needs an out folder
- Approval: `packages/catalog/scripts/approve-help.test.ts` › stamps one family; `packages/catalog/scripts/approve-help.test.ts` › refuses bad input; `packages/catalog/scripts/approve-help.test.ts` › repeat runs
- The build check: `packages/catalog/scripts/check-help.test.ts` › build check
- These docs: `tests/repo/docs-plain-words.test.ts` › the user guide explains the help; `tests/repo/docs-plain-words.test.ts` › the plain-words docs cite only what exists

## History

- 2026-12-14 · plan plain-words-help · sprint help-frame: the format, loader, build check, the fold, About this help, review pages and the approve command; AC, AT and AU drafted
- 2026-12-15 · plan plain-words-help · sprint help-content: all 110 requirements drafted, the 110-of-110 check, the user guide's Plain words part and these docs (D1)
- 2026-12-15 · plan plain-words-help · final report and PR #135 (review pass): [report](../reports/plain-words-help.html)
