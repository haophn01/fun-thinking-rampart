# Sprint: help-in-prompt — prompt arms, the copy check, bench arms, the drafts tab note, the docs

_From plan: pod-docs/plans/ai-uses-plain-words-help.md · Slug: help-in-prompt · Status: done · Generated: 2026-12-15_

Built on `pod-docs/decisions.md` › 2026-12-15 "Plan ai-uses-plain-words-help" (the human's "go"): two `ssp-draft-3` arms, the help outside the shop-data markers, never the example statement, a `no_copied_help` check at 8 words in a row, and the live prompt stays `ssp-draft-2`. Nothing here switches the live prompt.

**This machine:** agents install nothing and never install or start Postgres, Docker or Ollama. Every Ollama-facing `[test]` uses the existing fake (`apps/api/src/ai/testing/fake-ollama.ts`) on an ephemeral port; never 11434, never 3800–3809, never Postgres on 5432. The api's Postgres-backed suites (`*.pg.test.ts`, the workspace, jobs and review-api tests) are run by the orchestrator's `pnpm verify` gate on each wave head; a slice that can't run them says so in its PR notes. The real-model bench runs only in the CI `ai-bench` job. Waves merge into `ai-uses-plain-words-help` after the local gate; only the final plan PR runs CI.

## Status board

| Wave | Slice | Title | Branch | PR | Status | Confidence | Depends on |
|------|-------|-------|--------|----|--------|------------|------------|
| 1 | P1 | Prompt arms, the registry and `LIVE_PROMPT_VERSION` | help-in-prompt-P1 | — | merged (70d0433) | medium | — |
| 1 | R1 | The copy check `no_copied_help`, stored and shown | help-in-prompt-R1 | — | merged (70d0433) | medium | — |
| 1 | T1 | Drafts tab note "Guided by the reviewed plain-words help" | help-in-prompt-T1 | — | merged (70d0433) | medium | — |
| 2 | A1 | Bench arms: `--prompts`, tokens, words, the CI input | help-in-prompt-A1 | — | merged (a5e6873) | medium | P1, R1 |
| 3 | X1 | Docs: feature details, user guide, SECURITY.md, decisions | help-in-prompt-X1 | — | merged (cca3b36) | medium | P1, R1, T1, A1 |

## Shared contract

### 1. Prompt versions (P1, `apps/api/src/ai/prompt.ts`)

- `PROMPT_VERSIONS = ['ssp-draft-2', 'ssp-draft-3-asks', 'ssp-draft-3-asks-mistakes'] as const`; `type PromptVersion`; `isPromptVersion(value: string): value is PromptVersion`.
- `LIVE_PROMPT_VERSION: PromptVersion = 'ssp-draft-2'`: the one line a later switch changes. `promptFor` (preview and jobs) builds with it; nothing else picks a version for a stored draft.
- `PROMPT_FINGERPRINTS: Readonly<Record<PromptVersion, string>>`: SHA-256 hex of each version's text built from the test fixture input **with a fixed fixture help** (in `prompt.test.ts`, not the catalog's), so a reviewed edit to the help data changes what drafts are given but not a version. `ssp-draft-2` keeps `d79ee73865012d7327c19e218f3ba71bf19cb59160ab2573f6691381eb682d26`, byte for byte.
- `buildPrompt(input: PromptInput, version: PromptVersion = LIVE_PROMPT_VERSION): PromptResult`. Pure, as today.
- `PROMPT_VERSION` and `PROMPT_FINGERPRINT` stay exported through wave 1 only as aliases (`PROMPT_VERSION = LIVE_PROMPT_VERSION`), because R1's and A1's files still import them; A1 removes both aliases and their last uses.

### 2. The help the prompt may carry (P1)

