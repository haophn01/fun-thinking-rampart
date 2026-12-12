# Research: GPU-first local AI drafting via Ollama on a Windows PC

_Generated: 2026-12-12 · Depth: standard · Researchers: 1 · Searches: 9 · Pages read: 20 (over the ~10 page budget; many fetches were thin or failed)_

**Assumptions:** The app talks to a stock Ollama for Windows install (tray app) on localhost:11434. "Current Ollama" means the docs on docs.ollama.com and GitHub main as fetched on 2026-12-12. Those pages do not say which release added each fact, so per-version facts are `no evidence found`. Shop PCs are a mix: NVIDIA dGPU, hybrid-graphics laptops, CPU-only.

## What exists

| Name | Link | What it does | Alive? | License | How close to the idea |
|------|------|--------------|--------|---------|-----------------------|
| Ollama `/api/ps` + `size_vram` | [api.md](https://raw.githubusercontent.com/ollama/ollama/main/docs/api.md) | Lists loaded models with `size` and `size_vram` (bytes). The only device-related response field in the API. | Current docs (main) | no evidence found | Closest. It is the detection hook. |
| `ollama ps` PROCESSOR column | [cmd.go](https://raw.githubusercontent.com/ollama/ollama/main/cmd/cmd.go) | Computes "100% CPU", "100% GPU", "Unknown" or "N%/M% CPU/GPU" from `Size` and `SizeVRAM`. | Current main | no evidence found | Same logic the app can copy from `/api/ps`. |
| LM Studio memory estimate | [v0.3.27 blog](https://lmstudio.ai/blog/lmstudio-v0.3.27) | Estimates memory before load using GPU offload, context length, flash attention. Warns before load if memory is likely short; the user can override. `lms load --estimate-only` does the same from the CLI. | v0.3.27 | no evidence found | Closest "warn when it won't fit" pattern. |
| GPT4All | [FAQ](https://raw.githubusercontent.com/wiki/nomic-ai/gpt4all/Frequently-Asked-Questions.md) | User picks the device (Vulkan or CUDA) in Settings, compares model size to VRAM, lowers "GPU Layers" until it loads. Preset model list. No automatic CPU fallback described. | no evidence found | no evidence found | Manual. Little to copy. |
| Jan, AnythingLLM, Open WebUI | none fetched | no evidence found | unknown | unknown | Not assessed. |

## Gaps and angles

**1. Detecting GPU vs CPU**
- `/api/ps` returns `models[]` with `name`, `model`, `size` (total bytes), `size_vram` (bytes on GPU), `digest`, `details`, `expires_at`. No processor or GPU-name field. — [api.md](https://raw.githubusercontent.com/ollama/ollama/main/docs/api.md)
- Classification, from the CLI source: `size_vram == 0` is CPU-only; `size_vram == size` is fully on GPU; `size_vram > size` or `size == 0` is "Unknown"; anything else is split, CPU share = round((size − size_vram) / size × 100). — [cmd.go](https://raw.githubusercontent.com/ollama/ollama/main/cmd/cmd.go)
- The FAQ describes the same three states ("100% GPU", "100% CPU", "48%/52% CPU/GPU"). — [FAQ](https://docs.ollama.com/faq.md)
- A model must be loaded to appear: the endpoint is documented as listing running models and has `expires_at`; that an unloaded model is simply absent is my reading, not a stated fact. Keep-alive defaults to 5 minutes, so read `/api/ps` right after a generate. — [FAQ](https://docs.ollama.com/faq.md)
- `/api/show` has no GPU or device fields. `/api/version` returns only `version`. `num_gpu` and `main_gpu` exist only as request options. The generate response has timings and counts but no device. — [api.md](https://raw.githubusercontent.com/ollama/ollama/main/docs/api.md)
- GPU name and total VRAM are not in the API. `no evidence found` of a newer GPU-info endpoint in the docs fetched. Per-version facts: `no evidence found`.

**2. How Ollama picks GPU or CPU**
- The `ollama ps` split states show partial offload exists. I found no fetched official text on the layer-offload rule itself. — [FAQ](https://docs.ollama.com/faq.md)
- Default context: the FAQ says 4096; the context page says it depends on VRAM (4k under 24 GiB, 32k for 24–48 GiB, 256k above 48 GiB). Both give 4k on an 8 GB card. The context page says to use `ollama ps` to see whether the model is offloaded to the CPU, and to avoid CPU offloading. — [FAQ](https://docs.ollama.com/faq.md), [context-length](https://docs.ollama.com/context-length.md)
- NVIDIA: compute capability 5.0+, driver 550+ (570+ for cards at 5.0–6.2). Windows needs driver 551.61 or newer. — [gpu](https://docs.ollama.com/gpu.md), [windows](https://docs.ollama.com/windows.md)
- `CUDA_VISIBLE_DEVICES` restricts GPUs; an invalid ID such as -1 forces CPU. — [gpu](https://docs.ollama.com/gpu.md)
- AMD on Windows: ROCm v7 (RX 7600–7900 and some PRO cards) or Vulkan. Intel and AMD via Vulkan are on by default when the backend is installed. `OLLAMA_VULKAN=0` or `GGML_VK_VISIBLE_DEVICES=-1` turns Vulkan GPUs off. — [gpu](https://docs.ollama.com/gpu.md), [windows](https://docs.ollama.com/windows.md)
- Hybrid graphics: no dedicated docs section. The docs say that if the Vulkan iGPU is unstable on a mixed iGPU/dGPU system, set `GGML_VK_VISIBLE_DEVICES` to the discrete GPU's index. — [gpu](https://docs.ollama.com/gpu.md)
- A real silent CPU fallback: Ollama 0.9.6 on Windows with an RTX 5080 ran a 3B model on CPU. The suspected cause was an AMD iGPU, but a maintainer found the install missing backend DLLs (`ggml-cuda.dll`); update or reinstall fixed it. So the app must verify, not assume. — [issue 11849](https://github.com/ollama/ollama/issues/11849)
- Other variables: `OLLAMA_KEEP_ALIVE` (default 5 m; `0` unloads at once; negative keeps loaded), `OLLAMA_MAX_LOADED_MODELS`, `OLLAMA_NUM_PARALLEL` (default 1 on non-MLX backends; higher raises context memory), `OLLAMA_FLASH_ATTENTION`, `OLLAMA_KV_CACHE_TYPE` (`q8_0` about half the `f16` memory), `OLLAMA_CONTEXT_LENGTH`. — [FAQ](https://docs.ollama.com/faq.md)
- On Windows, set variables per user in the environment editor, then restart the tray app. Logs: `%LOCALAPPDATA%\Ollama\server.log`. — [windows](https://docs.ollama.com/windows.md)
- `OLLAMA_IGPU_ENABLE` and `OLLAMA_GPU_OVERHEAD`: `no evidence found` in fetched pages.

**3. Speeds (weakest area: little measured data)**
- Measured with Ollama `--verbose` (CPU rows presumably `num_gpu 0`; labeling unclear). Desktop RTX 3060 Ti: llama3.2:3b 96.7, llama3.1:8b 60.2 tok/s. RTX 3070 Ti: 109.4 and 78.7. RTX 4050 Laptop: llama3.2:1b 99.4 (only laptop row). CPU i7-13700T: 3b 16.8, 8b 8.3. i7-8700: 12.1 and 5.9. — [kreier benchmark](https://kreier.github.io/benchmark/llm)
- Modelled estimates, not measurements, for an RTX 4060 Laptop: Qwen 3 8B 24–47 tok/s. — [llmconfigurator](https://llmconfigurator.com/en/gpu/rtx-4060-laptop)
- Measured qwen3:4b-instruct or qwen3:8b on an 8 GB laptop GPU: `no evidence found`. RTX 5070 laptop: `no evidence found`.
- Planning shape from the table: a mid-range desktop GPU is roughly 7x a CPU on 8B (60.2 vs 8.3) and 5.8x on 3B (96.7 vs 16.8). Laptop GPUs will be lower. Use ranges and let the live measurement replace them.

**4. A bigger model when a GPU is there**

| Model (tag) | q4 size on disk | Context (page) | License | Fits 8 GB? |
|---|---|---|---|---|
| qwen3:8b | 5.2 GB (8.19B, Q4_K_M) | not stated | Apache 2.0 | Weights fit; check with `size_vram` |
| qwen3:4b-instruct | 2.5 GB (4.02B) | not stated | Apache 2.0 | Yes |
| llama3.1:8b | 4.9 GB (8.03B) | 128K | Llama 3.1 Community License | Weights fit; check |
| gemma3:4b | 3.4 GB | 128K | Gemma Terms of Use | Yes |
| gemma3:12b | 8.2 GB | 128K | Gemma Terms of Use | No (weights alone about 8 GB) |
| granite3.3:8b | 4.9 GB | 128K | Apache 2.0 | Weights fit; check |

Sources: [qwen3:8b](https://ollama.com/library/qwen3:8b), [qwen3:4b-instruct](https://ollama.com/library/qwen3:4b-instruct), [llama3.1:8b](https://ollama.com/library/llama3.1:8b), [gemma3](https://ollama.com/library/gemma3), [granite3.3](https://ollama.com/library/granite3.3).
- Page sizes are weights. KV cache and buffers add to the loaded size at 4k context (my reasoning; exact VRAM need `no evidence found`), so confirm `size_vram == size` after loading.
- Qwen3: turn thinking off with `think: false`; thinking text comes back in a separate `thinking` field. The docs do not mention `/no_think`. The qwen3:8b page does not label an instruct variant. — [thinking docs](https://docs.ollama.com/capabilities/thinking.md)
- Faithfulness to given facts: `no evidence found`; needs the project's own test set. Apache 2.0 (Qwen3, Granite) is the plainest license; I did not read the Llama or Gemma use restrictions.

**5. Risks**
- Whether a GPU run slows other apps on a shared PC: `no evidence found` (unverified). Thermal and battery: `no evidence found`. VRAM contention with other GPU apps: `no evidence found` for Ollama.
- Silent CPU fallback is real (issue above). The default 5-minute unload means a reload between batches unless keep-alive is raised. — [issue](https://github.com/ollama/ollama/issues/11849), [FAQ](https://docs.ollama.com/faq.md)
- LM Studio itself warns that its estimate is a prediction and can be overridden, so a "fits" result is not a guarantee. — [v0.3.27](https://lmstudio.ai/blog/lmstudio-v0.3.27)

**6. How others do it**
- LM Studio: pre-load estimate, context and offload aware, warns, user can override. — [v0.3.27](https://lmstudio.ai/blog/lmstudio-v0.3.27)
- GPT4All: manual device and GPU Layers; no hardware-based recommendation in the FAQ. — [FAQ](https://raw.githubusercontent.com/wiki/nomic-ai/gpt4all/Frequently-Asked-Questions.md)
- Jan, AnythingLLM, Open WebUI: `no evidence found`.

**Is measuring tokens/second sound?** Yes, with care.
- `eval_count` is generated tokens and `eval_duration` is nanoseconds; tok/s = `eval_count / eval_duration × 1e9`. `load_duration` and `prompt_eval_duration` are separate fields, so load time does not pollute it. — [api.md](https://raw.githubusercontent.com/ollama/ollama/main/docs/api.md)
- It measures what matters (speed on this PC, now) and exposes a silent CPU fallback.
- Cautions (my reasoning): a short sample on a cold or power-saving GPU may read low; other load skews it; hidden thinking tokens count in `eval_count`; battery vs plugged-in changes laptop speed; measure with the model that will be used.
- Pair it with `size_vram`: tok/s says how fast, `size_vram` says why.

## Best practices
- Decide the processor from `size_vram` vs `size` after a real load, with the CLI's rules. — [cmd.go](https://raw.githubusercontent.com/ollama/ollama/main/cmd/cmd.go)
- Treat only "fully on GPU" as GPU mode; a split is slow and the docs advise avoiding CPU offload. — [context-length](https://docs.ollama.com/context-length.md)
- Set `think: false` for plain prose with Qwen3. — [thinking docs](https://docs.ollama.com/capabilities/thinking.md)
- Warn before load when memory is likely short, and let the admin override. — [v0.3.27](https://lmstudio.ai/blog/lmstudio-v0.3.27)
- Keep `OLLAMA_NUM_PARALLEL` at 1 for one-at-a-time drafting. — [FAQ](https://docs.ollama.com/faq.md)
- When a GPU PC reports CPU: check backend DLLs in `lib\ollama`, driver 551.61+, `server.log`. — [issue](https://github.com/ollama/ollama/issues/11849), [windows](https://docs.ollama.com/windows.md)

## Ideas to consider
- Replace the quiet-hours rule with a measured mode: after the first draft read `/api/ps` and timings, then pick "GPU now", "CPU, quiet hours", or "split: treat as CPU". — grows from the `size_vram` rules and the tok/s formula.
- Store the result per PC (tok/s, `size_vram`, model, date) and re-check after Ollama or driver updates. — grows from [issue 11849](https://github.com/ollama/ollama/issues/11849).
- Show time estimates in plain words: draft time ≈ tokens per draft ÷ measured tok/s. — `(own idea)`
- Pick the model by what loaded: try the 8B, check `size_vram == size`, drop to the 4B and say why if split. — `(own idea)`
- Keep the CPU rule and quiet hours as the safe fallback. — `(own idea)`
- Cap context near 4k and raise keep-alive for the batch to avoid reloads. — grows from [FAQ](https://docs.ollama.com/faq.md)
- Parked table idea: use it only as a first guess; the live measurement is the truth. — `(own idea)`

## Questions for the plan
- Is daytime GPU drafting allowed? — why it matters: no source shows a GPU run leaves a shared PC responsive — options: only when fully on GPU and admin opts in / with a pause button / keep quiet hours for all.
- Which model is the GPU model? — why it matters: 8B weights are 4.9–5.2 GB; fidelity is untested — options: qwen3:8b with `think: false` / granite3.3:8b / llama3.1:8b (community license) / stay on 4B.
- What counts as "on GPU"? — why it matters: a split runs mostly at CPU speed — options: `size_vram == size` only / at least X% GPU / a tok/s threshold.
- When is the check run? — why it matters: 5-minute unload and silent fallbacks — options: on turning AI on / before each batch / at each batch's first draft.
- Need the GPU's name and VRAM, or only the result? — why it matters: the API gives neither — options: result only / add `nvidia-smi` or a Windows query.
- Hybrid-graphics laptops? — why it matters: docs give only `GGML_VK_VISIBLE_DEVICES` — options: detect and report / document the variable for admins.
- Battery or thermal guards? — why it matters: `no evidence found` — options: skip / "plug in" advice / pause on battery.

## Suspect pages
- none

## Sources
- Ollama API reference — https://raw.githubusercontent.com/ollama/ollama/main/docs/api.md — 2026-12-12
- Ollama CLI source — https://raw.githubusercontent.com/ollama/ollama/main/cmd/cmd.go — 2026-12-12
- Ollama FAQ — https://docs.ollama.com/faq.md — 2026-12-12
- Ollama GPU docs — https://docs.ollama.com/gpu.md — 2026-12-12
- Ollama Windows docs — https://docs.ollama.com/windows.md — 2026-12-12
- Ollama context length — https://docs.ollama.com/context-length.md — 2026-12-12
- Ollama thinking — https://docs.ollama.com/capabilities/thinking.md — 2026-12-12
- Ollama issue 11849 — https://github.com/ollama/ollama/issues/11849 — closed 2025-08-12
- qwen3:8b — https://ollama.com/library/qwen3:8b
- qwen3:4b-instruct — https://ollama.com/library/qwen3:4b-instruct
- llama3.1:8b — https://ollama.com/library/llama3.1:8b
- gemma3 — https://ollama.com/library/gemma3
- granite3.3 — https://ollama.com/library/granite3.3
- kreier LLM benchmark — https://kreier.github.io/benchmark/llm
- llmconfigurator RTX 4060 Laptop — https://llmconfigurator.com/en/gpu/rtx-4060-laptop
- LM Studio v0.3.27 — https://lmstudio.ai/blog/lmstudio-v0.3.27
- GPT4All FAQ — https://raw.githubusercontent.com/wiki/nomic-ai/gpt4all/Frequently-Asked-Questions.md
