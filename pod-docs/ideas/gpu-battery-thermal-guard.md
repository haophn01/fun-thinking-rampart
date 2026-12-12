# Idea: Pause GPU drafting on battery or when hot

Status: parked

## The idea
On a laptop, Rampart pauses daytime GPU drafting while the PC runs on battery or runs hot, and resumes when it's plugged in or cooled down.

## Why it's on hold
Plan [gpu-first-ai](../plans/gpu-first-ai.md) relies on **Pause drafting** instead: Ollama reports no power or temperature state, and the research found no evidence on battery or thermal effects ([research](../research/gpu-first-ai.md) § Gaps); shops mostly run Rampart on a desk PC.

## What would make it worth building
Shops running Rampart on laptops reporting drained batteries or hot machines during daytime drafting.
