# Plan: ux-motion — page and click transitions

_Generated: 2026-12-11 (autopilot, the human said "your call") · Status: archived (merged as PR #122)_
Merge target: main · Plan branch: ux-motion · Port base: 3300

## Goal
The app feels responsive and calm: a page change fades in instead of snapping, a pressed control answers the press, a changed status eases instead of jumping, and someone who asks their computer for less motion gets none.

## Why
The web app today has no motion at all: no transitions, no animation, no `prefers-reduced-motion` rule. Every navigation and every state change is an instant swap, which reads as abrupt and makes it harder to see what changed.

## Research (2026-12-11)
- **React 19.3 made `<ViewTransition>` stable** (Sept 2026; [React 19.3](https://react.dev/blog/2026/09/09/react-19-3)). The app already runs React `^19.3.1`.
- **React Router 8.5 deprecates its own `viewTransition` prop** in favour of React's component: wrap the layout's `<Outlet>` in a persistent `<ViewTransition>`; navigations then cross-fade. Don't enable both ([React Router: view transitions](https://reactrouter.com/how-to/view-transitions)). Back/forward may not animate (React skips synchronous `popstate` updates); keep React transitions on in the router.
- **Browsers without view transitions** simply swap the page, so nothing breaks.
- **Motion guidance** ([web.dev: animation and motion](https://web.dev/learn/accessibility/motion), [W3C: SC 2.3.3](https://w3.org/WAI/WCAG21/Understanding/animation-from-interactions), [Primer: motion](https://primer.style/accessibility/design-guidance/motion-and-animation)): micro-interactions 100–300 ms, overlays about 200–250 ms, enter ease-out and exit ease-in, nothing over 500 ms, nothing that loops. Put durations in tokens and zero them under `prefers-reduced-motion: reduce`, so every component follows the user's setting. Never carry meaning by motion alone.

## Scope
**In:** motion tokens; the page cross-fade; press, hover and focus feedback on the shared controls in `apps/web/src/look/`; status and alert changes that ease; gauges and bars that fill once when shown; the reduced-motion rule everywhere; tests.
**Out:** new libraries (no Framer Motion or similar: the platform and React cover it); shared-element "morph" transitions between pages; skeleton loaders; any change to colours, fonts, layout or copy (Look C · Inspection stays exactly as it is).

## Parts
| Part | Where | What |
|---|---|---|
| Motion tokens | `apps/web/src/look/tokens.css`, `tokens.ts` | `--rp-dur-instant` 0 ms, `--rp-dur-fast` 120 ms (press, hover), `--rp-dur-base` 200 ms (status, alert, check), `--rp-dur-page` 220 ms (page fade), `--rp-dur-fill` 400 ms (a gauge filling once); `--rp-ease-out` `cubic-bezier(0.2, 0, 0, 1)`, `--rp-ease-in` `cubic-bezier(0.4, 0, 1, 1)`. Under `prefers-reduced-motion: reduce` every duration is 0 ms. |
| Page change | `apps/web/src/shell/` | The shell's `<Outlet>` sits in one persistent `<ViewTransition>`; the content fades out and fades in with a 4 px rise; the header and navigation never move (their own view-transition names). Reduced motion: an instant swap. |
| Click and hover | `look/Button`, `Checkbox`, `RadioGroup`, `ChoiceList`, `Select`, `TextField`, `TextArea`, `FileField` | A pressed button sinks 1 px (`translate`, not scale, so text stays crisp); hover and border colours ease over `--rp-dur-fast`; a check mark draws in over `--rp-dur-base`. Focus rings appear instantly, never animated, so keyboard users see focus at once. |
| Status and alerts | `look/StatusChip`, `Alert`, `InspectionStamp`, `AnswerBlock` | A changed status cross-fades its colour; an alert that appears fades and rises 4 px. |
| Gauges | `look/GaugeTile`, `GraduatedBar`, `gauge.module.css` | The fill grows once from zero when the tile first shows, over `--rp-dur-fill`; later value changes ease over `--rp-dur-base`. |

## Key decisions
- Only a change of path fades the page; a change of search or hash (SSP tabs, Assessment filters) swaps at once, so tab switches never feel slow (the orchestrator's call on the engineer's open point).
- Your call, per the human: the agent chose subtle, short motion that suits a compliance tool (calm, not playful) and adds no library.
- Motion lives only in tokens; a guard test fails any `transition` or `animation` in the web app that uses a literal duration instead of a token.
- Reduced motion means no movement at all (every duration 0 ms); colour and content still change instantly, so no meaning is lost.

## Verification
1. `[test]` the tokens exist with the values above, and the reduced-motion block sets every duration to 0 ms.
2. `[test]` a guard scans `apps/web/src/**/*.css` and fails a `transition`/`animation` with a literal time.
3. `[test]` the shell renders its outlet inside one `<ViewTransition>`, and no `Link`/`NavLink` uses the deprecated `viewTransition` prop.
4. `[test]` the press, hover and check styles reference the tokens; focus styles have no transition.
5. `[manual]` in the browser: a page change fades, a button press sinks, a status change eases; with the OS's reduce-motion setting on, nothing moves.
6. The existing unit, contrast and e2e suites stay green.

## Sprint sequence
One sprint, one wave, two slices: **M1** tokens, guard, page change and shell; **M2** the controls, statuses and gauges (depends on M1's tokens; built in the same branch after M1). The final PR into `main` runs the full CI; the human merges it.
