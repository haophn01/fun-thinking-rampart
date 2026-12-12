# Idea: Show the GPU's name and memory in Settings › AI drafts

Status: parked

## The idea
Settings › AI drafts names the GPU and its memory (for example "NVIDIA RTX 5070 Laptop, 8 GB") beside "Running on the GPU", read with `nvidia-smi` or a Windows hardware query, so an IT helper sees why a model fits or spills.

## Why it's on hold
Plan [gpu-first-ai](../plans/gpu-first-ai.md) shows only the result: Ollama's api gives no GPU name or memory ([research](../research/gpu-first-ai.md)), and calling a vendor tool or a Windows query adds a new process call and a vendor dependency to the app.

## What would make it worth building
Shops or IT helpers asking which GPU Rampart sees, or spill warnings they can't explain from the CPU share alone.
