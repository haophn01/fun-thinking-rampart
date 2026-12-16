/**
 * The models the bench tries (sprint ai-bench, contract "Candidates"). Data and the one rule on
 * it: `think: false` goes to the qwen3 family alone, which otherwise reasons before it answers.
 * And the prompt arms a run drafts with (sprint help-in-prompt, A1): `--prompts`.
 */
import {
  LIVE_PROMPT_VERSION,
  PROMPT_VERSIONS,
  isPromptVersion,
  type PromptVersion,
} from '../src/ai/prompt';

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

/** `--prompts live`, the default: the live version alone. */
export const LIVE_PROMPTS = 'live';
/** `--prompts all`: every version, in the registry's order. */
export const ALL_PROMPTS = 'all';

function promptsProblem(what: string): Error {
  return new Error(
    `--prompts ${what}: give ${LIVE_PROMPTS}, ${ALL_PROMPTS}, or versions separated by commas (${PROMPT_VERSIONS.join(', ')})`,
  );
}

/**
 * The prompt arms a `--prompts` value names: nothing or `live` is the live version, `all` is every
 * version in order, a list is its versions in the order given (blank entries dropped; `runBench`
 * runs a repeat once). A name that isn't a version (`live` and `all` included, inside a list) or
 * a value naming nothing throws, naming the known versions.
 */
export function resolvePrompts(spec: string | undefined): PromptVersion[] {
  if (spec === undefined || spec.trim() === LIVE_PROMPTS) return [LIVE_PROMPT_VERSION];
  if (spec.trim() === ALL_PROMPTS) return [...PROMPT_VERSIONS];
  const versions: PromptVersion[] = [];
  for (const part of spec.split(',')) {
    const name = part.trim();
    if (name === '') continue;
    if (!isPromptVersion(name))
      throw promptsProblem(`names no prompt version ${JSON.stringify(name)}`);
    versions.push(name);
  }
  if (versions.length === 0) throw promptsProblem('names no prompt version');
  return versions;
}
