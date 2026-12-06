# Idea: More AI features on the local-only base

Status: parked

## The idea
Once SSP narrative drafts work (plan `local-ai`), add the other things small-shop CMMC tools offer, each as its own later plan on the same local-only base: POA&M suggestions for a Not Met requirement (a milestone list and a plain-words weakness statement, drafted into the same review queue), proposing a requirement-to-evidence link that a person confirms, policy drafting from the shop's answers, and assessor Q&A over the requirement text. Each keeps the rules of `local-ai`: the model sees only requirement text and the shop's structured answers, every output waits for a person, and nothing changes a status. From the research: [name-legal-ai](../research/name-legal-ai.md) § C and Ideas.

## Why it's on hold
`local-ai` is deliberately one feature, with a bench and a stop rule first. Each of these is slower than drafting (mapping across 110 requirements at 7–9 tokens a second is hours), and evidence mapping would mean deciding whether any file text ever reaches the model, which `local-ai` rules out.

## What would make it worth building
A model that cleared `local-ai`'s bar, shops accepting most drafts, and a clear answer on evidence text: either extracted fields only, or screened excerpts with a preview, per OWASP's injection guidance.
