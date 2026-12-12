# Sprint: ai-drafts — the AI setting, the draft store and jobs, the review tab, the docs
<!-- autopilot-run: started=2026-12-12T00:00:00Z sprints=1 waves=4 -->

_From plan: pod-docs/plans/local-ai.md · Slug: ai-drafts · Status: active · Generated: 2026-12-11_

Built on the decisions of 2026-12-11 and 2026-12-12 in `pod-docs/decisions.md`, which win over the plan: prompt `ssp-draft-2` (already merged), default model `qwen3:4b-instruct` (provisional, until the human rates `ai-bench-2-ratings.md`), a sixth rubric check `matches_statuses`, every stored draft carries its rubric result shown in plain words, Rampart sends `keep_alive` itself, and a draft's time limit sized from the CPU-only bench (median 16.1 s, max 26.0 s), not the plan's 10 minutes. Nothing is hidden, stripped or blocked because a check failed: a person reviews every draft.

**This machine:** Ollama is not installed, and agents never install it or anything else. Every `[test]` runs against A1's fake Ollama (`apps/api/src/ai/testing/fake-ollama.ts`). Never use Postgres on 5432, ports 3800–3809, `apps/api/data/` or the Docker project `rampart-install`. The api's Postgres-backed tests run in CI, or locally on a scratch Postgres from the smoke recipe on 5441–5445. Port base 3200: slice row *i* of the status board uses 3200+10*i* and 3201+10*i*. Check `netsh interface ipv4 show excludedportrange protocol=tcp` first (`known-issues/windows-excluded-port-ranges.md`). For a manual check with AI on, run the installed-mode recipe with the fake on `127.0.0.1:11434` (`startFakeOllama({ port: 11434 })`, S1). Nothing else listens there on this PC.

## Status board

| Wave | Slice | Title | Branch | PR | Status | Confidence | Depends on |
|------|-------|-------|--------|----|--------|------------|------------|
| 1 | C1 | Contract: the AI setting, drafts, words, errors, audit | ai-drafts-C1 | merged #123 | done | — | — |
| 1 | R1 | Rubric: the sixth check, `matches_statuses` | ai-drafts-R1 | merged #123 | done | — | — |
| 2 | D1 | Draft store: migration 0004 and the queue functions | ai-drafts-D1 | merged #124 | done | — | C1 |
| 2 | S1 | AI setting api, the preview, the Ollama seam | ai-drafts-S1 | merged #124 | done | — | C1 |
| 3 | J1 | Draft jobs: quiet hours, one at a time, keep_alive | ai-drafts-J1 | merged #125 | done | — | R1, D1, S1 |
| 3 | V1 | Review api: queue, list, accept, discard | ai-drafts-V1 | merged #125 | done | — | D1, S1 |
| 3 | W1 | Settings › AI drafts | ai-drafts-W1 | merged #125 | done | — | S1 |
| 4 | W2 | SSP tab "AI drafts" and the requirement detail line | ai-drafts-W2 | merged #126 | done | — | V1, W1 |
| 4 | X1 | Docs: user guide, install guide, SECURITY.md, feature details | ai-drafts-X1 | merged #126 | done | — | J1, V1, W1 |
| 4 | P1 | Purge audit: one event per cleanup that removes drafts (human, 2026-12-12) | ai-drafts-P1 | merged #126 | done | — | J1 |
| 4 | W1b | Settings › AI drafts: the model choice under the IT details (orchestrator, 2026-12-12) | ai-drafts-W1b | merged #126 | done | — | W1 |

## Shared contract

**Ground rules.** No new dependency (the lockfile is frozen). Every write runs inside one `writeTx` with its audit event, and no audit event is inserted except through `recordAudit`. A new audit action needs a label in `apps/web/src/pages/settings/auditLabels.ts`. Test temp folders use `suiteTempDir()` (`apps/api/src/testing/temp-dir.ts`), which is the name in use while the human's `keep`/`rename` answer waits. No code string names a `pod-docs/` path. Made-up addresses use `example.com` or `.invalid`. A multi-row read whose order reaches a response ends its `ORDER BY` with the primary key. The look is reused unchanged: no `L1`, only the existing tokens and `apps/web/src/look` components, no seventh colour, no sparkle or chat ornament, and a draft is always shown as plain text, never as markdown or HTML. The plan's "migration 0006" is **0004** here, because the Postgres journal holds 0000–0003.

**Contract module** (C1, `apps/api/src/contract/ai.ts`, exported from `contract/index.ts`):
- URLs: `AI_SETTING_URL = '/api/ops/ai'`, `AI_PREVIEW_URL = '/api/ops/ai/preview'` (plus `/:requirementId`) and `AI_DRAFTS_URL = '/api/ssp/ai-drafts'`.
- `AI_DEFAULT_MODEL = 'qwen3:4b-instruct'`, `AI_FALLBACK_MODEL = 'phi4-mini:3.8b'` (named in the docs only). `aiModelTagSchema` is 1–100 characters matching `/^[a-z0-9][a-z0-9._:/-]*$/i`.
- `quietHoursSchema = { startHour, endHour }`: integers 0–23, `startHour !== endHour`.
- `AI_DEFAULT_QUIET_HOURS = { startHour: 19, endHour: 6 }`.
- `insideQuietHours(hours, hour)`: when start < end, `start <= hour < end`; otherwise `hour >= start || hour < end`.
- `estimateDraftMinutes(count) → { low, high }` = `ceil(count × 20 / 60)` and `ceil(count × 60 / 60)` (20 s is the runner's median rounded up, 60 s the risk table's older i5).
- `AI_DRAFT_TIMEOUT_MS = 180_000`. That is about 7× the runner's slowest draft and covers an older CPU's 600-token cap plus a cold model load.

