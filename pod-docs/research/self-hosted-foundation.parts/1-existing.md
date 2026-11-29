# Research: Self-hosted, open-source CMMC / NIST 800-171 tooling (focus: existing)

_Generated: 2026-11-29 · Depth: standard · Researchers: 1 · Searches: 7 · Pages read: 14 (WebFetch gives summaries, so some details were not visible)_

**Assumptions:** Rampart is compared on the strict basis of "open source, self-hostable, covers CMMC or NIST 800-171 or GRC". Open-core status and trademark rules are inferred only from pages that were fetched.

_Saved by the orchestrator from the researcher's returned text (the researcher had no write tool). Per the researcher's own correction, the ARMS row and the Eramba on-premises page and price were dropped, as they were seen only in search results._

## What exists
| Name | Link | What it does | Alive? | License | How close to the idea |
|---|---|---|---|---|---|
| CISO Assistant Community (intuitem) | https://github.com/intuitem/ciso-assistant-community | General GRC. Frameworks include CMMC v2 and NIST 800-171 Rev 2 and Rev 3. | Very alive: 4.7k stars, 916 forks; the releases page shows v4.3.5 dated 29 November (no year shown) | AGPL-3.0 for Community. The Pro and Enterprise editions, and the `enterprise` directory, are under a commercial licence. | Closest in licence and model, but not CMMC-specific. Install is Docker (Compose scripts, including PowerShell, with Docker Desktop and WSL2 on Windows). Native Windows is labelled "EXPERIMENTAL". |
| Eramba Community | https://eramba.org/get-community | General GRC covering risk, compliance, privacy and incidents. | Vendor-run; no stars or release data found. | Licence name not found. The page says only "free, open GRC software" that "shares its code with Enterprise". | Low. Needs Docker or a VM image. The page doesn't mention Windows. It must reach support-v3.eramba.org, so it can't run fully offline. No core-team support. |
| OpenRMF OSS | https://github.com/Cingulara/openrmf-docs | STIG checklists, SCAP and Nessus scans, NIST 800-53 RMF documentation. | 162 stars on the docs repo, 33 on openrmf-web. No dates found. | GPL-3.0 | Low. It doesn't mention NIST 800-171 or CMMC. Install is Docker Compose or Kubernetes with Keycloak, so it is heavy for a small shop. Commercial "OpenRMF Professional" from Soteria Soft. |
| nealfennimore/cmmc | https://github.com/nealfennimore/cmmc | Offline-first CMMC / 800-171 Rev 2 and Rev 3 tool with a live SPRS score, evidence attachment, a markdown SSP and a CSV POA&M. | 45 stars. Updated 4 Nov 2026 per the GitHub topic list. | Elastic License 2.0 (ELv2). Versions up to 1.0.0 are MIT. | Closest on features, and it ships native Windows installers (.exe and .msi, built with Tauri). Single-user; data in the browser's IndexedDB, with no server, multi-user access or audit chain. ELv2 is not OSI open source. |
| Open-CMMC (Trout Software) | https://www.trout.software/blog/introducing-open-cmmc | Hardened filebrowser fork for on-prem CUI file storage: AES-256-GCM per file, ClamAV, a tamper-evident audit chain, OIDC with MFA. | 15 stars. Updated 21 Sep 2026; the article's "last updated" is 16 Nov 2026. | Apache-2.0 | Complementary: CUI file storage, not SSP or POA&M. Linux only (RHEL, Alma or Rocky 9 with FIPS mode). Optional paid Trout "Access Gate". |
| bmarsh9/gapps | https://github.com/bmarsh9/gapps | Compliance platform with 10 frameworks including CMMC. | 704 stars. Last commit not visible; the topic list says 20 May 2026. | Not named on the page (a LICENSE file exists). | Medium. Docker plus Postgres; no paid offer mentioned. |
| CMMC-Bagel | https://github.com/SecurityBagel/CMMC-Bagel | Power BI template for assessment tracking, POA&M and SPRS. | 119 stars. Last updated 2 Jan 2025 per the topic list, so it looks stale. | GPL-3.0 | Low. Needs Power BI and Excel. |

