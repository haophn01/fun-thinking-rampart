# The first-run wizard

## What it is

The first time an admin signs in to an installed Rampart, after the account and two-step sign-in, a short wizard asks four plain questions before the app opens: who helps the shop with its computers, where Rampart should save its backups, a Recovery Sheet to open them, and which other computers will use Rampart. It then leads to the status page. It shows only in installed mode, and only to an admin; everyone else gets the app. Get help, a button held in the bottom right corner of the signed-in app and on every sign-in, setup and wizard screen, shows the helper the admin named.

## How it works

- **The first admin comes first, and from this PC only.** Before the wizard, the Setup page makes the first admin (`POST /api/setup`). On an installed Rampart that works only for a request from the PC Rampart is installed on (`apps/api/src/security/this-computer.ts`): from another computer the api answers 403 `forbidden`, the session carries `setupHere: false`, and the page shows "Make the first admin on the computer Rampart is installed on." with no form. The page's "Restore from a backup" link goes the same way, and its typed place is "Another folder on this computer" (see [backups](backups.md)). Once the first admin exists, anyone signs in from any computer.
- **The steps:** `WIZARD_STEPS` is `WIZARD_STEP_IDS`: `account`, `two-step`, `helper`, `backup-place`, `recovery-sheet`, `trust` (`apps/api/src/contract/ops.ts`). `account` and `two-step` are always done for a full admin session, so the screens are the last four, "STEP 3 OF 6" to "STEP 6 OF 6".
- **Progress** is two keys in the `ops_settings` table (migration 0002, Postgres only): `wizard` holds `{ done, finishedAt }` and `helper` holds `{ name, phone, email }`. The app role gets SELECT, INSERT and UPDATE on it and nothing else. A stored value that fails its check reads as unset, and the log names the key, never the value. The data-migration tool leaves the table to the app. `apps/api/src/ops/settings.ts` is the repository; every write runs in `writeTx` with its audit event (`ops.helper_updated`, `ops.wizard_step_done`, `ops.wizard_finished`, shown on the Audit Log page as "Helper changed", "Setup step done" and "Setup finished"), and saving an equal value writes nothing.
- **The routes** (`apps/api/src/ops/routes.ts`, each with its `ROUTE_MATRIX` entry):
  - `GET /api/ops/help` is public: `{ helper, links }`, `helper` null when none is set. `links` is `PROJECT_HELP_LINKS`, empty until the public repo exists.
  - `PUT /api/ops/helper` (admin) saves `{ name, phone, email }`, each a string or null; all null clears. It also marks the `helper` step done.
  - `GET /api/ops/wizard` (admin) answers `{ required, steps, finishedAt }`. `required` is true only for an installed Rampart whose wizard isn't finished.
  - `POST /api/ops/wizard/steps/:step` (admin) marks `helper` or `trust` done; a repeat changes nothing. `backup-place` and `recovery-sheet` are marked by their own routes (saving the place, confirming the sheet), never by this one.
  - `POST /api/ops/wizard/finish` (admin) is 409 `wizard_incomplete`, with `details.steps`, until every step is done; finishing twice writes one event.
- **The helper's rules:** the name is 1 to 100 characters after trimming, with no control character; the phone is 3 to 40 of digits, `+ ( ) . -` and spaces, with at least one digit; the email is at most 254 characters, `local@domain`; and a name needs a phone or an email. A bad field is a 400 that names the field.
- **The screens** (`apps/web/src/pages/wizard/`): `Gate` (`apps/web/src/auth/Gate.tsx`) puts `WizardGate` after sign-in and two-step. For an admin whose `GET /api/ops/wizard` says `required`, it replaces the app with the first step not done; a reload resumes there.
  - **Who helps you** (`HelperStep.tsx`): "Someone helps us" (recommended) asks for a name, a phone and an email, one question to a screen; "No one yet" marks the step done and saves nothing. Errors say what to fix in plain words.
  - **Where backups go** (`BackupPlaceStep.tsx`, "STEP 4 OF 6 · Where should Rampart save backups?"): each USB drive found (recommended), "A folder on another computer" or "Another place", typed. A refusal says what to do in words for its reason (`invalid`, `too_long`, `inside_rampart`, `same_disk`, `not_found`, `not_writable`). Saving writes the place, audits it (`ops.backup_place_changed`) and marks the step.
  - **Your Recovery Sheet** (`RecoverySheetStep.tsx`, "STEP 5 OF 6"): shows the six words once in the look's print design, asks the shop to print two copies (one for the safe, one for the person who helps them), then asks for two of the words back. The right two make the sheet active, and the first daily backup runs. See [backups](backups.md).
  - **Other computers** (`TrustStep.tsx`, `trust-steps.ts`): Windows, Mac, iPhone or iPad, Android, or "Only this computer". Windows gets the download "Make this computer trust Rampart" (`GET /api/ops/trust/windows`); the others get the certificate file (`GET /api/ops/trust/root.crt`) and numbered steps for their system; "Only this computer" needs nothing. A Rampart whose root isn't ready says so and offers "Check again". The same step is at `/trust` with no counter, for a PC added later.
  - **Finish** (blue, the one primary button) marks trust done, finishes, and opens `/status`. If an earlier step turns out not to be done, it goes back to that step.
