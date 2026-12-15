# @rampart/catalog

The NIST SP 800-171 Rev. 2 catalog as versioned data: 14 families, 110 requirements, 320
assessment objectives (from SP 800-171A) and the SPRS point value of each requirement
(32 CFR 170.24(c)(2)). The data is generated from NIST's PDFs by a conversion script and
committed as `data/nist-800-171-r2.json`.

## Use

```ts
import { catalogKey, getRequirement, loadCatalog } from '@rampart/catalog';

const catalog = loadCatalog(); // validated with the zod schema on first call, then cached
catalogKey(catalog); // "nist-800-171-r2@1.0.0", what an assessment records as catalog_version
getRequirement(catalog, 'AC.L2-3.1.1'); // the requirement, or undefined for an unknown id
```

- `parseCatalog(json)` validates any catalog JSON. It throws an `Error` that names every
  problem: duplicate ids, an objective under the wrong requirement, a requirement with no
  objectives, family lists that disagree with the requirements, or requirements out of
  numeric order.
- `normalizePracticeId(raw)` turns an id as the regulation prints it (`IA-L2-3.5.1`,
  `AC .L2- 3.1.19`) into the catalog form (`IA.L2-3.5.1`).
- `getRequirement` matches the id exactly; normalize first if the id comes from outside.
- The types in `src/types.ts` are frozen by the foundation sprint contract.

## Plain-words help

