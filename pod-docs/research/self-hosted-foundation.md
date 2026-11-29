# Research: Self-hosted, open-source Rampart (native Windows installer, bundled Postgres, AGPL-3.0)

_Generated: 2026-11-29 · Depth: standard · Researchers: 3 · Searches: 21 · Pages read: 29_

**Assumptions:** Rampart is a CMMC Level 2 / NIST SP 800-171 Rev 2 GRC app (TypeScript, Node 24, Fastify, React, PostgreSQL). It would be installed natively on a small shop's Windows PC or server, with no Docker. The comparison is on the basis "open source, self-hostable, covers CMMC, NIST 800-171 or GRC". CMMC program state is as of late 2026, after the Phase 2 pause. Ideas marked "(own idea)" or "(own inference)" are the researchers' reasoning, not sourced facts. Open-core and trademark points come only from pages that were fetched. This report was merged from three angle parts (existing, gaps, building). The angles `alternatives` and `risks` were not run, so installer tooling, upgrade and backup mechanics and the legal side are only partly covered (see Not found).

## What exists
| Name | Link | What it does | Alive? (last release · stars · users) | License | How close to the idea |
|------|------|--------------|---------------------------------------|---------|-----------------------|
| CISO Assistant Community (intuitem) | https://github.com/intuitem/ciso-assistant-community | General GRC. Frameworks include CMMC v2 and NIST 800-171 Rev 2 and Rev 3. | Very alive: 4.7k stars, 916 forks; releases page shows v4.3.5 dated 29 November (no year shown) | AGPL-3.0 for Community. Pro and Enterprise editions, and the `enterprise` directory, are commercial. | Closest in licence and model, but not CMMC-specific. Install is Docker (Compose scripts incl. PowerShell; Docker Desktop and WSL2 on Windows). Native Windows is labelled "EXPERIMENTAL". |
| nealfennimore/cmmc | https://github.com/nealfennimore/cmmc | Offline-first CMMC / 800-171 Rev 2 and Rev 3 tool: live SPRS score, evidence attachment, markdown SSP, CSV POA&M. | 45 stars; updated 4 Nov 2026 per GitHub topic list | Elastic License 2.0 (versions up to 1.0.0 MIT) | Closest on features; native Windows installers (.exe, .msi, Tauri). Single-user, browser IndexedDB, no server, multi-user or audit chain. ELv2 is not OSI open source. |
| Open-CMMC (Trout Software) | https://www.trout.software/blog/introducing-open-cmmc | Hardened filebrowser fork for on-prem CUI file storage: AES-256-GCM per file, ClamAV, tamper-evident audit chain, OIDC with MFA. | 15 stars; updated 21 Sep 2026; article updated 16 Nov 2026 | Apache-2.0 | Complementary (CUI file storage, not SSP/POA&M). Linux only (RHEL/Alma/Rocky 9 with FIPS mode). Optional paid Trout "Access Gate". |
| Eramba Community | https://eramba.org/get-community | General GRC: risk, compliance, privacy, incidents. | Vendor-run; no stars or release data found | Licence name not found; page says "free, open GRC software" sharing code with Enterprise | Low. Docker or VM image; Windows not mentioned. Must reach support-v3.eramba.org, so not fully offline. No core-team support. |
| OpenRMF OSS | https://github.com/Cingulara/openrmf-docs | STIG checklists, SCAP and Nessus scans, NIST 800-53 RMF documentation. | 162 stars (docs repo), 33 (openrmf-web); no dates | GPL-3.0 | Low. No NIST 800-171 or CMMC. Docker Compose or Kubernetes with Keycloak. Commercial "OpenRMF Professional" exists. |
| bmarsh9/gapps | https://github.com/bmarsh9/gapps | Compliance platform, 10 frameworks including CMMC. | 704 stars; topic list says 20 May 2026 | Not named on page (LICENSE file exists) | Medium. Docker plus Postgres. |
| CMMC-Bagel | https://github.com/SecurityBagel/CMMC-Bagel | Power BI template for assessment tracking, POA&M and SPRS. | 119 stars; last updated 2 Jan 2025 per topic list, looks stale | GPL-3.0 | Low. Needs Power BI and Excel. |
| Vanta, Drata, Sprinto | https://www.kiteworks.com/cmmc-compliance/cmmc-compliance-software-small-defense-contractors/ | Cloud compliance automation. Per Kiteworks (a competitor, promotional): Vanta and Sprinto "Not FedRAMP Authorized"; Drata FedRAMP Authorized (Moderate). | no evidence found | commercial SaaS | Low. Cloud SaaS. |
| Secureframe | https://secureframe.com/blog/cmmc-small-business.md | Compliance platform. Its blog notes GCC High licensing "can be too expensive for small contractors". | no evidence found | commercial | Low. |
| PreVeil | https://www.preveil.com/blog/the-cmmc-affordability-gap/ | Encrypted email and file storage; claims technology and documentation under $10,000 a year. | no evidence found | commercial | Low. |

