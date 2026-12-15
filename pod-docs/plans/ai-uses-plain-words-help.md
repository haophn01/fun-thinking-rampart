# Plan: The AI drafts use the plain-words help

_Generated: 2026-12-15 · Status: active_
Merge target: main · Plan branch: ai-uses-plain-words-help · Port base: 3620

## Goal
Give the local AI, for the requirement it drafts, the reviewed plain-words help's "what it asks" and "common mistakes" as trusted guidance, in a new prompt version `ssp-draft-3`. Compare it with today's `ssp-draft-2` on the AI bench, add a rubric check that catches a draft copying the help, and switch the live prompt only after the winner clears the same bar as before, by the human's rating.

## Why
The bench showed that most of the leader's edits came from misreading what a requirement asks. The plain-words help now says what each of the 110 requirements asks in a small shop's words, and all of it is reviewed (PR #137). Research (`pod-docs/research/ai-uses-plain-words-help.md`) found no evidence either way on how 3–8B models use guidance text, so Rampart's own bench decides; it found assessor commentary that a templated or boilerplate SSP is a red flag, so the example statement stays out of the prompt.

Success: the bench report compares three prompt arms on the same samples and models, with times; no `ssp-draft-3` draft copies 8 or more words in a row from the help without the rubric flagging it; the live prompt stays `ssp-draft-2` until the human's rating says otherwise, and switching is a one-line change.

Constraints: local-only, nothing installed on the human's PC, no new libraries; drafts stay drafts a person accepts; the shop's data stays fenced as data. CI runs on the final PR (a meaningful change); the five-model bench is not needed, only the default model and its fallback.

## Scope
**In scope:**
- Prompt `ssp-draft-3` in two arms: `asks` (adds "What this requirement asks") and `asks+mistakes` (adds that and "Mistakes assessors often see"), both outside the shop-data markers, from `@rampart/catalog`'s help. A requirement with no help builds the `ssp-draft-2` text. Never the example statement, the usual evidence or the review stamp.
- A prompt registry: every version and arm buildable by name, each pinned by its own fingerprint; one `LIVE_PROMPT_VERSION` constant the drafting job uses, still `ssp-draft-2`.
- A seventh rubric check, `no_copied_help`: fails a draft holding 8 or more words in a row from that requirement's help (asks, mistakes or example), reusing the help build check's copy detection.
- The bench takes `--prompts` (one or more arms) and reports per arm and per sample: rubric, copy check, words, prompt tokens and time; the CI `ai-bench` job takes a `bench_prompts` input. The human runs the comparison on `qwen3:4b-instruct` and `phi4-mini:3.8b`.
- The AI drafts tab says "Guided by the reviewed plain-words help" on a draft whose stored prompt version is an `ssp-draft-3` arm.
- Docs: `pod-docs/feature-details/ai-drafts.md`, USER-GUIDE's AI drafts section, a decisions entry.

**Out of scope:**
- Switching the live prompt (a one-line follow-up after the human rates the bench; see Open questions).
- The example statement in the prompt (an optional later bench arm if `asks+mistakes` falls short).
- Bigger models, GPU-first drafting, retrieval over other documents.
- The five-model bench.

## How it fits together

**Parts:**

| Part | New or changed | Where (existing folder or module) | Does |
|------|----------------|-----------------------------------|------|
| Help in the prompt | changed | `apps/api/src/ai` (prompt) | Builds `ssp-draft-3` arms with the requirement's help sections; registry of versions; `LIVE_PROMPT_VERSION` |
| Copy check | changed | `apps/api/src/ai` (rubric), `packages/catalog` (copy detection) | `no_copied_help`: 8+ words in a row from the help fails the check |
| Bench arms | changed | `apps/api/ai-bench`, `.github/workflows/pod-ci.yml` | Runs chosen prompt arms side by side; report per arm with tokens and time |
| Drafts tab note | changed | `apps/web/src/pages/ssp/tabs` (AI drafts tab) | "Guided by the reviewed plain-words help" on an `ssp-draft-3` draft |
| Docs | changed | `pod-docs/feature-details/ai-drafts.md`, `USER-GUIDE.md`, `pod-docs/decisions.md` | What the AI is given, and how a version goes live |

**How they connect:**

```mermaid
flowchart LR
  Help[Catalog help data] -->|asks, mistakes| Prompt[Help in the prompt]
  Help -->|help text| Copy[Copy check]
  Prompt -->|prompt per arm| Bench[Bench arms]
  Copy -->|no_copied_help| Bench
  Prompt -->|LIVE_PROMPT_VERSION| Jobs[Drafting job]
  Copy -->|stored with the draft| Jobs
  Jobs -->|draft + prompt version| Tab[Drafts tab note]
```

**Main flow:** the human compares prompt arms on the bench, then (later) the live prompt switches.

```mermaid
sequenceDiagram
  actor Human
  participant CI as ai-bench job
  participant Bench
  participant Prompt
  participant Ollama
  Human->>CI: run with bench_prompts and two models
  CI->>Bench: --prompts ssp-draft-2,asks,asks+mistakes
  Bench->>Prompt: build each arm for each sample
  Bench->>Ollama: generate
  Bench->>Bench: rubric incl. no_copied_help, tokens, time
  Bench-->>Human: report per arm
  Human->>Human: rate the leading arm's drafts (9 of 11 bar)
```

**Data:** no new tables. Each stored draft already keeps its model tag and prompt version; the version now names the arm (`ssp-draft-3-asks`, `ssp-draft-3-asks-mistakes`). The rubric result gains the seventh check.

## Sprint sequence

| Sprint | Goal | Status | Depends on |
|--------|------|--------|------------|
| help-in-prompt | Prompt arms, copy check, bench arms, drafts tab note and docs | planned | — |

## Look
none — no new look. One line of text in the existing AI drafts tab, in Look C · Inspection as it is.

## Key decisions
- The example statement stays out of the prompt: assessors treat boilerplate as a red flag (research, Secureframe quoting Prescient Security; A-LIGN). An `asks+mistakes+example` arm is a later option, not this plan.
- Two arms, not one: research found no evidence on whether small models are helped or primed by "avoid these mistakes" lists (the negation study, Jang et al., found larger models do worse on negated prompts). The bench separates the effects.
- The help goes outside the shop-data markers: it is reviewed, version-controlled text shipped with the app, not shop input (research, OWASP: separate and label content). The shop data stays fenced as today.
- The live prompt does not change in this plan; the human's rating decides (decision 2026-12-11: a prompt change passes the bench again). (default)
- The copy check fails at 8 or more words in a row, the same rule the help's build check uses against the NIST text. (default)
- The bench compares on `qwen3:4b-instruct` (the default) and `phi4-mini:3.8b` (the fallback) only. (default)

## Known risks
- Extra prompt length slows CPU drafts: about 90–165 tokens per requirement (65 words median, 123 max). Mitigation: the bench reports prompt tokens and time per arm; the 90 s bar still applies.
- The model copies the help into the draft: the `no_copied_help` check flags it in the bench and in the drafts tab.
- "Mistakes" priming: the model writes the mistake. Mitigation: the `asks`-only arm; the human's rating.
- The human's bench-2 ratings are still pending: the live switch waits on them either way.

## Open questions
- Which arm goes live, if any: decided by the bench and the human's rating after this plan.

## Verification
- `buildPrompt` builds `ssp-draft-2`, `ssp-draft-3-asks` and `ssp-draft-3-asks-mistakes` by name, each pinned by its fingerprint; no arm's text holds the example statement or usual evidence; a requirement with no help builds the `ssp-draft-2` text.
- The drafting job uses `LIVE_PROMPT_VERSION`, which is `ssp-draft-2`.
- `no_copied_help` fails a draft with 8 or more words in a row from its requirement's help and passes one with 7.
- `pnpm --filter @rampart/api ai-bench -- --prompts ssp-draft-2,ssp-draft-3-asks,ssp-draft-3-asks-mistakes` (with the pipeline model) writes a report with a section per arm, including prompt tokens and time; the CI `ai-bench` job accepts `bench_prompts`.
- The AI drafts tab shows "Guided by the reviewed plain-words help" for an `ssp-draft-3` draft and not for an `ssp-draft-2` one.
- `pnpm verify` passes; docs describe what the AI is given and how a prompt version goes live.

<!-- autopilot-run: started=2026-12-15T19:00:00Z sprints=0 waves=0 -->