- `PromptInput` gains `help: PromptHelp | null`, `PromptHelp = { asks: string; commonMistakes: string[] }`. `selectPromptInput` fills it from `getHelp(requirement.id)` of `@rampart/catalog`, **only when the entry is reviewed** (`reviewedBy !== null`); otherwise null. It never copies `exampleStatement`, `usualEvidence`, `reviewedBy`, `reviewedOn` or `baseline`. `DraftWorkspace` is unchanged.
- Arm text: `ssp-draft-2`'s sections, plus after **Objectives** and before **Current statement**: a section `What this requirement asks` (the `asks` text verbatim) for both arms, and for `-asks-mistakes` also `Mistakes assessors often see` (each item verbatim on its own line, in order). Both sit outside every `DATA_BEGINS`/`DATA_ENDS` pair. Each arm adds instruction lines saying the help explains the requirement, is not the shop's records, and must not be copied word for word; the mistakes arm also says not to write a listed mistake as true of this shop unless the shop's records say so. Exact words are P1's, pinned by the fingerprints.
- **Edges:** `help: null` under either arm builds the `ssp-draft-2` text **and answers version `ssp-draft-2`** (so the stored version tells the truth). `nothing-to-say` follows the same rule under every version. An unknown version (a bad cast) throws an `Error` naming the known versions. Each help string appears in the text exactly as stored (R1 relies on that).

### 3. The seventh check (R1)

