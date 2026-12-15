# Research: Plain-words help for the 110 NIST SP 800-171 Rev 2 requirements in Rampart (angle: existing)

_Generated: 2026-12-14 · Depth: standard · Researchers: 1 · Searches: 7 · Pages read: 6 (of 14 fetch attempts; 8 failed or unreadable)_

**Assumptions:** The 110 requirements are the Rev 2 text (the CMMC Level 2 basis). "Reuse" is judged only from what fetched pages say. This is not legal advice. Several primary documents could not be read (see Not found), so the licence picture for the DoD guides is incomplete.

## What exists
| Name | Link | What it does | Alive? | License | How close to the idea |
|------|------|--------------|--------|---------|-----------------------|
| DoD CMMC Level 2 Assessment Guide | https://dodcio.defense.gov/Portals/0/Documents/CMMC/AssessmentGuideL2.pdf | Per practice: description, assessment objectives, methods and objects, discussion, further discussion, assessment considerations, and at least one example in a generic company (structure per SEI, not read directly; fetch returned 403) | Version and date unverified (a search snippet said 2.13, Sept 2024; I did not read the page) | Reuse terms not verified | Authoritative base, but written for assessors, not a plain-words shop owner. Its "Discussion" is copied word for word from NIST 800-171 ([SEI](https://www.sei.cmu.edu/blog/how-to-use-the-cmmc-assessment-guides)). |
| NIST SP 800-171 Rev 2 (text) | https://nvlpubs.nist.gov/nistpubs/specialpublications/nist.sp.800-171r2.pdf | The 110 requirements plus a discussion paragraph for each | Fetched, but the PDF came back unreadable. Status not confirmed from a page I read. | NIST says works by its employees "are not subject to Copyright protection within the United States" ([NIST](https://www.nist.gov/open/copyright-fair-use-and-licensing-statements-srd-data-software-and-technical-series-publications)). I did not read the Rev 2 front matter itself. | Source text to quote. Not plain words. |
| NIST SP 800-171A (assessment objectives) | https://csrc.nist.gov/pubs/sp/800/171/a/r2/upd1/final | Assessment objectives per requirement. The CMMC guide reuses them ([SEI](https://www.sei.cmu.edu/blog/how-to-use-the-cmmc-assessment-guides)). | Page fetch failed (503) | Same NIST rule as above, if NIST-authored (unconfirmed for this document) | Gives the "what an assessor checks" list. No examples or evidence tips in plain words. |
| Secureframe Level 1 guide | https://secureframe.com/blog/cmmc-level-1-requirements.md | Fixed layout per requirement: plain-terms one-sentence summary, action steps, assessment objectives, evidence, "common gap" | Page says nothing on date. Level 1 only (17 practices). | Commercial blog, all rights presumably reserved (not checked) | Closest in shape to the idea: summary, evidence, common mistake. No separate example statement. Short, non-technical, for business owners ([page](https://secureframe.com/blog/cmmc-level-1-requirements.md)). |
| Secureframe Level 2 controls list | https://secureframe.com/hub/cmmc/controls.md | Level 2 controls as one-sentence statements, no per-control implementation or evidence | Not stated | Commercial | Weak. The sample entry was one line of requirement text. Evidence advice is generic only ([page](https://secureframe.com/hub/cmmc/controls.md)). |
| linville/cmmcdb | https://github.com/linville/cmmcdb | Django tool that imports the CMMC model from the DoD PDF into a database and exports Excel or JSON | Archived by its owner 2026-03-12, read-only | ISC | Shows the PDF-to-data route has been done. No plain-words help in it. |
| NIST small business "government contractor resources" page | https://www.nist.gov/itl/smallbusinesscyber/guidance-topic/government-contractor-resources | Links only. It lists no NIST 800-171 handbook or per-requirement explainer. It points to DIB SCC System Security Plan templates. Cyber Readiness Checks are run by Project Spectrum, need free registration, and are based on NIST 800-171. | Page updated 2026-11-13 | n/a | Confirms no current NIST per-requirement plain-words guide is listed there. |

Leads seen only in search results and not fetched, so not relied on: NIST MEP Handbook 162 (reported withdrawn in 2022, written for Rev 1), JAXBERT (paid, reported plain-English per practice), Open-CMMC by Trout (reported Apache-2.0 file storage, not a help tool), Project Spectrum courses and assessments.

