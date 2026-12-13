# Research: Making Rampart's web UI more interactive (how people build it)

_Generated: 2026-12-12 · Depth: standard · Researchers: 1 · Searches: 6 · Pages read: 8_

**Assumptions:** Focus is `building` only. Rampart's React is 19.3 per the brief. I did not read Rampart's code. I found no source that shows browser versions as of late 2026, only Baseline data from Oct 2025, so "late 2026" support is inferred and flagged.

## What exists
| Name | Link | What it does | Alive? | License | How close to the idea |
|------|------|--------------|--------|---------|-----------------------|
| React `<ViewTransition>` | https://react.dev/reference/react/ViewTransition | Wraps a tree. React calls `startViewTransition` itself when a Transition, Suspense reveal or `useDeferredValue` changes the DOM. Has enter/exit/update/share/default props, `name`, `types`. | Docs examples pin `19.3.0` and `19.3.0-canary` builds. The page states no stability level. | MIT (React); not stated on page | Direct fit for tabs, filters, list rows and Suspense. Rampart already uses it for page fades. |
| `document.startViewTransition` and CSS `view-transition-name`/`-class` | https://developer.mozilla.org/en-US/docs/Web/API/View_Transition_API | Browser API underneath React. | Baseline Newly available since 2025-10-14 | Web standard | Fallback or hand-rolled path. React says not to call it yourself when using `<ViewTransition>`. |
| React `useOptimistic` | https://react.dev/reference/react/useOptimistic | Shows a temporary value while an Action runs. | In React 19 docs | MIT | Direct fit for the SPRS score. |
| CSS `@starting-style` + `transition-behavior: allow-discrete` | https://developer.mozilla.org/en-US/docs/Web/CSS/@starting-style | Entry transitions, and exit transitions for `display` and top-layer elements (dialog, popover). | Baseline 2024 (Newly available), per MDN | Web standard | Direct fit for dialogs and toasts, with no library. |
| Chrome skeleton guide | https://developer.chrome.com/docs/modern-web-guidance/guides/ui-components/skeleton | Skeleton pattern in plain HTML, CSS and JS with ARIA. | Current Chrome guidance | not stated | Direct fit for loading placeholders. |

