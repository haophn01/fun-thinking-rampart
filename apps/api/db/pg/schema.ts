import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  type AnyPgColumn,
  customType,
  index,
  integer,
  pgTable,
  primaryKey,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import {
  ASSESSMENT_TYPES,
  ASSET_CATEGORIES,
  CLOSEOUT_CONFIRMERS,
  DIAGRAM_KINDS,
  IMPLEMENTATION_LEVELS,
  OBJECTIVE_STATUSES,
  POAM_STATUSES,
  PROVIDER_TYPES,
  RESPONSIBILITY_PARTIES,
  REVISION_KINDS,
  ROLES,
} from '../schema';
import type { AiDraftState } from '../../src/contract/ai';
import type { RefusedPlace, ScanState } from '../../src/uploads/scan-store';

// The Postgres twin of `db/schema.ts`: the same 25 tables, column names, order, nullability,
// CHECK names, keys and indexes (pod-docs/sprints/pg-foundation.md, "Postgres schema"), plus
// `ops_settings`, `ssp_ai_draft`, `file_scan` and `refused_upload`, the tables only Postgres has
// (they came after SQLite was retired). The comments on each column live in `db/schema.ts`; this file notes only where
// Postgres differs.
// The enum lists are the SQLite schema's own, re-exported so both modules export the same names.
export {
  ASSESSMENT_TYPES,
  ASSET_CATEGORIES,
  CLOSEOUT_CONFIRMERS,
  DIAGRAM_KINDS,
  IMPLEMENTATION_LEVELS,
  OBJECTIVE_STATUSES,
  POAM_STATUSES,
  PROVIDER_TYPES,
  RESPONSIBILITY_PARTIES,
  REVISION_KINDS,
  ROLES,
};

