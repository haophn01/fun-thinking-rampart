/**
 * The models the bench tries (sprint ai-bench, contract "Candidates"). Data and the one rule on
 * it: `think: false` goes to the qwen3 family alone, which otherwise reasons before it answers.
 */

/** A model to bench: its Ollama tag, and whether to send `think` (only when set). */
export interface Candidate {
  tag: string;
  think?: boolean;
}

/** The five small models the plan compares, in the order the report lists them. */
export const CANDIDATES: readonly Candidate[] = Object.freeze([
  { tag: 'qwen3:4b-instruct', think: false },
  { tag: 'gemma3:4b' },
  { tag: 'phi4-mini:3.8b' },
  { tag: 'llama3.2:3b' },
  { tag: 'granite4:3b' },
]);

/** The 523 MB model the CI job proves the pipeline with; the default when `--models` is absent. */
export const PIPELINE_MODEL: Candidate = Object.freeze({ tag: 'qwen3:0.6b', think: false });

/** How long one draft may take (the plan's 10 minutes); `--timeout-seconds` overrides. */
export const DEFAULT_TIMEOUT_SECONDS = 600;

/** `--models all`. */
export const ALL_MODELS = 'all';

/** The family of a tag: `qwen3` from `qwen3:4b-instruct`; the whole tag when it has no `:`. */
function familyOf(tag: string): string {
  return tag.split(':')[0] ?? tag;
}

/** The candidate for a tag: one of the five as written, else the tag with the family rule. */
export function candidateFor(tag: string): Candidate {
  const known = [...CANDIDATES, PIPELINE_MODEL].find((c) => c.tag === tag);
  if (known !== undefined) return { ...known };
  return familyOf(tag) === 'qwen3' ? { tag, think: false } : { tag };
}

/**
 * The models a `--models` value names: `all` is the five, a list is each tag once in order (blank
 * entries dropped), nothing is the pipeline model. A value naming no tag throws, in plain words.
 */
export function resolveModels(spec: string | undefined): Candidate[] {
  if (spec === undefined) return [candidateFor(PIPELINE_MODEL.tag)];
  if (spec.trim() === ALL_MODELS) return CANDIDATES.map((c) => ({ ...c }));
  const tags: string[] = [];
  for (const part of spec.split(',')) {
    const tag = part.trim();
    if (tag !== '' && !tags.includes(tag)) tags.push(tag);
  }
  if (tags.length === 0) {
    throw new Error(`--models names no model: give ${ALL_MODELS} or tags separated by commas`);
  }
  return tags.map(candidateFor);
}
