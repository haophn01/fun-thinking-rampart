# Research: Building AI features for Rampart (angle: building)

_Generated: 2026-12-05 · Depth: standard · Researchers: 1 · Searches: 6 · Pages read: 6_

**Assumptions:** Rampart's uploaded evidence and the shop's SSP text may contain CUI or security protection data, so the safe default is "no AI call leaves the PC". The AI settings are admin-only and off by default. The "What exists" table lists building blocks (model options and the guidance behind them), not competing products, because the brief asked how to build. A fetch of the NIST SP 800-171A status page failed (HTTP 503), so claims about its status are `no evidence found`.

## What exists
| Name | Link | What it does | Alive? (last release · stars · users) | License | How close to the idea |
|------|------|--------------|---------------------------------------|---------|-----------------------|
| Ollama, CPU-only local models | [itsfoss test](https://itsfoss.com/testing-local-llms-without-gpu) | Runs small models on an ordinary PC with no GPU, and falls back to CPU on its own. | Test used an old i5 laptop with 12 GB RAM. Ollama release and star data: no evidence found. | no evidence found | Best fit for the no-CUI-leaves-the-PC default. Speed is the limit. |
| Azure OpenAI in Azure Government | [MS Learn model list](https://learn.microsoft.com/en-us/azure/ai-foundry/openai/azure-government) | Hosted GPT models in the usgovarizona and usgovvirginia regions. A "USGov datazone" standard deployment keeps traffic inside Azure Government. | The page was updated 2026-10-19. It lists gpt-5.6 (sol, terra, luna), gpt-5.1, gpt-4.1, gpt-4.1-mini, o3-mini, gpt-4o and embeddings. | Commercial service | A real option for a shop that is already in Azure Government. It is not a default for a small shop. |
| FedRAMP High and DoD IL4/IL5 status of Azure OpenAI | [Microsoft Azure Government blog, 2024-08-12](https://devblogs.microsoft.com/azuregov/azure-openai-fedramp-high-for-government) | Azure OpenAI is a service within the Azure Government FedRAMP High authorization. DISA approved it within DoD IL4 and IL5. Only GPT-4o is named. | Dated 2024-08-12, with an editor's note of 2024-09-03. | n/a | The compliance basis for a CUI-capable cloud path. The post names GPT-4o only. Coverage of newer models: no evidence found. |
| Commercial APIs with no CUI | no source fetched | Hosted models used only on non-CUI input. | no evidence found | no evidence found | Fits "plain-words help" and policy templates only. |
| OWASP LLM01:2025 and the OWASP injection cheat sheet | [OWASP LLM01](https://genai.owasp.org/llmrisk/llm01-prompt-injection/), [cheat sheet](https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html) | Defensive guidance for prompt injection. | Current pages. | n/a | The design baseline for evidence-file safety. |

Measured CPU speeds on one old laptop (i5, 12 GB, Ollama), from [itsfoss](https://itsfoss.com/testing-local-llms-without-gpu):

| Model | Tokens per second |
|---|---|
| Qwen 3 0.6B | ~34–36 |
| Gemma 3 1B | ~18.6 |
| Granite 4 3B | ~8.5–9 |
| Phi 4 Mini 3.8B | ~6.9 |
| Ministral 3 8B | ~3.2 |

A search-result roundup (not fetched, so a lead only) put 3B models at roughly 15–40 tok/s and 8B models at about 5–15 tok/s on newer CPUs. The fetched test is the harder number, and it is the low end.

## Gaps and angles
- CPU-only local models are slow. The 3–4B models that could write coherent SSP prose ran at about 7–9 tok/s on the test laptop, and the 8B model at about 3 tok/s. The author calls 15–30 tok/s responsive and 3–5 tok/s workable but slow. A 300-word narrative (roughly 400 tokens) would take about 45–60 s at 7–9 tok/s. This suits "generate in the background and review later", not live chat. The estimate is my arithmetic on the cited rates. — [itsfoss](https://itsfoss.com/testing-local-llms-without-gpu)
- The only models the test author recommends for daily CPU use are 1–2B, which is too small to trust for compliance wording. Quality against the NIST text: no evidence found.
- A cloud CUI path carries real obligations. A cloud provider that handles CUI must be FedRAMP Moderate or equivalent under DFARS 252.204-7012. "Equivalent" means all 323 controls with zero control findings, assessed by a 3PAO. The contractor must endorse the use, confirm the provider has an incident response plan, and report compromises. A Rampart shop can't satisfy this by pasting an API key. — [CSA](https://cloudsecurityalliance.org/blog/2024/09/19/fedramp-moderate-equivalency-for-cloud-service-providers-explained)
- Azure Government OpenAI is available as a deployment type, but how a small shop gets an Azure Government tenant, and what it costs, is `no evidence found`. Whether the FedRAMP High authorization covers each newer model, such as gpt-5.6, is also `no evidence found`. The blog names only GPT-4o. — [MS blog](https://devblogs.microsoft.com/azuregov/azure-openai-fedramp-high-for-government)
- Prompt injection has no known complete fix. OWASP says it is "unclear if there are fool-proof methods of prevention", and that RAG and fine-tuning don't fully mitigate it. — [OWASP LLM01](https://genai.owasp.org/llmrisk/llm01-prompt-injection/)
- Source text for grounding: NIST says the PDFs are authoritative for the 800-171 requirements, and a Rev 2 assessment-procedures CSV and spreadsheet are listed as supplemental. I couldn't confirm a current official OSCAL catalog for 800-171 Rev 2, or the 800-171A status. — `no evidence found` (search snippets only, unfetched)

## Best practices
- Treat every uploaded evidence file as untrusted data. Keep it apart from the instructions, label it, and don't rely on the label alone. OWASP's cheat sheet says "labeling alone does not enforce that boundary". — [OWASP cheat sheet](https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html)
- Enforce least privilege in code, not in the prompt. The model should have no tools that write data. Give the AI its own narrow credentials, and put extended functions in application code. — [OWASP LLM01](https://genai.owasp.org/llmrisk/llm01-prompt-injection/), [cheat sheet](https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html)
- Require human approval before any AI output becomes a record. The cheat sheet says approval should be based on the specific operation, target and arguments, and should check that the approved action is the one executed. Applied here, that means a draft SSP narrative is a suggestion until a person accepts it. — [OWASP cheat sheet](https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html)
- Validate output with deterministic code. Fix the output format, ask for source citations, and check them. Treat the output as untrusted, and render it as plain text rather than HTML or markdown with images, to block exfiltration markup. Score groundedness (the RAG Triad). — [OWASP LLM01](https://genai.owasp.org/llmrisk/llm01-prompt-injection/), [cheat sheet](https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html)
- Screen documents before the model sees them. Compare rendered text with extracted text to find hidden text, and send flagged or partly unreadable files to human review. Pattern matching alone misses many injections. — [OWASP cheat sheet](https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html)
- Test with injection payloads placed in the file channel, using dummy data. Include phrasings that avoid obvious keywords. Log security decisions without storing secrets. — [OWASP cheat sheet](https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html)
- If cloud is allowed, pick a regional deployment that stays in-boundary. Azure Government's "Standard" deployment has a USGov datazone option that routes traffic inside Azure Government. — [MS Learn](https://learn.microsoft.com/en-us/azure/ai-foundry/openai/azure-government)
- Benchmark on the customer's own PC. The roundup says `ollama run <model> --verbose` reports the eval rate. This came from a search summary and was not fetched, so treat it as a lead.

## Ideas to consider
- AI off by default, with an admin-only opt-in. Offer three modes: Off, Local only, and Cloud. Show what each mode sends. — grows from the CUI scoping gap ([CSA](https://cloudsecurityalliance.org/blog/2024/09/19/fedramp-moderate-equivalency-for-cloud-service-providers-explained))
- Ship local-first. Build the first beta on a bundled or auto-detected Ollama-compatible endpoint (a URL setting), so the same code can later point at an Azure Government endpoint. — grows from the CPU speed data and the Azure Government model list
- Run AI work as background jobs ("draft all 110 narratives overnight") with a review queue, not as a chat box. — grows from the CPU speed gap ([itsfoss](https://itsfoss.com/testing-local-llms-without-gpu))
- Show a first-run speed test that measures tok/s on the shop's PC and recommends a model size. — grows from the wide spread in CPU results (own idea on the UI)
- Make the prompt contain only the NIST requirement text, the assessment objectives, and the shop's short structured answers. Don't send raw uploaded files to the model by default. Use extracted fields instead. This keeps CUI out of prompts by construction. — (own idea)
- Every AI draft carries a visible "AI draft, not reviewed" status, the model name, the prompt version, and the source requirement IDs. Make the status block-able on export until a person accepts it. — grows from human approval practice
- For evidence mapping, use the model only to propose a requirement-to-file link, and let a person confirm. Never let it mark an objective as met. — (own idea)
- A CUI warning and a pattern check (for example, markings such as "CUI" or distribution statements) before any text goes to a cloud mode, with a block as the default. — (own idea)
- Plain-words help for a requirement can be pre-written and shipped as static text, with the AI optional. It needs no model for the first beta. — (own idea)
- Build a small injection test set (poisoned PDFs and DOCX files with hidden text) into the project's CI. — grows from OWASP's testing advice, and from the memory note that CI is required

## Questions for the plan
- Which AI modes ship in the beta? — why it matters: local is the only mode with no CUI obligation, but it is slow; the cloud CUI path needs a FedRAMP Moderate-equivalent provider and contractor duties ([CSA](https://cloudsecurityalliance.org/blog/2024/09/19/fedramp-moderate-equivalency-for-cloud-service-providers-explained)) — options: A, local only / B, local plus Azure Government endpoint / C, local plus any OpenAI-compatible endpoint with a CUI warning
- Does the installer bundle Ollama and a model, or detect and link to one? — why it matters: model files are about 0.5–6 GB in the test ([itsfoss](https://itsfoss.com/testing-local-llms-without-gpu)), and bundling a runtime brings in license and update questions I did not research — options: A, bundle / B, detect and guide / C, a separate optional add-on installer
- Will uploaded evidence be sent to the model at all? — why it matters: it is the main injection path and the main CUI leak path — options: A, never raw files, only extracted fields / B, text excerpts with screening and an on-screen preview / C, full file text in local mode only
- Which first AI features go in, given CPU speed? — why it matters: gap analysis and mapping across many requirements will take long on a 3–8 tok/s machine — options: A, narrative drafts only / B, drafts plus POA&M suggestions / C, all six, with the slower ones queued
- What is the model-quality bar? — why it matters: the only CPU-friendly models recommended in the test are 1–2B, and quality on compliance writing is `no evidence found` — options: A, test candidate models on a set of real SSP examples first / B, ship a 3–4B default and label drafts clearly / C, offer cloud only for the quality-sensitive features
- What is the grounding source, and who maintains it? — why it matters: NIST says the PDFs are authoritative, and I could not confirm an official OSCAL catalog or the 800-171A status — options: A, ship the requirement and objective text already in the app / B, import from NIST's supplemental CSV / C, check the official OSCAL catalog before choosing
- Should the AI settings be a customer decision or locked off for CUI-heavy installs? — why it matters: under the CMMC provider rule, an AI provider that touches CUI may count as in-scope (the DoD scoping table says a non-CUI provider isn't an ESP; [search lead, not fetched]) — options: A, per-install admin toggle / B, a policy file the shop's compliance owner signs / C, off until a human reads and accepts a notice

## Suspect pages
- none

## Sources
- Azure OpenAI Service is FedRAMP High (Azure Government blog) — https://devblogs.microsoft.com/azuregov/azure-openai-fedramp-high-for-government — 2024-08-12
- Foundry Models sold by Azure in Azure Government (Microsoft Learn) — https://learn.microsoft.com/en-us/azure/ai-foundry/openai/azure-government — updated 2026-10-19
- LLM01:2025 Prompt Injection (OWASP GenAI) — https://genai.owasp.org/llmrisk/llm01-prompt-injection/ — 2025
- LLM Prompt Injection Prevention Cheat Sheet (OWASP) — https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html — undated
- Can You Run LLMs Locally Without a GPU? (It's FOSS) — https://itsfoss.com/testing-local-llms-without-gpu — undated
- FedRAMP Moderate Equivalency for Cloud Service Providers Explained (Cloud Security Alliance) — https://cloudsecurityalliance.org/blog/2024/09/19/fedramp-moderate-equivalency-for-cloud-service-providers-explained — 2024-09-19