The GitHub `cmmc` topic had 157 repositories, mostly AI-skill, scanner or script projects (https://github.com/topics/cmmc).

### Building blocks (for the installer)
| Name | Link | What it does | Alive? | License | How close |
|------|------|--------------|--------|---------|-----------|
| Node.js SEA | https://nodejs.org/api/single-executable-applications.html | Injects a bundled script into a copy of node.exe; Windows output ends `.exe` | Stability 1.1 (active development); `node --build-sea sea-config.json` was added in v25.5.0 | not stated on page | Partial. Needs a one-file bundle; native addons need a temp-file workaround. |
| WinSW | https://github.com/winsw/winsw | Wraps any exe as a Windows service from XML (install, start, stop, restart, status, rolling logs) | Stable 2.x; 3.x pre-release; needs .NET Framework 4.6.1+ or native .NET 7 builds | MIT | Close |
| PostgreSQL zip binaries (via EDB) | https://www.postgresql.org/download/windows/ | Zip of binaries "intended for users who wish to include Postgres as part of another application installer" | Linked from the official page | Not stated on page (check EDB terms) | Close; the sanctioned way to bundle. |
| Caddy internal CA | https://caddyserver.com/docs/automatic-https | Own root and intermediate CA; certs for IPs and local names; tries to trust the root | Current docs | not stated on page | Partial |
| SignPath Foundation | https://signpath.org/terms | Free code signing for qualifying OSS | Active | service | Close for signing |

## Gaps and angles
- No open-source CMMC-specific tool found that is multi-user, server-based and installs natively on Windows. The native-Windows one (nealfennimore/cmmc) is single-user, browser-storage and ELv2. — [source](https://github.com/nealfennimore/cmmc)
- Mature open-source GRC tools need Docker: CISO Assistant native Windows is "EXPERIMENTAL"; Eramba is Docker or VM; OpenRMF is Docker Compose, Kubernetes, Keycloak. — [CISO Assistant](https://github.com/intuitem/ciso-assistant-community), [Eramba](https://eramba.org/get-community), [OpenRMF](https://github.com/Cingulara/openrmf-docs)
- Eramba Community cannot run fully offline, has no core-team support, and leaves upgrades and backups to the user. — [source](https://eramba.org/get-community)
- The one dedicated on-prem CUI storage project is Linux and FIPS only; a Windows-shop alternative is a gap. — [source](https://www.trout.software/blog/introducing-open-cmmc)
- Open-CMMC's article is inconsistent about coverage ("~75 of 110" vs a table summing to 90). — [source](https://www.trout.software/blog/introducing-open-cmmc)
- Cost pressure: DoD's Level 2 small-entity estimate is $101,752 for certification assessment and affirmation, about double the typical small-business budget in PreVeil's survey (vendor poll, 700+, before the July 2026 pause); 62% budgeted under $50,000 in 2025, up from 49%. — [PreVeil](https://www.preveil.com/blog/the-cmmc-affordability-gap/)
- DoD Level 2 estimates ($104,670 to $117,768 over three years) exclude "gap assessments, mock assessments, remediation, and pre-assessment consulting", and are nearly identical for small and large firms. — [Washington Technology](https://washingtontechnology.com/opinion/2026/05/real-reason-cmmc-costs-are-shocking-companies/413641/)
- Consultant rates $250 to $400/hour; gap assessments $3,500 to $20,000; basic Level 2 consulting about $20,000 to $100,000; security tools $10,000 to $50,000+/year (vendor figures). Tool sprawl and consultant handoffs "add cost, delay, and risk of documentation drift". — [Secureframe](https://secureframe.com/blog/cmmc-small-business.md)
- Small firms moving to DIY: 46% to 55%; MSP use 26% to 18%; 43% write documentation from scratch. — [PreVeil](https://www.preveil.com/blog/the-cmmc-affordability-gap/)
- Program status: on 2026-07-13 the Department of War paused the transition to Phase 2 (C3PAO certification as a default condition of award on most CUI contracts from 2026-11-10). During the pause only Level 1 (Self) or Level 2 (Self) may be designated. DFARS 7012, self-assessments, SPRS submissions and annual affirmations remain, and primes still enforce flowdown. Level 2 readiness typically takes 6 to 9 months. — [Secureframe](https://secureframe.com/blog/cmmc-small-business.md)
- For very small firms, price, complexity and cloud-only complaints about GRC tools: no evidence found in fetched pages. Kiteworks says Vanta is "Not focused on content communications security" and Drata is "Not a secure file/email content platform". — [Kiteworks](https://www.kiteworks.com/cmmc-compliance/cmmc-compliance-software-small-defense-contractors/)
- Scope: under 32 CFR 170.19, CUI Assets "process, store, or transmit CUI" and are assessed against all Level 2 requirements. Security Protection Assets "provide security functions or capabilities" and are assessed against the relevant Level 2 requirements. Both must be in the asset inventory, SSP and network diagram. — [32 CFR 170.19](https://www.law.cornell.edu/cfr/text/32/170.19)
- Security Protection Data (SPD), for example configuration data and passwords granting access, is held by SPAs, which carry the same documentation duties as CUI assets. — [Secureframe scope](https://secureframe.com/blog/cmmc-scope.md)
- (own inference) Storing CUI evidence makes Rampart a CUI Asset (all 110 requirements). Holding only SSP, POA&M, policies and scores arguably makes it an SPA. No fetched source says whether SSP or POA&M content is itself CUI. The server host, its Postgres, backup media and admin accounts also become assets in the shop's boundary.
- Remote help from the author is the External Service Provider (ESP) path. For a non-cloud ESP handling CUI, "The services provided by the ESP are in the OSA's assessment scope and shall be assessed"; for SPD without CUI, it is assessed "as Security Protection Assets". The relationship must be documented in the SSP with a service description and a customer responsibility matrix (CRM). A provider handling neither "does not meet the CMMC definition of an ESP". — [32 CFR 170.19](https://www.law.cornell.edu/cfr/text/32/170.19)
- Windows upgrade pain (anecdotal): Jellyfin 10.9.3 to 10.9.4 failed, and reinstall plus backup restore failed too, because the tray app looked in a different database folder. The fix was a full uninstall, deleting leftovers and a clean reinstall. — [Jellyfin forum](https://forum.jellyfin.org/t-recovering-server-after-failed-upgrade-attempt)
- Windows HTTPS pain: the most common Inedo problem is a missing URL ACL (NETWORK SERVICE cannot bind ports below 1024). Others are trailing-slash mismatches, a missing port, a PFX without private key, a PEM without chain, and leftover bindings. Self-signed certs need manual trust on every client. — [Inedo docs](https://docs.inedo.com/docs/installation-windows-https-support)
- Bitwarden: self-signed is "only recommended for testing"; each device must import the certificate (Windows: Trusted Root Certification Authorities); Android shows "Trust anchor for certification path not found"; no iOS steps. — [Bitwarden](https://bitwarden.com/en-gb/help/certificates/)
- Caddy's auto-trust "may fail in containers or when Caddy runs as an unprivileged service", so the installer must trust the root itself (`caddy trust` fallback; root under `pki/authorities/local`). Its internal CA covers IPs and `localhost`, `.local`, `.internal`, `.home.arpa`, but other PCs still need the root installed. — [Caddy](https://caddyserver.com/docs/automatic-https)
- Node SEA is "Active development"; `require`/`import` load only built-ins unless bundled to one file or VFS (Early development); `.node` addons cannot load from the VFS. — [Node](https://nodejs.org/api/single-executable-applications.html)
- (own inference) `--build-sea` was added in v25.5.0 per the Node docs, and Rampart runs on Node 24, so the simple SEA build command may not be available on Rampart's current Node line. The page was not checked for older-version procedures.
- SignPath Foundation needs: an OSI licence on every component; an automated, verifiable build; MFA for every member; a published "Code signing policy" page and privacy policy; a prior release in the signed form; manual approval of each release; a reputation check; acceptance is discretionary. Single-author projects may find the roles (author, reviewer, approver) awkward. — [SignPath](https://signpath.org/terms)
- WinSW 3.x is pre-release, so pin 2.x or test 3.x. — [WinSW](https://github.com/winsw/winsw)
- Whether the Postgres zip ships psql and pg_dump: no evidence found.

## Best practices
- Open core with a clear split: CISO Assistant keeps Community under AGPL-3.0 and the `enterprise` directory commercial in one monorepo. — [source](https://github.com/intuitem/ciso-assistant-community)
- Sell support and convenience: Eramba Community has no installation support; Enterprise is where installs, updates and backups are handled. — [source](https://eramba.org/get-community)
- Keep trademark separate from the AGPL: Nextcloud allows unmodified self-hosting and internal use, bars the marks on modified versions, in product/company/app names, and in commercial hosting or support advertising without permission. — [source](https://nextcloud.com/trademarks/)
- Keep the 7(b) term to a text notice or credit. Nextcloud argues 7(b) covers only "reasonable legal notices or author attributions", not a product logo, and that a logo requirement plus a 7(e) trademark refusal may be an impermissible "further restriction". This is Nextcloud's account (citing an FSF post); no court ruling found. — [source](https://nextcloud.com/blog/euro-office-license-compliance-and-what-open-source-means)
- ELv2 is a cautionary tale: nealfennimore/cmmc moved from MIT to ELv2 to block hosted resale, which makes it source-available, not OSI open source. — [source](https://github.com/nealfennimore/cmmc)
- Document the tool as an in-scope asset in the SSP, inventory and network diagram, and give any support relationship a service description and a CRM. — [32 CFR 170.19](https://www.law.cornell.edu/cfr/text/32/170.19)
- Keep the CUI boundary as small as possible. — [Secureframe](https://secureframe.com/blog/cmmc-small-business.md)
- Back up before every upgrade, and have a clean uninstall that removes stale data folders. — [Jellyfin forum](https://forum.jellyfin.org/t-recovering-server-after-failed-upgrade-attempt)
- Have the installer do the URL ACL and certificate binding, and log binding errors where the user can find them. — [Inedo docs](https://docs.inedo.com/docs/installation-windows-https-support)
- With a local-network CA, give a one-click root download plus per-OS install steps, since each client needs the root once. — [Bitwarden](https://bitwarden.com/en-gb/help/certificates/)
- Bundle Postgres from the official zip intended for embedding in other installers. — [postgresql.org](https://www.postgresql.org/download/windows/)
- If using SEA, build with the same Node version as the blob, and set `useCodeCache` and `useSnapshot` false for cross-platform builds. Sign with `signtool sign /fd SHA256` (unsigned still runs). — [Node](https://nodejs.org/api/single-executable-applications.html)
- Ship signed, CI-built releases with manual approval per release. — [SignPath](https://signpath.org/terms)
- Run services under WinSW XML configs; most commands need Administrator. — [WinSW](https://github.com/winsw/winsw)
- Install the local CA root into the machine trust store as an installer step, and restrict access to the root key. — [Caddy](https://caddyserver.com/docs/automatic-https)

## Ideas to consider
- Position Rampart as the open-source, multi-user, server-based, Windows-native CMMC tool — grows from the first gap above ([nealfennimore/cmmc](https://github.com/nealfennimore/cmmc)).
- Publish the 7(b) term as a plain-text attribution line, and put logo and name rules in a separate trademark policy (7(e)) — grows from [Nextcloud](https://nextcloud.com/blog/euro-office-license-compliance-and-what-open-source-means).
- Use Open-CMMC's published controls (AES-256-GCM, ClamAV, audit chain) as a checklist for the on-prem CUI evidence hardening guide — grows from [Open-CMMC](https://www.trout.software/blog/introducing-open-cmmc).
- Make backup, update and support the paid layer rather than gating compliance content — grows from [Eramba](https://eramba.org/get-community).
- Run Caddy as a reverse proxy, a third WinSW service, with the wizard exporting `root.crt` for other PCs — grows from [Caddy docs](https://caddyserver.com/docs/automatic-https).
- Apply to SignPath early; until accepted, document how to verify the build hash — grows from [SignPath terms](https://signpath.org/terms).
- First-run wizard step for the root certificate and client trust (Windows root export, phone QR or profile) — grows from [Bitwarden](https://bitwarden.com/en-gb/help/certificates/) (own idea in form).
- Upgrade flow records the data folder path and refuses to start on a mismatch — grows from [Jellyfin](https://forum.jellyfin.org/t-recovering-server-after-failed-upgrade-attempt) (own idea in form).
- (own idea) Skip SEA; ship a bundled `node.exe` plus the built app folder.
- (own idea) `pg_dump` from a scheduled task, restore-test into a scratch database, and show the result on the health page.
- (own idea) Update flow: backup, replace app folder and Postgres service, keep the old folder for rollback; Postgres major upgrade by dump and restore.
- (own idea) Scope-statement template, SSP boilerplate and CRM for "Rampart as an asset".
- (own idea) Two evidence modes: "metadata only" (SPA) and "CUI evidence on-prem" (CUI Asset, stricter hardening checks).
- (own idea) "Sustain mode": reminders for annual affirmation, evidence expiry and POA&M due dates (evidence for the motivation is thin).
- (own idea) Import path from nealfennimore/cmmc's CSV, markdown or JSON export.

## Questions for the plan
- Will Rampart hold CUI evidence, or metadata only? — why it matters: it decides whether Rampart is a CUI Asset (all Level 2 requirements) or an SPA ([32 CFR 170.19](https://www.law.cornell.edu/cfr/text/32/170.19)) — options: metadata only / optional encrypted CUI evidence / CUI by default
- Is SSP and POA&M content itself CUI? — why it matters: it sets the hardening floor for every install; no authoritative source was found — options: ask a C3PAO or Cyber AB / encrypt everything / treat as non-CUI by default
- What is the author's role when helping remotely? — why it matters: it may make the author an ESP with a CRM obligation ([32 CFR 170.19](https://www.law.cornell.edu/cfr/text/32/170.19)) — options: no access / screen-share only / standing remote access with a written CRM
- Which HTTPS trust model? — why it matters: self-signed needs a client install step on every device ([Bitwarden](https://bitwarden.com/en-gb/help/certificates/), [Caddy](https://caddyserver.com/docs/automatic-https)); public CAs not issuing for local-only names was NOT verified — options: Rampart private CA (Caddy internal CA) with client install step / shop supplies its own certificate / public DNS name with public certificate / mkcert or step-ca (not researched)
- Any code ever under a non-AGPL licence (open core)? — why it matters: it decides CLA vs DCO and repo layout ([CISO Assistant](https://github.com/intuitem/ciso-assistant-community)) — options: pure AGPL plus services / open core / dual licence
- Trademark policy now or deferred? — why it matters: AGPL does not cover marks, and 7(b) cannot safely carry a logo requirement ([Nextcloud](https://nextcloud.com/blog/euro-office-license-compliance-and-what-open-source-means)) — options: short policy now / defer / rely on 7(b) alone (not advised)
- How should the project make money? — why it matters: it shapes licence, support and ESP exposure — options: paid install and support / managed backups / donations only
- Should the app require outbound internet? — why it matters: Eramba's phone-home is a noted gap — options: fully offline-capable / optional update checks only
- Does the Phase 2 pause change the pitch? — why it matters: only self-assessment designations apply during the pause ([Secureframe](https://secureframe.com/blog/cmmc-small-business.md)) — options: target self-assessment shops now / wait
- Which installer toolkit: WiX, Inno Setup or NSIS? — why it matters: no official source was found this run — options: short spike, then choose
- SEA or bundled node.exe plus app folder? — why it matters: SEA is still in active development, cannot load `.node` addons from the VFS, and `--build-sea` was added in v25.5.0 while Rampart is on Node 24 ([Node](https://nodejs.org/api/single-executable-applications.html)) — options: SEA / bundled node.exe plus folder
- Which service wrapper? — why it matters: WinSW 3.x is pre-release ([WinSW](https://github.com/winsw/winsw)); alternatives (NSSM, node-windows, `pg_ctl register`) have no evidence this run — options: WinSW 2.x / WinSW 3.x / other
- Does the Postgres zip include `pg_dump` and `psql`, and what are its redistribution terms? — why it matters: backup and restore design depends on it — options: verify EDB terms and zip contents before design
- Signing in v1? — why it matters: SignPath has strict preconditions and single-author awkwardness ([SignPath](https://signpath.org/terms)); SmartScreen and Azure Trusted Signing: no evidence found — options: SignPath / Azure Trusted Signing / unsigned with published hashes
- How hard should the installer fight stale data folders? — why it matters: the Jellyfin upgrade failure came from a data-folder mismatch — options: fixed path under ProgramData / path in a registry key / user-selectable

## Suspect pages
- none

## Not found
- Eramba's licence name and trademark policy; CISO Assistant's trademark policy; last-commit dates for OpenRMF, gapps and the nealfennimore/cmmc repo; gapps licence name; commercial products beyond those listed (the ARMS row and Eramba's on-premises price were dropped because they were seen only in search results).
- How Gitea, Jellyfin, Seq, Duplicati, Metabase and Vaultwarden package on Windows; `pg_upgrade` on Windows; pg_dump vs pg_basebackup; SmartScreen and Azure Trusted Signing; EDB binaries licence; mkcert and step-ca; a consultant-quality complaint ("consultant goes quiet") has no fetched evidence.
- DoD Scoping Guide PDF (HTTP 403); six other fetches in the gaps angle also returned 403.
- Angles `alternatives` and `risks` were not run.
- No conflicts between the three parts were found.

## Sources
- CISO Assistant Community — https://github.com/intuitem/ciso-assistant-community — 2026-11-29
- CISO Assistant releases — https://github.com/intuitem/ciso-assistant-community/releases — 2026-11-29
- OpenRMF docs — https://github.com/Cingulara/openrmf-docs
- OpenRMF web — https://github.com/Cingulara/openrmf-web
- Open-CMMC announcement — https://www.trout.software/blog/introducing-open-cmmc — updated 2026-11-16
- GitHub topic cmmc — https://github.com/topics/cmmc
- Eramba get-community — https://eramba.org/get-community
- Eramba docker repo — https://github.com/eramba/docker
- gapps — https://github.com/bmarsh9/gapps
- nealfennimore/cmmc — https://github.com/nealfennimore/cmmc
- CMMC-Bagel — https://github.com/SecurityBagel/CMMC-Bagel
- Nextcloud trademarks — https://nextcloud.com/trademarks/
- Nextcloud Euro-Office blog — https://nextcloud.com/blog/euro-office-license-compliance-and-what-open-source-means
- 32 CFR 170.19 (Cornell LII) — https://www.law.cornell.edu/cfr/text/32/170.19
- PreVeil, The CMMC Affordability Gap — https://www.preveil.com/blog/the-cmmc-affordability-gap/
- Secureframe, CMMC scope — https://secureframe.com/blog/cmmc-scope.md
- Secureframe, CMMC for Small Business — https://secureframe.com/blog/cmmc-small-business.md
- Washington Technology — https://washingtontechnology.com/opinion/2026/05/real-reason-cmmc-costs-are-shocking-companies/413641/ — 2026-05
- Kiteworks — https://www.kiteworks.com/cmmc-compliance/cmmc-compliance-software-small-defense-contractors/
- Bitwarden certificates — https://bitwarden.com/en-gb/help/certificates/
- Inedo HTTPS on Windows — https://docs.inedo.com/docs/installation-windows-https-support
- Jellyfin forum — https://forum.jellyfin.org/t-recovering-server-after-failed-upgrade-attempt
- Node.js SEA — https://nodejs.org/api/single-executable-applications.html — 2026-11-29
- WinSW — https://github.com/winsw/winsw — 2026-11-29
- SignPath Foundation terms — https://signpath.org/terms — 2026-11-29
- Caddy Automatic HTTPS — https://caddyserver.com/docs/automatic-https — 2026-11-29
- PostgreSQL Windows downloads — https://www.postgresql.org/download/windows/ — 2026-11-29
