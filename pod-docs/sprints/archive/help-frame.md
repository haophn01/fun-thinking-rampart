# Sprint: help-frame — the help format, the Plain words fold, About this help, review pages, and AC, AT, AU drafted

_From plan: pod-docs/plans/plain-words-help.md · Slug: help-frame · Status: done · Generated: 2026-12-14_

Built on `main` as cut into the plan branch `plain-words-help` (9b09c89). The human approved the plan as written on 2026-12-14, with look B (the folded sheet). Help is static data in `@rampart/catalog`. Nothing here touches the api, the database, the installer or the AI prompts.

**This machine:** never touch `C:\Program Files\Rampart`, `C:\ProgramData\Rampart`, the Docker projects `rampart-install` and `rampart-demo`, ports 3800–3809, 3460, 5460, 5432, 11434, `apps/api/data/` or `D:\Rampart-demo`. No installs, services, scheduled tasks or firewall changes. No new dependency; the lockfile stays frozen. Each engineer runs `pnpm install --frozen-lockfile` in their own worktree and never links the parent's `node_modules`. Leftovers go to `D:\Delete` and are never deleted. **Ports (base 3600):** status-board row *i* (1–7) uses 3600+10*i* for web, +1 for the api and +2 for its scratch Postgres (`TEST_DATABASE_URL`, never 5432). If a port won't bind (`known-issues/windows-excluded-port-ranges.md`), use the next free one below 3800 and say so in the report.