- **Get help** (`apps/web/src/help/GetHelp.tsx`): in the bottom right corner of the signed-in app (its sheet opens upward) and on every sign-in, setup and wizard screen, signed out too. It shows the helper's name with `tel:` and `mailto:` links, or "No helper is set up yet. Ask the person who set up Rampart.", then any links.
- **Plain words:** no wizard screen or main status screen shows a word from `PLAIN_WORDS_BANNED` (certificate, SSL, TLS, HTTPS, port, database, Postgres, Caddy, service, firewall, DNS, IP address, root, CA), except inside "Details for your IT helper" or as an address. The tests below scan for them.
- **Example:** an admin signs in to a new install, sets up two-step, and sees "STEP 3 OF 6" and the question about who helps with the shop's computers. They choose "Someone helps us", fill in a name and a number, press Next, pick the plugged-in USB drive for backups, print the Recovery Sheet twice and type back the two words it asks for, choose "Windows" on the trust screen, download the file and run it on the shop's PCs, then press Finish and land on the status page. The wizard never shows again.

## Why it's this way

- A wizard only for an installed Rampart: a local or hosted Rampart has no PCs to trust and no one at the keyboard to ask.
- Progress is stored in the database, not the browser, so any browser, any day, resumes at the right step.
- One question to a screen, a recommended choice, and no technical word: the person at the keyboard is the shop's owner, not its IT.
- The trust file is carried by hand (a USB stick, a shared folder, an email), because there is no plain-HTTP page to download it from and Rampart shouldn't offer one.

## Watch out

- **The gate asks the api only when the page is served over https** (`window.location.protocol`), because about 30 web test files have fetch fakes that don't answer `/api/ops/wizard`. Production is unaffected (an installed Rampart is reached only over https, through Caddy, and the api answers `required: false` outside installed mode), but the check is tied to the protocol rather than to the answer. A fix is queued.
- **The steps for Mac, iPhone and iPad, and Android** were written from knowledge of those systems' menus and never run on a device. Only Windows is proven, on CI. Try them on the devices the shop uses.
- **The Windows download is a `.cmd`,** which Edge, Chrome and SmartScreen may warn about. It adds the root for the signed-in user only, so it needs no administrator, and Windows asks once.
- **A contributor never sees the wizard,** and the wizard routes are admin only: a contributor who signs in first gets the app while the admin's wizard is still waiting.
- **`account` and `two-step` have no screen of their own:** the api reports them done for a full admin session, so the wizard never lists them as things to do.
- **The "STEP n OF m" count comes from the api's list** (now six), so don't hard-code it. The wizard's backup steps are admin only like the rest, and an install whose wizard was already finished before this sprint is not asked again: the Backups page and the status tiles take over (the `backup` and `recovery-sheet` tiles say what is missing).
- **A new audit action** must be added to the contract's list and to `apps/web/src/pages/settings/auditLabels.ts`, or the Audit Log page can't label it.
- **The browser test** (`tests/installed/wizard.spec.ts`) walks setup, two-step, the helper, the backup place, the Recovery Sheet and the trust step to the status page on CI's Windows runner with chromium trusting only the system store. It runs only there; the CI-only tests assert the step list, so a new step changes them.

## Tests

- The api: `apps/api/src/ops/ops.test.ts` › the helper's name, phone and email are checked; `apps/api/src/ops/ops.test.ts` › saving the helper is audited once per change; `apps/api/src/ops/ops.test.ts` › Get help answers signed out; `apps/api/src/ops/ops.test.ts` › an unreadable setting reads as unset; `apps/api/src/ops/ops.test.ts` › the wizard is required only on an unfinished installed Rampart; `apps/api/src/ops/ops.test.ts` › the wizard finishes once, after its steps.
- The contract and the table: `apps/api/src/contract/ops.test.ts` › the ops contract's shapes; `apps/api/db/pg/parity.pg.test.ts` › the tables only in postgres; `apps/api/db/pg/roles.test.ts` › ops_settings is granted select, insert and update only; `apps/api/db/sqlite-to-postgres/migrate.pg.test.ts` › the tool leaves ops_settings to the app.
- The backup steps: `apps/web/src/pages/wizard/wizard.test.tsx` › the backup place step offers the USB drive first and explains a refusal; `apps/web/src/pages/wizard/wizard.test.tsx` › the Recovery Sheet step prints, then asks two words back.
- The screens: `apps/web/src/auth/gate.test.tsx` › an unfinished installed Rampart shows its admin the wizard; `apps/web/src/pages/wizard/wizard.test.tsx` › the helper step saves or skips, one question on its screen; `apps/web/src/pages/wizard/wizard.test.tsx` › the trust step gives each kind of computer its download and steps; `apps/web/src/pages/wizard/wizard.test.tsx` › the wizard resumes at the first step not done; `apps/web/src/pages/wizard/wizard.test.tsx` › wizard screens use no technical words outside the IT details; `apps/web/src/help/help.test.tsx` › Get help shows the shop's helper on every screen.
- The trust downloads: `apps/api/src/ops/trust.test.ts` › the Windows file adds exactly the served root for this user; `apps/api/src/ops/trust.test.ts` › the root downloads as a certificate file for Macs and phones.
- This computer only: `apps/web/src/auth/setup-here.test.tsx` › setup from another computer says where to go; `apps/web/src/auth/setup-here.test.tsx` › setup at this computer is the form, with the restore link; `apps/api/src/auth/setup.test.ts` › before the first admin, only this computer can make one.
- These docs: `tests/repo/docs-installed.test.ts` › the installer docs cite only what exists; `tests/repo/docs-installed.test.ts` › the backup and update docs cite only what exists; `tests/repo/docs-installed.test.ts` › the beta-safety docs cite only what exists.

## History

- 2026-11-30 · plan self-hosted-foundation · sprint installer: the wizard's api and `ops_settings` (A1, wave 1, one-way door), its screens and Get help (U1, wave 2); docs (X2)
- 2026-12-04 · plan self-hosted-foundation · sprint backup-update: the wizard grows to six steps, "Where backups go" and "Your Recovery Sheet" (U2, wave 2); docs (X3)
- 2026-12-05 · plan beta-install · sprint beta-safety: the first admin is made only on the PC Rampart is installed on (G1); docs (X1)