The GitHub `cmmc` topic had 157 repositories. Most of the top ones are AI-skill, scanner or script projects, not full self-hosted apps (https://github.com/topics/cmmc).

## Gaps and angles
- No open-source CMMC-specific tool was found that is multi-user, server-based and installs natively on Windows. The native-Windows one (nealfennimore/cmmc) is single-user, browser-storage and ELv2. — [source](https://github.com/nealfennimore/cmmc)
- The mature open-source GRC tools need Docker. CISO Assistant's native Windows run is "EXPERIMENTAL"; Eramba lists Docker or a VM image; OpenRMF uses Docker Compose, Kubernetes and Keycloak. — [CISO Assistant](https://github.com/intuitem/ciso-assistant-community), [Eramba](https://eramba.org/get-community), [OpenRMF](https://github.com/Cingulara/openrmf-docs)
- Eramba Community cannot run fully offline, has no core-team support, and leaves upgrades and backups to the user. — [source](https://eramba.org/get-community)
- The one dedicated on-prem CUI storage project is Linux and FIPS only. A Windows-shop alternative is a gap, and Rampart's local-disk evidence storage touches it. — [source](https://www.trout.software/blog/introducing-open-cmmc)
- Open-CMMC's own article is inconsistent about its control coverage ("~75 of 110" against a table that sums to 90). Treat its coverage claims with care. — [source](https://www.trout.software/blog/introducing-open-cmmc)

## Best practices
- Open core with a clear split: CISO Assistant is a monorepo with the Community Edition under AGPL-3.0 and an `enterprise` directory under a commercial licence. — [source](https://github.com/intuitem/ciso-assistant-community)
- Support and convenience are what the vendors sell: Eramba Community has no installation support, and its Enterprise edition is where installs, updates and backups are handled. — [source](https://eramba.org/get-community)
- Trademark is separate from the AGPL. Nextcloud allows unmodified self-hosting and internal use, and bars the marks on modified versions, in product, company or app names, and in commercial hosting or support advertising without permission. — [source](https://nextcloud.com/trademarks/)
- Section 7(b) caution: Nextcloud argues (on the Euro-Office/ONLYOFFICE dispute) that 7(b) covers only "reasonable legal notices or author attributions", not a product logo; a logo requirement plus a 7(e) trademark refusal may be an impermissible "further restriction". Keep the 7(b) term to a text notice or credit. This is Nextcloud's account; it cites an FSF post, and no court ruling was found. — [source](https://nextcloud.com/blog/euro-office-license-compliance-and-what-open-source-means)
- ELv2 as a cautionary alternative: nealfennimore/cmmc moved from MIT to ELv2 to block hosted resale, which makes it source-available, not OSI open source. — [source](https://github.com/nealfennimore/cmmc)

## Ideas to consider
- Position Rampart as the open-source, multi-user, server-based, Windows-native CMMC tool; the comparison shows no such tool — grows from gap 1.
- Publish the 7(b) term as a plain-text attribution line, and put logo and name rules in a separate trademark policy using 7(e), modelled on Nextcloud — grows from the Nextcloud practice.
- Pair on-prem CUI evidence storage with Open-CMMC's published controls (AES-256-GCM, ClamAV, audit chain) as a checklist for the hardening guide — grows from the Open-CMMC gap.
- Make "backup, update and support" the paid layer (managed setup for shops), not feature-gating the compliance content — grows from Eramba's model.
- (own idea) Document an import path from nealfennimore/cmmc's CSV, markdown or JSON export, for shops that start in a single-user tool.

## Questions for the plan
- Is trademark protection (a name and logo policy) part of this plan or deferred? — why it matters: the AGPL does not cover marks — options: write a short policy now / defer / rely on 7(b) alone (not advised).
- Will any code ever sit under a non-AGPL licence (open core)? — why it matters: it decides the contributor agreement (CLA or DCO) and the repository layout now — options: pure AGPL plus services / open core with an `enterprise` directory / dual licence.
- How should the project make money, if at all? — why it matters: the audience is cost-sensitive and the motivation is anti-consultant — options: paid install and support / managed backups / donations only.
- Should the app require outbound internet? — why it matters: Eramba Community does, and Rampart is meant to keep data on the shop's network — options: fully offline-capable / optional update checks only.

## Not found
- Eramba's licence name and trademark policy; CISO Assistant's trademark policy.
- Last-commit dates for OpenRMF, gapps and the nealfennimore/cmmc repo itself (only topic-list dates).
- gapps' licence name.
- ARMS, ASSP and commercial products (Vanta, Secureframe, Petronella ComplianceArmor) were not fetched.

## Suspect pages
- none

## Sources
- CISO Assistant Community — https://github.com/intuitem/ciso-assistant-community — fetched 2026-11-29
- CISO Assistant releases — https://github.com/intuitem/ciso-assistant-community/releases — fetched 2026-11-29
- OpenRMF docs — https://github.com/Cingulara/openrmf-docs
- OpenRMF web — https://github.com/Cingulara/openrmf-web
- Open-CMMC announcement — https://www.trout.software/blog/introducing-open-cmmc
- GitHub topic cmmc — https://github.com/topics/cmmc
- Eramba get-community — https://eramba.org/get-community
- Eramba docker repo — https://github.com/eramba/docker
- gapps — https://github.com/bmarsh9/gapps
- nealfennimore/cmmc — https://github.com/nealfennimore/cmmc
- CMMC-Bagel — https://github.com/SecurityBagel/CMMC-Bagel
- Nextcloud trademarks — https://nextcloud.com/trademarks/
- Nextcloud Euro-Office blog — https://nextcloud.com/blog/euro-office-license-compliance-and-what-open-source-means
