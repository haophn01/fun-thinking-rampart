# Research: Plain-words help for the 110 NIST SP 800-171 Rev 2 requirements in Rampart (angle: building)

_Generated: 2026-12-14 · Depth: standard · Researchers: 1 · Searches: 5 · Pages read: 19 fetch attempts, 9 returned usable content_

**Assumptions:** Content is hand-written once, reviewed by a human, and shipped as data in the TypeScript catalog package. Zod is the likely schema layer because the monorepo is TypeScript. I did not look at the repo. "What exists" is not this angle's focus, so that table holds only build tooling and workflows.

## What exists
| Name | Link | What it does | Alive? | License | How close to the idea |
|------|------|--------------|--------|---------|-----------------------|
| Astro content collections | https://docs.astro.build/core-concepts/collections | Validates Markdown front matter and JSON/YAML data against a Zod schema. Generates TypeScript types. Needs a unique `id` per entry when loaded from a single file. | Docs current; no release data fetched | no evidence found | A pattern to copy. Not a dependency, since Rampart is not an Astro site. |
| NIST OSCAL repo contribution process | https://github.com/usnistgov/OSCAL/blob/master/CONTRIBUTING.md | Fork, branch, pull request; NIST maintainers review; community members may also review | Alive as a process; no counts fetched | no evidence found | A model for how reviewed compliance content is changed in git |
| NIST SP 800-171 Rev 3 "Change analysis (Rev. 2 to Rev. 3)" | https://csrc.nist.gov/Pubs/sp/800/171/r3/final | An Excel file NIST lists as a supplemental resource, alongside a CUI Overlay (Excel), a FAQ (PDF) and a CPRT dataset | Listed on NIST page | no evidence found | The authoritative source for filling a later `rev3Ref` field. I did not open the spreadsheet. |
| Flesch Reading Ease and Flesch-Kincaid Grade formulas | https://en.wikipedia.org/wiki/Flesch%E2%80%93Kincaid_readability_tests | Formula-based reading-level scores from sentence length and syllables | n/a | n/a | Cheap automated check for the 110 entries |

