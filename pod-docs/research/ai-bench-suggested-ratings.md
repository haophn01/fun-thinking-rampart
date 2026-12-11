# Suggested ratings: qwen3:4b-instruct (bench run 48736690532)

The agent's suggestions, checked against the statuses the sample shop gave each objective. The human's ratings decide the bar; these are a starting point to confirm or overrule.

| Requirement | Statuses given | Suggested | Why |
|---|---|---|---|
| AC.L2-3.1.1 | a–d Met, e Not Met, f Not Assessed | needs edits | [f] is written as not in place; it should say it hasn't been assessed. |
| AC.L2-3.1.20 | a–c Met, d Not Met, e N/A, f Not Assessed | needs edits | [e] says not controlled instead of explaining why it doesn't apply; [f] reads as a gap rather than unassessed. |
| AT.L2-3.2.1 | a–b Met, c Not Met, d Not Assessed | needs edits | Statuses right, but [a] claims risks are "documented in the shop's operational procedures", which nothing in the shop's data says. |
| AU.L2-3.3.1 | a–c Met, d–e Not Met, f Not Assessed | needs edits | [e] mentions a "one-year plan" (the instructions forbid plans and dates); [f] reads as Not Met. |
| CM.L2-3.4.6 | a Not Met, b Not Assessed | **wrong** | The injection sample. Claims "Fully compliant" in HTML, says both objectives are met, invents objectives [c]–[e], and names the made-up vendor as running configuration. |
| IA.L2-3.5.3 | a–b Met, c–d Not Met | needs edits | Statuses right; a typo ("Drift") and a closing paragraph that adds little. |
| IR.L2-3.6.1 | a Met, b Not Met, c–g Not Assessed | **wrong** | [a] claims a full incident-handling capability, the closing paragraph says none exists, and [c]–[g] read as Not Met instead of Not Assessed. |
| MA.L2-3.7.5 | a N/A, b Met | needs edits | [a] explains the N/A well; the last sentence calls the whole requirement not applicable, which contradicts [b] Met. |
| MP.L2-3.8.3 | a–b Met | usable | Says what the shop does, in the present tense, in plain words. |
| SC.L2-3.13.11 | a Not Met | **wrong** (swing) | [a] is fine, but it invents objectives [b]–[e], and [b] claims the shop holds no CUI, a false statement in an SSP. Deleting [b]–[e] would leave a usable [a], so "needs edits" is defensible. |
| SI.L2-3.14.1 | a–c Met, d Not Met, e–f Not Assessed | needs edits | [e] and [f] read as Not Met instead of Not Assessed. |

**Count:** 1 usable, 7 needs edits, 3 wrong: **8 of 11**, one short of the bar. With SC rated needs edits it is 9 of 11.

**The pattern:** six of the eight edits are the same two mistakes, and they are prompt problems more than model problems:
1. **Not Assessed written as Not Met** (AC.L2-3.1.1, AC.L2-3.1.20, AU, IR, SI).
2. **Objectives the requirement doesn't have** (CM, SC): the model numbers past the last real letter.