**Gate: no CI on wave work** (the human's rule). Each slice and each wave head merges to `plain-words-help` on the full local gate, `pnpm verify` with `TEST_DATABASE_URL` set. Only the final plan PR runs CI. A vitest worker crash on Windows (`known-issues/vitest-worker-crash-windows.md`) is re-run, not fixed here. Browser checks use agent-browser at 1280 × 800 and 375 × 812.

**No new colour or font.** L1 adds one text-size token (22 px) and the fold's controls to Look C's kit. Slice codes never start with W.

## Status board

| Wave | Slice | Title | Branch | PR | Status | Confidence | Depends on |
|------|-------|-------|--------|----|--------|------------|------------|
| 1 | H1 | Help format: schema, checks, loader, often-failed list, notes, build check | help-frame-H1 | merged | done | medium | — |
| 1 | L1 | Look: the folded sheet, the OFTEN FAILED stamp, the 22 px number token | help-frame-L1 | merged | done | medium | — |
| 2 | C1 | AC help drafted (22 entries) | help-frame-C1 | merged | done | medium | H1 |
| 2 | C2 | AT and AU help drafted (3 + 9 entries) | help-frame-C2 | merged | done | high | H1 |
| 3 | F1 | The Plain words fold and OFTEN FAILED mark on the requirement detail | help-frame-F1 | merged | done | medium | H1, L1, C1, C2 |
| 3 | A1 | About this help on the About page | help-frame-A1 | merged | done | medium | H1, L1, C1, C2 |
| 3 | R1 | Review pages per family, and the approve stamp command | help-frame-R1 | merged | done | low | H1, C1, C2 |

F1 and A1 wait for the content so their browser checks and counts use real AC, AT and AU entries.

## Shared contract

### Files (H1 creates every one; content slices fill theirs)

- `packages/catalog/data/help/<CODE>.json`, one per family, all 14 (`AC.json` … `SI.json`): `{ "family": "<CODE>", "entries": [ … ] }`. H1 writes each with `"entries": []`. A family with no entries is **not drafted yet**. `packages/catalog/data` is prettier-ignored. Write JSON with a 2-space indent and a trailing newline.
- `packages/catalog/data/help/often-failed.json`:
  ```json
  { "source": "One of the 10 requirements DIBCAC most often found not met in 117 assessments, 2019–2022 (government assessments, not CMMC certifications), as relayed by RSI Security.",
    "url": "https://blog.rsisecurity.com/cmmc-audit-findings/",
    "ids": ["SC.L2-3.13.11","IA.L2-3.5.3","SI.L2-3.14.1","RA.L2-3.11.1","RA.L2-3.11.2","AU.L2-3.3.3","AU.L2-3.3.4","AU.L2-3.3.5","IR.L2-3.6.3","CM.L2-3.4.1"] }
  ```
- `packages/catalog/data/help/notes.json`: the legal wording in one place, so counsel can change it without changing code:
  - `fold`: `Plain-words guidance, not legal advice and not an assessment. Your company is responsible for what it reports.`
  - `about`, five paragraphs:
    1. `Plain words is short help for each NIST SP 800-171 Rev 2 requirement: what it asks in everyday words, an example statement with [your facts] blanks to replace, the evidence an assessor usually asks to see, and common mistakes.`
    2. `Rampart's makers drafted it with AI assistance, in their own words, from the NIST requirement and assessment objective text. It is not copied from the DoD assessment guides, the Cyber AB or any consultant's material, and it never replaces the NIST text, which is shown above it as published.`
    3. `It is general guidance, not legal advice and not an assessment. An assessor may ask for more or different evidence. Your company is responsible for what it reports, including its SPRS score and every statement in its SSP: describe what is in place today, and keep plans apart from what is done.`
    4. `Examples are starting points to adapt. Never paste one as it is: assessors reject statements that don't match your own systems.`
    5. `Each entry shows whether a person has reviewed it. An entry marked DRAFT — NOT YET REVIEWED has not been checked yet.`

### Types and exports (`@rampart/catalog`, new modules; `src/types.ts` stays frozen)

```ts
export const HELP_BASELINE = 'NIST SP 800-171 Rev 2';
export interface RequirementHelp {
  requirementId: RequirementId;
  asks: string;               // what it asks, in a small shop's words
  exampleStatement: string;   // with at least one [bracketed] blank
  usualEvidence: string[];
  commonMistakes: string[];
  reviewedBy: string | null;  // null until the human approves the family
  reviewedOn: string | null;  // YYYY-MM-DD, null with reviewedBy
  baseline: typeof HELP_BASELINE;
}
export interface HelpFamilyFile { family: FamilyCode; entries: RequirementHelp[] }
export interface OftenFailedList { source: string; url: string; ids: RequirementId[] }
export interface HelpNotes { fold: string; about: string[] }
export interface HelpIndex { families: HelpFamilyFile[]; oftenFailed: OftenFailedList; notes: HelpNotes }
export interface HelpSummary { baseline: string; requirements: number; withHelp: number; reviewed: number;
  families: { code: FamilyCode; entries: number; reviewed: number }[] } // families with entries only, NIST order
export interface HelpWarning { requirementId: RequirementId; field: string; sentence: string; words: number }
export type BlankSegment = { kind: 'text' | 'blank'; text: string }; // a blank's text keeps its brackets

export function parseHelp(catalog: Catalog, raw: { families: unknown[]; oftenFailed: unknown; notes: unknown }): HelpIndex; // throws Error naming every problem
export function helpProblems(catalog: Catalog, raw: …same…): string[];  // [] when valid; parseHelp throws with these
export function loadHelp(): HelpIndex;              // the bundled files, validated on first use, cached
export function getHelp(id: RequirementId): RequirementHelp | undefined;
export function isOftenFailed(id: RequirementId): boolean;
export function helpSummary(index?: HelpIndex): HelpSummary;
export function longSentences(text: string, limit?: number): { sentence: string; words: number }[]; // limit 25
export function helpWarnings(index: HelpIndex): HelpWarning[];
export function splitBlanks(text: string): BlankSegment[];
```
The loader imports the 17 JSON files statically, the same way `load.ts` imports the catalog. It does not use `import.meta.glob`, because the api's tsup bundle can't handle it.

### Rules and their edges (enforced by `helpProblems`; every message names the file and the requirement id)

- **Family file:** `family` matches the file name. Entries are either 0 (not drafted: no fold and not counted) or exactly the family's requirements, in catalog order. A partial family is an error that lists the missing ids. An unknown id, an id from another family, a duplicate, an out-of-order entry or an unknown key (strict objects) is an error.
- **Text:** `asks` and `exampleStatement` are non-empty after trimming and at most 500 characters. `usualEvidence` has 1–6 items and `commonMistakes` has 1–5. Each item is non-empty and at most 200 characters. Whitespace only counts as empty.
- **Blanks (exampleStatement only):** at least one `[…]` with non-blank text inside. `[]` and `[  ]` are errors, and so are an unmatched `[` or `]` and nested brackets. In the example, every bracket pair is a blank, so don't write objective letters like `[a]` there. Other fields may contain brackets, and they render as plain text.
- **Review stamp:** `reviewedBy` and `reviewedOn` are both null or both set. A set `reviewedBy` is non-empty, and a set `reviewedOn` is a real ISO date.
- **Baseline:** exactly `HELP_BASELINE`.
- **NIST text is not copied into the help:** a run of **8 or more** consecutive words (lower-cased, punctuation stripped) shared with the requirement's text or any of its objectives' text is an error. A run of 7 is fine.
- **Words that mislead (FCA risk):** any field containing `guarantee`, `fully compliant`, `100% compliant`, `will pass` or `ensures compliance` (case-insensitive) is an error. An example containing `we will`, `will be`, `plan to` or `planned` is an error, because examples state what is in place today.
- **Often-failed list:** each id exists in the catalog, with no duplicates. `isOftenFailed` is true for exactly those ten and false for every other id, including unknown ones. It doesn't depend on whether the family has help.
- **Readability (a warning, never an error):** each sentence of `asks`, `exampleStatement` and each list item over 25 words gives one `HelpWarning`. A sentence ends at `.`, `!` or `?` followed by whitespace or the end. Words are whitespace-separated, and a `[…]` blank counts as one word. 25 words gives no warning, 26 gives one.
- **`splitBlanks`:** `'Only [3 staff] use [the PC].'` gives text `Only `, blank `[3 staff]`, text ` use `, blank `[the PC]`, text `.`. Text with no blanks is one text segment, and an empty string gives `[]`.
- **Build check:** `pnpm --filter @rampart/catalog build` (so `pnpm -r build` and `pnpm verify` run it) runs `scripts/check-help.ts`. It prints one line per warning, `warning: <id> <field>: <words> words: "<sentence>"`, then `help: <withHelp> of 110 requirements, <reviewed> reviewed`, and exits 0. On a schema problem it prints each one as `error: …` and exits 1.

### The fold (look B; L1 builds the controls, F1 uses them)

```tsx
// apps/web/src/look/FoldSheet.tsx
export const FOLD_WORDS = { open: 'OPEN ▾', close: 'CLOSE ▴' } as const;
export function FoldSheet(p: { title: string; status?: ReactNode; open: boolean;
  onToggle: (next: boolean) => void; children: ReactNode }): JSX.Element;
export function FoldSection(p: { number: string; label: string; children: ReactNode }): JSX.Element;
// apps/web/src/look/remembered.ts
export function useRememberedOpen(key: string): [boolean, (next: boolean) => void];
```
- **Head:** a full-width Sheet row at least 44 px high. It holds one `<button type="button" aria-expanded aria-controls>`, whose accessible name is the title, with the visible `FOLD_WORDS` word set `aria-hidden`, and the `status` beside the button. The status shows open or closed. Enter, Space and a click toggle it. Use no `<details>` element, triangle marker or icon.
- **Body:** stays in the DOM with `hidden` while closed. Open, it is a ruled Sheet. Sections stack in one column under 768 px and form a 2 × 2 grid from 768 px. A section number (`01`–`04`) is Space Mono 700 at the new token `--rp-text-number` (22 px), and the label is Space Mono caps at 16 px. Opening and closing happen at once, with no new animation.
- **Remembered:** `localStorage['rampart.plainWords']` is `'open'` or `'closed'`. The default is closed, and any other value reads as closed. A read that throws reads as closed. A write that throws still toggles in memory and shows nothing. One value covers every requirement, and another tab picks it up when its fold next mounts.
- **Stamp:** `InspectionStamp` gets a third variant, `{ mark: 'often_failed' }`. It shows the word `OFTEN FAILED`, rotated, Red on its own Sheet face, Space Mono 700 at 16 px, with `role="img"` and `aria-label="Stamp: OFTEN FAILED"`. Red never sits on Vellum.
- **Colours:** Ink, Graphite, Blue (the blanks) and Red (the stamp, the draft label and the ✕ on mistakes), all on Sheet. Every pair is at least 4.5:1.

**On the requirement detail (F1):** the order is ID `<h2>` (the morph stays on the `<h2>` alone) with the stamp beside it, then the source line, the facts, the NIST text, the fold, and the objectives as today.
- **Often failed:** the stamp, plus a Graphite line under the ID row that reads `oftenFailed.source`.
- **Fold:** shown only when `getHelp(id)` gives an entry. The title is `Plain words`. With `reviewedBy` null, the status is `DRAFT — NOT YET REVIEWED` in Red. Otherwise it is `Reviewed <reviewedOn>` in Graphite.
- **Sections:** `01 WHAT IT ASKS`, `02 EXAMPLE TO ADAPT` (each `splitBlanks` blank in a Blue span, brackets kept), `03 USUAL EVIDENCE` (a list) and `04 COMMON MISTAKES` (a list, each item with a Red `✕` set `aria-hidden`).
- **Note:** after the sections, `notes.fold` in Graphite, then `Written for NIST SP 800-171 Rev 2.`
- **What-if:** what-if mode doesn't change the fold.

### Content rules (C1, C2)

- The engineer writes each entry in their own words, using only the requirement and 800-171A objective text in `packages/catalog/data/nist-800-171-r2.json`. Never copy or closely paraphrase the DoD Assessment Guide, the Cyber AB or any vendor's guide. The engineer has none of them open and fetches none.
- **asks:** 1–3 short sentences that cover every lettered objective of the requirement, addressed to a small shop owner. **Example:** a first-person shop statement of what is in place today, with `[bracketed]` blanks for every shop-specific fact (names, systems, counts, frequencies, tools). It names no real vendor or product, sets no deadline, and promises nothing.
- **Evidence:** what an assessor usually asks to see. **Mistakes:** common gaps; for an often-failed requirement, include the research's reason (`pod-docs/research/plain-words-help.md`, the DIBCAC line).
- Every entry has `reviewedBy` and `reviewedOn` null and `baseline` set to `HELP_BASELINE`, with no readability warnings.

### Review pages and approval (R1)

- `pnpm --filter @rampart/catalog help:review -- --out <folder>` writes `<CODE>.html` into `<folder>` for every drafted family and nothing else. It never deletes a file. Without `--out`, it exits 1 and writes nothing. Code never quotes a `pod-docs/` path (the public snapshot test refuses one). The orchestrator's folder is `pod-docs/reviews/plain-words-help`, passed on the command line.
- **A page:** one self-contained HTML file with inline CSS, no script and no remote fetch. It opens with the family name and the review state, then has one block per entry: the id, the NIST text and the objectives as published, the four parts (blanks marked), and `DRAFT — NOT YET REVIEWED` or `Reviewed by <name> on <date>`. It ends with the reply line `Reply "approve <CODE>", or send the changes you want.` All text is HTML-escaped. The same data always gives the same bytes, with no "generated at" time.
- `pnpm --filter @rampart/catalog help:approve -- --family <CODE> --by "<name>" --on <YYYY-MM-DD>` sets `reviewedBy` and `reviewedOn` on every entry of that family and changes nothing else. Other families' files stay byte-identical. An unknown or undrafted family, an empty name, or a date that isn't real exits 1 and leaves the file unchanged. Running it again with the same values changes nothing, and new values overwrite. Approving and stamping are the human's and the orchestrator's job, not this sprint's.

## Per-slice detail

### H1: Help format: schema, checks, loader, often-failed list, notes, build check
- **Scope:** everything under **Files** and **Types and exports**, and every rule in **Rules and their edges**. Export the new names from the package root. Don't touch `src/types.ts`, `src/load.ts` or the catalog JSON. Add `"build": "tsx scripts/check-help.ts"` to the catalog's scripts. If a repo test pins package scripts, update it in this slice.
- **Files owned:** `packages/catalog/src/help.ts` (new), `packages/catalog/src/help-load.ts` (new), `packages/catalog/src/help.test.ts` (new), `packages/catalog/src/help-load.test.ts` (new), `packages/catalog/src/index.ts`, `packages/catalog/scripts/check-help.ts` (new), `packages/catalog/scripts/check-help.test.ts` (new), `packages/catalog/data/help/*.json` (new, 17 files), `packages/catalog/package.json`, `packages/catalog/README.md`
- **Success criteria:**
  - `[test] a valid drafted family and an empty family both parse — help.test.ts › accepts a complete family and an undrafted one`
  - `[test] a partial family is an error naming the missing ids — help.test.ts › a partial family lists what is missing`
  - `[test] unknown id, other family's id, duplicate, out of order, unknown key and family/file mismatch are each errors — help.test.ts › refuses ids and keys that don't belong`
  - `[test] empty, whitespace-only and over-length text and list sizes outside the limits are errors — help.test.ts › text limits`
  - `[test] no blank, [] or [  ], an unmatched bracket and nesting are errors; one good blank passes — help.test.ts › example blanks`
  - `[test] a review stamp with one half missing, an empty name or a bad date is an error — help.test.ts › review stamp pairs`
  - `[test] an 8-word run from the requirement or an objective is an error and a 7-word run is not — help.test.ts › nist text is not copied`
  - `[test] each misleading phrase, and future tense in the example, is an error, case-insensitive — help.test.ts › misleading words`
  - `[test] 25 words gives no warning, 26 gives one, and a blank counts as one word — help.test.ts › long sentences`
  - `[test] splitBlanks gives the contract's segments, including no blanks and the empty string — help.test.ts › split blanks`
  - `[test] the bundled files load: 14 families, the ten often-failed ids exactly, and the two notes verbatim — help-load.test.ts › bundled help loads`
  - `[test] isOftenFailed is true for the ten and false for others and unknown ids; getHelp of an undrafted family is undefined — help-load.test.ts › lookups`
  - `[test] helpSummary counts 0 drafted, some reviewed and all reviewed correctly — help-load.test.ts › summary counts`
  - `[test] check-help exits 0 and prints warnings and the summary line; on an invalid file it prints errors and exits 1 — check-help.test.ts › build check`
- **Depends on:** —
- **One-way door:** none
- **Model:** top

### L1: Look: the folded sheet, the OFTEN FAILED stamp, the 22 px number token
- **Scope:** `FoldSheet`, `FoldSection`, `FOLD_WORDS` and `useRememberedOpen` exactly as the contract's **The fold** states them. Also the `InspectionStamp` `mark` variant and `--rp-text-number` (22 px) in `tokens.ts`, `tokens.css` and its test. Export the new names from `look/index.ts`. No colour token, no font, no animation.
- **Files owned:** `apps/web/src/look/FoldSheet.tsx` (new), `apps/web/src/look/FoldSheet.module.css` (new), `apps/web/src/look/remembered.ts` (new), `apps/web/src/look/fold.test.tsx` (new), `apps/web/src/look/InspectionStamp.tsx`, `apps/web/src/look/InspectionStamp.module.css`, `apps/web/src/look/inspection.test.tsx`, `apps/web/src/look/tokens.ts`, `apps/web/src/look/tokens.css`, `apps/web/src/look/tokens.test.ts`, `apps/web/src/look/contrast.test.ts`, `apps/web/src/look/guards.test.ts` (only if the new token needs it), `apps/web/src/look/index.ts`
- **Success criteria:**
  - `[test] closed by default, body hidden, aria-expanded false; a click, Enter or Space opens it and again closes it — fold.test.tsx › opens and closes by mouse and keyboard`
  - `[test] the button's accessible name is the title, the OPEN/CLOSE word follows the state, and the status shows open and closed — fold.test.tsx › head shows title, word and status`
  - `[test] sections render their number and label — fold.test.tsx › numbered sections`
  - `[test] stored 'open' opens; missing, unknown and a throwing read are closed; a throwing write still toggles — fold.test.tsx › remembered open state`
  - `[test] the stamp variant has role img, the label "Stamp: OFTEN FAILED" and the word — inspection.test.tsx › often failed mark`
  - `[test] --rp-text-number is 22 px in both tokens.ts and tokens.css — tokens.test.ts › number size token`
  - `[test] every text pair in FoldSheet.module.css and the stamp is a token pair at 4.5:1 or better, and none is red on Vellum — contrast.test.ts › the folded sheet keeps body contrast`
  - `[test] every font-size in FoldSheet.module.css is a token of 16 px or more, and the head is at least 44 px — fold.test.tsx › sizes`
- **Depends on:** —
- **One-way door:** none
- **Model:** top

### C1: AC help drafted (22 entries)
- **Scope:** fill `AC.json` with the 22 AC entries under the contract's **Content rules**. Change no code.
- **Files owned:** `packages/catalog/data/help/AC.json`, `packages/catalog/src/help-ac.test.ts` (new)
- **Success criteria:**
  - `[test] AC has exactly its 22 requirements in catalog order — help-ac.test.ts › AC is complete`
  - `[test] helpProblems is empty for the bundled files — help-ac.test.ts › AC passes the schema`
  - `[test] every AC entry is unreviewed with the Rev 2 baseline and an example with at least one blank — help-ac.test.ts › AC entries are drafts with blanks`
  - `[test] helpWarnings has no AC entry — help-ac.test.ts › AC reads plainly`
- **Depends on:** H1
- **One-way door:** none
- **Model:** top

### C2: AT and AU help drafted (3 + 9 entries)
- **Scope:** fill `AT.json` and `AU.json` under the contract's **Content rules**. AU.L2-3.3.3, 3.3.4 and 3.3.5 are often failed: put the research's reasons in their mistakes. Change no code.
- **Files owned:** `packages/catalog/data/help/AT.json`, `packages/catalog/data/help/AU.json`, `packages/catalog/src/help-at-au.test.ts` (new), `packages/catalog/src/help-load.test.ts` (added 2026-12-15: its drafted-family test assumed AU and AC were empty)
- **Success criteria:**
  - `[test] AT has its 3 and AU its 9 requirements, in catalog order — help-at-au.test.ts › AT and AU are complete`
  - `[test] helpProblems is empty for the bundled files — help-at-au.test.ts › AT and AU pass the schema`
  - `[test] every entry is unreviewed with the Rev 2 baseline and an example with at least one blank — help-at-au.test.ts › AT and AU entries are drafts with blanks`
  - `[test] helpWarnings has no AT or AU entry — help-at-au.test.ts › AT and AU read plainly`
- **Depends on:** H1
- **One-way door:** none
- **Model:** top

### F1: The Plain words fold and OFTEN FAILED mark on the requirement detail
- **Scope:** **On the requirement detail** as the contract states it, built only from L1's controls and tokens and H1's lookups. Add `PlainWords.tsx` for the fold's content. Don't change saves, objectives, the morph or what-if. If a sibling test in `pages/assessment/` pins the detail's children and breaks, update it here.
- **Files owned:** `apps/web/src/pages/assessment/PlainWords.tsx` (new), `apps/web/src/pages/assessment/plain-words.test.tsx` (new), `apps/web/src/pages/assessment/RequirementDetail.tsx`, `apps/web/src/pages/assessment/assessment.module.css`, `apps/web/src/pages/assessment/browse.test.tsx`, `apps/web/src/pages/assessment/responsive.test.tsx`, `apps/web/src/pages/assessment/ai-draft-line.test.tsx` (added 2026-12-15: its `/draft/i` checks match the new draft label)
- **Success criteria:**
  - `[test] AC.L2-3.1.1 shows the fold closed under the NIST text and before the objectives; opening it shows 01–04 with its real help and the note — plain-words.test.tsx › the fold sits under the NIST text, closed`
  - `[test] an entry with reviewedBy null shows DRAFT — NOT YET REVIEWED; a reviewed one shows "Reviewed <date>" and no draft label — plain-words.test.tsx › draft label and review date`
  - `[test] example blanks render as marked spans with brackets kept, and the text between them stays plain — plain-words.test.tsx › blanks are marked`
  - `[test] a requirement of an undrafted family (CM.L2-3.4.2) shows no fold — plain-words.test.tsx › no help, no fold`
  - `[test] all ten often-failed requirements show the stamp and source line, and a non-listed one (AC.L2-3.1.2) shows neither — plain-words.test.tsx › often failed, and only those`
  - `[test] opening the fold on one requirement keeps it open on the next and after a remount — plain-words.test.tsx › open state is remembered`
  - `[test] the ID <h2> still carries the morph name and the stamp sits outside it — plain-words.test.tsx › morph stays on the title`
  - `[manual] matches look B at 1280 × 800 (2 × 2 sections) and 375 × 812 (one column), with no text under 16 px, the stamp beside the ID and a visible focus ring on the head — agent-browser on /assessment?family=AU&req=AU.L2-3.3.3, closed and open`
- **Depends on:** H1, L1, C1, C2
- **One-way door:** none
- **Model:** sonnet

### A1: About this help on the About page
- **Scope:** an `About this help` section on `/about`, below the current sheet. It holds the `notes.about` paragraphs, `Baseline: NIST SP 800-171 Rev 2.`, the often-failed source line, and the review state from `helpSummary()`:
  - `<withHelp> of 110 requirements have plain-words help so far; <reviewed> of them are reviewed.`
  - when `withHelp` is 0: `No requirement has plain-words help yet.`
  - when every entry is reviewed: `… all of them are reviewed.`
  - then one line per drafted family: `<CODE> · <reviewed> of <entries> reviewed`.

  Keep it static (no api).
- **Files owned:** `apps/web/src/pages/about/AboutPage.tsx`, `apps/web/src/pages/about/about.module.css`, `apps/web/src/pages/about/about.test.tsx`
- **Success criteria:**
  - `[test] the section shows the five notes.about paragraphs verbatim, the baseline and the often-failed source — about.test.tsx › about this help says what it is and is not`
  - `[test] with the bundled data it reads "34 of 110 … 0 of them are reviewed" and lists AC, AT, AU — about.test.tsx › review state from the data`
  - `[test] a summary with 0 drafted, and one with every entry reviewed, give their own sentences — about.test.tsx › review state edges`
  - `[test] the author credit and licence lines are unchanged — about.test.tsx › credit stays`
  - `[manual] the section reads as Look C at 1280 × 800 and 375 × 812, with no text under 16 px — agent-browser on /about`
- **Depends on:** H1, L1, C1, C2
- **One-way door:** none
- **Model:** sonnet

### R1: Review pages per family, and the approve stamp command
- **Scope:** **Review pages and approval** as the contract states them, using H1's loader and `splitBlanks`. Add the `help:review` and `help:approve` scripts. Generate and commit the AC, AT and AU pages into `pod-docs/reviews/plain-words-help/` by running the command.
- **Files owned:** `packages/catalog/scripts/review-pages.ts` (new), `packages/catalog/scripts/review-pages.test.ts` (new), `packages/catalog/scripts/approve-help.ts` (new), `packages/catalog/scripts/approve-help.test.ts` (new), `packages/catalog/package.json`, `pod-docs/reviews/plain-words-help/AC.html` (new), `pod-docs/reviews/plain-words-help/AT.html` (new), `pod-docs/reviews/plain-words-help/AU.html` (new)
- **Success criteria:**
  - `[test] a page holds each entry's id, NIST text, objectives, four parts, review state and the reply line — review-pages.test.ts › a family page holds every entry`
  - `[test] <, > and & in any field are escaped, and the page has no <script> and no http(s) fetch — review-pages.test.ts › pages are safe and offline`
  - `[test] same data gives the same bytes; only drafted families get a page; other files in the folder are untouched — review-pages.test.ts › deterministic, drafted families only`
  - `[test] no --out exits 1 and writes nothing — review-pages.test.ts › needs an out folder`
  - `[test] approve stamps every entry of the family and leaves the other files byte-identical — approve-help.test.ts › stamps one family`
  - `[test] unknown family, undrafted family, empty name and a bad date each exit 1 with the file unchanged — approve-help.test.ts › refuses bad input`
  - `[test] the same values again change nothing, and a new date overwrites — approve-help.test.ts › repeat runs`
  - `[manual] AC.html opens offline in a browser and reads cleanly, with blanks visible and the draft state clear — open the committed file`
- **Depends on:** H1, C1, C2
- **One-way door:** none
- **Model:** sonnet
<!-- autopilot-run: started=2026-12-15T06:08:39Z sprints=1 waves=3 -->

## Sprint summary

- **Synced with merge-target:** up to date (main has had no new commits since 9b09c89)
- **Slices shipped:** H1, L1, C1, C2, F1, A1, R1 — waves merged to `plain-words-help` on the full local gate (no CI, per the human's rule): 4169396, 94547f7, ed421b2
- **Queue entries:** resolved 5, deferred 2 — the 22 px token outside the size scale (L1, someday); the OFTEN FAILED stamp wraps under the id at 375 px (F1, look default: leave it)
- **Slice log:**
  - `H1: top · medium · test-first yes · runtime catalog build check on good and broken data · 4 NOTEs · time lost none (pnpm shim)`
  - `L1: top · medium · test-first yes · runtime real FoldSheet in a Vite harness at 1280 and 375 · 4 NOTEs · time lost a stray cat > waited 120 s`
  - `C1: top · medium · test-first yes · runtime getHelp/helpSummary via tsx · 3 NOTEs · time lost none (blocked on H1's loader test; C2 fixed it)`
  - `C2: top · high · test-first yes · runtime getHelp/isOftenFailed via tsx · 2 NOTEs · time lost none (fixed H1's loader test, file added to its ownership)`
  - `F1: sonnet · medium · test-first yes · runtime Vite + mock api at 1280 and 375 · 1 NOTE · time lost ~5 min (pnpm on PATH); follow-up narrowed ai-draft-line.test.tsx`
  - `A1: sonnet · medium · test-first yes · runtime Vite + mock api at 1280 and 375 · 1 NOTE · time lost none`
  - `R1: sonnet · low · test-first partly — tests written after the code; a red check afterwards made every rule fail · runtime review pages written, AC.html in a browser at 375 · 4 NOTEs · time lost push refused by the permission check (password wording); the human approved the push`
  - No wave fix. Orchestrator's look check on the wave 3 head with a scratch database: 1280 ✓ · 375 ✓ · close-ups: fold closed/open, OFTEN FAILED stamp, draft label, CM without help, About counts · colors: match (Red #E10600 on Sheet #FFFFFF, Space Mono 22 px numbers) · defects: none (stamp wrap at 375 is the logged default)
  - Gate: each wave's `pnpm verify` had only load timeouts and the known Windows worker crash (`setup.test.ts`, plus 3 repo tests in wave 3), all passing when re-run alone; recorded in `known-issues/vitest-worker-crash-windows.md`.
- **Agent context at hand-back:** ~851k tokens — *each agent's final context size, not tokens billed*
