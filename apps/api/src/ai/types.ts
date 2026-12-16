// The shapes the SSP draft prompt is built from. Pure data: nothing here reads a database, a
// clock or a file, and nothing outside src/ai/ imports this folder yet (sprint ai-bench).
import type { ObjectiveId, RequirementId } from '@rampart/catalog';
import type { z } from 'zod';
import type {
  AssetCategory,
  objectiveStatusSchema,
  ProviderType,
  ResponsibilityParty,
} from '../contract';

/** An objective's result, as the contract's `objectiveStatusSchema` spells it. */
export type ObjectiveStatus = z.infer<typeof objectiveStatusSchema>;

/** One objective of the requirement a draft is asked for, with its catalog text and status. */
export interface PromptObjective {
  id: ObjectiveId;
  text: string;
  status: ObjectiveStatus;
}

/** The requirement a draft is asked for: catalog id and text, and its objectives. */
export interface PromptRequirement {
  id: RequirementId;
  text: string;
  objectives: PromptObjective[];
}

/** A service provider by name and type; nothing else about it reaches the prompt. */
export interface PromptProvider {
  name: string;
  type: ProviderType;
}

/** This requirement's row of the responsibility matrix; `providerName` when the row names one. */
export interface PromptResponsibility {
  party: ResponsibilityParty;
  providerName: string | null;
}

/**
 * The reviewed plain-words help a prompt version may carry: what the requirement asks and the
 * mistakes assessors often see, each exactly as the catalog stores it. Explains the requirement;
 * never the shop's records. The help's example statement, usual evidence and review stamp are
 * never part of it.
 */
export interface PromptHelp {
  asks: string;
  commonMistakes: string[];
}

/**
 * Everything the prompt may say about the shop. `assetCategories` holds the
 * `ASSET_CATEGORY_LABELS` of the categories that hold at least one asset, in `ASSET_CATEGORIES`
 * order; `providers` every provider by name and type; `responsibility` this requirement's matrix
 * row, or null when none is recorded; `help` the requirement's reviewed help, or null when it has
 * none or it is not reviewed yet.
 */
export interface PromptInput {
  requirement: PromptRequirement;
  currentStatement: string | null;
  systemName: string | null;
  roleTitles: string[];
  assetCategories: string[];
  providers: PromptProvider[];
  responsibility: PromptResponsibility | null;
  help: PromptHelp | null;
}

/** A catalog requirement as the workspace holds it (a `Requirement` from `@rampart/catalog` fits). */
export interface DraftRequirement {
  id: RequirementId;
  text: string;
  objectives: readonly { id: ObjectiveId; text: string }[];
}

/**
 * What `selectPromptInput` reads: the SSP workspace's parts, each narrowed to the fields the
 * prompt may use. A wider object (the api's own rows, with their ids, dates, owners, notes and
 * emails) is accepted and everything beyond these fields is left behind.
 */
export interface DraftWorkspace {
  profile: { systemName: string | null };
  roles: readonly { title: string }[];
  assets: readonly { category: AssetCategory }[];
  providers: readonly { id: string; name: string; type: ProviderType }[];
  responsibilities: readonly {
    requirementId: RequirementId;
    party: ResponsibilityParty | null;
    providerId: string | null;
  }[];
  requirements: readonly DraftRequirement[];
  /** By objective id (unique catalog-wide); an objective without an entry is `not_assessed`. */
  objectiveStatuses: Readonly<Record<ObjectiveId, ObjectiveStatus>>;
  /** The implementation statement by requirement id; a missing or blank one reads as none. */
  statements: Readonly<Record<RequirementId, string | null>>;
}

/**
 * What `buildPrompt` answers: the prompt text with the version of the words that made it, or
 * `nothing-to-say` when no objective is met and there is no statement to work from.
 */
export type PromptResult =
  { kind: 'prompt'; version: string; text: string } | { kind: 'nothing-to-say' };
