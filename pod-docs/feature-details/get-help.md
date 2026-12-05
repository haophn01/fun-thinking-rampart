# Get help

## What it is

A "Get help" button in the masthead, and on every sign-in, setup and wizard screen (signed out too). It shows the helper the shop entered in the wizard (name, a phone link, an email link), then the project's public links. With no helper it says "No helper is set up yet. Ask the person who set up Rampart."

## How it works

- **The api:** `GET /api/ops/help` is public and answers `{ helper, links }`, `helper` null when none is set (`apps/api/src/ops/routes.ts`). `links` is `PROJECT_HELP_LINKS`, empty until the public repo exists.
- **The helper** is set by the wizard's first step or `PUT /api/ops/helper` (admin, audited). Stored in `ops_settings` under `helper`. Rules: name 1 to 100 characters, a phone or an email, checked in `apps/api/src/contract/ops.ts`.
- **The button** is `apps/web/src/help/GetHelp.tsx`. A failed fetch says "Couldn't load help just now. Ask the person who set up Rampart."
- **Example:** the admin enters "Sam, 555-0100" in the wizard. Any signed-out visitor presses Get help and sees Sam with a `tel:` link.

## Why it's this way

- No personal contact is hard-coded: forks would copy it, and shops set up by others would show the wrong person (the plan's key decisions).
- Public, not session-guarded, so a locked-out person can still find the helper.

## Watch out

- The helper's name and phone are readable by anyone who can reach the server. Enter only what the shop is happy to show on its sign-in screen.
- `PROJECT_HELP_LINKS` is empty until publishing; the default target is GitHub Discussions.

## History

- 2026-11-30 · plan self-hosted-foundation · sprint installer: the button, the public route and the helper settings (A1, U1) · [report](../reports/self-hosted-foundation.html)
- 2026-12-04 · plan self-hosted-foundation · sprint backup-update: the database-down screen keeps Get help (F1)
