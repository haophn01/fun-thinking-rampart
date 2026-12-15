import { loadCatalog, type ObjectiveId, type RequirementId } from '@rampart/catalog';
import { eq } from 'drizzle-orm';
import type { AppDb } from '../db';
import { objectiveResult, requirementState } from '../db/tables';
import { AppError } from '../errors';
import { loadAssets } from '../ssp-data/assets/repository';
import { loadProviders } from '../ssp-data/providers/repository';
import { loadResponsibilityMatrix } from '../ssp-data/responsibilities/repository';
import { loadSystemRoles } from '../ssp-data/roles/repository';
import { loadSystemProfile } from '../system-profile/repository';
import { buildPrompt, selectPromptInput } from './prompt';
import type { DraftWorkspace, ObjectiveStatus, PromptResult } from './types';

// The one prompt path: the preview ("Show exactly what is sent") and the draft job both build a
// requirement's prompt through `promptFor`, so what the preview shows is byte for byte what a job
// sends. The workspace is read through the same reads the SSP's own routes make (live rows only:
// a removed role, asset or provider is left out), and each part is narrowed as it is read to the
// fields the prompt may use: no person, email, note, description or date ever reaches it.

/** The app's database or a transaction inside it, for reads. */
type Reader = Pick<AppDb, 'select'>;

/** The SSP workspace of `assessmentId`, narrowed to what the prompt may use. */
export async function loadDraftWorkspace(
  db: Reader,
  assessmentId: string,
): Promise<DraftWorkspace> {
  const profile = await loadSystemProfile(db, assessmentId);
  const roles = await loadSystemRoles(db, assessmentId);
  const assets = await loadAssets(db, assessmentId);
  const providers = await loadProviders(db, assessmentId);
  const matrix = await loadResponsibilityMatrix(db, assessmentId);
  const results = await db
    .select({ objectiveId: objectiveResult.objectiveId, status: objectiveResult.status })
    .from(objectiveResult)
    .where(eq(objectiveResult.assessmentId, assessmentId));
  const states = await db
    .select({
      requirementId: requirementState.requirementId,
      statement: requirementState.implementationStatement,
    })
    .from(requirementState)
    .where(eq(requirementState.assessmentId, assessmentId));

  const objectiveStatuses: Record<ObjectiveId, ObjectiveStatus> = {};
  for (const { objectiveId, status } of results) objectiveStatuses[objectiveId] = status;
  const statements: Record<RequirementId, string | null> = {};
  for (const { requirementId, statement } of states) statements[requirementId] = statement;

  return {
    profile: { systemName: profile.systemName },
    roles: roles.map((role) => ({ title: role.title })),
    assets: assets.map((item) => ({ category: item.category })),
    providers: providers.map((provider) => ({
      id: provider.id,
      name: provider.name,
      type: provider.providerType,
    })),
    responsibilities: matrix.rows.map((row) => ({
      requirementId: row.requirementId,
      party: row.party,
      providerId: row.provider?.id ?? null,
    })),
    requirements: loadCatalog().requirements,
    objectiveStatuses,
    statements,
  };
}

/** A requirement's prompt, and its objectives with their statuses (for the rubric). */
export interface PromptFor {
  result: PromptResult;
  objectives: { id: ObjectiveId; status: ObjectiveStatus }[];
}

/**
 * The prompt for one requirement of `assessmentId`, built fresh from the stored records (and the
 * requirement's reviewed help) in `LIVE_PROMPT_VERSION`, or `nothing-to-say`. A requirement the
 * catalog doesn't hold is 404 `not_found`.
 */
export async function promptFor(
  db: Reader,
  assessmentId: string,
  requirementId: string,
): Promise<PromptFor> {
  if (!loadCatalog().requirements.some((requirement) => requirement.id === requirementId)) {
    throw new AppError('not_found', 'No such requirement.');
  }
  const input = selectPromptInput(await loadDraftWorkspace(db, assessmentId), requirementId);
  return {
    result: buildPrompt(input),
    objectives: input.requirement.objectives.map(({ id, status }) => ({ id, status })),
  };
}
