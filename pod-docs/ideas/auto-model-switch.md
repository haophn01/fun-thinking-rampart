# Idea: Switch to the bigger model by itself

Status: parked

## The idea
When the 8B model is installed and the last device check says the GPU holds it, Rampart switches drafting to it by itself, and back to the 4B model when it spills to the CPU.

## Why it's on hold
Plan [gpu-first-ai](../plans/gpu-first-ai.md) only recommends the 8B model: a model change stays a person's click, so nothing about the drafts changes without someone choosing it.

## What would make it worth building
Admins asking why they have to choose, or shops whose GPU is sometimes busy with other work so the right model changes during the day.
