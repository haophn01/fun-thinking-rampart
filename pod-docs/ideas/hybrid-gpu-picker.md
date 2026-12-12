# Idea: Choose the discrete GPU on a hybrid-graphics laptop

Status: parked

## The idea
On a laptop with both built-in and discrete graphics, Settings lets an admin pick which GPU Ollama uses, instead of setting `GGML_VK_VISIBLE_DEVICES` by hand as the install guide says.

## Why it's on hold
Plan [gpu-first-ai](../plans/gpu-first-ai.md) documents the variable only: Ollama's docs give only that variable for picking the GPU ([research](../research/gpu-first-ai.md)), and setting it means changing how Ollama's service starts, which Rampart doesn't own.

## What would make it worth building
Hybrid-laptop shops whose drafts run on the built-in GPU or the CPU and can't follow the install guide's steps.
