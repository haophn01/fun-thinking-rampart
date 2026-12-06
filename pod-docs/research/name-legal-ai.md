# Research: Rampart name and domain, public legal setup, and AI features for a CMMC tool

_Generated: 2026-12-05 · Depth: standard · Researchers: 3 · Searches: 20 · Pages read: 32_

**Assumptions:** Rampart is an AGPL-3.0, self-hosted, Windows-installed CMMC Level 2 GRC app by a US-based solo developer. The public release is on hold. The next plan is a beta installer the developer runs on their own machine. The app uses standard published cryptography. Uploaded evidence and SSP text may contain CUI, so the safe default is that no AI call leaves the PC. Nothing here is legal advice. Live USPTO status for RAMPART marks was not verified by any angle.

## What exists

### A. Things already named "Rampart"
| Name | Link | What it does | Alive? (last release · stars · users) | License | How close to the idea |
|------|------|--------------|---------------------------------------|---------|-----------------------|
| Rampart (JS application platform), Moat Crossing Systems LLC | [rampart.dev](https://rampart.dev) | JavaScript application platform | Alive (site shows 2026 copyright) | no evidence found | Same exact name in software, same field family (software). Different purpose, but a real software use. |
| Rampart Communications | [cybersectools](https://cybersectools.com/companies/rampart-communications.md) | Physical-layer wireless security for defense, government and commercial | Alive; founded 2016 or 2019 (page gives both) | proprietary | Closest customer overlap (defense market). |
| Rampart AI | [cybersecurityintelligence](https://www.cybersecurityintelligence.com/rampart-ai.html) | Application-security / DevSecOps anomaly detection | Directory listing only, no date | no evidence found | Security software with the name. |
| Rampart IC, Inc. | [rampart.com](https://rampart.com) | Radiation-protection shields for medical teams | Alive | n/a | Holds rampart.com. Not software. |
| Apache Rampart/C | [axis.apache.org](https://axis.apache.org/axis2/c/rampart/) | WS-Security module for Axis2/C | Dormant; 1.3.0 announced 27 May 2009 | page does not name a license | Unrelated. |

### B. Domain availability (fetched)
- rampart.com: taken (Rampart IC) — [rampart.com](https://rampart.com)
- rampart.dev: taken, live site — [rampart.dev](https://rampart.dev)
- rampart.app: for sale at $35,000, or lease-to-own with $8,750 down and $750/month for 35 months — [rampart.app](https://rampart.app)
- rampart.io: redirected to a GoDaddy for-sale page; listing not read, price unknown — [rampart.io](https://rampart.io)
- getrampart.com: fetch failed, so no evidence found.

### C. AI in CMMC/GRC tools for small contractors
| Name | Link | AI features | CUI / residency stance | Pricing | License · notes |
|------|------|-------------|------------------------|---------|-----------------|
| Secureframe Defense | [blog](https://secureframe.com/blog/announcing-secureframe-defense-for-cmmc.md) | Scoping Q&A, AI control guidance, generates most of the SSP from live data, keeps POA&M updated | Provisions CUI environments (Google Workspace or M365 GCC High, virtual desktops, FedRAMP Moderate MDM). Platform's own residency not stated | not listed | SaaS |
| JAXBERT (ThreatHunter.ai) | [page](https://threathunter.ai/jaxbert) | CMMC Q&A assistant, remediation plans, POA&M suggestions, SSP generation | Says data is encrypted in the browser (AES-256-GCM) so servers hold ciphertext; no hosting region or on-prem option stated | $30,000/yr flat | SaaS, 1-100 person contractors |
| SMPL-C | [AWS Marketplace](https://aws.amazon.com/marketplace/pp/prodview-qn6qxamxi4y6e) | "Closed LLM" drafts and gap-checks SSP, POA&M, SRM; objective-level gap assessment; evidence verification | Model host and CUI handling not stated | $4,000 (L1), $6,000 (L2), 12 months | SaaS |
| ComplianceArmor (Petronella) | [page](https://petronellatech.com/compliancearmor/cmmc-software/) | Questionnaire, document generation, CUI boundary docs, evidence checklists; page does not say AI is used | Says data not on shared cloud servers; on-prem on request | call for price | Closest to a "keep it yours" posture |
| Vanta (Government Cloud) | [Vanta](https://vanta.com/resources/best-cmmc-compliance-management-software) | Agentic remediation, SSP/POA&M support | Says Vanta Government Cloud is FedRAMP 20x Moderate authorized (vendor-authored page) | enterprise-leaning | Same page says Paramify (OSCAL-based SSP) suits very small subcontractors and IntelliGRC does AI evidence mapping |
| CISO Assistant Community | [GitHub](https://github.com/intuitem/ciso-assistant-community) | "AI assistant with RAG" (Qdrant, Sentence Transformers), MCP support, local AI guide | Self-hosted via Docker Compose (Windows script) or Helm | AGPL-3.0 (enterprise dir commercial); about 4.7k stars; lists CMMC v2; no release shown | Closest open-source rival, same license |

### D. Building blocks for AI
| Name | Link | What it does | Alive? | License | How close |
|------|------|--------------|--------|---------|-----------|
| Ollama, CPU-only local models | [itsfoss](https://itsfoss.com/testing-local-llms-without-gpu) | Runs small models on an ordinary PC with no GPU | Test on an old i5 laptop, 12 GB RAM. Release and star data: no evidence found | no evidence found | Best fit for "no CUI leaves the PC". Speed is the limit. |
| Azure OpenAI in Azure Government | [MS Learn](https://learn.microsoft.com/en-us/azure/ai-foundry/openai/azure-government) | Hosted GPT models in usgovarizona and usgovvirginia; a "USGov datazone" deployment keeps traffic in Azure Government | Page updated 2026-10-19; lists gpt-5.6, gpt-5.1, gpt-4.1, gpt-4.1-mini, o3-mini, gpt-4o, embeddings | Commercial | Real option for a shop already in Azure Government |
| Azure OpenAI FedRAMP High and DoD IL4/IL5 | [MS blog, 2024-08-12](https://devblogs.microsoft.com/azuregov/azure-openai-fedramp-high-for-government) | Service within Azure Government FedRAMP High; DISA approved at IL4 and IL5. Only GPT-4o is named | Editor's note 2024-09-03 | n/a | Compliance basis for a CUI-capable cloud path |
| OWASP LLM01:2025 and injection cheat sheet | [LLM01](https://genai.owasp.org/llmrisk/llm01-prompt-injection/), [cheat sheet](https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html) | Defensive guidance for prompt injection | Current | n/a | Design baseline for evidence-file safety |

Measured CPU speeds on one old laptop (i5, 12 GB, Ollama), from [itsfoss](https://itsfoss.com/testing-local-llms-without-gpu):

| Model | Tokens per second |
|---|---|
| Qwen 3 0.6B | ~34-36 |
| Gemma 3 1B | ~18.6 |
| Granite 4 3B | ~8.5-9 |
| Phi 4 Mini 3.8B | ~6.9 |
| Ministral 3 8B | ~3.2 |

### E. Contribution mechanisms (reference)
| Name | Link | What it does | Alive? | License | How close |
|------|------|--------------|--------|---------|-----------|
| DCO (Linux Foundation) | [page](https://bestpractices.linuxfoundation.org/ip/contribution-mechanisms-dco.html) | Per-commit `Signed-off-by` certification | Current | n/a | Fits a solo AGPL project |

## Gaps and angles
- Name: "Rampart" is in live software use (a JS platform, an app-security firm) and by a live defense-security company. Domains .com and .dev are taken, .app costs $35,000, and .io is parked for sale. — [rampart.dev](https://rampart.dev), [rampart.com](https://rampart.com), [rampart.app](https://rampart.app), [Rampart Communications](https://cybersectools.com/companies/rampart-communications.md)
- Registration absence does not clear a name, because unregistered use also creates rights. — [Apache guide](https://incubator.apache.org/guides/names)
- RAMPART marks in software classes appear in search results, but no record could be fetched, so owners, goods and status are unverified. — angles disagree: none; both name angles hit blocked or failed USPTO pages.
- Nearly all vendor AI claims are marketing. No fetched page shows independent evidence that an AI-drafted SSP passes a C3PAO assessment; one article warns AI is no silver bullet and responsibility stays with the organization. — [SecurityInfoWatch](https://www.securityinfowatch.com/cybersecurity/article/55314441/ai-and-cloud-tools-reshape-the-cmmc-compliance-journey)
- Residency is usually unstated at SMPL-C, JAXBERT, Secureframe and ComplianceArmor. Vanta's article advises asking vendors about GovCloud tenancy. — [SMPL-C](https://aws.amazon.com/marketplace/pp/prodview-qn6qxamxi4y6e), [JAXBERT](https://threathunter.ai/jaxbert), [Secureframe](https://secureframe.com/blog/announcing-secureframe-defense-for-cmmc.md), [Vanta](https://vanta.com/resources/best-cmmc-compliance-management-software)
- Price: JAXBERT is $30,000/yr, SMPL-C $4-6k, and Vanta is enterprise-leaning. A free self-hosted tool undercuts all of them. The open-source rival CISO Assistant already ships RAG and local AI, so "AI" alone is not a differentiator. — [JAXBERT](https://threathunter.ai/jaxbert), [CISO Assistant](https://github.com/intuitem/ciso-assistant-community)
- CPU-only local models are slow. The 3-4B models ran at about 7-9 tok/s on the test laptop and the 8B at about 3 tok/s. The author calls 15-30 tok/s responsive and 3-5 tok/s workable but slow. By arithmetic on those rates, a 300-word narrative (about 400 tokens) takes roughly 45-60 s at 7-9 tok/s: fine for background jobs, not live chat. — [itsfoss](https://itsfoss.com/testing-local-llms-without-gpu)
- The only models the test author recommends for daily CPU use are 1-2B, likely too small to trust for compliance wording. Quality on NIST text: no evidence found.
- Cloud CUI path: a provider handling CUI must be FedRAMP Moderate or equivalent under DFARS 252.204-7012. "Equivalent" means all 323 controls with zero findings, assessed by a 3PAO. The contractor must endorse the use, confirm an incident response plan, and report compromises. — [CSA 2024](https://cloudsecurityalliance.org/blog/2024/09/19/fedramp-moderate-equivalency-for-cloud-service-providers-explained). A second source says the provider needs FedRAMP Moderate or High authorization, or a 3PAO assessment of 100% of Moderate controls with POA&Ms closed and annual reassessment. — [Crowell](https://www.crowell.com/en/insights/client-alerts/no-longer-cloudy-dod-issues-new-guidance-on-fedramp-moderate-equivalency-cloud-security-requirements)
- CSA says CMMC does not name AI, but an AI service that processes, stores or sends CUI is cloud usage under 32 CFR Part 170. It calls uploading CUI to a non-FedRAMP public AI "a direct compliance violation" and warns AI logs and telemetry may themselves hold CUI. It is secondary commentary, not DoD guidance. — [CSA 2026](https://cloudsecurityalliance.org/blog/2026/01/23/securing-ai-in-cmmc-level-2-environments-a-strategic-guide-for-cisos-and-cloud-security-engineers)
- Azure Government: the CSA 2026 piece names Azure OpenAI in Azure Government as a qualifying kind of option, but Microsoft's FedRAMP High post names only GPT-4o. Whether newer models (such as gpt-5.6) are covered, how a small shop gets an Azure Government tenant, and the cost: no evidence found. — [MS blog](https://devblogs.microsoft.com/azuregov/azure-openai-fedramp-high-for-government)
- Prompt injection has no known complete fix; OWASP says it is "unclear if there are fool-proof methods of prevention", and RAG and fine-tuning don't fully mitigate it. — [OWASP LLM01](https://genai.owasp.org/llmrisk/llm01-prompt-injection/). OWASP 2025 also lists sensitive information disclosure (LLM02), improper output handling (LLM05), excessive agency (LLM06), system prompt leakage (LLM07) and misinformation (LLM09). — [HackerOne](https://www.hackerone.com/blog/owasp-top-10-llms-2025-how-genai-risks-are-evolving)
- Export control: since the 29 March 2021 rule, the BIS/NSA email is no longer required for publicly available encryption source code unless it implements non-standard cryptography. — [Goodwin](https://www.goodwinlaw.com/en/insights/publications/2021/03/03_31-spring-cleaning-us-department-of-commerce). — angles disagree: part 3 found BIS's own page still says such code is not subject to the EAR "once an email notification is sent under 742.15(b)", while Goodwin says it is no longer needed; the BIS page may be stale. The same BIS page says an item is not publicly available just because it calls open-source code, so the installer bundle (PostgreSQL and other binaries) must be assessed as a whole. — [BIS](https://www.bis.gov/learn-support/encryption-controls/encryption-items-not-subject-to-ear)
- Visual C++ runtime: Microsoft says redistribution of the Redistributable package, merge modules and binaries is limited to licensed Visual Studio users under Microsoft Software License Terms, and recommends running the redistributable package as a prerequisite rather than copying DLLs. Merge modules are deprecated. Whether the developer's setup qualifies: no evidence found. — [Microsoft Learn](https://learn.microsoft.com/en-us/cpp/windows/redistributing-visual-cpp-files)
- DCO vs CLA: the DCO is not a contract or a licence, and follows "inbound == outbound", which may limit later relicensing. — [Linux Foundation](https://bestpractices.linuxfoundation.org/ip/contribution-mechanisms-dco.html). A CLA "may also give the project the right to relicense the work later", though CLAs are not standardized. — [opensource.com](https://opensource.com/article/18/3/cla-vs-dco-whats-difference). Confirm with counsel before taking outside contributions.
- No evidence found at all for: warranty-disclaimer wording (AGPL sections 15-16 were not retrieved), trademark policy templates, ITAR/EAR treatment of AI services, website privacy and terms requirements, whether to form an LLC.

## Best practices
- Run a name search per Apache's guide: check appropriateness, uniqueness, GitHub/SourceForge adoption, USPTO registrations (live software marks), and web use (name alone, plus "software", plus key function, plus "open source"); record each search and result. — [Apache guide](https://incubator.apache.org/guides/names)
- Label AI output as draft needing human review, and keep AI auditable and transparent. — [Vanta](https://vanta.com/resources/best-cmmc-compliance-management-software), [SecurityInfoWatch](https://www.securityinfowatch.com/cybersecurity/article/55314441/ai-and-cloud-tools-reshape-the-cmmc-compliance-journey)
- Treat any AI service that could see CUI as a cloud provider needing FedRAMP Moderate or equivalent, and check the FedRAMP Marketplace rather than trusting a parent platform's claim. — [Crowell](https://www.crowell.com/en/insights/client-alerts/no-longer-cloudy-dod-issues-new-guidance-on-fedramp-moderate-equivalency-cloud-security-requirements), [CSA 2026](https://cloudsecurityalliance.org/blog/2026/01/23/securing-ai-in-cmmc-level-2-environments-a-strategic-guide-for-cisos-and-cloud-security-engineers)
- Treat every uploaded evidence file as untrusted data: keep it apart from instructions and label it, but don't rely on the label ("labeling alone does not enforce that boundary"). — [OWASP cheat sheet](https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html)
- Enforce least privilege in code, not the prompt: no write tools for the model, narrow AI credentials, extended functions in application code. — [OWASP LLM01](https://genai.owasp.org/llmrisk/llm01-prompt-injection/), [cheat sheet](https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html)
- Require human approval before AI output becomes a record, based on the specific operation, target and arguments, and check the approved action is the one executed. — [OWASP cheat sheet](https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html)
- Validate output with deterministic code: fixed format, source citations that are checked, render as plain text (not HTML or markdown with images) to block exfiltration markup, and score groundedness. — [OWASP LLM01](https://genai.owasp.org/llmrisk/llm01-prompt-injection/), [cheat sheet](https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html)
- Screen documents before the model sees them: compare rendered text with extracted text to find hidden text, and send flagged files to human review. Pattern matching alone misses many injections. — [OWASP cheat sheet](https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html)
- Test with injection payloads placed in the file channel, using dummy data, including phrasings that avoid obvious keywords; log security decisions without storing secrets. — [OWASP cheat sheet](https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html)
- If cloud is allowed, pick a deployment that stays in-boundary, such as Azure Government's USGov datazone. — [MS Learn](https://learn.microsoft.com/en-us/azure/ai-foundry/openai/azure-government)
- Install the VC++ runtime through Microsoft's redistributable package as a prerequisite, skipping it if a newer one is installed. — [Microsoft Learn](https://learn.microsoft.com/en-us/cpp/windows/redistributing-visual-cpp-files)
- Use `git commit -s` sign-offs with a DCO check bot for contributions. — [Linux Foundation](https://bestpractices.linuxfoundation.org/ip/contribution-mechanisms-dco.html)

## Ideas to consider
All are my own unless a link is given.
- Keep "Rampart" only as a working name for the private beta, and pick a distinctive coined name before public release. Qualifiers like "rampart-grc" don't remove the collision. — grows from the name collisions in section A. (own idea)
- Local-first AI as default with cloud off, plus a visible "no data leaves this box" indicator. — grows from the unstated-residency gap and CISO Assistant's local AI guide. (own idea)
- AI modes Off / Local only / Cloud, admin-only and off by default, each showing what it sends. Cloud mode is bring-your-own endpoint (the shop's own FedRAMP Moderate endpoint such as Azure Government, or a local model) so the project never relays customer data. — grows from the CSA and Crowell findings. (own idea)
- Build on an Ollama-compatible endpoint (a URL setting) so the same code can later point at Azure Government. — grows from the CPU speed data and the Azure Government model list. (own idea)
- Run AI work as background jobs ("draft all narratives overnight") with a review queue, not a chat box. — grows from the CPU speed gap. (own idea)
- First-run speed test that measures tok/s and recommends a model size. — grows from the spread in CPU results. (own idea)
- Prompts contain only the NIST requirement text, assessment objectives, and the shop's short structured answers. No raw uploaded files by default; show a preview of the exact payload before anything is sent. — grows from the CUI-in-AI gap. (own idea)
- Every AI draft carries a visible "AI draft, not reviewed" status, model name, prompt version and source requirement IDs; block export until a person accepts it. Never let AI change a control status or mark an objective met. — grows from human-approval practice and OWASP LLM06/LLM09. (own idea)
- Use the model only to propose a requirement-to-file evidence link, which a person confirms; this matches the objective-level mapping competitors offer. — grows from SMPL-C. (own idea)
- A CUI marking and pattern check before any text goes to a cloud mode, blocked by default. — grows from the CSA warning. (own idea)
- Ship pre-written plain-words help for each requirement as static text, so the first beta needs no model. (own idea)
- A small injection test set (poisoned PDFs and DOCX files with hidden text) in CI. — grows from OWASP's testing advice and the CI-required preference. (own idea)
- Label AI output and the app, installer, README and site with a "no guarantee of certification" disclaimer in addition to AGPL sections 15-16. (own idea)
- Ship an installer THIRD-PARTY-NOTICES file listing bundled components and their licences; whether source archives are required is unverified (see Not found). (own idea)
- Keep the public release held until the name check and the legal list are done. (own idea)

## Questions for the plan
- Keep Rampart or rename before the public release? — why it matters: live software uses at rampart.dev, rampart-ai.com and Rampart Communications (defense market); USPTO status unverified — options: keep for the private beta and clear properly before public / rename now / hire a trademark attorney for a clearance search.
- Which domain? — why it matters: .com and .dev are taken, .app is $35,000, .io is parked at an unseen price — options: coined new name with fresh .com / qualified form (getrampart, rampart-grc) with its own conflict risk / no domain until public release.
- Will AI calls ever carry CUI? — why it matters: any CUI path needs a FedRAMP Moderate-equivalent provider and contractor duties (CSA, Crowell); no DoD source found addresses non-CUI use of a commercial API, and a shop's SSP text may itself contain CUI — options: local only / local plus BYO FedRAMP endpoint (such as Azure Government) / local plus any OpenAI-compatible endpoint behind a CUI warning and non-CUI gate.
- Does the installer bundle Ollama and a model, or detect and link to one? — why it matters: model files are about 0.5-6 GB in the test, and bundling a runtime brings in license and update questions not researched — options: bundle / detect and guide / separate optional add-on installer.
- Will uploaded evidence be sent to the model at all? — why it matters: it is the main injection path and the main CUI leak path — options: never raw files, only extracted fields / text excerpts with screening and preview / full file text in local mode only.
- Which AI features first, and what is the quality bar? — why it matters: competitors cover SSP, POA&M and gap analysis; at 3-8 tok/s mapping across many requirements is slow, and quality of small models on compliance writing has no evidence found — options: narrative drafts only / drafts plus POA&M suggestions / all, with slow ones queued; and test candidate models on real SSP examples first / ship a 3-4B default with clear labels / cloud only for quality-sensitive features.
- What is the grounding source and who maintains it? — why it matters: NIST says the PDFs are authoritative for 800-171 requirements and lists a Rev 2 assessment-procedures CSV and spreadsheet as supplemental — options: ship the requirement and objective text already in the app / import from NIST's supplemental CSV / verify other official machine-readable sources before choosing.
- Customer toggle or locked off for CUI-heavy installs? — why it matters: an AI provider that touches CUI may bring the provider rules into play — options: per-install admin toggle / a policy file the shop's compliance owner signs / off until a human reads and accepts a notice.
- DCO or CLA? — why it matters: DCO alone may limit later relicensing, while a CLA may grant that right — options: DCO only / CLA (keeps a commercial option) / no outside contributions for now.
- Does the crypto count as standard? — why it matters: non-standard cryptography still needs the BIS/NSA notice, and the BIS page and Goodwin differ — options: confirm in the current eCFR and document / get export counsel to confirm / send the notice as a precaution.
- How will the VC++ runtime be supplied? — why it matters: Microsoft limits redistribution to licensed Visual Studio users and recommends the prerequisite package — options: bundle the official redistributable and run it silently / link to Microsoft's download / statically link the runtime.
- Form an LLC before the public release or before the first paid customer? — why it matters: no evidence found; paying customers on a compliance tool raise liability exposure (the project's memory notes say there are paying customers) — options: LLC plus E&O/cyber insurance review with a lawyer / stay sole proprietor with disclaimers.
- What does the website collect, and which terms and privacy policy does it need? — why it matters: no evidence found — options: static site with no tracking / basic policy / counsel-drafted terms.

## Not found
- Live USPTO status for RAMPART marks (classes 9/42); trademark record pages were blocked or unreachable (Justia and uspto.report returned 403).
- getrampart.com status; the rampart.io listing price.
- Independent evidence that an AI-drafted SSP passes a C3PAO assessment.
- AI policy drafting and assessor Q&A at the named vendors, apart from JAXBERT's Q&A assistant.
- Quality of 1-4B local models on NIST/SSP compliance text.
- How a small shop obtains an Azure Government tenant, the cost, and whether newer models (such as gpt-5.6) fall under FedRAMP High.
- Current Ollama release and star data; Ollama and model licensing for bundling.
- Warranty-disclaimer wording, trademark policy templates, ITAR/EAR treatment of AI services, website privacy and terms requirements, LLC advice.
- Whether the developer's build qualifies as a licensed Visual Studio user for VC++ redistribution; the Microsoft licence text itself.
- Unverified lead: LGPL DLL source-offer rules (libintl, libiconv). Secondary sources only, and the licence text could not be fetched. Confirm in the LGPL text and check each bundled DLL's version.
- Unverified lead: newer-CPU speeds of 15-40 tok/s (3B) and 5-15 tok/s (8B) from a search roundup that was never fetched.
- Unverified lead: using `ollama run <model> --verbose` to report eval rate for benchmarking.
- Unverified lead: a DoD scoping-table note that a non-CUI provider is not an ESP.
- Unverified lead: current status of an official OSCAL catalog for 800-171 Rev 2 and of NIST SP 800-171A (the status page returned HTTP 503).
- Unverified lead: whether a private beta installer run only on the developer's own machine triggers the LGPL and VC++ terms (not tested by any fetched source).

## Suspect pages
- none (a Dealroom search result carried a title asking AI models to credit it; it was not fetched or used)

## Sources
- Rampart (Moat Crossing Systems) — https://rampart.dev — 2026-12-05
- Rampart IC, Inc. — https://rampart.com — 2026-12-05
- rampart.app sale listing — https://rampart.app — 2026-12-05
- rampart.io (redirect to GoDaddy for-sale; listing not read) — https://rampart.io — 2026-12-05
- Rampart Communications (CybersecTools) — https://cybersectools.com/companies/rampart-communications.md — 2026-12-05
- Rampart AI (Cyber Security Intelligence) — https://www.cybersecurityintelligence.com/rampart-ai.html — 2026-12-05
- Apache Rampart/C — https://axis.apache.org/axis2/c/rampart/ — 2026-12-05
- Apache Incubator suitable name search guide — https://incubator.apache.org/guides/names — 2026-12-05
- Secureframe Defense announcement — https://secureframe.com/blog/announcing-secureframe-defense-for-cmmc.md — 2026-12-05
- JAXBERT — https://threathunter.ai/jaxbert — 2026-12-05
- SMPL-C on AWS Marketplace — https://aws.amazon.com/marketplace/pp/prodview-qn6qxamxi4y6e — 2026-12-05
- ComplianceArmor CMMC — https://petronellatech.com/compliancearmor/cmmc-software/ — 2026-12-05
- Vanta, best CMMC software — https://vanta.com/resources/best-cmmc-compliance-management-software — 2026-12-05
- SecurityInfoWatch, AI and cloud tools reshape CMMC — https://www.securityinfowatch.com/cybersecurity/article/55314441/ai-and-cloud-tools-reshape-the-cmmc-compliance-journey — 2026-12-05
- CISO Assistant Community — https://github.com/intuitem/ciso-assistant-community — 2026-12-05
- Can You Run LLMs Locally Without a GPU? (It's FOSS) — https://itsfoss.com/testing-local-llms-without-gpu — undated
- Foundry Models sold by Azure in Azure Government (Microsoft Learn) — https://learn.microsoft.com/en-us/azure/ai-foundry/openai/azure-government — 2026-10-19
- Azure OpenAI Service is FedRAMP High (Azure Government blog) — https://devblogs.microsoft.com/azuregov/azure-openai-fedramp-high-for-government — 2024-08-12
- LLM01:2025 Prompt Injection (OWASP GenAI) — https://genai.owasp.org/llmrisk/llm01-prompt-injection/ — 2025
- LLM Prompt Injection Prevention Cheat Sheet (OWASP) — https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html — undated
- FedRAMP Moderate Equivalency for Cloud Service Providers Explained (CSA) — https://cloudsecurityalliance.org/blog/2024/09/19/fedramp-moderate-equivalency-for-cloud-service-providers-explained — 2024-09-19
- Securing AI in CMMC Level 2 Environments (CSA) — https://cloudsecurityalliance.org/blog/2026/01/23/securing-ai-in-cmmc-level-2-environments-a-strategic-guide-for-cisos-and-cloud-security-engineers — 2026-01-23
- No Longer Cloudy: DoD Issues New Guidance on FedRAMP Moderate Equivalency (Crowell) — https://www.crowell.com/en/insights/client-alerts/no-longer-cloudy-dod-issues-new-guidance-on-fedramp-moderate-equivalency-cloud-security-requirements — undated
- Spring Cleaning: Commerce Eliminates Certain Reporting Requirements for Encryption Software (Goodwin) — https://www.goodwinlaw.com/en/insights/publications/2021/03/03_31-spring-cleaning-us-department-of-commerce — 2021-03-31
- Encryption items NOT Subject to the EAR (BIS) — https://www.bis.gov/learn-support/encryption-controls/encryption-items-not-subject-to-ear — undated
- Redistribute Visual C++ Files (Microsoft Learn) — https://learn.microsoft.com/en-us/cpp/windows/redistributing-visual-cpp-files — 2026-04-13
- The OWASP Top 10 for LLMs 2025 (HackerOne) — https://www.hackerone.com/blog/owasp-top-10-llms-2025-how-genai-risks-are-evolving — undated
- Developer Certificate of Origin (Linux Foundation) — https://bestpractices.linuxfoundation.org/ip/contribution-mechanisms-dco.html — undated
- CLA vs. DCO: What's the difference? (opensource.com) — https://opensource.com/article/18/3/cla-vs-dco-whats-difference — 2018-03
