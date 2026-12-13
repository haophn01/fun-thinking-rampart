# Objective status and live score

## What it is
The assessment workspace. You mark each of the 320 NIST SP 800-171A objectives Met, Not Met, N/A or Not Assessed, with a note, and write implementation statements per requirement. The SPRS score and Conditional check update on every save.

## How it works
- Requirement status comes from its objectives (`packages/rules/src/status.ts`): Met when every objective is Met or N/A; Not Met when any is Not Met; otherwise Not Assessed. An all-N/A requirement counts as Met.
- Score (`score.ts`) starts at 110 and subtracts each Not Met requirement's points. 44 requirements are 5 points, 14 are 3, 51 are 1, and CA.L2-3.12.4 (the SSP) has none: with no SSP the result is "assessment incomplete".
- IA.L2-3.5.3 and SC.L2-3.13.11 deduct 3 or 5 by their implementation level.
- The API computes `evaluateAssessment(catalog, stored rows, REGULATION)` on every read and write; the web app runs the same function for its what-if score.
- Example: all Met, then 3.1.20[a] Not Met gives 109, "Not eligible", blocker "cannot go on a POA&M ... 32 CFR 170.21(a)(2)(iii)".
- Files: `apps/api/src/assessment/{repository,routes}.ts`, `apps/web/src/pages/assessment/`.
- **Instant saves and Recent (sprint responsive):** a status or level change shows and moves the score at once (`apps/web/src/look/instant.ts`, `pages/assessment/useAssessment.ts`), then "Saved ✓"; the request is sent outside any transition so navigation is never held, with a per-control queue. A failure undoes the change and says so by the control and in Recent under the top bar (in memory, the latest 20, Clear). If a save fails while a newer one waits, both are undone. The refuse switch and the AI drafts switch use the same hook.
- **The morph (sprint morph):** a requirement row's ID and the detail's `<h2>` title share the name `morphName('req', id)` (`look/Morph.tsx`, class `rp-morph`, 220 ms on `--rp-dur-page`), so opening a requirement glides its ID into the title and closing it glides it back. The row carries the name only while its requirement isn't the one shown; the title carries it while shown. Switching from A to B pairs both ways; a family change pairs nothing (the old list leaves under `rp-tab`). At 1280 px the list stays beside the detail and closing is choosing the family again; at phone width (where **Back to requirements** shows) the list hides while the detail shows, so **Back to requirements** scrolls the closed row back, centred, in the commit that shows it. At both widths, when the title would sit above the screen, opening brings the detail's top (the Back link at phone width, else the detail) to the top of the screen in that commit, so the glide pairs. Browser Back and Forward run the same morph (the transition history, `shell/transition-history.ts`), and Back puts the list back at the position it was left at.

## Why it's this way
- Objectives are first-class records, the gap the research found in every other tool.
- Point values come from 32 CFR 170.24(c)(2), not the research's 42/14/54 split: [decisions.md](../decisions.md#2026-11-23--sprs-point-values-from-32-cfr-17024c2).
- Single-statement requirements get one objective `[a]` so the total stays 320: [decisions.md](../decisions.md#2026-11-25--objective-ids-for-single-statement-requirements-agent-default--override-anytime).

## Watch out
- Status values are validated to exactly `met | not_met | na | not_assessed`; the rules don't check at runtime.
- The selected Not Met radio is filled Ink, not red (agent default).
- The score floor of -203 is derived from catalog data and pinned by a test.
- One morph name, one mounted element: a second element with the same name makes the browser skip the whole view transition. Chrome glides the pair only when both ends are on screen (an off-screen end only fades), which is why opening scrolls the detail into view (found by the plan review for desktop width too: a row low in the list left the title off screen).
- On a browser Back to the list, two things could scroll: the history's restore (`ScrollKeeper` in `shell/AppRouter.tsx`) and the list's "bring the closed row back". `ScrollKeeper` sits before the routes, so its layout effect runs first and the row is then in view; moving it after the routes gives two scrolls (`pages/assessment/back-morph.test.tsx` fails).
- At phone width, **Forward** onto a requirement whose details you had scrolled down lands at the top of the details, not where you were: the history restores the position, then the detail's own scroll (title above the screen) moves the details' top back into view, in the same commit (seen at 375 px: restore to 1441, then the details' top at 541). Open, reported by sprint morph X1.

## History
- 2026-11-25 · plan cmmc-l2-grc · built (assessment sprint, PRs #4 to #6) · [report](../reports/cmmc-l2-grc.html)
- 2026-12-13 · plan responsive · sprint responsive: Assessment status and level save instantly: the change shows at once, then "Saved ✓"; a failure undoes it with the undo words (and the api's reason) by the control and in Recent; clicking again while one saves is allowed, the last click wins. The family list cross-fades and a 4 px Red marker glides to the chosen family; docs (X1)
- 2026-12-13 · plan installer-ux · sprint morph: a requirement row's ID glides into the detail's title and back, at phone width with both ends brought into view (M1); browser Back and Forward run as transitions with the scroll kept (H1); the Back-into-the-list check and docs (X1)
- 2026-12-13 · plan installer-ux · review fix: the detail is brought into view at desktop width too, so a row low in the list still morphs (ff76388) · [report](../reports/installer-ux.html)
