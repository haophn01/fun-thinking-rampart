# Research: Plain-words help for the 110 NIST SP 800-171 Rev 2 requirements in Rampart

_Generated: 2026-12-14 · Depth: standard · Researchers: 3 · Searches: 20 · Pages read: 26_

**Assumptions:** The 110 requirements are the Rev 2 text (the CMMC Level 2 basis). Content is hand-written once, reviewed by a human, and shipped as data in the TypeScript catalog package (Zod is the likely schema layer). Rampart writes the help itself, paraphrasing NIST and the CMMC objectives, and does not copy commercial guides. Rampart is not a C3PAO, law firm or consultant. This is not legal advice. Several primary documents could not be read (see Not found).

## What exists
| Name | Link | What it does | Alive? (last release · stars · users) | License | How close to the idea |
|------|------|--------------|---------------------------------------|---------|-----------------------|
| DoD CMMC Level 2 Assessment Guide | https://dodcio.defense.gov/Portals/0/Documents/CMMC/AssessmentGuideL2.pdf | Per practice: description, assessment objectives, methods and objects, discussion, assessment considerations, an example (structure per SEI; the PDF itself returned 403) | Version and date unverified | Reuse terms not verified | Authoritative base, but written for assessors. Its "Discussion" is copied word for word from NIST 800-171 ([SEI](https://www.sei.cmu.edu/blog/how-to-use-the-cmmc-assessment-guides)). |
| NIST SP 800-171 Rev 2 | https://nvlpubs.nist.gov/nistpubs/specialpublications/nist.sp.800-171r2.pdf | The 110 requirements plus a discussion paragraph each | PDF came back unreadable | NIST says its employees' works "are not subject to Copyright protection within the United States" ([NIST](https://www.nist.gov/open/copyright-fair-use-and-licensing-statements-srd-data-software-and-technical-series-publications)); Rev 2 front matter not read | Source text to quote. Not plain words. |
| NIST SP 800-171A | https://csrc.nist.gov/pubs/sp/800/171/a/r2/upd1/final | Assessment objectives per requirement; the CMMC guide reuses them | Page fetch failed (503); not read | Unconfirmed | The "what an assessor checks" list. No examples or evidence tips. |
| Secureframe Level 1 guide | https://secureframe.com/blog/cmmc-level-1-requirements.md | Per requirement: one-sentence plain summary, action steps, objectives, evidence, "common gap" | Undated; Level 1 only (17 practices) | Commercial blog | Closest in shape: summary, evidence, common mistake. No example statement. |
| Secureframe Level 2 controls | https://secureframe.com/hub/cmmc/controls.md | Level 2 controls as one-sentence statements | Not stated | Commercial | Weak. Generic evidence advice only. |
| linville/cmmcdb | https://github.com/linville/cmmcdb | Django tool that imports the CMMC model from the DoD PDF and exports Excel/JSON | Archived 2026-03-12 | ISC | Shows PDF-to-data has been done. No help text. |
| NIST small business: government contractor resources | https://www.nist.gov/itl/smallbusinesscyber/guidance-topic/government-contractor-resources | Links only. No per-requirement explainer. Points to DIB SCC SSP templates; Project Spectrum Cyber Readiness Checks (free registration) | Updated 2026-11-13 | n/a | Confirms no current NIST plain-words guide is listed there. |
| NIST SP 800-171 Rev 3 final | https://csrc.nist.gov/Pubs/sp/800/171/r3/final | Rev 3 supersedes Rev 2; lists a Rev 2 to Rev 3 change analysis (Excel), CUI overlay, FAQ | Listed | no evidence found | Source for a later `rev3Ref`; spreadsheet not opened. |
| Astro content collections | https://docs.astro.build/core-concepts/collections | Validates Markdown front matter and JSON/YAML against a Zod schema; generates types | Docs current | no evidence found | A pattern to copy, not a dependency. |
| NIST OSCAL contribution process | https://github.com/usnistgov/OSCAL/blob/master/CONTRIBUTING.md | Fork, branch, PR; NIST maintainers review | Alive | no evidence found | Model for reviewed compliance content in git. |
| Dragonfli CMMC Accelerator terms | https://cmmc.dragonfligroup.com/terms | Readiness tool with AI-generated documents | Undated | Proprietary | Disclaimer wording only. |
| MyCMMC / Centuric terms | https://mycmmc.pages.dev/terms | Consultant-run CMMC service | Undated | Proprietary | Disclaimer wording only. |

