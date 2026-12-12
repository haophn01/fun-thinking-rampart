# Idea: A first-run speed test that recommends a model size

Status: planned — pod-docs/plans/gpu-first-ai.md

## The idea
When an admin turns AI on, Rampart times a short generation on the shop's PC (tokens a second) and recommends a model size from a small table: a 1–2B model on a slow CPU, the picked 3–4B model on a typical one, an 8B model when a GPU is there. It shows the measured speed in plain words ("a draft will take about a minute") so a shop knows what to expect before queueing 110 of them. From the research: [name-legal-ai](../research/name-legal-ai.md) § D (the spread from 3 to 36 tokens a second across model sizes on one old laptop) and Ideas.

## Why it's on hold
`local-ai` picks one model from its bench and ships that; a speed test adds a second screen and a model-download step to the first run, and it needs the bench's numbers first to build the table.

## What would make it worth building
The `ai-bench` report showing a wide spread between shop PCs, or shops with a GPU asking for a bigger model than the pick.
