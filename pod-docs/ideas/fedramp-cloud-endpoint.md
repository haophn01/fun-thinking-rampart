# Idea: A bring-your-own FedRAMP cloud endpoint for AI

Status: parked

## The idea
An AI mode beyond Local only: the shop points Rampart at its own FedRAMP Moderate-or-higher endpoint, such as Azure OpenAI in Azure Government (the USGov datazone keeps traffic in Azure Government), for a bigger model than a shop PC can run. Rampart never relays customer data through a project-run service; the endpoint is the shop's. Behind a CUI gate: a marking and pattern check before any text goes out, blocked by default, and the mode shows exactly what it sends. Built on the same Ollama-compatible client with a URL setting, so the drafting code doesn't change. From the research: [name-legal-ai](../research/name-legal-ai.md) § D, Gaps (the CSA and Crowell findings) and Ideas.

## Why it's on hold
The human decided AI runs locally only for now ("How AI comes to Rampart", `pod-docs/decisions.md`, 2026-12-05). A shop's SSP text may hold CUI, and a cloud model that could see CUI makes the provider a cloud service under DFARS 252.204-7012, with contractor duties (endorsing the use, an incident plan). How a small shop gets an Azure Government tenant, what it costs, and which models are covered: no evidence found.

## What would make it worth building
Shops asking for better drafts than a 3–4B model gives, one of them already in Azure Government or another FedRAMP Moderate environment, and counsel's view on the contractor duties when the shop, not Rampart, holds the endpoint.