/** An ISO 8601 UTC timestamp with milliseconds, byte for byte the SQLite `isoNow` format. */
const isoNow = sql`to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

/**
 * Every SQLite `text` column: `text COLLATE "C"`, so comparison and `ORDER BY` follow byte
 * order, as SQLite's BINARY collation does. Timestamps, dates and JSON stay text, unchanged.
 */
const text = customType<{ data: string; driverData: string }>({
  dataType: () => 'text COLLATE "C"',
});

/** `user.email` (SQLite `text COLLATE NOCASE`): compared without case, from the citext extension. */
const citext = customType<{ data: string; driverData: string }>({
  dataType: () => 'citext',
});

/** A text column holding one of the values of list `T`. A CHECK enforces it; the type narrows it. */
function enumText<T extends readonly string[]>(name: string) {
  return text(name).$type<T[number]>();
}

export const assessment = pgTable(
  'assessment',
  {
    id: text('id').primaryKey(),
    type: enumText<typeof ASSESSMENT_TYPES>('type').notNull().default('self'),
    conditionalStatusDate: text('conditional_status_date'),
    catalogVersion: text('catalog_version').notNull(),
    createdAt: text('created_at').notNull().default(isoNow),
    updatedAt: text('updated_at').notNull().default(isoNow),
  },
  (table) => [check('assessment_type_check', sql`${table.type} in ('self', 'c3pao')`)],
);

// `user` is a reserved word in Postgres; drizzle quotes it, and raw SQL must write "user".
// `user_active_check` is dropped: the boolean type enforces it.
export const user = pgTable(
  'user',
  {
    id: text('id').primaryKey(),
    email: citext('email').notNull(),
    displayName: text('display_name').notNull(),
    role: enumText<typeof ROLES>('role').notNull(),
    passwordHash: text('password_hash').notNull(),
    active: boolean('active').notNull().default(true),
    failedSignIns: integer('failed_sign_ins').notNull().default(0),
    lockedUntil: text('locked_until'),
    createdAt: text('created_at').notNull().default(isoNow),
    updatedAt: text('updated_at').notNull().default(isoNow),
    mustChangePassword: boolean('must_change_password').notNull().default(false),
    passwordChangedAt: text('password_changed_at'),
    mfaSecretEnc: text('mfa_secret_enc'),
    mfaLastStep: integer('mfa_last_step'),
    mfaEnrolledAt: text('mfa_enrolled_at'),
  },
  (table) => [
    uniqueIndex('user_email_unique').on(table.email),
    check('user_role_check', sql`${table.role} in ('admin', 'contributor')`),
  ],
);

export const session = pgTable(
  'session',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    csrfToken: text('csrf_token').notNull(),
    createdAt: text('created_at').notNull(),
    lastSeenAt: text('last_seen_at').notNull(),
    lockedAt: text('locked_at'),
    mfaPending: boolean('mfa_pending').notNull().default(false),
  },
  (table) => [index('session_user_id_idx').on(table.userId)],
);

/**
 * Append-only. Migration 0001_audit_triggers refuses (P0001 "audit_event is append-only") any
 * DELETE, any TRUNCATE, and any UPDATE except filling a row's null `prev_hash` and `hash` once
 * with every other column unchanged.
 */
export const auditEvent = pgTable(
  'audit_event',
  {
    // An identity, not serial, so a migration from SQLite can keep the ids.
    id: integer('id').primaryKey().generatedByDefaultAsIdentity(),
    at: text('at').notNull(),
    actorUserId: text('actor_user_id').references(() => user.id),
    assessmentId: text('assessment_id').references(() => assessment.id),
    action: text('action').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id').notNull(),
    before: text('before'),
    after: text('after'),
    requestId: text('request_id'),
    prevHash: text('prev_hash'),
    hash: text('hash'),
  },
  (table) => [index('audit_event_entity_idx').on(table.entityType, table.entityId, table.id)],
);

export const objectiveResult = pgTable(
  'objective_result',
  {
    assessmentId: text('assessment_id')
      .notNull()
      .references(() => assessment.id),
    objectiveId: text('objective_id').notNull(),
    status: enumText<typeof OBJECTIVE_STATUSES>('status').notNull(),
    note: text('note'),
    updatedBy: text('updated_by')
      .notNull()
      .references(() => user.id),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.assessmentId, table.objectiveId] }),
    check(
      'objective_result_status_check',
      sql`${table.status} in ('met', 'not_met', 'na', 'not_assessed')`,
    ),
  ],
);

export const requirementState = pgTable(
  'requirement_state',
  {
    assessmentId: text('assessment_id')
      .notNull()
      .references(() => assessment.id),
    requirementId: text('requirement_id').notNull(),
    implementationLevel: enumText<typeof IMPLEMENTATION_LEVELS>('implementation_level'),
    implementationStatement: text('implementation_statement'),
    ownerUserId: text('owner_user_id').references(() => user.id),
    updatedBy: text('updated_by')
      .notNull()
      .references(() => user.id),
    updatedAt: text('updated_at').notNull(),
    plannedImplementation: text('planned_implementation'),
    naRationale: text('na_rationale'),
  },
  (table) => [
    primaryKey({ columns: [table.assessmentId, table.requirementId] }),
    check(
      'requirement_state_level_check',
      sql`${table.implementationLevel} in ('none', 'partial')`,
    ),
  ],
);

export const poamItem = pgTable(
  'poam_item',
  {
    id: text('id').primaryKey(),
    assessmentId: text('assessment_id')
      .notNull()
      .references(() => assessment.id),
    requirementId: text('requirement_id').notNull(),
    status: enumText<typeof POAM_STATUSES>('status').notNull().default('open'),
    plan: text('plan').notNull(),
    due: text('due').notNull(),
    milestones: text('milestones').notNull().default('[]'),
    ownerUserId: text('owner_user_id').references(() => user.id),
    closedOn: text('closed_on'),
    closeoutNote: text('closeout_note'),
    confirmedBy: enumText<typeof CLOSEOUT_CONFIRMERS>('confirmed_by'),
    c3paoName: text('c3pao_name'),
    closedBy: text('closed_by').references(() => user.id),
    createdBy: text('created_by')
      .notNull()
      .references(() => user.id),
    createdAt: text('created_at').notNull(),
    updatedBy: text('updated_by')
      .notNull()
      .references(() => user.id),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    check('poam_item_status_check', sql`${table.status} in ('open', 'closed')`),
    check('poam_item_confirmed_by_check', sql`${table.confirmedBy} in ('organization', 'c3pao')`),
    check(
      'poam_item_closeout_check',
      sql`(${table.status} = 'open' and ${table.closedOn} is null and ${table.closeoutNote} is null
        and ${table.confirmedBy} is null and ${table.c3paoName} is null and ${table.closedBy} is null)
        or (${table.status} = 'closed' and ${table.closedOn} is not null
        and ${table.confirmedBy} is not null and ${table.closedBy} is not null)`,
    ),
    uniqueIndex('poam_item_open_requirement_unique')
      .on(table.assessmentId, table.requirementId)
      .where(sql`status = 'open'`),
  ],
);

// `evidence_item_contains_cui_check` is dropped: the boolean type enforces it.
export const evidenceItem = pgTable('evidence_item', {
  id: text('id').primaryKey(),
  assessmentId: text('assessment_id')
    .notNull()
    .references(() => assessment.id),
  title: text('title').notNull(),
  description: text('description'),
  containsCui: boolean('contains_cui').notNull(),
  createdBy: text('created_by')
    .notNull()
    .references(() => user.id),
  createdAt: text('created_at').notNull(),
  updatedBy: text('updated_by')
    .notNull()
    .references(() => user.id),
  updatedAt: text('updated_at').notNull(),
});

export const evidenceVersion = pgTable(
  'evidence_version',
  {
    evidenceId: text('evidence_id')
      .notNull()
      .references(() => evidenceItem.id),
    version: integer('version').notNull(),
    containsCui: boolean('contains_cui').notNull(),
    fileName: text('file_name'),
    size: integer('size'),
    sha256: text('sha256'),
    storageKey: text('storage_key'),
    referenceLocation: text('reference_location'),
    referenceNote: text('reference_note'),
    createdBy: text('created_by')
      .notNull()
      .references(() => user.id),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.evidenceId, table.version] }),
    check('evidence_version_version_check', sql`${table.version} >= 1`),
    // Three kinds of row (migration 0003, sprint cui-and-open): a file, a CUI file (sealed with
    // the master key: `storage_key` names the sealed bytes, `sha256` and `size` are the
    // plaintext's), and a CUI reference to where a file lives.
    check(
      'evidence_version_kind_check',
      sql`(${table.containsCui} = false and ${table.fileName} is not null and ${table.size} is not null
        and ${table.sha256} is not null and ${table.storageKey} is not null
        and length(${table.sha256}) = 64 and ${table.sha256} !~ '[^0-9a-f]'
        and ${table.size} >= 1
        and ${table.referenceLocation} is null and ${table.referenceNote} is null)
        or (${table.containsCui} = true and ${table.fileName} is not null and ${table.size} is not null
        and ${table.sha256} is not null and ${table.storageKey} is not null
        and length(${table.sha256}) = 64 and ${table.sha256} !~ '[^0-9a-f]'
        and ${table.size} >= 1
        and ${table.referenceLocation} is null and ${table.referenceNote} is null)
        or (${table.containsCui} = true and ${table.fileName} is null and ${table.size} is null
        and ${table.sha256} is null and ${table.storageKey} is null
        and ${table.referenceLocation} is not null)`,
    ),
  ],
);

export const evidenceLink = pgTable(
  'evidence_link',
  {
    evidenceId: text('evidence_id')
      .notNull()
      .references(() => evidenceItem.id),
    objectiveId: text('objective_id').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.evidenceId, table.objectiveId] }),
    index('evidence_link_objective_id_idx').on(table.objectiveId),
  ],
);

export const policy = pgTable('policy', {
  id: text('id').primaryKey(),
  assessmentId: text('assessment_id')
    .notNull()
    .references(() => assessment.id),
  title: text('title').notNull(),
  description: text('description'),
  createdBy: text('created_by')
    .notNull()
    .references(() => user.id),
  createdAt: text('created_at').notNull(),
  updatedBy: text('updated_by')
    .notNull()
    .references(() => user.id),
  updatedAt: text('updated_at').notNull(),
});

export const policyVersion = pgTable(
  'policy_version',
  {
    policyId: text('policy_id')
      .notNull()
      .references(() => policy.id),
    version: integer('version').notNull(),
    fileName: text('file_name').notNull(),
    size: integer('size').notNull(),
    sha256: text('sha256').notNull(),
    storageKey: text('storage_key').notNull(),
    createdBy: text('created_by')
      .notNull()
      .references(() => user.id),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.policyId, table.version] }),
    check('policy_version_version_check', sql`${table.version} >= 1`),
    check(
      'policy_version_file_check',
      sql`length(${table.sha256}) = 64 and ${table.sha256} !~ '[^0-9a-f]'
        and ${table.size} >= 1`,
    ),
  ],
);

export const policyLink = pgTable(
  'policy_link',
  {
    policyId: text('policy_id')
      .notNull()
      .references(() => policy.id),
    requirementId: text('requirement_id').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.policyId, table.requirementId] }),
    index('policy_link_requirement_id_idx').on(table.requirementId),
  ],
);

export const systemProfile = pgTable('system_profile', {
  assessmentId: text('assessment_id')
    .primaryKey()
    .references(() => assessment.id),
  systemName: text('system_name'),
  systemIdentifier: text('system_identifier'),
  organizationName: text('organization_name'),
  cageCode: text('cage_code'),
  description: text('description'),
  authorizationBoundary: text('authorization_boundary'),
  environment: text('environment'),
  interconnections: text('interconnections'),
  informationTypes: text('information_types'),
  systemOwner: text('system_owner'),
  systemOwnerEmail: text('system_owner_email'),
  securityContact: text('security_contact'),
  securityContactEmail: text('security_contact_email'),
  updatedBy: text('updated_by')
    .notNull()
    .references(() => user.id),
  updatedAt: text('updated_at').notNull(),
});

/** `created_by`, `created_at`, `updated_by`, `updated_at`, as in `db/schema.ts`. */
function stamps() {
  return {
    createdBy: text('created_by')
      .notNull()
      .references(() => user.id),
    createdAt: text('created_at').notNull(),
    updatedBy: text('updated_by')
      .notNull()
      .references(() => user.id),
    updatedAt: text('updated_at').notNull(),
  };
}

/** A UUID generated by the api, and the assessment the row belongs to. */
function collectionKeys() {
  return {
    id: text('id').primaryKey(),
    assessmentId: text('assessment_id')
      .notNull()
      .references(() => assessment.id),
  };
}

export const sspProfile = pgTable(
  'ssp_profile',
  {
    assessmentId: text('assessment_id')
      .primaryKey()
      .references(() => assessment.id),
    categorization: text('categorization'),
    securityOfficer: text('security_officer'),
    securityOfficerEmail: text('security_officer_email'),
    organizationAddress: text('organization_address'),
    organizationPhone: text('organization_phone'),
    cuiCategories: text('cui_categories'),
    cuiLocations: text('cui_locations'),
    cuiEntryExit: text('cui_entry_exit'),
    topologyNarrative: text('topology_narrative'),
    dataFlowNarrative: text('data_flow_narrative'),
    inventoryReference: text('inventory_reference'),
    maintenanceStatement: text('maintenance_statement'),
    reviewCadenceMonths: integer('review_cadence_months').notNull(),
    nextReviewDate: text('next_review_date'),
    updatedBy: text('updated_by')
      .notNull()
      .references(() => user.id),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    check('ssp_profile_review_cadence_check', sql`${table.reviewCadenceMonths} between 1 and 60`),
  ],
);

// `system_role_privileged_check` is dropped: the boolean type enforces it.
export const systemRole = pgTable(
  'system_role',
  {
    ...collectionKeys(),
    title: text('title').notNull(),
    person: text('person'),
    responsibilities: text('responsibilities'),
    userCount: integer('user_count').notNull(),
    privileged: boolean('privileged').notNull(),
    ...stamps(),
    removedAt: text('removed_at'),
  },
  (table) => [check('system_role_user_count_check', sql`${table.userCount} >= 0`)],
);

export const asset = pgTable(
  'asset',
  {
    ...collectionKeys(),
    name: text('name').notNull(),
    category: enumText<typeof ASSET_CATEGORIES>('category').notNull(),
    assetType: text('asset_type'),
    owner: text('owner'),
    location: text('location'),
    treatment: text('treatment'),
    outOfScopeJustification: text('out_of_scope_justification'),
    ...stamps(),
    removedAt: text('removed_at'),
  },
  (table) => [
    check(
      'asset_category_check',
      sql`${table.category} in ('cui', 'spa', 'crma', 'specialized', 'out_of_scope')`,
    ),
    check(
      'asset_out_of_scope_justification_check',
      sql`${table.category} <> 'out_of_scope' or ${table.outOfScopeJustification} is not null`,
    ),
  ],
);

export const serviceProvider = pgTable(
  'service_provider',
  {
    ...collectionKeys(),
    name: text('name').notNull(),
    providerType: enumText<typeof PROVIDER_TYPES>('provider_type').notNull(),
    fedrampStatus: text('fedramp_status'),
    services: text('services'),
    agreementReference: text('agreement_reference'),
    ...stamps(),
    removedAt: text('removed_at'),
  },
  (table) => [
    check(
      'service_provider_type_check',
      sql`${table.providerType} in ('cloud', 'msp', 'mssp', 'other')`,
    ),
  ],
);

export const responsibility = pgTable(
  'responsibility',
  {
    assessmentId: text('assessment_id')
      .notNull()
      .references(() => assessment.id),
    requirementId: text('requirement_id').notNull(),
    party: enumText<typeof RESPONSIBILITY_PARTIES>('party'),
    providerId: text('provider_id').references(() => serviceProvider.id),
    note: text('note'),
    updatedBy: text('updated_by')
      .notNull()
      .references(() => user.id),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.assessmentId, table.requirementId] }),
    check('responsibility_party_check', sql`${table.party} in ('organization', 'esp', 'shared')`),
    // `party is not null` comes first: with a null party `in (…)` is null, and a null check passes.
    check(
      'responsibility_provider_check',
      sql`(${table.party} is not null and ${table.party} in ('esp', 'shared')
        and ${table.providerId} is not null)
        or ((${table.party} is null or ${table.party} = 'organization')
        and ${table.providerId} is null)`,
    ),
    index('responsibility_provider_id_idx').on(table.providerId),
  ],
);

export const diagramLink = pgTable(
  'diagram_link',
  {
    ...collectionKeys(),
    evidenceId: text('evidence_id')
      .notNull()
      .references(() => evidenceItem.id),
    version: integer('version'),
    kind: enumText<typeof DIAGRAM_KINDS>('kind').notNull(),
    caption: text('caption').notNull(),
    ...stamps(),
    removedAt: text('removed_at'),
  },
  (table) => [
    check('diagram_link_version_check', sql`${table.version} >= 1`),
    check('diagram_link_kind_check', sql`${table.kind} in ('network', 'data_flow', 'other')`),
  ],
);

/** Append-only by api convention only (no trigger), as in SQLite. */
export const sspRevision = pgTable(
  'ssp_revision',
  {
    ...collectionKeys(),
    kind: enumText<typeof REVISION_KINDS>('kind').notNull(),
    revisedOn: text('revised_on').notNull(),
    description: text('description').notNull(),
    madeBy: text('made_by').notNull(),
    createdBy: text('created_by')
      .notNull()
      .references(() => user.id),
    createdAt: text('created_at').notNull(),
  },
  (table) => [check('ssp_revision_kind_check', sql`${table.kind} in ('export', 'manual')`)],
);

export const sspApproval = pgTable('ssp_approval', {
  ...collectionKeys(),
  name: text('name').notNull(),
  title: text('title').notNull(),
  approvedOn: text('approved_on'),
  ...stamps(),
  removedAt: text('removed_at'),
});

export const passwordHistory = pgTable(
  'password_history',
  {
    id: integer('id').primaryKey().generatedByDefaultAsIdentity(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id),
    passwordHash: text('password_hash').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [index('password_history_user_id_idx').on(table.userId, table.id)],
);

export const mfaRecoveryCode = pgTable(
  'mfa_recovery_code',
  {
    id: integer('id').primaryKey().generatedByDefaultAsIdentity(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id),
    codeHash: text('code_hash').notNull(),
    createdAt: text('created_at').notNull(),
    usedAt: text('used_at'),
  },
  (table) => [index('mfa_recovery_code_user_id_idx').on(table.userId)],
);

// A plain integer key, not an identity: the single row is always id 1.
export const settings = pgTable(
  'settings',
  {
    id: integer('id').primaryKey(),
    signInNotice: text('sign_in_notice'),
    updatedBy: text('updated_by')
      .notNull()
      .references(() => user.id),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [check('settings_single_row_check', sql`${table.id} = 1`)],
);

/**
 * Postgres only (installer sprint, migration 0002): the ops api's settings, one row per key
 * (`helper`, `wizard`), each value JSON text checked against `opsSettingSchemas` when it is read.
 * The SQLite schema has no twin, so the migration tool skips it. Written only by
 * `src/ops/settings.ts`, inside `writeTx`, with an audit event.
 */
export const opsSettings = pgTable('ops_settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedBy: text('updated_by').references(() => user.id),
  updatedAt: text('updated_at').notNull(),
});

/**
 * Postgres only (ai-drafts sprint, migration 0004): the AI draft queue. Each row is one drafted
 * implementation statement for one requirement, from `queued` through `running` to `drafted`,
 * then `accepted` or `discarded` by a person; a job that couldn't draft is `failed`. `queued`,
 * `running` and `drafted` are open, and a requirement has at most one open row. The checks hold
 * `aiDraftSchema`'s rules: a drafted or accepted row has its text, model, prompt version and
 * rubric (`RubricResult` as JSON), a decided row its time (an accepted one its person too), and a
 * failed one its message. Written only by `src/ai/store.ts`, inside the caller's `writeTx`; the
 * SQLite schema has no twin, so the migration tool skips it.
 */
export const sspAiDraft = pgTable(
  'ssp_ai_draft',
  {
    // A UUID, as text.
    id: text('id').primaryKey(),
    assessmentId: text('assessment_id')
      .notNull()
      .references(() => assessment.id),
    requirementId: text('requirement_id').notNull(),
    // One of `AI_DRAFT_STATES`.
    state: text('state').$type<AiDraftState>().notNull(),
    runNow: boolean('run_now').notNull().default(false),
    draftText: text('draft_text'),
    model: text('model'),
    promptVersion: text('prompt_version'),
    rubric: text('rubric'),
    failure: text('failure'),
    queuedBy: text('queued_by')
      .notNull()
      .references(() => user.id),
    queuedAt: text('queued_at').notNull(),
    startedAt: text('started_at'),
    finishedAt: text('finished_at'),
    decidedAt: text('decided_at'),
    decidedBy: text('decided_by').references(() => user.id),
  },
  (table) => [
    check(
      'ssp_ai_draft_state_check',
      sql`${table.state} in ('queued', 'running', 'drafted', 'accepted', 'discarded', 'failed')`,
    ),
    check(
      'ssp_ai_draft_drafted_check',
      sql`${table.state} not in ('drafted', 'accepted')
        or (${table.draftText} is not null and ${table.model} is not null
        and ${table.promptVersion} is not null and ${table.rubric} is not null)`,
    ),
    check(
      'ssp_ai_draft_decided_check',
      sql`(${table.state} not in ('accepted', 'discarded') or ${table.decidedAt} is not null)
        and (${table.state} <> 'accepted' or ${table.decidedBy} is not null)`,
    ),
    check(
      'ssp_ai_draft_failed_check',
      sql`${table.state} <> 'failed' or ${table.failure} is not null`,
    ),
    // The contract reads each of these as at least one character when it is there.
    check(
      'ssp_ai_draft_nonempty_check',
      sql`(${table.model} is null or ${table.model} <> '')
        and (${table.promptVersion} is null or ${table.promptVersion} <> '')
        and (${table.failure} is null or ${table.failure} <> '')`,
    ),
    uniqueIndex('ssp_ai_draft_open_unique')
      .on(table.assessmentId, table.requirementId)
      .where(sql`state in ('queued', 'running', 'drafted')`),
  ],
);

/** A SHA-256 in the form every file column keeps it: 64 lower-case hex characters. */
const isSha256 = (column: AnyPgColumn) => sql`length(${column}) = 64 and ${column} !~ '[^0-9a-f]'`;

/**
 * Postgres only (scan sprint, migration 0005): each stored file's last answer from the PC's
 * antivirus, one row per file by its plaintext SHA-256 (the same bytes in two places are one
 * file). `state` is one of `SCAN_STATES`; a `threat` row names its threat, any other has none. A
 * file with no row reads as `not_checked`. Written only by `src/uploads/scan-store.ts`, inside
 * the caller's `writeTx`; the SQLite schema has no twin, so the migration tool skips it.
 */
export const fileScan = pgTable(
  'file_scan',
  {
    sha256: text('sha256').primaryKey(),
    state: text('state').$type<ScanState>().notNull(),
    // The antivirus that answered, as Windows names it; null when none answered or it has no name.
    antivirus: text('antivirus'),
    threat: text('threat'),
    checkedAt: text('checked_at').notNull(),
  },
  (table) => [
    check('file_scan_sha256_check', isSha256(table.sha256)),
    check('file_scan_state_check', sql`${table.state} in ('clean', 'not_checked', 'threat')`),
    check(
      'file_scan_threat_check',
      sql`(${table.state} = 'threat') = (${table.threat} is not null)
        and (${table.threat} is null or ${table.threat} <> '')`,
    ),
  ],
);

/**
 * Postgres only (scan sprint, migration 0005): each upload the PC's antivirus refused, for an
 * admin to review. It keeps the file's name, SHA-256, size and threat, never its bytes. `place`
 * is one of `REFUSED_PLACES`, and `item_id` the evidence item or policy it was meant for (no key:
 * either table). A review has both its person and its time, or neither. Written only by
 * `src/uploads/scan-store.ts`, inside the caller's `writeTx`; the migration tool skips it.
 */
export const refusedUpload = pgTable(
  'refused_upload',
  {
    id: uuid('id').primaryKey(),
    fileName: text('file_name').notNull(),
    sha256: text('sha256').notNull(),
    size: integer('size').notNull(),
    threat: text('threat').notNull(),
    antivirus: text('antivirus'),
    place: text('place').$type<RefusedPlace>().notNull(),
    itemId: text('item_id').notNull(),
    uploadedBy: text('uploaded_by')
      .notNull()
      .references(() => user.id),
    uploadedAt: text('uploaded_at').notNull(),
    reviewedBy: text('reviewed_by').references(() => user.id),
    reviewedAt: text('reviewed_at'),
  },
  (table) => [
    check('refused_upload_sha256_check', isSha256(table.sha256)),
    check('refused_upload_size_check', sql`${table.size} >= 1`),
    check('refused_upload_threat_check', sql`${table.threat} <> ''`),
    check('refused_upload_place_check', sql`${table.place} in ('evidence', 'policy')`),
    check(
      'refused_upload_reviewed_check',
      sql`(${table.reviewedBy} is null) = (${table.reviewedAt} is null)`,
    ),
  ],
);