- `@rampart/catalog` exports `HELP_COPY_RUN = 8` and `copiedRun(text: string, sources: readonly string[]): string | undefined`: the first run (in `text` order) of 8 plain words (lower-cased, punctuation stripped, the help build check's `plainWords`) that appears inside any **one** source; `checkEntry`'s NIST check uses it, unchanged in behavior.
- `ScoreDraftInput` gains `help: RubricHelp | null` (required), `RubricHelp = Pick<RequirementHelp, 'asks' | 'commonMistakes' | 'exampleStatement'>`. Every caller passes `getHelp(requirementId) ?? null` (jobs, bench) or `null` (`matrix.ts`).
- `RubricResult` gains `no_copied_help: RubricCheck`; `score` runs 0–7 and `pass` needs all seven. Detail when failed: the copied run in double quotes.
- Sources: `asks`, `exampleStatement`, each `commonMistakes` item (never `usualEvidence`). A run also found in the prompt **after removing every help string from it** (that is, in the shop's own records, such as a statement the shop built from the example) is not a copy.
- `no_invented_names` vouches for a name only from the prompt with every help string removed: a name that appears only in the help (SI's mistakes say "Windows") is still invented.
- **Edges:** 7 words in a row pass, 8 fail; case and punctuation don't hide a copy; a run that exists only across two help items isn't a copy; runs cross a draft's line breaks; `help: null` passes with empty detail; an empty draft passes this check (the empty-draft score becomes 5 of 7).
- Contract (`apps/api/src/contract/ai.ts`): `AI_CHECK_KEYS` gains `'no_copied_help'` **last**; `AI_CHECK_LABELS.no_copied_help = 'Copies the plain-words help word for word'`.
- Stored rubrics written before this sprint: `checksOf` (review api) computes `no_copied_help` on read from the row's draft text and `getHelp(row.requirementId)` when the stored JSON is an object without that key; a key present in another shape, or a rubric that isn't a JSON object, still reads as failed with `UNREAD_CHECK`. No migration, no rewrite of stored rows.

### 4. The drafts tab note (T1)

- Text: `Guided by the reviewed plain-words help`. Shown for a drafted draft whose `promptVersion` starts with `ssp-draft-3-`, in its row (under the chip) and in its open panel (under the chip). Not for `ssp-draft-2`, `null`, a bare `ssp-draft-3` or `ssp-draft-30-…`. The version string itself stays under the IT details only.

### 5. Bench arms (A1)

- `ai-bench run --prompts live|all|<v1,v2,…>`; default `live` (`LIVE_PROMPT_VERSION` alone, today's run). `all` is `PROMPT_VERSIONS` in order. An unknown name exits 1 with the usage and the known names before any Ollama call; a repeated name runs once; order is as given. `report` and `models` refuse `--prompts` (exit 1).
- Order: for each model, each sample, each arm. One `BenchRun` (schema 1) per arm with `promptVersion` = the arm. One arm writes `results.json` as today; several write `results-<version>.json` each. `report --from` reads old and new files.
- `GenerateResult` (`apps/api/src/ai/ollama.ts`) gains `promptTokens: number | null` from Ollama's `prompt_eval_count` (a finite number ≥ 0, else null). `DraftedDraft` gains `words: number` (whitespace words, the rubric's count) and `promptTokens: number | null`.
- Report: a section per machine per arm (title names the arm); when one machine has several arms, an **Arms compared** table, a row per model per arm: drafts, rubric passes, copy-check fails, median words, median prompt tokens, median and max seconds, all under 90 s. The per-sample table adds `No copied help`, `Words`, `Prompt tokens`. A value an older results file lacks, or a null, shows `—` and stays out of medians. The ratings sheet gets an `Arm` column. Limits say the first draft of each model includes loading it.
- CI (`.github/workflows/pod-ci.yml`): `workflow_dispatch` input `bench_prompts` (string, default `''`); env `AI_BENCH_PROMPTS: ${{ inputs.bench_prompts || (inputs.bench_models && 'live' || 'all') }}`; the run line passes `--prompts $env:AI_BENCH_PROMPTS`. So pull-request and push runs prove all three arms on `qwen3:0.6b`; a hand run with models and no prompts is today's run. The human's comparison: `bench_models` = `qwen3:4b-instruct,phi4-mini:3.8b`, `bench_prompts` = `all`.

## Per-slice detail

### P1: Prompt arms, the registry and `LIVE_PROMPT_VERSION`
- **Scope:** contract §1 and §2: the two arms, the registry, the fingerprints, `LIVE_PROMPT_VERSION`, `PromptInput.help` and its selection, the wave-1 aliases. `promptFor` keeps calling `buildPrompt(input)` (so the live version). Not: the rubric, the bench, the jobs file, any screen.
- **Files owned:** `apps/api/src/ai/prompt.ts`, `apps/api/src/ai/prompt.test.ts`, `apps/api/src/ai/types.ts`, `apps/api/src/ai/workspace.ts`, `apps/api/src/ai/workspace.test.ts`
- **Success criteria:**
  - `[test]` each version builds by name and matches its own fingerprint; `ssp-draft-2` is byte-identical to before, with help present or not — `apps/api/src/ai/prompt.test.ts` › the registry builds every version by name, each pinned by its fingerprint
  - `[test]` `LIVE_PROMPT_VERSION` is `ssp-draft-2`, `isPromptVersion` accepts exactly `PROMPT_VERSIONS`, and `buildPrompt(input)` equals `buildPrompt(input, LIVE_PROMPT_VERSION)` — `apps/api/src/ai/prompt.test.ts` › the live version is ssp-draft-2 and is the default
  - `[test]` the asks arm holds the asks section and no mistakes; the mistakes arm holds both, items in order; each help string verbatim and outside every data-marker pair; the instructions name the help as not the shop's records — `apps/api/src/ai/prompt.test.ts` › the arms carry the help outside the data markers
  - `[test]` for a real requirement, no arm's text holds its example statement, any usual-evidence item, the reviewer, the review date or the baseline; `selectPromptInput`'s `help` has exactly `asks` and `commonMistakes` — `apps/api/src/ai/prompt.test.ts` › never the example, the evidence or the review stamp
  - `[test]` `help: null`, or an unreviewed entry (catalog mocked), builds the `ssp-draft-2` text with version `ssp-draft-2` under both arms; `nothing-to-say` is the same under every version; an unknown version throws naming the known ones — `apps/api/src/ai/prompt.test.ts` › edges: no help, unreviewed help, nothing to say, an unknown version
  - `[test]` `promptFor` answers `LIVE_PROMPT_VERSION` and its text equals `buildPrompt(selectPromptInput(...))` with no version given — `apps/api/src/ai/workspace.test.ts` › promptFor builds the live version
- **Depends on:** —
- **One-way door:** none
- **Model:** top

### R1: The copy check `no_copied_help`, stored and shown
- **Scope:** contract §3: `copiedRun` and `HELP_COPY_RUN` in the catalog (the NIST check refactored onto it), the seventh check and the help-blind name vouching in `rubric.ts`, the contract key and label, on-read scoring of older stored rubrics in `checksOf`, and every `scoreDraft` caller passing `help` (the jobs from `getHelp(row.requirementId)`; the bench's `run.ts` one line; `matrix.ts` `null`). Leave `PROMPT_VERSION` imports as they are (A1 renames them). Not: the bench report, the tab.
- **Files owned:** `packages/catalog/src/help.ts`, `packages/catalog/src/index.ts`, `packages/catalog/src/help.test.ts`, `apps/api/src/ai/rubric.ts`, `apps/api/src/ai/rubric.test.ts`, `apps/api/src/ai/jobs.ts`, `apps/api/src/ai/jobs.test.ts`, `apps/api/src/contract/ai.ts`, `apps/api/src/contract/ai.test.ts`, `apps/api/src/ssp-data/ai-drafts/repository.ts`, `apps/api/src/ssp-data/ai-drafts/matrix.ts`, `apps/api/src/ssp-data/ai-drafts/ai-drafts.test.ts`, `apps/api/ai-bench/run.ts`
- **Success criteria:**
  - `[test]` `copiedRun` finds an 8-word run inside one source, not 7, not one spanning two sources, whatever the case or punctuation, and the help build check still refuses a NIST copy — `packages/catalog/src/help.test.ts` › copiedRun finds 8 words in a row in one source
  - `[test]` a draft holding 8 words in a row from the asks, the example or one mistake fails with the run quoted; 7 passes; evidence-only runs pass — `apps/api/src/ai/rubric.test.ts` › no copied help
  - `[test]` a run the shop's own statement shares with the example passes; the same draft with no statement fails; `help: null` and an empty draft pass — `apps/api/src/ai/rubric.test.ts` › no copied help: edges
  - `[test]` a name found only in the help's text in the prompt is invented; one also in the shop's records is not — `apps/api/src/ai/rubric.test.ts` › no invented names: the help vouches for no one
  - `[test]` score runs 0–7, `pass` needs all seven, an empty draft scores 5 — `apps/api/src/ai/rubric.test.ts` › the score
  - `[test]` `AI_CHECK_KEYS` ends with `no_copied_help` and every key has a plain label — `apps/api/src/contract/ai.test.ts` › the draft shapes
  - `[test]` a job stores the seventh check, scored against the requirement's help — `apps/api/src/ai/jobs.test.ts` › a draft is stored as plain text with its checks
  - `[test]` a stored rubric without `no_copied_help` gets it scored on read (a copying text fails, a clean one passes); one holding it in another shape reads `UNREAD_CHECK`; the other six keep the existing unread rule — `apps/api/src/ssp-data/ai-drafts/ai-drafts.test.ts` › a rubric from before the copy check is checked on read
- **Depends on:** —
- **One-way door:** none
- **Model:** top

### T1: Drafts tab note "Guided by the reviewed plain-words help"
- **Scope:** contract §4, in the row and the panel, with Look C's existing classes and tokens only (no new look). Not: any api change, the requirement-detail line.
- **Files owned:** `apps/web/src/pages/ssp/tabs/AiDraftsTab.tsx`, `apps/web/src/pages/ssp/tabs/AiDraftsTab.module.css`, `apps/web/src/pages/ssp/tabs/ai-drafts.test.tsx`
- **Success criteria:**
  - `[test]` the note shows in the row and the panel for `ssp-draft-3-asks` and `ssp-draft-3-asks-mistakes` drafts, and not for `ssp-draft-2` — `apps/web/src/pages/ssp/tabs/ai-drafts.test.tsx` › says the draft was guided by the reviewed help for an ssp-draft-3 draft only
  - `[test]` no note for `null`, `ssp-draft-3` or `ssp-draft-30-x`, nor on queued, running or failed rows — `apps/web/src/pages/ssp/tabs/ai-drafts.test.tsx` › the help note: edges
  - `[test]` with an `ssp-draft-3-asks` draft open, no banned word and no version string outside the IT details — `apps/web/src/pages/ssp/tabs/ai-drafts.test.tsx` › holds no banned word outside the IT details, in each state
  - `[manual]` the note reads as a quiet hint under the chip, in row and panel — at desktop and at 375 px, in the dev web with a mocked `ssp-draft-3-asks` draft
- **Depends on:** —
- **One-way door:** none
- **Model:** sonnet

### A1: Bench arms: `--prompts`, tokens, words, the CI input
- **Scope:** contract §5 and the alias removal of §1: `--prompts` parsing, the arm loop, per-arm results files, `promptTokens` in the Ollama client and its fake, `words`, the report's arms table and new columns, the ratings sheet's arm column, "score N of 7" progress, the CI input and env, and replacing every `PROMPT_VERSION`/`PROMPT_FINGERPRINT` use with `LIVE_PROMPT_VERSION`/`PROMPT_FINGERPRINTS` before deleting the aliases. Not: the drafting job's behavior, any screen.
- **Files owned:** `apps/api/ai-bench/cli.ts`, `apps/api/ai-bench/cli.test.ts`, `apps/api/ai-bench/candidates.ts`, `apps/api/ai-bench/run.ts`, `apps/api/ai-bench/run.test.ts`, `apps/api/ai-bench/report.ts`, `apps/api/ai-bench/report.test.ts`, `apps/api/ai-bench/types.ts`, `apps/api/src/ai/ollama.ts`, `apps/api/src/ai/ollama.test.ts`, `apps/api/src/ai/testing/fake-ollama.ts`, `apps/api/src/ai/prompt.ts` (aliases only), `apps/api/src/ai/jobs.test.ts` (imports only), `.github/workflows/pod-ci.yml`, `tests/repo/ci-workflow.test.ts`
- **Success criteria:**
  - `[test]` `--prompts` takes `live` (default), `all` and a list; an unknown name exits 1 naming the known ones with no Ollama call; repeats run once; `report`/`models` refuse it — `apps/api/ai-bench/cli.test.ts` › arguments and exit codes
  - `[test]` on the fake, three arms give three runs (one per arm, in the order given), each draft scored on seven checks with words and prompt tokens, written to `results-<version>.json` — `apps/api/ai-bench/run.test.ts` › prompt arms run side by side on a fake Ollama
  - `[test]` one arm writes `results.json` and its run names `ssp-draft-2` — `apps/api/ai-bench/run.test.ts` › the whole pipeline on a fake Ollama
  - `[test]` `promptTokens` reads `prompt_eval_count`, and a missing, negative or non-number one is null — `apps/api/src/ai/ollama.test.ts` › generate reports prompt tokens
  - `[test]` the report has a section per arm and an Arms compared row per model per arm with copy-check fails, median words, median prompt tokens and times; the ratings sheet names the arm — `apps/api/ai-bench/report.test.ts` › compares prompt arms per model
  - `[test]` an older results file without words, tokens or the seventh check shows `—` and stays out of medians — `apps/api/ai-bench/report.test.ts` › seven checks, and older runs with fewer
  - `[test]` the job has the `bench_prompts` input, the `AI_BENCH_PROMPTS` default rule, and passes `--prompts` — `tests/repo/ci-workflow.test.ts` › the ai-bench job's steps
  - `[test]` with the aliases deleted (typecheck holds every importer to it), a draft stored by a job carries `LIVE_PROMPT_VERSION` — `apps/api/src/ai/jobs.test.ts` › a draft is stored as plain text with its checks
- **Depends on:** P1, R1
- **One-way door:** none
- **Model:** top

### X1: Docs: feature details, user guide, SECURITY.md, decisions
- **Scope:** `pod-docs/feature-details/ai-drafts.md` (what each version gives the model, the registry, `LIVE_PROMPT_VERSION`, the seventh check and its edges, the note, how a version goes live: bench arms → the human's rating on the 9-of-11 bar → one line in `prompt.ts` plus a decisions entry; tests; history), `USER-GUIDE.md`'s AI drafts section (the note and the seventh check in plain words), `SECURITY.md` ("six checks" → seven; the help is reviewed text outside the data markers; its tests list), `pod-docs/codebase-structure.md` (`--prompts`, `bench_prompts`), and one `pod-docs/decisions.md` entry recording this sprint's defaults: fingerprints over a fixed fixture help (help edits don't bump a version), unreviewed help builds `ssp-draft-2`, the shop's own words aren't a copy, the help vouches for no name, older rubrics are checked on read. Not `pod-docs/features.md`.
- **Files owned:** `pod-docs/feature-details/ai-drafts.md`, `USER-GUIDE.md`, `SECURITY.md`, `pod-docs/codebase-structure.md`, `pod-docs/decisions.md`, `tests/repo/docs-ai.test.ts`
- **Success criteria:**
  - `[test]` every file and test the AI docs cite exists, the new ones included — `tests/repo/docs-ai.test.ts` › the AI drafts docs cite only what exists
  - `[test]` the user guide's AI drafts section names the note and the copy check in plain words, with no banned word — `tests/repo/docs-ai.test.ts` › the user guide's AI drafts section is in plain words
  - `[test]` the feature details name `LIVE_PROMPT_VERSION`, all three versions and the seven check keys as the code has them — `tests/repo/docs-ai.test.ts` › the feature details name the prompt versions and checks the code has
- **Depends on:** P1, R1, T1, A1
- **One-way door:** none
- **Model:** sonnet