Short help for each requirement lives in `data/help/`, one file per family (`AC.json` …
`SI.json`, each `{ "family": "AC", "entries": [] }`), plus `often-failed.json` (the ten
requirements DIBCAC most often found not met, with the link, a `source` line for one
requirement's detail and a `listSource` line for the About page, which speaks of the whole list) and `notes.json`
(the legal wording the fold and the About page show, kept in one place so it can change without
code). A family with no entries is not drafted yet. Write the files with a 2-space indent and a
trailing newline; `data/` is prettier-ignored.

```ts
import { getHelp, helpSummary, isOftenFailed, loadHelp, splitBlanks } from '@rampart/catalog';

loadHelp(); // the 17 bundled files, validated on first use, then cached
getHelp('AC.L2-3.1.1'); // the entry, or undefined while its family is not drafted
isOftenFailed('SC.L2-3.13.11'); // true for the ten listed ids only
helpSummary(); // { baseline, requirements: 110, withHelp, reviewed, families: [drafted only] }
splitBlanks('Only [3 staff] use [the PC].'); // text and blank segments; blanks keep their brackets
```

The loader imports each file statically, like `load.ts` imports the catalog, because the api's
tsup bundle can't handle `import.meta.glob`. A new family file needs a new import in
`src/help-load.ts`.

`parseHelp(catalog, raw)` throws an `Error` naming every problem, and `helpProblems` returns
them as a list. Each message names the file and the requirement. The rules:

- A family has no entries or exactly its requirements, in catalog order. A partial family lists
  the missing ids. Unknown ids, another family's ids, duplicates and unknown keys are refused.
- `asks` and `exampleStatement` are 1–500 characters after trimming. `usualEvidence` has 1–6
  items and `commonMistakes` 1–5, each 1–200 characters.
- The example has at least one `[blank]` with text inside, and no `[]`, unmatched or nested
  brackets. Every bracket pair in the example is a blank. Other fields may use brackets freely.
- `reviewedBy` and `reviewedOn` are both null or both set (a name and a real `YYYY-MM-DD`
  date). `baseline` is `NIST SP 800-171 Rev 2`.
- No field shares a run of 8 or more words (lower-cased, punctuation stripped) with the
  requirement's text or any one of its objectives.
- No field says `guarantee`, `fully compliant`, `100% compliant`, `will pass` or
  `ensures compliance`, and the example doesn't say `we will`, `will be`, `plan to` or
  `planned`: it states what is in place today. A phrase matches at the start of a word, in any
  case, so `unplanned` is fine.

`helpWarnings` flags each sentence over 25 words (a `[blank]` counts as one word). It is a
warning, never an error.

### Build check

```sh
pnpm --filter @rampart/catalog build
```

`scripts/check-help.ts` runs as the package's build, so `pnpm build` and `pnpm verify` run it.
It prints `warning: <id> <field>: <n> words: "<sentence>"` for each long sentence, then
`help: <withHelp> of 110 requirements, <reviewed> reviewed`, and exits 0. On a problem it prints
each as `error: …` and exits 1. `--dir <folder>` checks another folder of help files.

### Review and approve

A person reads each family's help before it is marked reviewed. Two commands do it; run both from
the repo root.

```sh
pnpm --filter @rampart/catalog help:review -- --out C:\scratch\help-pages
pnpm --filter @rampart/catalog help:approve -- --family AC --by "Pat Doe" --on 2026-12-14
```

**`help:review`** writes one self-contained `<CODE>.html` page for every drafted family into the
folder: the NIST text and objectives, then the help, with the blanks marked and the review state
on top. It never deletes a file and writes nothing else.

- `--out <folder>` is required, and give an **absolute** path: `pnpm --filter` runs in this
  package's folder, so a relative path lands inside it.
- Without `--out` (or with `--out` and no folder) it prints `error: --out <folder> is required`,
  exits 1 and writes nothing. It has no family filter; an undrafted family gets no page.

**`help:approve`** stamps every entry of one family with a name and a date, which the fold and the
About page then show as reviewed. Only the person who reviewed runs it, on the real data, after
reading that family's page. It changes `reviewedBy` and `reviewedOn` and nothing else.

- `--family <CODE>`, `--by "<name>"` and `--on <YYYY-MM-DD>` are all required.
- It refuses, prints `error: …`, exits 1 and leaves the file unchanged for: an unknown family; an
  empty `--by`; an `--on` that is not a real date (`2026-02-30`); and a family that is not drafted
  yet, so there is nothing to approve.
- Running it again with the same name and date prints `already approved … no change` and exits 0.
- `--dir <folder>` points it at another folder of help files (the tests use it).

## Re-run the conversion

```sh
pnpm --filter @rampart/catalog convert
```

1. Each PDF is read from `sources/` (gitignored). A missing PDF is downloaded from its URL.
   If NIST has moved the file, the script prints the new URL; record it in
   `scripts/sources.json`.
2. Each file's SHA-256 must match its pin in `scripts/sources.json`. On a mismatch, or with no
   pin (`"sha256": null`), the script stops and writes nothing; the message gives the hash.
   Change a pin only after checking that NIST really published a new file, and bump
   `catalogVersion`. An assessment records the version it was made with.
3. pdfjs-dist extracts the text and `scripts/parse.ts` reads chapter three of both documents:
   - Page headers and the footnotes at the foot of a page are dropped.
   - Wrapped lines are joined. A line that ends in a hyphen joins the next with no space and
     keeps the hyphen (`security-` + `relevant` gives `security-relevant`). NIST's PDFs use
     no automatic hyphenation, so every such hyphen is a real one.
   - SP 800-171 gives each requirement's type from the "Basic / Derived Security
     Requirements" headings in its family. Footnote marks after a statement (`platforms.23`)
     are dropped.
   - SP 800-171A gives each statement and its lettered objectives (`3.1.1[a]`), followed
     across page breaks.
   - The 23 requirements whose SP 800-171A procedure has a single unlettered "Determine if
     ..." statement get it as objective `[a]` (for example `3.4.4[a]`), matching the
     contract's id form.
   - Both documents must list the same families and requirements. The statement text comes
     from SP 800-171A. Where SP 800-171 words a statement differently, the script stops
     unless `scripts/overrides.json` settles that requirement.
4. `scripts/points.cfr170-24.json` assigns points (see below). Then the overrides are applied,
   the result is validated with the schema, and the JSON is written in a stable layout
   (two-space indent, trailing newline). The same inputs always give byte-identical output.

## Sources

| Document               | URL                                                                         | SHA-256                                                            | Retrieved  |
| ---------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------ | ---------- |
| NIST SP 800-171 Rev. 2 | https://nvlpubs.nist.gov/nistpubs/SpecialPublications/NIST.SP.800-171r2.pdf | `298bdbfcf6a4890a564b225c893230a0b32b2e69e3b98dd898aaeb1d544c5e12` | 2026-11-23 |
| NIST SP 800-171A       | https://nvlpubs.nist.gov/nistpubs/SpecialPublications/NIST.SP.800-171A.pdf  | `21bf3acc43f4284f723639b82eb71e3ce597fa3610f7e9dcf5e8484e22bc0f71` | 2026-11-23 |

Neither URL had moved on 2026-11-23.

## Points

`scripts/points.cfr170-24.json` is transcribed from the Cornell LII text of
[32 CFR 170.24](https://www.law.cornell.edu/cfr/text/32/170.24), retrieved 2026-11-23. The id
lists keep the regulation's own spelling, stray spaces and `IA-L2-` included, and the script
normalizes them.

| Points          | Requirements                                                 | Citation                         |
| --------------- | ------------------------------------------------------------ | -------------------------------- |
| 5               | 23 basic requirements as listed                              | 32 CFR 170.24(c)(2)(i)(B)(1)(i)  |
| 5               | 19 derived requirements as listed                            | 32 CFR 170.24(c)(2)(i)(B)(1)(ii) |
| 3               | 7 basic requirements as listed                               | 32 CFR 170.24(c)(2)(i)(B)(2)(i)  |
| 3               | 7 derived requirements as listed                             | 32 CFR 170.24(c)(2)(i)(B)(2)(ii) |
| 1               | every other derived requirement (51)                         | 32 CFR 170.24(c)(2)(i)(B)(3)     |
| 5, or 3 partial | IA.L2-3.5.3 ("MFA covers remote and privileged users only")  | 32 CFR 170.24(c)(2)(i)(B)(4)(i)  |
| 5, or 3 partial | SC.L2-3.13.11 ("Encryption employed but not FIPS-validated") | 32 CFR 170.24(c)(2)(i)(B)(4)(ii) |
| prerequisite    | CA.L2-3.12.4 (system security plan)                          | 32 CFR 170.24(c)(2)(i)(B)(5)     |

That gives 44 at 5, 14 at 3 and 51 at 1, so the worst case is 110 − 313 = −203.

The script refuses an id that is not in the catalog, an id on two lists, an id on a list whose
basic/derived label disagrees with SP 800-171, and a basic requirement on no list (the
regulation gives 1 point only to derived ones).

## Overrides

`scripts/overrides.json` holds hand fixes keyed by requirement id (`AU.L2-3.3.2`) or objective
id (`3.1.9[b]`), each with its reason. The script refuses an override whose id matches
nothing, one listed twice, and one whose text equals the parsed text. Please spot-check each
one against the PDFs:

| Id            | Text in the catalog                                                                                                                          | Reason                                                                                                                                          |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `AU.L2-3.3.2` | Ensure that the actions of individual system users can be uniquely traced to those users, so they can be held accountable for their actions. | SP 800-171 Rev. 2 (normative) has a comma after "those users" that the SP 800-171A restatement drops; the catalog keeps the SP 800-171 wording. |

No other text needed a hand fix. All 110 statements and 320 objectives were extracted as
printed.

## Tests

The tests never use the network or the PDFs:

- `src/catalog.test.ts` checks the committed JSON: counts, points, partial credit, the −203
  floor, objective ids, source metadata, and that every override appears above.
- `src/schema.test.ts` feeds the schema malformed catalogs.
- `scripts/parse.test.ts` runs the parser and the whole converter on `scripts/fixtures/`.
  These are short excerpts of the extracted text with each page separated by a `<<PAGE>>`
  line. They cover a page header, a footnote at the foot of a page, a hyphenated line break,
  an objective list that runs across a page break, and the start of the appendix.
- `scripts/points.test.ts` checks id normalization and the point-list guards.
- `src/help.test.ts` feeds the help checks malformed files; `src/help-load.test.ts` checks the
  bundled files and the lookups; `scripts/check-help.test.ts` runs the build check on copies.