## Gaps and angles
- The official guide is assessor-facing: objectives, methods, considerations; examples illustrate rather than prescribe — [SEI](https://www.sei.cmu.edu/blog/how-to-use-the-cmmc-assessment-guides)
- The only per-requirement layout with plain summary, evidence and common mistake is Level 1 only; no Level 2 equivalent found — [Secureframe](https://secureframe.com/blog/cmmc-level-1-requirements.md)
- Another vendor lists Level 2 controls as bare one-liners — [Secureframe](https://secureframe.com/hub/cmmc/controls.md)
- The one open-source repo read is archived and has no help text — [cmmcdb](https://github.com/linville/cmmcdb)
- Reading-level target: no federal number. "Only write for 8th graders if your audience is, in fact, an 8th-grade class." — [digital.gov](https://digital.gov/guides/plain-language/principles)
- Sentence-length numbers for short sections: no evidence found — [digital.gov](https://digital.gov/guides/plain-language/writing)
- Flesch scores were built for school textbooks, ignore layout, and jargon like "multifactor authentication" inflates them — [Wikipedia](https://en.wikipedia.org/wiki/Flesch%E2%80%93Kincaid_readability_tests)
- Rev 2 to Rev 3 item mapping and counts: no evidence found beyond the Excel listing — [NIST Rev 3](https://csrc.nist.gov/Pubs/sp/800/171/r3/final)
- Review sign-off: OSCAL gives fork-and-PR with maintainer review, no approval count; nothing on reviewer qualifications for plain-language compliance help — [OSCAL](https://github.com/usnistgov/OSCAL/blob/master/CONTRIBUTING.md)
- Few-shot count for 3-4B models: none found. Google: a few examples are often enough, too few may not change behavior, too many can overfit; test locally — [Google](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/prompts/few-shot-examples)
- Dragonfli: not legal or compliance advice; no guarantee of certification; no warranty on AI content; generated documents "must be reviewed and validated by a qualified CMMC consultant or Registered Practitioner"; liability capped at fee paid ($3,500) — [Dragonfli](https://cmmc.dragonfligroup.com/terms). Centuric: "technical and operational, not legal opinion"; no guarantee of passing; cap at 12 months of fees — [MyCMMC](https://mycmmc.pages.dev/terms). Neither says "not an assessment". Only two vendors read.
- NIST: employee works not copyright-protected in the US (17 U.S.C. 105) but may be abroad; some works are third-party; cite with "Republished courtesy of the National Institute of Standards and Technology". The page doesn't name SP 800-171 — [NIST](https://www.nist.gov/open/copyright-fair-use-and-licensing-statements-srd-data-software-and-technical-series-publications)
- Cyber AB site terms bar copying, sale or commercial exploitation without written consent; public-use content usable if notices intact and unmodified — [Cyber AB](https://cyberab.org/terms). DoD Assessment Guide terms: no evidence found (403). Commercial guide reuse: no evidence found.
- 48 CFR rule effective 10 Nov 2025; phased, Phase 1 mostly self-assessment; annual SPRS affirmation by an authorized official; conditional status up to 180 days with a POA&M — [BDO](https://www.bdo.com/insights/advisory/defense-contractors-new-reality-the-final-48-cfr-rule-is-bringing-cmmc-into-federal-acquisition)
- Single-source, unverified: Kiteworks reports a 13 July 2026 CIO memo suspending Phase 2 and DFARS Class Deviation 2026-O0025 Rev 3 (3 Sep 2026) allowing self-assessment at Levels 1 and 2, clause automatic only from 10 Nov 2028, Rev 2 still the baseline. No official page confirmed (403) — [Kiteworks](https://www.kiteworks.com/cmmc-compliance/cmmc-dfars-revision-3-compliance/)
- DIBCAC top-10 "Other Than Satisfied" from 117 High Assessments, 2019-2022 (government assessments, not CMMC certifications), relayed by RSI Security (secondary): 3.13.11 FIPS crypto 49.6% (mobile, removable media, backups, transfers missed); 3.5.3 MFA 38.5% (email but not VPN or local admin); 3.14.1 flaw remediation 22.2% (no time frames or records); 3.11.1 risk assessment 17.9% (scans mistaken for it); 3.11.2 vulnerability scanning 17.9% (no documented frequency); 3.3.3 log review 16.2% (not recorded); 3.3.4 alert on logging failure 15.4%; 3.3.5 correlating logs 15.4%; 3.6.3 testing IR 15.4% (no dated records); 3.4.1 baselines and inventory 14.5% (outdated, firmware missing) — [RSI Security](https://blog.rsisecurity.com/cmmc-audit-findings/)
- Assessors and consultants (six speakers at one 2026 summit, compiled by a vendor that sells compliance software): SSP not matching the real environment is the most consistent finding; SSPs written to 110 requirements, not 320 objectives; templated or AI boilerplate fails when control owners demonstrate; an MSP's certification doesn't transfer the shop's obligation; past-period evidence rejected, "accepted risk" doesn't count — [Secureframe](https://secureframe.com/blog/cmmc-implementation-challenges-lessons-learned)
- Small exploratory survey (17 usable of 556 invited): 71% said their C3PAO gives no sampling methodology; over 70% saw assessor inconsistency at least occasionally. Static help can't promise what an assessor accepts — [arXiv](https://arxiv.org/html/2602.09905v1)
- FCA: LOGZONE self-reported SPRS 110 (Oct 2021), DIBCAC assessed -170; paid $507,144 including $253,572 restitution; DOJ acted without a whistleblower; the article's dates conflict — [Arnold & Porter](https://www.arnoldporter.com/en/perspectives/blogs/fca-qui-notes/posts/2026/06/dramatic-difference-between-self-reported-and-dibcac-assessed). The case turned on what the contractor knew, no breach needed; Foley advises precision on implemented vs planned and contemporaneous records, and does not address reliance on tools — [Foley](https://www.foley.com/insights/publications/2026/07/dojs-logzone-settlement-highlights-fca-risk-in-cybersecurity-compliance-representations/)
- Reliance on wrong software help as a defense: no evidence found.

## Best practices
- Write for your audience; address shop owner and assessor separately; topic sentence first, active voice, lists where they help — [digital.gov](https://digital.gov/guides/plain-language/principles), [write for reader](https://digital.gov/guides/plain-language/principles/write-for-reader)
- Limit abbreviations (no more than three per document, preferably two), define on first use, avoid noun strings and negatives — [digital.gov style](https://digital.gov/guides/plain-language/writing/style)
- Use Flesch only as a screen. Reading Ease = 206.835 − 1.015 × (words ÷ sentences) − 84.6 × (syllables ÷ words); 60-70 is "Plain English" — [Wikipedia](https://en.wikipedia.org/wiki/Flesch%E2%80%93Kincaid_readability_tests)
- Fixed, repeating layout per requirement (summary, steps, objectives, evidence, common gap) — [Secureframe L1](https://secureframe.com/blog/cmmc-level-1-requirements.md)
- Tie help and evidence to the lettered assessment objectives; all must be met to pass a practice — [SEI](https://www.sei.cmu.edu/blog/how-to-use-the-cmmc-assessment-guides). Write for the 320 objectives, not only the 110 requirements — [Secureframe](https://secureframe.com/blog/cmmc-implementation-challenges-lessons-learned)
- Validate every entry with a schema at build time, per-file errors, types from the schema — [Astro](https://docs.astro.build/core-concepts/collections)
- Change content through PRs with maintainer review — [OSCAL](https://github.com/usnistgov/OSCAL/blob/master/CONTRIBUTING.md)
- Few-shot: consistent formatting, clear instructions, test the count — [Google](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/prompts/few-shot-examples). Examples use prompt budget; small models have small context windows — [web.dev](https://web.dev/articles/practical-prompt-engineering)
- Cite NIST as it asks; keep Cyber AB website text and commercial guides out — [NIST](https://www.nist.gov/open/copyright-fair-use-and-licensing-statements-srd-data-software-and-technical-series-publications), [Cyber AB](https://cyberab.org/terms)
- Mark help as general guidance, not legal advice, no guarantee; the shop's own official answers for what it affirms — [Dragonfli](https://cmmc.dragonfligroup.com/terms)
- Make example statements visibly an example to adapt, never paste; assessors reject boilerplate — [Secureframe](https://secureframe.com/blog/cmmc-implementation-challenges-lessons-learned)
- Ground "common mistakes" in the DIBCAC top 10, with its limits — [RSI](https://blog.rsisecurity.com/cmmc-audit-findings/)
- Stamp each help set with its baseline and review date — [Kiteworks](https://www.kiteworks.com/cmmc-compliance/cmmc-dfars-revision-3-compliance/)
- Keep planned vs implemented distinct in example wording — [Foley](https://www.foley.com/insights/publications/2026/07/dojs-logzone-settlement-highlights-fca-risk-in-cybersecurity-compliance-representations/)

## Ideas to consider
- Own wording only: quote the NIST requirement sentence (and 800-171A objectives, once confirmed) with a NIST credit; write the plain words, example, evidence and mistakes yourself — grows from the NIST reuse rule.
- Use the Secureframe-style fields as the schema, plus a separate example-statement field — grows from the Level 1 layout gap.
- Key the help to assessment objective letters — grows from the SEI structure and the 320-objectives finding.
- One file per requirement with a Zod schema; fields `requirementId`, `asks`, `exampleStatement`, `usualEvidence[]`, `commonMistakes[]`, `reviewedBy`, `reviewedOn`, `catalogVersion` — grows from Astro; fields are (own idea).
- Nullable `rev3Ref`, filled later from NIST's change analysis — grows from the Rev 3 page.
- Lint on grade level or sentence length, cap chosen by Rampart — grows from Flesch limits.
- Read-aloud check with 2-3 real shop owners before release — (own idea)
- Status per entry: `draft`, `reviewer-approved`, `released` — grows from OSCAL.
- `useAsPromptExample` flag; only signed-off entries enter prompts; 2-3 per prompt by family; tune by local test, with and without examples — grows from few-shot guidance, plus (own idea).
- UI: "what it asks" first, the rest in native expandable sections — (own idea; no accessibility source fetched)
- A "What this help is not" panel linked from every help card — (own idea)
- Example statements in "replace with your facts" placeholder style, no copy-as-is — (own idea)
- A "Typically fails" badge on the 10 DIBCAC requirements, with the caveat — (own idea)
- Per requirement: who can demonstrate this live, on screen — (own idea)
- Help-text version and baseline footer; pre-affirmation reminder on planned vs implemented — (own idea)

## Questions for the plan
- May the app quote NIST requirement and 800-171A text? — why it matters: NIST-authored works have no US copyright, but the Rev 2 and 171A front matter weren't read — options: confirm in the PDF front matter and credit NIST / paraphrase only
- May the app copy or quote DoD Assessment Guide wording? — why it matters: reuse terms not verified (403) — options: paraphrase only / quote with attribution after reading the notice / link only
- Who writes and reviews the 110 entries, and how is sign-off recorded? — why it matters: no Level 2 source supplies this; no reviewer-qualification guidance found — options: owner writes plus `reviewedBy` and PR approval / CMMC practitioner reviews / outside consultant before release / changelog only
- Who owns the legal wording and liability limits? — why it matters: competitors cap liability and disclaim assessment; AGPL disclaimer not fetched — options: lawyer review before release / adopt Dragonfli-style terms / minimal in-app text with separate customer terms
- Which baseline label, given unverified 2026 changes? — why it matters: single-source report of a Phase 2 suspension and class deviation — options: "Rev 2 baseline, verify current rule" / track DoD pages monthly / link to the official status
- How is help kept current? — options: dated review cadence with changelog / update only on rule changes / customer-visible "last reviewed" stamp
- Reading-level target and check — why it matters: no federal number — options: grade-cap lint / sentence-length cap / read-through by shop owners, no gate
- File format — options: one JSON per requirement / one Markdown with front matter per requirement / one big JSON
- Catalog version and Rev 3 tracking — options: `catalogVersion` plus nullable `rev3Ref` now / nothing until Rev 3 / separate keyed layer
- Which entries feed the AI prompts and how many — why it matters: no count found for 3-4B models — options: reviewer-flagged subset, 2-3 per prompt / retrieve by similarity / instructions only
- Plain words vs official wording in the UI — options: plain first, official one click away / side by side / official first
- Show the "typically fails" ranking at all? — why it matters: data is 2019-2022 government assessments, secondary source — options: show with caveat / qualitative wording only / omit

## Suspect pages
- none

## Not found
- Reuse or licence terms of the DoD CMMC guides (403).
- Rev 2 PDF front-matter copyright wording (unreadable); 800-171A page (503).
- Project Spectrum, Cyber AB, CISA and DIBCAC per-requirement material and terms.
- Any free Level 2 guide with example statement, evidence and common mistakes per requirement.
- Official confirmation of the 2026 CIO memo and class deviation.
- Sentence-length numbers; few-shot count for small models; reviewer qualifications; reliance on wrong software help as a defense.

## Sources
- How to Use the CMMC Assessment Guides (SEI) — https://www.sei.cmu.edu/blog/how-to-use-the-cmmc-assessment-guides — undated
- NIST copyright, fair use, and licensing statements — https://www.nist.gov/open/copyright-fair-use-and-licensing-statements-srd-data-software-and-technical-series-publications — undated
- Secureframe CMMC Level 1 requirements — https://secureframe.com/blog/cmmc-level-1-requirements.md — undated
- Secureframe CMMC controls — https://secureframe.com/hub/cmmc/controls.md — undated
- linville/cmmcdb — https://github.com/linville/cmmcdb — archived 2026-03-12
- NIST small business: government contractor resources — https://www.nist.gov/itl/smallbusinesscyber/guidance-topic/government-contractor-resources — 2026-11-13
- Astro content collections — https://docs.astro.build/core-concepts/collections
- Practical prompt engineering for smaller LLMs (web.dev) — https://web.dev/articles/practical-prompt-engineering
- Include few-shot examples (Google Cloud) — https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/prompts/few-shot-examples
- digital.gov Plain Language: Principles — https://digital.gov/guides/plain-language/principles
- digital.gov Plain Language: Writing — https://digital.gov/guides/plain-language/writing
- digital.gov Plain Language: Style — https://digital.gov/guides/plain-language/writing/style
- digital.gov Plain Language: Write for the reader — https://digital.gov/guides/plain-language/principles/write-for-reader
- digital.gov Plain language overview — https://digital.gov/guides/plain-language
- Flesch-Kincaid readability tests — https://en.wikipedia.org/wiki/Flesch%E2%80%93Kincaid_readability_tests
- NIST SP 800-171 Rev 3 final — https://csrc.nist.gov/Pubs/sp/800/171/r3/final
- OSCAL CONTRIBUTING.md — https://github.com/usnistgov/OSCAL/blob/master/CONTRIBUTING.md
- Cyber AB Terms — https://cyberab.org/terms
- Dragonfli CMMC Accelerator terms — https://cmmc.dragonfligroup.com/terms
- MyCMMC / Centuric terms — https://mycmmc.pages.dev/terms
- RSI Security, CMMC Audit Findings — https://blog.rsisecurity.com/cmmc-audit-findings/
- Secureframe, CMMC implementation challenges — https://secureframe.com/blog/cmmc-implementation-challenges-lessons-learned — 2026
- arXiv, evidence sampling survey — https://arxiv.org/html/2602.09905v1 — 2026-02
- Arnold & Porter, LOGZONE — https://www.arnoldporter.com/en/perspectives/blogs/fca-qui-notes/posts/2026/06/dramatic-difference-between-self-reported-and-dibcac-assessed — 2026-06
- Foley, LOGZONE settlement — https://www.foley.com/insights/publications/2026/07/dojs-logzone-settlement-highlights-fca-risk-in-cybersecurity-compliance-representations/ — 2026-07
- BDO, final 48 CFR rule — https://www.bdo.com/insights/advisory/defense-contractors-new-reality-the-final-48-cfr-rule-is-bringing-cmmc-into-federal-acquisition — 2025
- Kiteworks, Class Deviation 2026-O0025 Rev 3 — https://www.kiteworks.com/cmmc-compliance/cmmc-dfars-revision-3-compliance/ — 2026
- DoD CMMC Level 2 Assessment Guide and NIST SP 800-171 Rev 2 / 800-171A links in the table were fetch attempts that failed or came back unreadable; they are listed as leads, and no claim rests on them beyond what SEI and NIST's copyright page say.