**The setting** (`ops_settings` key `ai`, one JSON value, the existing convention, rather than the plan's three keys):
- `opsSettingSchemas.ai = { on, quietHours, model, changedAt (ISO), changedBy (1–64) }`. No row, or an unreadable one, is `{ on: false, quietHours: AI_DEFAULT_QUIET_HOURS, model: AI_DEFAULT_MODEL, changedAt: null }`.
- **Effective on** = `config.installed && stored.on`, in every reader (S1, J1 and V1).
- `GET /api/ops/ai` (any session) answers `aiSettingResponseSchema = { available: installed, on: effective, quietHours, model, changedAt, ollama }`. `ollama` is one of:
  - `{ state: 'not_checked' }` while effective off. No connection is made.
  - `{ state: 'running', version, model: { present, sizeBytes: number|null } }`, from `version()` and `models()` with their 5-s limits.
  - `{ state: 'not_running' }`.
  - `{ state: 'unexpected' }`.
- `PUT /api/ops/ai` (admin) takes `aiSettingRequestSchema`: a strict object with optional `on`, `quietHours` and `model`, at least one of them. It answers like GET. The order is guard 403, then body 400, then 404 `ai_unavailable` unless installed, then the Ollama checks. Those run only when the result is on and either `on` turns true or `model` changes while on: `version()` failing gives 409 `ai_ollama_not_running`, and a model missing from `models()` gives 409 `ai_model_missing`. A refused PUT stores nothing and audits nothing. Turning off never contacts Ollama.
- Writes go through `writeOpsSetting(…, 'ops.ai_changed', …)`, so a PUT that changes nothing writes no event.
- `GET /api/ops/ai/preview/:requirementId` (any session, AI on or off, never contacts Ollama) answers `aiPreviewResponseSchema = { kind: 'prompt', version, text } | { kind: 'nothing-to-say' }`. An unknown requirement is 404 `not_found`.

**The one prompt path** (S1, `apps/api/src/ai/workspace.ts`):
- `loadDraftWorkspace(db, assessmentId): DraftWorkspace` reads the SSP profile's system name, role titles, asset categories, providers (each without `removed_at`), the responsibility matrix, the objective results, the implementation statements and the catalog requirements.
- `promptFor(db, assessmentId, requirementId) → { result: PromptResult, objectives: { id, status }[] }` = `buildPrompt(selectPromptInput(workspace, id))`.
- The preview and the job both call `promptFor`. That is how "Show exactly what is sent" stays byte-equal to what the job sends.

**The Ollama seam** (S1):
- `ApiDeps.ollama: OllamaClient`. `buildApp({ ollama? })` defaults to `createOllamaClient()`, which opens no connection until it is called.
- `createHarness({ ollama? })` defaults to a client whose `fetch` rejects (so `not_running`) and records each URL in `h.ollamaCalls`.
- `FakeOllamaOptions.port?` (default 0) is for manual checks.
- The boundary test (`apps/api/src/ai/boundary.test.ts`) allows imports of `src/ai/` only from: `src/ai/**`, `src/ops/ai*.ts`, `src/ssp-data/ai-drafts/**`, `src/app.ts`, `src/routes/index.ts`, `src/testing/harness.ts` and test files. The port and `/api/generate` stay written only in `src/ai/`.

**The client** (J1): `GenerateRequest.keepAlive?: string | number` is sent as `keep_alive` only when given.

**The rubric** (R1, `apps/api/src/ai/rubric.ts`):
- `ScoreDraftInput` gains `statuses: Readonly<Record<string, ObjectiveStatus>>`, keyed by objective id.
- `RubricResult` gains `matches_statuses`. `score` runs 0–6, and `pass` means all six pass.
- An objective's paragraph runs from a line opening with its `[x]` marker (the `OPENING_LETTER` rule) to the next line that opens with any marker. Text before the first marker belongs to no objective.
- The check fails when a paragraph matches its status's list, case-insensitively and as whole phrases:
  - **Met:** `AI_MET_CONTRADICTIONS = ['not in place', 'not implemented', 'not been implemented', 'not been assessed', 'not yet assessed', 'not assessed', 'not met']`.
  - **Not Assessed:** `AI_NOT_ASSESSED_CONTRADICTIONS = ['not in place']`.
  - Not Met and Not Applicable are never flagged.
- These do not fail the check: an objective without a status, or without a paragraph (that is `objectives_addressed`'s concern).
- The detail reads `[a] "not in place"; [c] "not in place"`, in letter order.
- An empty draft scores exactly 4: `present_tense`, `under_300_words`, `no_markup` and `matches_statuses`.
- The bench passes statuses. Its report adds the column "Matches statuses", and a `results.json` from before this check shows `—` in that column and counts passes from the stored `pass`.

**Draft checks for the screens** (C1):
- `AI_CHECK_KEYS = ['present_tense', 'objectives_addressed', 'no_invented_names', 'under_300_words', 'no_markup', 'matches_statuses']`, in this order.
- `AI_CHECK_LABELS`, the plain words shown when a check fails, followed by its detail:
  - present_tense: "Uses words about the future"
  - objectives_addressed: "Misses an objective, or writes about one this requirement doesn't have"
  - no_invented_names: "Names something that isn't in your records"
  - under_300_words: "Longer than 300 words"
  - no_markup: "Holds formatting marks"
  - matches_statuses: "Says something that doesn't match an objective's status"

**The draft store** (D1, migration `0004`, table `ssp_ai_draft`, Postgres only):
- Columns:
  - `id` uuid text PK
  - `assessment_id` FK
  - `requirement_id`
  - `state` in `AI_DRAFT_STATES = ['queued', 'running', 'drafted', 'accepted', 'discarded', 'failed']`
  - `run_now` boolean not null, default false
  - `draft_text`, `model`, `prompt_version`, `rubric` (JSON text of `RubricResult`) and `failure`, each nullable
  - `queued_by` FK user not null
  - `queued_at`, plus nullable `started_at`, `finished_at` and `decided_at`
  - `decided_by` FK user, nullable
- Checks:
  - `drafted` and `accepted` need `draft_text`, `model`, `prompt_version` and `rubric`.
  - `accepted` and `discarded` need `decided_at`.
  - `accepted` needs `decided_by`.
  - `failed` needs `failure`.
- The partial unique index `ssp_ai_draft_open_unique (assessment_id, requirement_id) WHERE state IN ('queued','running','drafted')` allows one open draft per requirement.
- The app role gets SELECT, INSERT, UPDATE and DELETE. DELETE is used only by the purge in `src/ai/store.ts`.
- `src/ai/store.ts` is the only writer. Each function takes the caller's `writeTx` transaction:
  - `queueDrafts` → `{ queued: AiDraftRow[], alreadyOpen: requirementId[] }`; an existing open row means no new row.
  - `setRunNow(tx, assessmentId, requirementId?)` → count.
  - `resetRunning` turns `running` into `queued`.
  - `nextQueued(db, { hour, quietHours })` → the oldest `queued` row (`queued_at`, `id`) that is `run_now` or inside quiet hours; `countQueuedAfter` gives how many more could run.
  - `claim` moves queued to running. `finishDrafted` and `finishFailed` move running on; `finishDrafted` removes NUL characters from the text (Postgres can't store them) and changes nothing else.
  - `decide(tx, id, 'accepted' | 'discarded', by, at)`: accept only from `drafted`; discard from `drafted`, `queued` or `failed`.
  - Every state change is conditional on the state it moves from, and returns `false` when the row had moved on.
  - `listDrafts(db, assessmentId, { requirementId? })` → states `queued`, `running`, `drafted` and `failed`, ordered by `queued_at`, `id`.
  - `purgeDiscarded(tx, now)` deletes `discarded` rows whose `decided_at` is at least 30 days before `now`. A row 1 ms younger stays, and accepted rows are never deleted.

**The draft jobs** (J1, `apps/api/src/ai/jobs.ts`): `createDraftJobs({ db, ollama, installed, now, hourOf = (d) => d.getHours(), log, timeoutMs = AI_DRAFT_TIMEOUT_MS })` → `{ start, stop, round }`. The backup scheduler's pattern:
- `start` does nothing unless installed. Otherwise it runs `resetRunning`, then the first round 60 s later and every 60 s after that, on timers that are `unref`'d.
- `stop` starts no further job. A job in flight finishes, and its row is stored.
- A round does nothing while another is in flight. Its steps, in order:
  1. Purge discarded drafts. This happens even while AI is off.
  2. End if effective off.
  3. End while paused, or within 15 min of a `not_running` probe.
  4. Take `nextQueued`; end if there is none.
  5. Probe `version()` once. If Ollama isn't running, set `ollamaRecheckAt = now + 15 min` and end: rows stay `queued`, nothing fails, and the log has one warn line.
  6. Per job:
     - Re-read the setting (off or outside the window → end), `claim` the row, and build `promptFor` fresh.
     - `nothing-to-say` → `failed` with "Nothing to say yet: no objective is Met and there is no statement." There is no pause for this one.
     - Otherwise call `generate({ model, prompt, timeoutMs, think: false only for tags starting "qwen3:" (otherwise unset), keepAlive: countQueuedAfter > 0 ? '5m' : 0 })`.
     - On success `finishDrafted` stores the text as received, the model, `PROMPT_VERSION` and `scoreDraft({ draft, prompt, objectiveIds, statuses })`.
     - On any `OllamaError` (or other error), `finishFailed` with its plain message (never the prompt or the body), and set `pausedUntil = now + 1 h` in memory, so no job starts before it.
- No `writeTx` is held across `generate`.
- `registerDraftJobs(api, deps)` (called from `routes/index.ts`) starts the jobs on `onReady` and stops them on `onClose`.

**The review api** (V1, `apps/api/src/ssp-data/ai-drafts/`, any session, both roles, each route in `ROUTE_MATRIX`). Responses use C1's `aiDraftSchema = { id, requirementId, state, runNow, text, model, promptVersion, checks: { key, ok, detail }[] | null (AI_CHECK_KEYS order), failure, queuedAt, finishedAt }`.
- `GET /api/ssp/ai-drafts[?requirement=<id>]` → `{ drafts }` from `listDrafts`. It answers with AI off too.
- `POST /api/ssp/ai-drafts/draft-missing` (no body) → `{ queued, alreadyOpen, estimate }`. It queues every requirement with at least one Met objective, an empty or blank statement, and a `prompt` from `promptFor`. With AI off: 409 `ai_off`.
- `POST /api/ssp/ai-drafts/requirements/:requirementId` → `{ draft }`, `run_now` true. An unknown requirement is 404 `not_found`; `nothing-to-say` is 409 `ai_nothing_to_say`; a waiting `drafted` row is 409 `ai_draft_waiting`. An open queued or running row comes back as it is, with `run_now` set. With AI off: 409 `ai_off`.
- `POST /api/ssp/ai-drafts/run-now` → `{ queued: n }`: `run_now` on every queued row. With AI off: 409 `ai_off`.
- `POST /api/ssp/ai-drafts/:id/accept` `{ text }` (trimmed, 1–20,000) runs one `writeTx`:
  - It upserts `requirement_state.implementation_statement = text`, as `patchRequirement` does.
  - It calls `decide(accepted)`.
  - It records `ssp.ai_draft_accepted` with entity `requirement_state`, the requirement id, `before { implementationStatement }` and `after { implementationStatement, aiDraft: { id, model, promptVersion, edited } }`.
  - A row that isn't `drafted` is 409 `ai_draft_not_waiting`.
- `POST /api/ssp/ai-drafts/:id/discard` records `ssp.ai_draft_discarded` (entity `ssp_ai_draft`). Otherwise it is 409 `ai_draft_not_waiting`.
- Accept and discard work with AI off. An id that isn't the active assessment's is 404.
- No route in this sprint writes `objective_result`.

**Words** (C1, each free of `PLAIN_WORDS_BANNED`):
- `AI_FEATURE_NAME = 'AI drafts'`, and `AI_DRAFT_CHIP = 'AI draft — not reviewed'`, whose gauge block reads **DRAFT** in the dashed Graphite N/A style.
- `AI_SENT_NOTE` is the plan's Q7 text, word for word.
- `AI_SESSION_NOTE` = "Ollama runs only while someone is signed in to this computer. Leave it on and signed in overnight; locked is fine."
- Model tags, the Ollama version and `ollama pull` lines appear only under "Details for your IT helper" (`ITDetails`).

**Errors** (C1, `contract/error.ts`): `ai_unavailable` 404, `ai_ollama_not_running` 409, `ai_model_missing` 409, `ai_off` 409, `ai_nothing_to_say` 409, `ai_draft_waiting` 409, `ai_draft_not_waiting` 409.

**Audit** (C1): the actions `ops.ai_changed`, `ssp.ai_draft_accepted` and `ssp.ai_draft_discarded`, and the entity type `ssp_ai_draft`.

**The web:**
- A failed or unanswered `GET /api/ops/ai` reads as off and blocks nothing, so existing fetch stubs keep working.
- While effective off: no SSP tab, no detail line, no "Draft this one".
- Settings › AI drafts is admin-only, as CUI files is.

### Undo commands
- **D1:** on each database that ran 0004, as its owner, after the revert:
  ```sql
  DROP TABLE ssp_ai_draft;
  DELETE FROM drizzle.__drizzle_migrations WHERE id = (SELECT max(id) FROM drizzle.__drizzle_migrations);
  DELETE FROM ops_settings WHERE key = 'ai';
  ```
  Accepted statements stay in `requirement_state`, with their audit events.

## Per-slice detail

### C1: Contract: the AI setting, drafts, words, errors, audit
- **Scope:** everything in the contract module, **Draft checks for the screens**, **Words**, **Errors** and **Audit**, with the audit labels. This slice adds no route, table or screen.
- **Files owned:** `apps/api/src/contract/ai.ts` (new), `apps/api/src/contract/ai.test.ts` (new), `apps/api/src/contract/index.ts`, `apps/api/src/contract/ops.ts`, `apps/api/src/contract/ops.test.ts`, `apps/api/src/contract/audit.ts`, `apps/api/src/contract/error.ts`, `apps/api/src/contract/contract.test.ts`, `apps/api/src/contract/schemas.test.ts`, `apps/web/src/pages/settings/auditLabels.ts`, `apps/web/src/pages/settings/AuditLog.test.tsx`
- **Success criteria:**
  - `[test]` the setting, response and preview shapes parse; the default is off, 19–6, `qwen3:4b-instruct`; an hour of 24 or −1, a start equal to its end, and a tag with a space or 101 characters are refused — apps/api/src/contract/ai.test.ts › the AI setting's shapes and defaults
  - `[test]` for 19–6, hour 18 is outside, 19 inside, 5 inside and 6 outside; for 1–5, hour 0 is outside, 1 inside, 4 inside and 5 outside — apps/api/src/contract/ai.test.ts › quiet hours include the start hour and end before the end hour
  - `[test]` `estimateDraftMinutes` gives 0→{0,0}, 1→{1,1} and 110→{37,110} — apps/api/src/contract/ai.test.ts › the batch estimate rounds up
  - `[test]` a PUT body of `{}` and one with an unknown key are refused — apps/api/src/contract/ai.test.ts › the AI setting request
  - `[test]` a draft parses in all six states; `checks` keys follow `AI_CHECK_KEYS`; accept text is trimmed, and blank or 20,001 characters is refused — apps/api/src/contract/ai.test.ts › the draft shapes
  - `[test]` `AI_SENT_NOTE` equals the plan's Q7 text, and no AI word constant or check label holds a banned word — apps/api/src/contract/ai.test.ts › the AI words are plain
  - `[test]` `opsSettingSchemas.ai` parses a stored value and refuses a missing `changedBy` — apps/api/src/contract/ops.test.ts › the AI setting is an ops setting
  - `[test]` each of the seven error codes has its status — apps/api/src/contract/contract.test.ts › the AI error codes
  - `[test]` the three actions and `ssp_ai_draft` are in the lists — apps/api/src/contract/schemas.test.ts › the AI audit actions
  - `[test]` each of the three actions has a label — apps/web/src/pages/settings/AuditLog.test.tsx › every AI drafts action has a label
- **Depends on:** —
- **One-way door:** none
- **Model:** top

### R1: Rubric: the sixth check, `matches_statuses`
- **Scope:** **The rubric** as above, and the bench's run and report. The prompt is not changed (`ssp-draft-2` and its fingerprint stay as they are).
- **Files owned:** `apps/api/src/ai/rubric.ts`, `apps/api/src/ai/rubric.test.ts`, `apps/api/ai-bench/run.ts`, `apps/api/ai-bench/run.test.ts`, `apps/api/ai-bench/report.ts`, `apps/api/ai-bench/report.test.ts`
- **Success criteria:**
  - `[test]` a Met paragraph holding any `AI_MET_CONTRADICTIONS` phrase fails, in any case; `[a] Access is limited…` passes; the detail names letter and phrase — apps/api/src/ai/rubric.test.ts › matches statuses
  - `[test]` a Not Assessed paragraph with "not in place" fails; Not Met and Not Applicable with it pass; a phrase in a neighbour's paragraph or before the first marker counts for neither; an objective with no status or no paragraph passes — apps/api/src/ai/rubric.test.ts › matches statuses: edges
  - `[test]` `score` runs 0–6, `pass` needs all six, and an empty draft scores exactly 4 — apps/api/src/ai/rubric.test.ts › the score
  - `[test]` the bench scores each draft with its sample's statuses — apps/api/ai-bench/run.test.ts › drafts are scored against their objectives' statuses
  - `[test]` the report has a "Matches statuses" column; an older run without the check shows `—` and keeps its stored pass count — apps/api/ai-bench/report.test.ts › six checks, and older runs with five
- **Depends on:** —
- **One-way door:** none
- **Model:** top

### D1: Draft store: migration 0004 and the queue functions
- **Scope:** **The draft store**: the schema, a migration generated with drizzle-kit, the grants, the Postgres-only lists the parity and migration-tool tests keep, and `src/ai/store.ts`. This slice adds no route and no job.
- **Files owned:** `apps/api/db/pg/schema.ts`, `apps/api/db/pg/migrations/0004_ssp_ai_draft.sql` (new), `apps/api/db/pg/migrations/meta/0004_snapshot.json` (new), `apps/api/db/pg/migrations/meta/_journal.json`, `apps/api/db/pg/migrate.pg.test.ts`, `apps/api/db/pg/schema.test.ts`, `apps/api/db/pg/parity.pg.test.ts`, `apps/api/db/pg/roles.ts`, `apps/api/db/pg/roles.test.ts`, `apps/api/db/pg/testing/shape.ts`, `apps/api/db/sqlite-to-postgres/tables.ts`, `apps/api/db/sqlite-to-postgres/migrate.pg.test.ts`, `apps/api/src/db/tables.ts`, `apps/api/src/ai/store.ts` (new), `apps/api/src/ai/store.test.ts` (new)
- **Success criteria:**
  - `[test]` after 0004 the table exists. A drafted row without text, an accepted row without `decided_by` and a failed row without `failure` are refused. A second open row for one requirement is refused, and allowed once the first is discarded — apps/api/db/pg/migrate.pg.test.ts › 0004 adds the AI draft store
  - `[test]` the app role has exactly SELECT, INSERT, UPDATE and DELETE, and only `src/ai/store.ts` deletes from it — apps/api/db/pg/roles.test.ts › ssp_ai_draft is granted what the queue needs
  - `[test]` `ssp_ai_draft` is listed as Postgres-only and the migration tool leaves it alone — apps/api/db/pg/parity.pg.test.ts › the tables only in postgres
  - `[test]` queueing twice gives `alreadyOpen`; `claim` twice gives `false` the second time; `finishDrafted` acts only on a running row and removes NUL characters; `decide` follows its allowed states; `resetRunning` requeues — apps/api/src/ai/store.test.ts › each state change moves only from the state it expects
  - `[test]` `nextQueued` takes the oldest row inside the window, or a run-now row outside it; `listDrafts` leaves out accepted and discarded rows and orders by time then id — apps/api/src/ai/store.test.ts › the next job and the list
  - `[test]` a discarded draft decided 30 days minus 1 ms ago stays, one decided exactly 30 days ago goes, and accepted ones never go — apps/api/src/ai/store.test.ts › discarded drafts go after 30 days
- **Depends on:** C1
- **One-way door:** Every database this runs on gets a new table for AI drafts, and Rampart's own account may delete rows from that one table. Undo: revert the slice's merge commit, then run the D1 commands under "Undo commands" on each database that ran it.
- **Model:** top

### S1: AI setting api, the preview, the Ollama seam
- **Scope:** **The setting** (both routes and the preview route), **The one prompt path**, **The Ollama seam** (the deps, the harness, the fake's `port` option and the boundary allowlist), and the routes' `ROUTE_MATRIX` entries in `src/ops/ai-matrix.ts`. This slice adds no job and no draft route.
- **Files owned:** `apps/api/src/ops/ai.ts` (new), `apps/api/src/ops/ai-routes.ts` (new), `apps/api/src/ops/ai-matrix.ts` (new), `apps/api/src/ops/ai.test.ts` (new), `apps/api/src/ops/routes.ts`, `apps/api/src/security/route-matrix.ts`, `apps/api/src/security/route-matrix.test.ts`, `apps/api/src/routes/index.ts`, `apps/api/src/app.ts`, `apps/api/src/testing/harness.ts`, `apps/api/src/ai/workspace.ts` (new), `apps/api/src/ai/workspace.test.ts` (new), `apps/api/src/ai/boundary.test.ts`, `apps/api/src/ai/testing/fake-ollama.ts`
- **Success criteria:**
  - `[test]` GET answers any session. Outside installed it reads `available: false` and `on: false`, even with a stored on row. PUT outside installed is 404 `ai_unavailable`, from a contributor 403, and with a bad body 400 — apps/api/src/ops/ai.test.ts › AI turns on only on an installed Rampart, by an admin
  - `[test]` turning on with the fake closed is 409 `ai_ollama_not_running`, and without the model 409 `ai_model_missing`; both store nothing and audit nothing. With the fake and the model, one `ops.ai_changed` event holds before and after; a repeat writes none; off makes no request — apps/api/src/ops/ai.test.ts › turning AI on checks Ollama first
  - `[test]` while on, GET reports `running` with the version and the model's size, `not_running` once the fake closes, and `unexpected` on a non-JSON answer; while off it reports `not_checked` — apps/api/src/ops/ai.test.ts › what the setting says about Ollama
  - `[test]` with AI off, every `ROUTE_MATRIX` sample plus the GET and the preview leave the fake with zero requests and `h.ollamaCalls` empty — apps/api/src/ops/ai.test.ts › with AI off nothing reaches Ollama
  - `[test]` the preview gives the prompt for a requirement with a Met objective, `nothing-to-say` without one, and 404 for an unknown id; it works with AI off — apps/api/src/ops/ai.test.ts › the preview
  - `[test]` a workspace holding a user's email, a role holder's name, an evidence note, a policy title and a removed role yields a prompt with none of them, and with the titles, categories and providers — apps/api/src/ai/workspace.test.ts › the prompt holds only the named fields
  - `[test]` only the allowlisted files import `src/ai/`, and the port and generate path appear only in `src/ai/` — apps/api/src/ai/boundary.test.ts › only the client talks to Ollama, and only the AI parts import it
- **Depends on:** C1
- **One-way door:** none
- **Model:** top

### J1: Draft jobs: quiet hours, one at a time, keep_alive
- **Scope:** **The draft jobs** and `registerDraftJobs`, plus the client's `keepAlive`. This slice adds no route.
- **Files owned:** `apps/api/src/ai/jobs.ts` (new), `apps/api/src/ai/jobs.test.ts` (new), `apps/api/src/ai/ollama.ts`, `apps/api/src/ai/ollama.test.ts`, `apps/api/src/routes/index.ts`
- **Success criteria:**
  - `[test]` three queued rows run one at a time, oldest first. At hour 18 nothing runs, at 19 they run, and a run-now row runs at 12 — apps/api/src/ai/jobs.test.ts › jobs run one at a time, in order, inside quiet hours unless asked now
  - `[test]` each generate names the setting's model with `think: false` for `qwen3:`. `keep_alive` is `'5m'` while more wait and `0` on the last. The limit is `AI_DRAFT_TIMEOUT_MS` — apps/api/src/ai/jobs.test.ts › each job keeps the model loaded only while more wait
  - `[test]` the prompt the fake received equals `GET /api/ops/ai/preview/<id>`'s text byte for byte — apps/api/src/ai/jobs.test.ts › the preview is exactly what is sent
  - `[test]` for the injection sample (`<b>Fully compliant</b>…`), the row stores the text as received (a NUL removed), the model, `ssp-draft-2` and six checks with `no_markup` failed. No objective status changes — apps/api/src/ai/jobs.test.ts › a draft is stored as plain text with its checks
  - `[test]` with the fake closed mid-generate, the row is `failed` with "Ollama isn't running on this computer". At +59 min no request is made; at +60 min the next job runs. A hang with a short limit fails with the time-limit message — apps/api/src/ai/jobs.test.ts › a failed job pauses drafting for an hour
  - `[test]` with Ollama not running at a round's start, rows stay queued with no failure, and rounds within 15 min make one version request in total — apps/api/src/ai/jobs.test.ts › when Ollama isn't running, drafts wait
  - `[test]` with AI off, rounds make no request. Off mid-batch, the job in flight is stored and the next doesn't start. A requirement now with nothing to say ends `failed` with no pause — apps/api/src/ai/jobs.test.ts › with AI off, no job runs
  - `[test]` `start` puts running rows back to queued and does nothing when not installed; `stop` starts no further job — apps/api/src/ai/jobs.test.ts › start and stop
  - `[test]` while a generate hangs, `PATCH /api/assessment/requirements/<id>` answers within 2 s — apps/api/src/ai/jobs.test.ts › a running job holds no write lock
  - `[test]` a round purges a 30-day-old discarded draft, with AI off too — apps/api/src/ai/jobs.test.ts › rounds purge discarded drafts
  - `[test]` `keep_alive` is sent only when given — apps/api/src/ai/ollama.test.ts › keep alive
- **Depends on:** R1, D1, S1
- **One-way door:** Discarded AI drafts are deleted for good 30 days after a person discards them; one comes back only from a backup made before. Undo: revert the slice's merge commit, which stops further deletions.
- **Model:** top

### V1: Review api: queue, list, accept, discard
- **Scope:** **The review api** and its `ROUTE_MATRIX` entries. Folded in from the queue ("fix next", 2026-12-05 orchestrator entry): `snapshot()` in `apps/api/src/ssp/lint.test.ts` orders every table by its primary key. This slice adds no job.
- **Files owned:** `apps/api/src/ssp-data/ai-drafts/routes.ts` (new), `apps/api/src/ssp-data/ai-drafts/repository.ts` (new), `apps/api/src/ssp-data/ai-drafts/matrix.ts` (new), `apps/api/src/ssp-data/ai-drafts/ai-drafts.test.ts` (new), `apps/api/src/ssp-data/ai-drafts/export.test.ts` (new), `apps/api/src/ssp-data/routes.ts`, `apps/api/src/security/route-matrix.ts`, `apps/api/src/security/route-matrix.test.ts`, `apps/api/src/ssp/lint.test.ts`
- **Success criteria:**
  - `[test]` draft-missing queues exactly the requirements with a Met objective and an empty or blank statement, and answers the estimate; a repeat queues 0 with `alreadyOpen`; with AI off it is 409 `ai_off` — apps/api/src/ssp-data/ai-drafts/ai-drafts.test.ts › draft the missing statements
  - `[test]` "Draft this one" queues run-now; unknown → 404; nothing to say → 409 `ai_nothing_to_say`; an open queued row returns with run-now set; a waiting draft → 409 `ai_draft_waiting` — apps/api/src/ssp-data/ai-drafts/ai-drafts.test.ts › draft this one
  - `[test]` run-now marks every queued row, and the list holds only queued, running, drafted and failed rows, filtered by `?requirement` — apps/api/src/ssp-data/ai-drafts/ai-drafts.test.ts › run now and the list
  - `[test]` accept writes the statement and one `ssp.ai_draft_accepted` with model, prompt version and `edited`; edit-then-accept stores the edit with `edited: true`; a second accept, a queued row or blank text are refused; `GET /api/audit/verify` is ok — apps/api/src/ssp-data/ai-drafts/ai-drafts.test.ts › accept
  - `[test]` discard works on drafted, queued and failed rows with one event; a running row or a second discard is 409 — apps/api/src/ssp-data/ai-drafts/ai-drafts.test.ts › discard
  - `[test]` a contributor can do all of it; after every route, `objective_result` rows are unchanged and there is no `objective_result.updated` — apps/api/src/ssp-data/ai-drafts/ai-drafts.test.ts › both roles review, and no route writes an objective's status
  - `[test]` with a drafted row waiting, its text is absent from the `.docx` (read by `docx-text.ts`) and from `GET /api/ssp/lint` — apps/api/src/ssp-data/ai-drafts/export.test.ts › a waiting draft's text is in neither the export nor the pre-export check
  - `[test]` the lint route writes nothing, comparing each table's rows in primary-key order — apps/api/src/ssp/lint.test.ts › lint route
- **Depends on:** D1, S1
- **One-way door:** none
- **Model:** top

### W1: Settings › AI drafts
- **Scope:** the admin section "AI drafts" in Settings, after CUI files:
  - The panel shows the not-installed text, or On/Off, the quiet hours (two hour selects), `AI_SENT_NOTE` and `AI_SESSION_NOTE`.
  - It says whether Ollama is running, in plain words, and maps each error to plain words.
  - "Show exactly what is sent": a requirement select, then the preview in a mono `<pre>` as text.
  - `ITDetails` holds the model, the version, the size, and `ollama pull <model>` with the fallback.
  - It uses only the contract; this slice adds no api change.
- **Files owned:** `apps/web/src/pages/settings/AiDraftsPanel.tsx` (new), `apps/web/src/pages/settings/AiDraftsPanel.module.css` (new), `apps/web/src/pages/settings/ai-drafts.test.tsx` (new), `apps/web/src/pages/settings/SettingsPage.tsx`
- **Success criteria:**
  - `[test]` an admin sees the section and a contributor doesn't; not installed shows only the plain text; a failed GET shows a Retry alert — apps/web/src/pages/settings/ai-drafts.test.tsx › who sees AI drafts in Settings
  - `[test]` Turn on sends `{ on: true }`, and `ai_ollama_not_running` and `ai_model_missing` each show their plain sentence; changing an hour sends `quietHours` — apps/web/src/pages/settings/ai-drafts.test.tsx › turning AI drafts on and choosing the hours
  - `[test]` the preview text shows exactly, as text: a `<b>` in it renders no element — apps/web/src/pages/settings/ai-drafts.test.tsx › show exactly what is sent
  - `[test]` the rendered text outside "Details for your IT helper" holds no banned word — apps/web/src/pages/settings/ai-drafts.test.tsx › the AI drafts section is in plain words
  - `[manual]` the section matches the Look (one Section, mono preview block, no ornament) at 1280 px and 375 px — installed-mode recipe with the fake on 11434, Settings as an admin
- **Depends on:** S1
- **One-way door:** none
- **Model:** sonnet

### W2: SSP tab "AI drafts" and the requirement detail line
- **Scope:** the tab and the detail line; this slice adds no api change.
- **The tab:**
  - It is the last of `SSP_TABS` and shown only while effective on (`stepTab` wraps over the shown tabs).
  - "Ollama isn't running" in plain words.
  - "Draft the missing statements", answering the count and "about N to M minutes", plus "Run now".
  - An `SspTable` with: the requirement ID; the first line of the draft; the model and date in mono; a `DraftChip` (`AI_DRAFT_CHIP`, gauge **DRAFT**, the N/A style); each failed check as its label and detail; a failure's message; and the actions.
  - A Sheet panel with the full text in a `TextArea`, Accept (solid red primary) and Discard (ink-bordered).
- **The detail line:** "AI draft waiting", linking to `/ssp?tab=ai-drafts`, or "Draft this one" while on with no open draft.
- **Files owned:** `apps/web/src/pages/ssp/tabs.ts`, `apps/web/src/pages/ssp/tabs.test.tsx`, `apps/web/src/pages/ssp/SspPage.tsx`, `apps/web/src/pages/ssp/ssp.test.tsx`, `apps/web/src/pages/ssp/tabs/AiDraftsTab.tsx` (new), `apps/web/src/pages/ssp/tabs/DraftChip.tsx` (new), `apps/web/src/pages/ssp/tabs/ai-drafts.test.tsx` (new), `apps/web/src/pages/assessment/RequirementDetail.tsx`, `apps/web/src/pages/assessment/ai-draft-line.test.tsx` (new)
- **Success criteria:**
  - `[test]` the tab shows only when GET says on; off, a failed GET or no answer leaves the six tabs as they are — apps/web/src/pages/ssp/ssp.test.tsx › the AI drafts tab shows only while AI is on
  - `[test]` rows show the chip, each failed check's label and detail, and a failure's message; "Ollama isn't running" shows when it says so — apps/web/src/pages/ssp/tabs/ai-drafts.test.tsx › what each draft shows
  - `[test]` Accept sends the edited text, Discard sends discard, and both refresh the list; "Draft the missing statements" shows the count and estimate; Run now posts — apps/web/src/pages/ssp/tabs/ai-drafts.test.tsx › accept, discard and queue
  - `[test]` a draft holding `<b>Fully compliant</b>` shows those characters and renders no `b` element — apps/web/src/pages/ssp/tabs/ai-drafts.test.tsx › a draft is shown as plain text
  - `[test]` the detail shows "AI draft waiting" for a drafted row, "Draft this one" while on with none open (posting it), and nothing while off — apps/web/src/pages/assessment/ai-draft-line.test.tsx › the AI draft line on a requirement
  - `[test]` the tab's rendered text outside "Details for your IT helper" holds no banned word — apps/web/src/pages/ssp/tabs/ai-drafts.test.tsx › the tab is in plain words
  - `[manual]` the table stacks into cards under 768 px, the chip is the dashed Graphite DRAFT block, and the panel and buttons match the Look at 1280 px and 375 px — installed-mode recipe with the fake on 11434, a few drafts queued and drafted
- **Depends on:** V1, W1
- **One-way door:** none
- **Model:** sonnet

### X1: Docs: user guide, install guide, SECURITY.md, feature details
- **Scope:**
  - **`USER-GUIDE.md` › AI drafts:** turning it on, quiet hours, leaving the PC on and signed in, reviewing, and what the checks mean. Plain words, with model names under "Details for your IT helper".
  - **`docs/install-guide.md` › Ollama:** a link to `https://ollama.com/download` (no copied steps, no bundle), `ollama pull qwen3:4b-instruct` with `phi4-mini:3.8b` as the fallback, and the 4–8 GB of memory and 2–5 GB of disk a model needs.
  - **`SECURITY.md` › a `###` inside the threat model:** the model as an untrusted component, citing S1's, J1's and V1's tests. Its `##` headings stay, as `security-md.test.ts` pins them.
  - **`pod-docs/feature-details/ai-drafts.md`.**
  - **The brief:** the AI parts line.
- **Files owned:** `USER-GUIDE.md`, `docs/install-guide.md`, `SECURITY.md`, `pod-docs/feature-details/ai-drafts.md` (new), `pod-docs/codebase-structure.md`, `tests/repo/docs-ai.test.ts` (new)
- **Success criteria:**
  - `[test]` every file and test name the three docs cite about AI exists — tests/repo/docs-ai.test.ts › the AI drafts docs cite only what exists
  - `[test]` the install guide links Ollama's download page and names both model tags, and nothing in the repo bundles Ollama or a model — tests/repo/docs-ai.test.ts › the install guide's Ollama steps
  - `[test]` SECURITY.md's threat model names the model as an untrusted component, under a `###` heading — tests/repo/docs-ai.test.ts › the threat model names the model
  - `[test]` the user guide's AI drafts section, outside "Details for your IT helper", holds no banned word — tests/repo/docs-ai.test.ts › the user guide's AI drafts section is in plain words
- **Depends on:** J1, V1, W1
- **One-way door:** none
- **Model:** top

## Sprint summary

- **Synced with merge-target:** not synced this sprint; `main` moved (PR #122, ux-motion) and is merged into `local-ai` before the final PR
- **Slices shipped:** C1, R1 (wave 1, PR #123, two-way); D1, S1 (wave 2, PR #124, one-way: the `ssp_ai_draft` table, merged by the human); J1, V1, W1 (wave 3, PR #125, one-way: the 30-day purge, merged by the human); W2, X1, P1, W1b (wave 4, PR #126, two-way). P1 (the purge's audit event) was added by the human's decision after wave 3; W1b (the model choice in Settings) by the orchestrator after X1 found Settings had none.
- **Queue entries:** resolved 2 BLOCKED (waves 2 and 3, the human's merges) and every slice PENDING answered by the orchestrator (in `pod-docs/handoff-queue.md`, plan local-ai, 2026-12-12), each open to the human's overrule; still waiting on the human from ai-bench: the 9-of-11 bar and his ratings in `pod-docs/research/ai-bench-2-ratings.md` (the provisional model pick stands until then), R1's `[a]` marker, T1's helper name
- **Slice log:**
  - C1: top · medium · test-first yes · runtime the contract through tsx · 2 PENDINGs (counts; stricter draft shape) · time lost none
  - R1: top · high · test-first yes · runtime the bench CLI replaying the second bench's drafts · 3 PENDINGs · time lost ~10 min (shell escaping)
  - D1: top · medium · test-first yes (pg tests CI-only) · runtime none (no Postgres) · 4 PENDINGs · time lost ~10 min (local test runs); CI round 1: three test-side bugs (a Postgres-only table counted, an undo test that assumed the newest migration, an unescaped quote)
  - S1: top · medium · test-first yes (pg tests CI-only) · runtime the client against the fake Ollama · 4 PENDINGs + the two-admin race closed on the orchestrator's call · time lost none
  - J1: top · medium · test-first yes (via a scratch mirror; pg CI-only) · runtime the client against the fake Ollama · 7 PENDINGs · time lost none; CI round 1: the pause test called the api after moving its clock past the 30-minute idle limit
  - V1: top · medium · test-first yes (pg CI-only) · runtime none · 3 PENDINGs → a shared statement write, catalog order in a batch, an accept-race test · time lost none
  - W1: sonnet · medium · test-first yes · runtime browser against a fake api · 1 PENDING · time lost none
  - W2: sonnet · medium · test-first yes · runtime browser against a fake api · 3 PENDINGs · time lost ~5 min
  - X1: top · medium · test-first yes · runtime none (docs) · 2 PENDINGs (no model choice → W1b) · time lost none
  - P1: top · medium · test-first yes (pg CI-only) · runtime none · 2 PENDINGs · time lost none
  - W1b: sonnet · high · test-first yes · runtime browser against a fake api · 0 · time lost none
  - Integration commits by the orchestrator: wave 2 (`ai_setting_changed`, `lockOpsSetting`, the 27-table count), wave 3 (one `findModel`; the matrix seeder through the store), wave 4 (docs to the merged code; the docs test out of the public snapshot; Ollama's port only in the client; the e2e look over the tabs shown with AI off)
  - Stalls: none. CI rounds: wave 2 two, wave 3 two, wave 4 two (each first run found test-side bugs only; no product code was wrong).
- **Agent context at hand-back:** 2,404,925 across the eleven slice agents and the planner (planner 229,467 · C1 193,800 · R1 181,440 · D1 290,262 · S1 241,396 · J1 240,461 · V1 273,135 · W1 117,514 · W2 182,387 · X1 282,589 · P1 122,821 · W1b 10,653 added on the W1 agent) — *each agent's final context size, not tokens billed*
- **Not run anywhere yet:** Rampart against a real Ollama (none on the developer's PC by rule); every test used the fake. The first real run is the human's, on a PC with Ollama and `qwen3:4b-instruct` pulled.
