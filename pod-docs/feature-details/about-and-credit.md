# About and the credit footer

## What it is

An About page (`/about`) and a footer on every page that say who made Rampart, under which licence, and where the full licence and third-party notices are. The credit line, "Created by Hao Phan", is the plain-text attribution that `LICENSE` section 7(b) requires every copy to keep.

## How it works

- **The text** lives once, in `apps/api/src/contract/about.ts`: `AUTHOR_CREDIT`, `LICENSE_SPDX` (`AGPL-3.0-only`), `LICENSE_NAME`.
- **The page** is `apps/web/src/pages/about/AboutPage.tsx`. It is static and asks the api nothing, and it lists where `LICENSE` and `THIRD-PARTY-NOTICES.md` are.
- **The footer** is `apps/web/src/shell/Footer.tsx`, in the shell. The gate's own frame (`apps/web/src/auth/Gate.tsx`) carries it too, so the credit also shows on the wizard, the lock screen, two-step setup and sign-in.
- **About this help** is a section of the same page (`AboutThisHelp` in `AboutPage.tsx`): the five paragraphs of `notes.about`, the baseline, the often-failed source line, and a sentence and per-family list saying how many of the 110 requirements have help and how many a person has reviewed (`helpSummary()`). It is static and reads the bundled help data, never the api. Details and tests: [plain-words-help.md](plain-words-help.md).
- **Example:** open any page signed in, read the footer's credit, press the About link, and read the licence name and where the notices are.

## Why it's this way

- One constant, so a fork can't show a different credit in one place and keep it in another. The term is text only; logo and name rules are in the draft trademark policy.
- The footer is on the gate's frame too (wave fix be5169b), after the live check found screens without it.

## Watch out

- The credit must stay as plain text on every screen that shows legal notices. `apps/web/src/pages/about/about.test.tsx` and `Shell.test.tsx` pin it.
- The 7(b) wording and the licence choice are the human's to review before publishing ([decisions.md](../decisions.md), 2026-12-04, "The public-release defaults").

## History

- 2026-12-15 · plan plain-words-help · sprint help-content: the About this help section is documented with the plain-words help (D1) · [plain-words-help.md](plain-words-help.md)
- 2026-12-04 · plan self-hosted-foundation · sprint cui-and-open: the page, the footer and the gate frame's credit (G1, wave 1 fix) · [report](../reports/self-hosted-foundation.html)
