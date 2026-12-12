# Plan: GPU-first AI drafts

_Generated: 2026-12-12 · Status: on hold (the human paused it on 2026-12-12 for the password-reset task; reply `go` to resume)_
Merge target: main · Plan branch: gpu-first-ai · Port base: 3400

## Goal
When Ollama runs the draft model fully on a GPU, Rampart notices and behaves like it: drafts start right away instead of waiting for the quiet hours, the time a draft takes is measured on this PC and shown, and a bigger 8B model is recommended for that GPU. When the model spills to the CPU, Settings says so in plain words. A CPU-only PC keeps exactly what plan `local-ai` built.

## Why
- The human asked for the GPU first: "instead of using cpu, prioritize the gpu first." Ollama already places a model on the GPU first; what is CPU-first is Rampart around it — the 7 pm–6 am wait, the 20–60 s estimates, and a 4B model picked for a CPU ([research](../research/gpu-first-ai.md)).
- A GPU draft takes seconds, so a shop with a GPU waits overnight for nothing, and gets a smaller model than its PC can run.
- Success for the whole plan: on a PC whose GPU holds the model, queued drafts start within a minute at any hour, Settings reads "Running on the GPU" with "about N seconds a draft on this PC", and the 8B model is marked recommended; on a PC where it doesn't fit, Settings shows the CPU share and quiet hours stay; on a CPU-only PC nothing changes but the measured estimate.
- Constraints: Rampart never installs Ollama or a model, and never calls anything but Ollama's own local api (no `nvidia-smi`, no Windows hardware queries); CI runners are CPU-only, so the 8B bench measures quality there and the GPU speed is the human's to see on their own PC.

## Scope
**In scope:**
- A device check after every draft, from Ollama's `/api/ps` (`size_vram` against `size`), plus **Check now** in Settings; the result and the measured speed are stored and shown.
- The schedule: fully on the GPU → queued drafts start right away; split or CPU or not yet checked → quiet hours as today.
- **Pause drafting** on the SSP's AI drafts tab, and the tab refreshing itself while drafts are queued or running.
- The spill warning ("48% of the model is on the CPU: not enough GPU memory") and measured estimates ("about N seconds a draft on this PC"), with a GPU range as the fallback before any draft has run.
- A bench of `qwen3:8b` (thinking off) and `granite3.3:8b` on the existing 11 samples and rubric, on the CPU-only CI runner; the winner joins the Model select, marked "Recommended for this PC's GPU" when the last check was fully on the GPU.
- Docs: user guide, install guide (the GPU, `ollama pull` for the 8B model, `GGML_VK_VISIBLE_DEVICES` for hybrid-graphics laptops), SECURITY.md where the schedule changes, the feature details.

**Out of scope:**
- The GPU's name and memory (the api gives neither; no vendor tools).
- Battery or thermal guards, and choosing a GPU on hybrid laptops from the app.
- Switching models automatically, or downloading one.
- A speed test screen on turning AI on (the measured speed from real drafts replaces it).

## How it fits together

**Parts:**

| Part | New or changed | Where (existing folder or module) | Does |
|------|----------------|-----------------------------------|------|
| Ollama client | changed | `apps/api/src/ai/` (ollama) | adds `loaded()` reading `/api/ps`, and returns `eval_count`/`eval_duration` from a draft |
| Device check | new | `apps/api/src/ai/` | turns `/api/ps` into `gpu` / `split (cpu share)` / `cpu` / `unknown`, and a draft's timing into seconds a draft |
| Draft jobs | changed | `apps/api/src/ai/` (jobs) | checks the device after each draft, stores it, and runs queued drafts at any hour when the last check was `gpu` and drafting isn't paused |
| AI setting and status | changed | `apps/api/src/ops/` (ai, ai-routes), `apps/api/src/contract/ai.ts` | the device, its time and the measured speed in the status answer; **Check now**; the model list gains the 8B pick and its "recommended for the GPU" flag |
| Pause | new | `apps/api/src/ssp-data/ai-drafts/`, `apps/api/src/contract/ai.ts` | pause and resume drafting (who can queue drafts can pause them), audited |
| Settings › AI drafts | changed | `apps/web/src/pages/settings/` | shows "Running on the GPU" / the spill warning / "CPU only", the measured estimate, **Check now**, and the recommended tag in the Model select |
| SSP AI drafts tab | changed | `apps/web/src/pages/ssp/tabs/` | **Pause drafting** / **Resume**, the estimate from the measured speed, and a refresh every few seconds while drafts are queued or running |
| AI bench | changed | `apps/api/ai-bench/`, `.github/workflows/pod-ci.yml` | runs the two 8B candidates on the CPU runner and reports them against the 9-of-11 bar |

**How they connect:**

```mermaid
flowchart LR
  jobs[Draft jobs] -->|generate, then /api/ps| ollama[Ollama client]
  ollama -->|size, size_vram, eval timing| device[Device check]
  jobs -->|device and speed| store[(ops_settings: ai_device)]
  routes[AI setting and status] -->|reads| store
  routes -->|Check now: load + /api/ps| ollama
  settings[Settings › AI drafts] -->|status, Check now, model| routes
  tab[SSP AI drafts tab] -->|list, pause, resume| pause[Pause]
  pause -->|paused flag| store2[(ops_settings: ai_pause)]
  jobs -->|reads| store2
  bench[AI bench] -->|8B drafts on CPU| ollama
```

**Main flow:** a shop with a GPU queues the missing statements at 10 am.

