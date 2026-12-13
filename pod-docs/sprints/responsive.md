# Sprint: responsive — direction B across the app: tabs and filters, placeholders, lists, confirm box, messages, instant feedback

_From plan: pod-docs/plans/installer-ux.md · Slug: responsive · Status: done · Generated: 2026-12-12_

Built on sprint `scan` as merged (PR #132, read from `origin/scan-wave3`). The plan's interaction direction is **B · Responsive**: you notice that it answered, not the motion. Its Look section and Key decisions (placeholders after 0.2 s, instant feedback for check-off, status and switches only, inline messages plus a persistent "Recent" area, a filtered list cross-fades as one) are the spec. Nothing here touches the api, the database or the installer.

**This machine:** never touch `C:\Program Files\Rampart`, `C:\ProgramData\Rampart`, the Docker projects `rampart-install` and `rampart-demo`, ports 3800–3809, 3460, 5460, 5432, 11434, `apps/api/data/` or `D:\Rampart-demo`. No installs, services, tasks or firewall changes; no new dependency (the lockfile stays frozen). Leftovers go to `D:\Delete`, never deleted. Port base 3600: status-board row *i* (1–11) uses 3600+10*i* for its web server and 3600+10*i*+2 for its scratch Postgres, always passed explicitly as `POSTGRES_PORT`, never 5432. Never run `netsh` (the human's rule). If a port won't bind (Windows reserves ranges, see `known-issues/windows-excluded-port-ranges.md`), move it to the next free one below 3800 and say so in the report. Browser checks use agent-browser at 1280 × 800 and 375 × 812; "OS animations off" means `prefers-reduced-motion: reduce` (agent-browser's emulation, or Windows' Animation effects off).

**No `L1`:** Look C · Inspection stays exactly as it is, and its tokens, fonts and controls exist in `apps/web/src/look/`. Every UI slice uses only those tokens and the `--rp-dur-*` / `--rp-ease-*` motion tokens. The only new token is D1's dialog backdrop (`--rp-scrim`, Ink at 35 %), not a new colour.

## Status board

| Wave | Slice | Title | Branch | PR | Status | Confidence | Depends on |
|------|-------|-------|--------|----|--------|------------|------------|
| 1 | T1 | Tabs and filters glide; the page fades only on a path change; reduced motion stops every view transition | responsive-T1 | merged (local gate) | done | medium | — |
| 1 | P1 | Placeholders and list motion in the look | responsive-P1 | merged (local gate) | done | medium | — |
| 1 | D1 | Confirm box on native `<dialog>`, used by Remove | responsive-D1 | merged (local gate) | done | medium | — |
| 1 | M1 | Messages (inline and Recent) and instant saves | responsive-M1 | merged (local gate) | done | medium | — |
| 1 | G1 | GaugeTile slot (Status warnings and "Check all files now" in their tiles) and one stamp | responsive-G1 | merged (local gate) | done | medium | — |
| 2 | I1 | Assessment: instant check-off and level, with rollback | responsive-I1 | merged (local gate) | done | medium | T1, P1, M1 |
| 2 | E1 | Evidence and Policies: placeholders, rows, messages | responsive-E1 | merged (local gate) | done | medium | T1, P1, M1, G1 |
| 2 | S1 | SSP workspace: placeholders, rows, matrix filter, removals said | responsive-S1 | merged (local gate) | done | medium | T1, P1, D1, M1 |
| 2 | U1 | Settings and the Virus check page: switches, placeholders, lists | responsive-U1 | merged (local gate) | done | medium | T1, P1, M1 |
| 2 | O1 | Dashboard, POA&M, Status, Backups: placeholders, rows, messages | responsive-O1 | merged (local gate) | done | medium | T1, P1, M1, G1 |
| 3 | X1 | Docs: user guide, feature details, the brief's motion line | responsive-X1 | merged (local gate) | done | high | I1, E1, S1, U1, O1 |

Wave heads are `responsive-w1`, `responsive-w2`, `responsive-w3`; no slice code starts with W, so no branch differs from a wave head only by case.

## Shared contract

**Ground rules.**
- Times come only from `--rp-dur-*` (`look/motion.test.ts` still passes); curves from `--rp-ease-*`; colours only from tokens (`look/guards.test.ts`). No animation library, no shimmer, no counting numbers, no floating "+5", no auto-dismissing toast, no slide.
- A change meant to move is set inside React's `startTransition`. The same change outside a transition simply swaps at once: that is the fallback, never an error. A browser without view transitions swaps at once.
- **New look modules are imported by path** (`../../look/Placeholder`), not added to `look/index.ts`, so the wave-1 slices share no file. G1 alone owns `look/index.ts` (it removes `ScanStamp`). No slice but G1 edits `look/Specimen.tsx`.
- Every new sentence a shop sees holds no `PLAIN_WORDS_BANNED` word (`@rampart/api/contract`).
- **Tests:** jsdom has no view transitions: mock React's `ViewTransition` with a marker that records its props, as `shell/page-transition.test.tsx` does. jsdom has no `showModal`: D1 adds a minimal `HTMLDialogElement` polyfill (`showModal`, `close`, `open`, the `cancel` and `close` events) to `apps/web/src/test-setup.ts`. Time-based checks use fake timers. A change to a shared fixture or a sibling test's expectations is listed in that slice's Files owned.
- **Out of scope:** the gate, sign-in, wizard and restore screens keep their "Loading…" lines (they are not data pages in the shell); evidence and policy link pickers stay draft-then-Save; CUI files keeps its checklist; deletes, uploads and exports wait for the server (Key decision Q7); Back/Forward animation and page morphs are sprint `morph`.

**View transitions** (T1, `shell/page-transition.css`; P1, `look/list-motion.css`):

| Class or name | Where | What moves | Time |
|---|---|---|---|
| `rp-page` | the shell's outlet | page cross-fade, new rises 4 px (as today) | `--rp-dur-page` |
| `rp-tab` | SSP panels; the Assessment requirement list | content cross-fades as one | `--rp-dur-page` |
| name `rp-ssp-tab`, `rp-family` | the selected SSP tab's underline; the selected family's marker | shared element glides between positions | `--rp-dur-page` |
| `rp-row-in` / `rp-row-out` | an added / removed list row | in: fades and rises 4 px; out: fades | `--rp-dur-base` |
| `rp-list` | a list's box | its size eases, so a removed row's gap closes | `--rp-dur-base` |
| `rp-swap-in` / `rp-swap-out` | a filtered list | the whole list cross-fades as one | `--rp-dur-page` |

- **The page boundary** is `rp-page` only on the commit that changes the path; every other commit (a search change, a list change, a save) gives it `none`, so the page never fades because a row was added. Back/Forward stay as today.
- **Reduced motion:** `@media (prefers-reduced-motion: reduce)` sets `animation: none` on every `::view-transition-group(*)`, `::view-transition-image-pair(*)`, `::view-transition-old(*)` and `::view-transition-new(*)` (in `shell/page-transition.css`, loaded by the shell on every page), on top of the 0 ms tokens.

**Placeholders** (P1, `look/Placeholder.tsx`):
```ts
export const PLACEHOLDER_DELAY_MS = 200;
export function Placeholder(props: { label: string; rows?: number }): JSX.Element;
```
- The wrapper has `aria-busy="true"` and, from the first render, a visually hidden `<p role="status">{label}</p>`. Pages pass today's loading words as `label` ("Loading the roles…"), so the words tests and `e2e/look.spec.ts` look for still exist.
- At 200 ms, `rows` grey row outlines appear (default 3, clamped 1–8, `aria-hidden`): empty boxes with a 1.5 px Graphite rule, `--rp-control-min` tall, widths 100 / 70 / 85 % repeating. No fill gradient and no animation, under any motion setting.
- **Edges:** data before 200 ms → no outline is ever drawn, and the timer is cleared on unmount. A load error replaces the placeholder with today's error and Retry. A retry shows the placeholder again, timed from the retry.

**Lists** (P1, `look/ListMotion.tsx`, CSS in `look/list-motion.css`, imported by it):
```tsx
export function MotionList(props: { children: ReactNode }): JSX.Element;  // <ViewTransition update="rp-list" default="none">
export function MotionRow(props: { children: ReactNode }): JSX.Element;   // <ViewTransition enter="rp-row-in" exit="rp-row-out" default="none">
export function FilteredList(props: { filterKey: string; children: ReactNode }): JSX.Element; // keyed <ViewTransition enter="rp-swap-in" exit="rp-swap-out" default="none">
```
- A row animates only when it is added or removed inside a transition. A list's first render (data arriving by plain `setState`) animates nothing. Rows that stay get no name of their own (the plan: naming 110 rows is unmeasured).
- A filter change re-keys `FilteredList`, so the whole list swaps as one and no row enters on its own.

**Confirm box** (D1, `look/ConfirmDialog.tsx`):
```ts
interface ConfirmDialogProps {
  open: boolean; title: string; children?: ReactNode;
  confirmLabel: string; cancelLabel?: string;   // default "Cancel"
  pending?: boolean; onConfirm: () => void; onCancel: () => void;
}
```
- `open` true → `showModal()` on a native `<dialog>` rendered in place (no portal). Focus goes to Cancel. Esc and Cancel call `onCancel`. A backdrop click does nothing.
- `pending` disables both buttons and makes Esc do nothing.
- Closing returns focus to the element that had it before opening. If that element left the document, focus stays where the browser puts it, and nothing throws.
- **Motion:** the box and its `::backdrop` (`--rp-scrim`) fade, and the box rises 4 px, on `--rp-dur-base` through `@starting-style`; reduced motion → instant.
- `RemoveButton` (SSP kit) opens it as "Remove <name>?", with "Confirm remove" and "Cancel". The box closes when `onConfirm` settles, on success or failure; the caller still shows a failure. No `window.confirm` or bare `confirm(` call exists in `apps/web/src`.

**Messages** (M1, `look/messages.ts`, `look/InlineMessage.tsx`, `shell/RecentMessages.tsx`):
```ts
export type MessageTone = 'done' | 'problem';
export interface Message { id: string; tone: MessageTone; text: string; where: string; at: Date; count: number }
export const RECENT_LIMIT = 20;
export function say(m: { tone: MessageTone; text: string; where: string }): void;
export function clearMessages(): void;
export function useRecentMessages(): readonly Message[];               // newest first
export function useInlineMessage(where: string): {
  message: { tone: MessageTone; text: string } | null;
  show(tone: MessageTone, text: string): void;                          // sets inline and says to Recent
  clear(): void;                                                        // inline only
};
export function InlineMessage(props: { message: { tone: MessageTone; text: string } | null }): JSX.Element;
```
- **Inline:** always renders an `aria-live="polite"` region, even while empty, so the first message is announced. A `problem` uses the error Alert look; `done` uses an Ink mono line. It stays until the next `show` or `clear`, with no timer.
- **Recent:** a module store, held in memory only (a reload empties it). Newest first, at most 20, the oldest dropped. A message equal in tone, text and where to the newest adds 1 to its `count` and takes the new time.
- **The Recent area** sits under the masthead, inside it, and shows only with 1 or more messages: a "RECENT" label, the newest message with its time (HH:MM, local) and where, "Show all (N)" (a native `<details>`) and "Clear". It has no live region (the inline message already spoke). It empties when the signed-in user changes or signs out.
- Callers pass plain words only, never a secret, a token or a file's bytes.

**Instant saves** (M1, `look/instant.ts`, `look/SaveMark.tsx`):
```ts
export type SaveState = 'idle' | 'saving' | 'saved' | 'failed';
export const UNDONE_TEXT = "Couldn't save, so your change was undone. Try again.";
export function useInstantSave<T>(confirmed: T, send: (next: T) => Promise<T>, where: string):
  { value: T; state: SaveState; problem: string | null; change(next: T): void };
export function SaveMark(props: { state: SaveState; problem: string | null }): JSX.Element; // aria-live polite
```
- `change` shows the value at once from plain state, and sends outside any transition, so no navigation waits on a save (wave 2 fix; it replaced `useOptimistic` inside `startTransition`, which held every router transition until the save answered).
- **One request at a time** per control (the queue is keyed by `where`, so a control that leaves and comes back while its save is out picks it up). A change while one is in flight replaces any queued change and is sent after it: the latest wins.
- **Success** → `confirmed` becomes the server's answer; `SaveMark` shows "Saved ✓" until the next change. While saving it shows nothing.
- **Failure** → the value returns to the last confirmed value. `problem` = `UNDONE_TEXT`, then the api's plain message when there is one, shown by `SaveMark` and said to Recent as a `problem` with `where`.
- **Edges:** a failure that lands after the page was left still reaches Recent, with no state update on the unmounted page. A 423 (locked session) or a network error is a failure like any other.

**Tiles and the stamp** (G1):
- `GaugeTile` takes optional `children`, rendered inside the tile under its line. The tile's accessible name stays plug + line.
- On Status, a check's `warning` shows in Red on the Sheet inside its own tile, and "Check all files now" (admins, with its "Checking…" and counts) sits inside the stored-files tile. Nothing else on the page moves.
- `InspectionStamp` is the one stamp. `{ verdict, detail }` (the dashboard) keeps its look and its label "Inspector's stamp: <WORD>". `{ scan }`, one of `'clean' | 'not_checked' | 'threat' | 'blocked'`, gives `SCAN_STAMPS[scan]` at the inline size: Ink for clean, dashed Graphite for not checked, Red for threat and blocked, labelled "Stamp: <word>". `ScanStamp` is removed, and its callers use `InspectionStamp`.

## Per-slice detail

### T1: Tabs and filters glide; the page fades only on a path change; reduced motion stops every view transition
- **Scope:** the **View transitions** rows owned by T1, the page-boundary rule and the reduced-motion rule. The SSP tabs: the panels in a `rp-tab` `ViewTransition`, and the selected tab's underline as the shared name `rp-ssp-tab`, with clicks and arrow keys changing the tab inside a transition (the tab history rules of `decisions.md` 2026-11-25 stay). The Assessment family list: choosing a family changes the requirement list inside a transition, keyed by family with `rp-tab`; the selected family's marker carries `rp-family`. No other page.
- **Files owned:** `apps/web/src/shell/Shell.tsx`, `apps/web/src/shell/page-transition.css`, `apps/web/src/shell/page-transition.test.tsx`, `apps/web/src/pages/ssp/SspPage.tsx`, `apps/web/src/pages/ssp/ssp.module.css`, `apps/web/src/pages/ssp/tab-motion.test.tsx` (new), `apps/web/src/pages/ssp/tabs.test.tsx`, `apps/web/src/pages/ssp/ssp.test.tsx`, `apps/web/src/pages/assessment/FamilyList.tsx`, `apps/web/src/pages/assessment/RequirementList.tsx`, `apps/web/src/pages/assessment/assessment.module.css`, `apps/web/src/pages/assessment/filter-motion.test.tsx` (new), `apps/web/src/pages/assessment/browse.test.tsx` (expectations only)
- **Success criteria:**
  - `[test]` the page boundary is `rp-page` only on the render that changes the path; a search-only change, and a later update inside a transition on the same page, give `none` — apps/web/src/shell/page-transition.test.tsx › the page fades only when the path changes
  - `[test]` under reduced motion every `::view-transition-group/image-pair/old/new(*)` animation is `none`, and the file writes no literal time — apps/web/src/shell/page-transition.test.tsx › reduced motion stops every view transition
  - `[test]` a tab click and an arrow key each change the tab inside a transition; the panels sit in one `rp-tab` boundary; exactly one element carries `rp-ssp-tab`, under the selected tab — apps/web/src/pages/ssp/tab-motion.test.tsx › the tab underline glides and the content cross-fades
  - `[test]` a draft typed in one tab survives a switch away and back, and clicking the selected tab starts no transition — apps/web/src/pages/ssp/tab-motion.test.tsx › tab motion keeps drafts and ignores the selected tab
  - `[test]` choosing a family changes the list inside a transition, keyed by family, with `rp-tab`; one marker carries `rp-family`; no requirement row has a name of its own — apps/web/src/pages/assessment/filter-motion.test.tsx › the family filter cross-fades the list as one
  - `[manual]` at 1280 px and 375 px, the SSP underline glides and the content cross-fades in about 0.22 s, a family change cross-fades the list, and with OS animations off nothing moves — the production-path start on a scratch database
- **Depends on:** —
- **One-way door:** none
- **Model:** top

### P1: Placeholders and list motion in the look
- **Scope:** **Placeholders** and **Lists** as contracted, with their CSS. It adopts them on no page.
- **Files owned:** `apps/web/src/look/Placeholder.tsx` (new), `apps/web/src/look/Placeholder.module.css` (new), `apps/web/src/look/placeholder.test.tsx` (new), `apps/web/src/look/ListMotion.tsx` (new), `apps/web/src/look/list-motion.css` (new), `apps/web/src/look/list-motion.test.tsx` (new)
- **Success criteria:**
  - `[test]` before 200 ms only the status line with the label shows, in an `aria-busy` wrapper; at 200 ms three `aria-hidden` outlines appear — apps/web/src/look/placeholder.test.tsx › outlines only after 0.2 s
  - `[test]` unmounting at 199 ms draws nothing and leaves no timer; `rows` 0 gives 1 and 12 gives 8; a remount times from zero again — apps/web/src/look/placeholder.test.tsx › placeholder edges
  - `[test]` the outlines are a Graphite rule from tokens, with no gradient, no animation and no `infinite` — apps/web/src/look/placeholder.test.tsx › no shimmer
  - `[test]` `MotionRow` gives enter `rp-row-in`, exit `rp-row-out`, default `none`; `MotionList` gives update `rp-list`; `FilteredList` re-keys on `filterKey` with `rp-swap-in`/`rp-swap-out` — apps/web/src/look/list-motion.test.tsx › list motion classes
  - `[test]` `rp-row-in` fades and rises 4 px and `rp-row-out` fades on `--rp-dur-base` with `--rp-ease-*`, `rp-swap-*` on `--rp-dur-page`, and `rp-list`'s group on `--rp-dur-base` — apps/web/src/look/list-motion.test.tsx › list motion uses the tokens
  - `[test]` changing `filterKey` replaces the list under one new boundary, and its rows mount without their own enter — apps/web/src/look/list-motion.test.tsx › a filter change swaps the list as one
- **Depends on:** —
- **One-way door:** none
- **Model:** top

### D1: Confirm box on native `<dialog>`, used by Remove
- **Scope:** the **Confirm box**, the `--rp-scrim` token (`rgb(17 17 17 / 0.35)` in `tokens.css` and its mirror in `tokens.ts`), the test-setup polyfill, and `RemoveButton` moved onto it. The SSP tab tests change only where they query the question.
- **Files owned:** `apps/web/src/look/ConfirmDialog.tsx` (new), `apps/web/src/look/ConfirmDialog.module.css` (new), `apps/web/src/look/confirm-dialog.test.tsx` (new), `apps/web/src/look/tokens.css`, `apps/web/src/look/tokens.ts`, `apps/web/src/look/tokens.test.ts`, `apps/web/src/test-setup.ts`, `apps/web/src/pages/ssp/kit/RemoveButton.tsx`, `apps/web/src/pages/ssp/kit/kit.module.css`, `apps/web/src/pages/ssp/kit/kit.test.tsx`, and (expectations only) `apps/web/src/pages/ssp/tabs/assets.test.tsx`, `apps/web/src/pages/ssp/tabs/document-control.test.tsx`, `apps/web/src/pages/ssp/tabs/environment.test.tsx`, `apps/web/src/pages/ssp/tabs/identification.test.tsx`, `apps/web/src/pages/ssp/tabs/providers.test.tsx`
- **Success criteria:**
  - `[test]` open shows a modal dialog named by its title with focus on Cancel; Cancel and Esc call `onCancel`; closing returns focus to the opener — apps/web/src/look/confirm-dialog.test.tsx › the confirm box opens, cancels and gives focus back
  - `[test]` Confirm calls `onConfirm` once; while pending both buttons are disabled and Esc does nothing; a backdrop click does nothing — apps/web/src/look/confirm-dialog.test.tsx › confirm and pending
  - `[test]` an opener removed from the document before closing doesn't throw — apps/web/src/look/confirm-dialog.test.tsx › focus edges
  - `[test]` the box and backdrop fade, and the box rises 4 px, through `@starting-style` on `--rp-dur-base`; the backdrop uses `--rp-scrim` — apps/web/src/look/confirm-dialog.test.tsx › the box fades and rises on tokens
  - `[test]` `--rp-scrim` is Ink at 35 % in both token files — apps/web/src/look/tokens.test.ts › the scrim is Ink at 35 %
  - `[test]` no `window.confirm` or bare `confirm(` call exists under `apps/web/src` — apps/web/src/look/confirm-dialog.test.tsx › no browser confirm remains
  - `[test]` Remove opens "Remove <name>?"; only Confirm remove calls `onConfirm`; Cancel closes with focus back on Remove; the box closes once `onConfirm` resolves or rejects — apps/web/src/pages/ssp/kit/kit.test.tsx › remove confirm
  - `[manual]` at 1280 px and 375 px, SSP › Assets › Remove: the box fades and rises over a dimmed backdrop, and Tab stays inside it; with OS animations off it appears at once — the production-path start on a scratch database
- **Depends on:** —
- **One-way door:** none
- **Model:** top

### M1: Messages (inline and Recent) and instant saves
- **Scope:** **Messages** and **Instant saves** as contracted, and the Recent area mounted in the masthead. It moves no page onto them (wave 2 does).
- **Files owned:** `apps/web/src/look/messages.ts` (new), `apps/web/src/look/InlineMessage.tsx` (new), `apps/web/src/look/InlineMessage.module.css` (new), `apps/web/src/look/messages.test.tsx` (new), `apps/web/src/look/instant.ts` (new), `apps/web/src/look/SaveMark.tsx` (new), `apps/web/src/look/SaveMark.module.css` (new), `apps/web/src/look/instant.test.tsx` (new), `apps/web/src/shell/RecentMessages.tsx` (new), `apps/web/src/shell/RecentMessages.module.css` (new), `apps/web/src/shell/recent-messages.test.tsx` (new), `apps/web/src/shell/Masthead.tsx`, `apps/web/src/shell/Masthead.module.css`, `apps/web/src/shell/Shell.test.tsx` (expectations only)
- **Success criteria:**
  - `[test]` `say` adds newest first; a repeat of the newest counts up instead; the 21st drops the oldest; `clearMessages` empties — apps/web/src/look/messages.test.tsx › the Recent list
  - `[test]` `show` sets the inline message and adds it to Recent; it is still there after 10 min of fake time; the next `show` replaces it; `clear` removes it inline only — apps/web/src/look/messages.test.tsx › inline messages stay until the next action
  - `[test]` `InlineMessage` keeps an empty polite live region; a problem uses the error look — apps/web/src/look/messages.test.tsx › the inline message look
  - `[test]` the area is absent with no messages; with some it shows the newest with time and where, "Show all (N)" lists them all, and Clear empties it; it holds no live region — apps/web/src/shell/recent-messages.test.tsx › the Recent area
  - `[test]` signing out, or another user signing in, empties Recent — apps/web/src/shell/recent-messages.test.tsx › Recent is cleared when the user changes
  - `[test]` a change shows before the answer; success shows "Saved ✓" until the next change; failure restores the confirmed value, and `problem` holds `UNDONE_TEXT` and the api's message, also in Recent — apps/web/src/look/instant.test.tsx › an instant change saves, or is undone with plain words
  - `[test]` with one save in flight, two more changes send only the last, after the first answers; the shown value is the last; its failure returns to the last confirmed — apps/web/src/look/instant.test.tsx › changes are sent one at a time, the latest wins
  - `[test]` a failure that lands after unmount reaches Recent, with no React warning — apps/web/src/look/instant.test.tsx › a failure after leaving the page still says so
  - `[test]` `UNDONE_TEXT`, "Saved ✓" and the Recent area's words hold no banned word — apps/web/src/look/messages.test.tsx › the words are plain
- **Depends on:** —
- **One-way door:** none
- **Model:** top

### G1: GaugeTile slot (Status warnings and "Check all files now" in their tiles) and one stamp
- **Scope:** the two queue carry-ins (scan W2 and W1), as in **Tiles and the stamp**. The tracker's look and words don't change. It adds no api change and no colour.
- **Files owned:** `apps/web/src/look/GaugeTile.tsx`, `apps/web/src/look/GaugeTile.module.css`, `apps/web/src/look/gauge.test.tsx`, `apps/web/src/look/InspectionStamp.tsx`, `apps/web/src/look/InspectionStamp.module.css`, `apps/web/src/look/inspection.test.tsx`, `apps/web/src/look/UploadTracker.tsx`, `apps/web/src/look/UploadTracker.module.css`, `apps/web/src/look/upload-tracker.test.tsx`, `apps/web/src/look/index.ts`, `apps/web/src/look/Specimen.tsx`, `apps/web/src/look/motion-controls.test.ts`, `apps/web/src/look/contrast.test.ts` (expectations only), `apps/web/src/pages/evidence/EvidenceItem.tsx`, `apps/web/src/pages/policies/PolicyItem.tsx`, `apps/web/src/pages/evidence/virus-check.test.tsx`, `apps/web/src/pages/policies/virus-check.test.tsx`, `apps/web/src/pages/status/StatusPage.tsx`, `apps/web/src/pages/status/status.module.css`, `apps/web/src/pages/status/file-check.test.tsx`, `apps/web/src/pages/status/status.test.tsx`, `e2e/look.spec.ts` (only if it pins the old warning list)
- **Success criteria:**
  - `[test]` children render inside the tile under the line; the tile's name stays plug + line; no children renders as before — apps/web/src/look/gauge.test.tsx › a tile holds an optional slot
  - `[test]` a warning shows inside its own tile, and a null one shows nothing — apps/web/src/pages/status/file-check.test.tsx › a tile shows its warning
  - `[test]` "Check all files now" sits inside the stored-files tile for admins only; it posts once, shows Checking…, then the counts; a failed post shows plain words — apps/web/src/pages/status/file-check.test.tsx › check all files now
  - `[test]` the warning's Red on Sheet pair is at least 4.5:1 — apps/web/src/look/contrast.test.ts › the gauge panel keeps body-text contrast everywhere
  - `[test]` the verdict form keeps HOLD/ACCEPT, the detail, Red and its label; the scan form gives each `SCAN_STAMPS` word with its tone, dashed for not checked, labelled "Stamp: <word>" — apps/web/src/look/inspection.test.tsx › one stamp for verdicts and scans
  - `[test]` no `ScanStamp` remains; the tracker's stamps are unchanged to a reader — apps/web/src/look/upload-tracker.test.tsx › refusals and not checked
  - `[test]` the stamp still cross-fades its colours on `--rp-dur-base` — apps/web/src/look/motion-controls.test.ts › a changed status cross-fades its colour
  - `[manual]` at 1280 px and 375 px, the Status warning and the button sit inside their tiles with the grid aligned; the dashboard stamp and the evidence version marks look as before — the installed-mode recipe as an admin
- **Depends on:** —
- **One-way door:** none
- **Model:** top

### I1: Assessment: instant check-off and level, with rollback
- **Scope:**
  - **Instant:** an objective's status and a requirement's implementation level follow the **Instant saves** rules: per objective or requirement, one request at a time each, and the latest wins. The score moves at once, "Saved ✓" sits by that control, and a failure undoes the change with `UNDONE_TEXT` and the reason by that control and in Recent (where "Assessment · <id>").
  - **Text fields and owner** still wait for the server, and their failure becomes an inline message by the detail.
  - **What-if** sends nothing, as today.
  - **Loading:** the page waits with `Placeholder` ("Loading assessment…", 6 rows).
- **Files owned:** `apps/web/src/pages/assessment/AssessmentPage.tsx`, `apps/web/src/pages/assessment/useAssessment.ts`, `apps/web/src/pages/assessment/RequirementDetail.tsx`, `apps/web/src/pages/assessment/ObjectiveRow.tsx`, `apps/web/src/pages/assessment/assessment.module.css`, `apps/web/src/pages/assessment/responsive.test.tsx` (new), `apps/web/src/pages/assessment/editing.test.tsx`, `apps/web/src/pages/assessment/fields.test.tsx`, `apps/web/src/pages/assessment/whatif.test.tsx`, `apps/web/src/pages/assessment/browse.test.tsx`, `apps/web/src/pages/assessment/ai-draft-line.test.tsx`, `apps/web/src/score/ScorePanel.tsx`, `apps/web/src/score/ScorePanel.module.css`, `apps/web/src/score/ScorePanel.test.tsx`
- **Success criteria:**
  - `[test]` ticking an objective Met moves the SPRS score before the PUT answers, then "Saved ✓" shows by it — apps/web/src/pages/assessment/responsive.test.tsx › the score moves at once
  - `[test]` a failed PUT restores the tick and the score and shows `UNDONE_TEXT` with the reason by that objective and in Recent — apps/web/src/pages/assessment/responsive.test.tsx › a failed save undoes the tick in plain words
  - `[test]` a level change moves the score at once and a failure restores both — apps/web/src/pages/assessment/responsive.test.tsx › the level changes at once and rolls back
  - `[test]` three quick clicks on one objective send two PUTs in order with the last value shown; another objective's click is sent at once — apps/web/src/pages/assessment/responsive.test.tsx › quick changes
  - `[test]` a 423 answer undoes the tick and says so — apps/web/src/pages/assessment/responsive.test.tsx › a locked session undoes the change
  - `[test]` in what-if, ticks send nothing and show no Saved mark — apps/web/src/pages/assessment/responsive.test.tsx › what-if sends nothing
  - `[test]` loading is `aria-busy` with "Loading assessment…" at once and outlines only after 0.2 s; an error still offers Retry — apps/web/src/pages/assessment/responsive.test.tsx › the assessment waits with a placeholder
  - `[manual]` at 1280 px and 375 px, a tick moves the score at once and "Saved ✓" follows; with the network offline in devtools the tick is undone with plain words, and the words are in Recent; with OS animations off nothing moves — the production-path start on a scratch database
- **Depends on:** T1, P1, M1
- **One-way door:** none
- **Model:** top

### E1: Evidence and Policies: placeholders, rows, messages
- **Scope:**
  - **Loading:** both pages wait with `Placeholder`, labelled with today's words.
  - **Rows:** a created item and an uploaded version enter through `MotionRow` in a `MotionList`, set inside a transition.
  - **Messages:** the forms' and link pickers' failure and "Saved." lines become `useInlineMessage`, so they also reach Recent.
  - The upload tracker is unchanged. The link pickers stay draft-then-Save.
- **Files owned:** `apps/web/src/pages/evidence/EvidencePage.tsx`, `apps/web/src/pages/evidence/EvidenceItem.tsx`, `apps/web/src/pages/evidence/EvidenceForm.tsx`, `apps/web/src/pages/evidence/ObjectiveLinks.tsx`, `apps/web/src/pages/evidence/useEvidence.ts`, `apps/web/src/pages/evidence/evidence.module.css`, `apps/web/src/pages/evidence/responsive.test.tsx` (new), `apps/web/src/pages/evidence/list.test.tsx`, `apps/web/src/pages/evidence/upload.test.tsx`, `apps/web/src/pages/evidence/cui-upload.test.tsx`, `apps/web/src/pages/evidence/links.test.tsx`, `apps/web/src/pages/evidence/virus-check.test.tsx`, `apps/web/src/pages/policies/PoliciesPage.tsx`, `apps/web/src/pages/policies/PolicyItem.tsx`, `apps/web/src/pages/policies/PolicyForm.tsx`, `apps/web/src/pages/policies/RequirementLinks.tsx`, `apps/web/src/pages/policies/usePolicies.ts`, `apps/web/src/pages/policies/policies.module.css`, `apps/web/src/pages/policies/responsive.test.tsx` (new), `apps/web/src/pages/policies/list.test.tsx`, `apps/web/src/pages/policies/links.test.tsx`, `apps/web/src/pages/policies/virus-check.test.tsx`
- **Success criteria:**
  - `[test]` Evidence waits `aria-busy` with its words at once and outlines after 0.2 s; an error still offers Retry — apps/web/src/pages/evidence/responsive.test.tsx › evidence waits with a placeholder
  - `[test]` a created item and a new version enter through `MotionRow` inside a transition; the first load enters nothing — apps/web/src/pages/evidence/responsive.test.tsx › new rows ease in
  - `[test]` a failed create and a failed link save show by their form and in Recent; a saved link set shows "Saved." by it and stays — apps/web/src/pages/evidence/responsive.test.tsx › messages stay by the action and in Recent
  - `[test]` Policies waits with a placeholder, a new policy enters through `MotionRow`, and a failed create shows by the form and in Recent — apps/web/src/pages/policies/responsive.test.tsx › policies wait, ease in and say so
  - `[manual]` at 1280 px and 375 px, a slow load (devtools throttling) shows outlines, a new item fades and rises in, and a failure stays by its button and in Recent — the production-path start on a scratch database
- **Depends on:** T1, P1, M1, G1
- **One-way door:** none
- **Model:** sonnet

### S1: SSP workspace: placeholders, rows, matrix filter, removals said
- **Scope:**
  - **Loading:** every section's loading line becomes `Placeholder` with the same words.
  - **Rows:** `SspTable` rows go through `MotionRow` in a `MotionList`, and `useLoad`'s reload after a write sets its data inside a transition. The AI drafts tab's rows leave through `MotionRow` on accept and discard.
  - **Filter:** the responsibility matrix's family filter swaps through `FilteredList`.
  - **Messages:** a finished remove says "Removed <name>." by its table and in Recent; a failed remove says why in both.
  - SspPage and the tab motion are T1's and are not touched here.
- **Files owned:** `apps/web/src/pages/ssp/kit/RemoveButton.tsx`, `apps/web/src/pages/ssp/kit/Section.tsx`, `apps/web/src/pages/ssp/kit/SspTable.tsx`, `apps/web/src/pages/ssp/kit/useLoad.ts`, `apps/web/src/pages/ssp/kit/index.ts`, `apps/web/src/pages/ssp/kit/kit.module.css`, `apps/web/src/pages/ssp/kit/kit.test.tsx`, `apps/web/src/pages/ssp/kit/testing.tsx`, `apps/web/src/pages/ssp/tabs/AssetsTab.tsx`, `apps/web/src/pages/ssp/tabs/DiagramsSection.tsx`, `apps/web/src/pages/ssp/tabs/DocumentControlTab.tsx`, `apps/web/src/pages/ssp/tabs/EnvironmentTab.tsx`, `apps/web/src/pages/ssp/tabs/ExportTab.tsx`, `apps/web/src/pages/ssp/tabs/IdentificationTab.tsx`, `apps/web/src/pages/ssp/tabs/MatrixSection.tsx`, `apps/web/src/pages/ssp/tabs/ProvidersTab.tsx`, `apps/web/src/pages/ssp/tabs/RolesSection.tsx`, `apps/web/src/pages/ssp/tabs/AiDraftsTab.tsx`, the tabs' `*.module.css` as needed, `apps/web/src/pages/ssp/responsive.test.tsx` (new), `apps/web/src/pages/ssp/ssp.test.tsx`, `apps/web/src/pages/ssp/tabs.test.tsx`, `apps/web/src/pages/ssp/tabs/assets.test.tsx`, `apps/web/src/pages/ssp/tabs/document-control.test.tsx`, `apps/web/src/pages/ssp/tabs/environment.test.tsx`, `apps/web/src/pages/ssp/tabs/identification.test.tsx`, `apps/web/src/pages/ssp/tabs/providers.test.tsx`, `apps/web/src/pages/ssp/tabs/lint.test.tsx`, `apps/web/src/pages/ssp/tabs/ai-drafts.test.tsx`
- **Success criteria:**
  - `[test]` each section waits `aria-busy` with its own loading words at once and outlines after 0.2 s — apps/web/src/pages/ssp/responsive.test.tsx › SSP sections wait with placeholders
  - `[test]` table rows render through `MotionRow` in a `MotionList`; an added asset enters inside a transition after its reload; the first load enters nothing — apps/web/src/pages/ssp/responsive.test.tsx › rows ease in and out
  - `[test]` changing the matrix's family re-keys one `FilteredList`, and the count still covers the whole matrix — apps/web/src/pages/ssp/responsive.test.tsx › the matrix filter cross-fades as one
  - `[test]` a confirmed remove says "Removed <name>." by its table and in Recent; a failed one says why in both, and the row stays — apps/web/src/pages/ssp/responsive.test.tsx › removals are said by the table and in Recent
  - `[test]` accepting or discarding an AI draft takes its row out through `MotionRow` — apps/web/src/pages/ssp/responsive.test.tsx › AI drafts leave the list
  - `[manual]` at 1280 px and 375 px (tables as cards), a new role fades in, a removed asset fades and its gap closes, the matrix filter cross-fades, and with OS animations off nothing moves — the production-path start on a scratch database
- **Depends on:** T1, P1, D1, M1
- **One-way door:** none
- **Model:** sonnet

### U1: Settings and the Virus check page: switches, placeholders, lists
- **Scope:**
  - **Switches:** "Refuse files no antivirus can check" and AI drafts' Turn on / Turn off follow **Instant saves**. An AI `ai_setting_changed` answer still re-reads the setting after the undo.
  - **Waits for the server:** CUI files keeps its checklist; the quiet hours, the model, the notice and the assessment settings save as forms.
  - **Loading:** every panel and `/settings/virus-check` wait with `Placeholder`.
  - **Rows:** a new user's row enters through `MotionRow`, as do Load more rows in the Audit log; the Audit log's entity filter swaps through `FilteredList`.
  - **Messages:** panel save failures and "Mark reviewed" failures use `useInlineMessage`.
- **Files owned:** `apps/web/src/pages/settings/VirusCheckPanel.tsx`, `apps/web/src/pages/settings/VirusCheckPanel.module.css`, `apps/web/src/pages/settings/AiDraftsPanel.tsx`, `apps/web/src/pages/settings/AiDraftsPanel.module.css`, `apps/web/src/pages/settings/CuiFilesPanel.tsx`, `apps/web/src/pages/settings/UsersPanel.tsx`, `apps/web/src/pages/settings/AuditLog.tsx`, `apps/web/src/pages/settings/AssessmentSettings.tsx`, `apps/web/src/pages/settings/SignInNoticeSettings.tsx`, `apps/web/src/pages/settings/settings.module.css`, `apps/web/src/pages/settings/responsive.test.tsx` (new), `apps/web/src/pages/settings/AuditLog.test.tsx`, `apps/web/src/pages/settings/UsersPanel.test.tsx`, `apps/web/src/pages/settings/ai-drafts.test.tsx`, `apps/web/src/pages/settings/cui-files.test.tsx`, `apps/web/src/pages/settings/AssessmentSettings.test.tsx`, `apps/web/src/pages/settings/sign-in-notice-settings.test.tsx`, `apps/web/src/pages/virus-check/VirusCheckPage.tsx`, `apps/web/src/pages/virus-check/VirusCheckPage.module.css`, `apps/web/src/pages/virus-check/virus-check.test.tsx`
- **Success criteria:**
  - `[test]` the refuse switch moves at once and "Saved ✓" follows; a failed PUT undoes it with `UNDONE_TEXT` and the reason by it and in Recent — apps/web/src/pages/settings/responsive.test.tsx › switches move at once and undo on failure
  - `[test]` Turn on flips at once; a 409 `ai_model_missing` undoes it and says why; `ai_setting_changed` undoes it and re-reads the setting — apps/web/src/pages/settings/responsive.test.tsx › AI drafts turn on at once and undo on refusal
  - `[test]` CUI files still turns on only after its checklist and the server's answer — apps/web/src/pages/settings/responsive.test.tsx › CUI files still waits for the checklist
  - `[test]` each panel and the Virus check page wait `aria-busy` with their words, with outlines after 0.2 s — apps/web/src/pages/settings/responsive.test.tsx › settings wait with placeholders
  - `[test]` a new user enters through `MotionRow`; the entity filter re-keys one `FilteredList`; Load more rows enter through `MotionRow` — apps/web/src/pages/settings/responsive.test.tsx › settings lists
  - `[test]` a failed Mark reviewed shows by its row and in Recent, and the row stays unreviewed — apps/web/src/pages/settings/responsive.test.tsx › reviewing says so in Recent
  - `[manual]` at 1280 px and 375 px, the switches move at once, a failure (offline) undoes them with words in place and in Recent, and the audit filter cross-fades — the installed-mode recipe as an admin
- **Depends on:** T1, P1, M1
- **One-way door:** none
- **Model:** sonnet

### O1: Dashboard, POA&M, Status, Backups: placeholders, rows, messages
- **Scope:**
  - **Loading:** the Dashboard, POA&M, Status, Backups and the yearly check (`/backups/check`) wait with `Placeholder`, labelled with today's words.
  - **Rows:** a new POA&M item enters the open list; closing an item leaves the open list and enters the closed one, inside a transition.
  - **Messages:** POA&M form and closeout failures, and "Back up now" results, use `useInlineMessage`.
  - G1's tiles are kept as built.
- **Files owned:** `apps/web/src/pages/dashboard/DashboardPage.tsx`, `apps/web/src/pages/dashboard/dashboard.module.css`, `apps/web/src/pages/dashboard/dashboard.test.tsx`, `apps/web/src/pages/poam/PoamPage.tsx`, `apps/web/src/pages/poam/PoamItem.tsx`, `apps/web/src/pages/poam/PoamForm.tsx`, `apps/web/src/pages/poam/CloseoutForm.tsx`, `apps/web/src/pages/poam/usePoam.ts`, `apps/web/src/pages/poam/poam.module.css`, `apps/web/src/pages/poam/responsive.test.tsx` (new), `apps/web/src/pages/poam/list.test.tsx`, `apps/web/src/pages/poam/form.test.tsx`, `apps/web/src/pages/poam/closeout.test.tsx`, `apps/web/src/pages/status/StatusPage.tsx`, `apps/web/src/pages/status/status.module.css`, `apps/web/src/pages/status/status.test.tsx`, `apps/web/src/pages/status/file-check.test.tsx`, `apps/web/src/pages/status/responsive.test.tsx` (new), `apps/web/src/pages/backups/BackupsPage.tsx`, `apps/web/src/pages/backups/CheckPage.tsx`, `apps/web/src/pages/backups/backups.module.css`, `apps/web/src/pages/backups/backups.test.tsx`, `apps/web/src/pages/backups/responsive.test.tsx` (new)
- **Success criteria:**
  - `[test]` the Dashboard waits `aria-busy` with its words at once and outlines after 0.2 s; an error still offers Retry — apps/web/src/pages/dashboard/dashboard.test.tsx › loading and error
  - `[test]` POA&M waits with a placeholder; a new item enters the open list, and a closed item leaves it and enters the closed list, inside transitions — apps/web/src/pages/poam/responsive.test.tsx › items ease in and out
  - `[test]` a failed POA&M save and a failed closeout show by their form and in Recent — apps/web/src/pages/poam/responsive.test.tsx › POA&M says so by the form and in Recent
  - `[test]` Status waits with a placeholder, and a failed first load still shows its words and Retry — apps/web/src/pages/status/responsive.test.tsx › Status waits with a placeholder
  - `[test]` Backups and the check wait with placeholders; "Back up now" done or failed shows by the button and in Recent — apps/web/src/pages/backups/responsive.test.tsx › backups wait and say so
  - `[manual]` at 1280 px and 375 px, slow loads show outlines, a new POA&M item fades in, and with OS animations off nothing moves — the production-path start on a scratch database, and the installed-mode recipe for Status and Backups
- **Depends on:** T1, P1, M1, G1
- **One-way door:** none
- **Model:** sonnet

### X1: Docs: user guide, feature details, the brief's motion line
- **Scope:**
  - **`USER-GUIDE.md`:** a short part, "When you change something": the grey outlines while a page loads; "Saved ✓"; a change undone with plain words; the Recent area and Clear; confirm boxes; and Windows' Animation effects off meaning nothing moves.
  - **Queue check (scan X1):** the guide's virus check wording matches the switch label "Refuse files no antivirus can check" and "Checking…", now inside the stored-files tile.
  - **Feature details:** `objective-status-and-live-score.md`, `ssp-workspace.md`, `status-page.md`, `virus-check.md`, `evidence.md`, `policies.md` and `poam.md`.
  - **The brief:** `pod-docs/codebase-structure.md`'s Motion line names the new look modules and the page-boundary rule.
  - The test reads only `USER-GUIDE.md` and the web source, never `pod-docs/`, so the public-snapshot guard is untouched.
- **Files owned:** `USER-GUIDE.md`, `pod-docs/feature-details/objective-status-and-live-score.md`, `pod-docs/feature-details/ssp-workspace.md`, `pod-docs/feature-details/status-page.md`, `pod-docs/feature-details/virus-check.md`, `pod-docs/feature-details/evidence.md`, `pod-docs/feature-details/policies.md`, `pod-docs/feature-details/poam.md`, `pod-docs/codebase-structure.md`, `tests/repo/docs-responsive.test.ts` (new)
- **Success criteria:**
  - `[test]` the guide's part quotes "Saved ✓", `UNDONE_TEXT` and "Recent" exactly as the web source spells them — tests/repo/docs-responsive.test.ts › the guide says what the screens say
  - `[test]` the guide names the switch label "Refuse files no antivirus can check" and "Check all files now" as the screens spell them — tests/repo/docs-responsive.test.ts › the virus check words match the screens
  - `[test]` the new part, outside "Details for your IT helper", holds no banned word — tests/repo/docs-responsive.test.ts › the new part is in plain words
- **Depends on:** I1, E1, S1, U1, O1
- **One-way door:** none
- **Model:** sonnet