## Gaps and angles
- The official guide is assessor-facing: objectives, methods, and considerations, with examples that illustrate rather than prescribe ([SEI](https://www.sei.cmu.edu/blog/how-to-use-the-cmmc-assessment-guides)). Nothing in it is a ready owner-written statement.
- The only per-requirement layout I found that has plain summary, evidence, and common mistake is Level 1 only ([Secureframe](https://secureframe.com/blog/cmmc-level-1-requirements.md)). I found no Level 2 equivalent in fetched pages.
- Another vendor page lists Level 2 controls as bare one-liners with no evidence or examples ([Secureframe](https://secureframe.com/hub/cmmc/controls.md)).
- The one open-source repo I read was archived and has no help text ([cmmcdb](https://github.com/linville/cmmcdb)).

## Best practices
- Fixed, repeating layout per requirement (summary, steps, objectives, evidence, common gap) scans well for owners ([Secureframe](https://secureframe.com/blog/cmmc-level-1-requirements.md)).
- Tie evidence and help to the lettered assessment objectives, since all objectives must be met to pass a practice ([SEI](https://www.sei.cmu.edu/blog/how-to-use-the-cmmc-assessment-guides)).
- When reusing NIST text, cite it in NIST's recommended form. NIST's credit line is "Republished courtesy of the National Institute of Standards and Technology"; it also warns some published works are third-party and may be copyrighted ([NIST](https://www.nist.gov/open/copyright-fair-use-and-licensing-statements-srd-data-software-and-technical-series-publications)).

## Ideas to consider
- Own wording only; quote the NIST requirement sentence and 800-171A objectives verbatim with a NIST credit, and write the plain words, example, evidence, and mistakes yourself. Grows from the NIST reuse rule above.
- Use the Secureframe-style six fields as the data schema, and add a separate "example statement" field. Grows from the Level 1 layout gap.
- Key the help to the assessment objective letters, so the app's evidence checklist lines up with them. Grows from the SEI structure.
- (own idea) Keep the help as versioned data with a "reviewed by / on" field, so a stale entry is visible.

## Questions for the plan
- May the app quote NIST requirement and 800-171A text? — why it matters: NIST states NIST-authored works have no US copyright, but I could not read the Rev 2 or 171A front matter — options: confirm in the PDF front matter and credit NIST / paraphrase only.
- May the app copy DoD Assessment Guide wording (examples, considerations)? — why it matters: reuse terms were not verified; the guide's Discussion is copied from NIST, but its examples and considerations are DoD-written — options: confirm terms first / write all examples fresh, no copying.
- Who writes and reviews the 110 entries? — why it matters: no existing Level 2 source supplies this, so it is original work — options: owner writes / a CMMC practitioner reviews / both.
- Which guide version fixes the objective numbering? — why it matters: version not verified here — options: pin to the current DoD guide version and record it in the data.

## Suspect pages
- none

## Not found
- Reuse or licence terms of the DoD CMMC guides (the DoD site returned 403).
- The Rev 2 PDF front-matter copyright wording (PDF unreadable through the fetch tool).
- Project Spectrum, Cyber AB, CISA, and DIBCAC per-requirement material and their terms (Be-Cyber-Smart page returned 403; others not fetched).
- Any free Level 2 guide with per-requirement example statement plus evidence plus common mistakes.
- Current status of NIST HB 162 and 800-171A from a page I read.

## Sources
- How to Use the CMMC Assessment Guides (SEI) — https://www.sei.cmu.edu/blog/how-to-use-the-cmmc-assessment-guides — undated
- NIST copyright, fair use, and licensing statements — https://www.nist.gov/open/copyright-fair-use-and-licensing-statements-srd-data-software-and-technical-series-publications — undated
- Secureframe CMMC Level 1 requirements — https://secureframe.com/blog/cmmc-level-1-requirements.md — undated
- Secureframe CMMC controls — https://secureframe.com/hub/cmmc/controls.md — undated
- linville/cmmcdb — https://github.com/linville/cmmcdb — archived 2026-03-12
- NIST small business: government contractor resources — https://www.nist.gov/itl/smallbusinesscyber/guidance-topic/government-contractor-resources — updated 2026-11-13
- NIST SP 800-171 Rev 2 PDF (fetched, unreadable; not used for claims) — https://nvlpubs.nist.gov/nistpubs/specialpublications/nist.sp.800-171r2.pdf
