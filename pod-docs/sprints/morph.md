# Sprint: morph — page morphs between rows and their open view, Back/Forward animation

_From plan: pod-docs/plans/installer-ux.md · Slug: morph · Status: done · Generated: 2026-12-13_

Built on sprints `scan` and `responsive` as merged into the plan branch `installer-ux` (a0b5520). Direction B stays the spec: you notice that it answered, not the motion. Every timing is an existing `--rp-dur-*` / `--rp-ease-*` token; the plan's Look line for this sprint is "an opened row morphs into the detail header over 220 ms; Back and Forward fade like links". Nothing here touches the api, the database or the installer.

**What "opening an item" means in today's code.** Only a requirement has a detail view (`/assessment?family=…&req=…`, `RequirementDetail`). A POA&M item and an evidence item open **in place**: a POA&M card opens its Edit or Close out panel, an evidence card opens Details (its versions and files). So the requirement row morphs into the detail header (a shared name), and a POA&M or evidence card morphs from its closed shape into its open one and back (its box eases). No new routes or detail pages are added.

**This machine:** never touch `C:\Program Files\Rampart`, `C:\ProgramData\Rampart`, the Docker projects `rampart-install` and `rampart-demo`, ports 3800–3809, 3460, 5460, 5432, 11434, `apps/api/data/` or `D:\Rampart-demo`. No installs, services, scheduled tasks or firewall changes; never run `netsh`. No new dependency; the lockfile stays frozen. Each engineer runs `pnpm install --frozen-lockfile` in its own worktree and never links the parent repo's `node_modules`. Leftovers go to `D:\Delete`, never deleted. Port base 3600: status-board row *i* (1–4) uses 3600+10*i* for web, 3600+10*i*+1 for the api, 3600+10*i*+2 for its scratch Postgres, always passed explicitly as `POSTGRES_PORT`, never 5432. If a port won't bind (Windows reserves ranges, see `known-issues/windows-excluded-port-ranges.md`), move to the next free one below 3800 and say so in the report. **Merge on a local gate, no CI** (UI-only; the human's rule): `pnpm vitest run apps/web`, `pnpm lint`, `pnpm typecheck`, `pnpm --filter @rampart/web build`; X1 adds `pnpm vitest run tests/repo/docs-morph.test.ts`. Browser checks use agent-browser at 1280 × 800 and 375 × 812; "OS animations off" means `prefers-reduced-motion: reduce`. Slice codes never start with W, so no slice branch differs from a wave head (`morph-w1`, `morph-w2`) only by case.

**No `L1`:** Look C · Inspection stays as it is; its tokens, fonts and controls exist in `apps/web/src/look/`. No new colour, font or token.

**After the sprint (orchestrator, not a slice):** rebuild the localhost demo (`http://127.0.0.1:3460`, Docker project `rampart-demo`, `D:\Rampart-demo`) from the plan branch for the human, as after `scan` and `responsive`. No slice touches it.

## Status board

| Wave | Slice | Title | Branch | PR | Status | Confidence | Depends on |
|------|-------|-------|--------|----|--------|------------|------------|
| 1 | M1 | Requirement row morphs into the detail header, and back | morph-M1 | merged (local gate) | done | medium | — |
| 1 | C1 | POA&M and evidence cards ease open and shut; a list that comes or goes fades (queue O1) | morph-C1 | merged (local gate) | done | high | — |
| 1 | H1 | Back and Forward run as transitions, with scroll restored | morph-H1 | merged (local gate) | done | medium | — |
| 2 | X1 | Docs, and the Back-into-the-list morph check | morph-X1 | merged (local gate) | done | medium | M1, C1, H1 |

## Shared contract

**Ground rules** (as in sprint `responsive`):
- Times only from `--rp-dur-*`, curves only from `--rp-ease-*` (`look/motion.test.ts` still passes); colours only from tokens (`look/guards.test.ts`). No animation library, no slide, no shimmer.
- A change meant to move is set inside React's `startTransition`; the same change outside one swaps at once (the fallback, never an error). A browser without view transitions swaps at once.
- Reduced motion: the existing rule in `shell/page-transition.css` (`animation: none !important` on every `::view-transition-*(*)`) covers every new class and name; no slice adds its own reduced-motion rule or removes that one.
- **Tests:** jsdom has no view transitions: mock React's `ViewTransition` with a marker that records its props (as `shell/page-transition.test.tsx` does). Time-based checks use fake timers. A change to a sibling test's expectations is listed in that slice's Files owned.

**New view-transition classes and names:**

| Class or name | Owner | Where | What moves | Time |
|---|---|---|---|---|
| share class `rp-morph`, names from `morphName` | M1, `look/morph.css` | a requirement row's ID ↔ the detail's `<h2>` title | the shared element glides and resizes between row and title; old and new cross-fade | `--rp-dur-page`, `--rp-ease-out` |
| update class `rp-open` | C1, `look/list-motion.css` | the inner box of a POA&M or evidence card | its box eases to the new size; old and new cross-fade | `--rp-dur-page`, `--rp-ease-out` |
| `MotionList` enter `rp-row-in`, exit `rp-row-out` | C1, `look/ListMotion.tsx` | a whole list that appears or goes (closing the last open POA&M item, the first ever closed) | as a row: in fades and rises 4 px, out fades | `--rp-dur-base` |

**Morph names** (M1, `look/Morph.tsx`):
```tsx
export function morphName(kind: 'req', id: string): string;
// 'rp-morph-req-' + id, each character outside [A-Za-z0-9-] written as '_' + its hex code + '_'
export function Morph(props: { name: string | null; children: ReactNode }): JSX.Element;
// name → <ViewTransition name={name} share="rp-morph" default="none">; null → children with no boundary
```
- `morphName` is a valid CSS identifier and gives distinct names for distinct ids (every catalog requirement id).
- **One name, one element, per commit:** a row's ID carries its name only while that requirement is **not** the one shown in the detail; the detail's title carries it while shown. So opening unmounts the row's named boundary and mounts the title's (React pairs them), and closing does the reverse. No two mounted elements ever share a name.
- **Edges:** opening the requirement already shown changes nothing. Switching straight from A to B: A's title glides back to A's row while B's row glides to the title (both pairs, still one name per element). A family change while a detail is open: the old list leaves under T1's `rp-tab` and the title goes with it; nothing pairs. At 375 px the list is hidden while the detail shows (`data-detail`), and the morph still pairs (the old snapshot has the row, the new one the title).

**Back and Forward** (H1, `shell/transition-history.ts`, `shell/AppRouter.tsx`):
- `App` routes through react-router's `unstable_HistoryRouter` with a history made by `createTransitionHistory(window)`, a wrapper over `UNSAFE_createBrowserHistory` (both exports of the shipped react-router 8.5.2; no new dependency).
- **The fix:** React finishes a transition started inside a `popstate` event at once, so it never animates. The wrapper hands a `POP` update to the router's listener in a **new task** after the event (`setTimeout(…, 0)`, not a microtask, so `window.event` is no longer the popstate). The router then sets its state in `startTransition` as it does for a link, so `PageBoundary`'s `rp-page`, the SSP tab glide, the family glide and M1's morphs all run on Back and Forward. `PUSH` and `REPLACE` reach the listener at once, exactly as today.
- **Repeats:** a `POP` that arrives while one is still waiting replaces it; only the latest location is handed on, once.
- **Scroll:** `history.scrollRestoration = 'manual'`. On every location change the leaving entry's `window.scrollY` is saved under its location `key` (in memory and in `sessionStorage` key `rampart.scroll`, at most 50 entries, oldest dropped; numbers only). After a `POP` commits (a layout effect, so before the new snapshot), the entry's saved position is restored; an entry with none stays where it is. `PUSH`/`REPLACE` scroll as today. The first load restores a saved position for its entry once. If `sessionStorage` throws, memory alone is used and nothing is shown.
- **Stop rule (plan risk):** if, in a real browser, Back still doesn't animate, or scroll restore or a second animation goes wrong, and no clean fix is found within this contract, H1 stops and reports with a `PENDING` entry; it doesn't build a fragile workaround (patching react-router or React internals, global `window.event` overrides).

**Out of scope:** new detail pages or routes; policies, SSP and settings rows; naming the 110 requirement rows outside the shown family; anything in the api.

## Per-slice detail

### M1: Requirement row morphs into the detail header, and back
- **Scope:** **Morph names** as contracted, and `rp-morph` in `look/morph.css` (imported by `Morph.tsx`, imported by path, not added to `look/index.ts`). In `RequirementList`, each row's ID span goes through `Morph` with `morphName('req', id)`, or `null` for the selected one; in `RequirementDetail`, the `<h2>` title goes through `Morph` with its name. Opening (a row link) and closing ("Back to requirements") are already router navigations inside a transition; nothing else changes. The family list keeps T1's `rp-tab` keyed boundary; rows still get no list-motion boundary of their own.
- **Files owned:** `apps/web/src/look/Morph.tsx` (new), `apps/web/src/look/morph.css` (new), `apps/web/src/look/morph.test.tsx` (new), `apps/web/src/pages/assessment/RequirementList.tsx`, `apps/web/src/pages/assessment/RequirementDetail.tsx`, `apps/web/src/pages/assessment/assessment.module.css`, `apps/web/src/pages/assessment/morph.test.tsx` (new), `apps/web/src/pages/assessment/filter-motion.test.tsx` (expectations only: a row's ID may carry its morph name), `apps/web/src/pages/assessment/browse.test.tsx` (expectations only)
- **Success criteria:**
  - `[test]` `morphName` gives a valid CSS identifier for every catalog requirement id, and all of them are distinct — apps/web/src/look/morph.test.tsx › morph names are valid and distinct
  - `[test]` `Morph` with a name renders a boundary with that name, share `rp-morph` and default `none`; with `null` it renders the children with no boundary — apps/web/src/look/morph.test.tsx › a morph boundary only when named
  - `[test]` `rp-morph`'s group, old and new use `--rp-dur-page` and `--rp-ease-*`, with no literal time — apps/web/src/look/morph.test.tsx › the morph uses the tokens
  - `[test]` with no requirement open, every row's ID carries its name; opening one moves that name from its row to the detail title, and no name is on two elements — apps/web/src/pages/assessment/morph.test.tsx › opening a row moves its name to the title
  - `[test]` "Back to requirements" puts the name back on the row and the title is gone — apps/web/src/pages/assessment/morph.test.tsx › closing gives the name back to the row
  - `[test]` switching from A to B leaves A's name on A's row and B's on the title only; clicking the open row changes nothing — apps/web/src/pages/assessment/morph.test.tsx › switching and repeats keep one name per element
  - `[test]` a family change with a detail open leaves no name on the title and none duplicated in the new list — apps/web/src/pages/assessment/morph.test.tsx › a family change doesn't pair
  - `[manual]` at 1280 px, the row's ID glides into the detail title in about 0.22 s and back on "Back to requirements"; at 375 px the same while the list gives way to the detail; with OS animations off nothing moves — the production-path start on a scratch database
- **Depends on:** —
- **One-way door:** none
- **Model:** top

### C1: POA&M and evidence cards ease open and shut; a list that comes or goes fades (queue O1)
- **Scope:**
  - **Look:** `MotionList` gains enter `rp-row-in` and exit `rp-row-out` (its `update="rp-list"` and `default="none"` stay). A new `OpenBox` in `look/ListMotion.tsx`: `export function OpenBox(props: { children: ReactNode }): JSX.Element` = `<ViewTransition update="rp-open" default="none">`, styled in `look/list-motion.css`.
  - **POA&M:** each card's inner content sits in an `OpenBox`; opening Edit or Close out, and closing a panel (Cancel or after a save), set `panel` inside `startTransition`. Closing the last open item, or the first ever closed, makes that list leave or enter through `MotionList` (the queue's O1 entry).
  - **Evidence:** each card's inner content sits in an `OpenBox`; Details / Hide details toggles inside `startTransition`.
  - Saves, uploads and closeouts still wait for the server (Key decision Q7); only the open/shut toggle is in a transition.
- **Files owned:** `apps/web/src/look/ListMotion.tsx`, `apps/web/src/look/list-motion.css`, `apps/web/src/look/list-motion.test.tsx`, `apps/web/src/pages/poam/PoamPage.tsx`, `apps/web/src/pages/poam/PoamItem.tsx`, `apps/web/src/pages/poam/poam.module.css`, `apps/web/src/pages/poam/morph.test.tsx` (new), `apps/web/src/pages/poam/responsive.test.tsx`, `apps/web/src/pages/poam/list.test.tsx`, `apps/web/src/pages/poam/form.test.tsx`, `apps/web/src/pages/poam/closeout.test.tsx` (the last three expectations only), `apps/web/src/pages/evidence/EvidenceItem.tsx`, `apps/web/src/pages/evidence/evidence.module.css`, `apps/web/src/pages/evidence/morph.test.tsx` (new), `apps/web/src/pages/evidence/list.test.tsx`, `apps/web/src/pages/evidence/upload.test.tsx`, `apps/web/src/pages/evidence/links.test.tsx` (expectations only)
- **Success criteria:**
  - `[test]` `MotionList` gives update `rp-list`, enter `rp-row-in`, exit `rp-row-out`, default `none`; `OpenBox` gives update `rp-open`, default `none` — apps/web/src/look/list-motion.test.tsx › list motion classes
  - `[test]` `rp-open`'s group, old and new use `--rp-dur-page` and `--rp-ease-*`, with no literal time — apps/web/src/look/list-motion.test.tsx › list motion uses the tokens
  - `[test]` opening Edit, opening Close out and Cancel each change the card inside a transition, and the card's content sits in one `rp-open` boundary — apps/web/src/pages/poam/morph.test.tsx › a POA&M card opens and shuts in a transition
  - `[test]` closing the last open item takes the open list out through `MotionList` (`rp-row-out`) inside a transition and shows "No open POA&M items."; the first closed item brings the closed list in (`rp-row-in`); the first load animates nothing — apps/web/src/pages/poam/responsive.test.tsx › a list that comes or goes fades
  - `[test]` a failed save leaves the panel open with its message, outside any open/shut transition — apps/web/src/pages/poam/morph.test.tsx › a failed save keeps the panel open
  - `[test]` Details and Hide details toggle inside a transition, `aria-expanded` follows, and the card's content sits in one `rp-open` boundary; other cards carry no `rp-open` change — apps/web/src/pages/evidence/morph.test.tsx › an evidence card opens and shuts in a transition
  - `[manual]` at 1280 px and 375 px, a POA&M card eases open to Edit and shut on Cancel, an evidence card eases open on Details, closing the last open POA&M item fades the list out; with OS animations off nothing moves — the production-path start on a scratch database
- **Depends on:** —
- **One-way door:** none
- **Model:** top

### H1: Back and Forward run as transitions, with scroll restored
- **Scope:** **Back and Forward** as contracted. `shell/transition-history.ts` exports `createTransitionHistory(win: Window, defer?: (run: () => void) => void)` (default `defer` is `setTimeout(run, 0)`) and the scroll keeper's save/restore functions; `shell/AppRouter.tsx` builds the history once and renders `unstable_HistoryRouter` with a small scroll-keeper component inside it. `App` uses `AppRouter` in place of `BrowserRouter`; `AuthedApp` and `AppRoutes` are unchanged, so tests that mount them in a `MemoryRouter` keep working. `PageBoundary` in `Shell.tsx` is not changed: a Back to another path is a path change inside a transition, so it fades. First, in a real browser (the production-path start), confirm that Back fades the page; if it doesn't, follow the stop rule.
- **Files owned:** `apps/web/src/shell/transition-history.ts` (new), `apps/web/src/shell/AppRouter.tsx` (new), `apps/web/src/shell/back-forward.test.tsx` (new), `apps/web/src/App.tsx`, `apps/web/src/App.test.tsx` (expectations only)
- **Success criteria:**
  - `[test]` a `popstate` reaches the router's listener only after the deferred task runs, never during the event, and `window.event` is not the popstate when it does — apps/web/src/shell/back-forward.test.tsx › Back is handed on after the popstate event
  - `[test]` a `push` and a `replace` reach the listener at once, exactly once — apps/web/src/shell/back-forward.test.tsx › links are unchanged
  - `[test]` two popstates before the deferred task hand on only the last location, once — apps/web/src/shell/back-forward.test.tsx › quick Backs give the latest page once
  - `[test]` with the mocked `ViewTransition`, Back from `/two` to `/one` gives the page boundary `rp-page` on that commit and `none` after; a Back that changes only the search gives `none` — apps/web/src/shell/back-forward.test.tsx › Back fades the page like a link
  - `[test]` scrolled to 600 on A, a link to B, then Back restores 600 on A; Forward restores B's position; an entry with no saved position isn't moved; `scrollRestoration` is `manual` — apps/web/src/shell/back-forward.test.tsx › Back and Forward restore the scroll
  - `[test]` saved positions survive in `sessionStorage` up to 50 entries, oldest dropped; a throwing `sessionStorage` falls back to memory with no error — apps/web/src/shell/back-forward.test.tsx › scroll positions edges
  - `[test]` `App` still renders the sign-in gate and the change-password route — apps/web/src/App.test.tsx › App
  - `[manual]` at 1280 px and 375 px, browser Back and Forward between Dashboard and Evidence fade like a link, Back between SSP tabs glides the underline, a long page's scroll comes back, and nothing animates twice; with OS animations off nothing moves — the production-path start on a scratch database
- **Depends on:** —
- **One-way door:** none
- **Model:** top

### X1: Docs, and the Back-into-the-list morph check
- **Scope:**
  - **`USER-GUIDE.md`:** in "When you change something", one or two plain sentences: opening a requirement glides its row into the page's title and back; POA&M and evidence cards ease open; browser Back and Forward glide like any other page change; with Windows' Animation effects off nothing moves.
  - **Feature details:** `objective-status-and-live-score.md` (the morph), `poam.md` and `evidence.md` (cards ease open, a list that comes or goes fades).
  - **The brief:** `pod-docs/codebase-structure.md`'s Motion line names `look/Morph.tsx`, `OpenBox`, and the transition history in `shell/`.
  - **Integration check (plan Verification 8c):** on the real Assessment page, opening a row and then browser Back both run inside a transition with matching names.
  - Describe what was built; if H1 stopped under its stop rule, say Back swaps at once and leave that sentence out.
- **Files owned:** `USER-GUIDE.md`, `pod-docs/feature-details/objective-status-and-live-score.md`, `pod-docs/feature-details/poam.md`, `pod-docs/feature-details/evidence.md`, `pod-docs/codebase-structure.md`, `tests/repo/docs-morph.test.ts` (new), `tests/repo/docs-responsive.test.ts` (expectations only), `apps/web/src/pages/assessment/back-morph.test.tsx` (new)
- **Success criteria:**
  - `[test]` with `createTransitionHistory` and the mocked `ViewTransition`, opening a requirement puts its name on the title, and a `popstate` Back (after the deferred task) puts it back on the row, both commits inside a transition; under no commit is a name on two elements — apps/web/src/pages/assessment/back-morph.test.tsx › opening a row and pressing Back morph through the same name
  - `[test]` the guide's new sentences sit inside "When you change something" and hold no `PLAIN_WORDS_BANNED` word — tests/repo/docs-morph.test.ts › the morph sentences are in plain words
  - `[test]` the guide still says that with Animation effects off nothing moves — tests/repo/docs-morph.test.ts › the guide keeps the reduced-motion promise
- **Depends on:** M1, C1, H1
- **One-way door:** none
- **Model:** top (its check spans M1 and H1)

## Contract change (2026-12-13, orchestrator, from H1's stop)

H1 found that restoring the scroll right after the Back commit fails on data pages (Evidence, Assessment): the page is still loading, so the browser clamps the scroll to 0, and with `manual` restoration a reload lost its scroll too. Decision: option (a). The restore after a Back/Forward, and on a reload or back_forward first load, waits until the page is tall enough for the saved position, then scrolls once. It gives up on the first user scroll, wheel, touch or key, on a new navigation, or after 3 s. On the 3 s limit it scrolls as far as it can reach. A reload of a data page must come back to its position once its data has loaded (no worse than before).
