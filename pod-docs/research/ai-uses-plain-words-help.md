# Research: Feeding Rampart's plain-words help into the local AI draft prompt

_Generated: 2026-12-15 · Depth: standard · Researchers: 1 · Searches: 8 · Pages read: 11_

**Assumptions:** The model is a 3-4B qwen-class model on CPU through Ollama. The help text is short, so "what it asks" plus "common mistakes" is about 150-400 tokens (my estimate, not measured). Rampart's bench stays the deciding gate. No source tested small local models on this exact task, so most evidence below is indirect, and the report says so.

## What exists
| Name | Link | What it does | Alive? | License | How close to the idea |
|------|------|--------------|--------|---------|-----------------------|
| Secureframe Defense | [page](https://secureframe.com/automated-documentation.md) | Generates SSPs, POA&Ms and policies from connected systems (GCC High, Google Workspace and others) in NIST 800-171 language. Its page says AI generates policies and procedures from your controls. | Commercial, active (Mar 2026 coverage seen in search only) | Proprietary | Medium. It grounds on live configuration, not on static help text. The page says nothing about human review or data handling. |
| ComplianceArmor SSP generator | [page](https://petronellatech.com/compliance/compliancearmor/ssp-generator/) | Pre-filled implementation statements the user reviews and edits. | Appeared in search only; page not fetched, so not relied on. | unknown | Low evidence |
| GovCon AI guide (GovEagle) | [article](https://www.goveagle.com/blog/ai-cmmc-assessments-realistic-applications) | Not a tool. Describes AI mapping docs to NIST 800-171 with gaps flagged. Output "still requires SME review". Names air-gapped or on-prem as options. | n/a | n/a | Context for disclosure norms |

No fetched source describes another local-only, small-model SSP drafter with help-text grounding. `no evidence found` for a direct competitor.

## Gaps and angles
- Vendors disclose little about grounding. Secureframe's page says AI generates policies from your controls, but it states nothing about human review or data handling. — [source](https://secureframe.com/automated-documentation.md)
- GovEagle says teams should record which AI tool was used, when, and who reviewed the output. It also says matching NIST wording is not enough. Rampart's "AI draft" label plus accept step already covers part of this. — [source](https://www.goveagle.com/blog/ai-cmmc-assessments-realistic-applications)
- Assessors say templated or boilerplate SSPs, AI-generated ones included, are spotted immediately. The test is whether the text matches what is implemented, not whether AI was used. — [source](https://secureframe.com/blog/cmmc-implementation-challenges-lessons-learned)
- Template plans "describe committees, technologies, or review cycles the organization has never used". Restating the requirement and writing "see network diagram" are also flagged. — [source](https://www.a-lign.com/articles/cmmc-system-security-plan-what-assessors-look-for)
- No controlled evidence found on how 3-8B models handle "avoid these mistakes" guidance. The only academic result found is about negated prompts in general. — [source](https://arxiv.org/abs/2209.12711)

## Best practices
- Check each statement against assessor questions: does it answer what the requirement asks (a number, list, named tool, approver)? Does it name the tool, the systems covered, the responsible role, and where the proof is? These five questions work as a ready-made human rubric. — [A-LIGN](https://www.a-lign.com/articles/cmmc-system-security-plan-what-assessors-look-for)
- Negative instructions are unreliable, but the evidence is thin. Jang et al. tested OPT and GPT-3 models (125M to 175B parameters) on negated prompts and found worse performance as models scale. That is about misunderstanding negation, not priming. — [arXiv](https://arxiv.org/abs/2209.12711)
- The practitioner advice is to rewrite negatives as positive commands. For example, "Only use real-world data" replaces "Don't use mock data". That source has no controlled tests, only anecdotes. — [16x Engineer](https://eval.16x.engineer/blog/the-pink-elephant-negative-instructions-llms-effectiveness-analysis)
- Ollama reuses the cached prompt prefix automatically while the model stays loaded. The match must be exact, so put static text first and per-requirement text last. Keep `keep_alive` long and `num_ctx` constant. Check hits via `prompt_eval_duration`, not `prompt_eval_count`. — [Leanpub Ollama guide](https://leanpub.com/read/ollama/prompt-caching) (secondary source, not official docs)
- Test prompt versions on a pinned, versioned input set. Give each case an explicit expectation and repeat trials to separate variance from regression. Inspect per-case deltas, because a stable average can hide drops. Add known past failures as cases. — [Braintrust](https://www.braintrust.dev/articles/what-is-prompt-testing)
- Treat model-generated text as untrusted: label it, require human approval, give the model minimal privilege. — [OWASP LLM01](https://genai.owasp.org/llmrisk/llm01-prompt-injection/)

### Direct answers to the questions
1. **Guidance text, negatives, few-shot.** No fetched source answers this for 3-8B models. Evidence is indirect. A copying-bias paper exists (EACL 2026 Findings, found in search only; the PDF fetch failed), so treat it as a lead. Plan on bench results, not literature. Phrase "common mistakes" as positive directions, such as "name the actual tool, the system and the role", and keep any literal "do not" lines to a minimum.
2. **Prefill cost.** The only CPU prefill figure I fetched is for a different class of model. A 35B MoE with about 3B active ran at 112 tokens/s prefill and 17 tokens/s decode on a 16-thread Ryzen 9 mini-PC. That is a fast desktop-class chip. — [dev.to](https://dev.to/ikkun1222/cpu-only-llm-inference-16-threads-46gb-1j7a). Decode rates for Llama 3.2 3B on CPU ranged from about 1 to 24 tokens/s across hardware. An N150 mini-PC got 9.06 and a Pi 5 got about 4.6-4.9. — [Geerling](https://raw.githubusercontent.com/geerlingguy/ai-benchmarks/master/README.md). No 4B prefill number on typical small-shop PCs was found. My arithmetic: 300 extra tokens at 100 tokens/s adds about 3 s, and at 20 tokens/s about 15 s. Measure on the slowest supported PC.
3. **Example statement.** No fetched source tests small-model template copying. Assessor commentary says boilerplate is the red flag, which supports leaving the example out. Template text invents tools the shop never used.
4. **Evaluation.** Use the five assessor questions as a human rubric. Add deterministic checks. Braintrust notes string metrics like BLEU/ROUGE miss meaning, so use n-gram overlap only as a copy detector, not a quality score. That use is my idea, with no source.
5. **Injection.** Risk is low if the help is static, vetted and version-controlled, because indirect injection needs an external source an attacker controls. OWASP's 2026 edition also flags "trusted-surface" text planted in low-privilege channels (found in search only). The real exposure in Rampart is the shop's own answers, which already go into the prompt. Mitigations: segregate and label inputs, human accept. — [OWASP](https://genai.owasp.org/llmrisk/llm01-prompt-injection/)
6. **Disclosure by other tools.** Thin. Secureframe says AI-generated policies; GovEagle recommends logging the tool, the date and the reviewer.

## Ideas to consider
- Ship help in the prompt as a separate, labelled block ("Reference, not your answer") placed before per-requirement data. This keeps the prefix cacheable and separates guidance from shop data. — grows from the OWASP segregation advice and the Ollama prefix rule
- Rewrite "common mistakes" as positive checks for the model ("name the specific tool or setting; name who is responsible; say what is in place today"), mapped to the five A-LIGN questions. — grows from the negative-instruction findings and A-LIGN
- Add deterministic bench checks: n-gram overlap against the help text, a known-products list, and tense checks for "will"/"plan to". — (own idea)
- A/B three arms on the same inputs: current prompt, "what it asks" only, and "what it asks" plus mistakes. Keep the example-statement arm out unless the bench shows a need. — (own idea), using the Braintrust fixed-set practice
- Show users which prompt version produced a draft and a one-line note that the draft used built-in guidance. — grows from GovEagle's logging advice
- Run a prefill timing test on the slowest supported PC before fixing the token budget. — (own idea)

## Questions for the plan
- What is the token budget for the help block? — why it matters: no 4B CPU prefill figure was found, and 20-60 s drafts already run — options: measure on a low-end PC first / cap at a fixed token count / pass only "what it asks" for CPU users
- Should "common mistakes" be rewritten as positive instructions? — why it matters: evidence on priming is anecdotal, and an A/B on the bench is cheap — options: keep as written / positive rewrite / both as two arms
- Leave the example statement out, or test it as an arm? — why it matters: assessors flag boilerplate, with no small-model copy data found — options: out for good (matches parked plan) / out unless the bench shows a gain / include with blanks
- What is the bench pass bar for the new version? — why it matters: the same bar needs hallucinated-tool and tense checks to be explicit — options: reuse the existing bar plus copy-overlap limit / add an assessor-question rubric / both
- Do we disclose to users that built-in guidance shaped the draft? — why it matters: competitors disclose little, and assessors care about accuracy, not AI use — options: a footer line on each draft / a Help page note / no change
- Fixed `keep_alive` and `num_ctx` for caching? — why it matters: mismatches may force reloads — options: set both in Rampart's calls / leave defaults and accept no cache

## Suspect pages
- none

## Sources
- Can LLMs Truly Understand Prompts? Negated Prompts (Jang et al.) — https://arxiv.org/abs/2209.12711 — fetched 2026-12-15
- A-LIGN, CMMC SSP: What Assessors Look For — https://www.a-lign.com/articles/cmmc-system-security-plan-what-assessors-look-for — 2026-12-15
- Secureframe automated documentation — https://secureframe.com/automated-documentation.md — 2026-12-15
- Secureframe, CMMC implementation challenges — https://secureframe.com/blog/cmmc-implementation-challenges-lessons-learned — 2026-12-15 (dated June 2026 per search)
- Leanpub, Ollama prompt caching — https://leanpub.com/read/ollama/prompt-caching — 2026-12-15
- OWASP LLM01 Prompt Injection — https://genai.owasp.org/llmrisk/llm01-prompt-injection/ — 2026-12-15
- Braintrust, what is prompt testing — https://www.braintrust.dev/articles/what-is-prompt-testing — 2026-12-15
- 16x Engineer, pink elephant — https://eval.16x.engineer/blog/the-pink-elephant-negative-instructions-llms-effectiveness-analysis — 2026-12-15
- GovEagle, AI in CMMC assessments — https://www.goveagle.com/blog/ai-cmmc-assessments-realistic-applications — 2026-12-15
- Geerling AI benchmarks README — https://raw.githubusercontent.com/geerlingguy/ai-benchmarks/master/README.md — 2026-12-15
- dev.to, CPU-only LLM inference — https://dev.to/ikkun1222/cpu-only-llm-inference-16-threads-46gb-1j7a — 2026-12-15
