# Plan: Plain-words help for each requirement

_Generated: 2026-12-14 · Status: active_
Merge target: main · Plan branch: plain-words-help · Port base: 3600

## Goal
Every one of the 110 NIST SP 800-171 Rev 2 requirements gets short, plain-words help: what it asks in a small shop's words, an example statement with `[your facts]` blanks, the usual evidence, and common mistakes. It shows in a "Plain words" fold on the requirement's detail in Assessment. It is written once, approved by the human family by family, and shipped as data with the catalog, so it needs no AI and works on any PC.

## Why
Filling in the assessment is the main job in Rampart, and a small contractor often can't tell what a requirement is really asking or what an assessor wants to see. Research (`pod-docs/research/plain-words-help.md`) found no free Level 2 guide that gives an example, evidence and mistakes for each requirement, so this is original writing. It also found that assessors reject copy-paste "template" statements, so examples must read as something to adapt.

Success: all 110 entries exist and pass the schema; the human has approved them (or each unapproved one is clearly labelled); a shop owner can open any requirement and understand what to do and what to show, without leaving the app.

Constraints: local-only, nothing installed, no new libraries, Look C · Inspection unchanged; CI only for meaningful changes (the final PR runs it).

## Scope
**In scope:**
- A help data format next to the catalog, one file per family (14 files), checked by a schema and a readability warning at build and test time.
- All 110 entries, drafted by the agents in their own words from the NIST requirement and 800-171A objective text.
- A per-family review page for the human, and an approval stamp (`reviewedBy`, `reviewedOn`) per entry.
- The "Plain words" fold on the requirement detail (look B), a "Draft — not yet reviewed" label, the "Often failed" mark on the ten requirements DIBCAC most often found not met, and the "not legal advice, not an assessment" note.
- A fuller "About this help" section on the About page; USER-GUIDE and feature details.

**Out of scope:**
- Feeding the help into the AI drafts' prompts (a follow-up plan, after the human has approved the text; it needs the AI bench run again).
- A paid CMMC consultant review (later, before marketing the help as "expert-reviewed").
- A "who shows it live" line per requirement.
- Rev 3 mapping (entries carry the Rev 2 baseline stamp only).
- Any language but English; the help is not part of the SSP export.

## How it fits together

**Parts:**

| Part | New or changed | Where (existing folder or module) | Does |
|------|----------------|-----------------------------------|------|
| Help data | new | `packages/catalog/data/help/` | One file per family: each requirement's asks, example, evidence, mistakes, review stamp, baseline |
| Help schema and loader | new | `packages/catalog/src` | Validates the files, joins help to each requirement by id, exports it typed with the catalog |
| Often-failed list | new | `packages/catalog/data/help/` | The ten DIBCAC most-failed requirement ids with the source line |
| Help checks | new | `packages/catalog` tests | Every requirement has help, every field present, ids match, a readability warning on long sentences |
| Plain words fold | new | `apps/web/src/pages/assessment` and `apps/web/src/look` | The closed-by-default fold (look B) on the requirement detail, with its draft label, often-failed mark and note |
| About this help | changed | `apps/web/src/pages/about` | What the help is and is not, its baseline and its review state |
| Review pages | new | `pod-docs/reviews/plain-words-help/` | One readable HTML page per family for the human to approve |
| Docs | changed | `USER-GUIDE.md`, `pod-docs/feature-details/`, `pod-docs/features.md` | How to use the help and what it is not |

**How they connect:**

```mermaid
flowchart LR
  Data[Help data] -->|files| Loader[Help schema and loader]
  Failed[Often-failed list] -->|ids| Loader
  Checks[Help checks] -->|validate| Loader
  Loader -->|typed help per requirement| Fold[Plain words fold]
  Loader -->|baseline, review counts| About[About this help]
  Data -->|rendered| Review[Review pages]
  Review -->|human approves a family| Data
```

**Main flow:** a shop owner opens a requirement and reads its plain-words help.

```mermaid
sequenceDiagram
  actor Owner as Shop owner
  participant Detail as Requirement detail
  participant Catalog as @rampart/catalog
  Owner->>Detail: opens AC.L2-3.1.1
  Detail->>Catalog: help for AC.L2-3.1.1 (bundled, no request)
  Catalog-->>Detail: asks, example, evidence, mistakes, review stamp, often failed
  Detail-->>Owner: ID with OFTEN FAILED mark, NIST text, Plain words fold (closed)
  Owner->>Detail: opens the fold
  Detail-->>Owner: 01 asks, 02 example with [your facts] blanks, 03 evidence, 04 mistakes, the note
```

**Data:** help is static data in the catalog package (no database, no api). Each entry: `requirementId`, `asks`, `exampleStatement` (with `[bracketed]` blanks), `usualEvidence[]`, `commonMistakes[]`, `reviewedBy` (null until approved), `reviewedOn`, `baseline` ("NIST SP 800-171 Rev 2"). Written by agents, approved by the human, read by the web app at build time. The fold's open or closed state is kept per browser.

## Sprint sequence