```mermaid
sequenceDiagram
  actor A as Admin
  participant T as SSP AI drafts tab
  participant J as Draft jobs
  participant O as Ollama
  A->>T: Draft the missing statements
  J->>J: next round: last device check = gpu, not paused → run now
  J->>O: generate (model, keep_alive 5m)
  O-->>J: draft + eval_count, eval_duration
  J->>O: /api/ps
  O-->>J: size == size_vram
  J->>J: store device gpu, 4 s a draft
  T->>T: refreshes while drafts run; shows them as they land
  A->>T: Pause drafting (if the PC needs its GPU back)
```

**Data:** two new keys in `ops_settings` (no migration): `ai_device` — `{ device: gpu | split | cpu | unknown, cpuShare, model, checkedAt, secondsPerDraft }`, written by the draft jobs and **Check now** through `apps/api/src/ops/settings.ts`; `ai_pause` — `{ paused, by, at }`, written by the pause route, audited. The jobs and the status route read both. Nothing about the GPU's identity is stored.

## Sprint sequence

| Sprint | Goal | Status | Depends on |
|--------|------|--------|------------|
| gpu-check | Rampart knows where the model runs and how fast, drafts right away on a GPU, warns on a spill, and can be paused | planned | — |
| gpu-model | An 8B model benched on the 11 samples and offered as recommended when the GPU holds it; the docs | planned | gpu-check |

Status: `planned` / `active` / `done`. `Depends on` is the only dependency between sprints.

## Look
The existing look C with its inspection motifs (the human's Rev 2 baseline), no new directions: the device status is one more line in Settings › AI drafts in the style of "Ollama is running on this computer", the spill warning uses the existing warning style, "Recommended for this PC's GPU" is a tag in the Model select, and **Pause drafting** / **Resume** are secondary buttons beside "Draft the missing statements". No motion beyond what ux-motion already gives.

## Key decisions
- **Daytime drafting on a GPU is automatic, with Pause** (Q1): fully on the GPU → queued drafts start right away; anyone who can queue drafts can pause them. No source shows a GPU run leaves a shared PC responsive ([research](../research/gpu-first-ai.md) § Gaps), so the pause is the guard.
- **"On the GPU" means fully on it, `size_vram == size`** (Q2): a split runs near CPU speed; it keeps quiet hours and shows its CPU share, the way `ollama ps` computes it.
- **Checked after every draft, plus Check now** (Q3): `/api/ps` lists only loaded models and Ollama can fall back to the CPU silently (research § What exists); until a check has run Rampart assumes the CPU.
- **The result only, no GPU name or memory** (Q4): the api gives neither and no vendor tool is called.
- **The 8B model is benched, not assumed** (Q5): `qwen3:8b` (think off) and `granite3.3:8b` on the 11 samples against the 9-of-11 bar on the CPU runner (quality doesn't depend on the device); `llama3.1:8b` left out for its community license. The pick is provisional on the human's ratings, like the 4B pick.
- **Recommended, never switched** (Q6): the 8B pick is tagged in the Model select when the last check was fully on the GPU; the admin chooses it and pulls it with `ollama pull`.
- **Measured estimates** (Q7): `eval_count / eval_duration` from real drafts gives "about N seconds a draft on this PC"; a GPU range until a draft has run. This builds the parked idea [first-run speed test](../ideas/first-run-speed-test.md) without its extra screen.
- **No battery or hybrid handling in the app** (Q8): the install guide documents `GGML_VK_VISIBLE_DEVICES`.
- **The tab refreshes while drafts are queued or running** (Q10): replaces the "no auto-refresh" default recorded at the end of `local-ai`.
- **No migration** (default): both new values are `ops_settings` keys, written only through `apps/api/src/ops/settings.ts`, so the plan has no one-way door from the database.
- **Port base 3400** (default).

## Known risks
- **A GPU run may still slow a shared PC** (research found no evidence either way): Pause on the tab, the drafts' 180 s limit, one draft at a time, and `keep_alive` 0 after the last.
- **The 8B quality is unknown and the CPU bench is slow** (about 3–4× the 4B): the bench job's timeout is sized for it; if neither 8B clears 9 of 11, the sprint ships no 8B entry and says so.
- **The device check can't be proven on CI** (CPU-only runners): tests drive a fake Ollama answering `size_vram` values; the first real GPU check is the human's on the RTX 5070.
- **`/api/ps`'s shape can change between Ollama releases**: unknown or missing fields read as `unknown`, which keeps quiet hours.
- **A user's pause could block an admin's Run now**: Run now resumes on purpose and says so.

## Open questions
- None from the interview. The human's ratings of the 4B and 8B drafts stay theirs to give; the picks are provisional until then.

## Verification
- With a fake Ollama whose `/api/ps` has `size_vram == size`, a queued draft at 10 am local time is drafted in the next round; with `size_vram < size` or `0`, or no check yet, it waits for the quiet hours.
- After a draft, `ai_device` holds the device, the CPU share for a split (rounded the way `ollama ps` does), the model and seconds a draft from `eval_count`/`eval_duration`; **Check now** fills it without a draft.
- Settings › AI drafts shows "Running on the GPU", the spill warning with its CPU share, or "CPU only", and "about N seconds a draft on this PC" once measured.
- **Pause drafting** stops new drafts from starting (a running draft finishes), is audited, and **Resume** or **Run now** restarts them.
- The AI drafts tab shows a newly finished draft without a reload while drafts are queued or running, and stops refreshing when none are.
- The bench report has both 8B candidates on the 11 samples with rubric passes and times; a candidate at or above 9 of 11 is in the Model select, tagged recommended only when the last check was `gpu`.
- No Rampart code calls anything but Ollama's local api for the device (the boundary test still holds), and nothing about the GPU's identity is stored.
- A CPU-only PC behaves as before `gpu-first-ai` except the measured estimate.