## Gaps and angles
- React docs do not state browser support or a fallback beyond reduced motion. Rampart must test its own matrix. — [React ViewTransition](https://react.dev/reference/react/ViewTransition)
- React does not disable animations for reduced motion. Rampart's existing token system (durations 0) must cover the `::view-transition-*` pseudo-elements too, or those animations will ignore it. (Inference from the docs line "Always add `@media (prefers-reduced-motion)` rules".) — [React ViewTransition](https://react.dev/reference/react/ViewTransition)
- Back-button (popstate) navigations skip React view-transition animations. Tab changes done through hash or search changes may not animate on Back. — [React ViewTransition](https://react.dev/reference/react/ViewTransition)
- Firefox 144 shipped same-document view transitions without view-transition types. A `types`-based design would not work there. — [web.dev](https://web.dev/blog/same-document-view-transitions-are-now-baseline-newly-available)
- `view-transition-class` is supported in Firefox 144 per web.dev. Earlier search snippets were unclear, but the fetched page confirms it. — [web.dev](https://web.dev/blog/same-document-view-transitions-are-now-baseline-newly-available)
- Many named elements cost performance. WebKit found style resolution grew quadratically with the number of names (4 pseudo-elements per name). It was fixed in May 2024, but related bugs stayed open. A search result also said Chrome renders each named element into its own layer. That Chrome claim comes from a mailing-list snippet I did not fetch, so treat it as unconfirmed. — [WebKit bug 274739](https://bugs.webkit.org/show_bug.cgi?id=274739)
- No evidence found: a benchmark for a 110-row list in any browser.
- Toasts are hard to make accessible. Disappearing messages are the worst WCAG 2.2.1 risk, and many users miss them. — [Roselli](https://adrianroselli.com/2020/01/defining-toast-messages.html)

## Best practices
- Trigger tab and filter transitions with `startTransition`. Plain `setState` does not animate. — [React ViewTransition](https://react.dev/reference/react/ViewTransition)
- Put `<ViewTransition>` before any DOM node in its component, or enter/exit will not fire. — [React ViewTransition](https://react.dev/reference/react/ViewTransition)
- For lists, give each item a stable `key` and make `<ViewTransition>` the direct child of the list. A wrapper `<div>` per item makes the whole list cross-fade instead. — [React ViewTransition](https://react.dev/reference/react/ViewTransition)
- Use `default="none"` and opt in per trigger, so only intended changes animate. Use `update="none"` to exclude a subtree. — [React ViewTransition](https://react.dev/reference/react/ViewTransition)
- Suspense: wrapping `<ViewTransition>` around `<Suspense>` cross-fades fallback to content. Putting one in the fallback and one around the content gives separate exit and enter animations. React waits for data and stylesheets, and up to 500 ms for fonts and images. — [React ViewTransition](https://react.dev/reference/react/ViewTransition)
- Name only elements that need it. Use unique per-item names such as `item-${id}`, because duplicates throw. Group the styling with `view-transition-class`. — [React ViewTransition](https://react.dev/reference/react/ViewTransition), [MDN](https://developer.mozilla.org/en-US/docs/Web/API/View_Transition_API)
- If you call `document.startViewTransition` yourself (outside React), feature-detect it and apply the change directly when it is missing. — [MDN](https://developer.mozilla.org/en-US/docs/Web/API/View_Transition_API) (the MDN fetch labelled this example as illustrative, not from the page)
- Dialogs and popovers: transition `opacity`/`transform`, plus `display` and `overlay` with `allow-discrete`. Put the entry state in `@starting-style`. `::backdrop` needs a standalone `@starting-style` block, not nesting. The element returns to its default state on exit. — [MDN @starting-style](https://developer.mozilla.org/en-US/docs/Web/CSS/@starting-style)
- Skeletons are for content with a known layout, spinners for unknown or short action waits, progress bars for measurable progress. — [Chrome skeleton guide](https://developer.chrome.com/docs/modern-web-guidance/guides/ui-components/skeleton)
- Skeleton accessibility: set `aria-busy="true"` on the container, plus `inert` and `aria-hidden` on placeholders. Keep an empty `role="status"` element outside the container and fill it after it exists. Shimmer only under `prefers-reduced-motion: no-preference`. — [Chrome skeleton guide](https://developer.chrome.com/docs/modern-web-guidance/guides/ui-components/skeleton)
- Show-after-delay: a search summary reported guidance of roughly 100 to 300 ms, with one vendor measuring 300 ms. Chrome's guide gives no recommended delay. I did not fetch those vendor pages, so the exact threshold is `no evidence found` from a primary source; pick it by testing. — search result only
- Few screen readers honor `aria-busy`, so pair it with a live-region message. — search result only (unfetched)
- Optimistic updates: call the setter inside `startTransition` or an Action. Prefer a reducer or relative update over an absolute value, which can go stale. — [React useOptimistic](https://react.dev/reference/react/useOptimistic)
- Rollback is automatic. When the Action throws, the optimistic value drops and the real state shows. Catch the error to show a plain message in state. — [React useOptimistic](https://react.dev/reference/react/useOptimistic)
- Toasts: do not steal focus, do not make them the only place for errors, and avoid auto-dismiss for important messages. Roselli recommends a persistent messages holder or static messages. Pre-render the live region before inserting text. — [Roselli](https://adrianroselli.com/2020/01/defining-toast-messages.html)

## Browser support (as known)
- Same-document view transitions: Baseline Newly available as of 2025-10-14, with Firefox 144, so Chrome, Edge, Safari and Firefox all have them. Types are missing in Firefox's first version. Chrome 111 / Safari 18 version numbers come from a search snippet, not a fetched page. — [web.dev](https://web.dev/blog/same-document-view-transitions-are-now-baseline-newly-available)
- `@starting-style` and `allow-discrete`: Baseline 2024 per MDN. — [MDN](https://developer.mozilla.org/en-US/docs/Web/CSS/@starting-style)
- Late-2026 status: no evidence found beyond the above. Older browsers simply skip the animation, and the UI still works. That is the fallback for all of these, since each is pure enhancement.

## Ideas to consider
- Animate tab and filter changes with `startTransition` and a short update cross-fade, using the existing 120 to 220 ms tokens. Grows from the React docs on Transitions. (own idea on the durations)
- Do not give every one of the 110 rows its own name. Cross-fade the list body as one unit on filter change, and name only a row that is added or removed. Grows from the WebKit scaling bug and the per-row-wrapper caveat. (own idea)
- Show skeleton rows only when a load passes a delay (start around 200 ms and tune). Keep the row-height layout so nothing jumps. Grows from the Chrome skeleton guide. (own idea on the threshold)
- Build dialogs on native `<dialog>` with `@starting-style` and `allow-discrete`, so there is no library. Grows from MDN.
- Make the SPRS score optimistic with `useOptimistic` and a reducer applying a delta. On server error, revert and show an inline message by the requirement. Grows from React `useOptimistic`.
- Use inline status messages or a persistent message area for results, and reserve toasts (if any) for low-stakes confirmations. Grows from Roselli. (own idea on scope)
- Skip Framer Motion. Everything in the brief has a native or React path in the sources. No source I read showed a need for it.

## Questions for the plan
- Does Rampart's React build ship `<ViewTransition>` as stable? — why it matters: React's page pins both `19.3.0` and canary builds and states no stability level — options: confirm in the release notes / test in a production build / fall back to hand-rolled `startViewTransition`
- Should list rows animate individually? — why it matters: per-name cost grows fast (WebKit quadratic restyle bug, now fixed but not benchmarked at 110 rows) — options: animate the list as one unit / name only added and removed rows / measure 110 rows in Safari first
- Toasts or inline messages? — why it matters: auto-dismiss risks WCAG 2.2.1, and errors must not live only in a toast — options: inline only / persistent message area / short toasts for success only
- Skeleton delay value? — why it matters: sources vary (about 100 to 300 ms) and none is a standard — options: 200 ms / 300 ms / tune by measuring real load times
- Must Back-button navigation animate? — why it matters: React skips animations on popstate — options: accept no animation / adopt the Navigation API in the router
- Should Firefox lacking view-transition types matter? — why it matters: type-based styling fails there — options: avoid `types` / use `transitionHelper`

## Suspect pages
- none

## Sources
- React ViewTransition — https://react.dev/reference/react/ViewTransition — fetched 2026-12-12
- React useOptimistic — https://react.dev/reference/react/useOptimistic — fetched 2026-12-12
- MDN View Transition API — https://developer.mozilla.org/en-US/docs/Web/API/View_Transition_API — fetched 2026-12-12
- MDN @starting-style — https://developer.mozilla.org/en-US/docs/Web/CSS/@starting-style — fetched 2026-12-12
- Chrome skeleton loading pattern — https://developer.chrome.com/docs/modern-web-guidance/guides/ui-components/skeleton — fetched 2026-12-12
- Roselli, Defining Toast Messages — https://adrianroselli.com/2020/01/defining-toast-messages.html — 2020-01 — fetched 2026-12-12
- web.dev, Same-document view transitions are Baseline — https://web.dev/blog/same-document-view-transitions-are-now-baseline-newly-available — 2025-10-16 — fetched 2026-12-12
- WebKit bug 274739 — https://bugs.webkit.org/show_bug.cgi?id=274739 — 2024-05 — fetched 2026-12-12
