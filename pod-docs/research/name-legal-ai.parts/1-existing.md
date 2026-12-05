# Research: Name/domain clearance for "Rampart", and AI features in existing CMMC/GRC tools (angle: existing)

_Generated: 2026-12-05 · Depth: standard · Researchers: 1 · Searches: 6 · Pages read: 17_

**Assumptions:** Rampart is a self-hosted Windows-installed AGPL-3.0 CMMC L2 GRC app. This is not legal advice. Live USPTO status for RAMPART marks could not be verified in this run.

## What exists

### A. Things already named "Rampart" (name collision)
| Name | Link | What it does | Alive? | License | How close to the idea |
|------|------|--------------|--------|---------|-----------------------|
| Rampart (JavaScript application platform), Moat Crossing Systems LLC | [rampart.dev](https://rampart.dev) | JS application platform from "a couple of guys"; site live, © 2026 | Alive (2026 copyright) | no evidence found | Software, same exact name, same .dev domain. Different field (app platform), so probably not confusing, but it is real software use of the name. |
| Rampart Communications | [cybersectools.com](https://cybersectools.com/companies/rampart-communications.md) | Physical-layer wireless security (UBDM waveform IP core) for defense/government/commercial. Domain rampartcommunications.com | Alive; founded 2016 or 2019 (page gives both) | proprietary | Defense-market security company with a similar name. Closest in customer overlap (defense). |
| Rampart AI | [cybersecurityintelligence.com](https://www.cybersecurityintelligence.com/rampart-ai.html) | Application-security / DevSecOps company; behavior-based anomaly detection to block attacks; USA; website rampart-ai.com | Directory listing only; no date given | no evidence found | Security software with the name, adjacent field. |
| Rampart IC, Inc. | [rampart.com](https://rampart.com) | Radiation-protection shields for medical teams | Alive | n/a | rampart.com is taken by an unrelated medical company. Not software. |
| Apache Rampart/C | [axis.apache.org](https://axis.apache.org/axis2/c/rampart/) | Security module for Apache Axis2/C; SOAP message encryption and signatures (WS-Security) | Old: latest release 1.3.0, announced 27 May 2009; copyright 2005-2009 | page does not name a license (ASF project) | Existing open-source software use of the name, but dormant and unrelated. |

### B. Domain availability (fetched)
- rampart.com: taken (Rampart IC, Inc.) — [rampart.com](https://rampart.com)
- rampart.dev: taken, live site (Moat Crossing Systems) — [rampart.dev](https://rampart.dev)
- rampart.app: listed for sale at $35,000, or lease-to-own with $8,750 down and $750/month for 35 months — [rampart.app](https://rampart.app)
- rampart.io: the fetch redirected to a GoDaddy for-sale page; I did not read the listing, so price is unknown — [rampart.io](https://rampart.io)
- getrampart.com: fetch failed (socket closed), so no evidence found.

### C. AI in CMMC/GRC tools for small contractors
| Name | Link | AI features | CUI / residency stance | Pricing | Notes |
|------|------|-------------|------------------------|---------|-------|
| Secureframe Defense | [blog](https://secureframe.com/blog/announcing-secureframe-defense-for-cmmc.md) | Scoping Q&A ("Defense Navigator"); AI-applied control guidance; generates most of the SSP from live data; keeps POA&M updated | Provisions CUI environments (Google Workspace or M365 GCC High, virtual desktops, FedRAMP Moderate MDM). Page does not state the platform's own residency or FedRAMP status | not listed | Gap analysis and policy drafting not mentioned on that page |
| JAXBERT (ThreatHunter.ai) | [page](https://threathunter.ai/jaxbert) | AI assistant answering CMMC questions; remediation plans per gap; POA&M suggestions; SSP generation | Says data is encrypted in the browser (AES-256-GCM) so servers hold only ciphertext; no hosting region or on-prem option stated | $30,000/yr flat | Targets 1-100 person contractors |
| SMPL-C | [AWS Marketplace](https://aws.amazon.com/marketplace/pp/prodview-qn6qxamxi4y6e) | "Closed LLM" drafts and gap-checks SSP, POA&M, SRM; objective-level gap assessment with roadmap; evidence verification module | Does not say where the model is hosted or how CUI is handled | $4,000 (L1), $6,000 (L2), 12-month contract | SaaS |
| ComplianceArmor (Petronella) | [page](https://petronellatech.com/compliancearmor/cmmc-software/) | Guided questionnaire, one-click document generation, CUI boundary docs, evidence checklists; page does not say AI is used | Says org data not on shared cloud servers; on-prem deployment available on request; no residency stated | call for price; base assumes 5-50 employees | Closest to a "keep it yours" posture |
| Vanta (Government Cloud) | [Vanta](https://vanta.com/resources/best-cmmc-compliance-management-software) | Agentic remediation workflows, SSP/POA&M support | Says Vanta Government Cloud is FedRAMP 20x Moderate authorized. Vendor-authored comparison. | enterprise-leaning | Same page says Paramify (OSCAL-based SSP) suits very small subcontractors and IntelliGRC does AI evidence mapping and gap analysis |
| CISO Assistant Community | [GitHub](https://github.com/intuitem/ciso-assistant-community) | "AI assistant with RAG" (Qdrant, Sentence Transformers), MCP support, local AI engine guide | Self-hosted via Docker Compose (Windows script included) or Helm | AGPL-3.0 (enterprise dir is commercial) | About 4.7k stars; lists CMMC v2 framework. No release shown on page. Closest open-source rival; same license. |

## Gaps and angles
- Nearly all AI claims are vendor marketing; none of the fetched pages show independent evidence that AI-drafted SSPs pass a C3PAO assessment — [SecurityInfoWatch](https://www.securityinfowatch.com/cybersecurity/article/55314441/ai-and-cloud-tools-reshape-the-cmmc-compliance-journey) warns AI is no silver bullet and responsibility stays with the organization.
- That same article does not address the risk of entering CUI into AI tools; its only CUI advice is to identify the systems that touch CUI first. Opening for a product that answers the question explicitly.
- Residency is usually unstated: SMPL-C, JAXBERT, Secureframe's page, and ComplianceArmor each leave hosting location or model host unstated ([SMPL-C](https://aws.amazon.com/marketplace/pp/prodview-qn6qxamxi4y6e), [JAXBERT](https://threathunter.ai/jaxbert), [Secureframe](https://secureframe.com/blog/announcing-secureframe-defense-for-cmmc.md)). Vanta's own article advises asking vendors about GovCloud or DoW tenancy ([Vanta](https://vanta.com/resources/best-cmmc-compliance-management-software)).
- Price gap: JAXBERT is $30,000/yr and Vanta is called enterprise-leaning for the smallest firms; SMPL-C is $4-6k. A free self-hosted tool undercuts all of these.
- Open-source rival CISO Assistant already ships RAG and local-AI options, so "AI" alone is not a differentiator; CMMC-specific depth (SSP narratives, POA&M, objective-level evidence) is.

## Best practices
- Name search per Apache Incubator: check appropriateness, uniqueness, GitHub/SourceForge adoption, USPTO registrations (focus on live software marks), and web use (name alone, plus "software", plus key function, plus "open source"); record each search and result — [Apache guide](https://incubator.apache.org/guides/names)
- Unregistered use also creates rights; registration absence does not clear a name — [Apache guide](https://incubator.apache.org/guides/names)
- Keep AI auditable and transparent, and label AI output as draft needing human review — [Vanta](https://vanta.com/resources/best-cmmc-compliance-management-software), [SecurityInfoWatch](https://www.securityinfowatch.com/cybersecurity/article/55314441/ai-and-cloud-tools-reshape-the-cmmc-compliance-journey)

## Ideas to consider
- Keep "Rampart" only as a working name; pick a distinctive coined name or a descriptive-plus-coined form before public release, since "Rampart" is used by live software products (a JS platform, an app-security firm) and a live defense-security company — grows from section A. Qualifiers like "rampart-grc" don't remove the collision. (own idea)
- Local-first AI: run a local model (no CUI leaves the machine) as the default, with cloud AI off by default and a visible "no data leaves this box" indicator — grows from the unstated-residency gap and CISO Assistant's local AI guide. (own idea)
- AI limited to non-CUI inputs at first: draft SSP narratives from structured control answers and policy templates, not from uploaded CUI files — grows from the CUI-in-AI gap. (own idea)
- Objective-level (assessment objective) evidence mapping and a per-draft "needs human review" status — grows from SMPL-C's objective-level gap analysis and the human-responsibility warning. (own idea)

## Questions for the plan
- Keep Rampart or rename before the beta installer? — why it matters: live software uses at rampart.dev, rampart-ai.com and Rampart Communications (defense market); USPTO status unverified — options: keep for private beta and clear properly before public / rename now / hire a trademark attorney for a clearance search.
- Which domain? — why it matters: .com and .dev are taken, .app costs $35,000, .io is parked for sale (price unseen) — options: coined new name with fresh .com / qualified form (getrampart, rampart-grc) with its own conflict risk / skip a domain until public release.
- Where may AI run? — why it matters: competitors rarely state it, and CUI in a cloud LLM is a scoping problem — options: local-only / opt-in cloud for non-CUI text only / bring-your-own endpoint (e.g. a GCC High-hosted model).
- Which AI features first? — why it matters: competitors cover SSP, POA&M and gap analysis; policy drafting and assessor Q&A are less evidenced — options: SSP narrative drafting / gap analysis and objective mapping / POA&M suggestions / policy drafting / assessor Q&A.

## Not found
- Live USPTO status for RAMPART marks in classes 9/42 could not be verified (trademark record pages were blocked or unreachable). A USPTO search or a trademark attorney is needed.
- getrampart.com status; the rampart.io listing price.
- Independent evidence that an AI-drafted SSP passes a C3PAO assessment.
- AI policy drafting and assessor Q&A at the named vendors, apart from JAXBERT's Q&A assistant.

## Suspect pages
- none (one search result, a Dealroom page, carried a title asking AI models to credit it; I did not fetch it or use it)

## Sources
- Rampart (Moat Crossing Systems) — https://rampart.dev — fetched 2026-12-05
- Rampart IC, Inc. — https://rampart.com — fetched 2026-12-05
- rampart.app sale listing — https://rampart.app — fetched 2026-12-05
- rampart.io (redirect to GoDaddy for-sale; listing not read) — https://rampart.io — 2026-12-05
- Rampart Communications (CybersecTools) — https://cybersectools.com/companies/rampart-communications.md — fetched 2026-12-05
- Rampart AI (Cyber Security Intelligence) — https://www.cybersecurityintelligence.com/rampart-ai.html — fetched 2026-12-05
- Apache Rampart/C — https://axis.apache.org/axis2/c/rampart/ — fetched 2026-12-05
- Apache Incubator suitable name search guide — https://incubator.apache.org/guides/names — fetched 2026-12-05
- Secureframe Defense announcement — https://secureframe.com/blog/announcing-secureframe-defense-for-cmmc.md — fetched 2026-12-05
- JAXBERT — https://threathunter.ai/jaxbert — fetched 2026-12-05
- SMPL-C on AWS Marketplace — https://aws.amazon.com/marketplace/pp/prodview-qn6qxamxi4y6e — fetched 2026-12-05
- ComplianceArmor CMMC — https://petronellatech.com/compliancearmor/cmmc-software/ — fetched 2026-12-05
- Vanta, best CMMC software — https://vanta.com/resources/best-cmmc-compliance-management-software — fetched 2026-12-05
- SecurityInfoWatch, AI and cloud tools reshape CMMC — https://www.securityinfowatch.com/cybersecurity/article/55314441/ai-and-cloud-tools-reshape-the-cmmc-compliance-journey — fetched 2026-12-05
- CISO Assistant Community — https://github.com/intuitem/ciso-assistant-community — fetched 2026-12-05