| Sprint | Goal | Status | Depends on |
|--------|------|--------|------------|
| help-frame | The data format, schema, checks and loader; the Plain words fold, labels and note; About this help; the review page; the first three families (AC, AT, AU) drafted | planned | — |
| help-content | The other eleven families drafted, their review pages, docs, and every family the human has approved stamped | planned | help-frame |

## Look
- **Thesis:** a folded spec sheet in the drawing's pocket: calm by default, everything in one place when opened (direction B, the human's pick).
- **Palette:** the app's Look C tokens, unchanged: Vellum `#F2F1EC` background, Sheet `#FFFFFF` the opened fold, Ink `#111111` text, numbers and rules, Graphite `#6B6B66` the note, Red `#E10600` the OFTEN FAILED stamp and the ✕ on mistakes, Blue `#1F4BFF` the `[your facts]` blanks.
- **Type:** Space Grotesk (fold title, 16 px, 700), Inter (body, 16 px), Space Mono (section numbers 01–04 at 22 px, section labels 16 px caps); all self-hosted already; nothing under 16 px.
- **Layout:** under the requirement's ID, title and NIST text, one full-width "Plain words" fold, closed by default, with a 44 px header row and "OPEN ▾" / "CLOSE ▴". Opened: four numbered sections in a ruled sheet, one column on a phone, two columns (2 × 2) on desktop, then the note. Objectives follow below, as today.
- **Signature detail:** big Space Mono section numbers 01–04 like a drawing's title block, and the red rotated OFTEN FAILED stamp beside the requirement ID.
- **Rules out:** tooltips or hover-only help, modal pop-ups, coloured info boxes, icons for every section, default browser `<details>` triangles.
- **Draft:** `pod-docs/design-drafts/plain-words-help-look.html` (direction B picked).

## Key decisions
- The agents draft all 110 entries in their own words; the human approves family by family; each entry records who approved it and when; an unapproved entry shows "DRAFT — NOT YET REVIEWED" (the human, from the research's "who signs off" question).
- Each entry has four parts: what it asks, an example with `[your facts]` blanks (never text to paste, since assessors reject boilerplate: research, Secureframe assessors), usual evidence, common mistakes. No "who shows it live" line for now (the human).
- The NIST requirement and objective text stay exactly as they are; the help is separate and never replaces it. Nothing is copied from the DoD Assessment Guide (reuse terms unverified), Cyber AB or vendor guides (research).
- "Often failed" mark on the ten requirements in DIBCAC's top-10 not-met list (117 assessments, 2019–2022, relayed by RSI Security), with that source and its age stated (the human).
- Legal note: "Plain-words guidance, not legal advice and not an assessment. Your company is responsible for what it reports." on the fold, and a fuller version on the About page; no lawyer review now, recorded as a risk (the human).
- The AI drafts do not use the help in this plan; a follow-up plan feeds it in after approval and a bench re-run (the human; decision 2026-12-11 that prompt changes pass the bench).
- Look B, the folded sheet, closed by default (the human).
- One data file per family, validated by a schema in tests and at build (default).
- A readability check that warns on sentences over 25 words; a warning, not a gate (default; research found no federal numeric target).
- Each entry stamped with its baseline, "NIST SP 800-171 Rev 2"; no Rev 3 field until Rev 3 is in scope (default).
- English only; the help is not part of the SSP export (default).
- The fold's open or closed state is remembered per browser (default).
- Approval runs through a per-family review page; the human replies "approve <family>" or sends changes, and the orchestrator stamps the entries (default).
- Small changes skip CI; the final plan PR runs full CI (the human's standing rule).

## Known risks
- Wrong or misleading help could lead a shop to report something untrue (False Claims Act exposure falls on the customer): the note, the draft label until approved, examples with blanks, and planned-vs-done kept distinct in every example.
- The legal note has had no lawyer review: recorded; the wording lives in one place so counsel can change it without code changes.
- DoD guidance is shifting (a 2026 Phase 2 suspension and class deviation are reported by one vendor only, unconfirmed): the baseline stamp on every entry and on the About page; no claims about current deadlines in the help.
- 110 entries are a lot for one person to approve: review pages per family, short entries, and the draft label so the app is usable before every family is approved.
- The "Often failed" data is old government data relayed by a vendor: its source and years shown with it.

## Open questions
- None blocking. Later: the consultant review, and the AI follow-up plan.

## Verification
- Every one of the 110 requirements in `nist-800-171-r2.json` has exactly one help entry with all four parts filled, and the catalog tests fail if one is missing, empty or names an unknown requirement.
- Every example statement contains at least one `[bracketed]` blank.
- The requirement detail shows the "Plain words" fold closed by default, opens and closes by mouse and keyboard, shows 01–04 and the note, and meets the look's rules at 375 px and desktop.
- An entry without `reviewedBy` shows "DRAFT — NOT YET REVIEWED"; an approved one shows its review date.
- The ten often-failed requirements, and only those, show the OFTEN FAILED mark with its source line.
- The About page states what the help is and is not, its baseline, and how many entries are approved.
- No text in the help data is copied from the DoD Assessment Guide, Cyber AB or a vendor guide (spot-checked by the reviewer); NIST text is not duplicated into the help.
- The full CI run on the final PR is green.
<!-- autopilot-run: started=2026-12-15T06:08:39Z sprints=0 waves=0 -->
