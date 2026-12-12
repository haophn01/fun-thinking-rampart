import { AI_FEATURE_NAME } from '@rampart/api/contract';

/** The SSP workspace's sections, in tab order. `id` is the `?tab=` value. */
export const SSP_TABS = [
  { id: 'identification', label: 'Identification & roles' },
  { id: 'environment', label: 'Environment' },
  { id: 'assets', label: 'Assets' },
  { id: 'providers', label: 'Service providers & matrix' },
  { id: 'document-control', label: 'Document control' },
  { id: 'export', label: 'Lint & export' },
  // Shown only while AI drafts are on: `shownTabs`.
  { id: 'ai-drafts', label: AI_FEATURE_NAME },
] as const satisfies readonly { id: string; label: string }[];

export type SspTabId = (typeof SSP_TABS)[number]['id'];

/** The tabs to show: all of them while AI drafts are on, otherwise without the AI drafts tab. */
export function shownTabs(aiOn: boolean): readonly SspTab[] {
  return aiOn ? SSP_TABS : SSP_TABS.filter((tab) => tab.id !== 'ai-drafts');
}

export type SspTab = (typeof SSP_TABS)[number];

const DEFAULT_TAB: SspTabId = 'identification';

/** The tab a `?tab=` value names among `tabs`; none, an unknown one or one not shown is Identification. */
export function tabFromParam(value: string | null, tabs: readonly SspTab[] = SSP_TABS): SspTabId {
  return tabs.find((tab) => tab.id === value)?.id ?? DEFAULT_TAB;
}

/** The tab `step` places from `from`, wrapping at both ends. */
export function stepTab(
  from: SspTabId,
  step: number,
  tabs: readonly SspTab[] = SSP_TABS,
): SspTabId {
  const index = tabs.findIndex((tab) => tab.id === from);
  const next = (index + step + tabs.length) % tabs.length;
  return (tabs[next] ?? tabs[0] ?? SSP_TABS[0]).id;
}

/** A failure sentence in plain words, and the model tags it named (for the IT details). */
export interface PlainFailure {
  text: string;
  tags: readonly string[];
}

const MODEL_MISSING = /^The model (\S+) isn't in Ollama on this computer; pull it first$/;
// A `name:tag` that looks like a model: letters on both sides of the colon, so an address's port stays.
const MODEL_TAG = /(?<![\w.:/-])[a-z][a-z0-9._/-]*:[a-z0-9._-]*[a-z][a-z0-9._-]*/gi;

/**
 * Rewrites a draft's failure message so no model tag shows in the main text: the tag is returned
 * apart, for "Details for your IT helper".
 */
export function plainFailure(message: string): PlainFailure {
  const missing = MODEL_MISSING.exec(message);
  if (missing?.[1] !== undefined) {
    return {
      text: "The model isn't in Ollama on this computer yet. Your IT helper can add it: the details are below.",
      tags: [missing[1]],
    };
  }
  const tags: string[] = [];
  const text = message.replace(MODEL_TAG, (tag) => {
    tags.push(tag);
    return 'the model';
  });
  return { text: text.replace(/\b(the model) the model\b/gi, '$1'), tags };
}
