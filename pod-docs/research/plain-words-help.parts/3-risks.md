# Research: Plain-words help for the 110 NIST SP 800-171 Rev 2 requirements in Rampart (angle: risks)

_Generated: 2026-12-14 · Depth: standard · Researchers: 1 · Searches: 8 · Pages read: 11 (2 more returned HTTP 403)_

**Assumptions:** Rampart ships static help text it writes itself, paraphrasing NIST SP 800-171 Rev 2 and the CMMC Level 2 objectives. It does not copy commercial guides. It is not a C3PAO, a law firm or a consultant. I did not research whether SP 800-171 Rev 2 specifically has any third-party copyright; NIST's general page does not name it.

## What exists
This angle is about risks, so the table lists comparable tools by how they word their disclaimers.

| Name | Link | What it does | Alive? | License | How close to the idea |
|------|------|--------------|--------|---------|-----------------------|
| Dragonfli CMMC Accelerator | https://cmmc.dragonfligroup.com/terms | Readiness assessment tool with AI-generated documents | no evidence found (page undated) | Proprietary terms | Close on disclaimers only |
| Centuric / MyCMMC.ai | https://mycmmc.pages.dev/terms | Consultant-run CMMC service | no evidence found | Proprietary terms | Close on disclaimers only |

## Gaps and angles
- **Disclaimer wording in the market.** Dragonfli says the platform is not "Legal, regulatory, or compliance advice" and gives no "guarantee of CMMC certification or compliance". It does not warrant AI-generated content and does not verify answers. Generated documents "must be reviewed and validated by a qualified CMMC consultant or Registered Practitioner" before they go to a C3PAO, and liability is capped at the fee paid, $3,500. — [Dragonfli terms](https://cmmc.dragonfligroup.com/terms)
- Centuric says its work product is "technical and operational, not legal opinion". It does not guarantee passing any assessment, and liability is capped at 12 months of fees. — [MyCMMC terms](https://mycmmc.pages.dev/terms)
- Neither disclaimer says "not an assessment". Rampart could add that line (own idea). Only two vendors' terms were read, so this is not a market survey.
- **Copyright, US Government works.** NIST says works by its employees are not copyright-protected in the US (17 U.S.C. 105) but may be protected abroad. Some works are written by third parties and may be copyrighted. NIST asks for a citation plus "Republished courtesy of the National Institute of Standards and Technology". The page never names SP 800-171. — [NIST copyright page](https://www.nist.gov/open/copyright-fair-use-and-licensing-statements-srd-data-software-and-technical-series-publications)
- **Cyber AB.** Its website terms bar copying, and bar sale or commercial exploitation of Website content, without written consent. Public-use content may be used if notices stay intact, nothing is modified, and no extra warranties are made on Cyber AB's behalf. The terms say nothing specific about logos. They disclaim accuracy and currency. — [Cyber AB terms](https://cyberab.org/terms). I could not fetch the DoD Assessment Guide itself (HTTP 403), so its terms are `no evidence found`.
- **Commercial guides and templates** are covered by their vendors' own terms. I found none that I could read and quote, so reuse is `no evidence found`.
- **Currency, which is changing.** The 48 CFR rule took effect 10 Nov 2025 (60 days after 10 Sep 2025 publication). It phases CMMC in, with Phase 1 mostly self-assessment. Contractors must affirm compliance annually in SPRS through an authorized official. Conditional status lasts up to 180 days with a POA&M. — [BDO](https://www.bdo.com/insights/advisory/defense-contractors-new-reality-the-final-48-cfr-rule-is-bringing-cmmc-into-federal-acquisition). BDO does not address the Rev 2 or Rev 3 baseline.
- **Single-source and unverified.** One vendor blog (Kiteworks) reports a 13 July 2026 CIO memo suspending Phase 2, and DFARS Class Deviation 2026-O0025 Rev 3 of 3 Sep 2026. It says the deviation allows Level 1 and 2 by self-assessment, makes the clause automatic only from 10 Nov 2028, and leaves 32 CFR 170 unchanged. The same source says Rev 2 remains the baseline and DFARS 7012 "never paused". I could not reach an official page to confirm (dodcio.defense.gov returned 403). — [Kiteworks](https://www.kiteworks.com/cmmc-compliance/cmmc-dfars-revision-3-compliance/)
- **What fails most often.** DIBCAC's top 10 "Other Than Satisfied" list comes from 117 High Assessments, 2019–2022. Those were government assessments, not CMMC certifications. The percentages and explanations below are as relayed by RSI Security, a secondary source. — [RSI Security](https://blog.rsisecurity.com/cmmc-audit-findings/)
  - 3.13.11 FIPS-validated cryptography, 49.6%: "FIPS-capable" is not enough, and mobile, removable media, backups and transfers get missed.
  - 3.5.3 MFA, 38.5%: often on email but not VPN or local admin logons.
  - 3.14.1 flaw remediation, 22.2%: no defined time frames or records.
  - 3.11.1 risk assessment, 17.9%: scans mistaken for a risk assessment.
  - 3.11.2 vulnerability scanning, 17.9%: no documented frequency.
  - 3.3.3 log review, 16.2%: reviews not recorded.
  - 3.3.4 alert on logging failure, 15.4%.
  - 3.3.5 correlating logs, 15.4%.
  - 3.6.3 testing incident response, 15.4%: no dated test records.
  - 3.4.1 baselines and inventory, 14.5%: outdated, or firmware missing.
- **What C3PAO-side assessors and consultants say.** These remarks were compiled by a vendor that sells compliance software, so the framing is biased. They come from six named speakers at one 2026 summit. — [Secureframe](https://secureframe.com/blog/cmmc-implementation-challenges-lessons-learned)
  - The SSP does not match the real environment. This is the most consistent finding.
  - SSPs are written to the 110 requirements instead of the 320 objectives.
  - Templated or AI boilerplate fails when control owners demonstrate their controls.
  - Security tools (identity, endpoint, scanners, VPN, ticketing) are left out of scope.
  - An MSP's certification does not transfer the shop's obligation.
  - SOC 2-style past-period evidence is rejected, and "accepted risk" does not count because controls are MET or NOT MET.
  - Recurring NOT MET findings are untested incident response, unreviewed logs, and a risk assessment that is only scan output.
- **Assessors are inconsistent.** In a small survey (17 usable responses of 556 invited, exploratory), 71% said their C3PAO gives no sampling methodology and over 70% saw assessor inconsistency at least occasionally. Static help cannot promise what evidence an assessor will accept. — [arXiv 2602.09905](https://arxiv.org/html/2602.09905v1)
- **False Claims Act.** LOGZONE self-reported a SPRS score of 110 in Oct 2021. DIBCAC assessed it at -170, a 280-point gap. It paid $507,144 to settle, with $253,572 in restitution. DOJ acted without a whistleblower. The article's dates conflict with each other. — [Arnold & Porter](https://www.arnoldporter.com/en/perspectives/blogs/fca-qui-notes/posts/2026/06/dramatic-difference-between-self-reported-and-dibcac-assessed)
- The case turned on what the contractor knew. No breach was needed. Foley advises being precise about implemented versus planned, and keeping contemporaneous records of how conclusions were reached. It does not address reliance on consultants or tools. — [Foley](https://www.foley.com/insights/publications/2026/07/dojs-logzone-settlement-highlights-fca-risk-in-cybersecurity-compliance-representations/)
- Whether relying on wrong software help is a defense: `no evidence found`.

## Best practices
- Mark what each help text is: general guidance, not legal advice, not an assessment, no guarantee, and the shop's own officer is responsible for what it affirms. This mirrors the disclaimers above. — [Dragonfli](https://cmmc.dragonfligroup.com/terms)
- Make "example implementation statement" text visibly an example to adapt, never a statement to paste. Assessors reject boilerplate that does not match the environment. — [Secureframe](https://secureframe.com/blog/cmmc-implementation-challenges-lessons-learned)
- Write for the 320 objectives, not only the 110 requirements. — [Secureframe](https://secureframe.com/blog/cmmc-implementation-challenges-lessons-learned)
- Ground "common mistakes" in the DIBCAC top-10 list, and cite it with its limits: 2019–2022, government assessments. — [RSI Security](https://blog.rsisecurity.com/cmmc-audit-findings/)
- Write the help in your own words, and cite NIST per its citation format. Keep Cyber AB website text and commercial guides out of the help. — [NIST](https://www.nist.gov/open/copyright-fair-use-and-licensing-statements-srd-data-software-and-technical-series-publications), [Cyber AB](https://cyberab.org/terms)
- Stamp each help set with the baseline it was written for (Rev 2, Assessment Guide version) and a review date. — [Kiteworks](https://www.kiteworks.com/cmmc-compliance/cmmc-dfars-revision-3-compliance/)
- Keep a "planned versus implemented" distinction in the example wording, because FCA exposure turns on it. — [Foley](https://www.foley.com/insights/publications/2026/07/dojs-logzone-settlement-highlights-fca-risk-in-cybersecurity-compliance-representations/)

## Ideas to consider
- A short "What this help is not" panel shown once and linked from every help card (own idea). It grows from the disclaimers above.
- Mark every example statement with a "replace with your facts" placeholder style, and block copy-as-is (own idea). It grows from the boilerplate finding.
- Put a "Typically fails" badge on the 10 DIBCAC requirements, with the caveat on the source (own idea). It grows from the DIBCAC list.
- Add a per-requirement "evidence the assessor sees live" prompt: who can demonstrate this, on screen (own idea). It grows from the live-demonstration finding.
- Show a help-text version and baseline footer, so a customer can tell if help is stale (own idea).
- A pre-affirmation reminder screen before the user records an "affirmed" status, pointing to the planned-versus-implemented rule (own idea). It grows from the FCA findings.

## Questions for the plan
- Who owns the legal wording? — why it matters: no source says whether a software vendor's help can be relied on, and the exposure falls on the paying customer. — options: lawyer review of the disclaimer before release / adopt Dragonfli-style terms as-is / minimal in-app text only.
- How should liability be limited in the license and terms? — why it matters: the two vendors cap liability at fees paid. AGPL-3.0 has its own warranty disclaimer, which I did not fetch. — options: separate customer terms with a cap / rely on AGPL disclaimer / counsel decides.
- Which baseline label do we show given the unverified 2026 changes? — why it matters: only one vendor source reports the Phase 2 suspension and Rev 3 deviation, and official pages were unreachable. — options: say "Rev 2 baseline, verify current rule" / track DoD pages monthly / link out to the official status.
- How is help text kept current? — why it matters: the rule has already shifted after Nov 2025, per one source. — options: dated review cadence with changelog / update only on rule changes / customer-visible "last reviewed" stamp.
- Do we quote or cite DoD Assessment Guide wording? — why it matters: I could not read its terms (403), and Cyber AB site terms bar commercial reuse. — options: paraphrase only / quote with attribution after reading the guide's notice / link only.
- Should "typically fails" ranking be shown at all? — why it matters: the data are 2019–2022 DIBCAC High Assessments relayed by a vendor blog, not CMMC certification data. — options: show with caveat / use qualitative wording only / omit.

## Suspect pages
- none

## Sources
- NIST copyright, fair use and licensing statements — https://www.nist.gov/open/copyright-fair-use-and-licensing-statements-srd-data-software-and-technical-series-publications — undated
- Cyber AB Terms — https://cyberab.org/terms — undated
- Dragonfli Group CMMC Accelerator terms — https://cmmc.dragonfligroup.com/terms — undated
- MyCMMC / Centuric terms — https://mycmmc.pages.dev/terms — undated
- RSI Security, CMMC Audit Findings — https://blog.rsisecurity.com/cmmc-audit-findings/ — undated
- Secureframe, CMMC implementation challenges — https://secureframe.com/blog/cmmc-implementation-challenges-lessons-learned — 2026
- arXiv, evidence sampling survey — https://arxiv.org/html/2602.09905v1 — 2026-02
- Arnold & Porter, LOGZONE — https://www.arnoldporter.com/en/perspectives/blogs/fca-qui-notes/posts/2026/06/dramatic-difference-between-self-reported-and-dibcac-assessed — 2026-06
- Foley, LOGZONE settlement — https://www.foley.com/insights/publications/2026/07/dojs-logzone-settlement-highlights-fca-risk-in-cybersecurity-compliance-representations/ — 2026-07
- BDO, final 48 CFR rule — https://www.bdo.com/insights/advisory/defense-contractors-new-reality-the-final-48-cfr-rule-is-bringing-cmmc-into-federal-acquisition — 2025
- Kiteworks, Class Deviation 2026-O0025 Rev 3 — https://www.kiteworks.com/cmmc-compliance/cmmc-dfars-revision-3-compliance/ — 2026