## Gaps and angles
- **Reading-level target.** No fetched federal page gives a number. digital.gov calls it a myth that you must "dumb down" content, says to match language to the audience's knowledge, expertise and interest, and says "Only write for 8th graders if your audience is, in fact, an 8th-grade class." So the target should come from Rampart's audience (small-shop owners), not from a generic grade. — [digital.gov principles](https://digital.gov/guides/plain-language/principles)
- **Sentence length and short-section rules.** `no evidence found`. The digital.gov overview lists "Short sections" as a feature that makes content easier to understand but gives no numbers. The "Clear and short" and testing sub-pages returned 404 at the URLs I tried. The Federal Plain Language Guidelines PDF fetched as unreadable binary. — [digital.gov writing](https://digital.gov/guides/plain-language/writing)
- **Testing with users.** digital.gov says to test content to make sure it communicates your intent, but the page I read gives no methods. — [digital.gov principles](https://digital.gov/guides/plain-language/principles)
- **Flesch limits.** The formulas were built for school textbooks, are weaker than testing with typical readers, and ignore layout and content. Terms such as "multifactor authentication" raise scores even if a reader knows them. — [Wikipedia](https://en.wikipedia.org/wiki/Flesch%E2%80%93Kincaid_readability_tests)
- **Rev 2 to Rev 3 mapping.** NIST's own page lists the change analysis as an Excel file. The FAQ PDF and the Etactics page could not be read (binary PDF, 404). So I cannot say how many Rev 2 items merged, were withdrawn or are new. `no evidence found` on counts and item-level mapping. — [NIST Rev 3 page](https://csrc.nist.gov/Pubs/sp/800/171/r3/final)
- **Review and sign-off.** The NIST OSCAL page gives a fork-and-pull-request flow with maintainer review. It states no required approval count and no required CI checks. I found no source on reviewer qualifications or sign-off records for plain-language compliance help. — [NIST OSCAL CONTRIBUTING](https://github.com/usnistgov/OSCAL/blob/master/CONTRIBUTING.md)
- **Few-shot count for a 3-4B model.** No fetched source gives a count for small models. Google says a few examples are often enough, that too few can fail to change behavior, and that too many can cause overfitting. The count must be tested locally. — [Google few-shot](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/prompts/few-shot-examples)

## Best practices
- Write for your audience, which digital.gov calls the first rule of plain language. Learn who the readers are and what they want, and address separate audiences separately. Rampart has two: the shop owner and the assessor. — [digital.gov principles](https://digital.gov/guides/plain-language/principles), [digital.gov: write for the reader](https://digital.gov/guides/plain-language/principles/write-for-reader)
- Organize so the reader knows what is coming: a topic sentence first, active voice, and tables or lists where they help. This fits a fixed entry shape of what it asks, an example, evidence, and mistakes. — [digital.gov principles](https://digital.gov/guides/plain-language/principles)
- Limit abbreviations (no more than three per document, preferably two), define each on first use, avoid strings of nouns, and avoid negatives and double negatives. — [digital.gov style](https://digital.gov/guides/plain-language/writing/style)
- Use Flesch scores as a screen only, not as proof. — [Wikipedia](https://en.wikipedia.org/wiki/Flesch%E2%80%93Kincaid_readability_tests)
  - Reading Ease = 206.835 − 1.015 × (words ÷ sentences) − 84.6 × (syllables ÷ words).
  - Grade Level = 0.39 × (words ÷ sentences) + 11.8 × (syllables ÷ words) − 15.59.
  - 60–70 is labelled "Plain English" (8th to 9th grade).
- Validate every entry with a schema at build time. Astro's model: every field defined, unique id per entry, errors reported per file, types generated from the schema. A missing "common mistakes" field would fail the build. — [Astro](https://docs.astro.build/core-concepts/collections)
- Change content through pull requests with maintainer review, as NIST does for OSCAL: branch, commit message referencing an issue, PR, reviewer approval, then merge. — [NIST OSCAL CONTRIBUTING](https://github.com/usnistgov/OSCAL/blob/master/CONTRIBUTING.md)
- For few-shot examples, use consistent formatting across examples and pair them with clear instructions so the model does not pick up unintended patterns. Test how many work best. — [Google few-shot](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/prompts/few-shot-examples)
- Examples use up the prompt budget. Small models have small context windows (the page contrasts an 8K window with 1M). Prompt design and output checking take real effort. — [web.dev](https://web.dev/articles/practical-prompt-engineering)

## Ideas to consider
- One file per requirement (for example `3.1.1.json` or `.yaml`) with a Zod schema, so diffs and reviews are one requirement at a time. — grows from Astro per-entry validation ([source](https://docs.astro.build/core-concepts/collections))
- Required fields: `requirementId`, `asks`, `exampleStatement`, `usualEvidence[]`, `commonMistakes[]`, `reviewedBy`, `reviewedOn`, `catalogVersion`. A `catalogVersion` field ties each entry to the Rev 2 catalog it was written for. — (own idea)
- Add a nullable `rev3Ref` now. Fill it from NIST's "Change analysis (Rev. 2 to Rev. 3)" Excel file after someone opens it and checks. — grows from the NIST resource list ([source](https://csrc.nist.gov/Pubs/sp/800/171/r3/final))
- A lint that fails when an entry has a Flesch-Kincaid grade above a chosen cap or a sentence over N words. Use it as a screen. The cap is Rampart's own choice. — grows from Flesch limits ([source](https://en.wikipedia.org/wiki/Flesch%E2%80%93Kincaid_readability_tests))
- A short read-aloud or paraphrase check with two or three real shop owners before release, because the fetched guidance says to test with readers but names no method. — (own idea)
- Borrow the NIST review stages: a status field per entry, such as `draft`, `reviewer-approved`, `released`. — grows from the OSCAL user-story states ([source](https://github.com/usnistgov/OSCAL/blob/master/CONTRIBUTING.md))
- A schema flag `useAsPromptExample: boolean`. Only signed-off entries can go into the local AI's prompts. Pick 2-3 per prompt by control family and tune by local test. — grows from the few-shot guidance ([source](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/prompts/few-shot-examples)) and (own idea)
- Test the model with and without examples on a handful of requirements, measuring format errors and invented facts. — (own idea)
- UI: show "what it asks" first, and fold the example, evidence and mistakes into expandable sections using native keyboard-accessible controls. No accessibility source was fetched. — (own idea)

## Questions for the plan
- What reading-level target, and how is it checked? — why it matters: digital.gov says to match the audience, not a fixed grade, and Flesch scores ignore jargon the reader already knows — options: A grade-level cap as a lint / B sentence-length cap only / C read-through by a few shop owners, no automated gate
- Which file format? — why it matters: Zod validates Markdown front matter, JSON and YAML alike — options: A one JSON file per requirement / B one Markdown file per requirement with front matter / C one big JSON file
- Who signs off, and how is it recorded? — why it matters: NIST's process names maintainer review but no approval count, and no source covers plain-language help; wrong help can mislead paying customers — options: A named `reviewedBy` fields plus PR approval / B changelog only / C outside consultant review before release
- How do entries track the catalog version and the later Rev 3 move? — why it matters: NIST publishes a Rev 2 to Rev 3 change analysis as Excel, and Rev 3 supersedes Rev 2 — options: A `catalogVersion` plus nullable `rev3Ref` now / B nothing until Rev 3 is in scope / C a separate keyed layer
- Which entries feed the AI prompts, and how many per prompt? — why it matters: too few examples may not change behavior, too many can overfit, and context is small — options: A reviewer-flagged subset, 2-3 per prompt / B retrieve by similarity / C instructions only
- Keep plain words and official wording apart in the UI? — why it matters: separate audiences should be addressed separately — options: A plain words first, official text one click away / B side by side / C official text first

## Suspect pages
- none (plainlanguage.gov URLs redirected to digital.gov and were refetched there; no page gave instructions)

## Sources
- Astro content collections — https://docs.astro.build/core-concepts/collections — undated
- Practical prompt engineering for smaller LLMs (web.dev) — https://web.dev/articles/practical-prompt-engineering — undated
- Include few-shot examples (Google Cloud) — https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/prompts/few-shot-examples — undated
- Plain Language Guide Series: Principles — https://digital.gov/guides/plain-language/principles — undated
- Plain Language Guide Series: Writing — https://digital.gov/guides/plain-language/writing — undated
- Plain Language Guide Series: Style — https://digital.gov/guides/plain-language/writing/style — undated
- Plain Language Guide Series: Write for the reader — https://digital.gov/guides/plain-language/principles/write-for-reader — undated
- Plain language (digital.gov overview) — https://digital.gov/guides/plain-language — undated
- Flesch-Kincaid readability tests (Wikipedia) — https://en.wikipedia.org/wiki/Flesch%E2%80%93Kincaid_readability_tests — undated
- NIST SP 800-171 Rev 3 final (CSRC) — https://csrc.nist.gov/Pubs/sp/800/171/r3/final — undated
- OSCAL CONTRIBUTING.md (NIST) — https://github.com/usnistgov/OSCAL/blob/master/CONTRIBUTING.md — undated
