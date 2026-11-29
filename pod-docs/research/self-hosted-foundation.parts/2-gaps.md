# Research: Rampart as an open-source, self-hosted, Windows-installer CMMC L2 app (angle: gaps)

_Generated: 2026-11-29 · Depth: standard · Researchers: 1 · Searches: 8 · Pages read: 10 (6 more fetches returned HTTP 403)_

**Assumptions:** The angle is `gaps` only, so the "What exists" table lists only the tools whose shortcomings I could source. The existing-tools survey belongs to the `existing` angle. The CMMC program state is as of late 2026, with the Phase 2 pause (below). Statements marked "(own inference)" are mine, not the sources'.

## What exists
| Name | Link | What it does | Alive? | License | How close to the idea |
|------|------|--------------|--------|---------|-----------------------|
| Vanta, Drata, Sprinto (GRC platforms) | [Kiteworks comparison](https://www.kiteworks.com/cmmc-compliance/cmmc-compliance-software-small-defense-contractors/) | Compliance automation. Per Kiteworks (a competitor, so promotional), Vanta and Sprinto are "Not FedRAMP Authorized" and Drata is FedRAMP Authorized (Moderate). | no evidence found | no evidence found (commercial SaaS) | Low. Cloud SaaS, not self-hosted. |
| Secureframe | [Secureframe small business](https://secureframe.com/blog/cmmc-small-business.md) | Compliance platform and content. The page notes that GCC High licensing "can be too expensive for small contractors". | no evidence found | commercial | Low. |
| PreVeil | [PreVeil affordability gap](https://www.preveil.com/blog/the-cmmc-affordability-gap/) | Vendor of encrypted email and file storage. It claims its products can cover technology and documentation for under $10,000 a year. | no evidence found | commercial | Low. It is a CUI-storage product, not a self-hosted GRC app. |

Leads I saw in search results but did not fetch, so they are not cited as facts: CMMC Track (listed as free on G2), CyberComply, ComplianceONE. The `existing` angle should check these.

## Gaps and angles

**Cost and consultants**
- The DoD's own Level 2 estimate for a small entity is $101,752 for certification assessment and affirmation. That is about double the typical small-business budget in PreVeil's survey (vendor poll of 700+ people, taken before the July 2026 pause). 62% of respondents budgeted under $50,000 in 2025, up from 49%. — [PreVeil](https://www.preveil.com/blog/the-cmmc-affordability-gap/)
- The DoD's Level 2 estimates ($104,670 to $117,768 over three years) exclude "gap assessments, mock assessments, remediation, and pre-assessment consulting". The estimates are nearly identical for small and large firms. — [Washington Technology](https://washingtontechnology.com/opinion/2026/05/real-reason-cmmc-costs-are-shocking-companies/413641/)
- Consultant rates are $250 to $400 an hour. Gap assessments cost $3,500 to $20,000 and basic Level 2 consulting about $20,000 to $100,000. Security tools run $10,000 to $50,000+ a year. These are vendor figures. — [Secureframe](https://secureframe.com/blog/cmmc-small-business.md)
- Small firms are moving toward DIY. DIY went from 46% to 55%, MSP use fell from 26% to 18%, and 43% write their documentation from scratch. — [PreVeil](https://www.preveil.com/blog/the-cmmc-affordability-gap/)
- Tool sprawl and consultant handoffs "add cost, delay, and risk of documentation drift". — [Secureframe](https://secureframe.com/blog/cmmc-small-business.md)
- The "consultant goes quiet and the project dies" complaint: no evidence found. I could not fetch any source that measures abandoned engagements. Search results hinted at commentary about drift after the assessment, but those pages were not fetched. Treat the motivation as the author's own observation until a source is found.

**Program status (affects urgency)**
- On 2026-07-13 the Department of War paused the transition to Phase 2, which would have made C3PAO certification a default condition of award on most CUI contracts from 2026-11-10. During the pause only Level 1 (Self) or Level 2 (Self) may be designated. DFARS 7012, self-assessments, SPRS submissions and annual affirmations remain in effect, and primes still enforce flowdown. Financial help for small firms has not been enacted. — [Secureframe](https://secureframe.com/blog/cmmc-small-business.md)
- Level 2 readiness typically takes 6 to 9 months from a limited starting posture. — [Secureframe](https://secureframe.com/blog/cmmc-small-business.md)
- Over-classifying data as CUI "can also expand scope and cost unnecessarily". Scope uncertainty is the first hurdle. — [Secureframe](https://secureframe.com/blog/cmmc-small-business.md)

**What GRC tools do badly for very small firms**
- CUI storage is a split. Per the Kiteworks comparison, Vanta is "Not focused on content communications security" and Drata is "Not a secure file/email content platform". The page does not say whether these tools may hold CUI. Three of its four statements are FedRAMP labels or scope notes. It gives no price, complexity or cloud-only findings. — [Kiteworks](https://www.kiteworks.com/cmmc-compliance/cmmc-compliance-software-small-defense-contractors/)
- Price, complexity and cloud-only complaints about GRC tools in general: no evidence found in fetched pages. A search summary suggested that enterprise pricing is a poor fit for small contractors, but I did not verify it.
- (own inference) A self-hosted tool that keeps CUI evidence on the shop's own network avoids the FedRAMP-Moderate question that applies to cloud providers. See Table 4 below. It does not avoid the assessment of the tool itself.

**CMMC scope: is a tool running inside the contractor's environment in scope?**
- Yes. Under 32 CFR 170.19 (Level 2 table), CUI Assets are "Assets that process, store, or transmit CUI". They are assessed against all Level 2 requirements. Security Protection Assets are "Assets that provide security functions or capabilities to the OSA's CMMC Assessment Scope". They are assessed against "Level 2 security requirements that are relevant to the capabilities provided". Both must be in the asset inventory, the SSP and the network diagram. — [32 CFR 170.19](https://www.law.cornell.edu/cfr/text/32/170.19)
- Secureframe describes Security Protection Data (SPD) as data stored or processed by SPAs. Its examples are configuration data and passwords that grant access to the in-scope environment. SPAs have the same documentation duties as CUI assets. — [Secureframe scope](https://secureframe.com/blog/cmmc-scope.md)
- (own inference) If Rampart stores CUI evidence (the plan's on-prem CUI evidence feature), it is a CUI Asset and faces all 110 requirements, not only the SPA subset. If it holds only the SSP, POA&M, policies and scores, it is arguably an SPA. No fetched source says whether SSP or POA&M content is itself CUI. A search found nothing authoritative. This is the key open scoping question.
- (own inference) The Rampart server's host, its Postgres, its backup media and its admin accounts become assets in the shop's boundary, so the hardening guide has to be written for the shop's own SSP.
- The project author's remote help is the External Service Provider (ESP) path in Table 4. The author is in scope as an ESP if they handle SPD or CUI. For a non-cloud ESP that handles CUI, "The services provided by the ESP are in the OSA's assessment scope and shall be assessed". For SPD without CUI, the services are assessed "as Security Protection Assets". The ESP relationship, its role and the services must be documented in the SSP, and a service description and customer responsibility matrix (CRM) should be provided. A service provider that handles neither CUI nor SPD "does not meet the CMMC definition of an ESP". — [32 CFR 170.19](https://www.law.cornell.edu/cfr/text/32/170.19)
- I could not fetch the DoD Scoping Guide PDF (HTTP 403). The regulation text is the primary source I relied on.

**What self-hosted tool users complain about (anecdotal, forum-based)**
- Upgrades break data locations. A Jellyfin Windows user upgraded 10.9.3 to 10.9.4 and the server failed. Reinstalling and restoring a backup failed too. The tray app looked for the database in a different folder, and the fix was a full uninstall, deleting all leftover folders and a clean reinstall. — [Jellyfin forum](https://forum.jellyfin.org/t-recovering-server-after-failed-upgrade-attempt)
- HTTPS on Windows is a stack of footguns. For Inedo products the most common problem is a missing URL ACL, because the default NETWORK SERVICE account cannot bind ports below 1024. Other pitfalls are trailing-slash mismatches, a missing port, PFX files exported without the private key, PEM files without the chain, and leftover bindings after a certificate change. Self-signed certificates need manual trust on every client. — [Inedo docs](https://docs.inedo.com/docs/installation-windows-https-support)
- Self-signed certificates are "only recommended for testing" and are not trusted by default. Each device must import the certificate (Windows: the Trusted Root Certification Authorities store). Android users can see "Trust anchor for certification path not found", and the page gives no iOS steps. — [Bitwarden](https://bitwarden.com/en-gb/help/certificates/)
- Backup and restore guidance from search results (JetBrains, Appwrite, Plex) was not fetched, so I cite none of it.

## Best practices
- Document the tool as an in-scope asset in the SSP, inventory and network diagram. This is a regulatory requirement, not a nice-to-have. — [32 CFR 170.19](https://www.law.cornell.edu/cfr/text/32/170.19)
- Give the support relationship a service description and a CRM. — [32 CFR 170.19](https://www.law.cornell.edu/cfr/text/32/170.19)
- Do not over-scope CUI. Keep the CUI boundary as small as possible. — [Secureframe](https://secureframe.com/blog/cmmc-small-business.md)
- Back up before every upgrade, and have a clean uninstall that removes stale data folders. — [Jellyfin forum](https://forum.jellyfin.org/t-recovering-server-after-failed-upgrade-attempt)
- Have the installer do the URL ACL and certificate binding, and log binding errors somewhere the user can find them. Inedo's newer versions do this from a UI. — [Inedo docs](https://docs.inedo.com/docs/installation-windows-https-support)
- A local-network CA means each client needs the root installed once. Give the shop a one-click root download plus per-OS steps. — [Bitwarden](https://bitwarden.com/en-gb/help/certificates/)

## Ideas to consider
- Ship a scope-statement template, SSP boilerplate and CRM for "Rampart as an asset", so the shop can paste it into its SSP — grows from the 170.19 documentation duties (own idea).
- Offer two evidence modes. "Metadata only" keeps Rampart an SPA, and "CUI evidence on-prem" makes it a CUI Asset and turns on the stricter hardening checks — grows from the SPA vs CUI Asset split (own idea).
- A "sustain mode" with reminders for annual affirmation, evidence expiry and POA&M due dates, so the project does not die when a consultant leaves — grows from the unsourced abandonment motivation (own idea; evidence for it is thin).
- A first-run "root certificate and client trust" wizard that exports a root certificate for Windows and a QR or profile for phones — grows from the Bitwarden and Inedo trust pitfalls (own idea).
- Upgrade flow that records the data folder path and refuses to start on a mismatch — grows from the Jellyfin failure (own idea).

## Questions for the plan
- Will Rampart store CUI evidence, or only compliance metadata? — why it matters: storing CUI makes it a CUI Asset assessed against all 110 requirements ([170.19](https://www.law.cornell.edu/cfr/text/32/170.19)) — options: metadata only / optional encrypted CUI evidence / CUI evidence by default.
- What is the author's role when helping a shop remotely? — why it matters: handling SPD or CUI makes the author an ESP that the shop must document, with a CRM ([170.19](https://www.law.cornell.edu/cfr/text/32/170.19)) — options: no access / screen-share only / standing remote access with a written CRM.
- Is the SSP/POA&M content CUI? — why it matters: I found no authoritative source, and it decides how backups and USB media are handled — options: ask a C3PAO or Cyber AB / treat as sensitive and encrypt everything / treat as non-CUI by default.
- Which HTTPS trust model? — why it matters: public CAs will not issue for a local-only hostname (not verified by a fetched page), and self-signed needs manual client trust ([Bitwarden](https://bitwarden.com/en-gb/help/certificates/)) — options: Rampart-generated private CA with a client install step / shop supplies its own certificate / public DNS name with a public certificate.
- How hard should the installer fight stale data folders on upgrade? — why it matters: the Jellyfin failure came from a mismatched data folder ([Jellyfin forum](https://forum.jellyfin.org/t-recovering-server-after-failed-upgrade-attempt)) — options: fixed data path under ProgramData / path recorded in a registry key / user-selectable.
- Does the Phase 2 pause change the product pitch? — why it matters: Level 2 (Self) designations are still allowed, and affirmations still apply ([Secureframe](https://secureframe.com/blog/cmmc-small-business.md)) — options: target self-assessment shops now / wait for the review outcome.

## Suspect pages
- none

## Sources
- 32 CFR 170.19 (Cornell LII) — https://www.law.cornell.edu/cfr/text/32/170.19 — undated
- The CMMC Affordability Gap (PreVeil) — https://www.preveil.com/blog/the-cmmc-affordability-gap/ — 2026
- Secureframe, CMMC scope — https://secureframe.com/blog/cmmc-scope.md — undated
- Secureframe, CMMC for Small Business — https://secureframe.com/blog/cmmc-small-business.md — 2026
- Washington Technology, "The real reason CMMC costs are shocking companies" — https://washingtontechnology.com/opinion/2026/05/real-reason-cmmc-costs-are-shocking-companies/413641/ — 2026-05
- Kiteworks, CMMC compliance software for small defense contractors — https://www.kiteworks.com/cmmc-compliance/cmmc-compliance-software-small-defense-contractors/ — 2026
- Bitwarden, certificates (self-host) — https://bitwarden.com/en-gb/help/certificates/ — undated
- Inedo, Configuring HTTPS on Windows — https://docs.inedo.com/docs/installation-windows-https-support — undated
- Jellyfin forum, recovering server after failed upgrade — https://forum.jellyfin.org/t-recovering-server-after-failed-upgrade-attempt — undated
