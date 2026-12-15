# Idea: Plain-words help for each requirement, written once, no model

Status: planned — pod-docs/plans/plain-words-help.md

## The idea
Static, pre-written help for each of the 110 requirements: what it asks in a machine shop's words, a two-sentence example statement, and the usual evidence, shown on the requirement's detail in Assessment. Written by a person, reviewed once, shipped as data in the catalog package, so it needs no model, no Ollama and no PC fast enough to run one. From the research: [name-legal-ai](../research/name-legal-ai.md), Ideas ("Ship pre-written plain-words help for each requirement as static text, so the first beta needs no model").

## Why it's on hold
`local-ai` is the plan the human chose for the first draft help; static help is a different kind of work (writing, not building) and 110 pieces of text to keep right against the Rev 2 catalog and later Rev 3.

## What would make it worth building
`local-ai` stopping after its bench (no model good enough), or shops without a PC that can run a model asking for help with the statements anyway. It would also give the model's prompts a vetted example per requirement.
