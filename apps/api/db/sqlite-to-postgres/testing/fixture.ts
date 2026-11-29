// A synthetic Rampart install on SQLite, for the migration tool's tests and for a run by hand
// (`make-fixture.ts`). It is built the way the old app built its database: the legacy migrations
// (db/client.ts) up to `level`, then rows in every table that level has. Everything in it is
// made up: no real person, key or file. Never point a test at an install's own data folder.
import { randomBytes } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type Database from 'better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { auditHash, type HashedAuditFields } from '../../../src/audit/chain';
import { base32Encode } from '../../../src/auth/mfa/base32';
import {
  generateRecoveryCodes,
  hashRecoveryCode,
  normalizeRecoveryCode,
} from '../../../src/auth/mfa/recovery-codes';
import { totpStep } from '../../../src/auth/mfa/totp';
import { hashPassword } from '../../../src/auth/password';
import { deriveKeys, encryptSecret } from '../../../src/security/secrets';
import { docxEntries, samplePdf, samplePng, zipOf } from '../../../src/uploads/testing/samples';
import { sha256Hex } from '../../../storage';
import { openDb, runMigrations } from '../../client';

/** The legacy SQLite migrations, `apps/api/db/migrations`. */
const MIGRATIONS = fileURLToPath(new URL('../../migrations', import.meta.url));

/** The newest legacy migration: 0006. */
export const FIXTURE_LATEST_LEVEL = 6;

/**
 * The master key every fixture's secrets are sealed with, and its key file holds. A fixed test
 * key for synthetic data only.
 */
// nosemgrep: generic.secrets.security.detected-generic-secret.detected-generic-secret — a fixed key for synthetic test fixtures only
export const FIXTURE_SECRET_KEY = '5eedf1c7'.repeat(8); // gitleaks:allow

/** The fixture's rows' ids, fixed so tests can name them. */
export const FIXTURE_IDS = {
  assessment: '7c1e5a10-0000-4000-8000-000000000001',
  admin: '7c1e5a10-0000-4000-8000-0000000000a1',
  contributor: '7c1e5a10-0000-4000-8000-0000000000c2',
  evidenceFiles: '7c1e5a10-0000-4000-8000-0000000000e1',
  evidenceCui: '7c1e5a10-0000-4000-8000-0000000000e2',
  policy: '7c1e5a10-0000-4000-8000-0000000000f1',
  poamItem: '7c1e5a10-0000-4000-8000-0000000000b1',
  systemRole: '7c1e5a10-0000-4000-8000-0000000000d1',
  asset: '7c1e5a10-0000-4000-8000-0000000000d2',
  provider: '7c1e5a10-0000-4000-8000-0000000000d3',
  diagram: '7c1e5a10-0000-4000-8000-0000000000d4',
  revision: '7c1e5a10-0000-4000-8000-0000000000d5',
  approval: '7c1e5a10-0000-4000-8000-0000000000d6',
} as const;

/** How to sign in as the fixture's two users: made-up accounts on a made-up install. */
export const FIXTURE_ADMIN = {
  email: 'admin@fixture.example',
  displayName: 'Fixture Admin',
  password: 'fixture admin passphrase one', // gitleaks:allow
} as const;

export const FIXTURE_CONTRIBUTOR = {
  email: 'contributor@fixture.example',
  password: 'fixture contributor passphrase two', // gitleaks:allow
} as const;

/** The sign-in notice the fixture's `settings` row holds. */
export const FIXTURE_NOTICE = 'Authorized use only. Activity on this system is monitored.';

/** Where the fixture's clock starts: every stored timestamp is at or after it. */
const T0 = Date.parse('2026-10-01T09:00:00.000Z');
const at = (seconds: number) => new Date(T0 + seconds * 1000).toISOString();

/**
 * `hashed`: every audit event holds its chain hash. `legacy`: none does, as before the chain (and
 * below 0006, where the hash columns don't exist yet). `broken`: hashed, then the third event's
 * `after` was changed, so Verify calls it `hash_mismatch`.
 */
export type FixtureChain = 'hashed' | 'legacy' | 'broken';

export interface FixtureOptions {
  /** The last legacy migration applied, 0 to 6. Default 6. */
  level?: number;
  /** Default `hashed`. Below 0006 the log is always `legacy`. */
  chain?: FixtureChain;
  /** Leave the last transaction (the admin's latest sign-in) only in the `-wal` file. */
  wal?: boolean;
  /** How many audit events, the last one the latest sign-in. Default 12. */
  auditEvents?: number;
}

export interface FixtureFile {
  name: string;
  bytes: Uint8Array;
  sha256: string;
  /** `<files>/<first 2 hex>/<sha256>`, where the old app's folder store kept it. */
  path: string;
}

/** A version row that holds a stored file. */
export interface FixtureVersion {
  table: 'evidence_version' | 'policy_version';
  /** The evidence item's or the policy's id. */
  ownerId: string;
  version: number;
  fileName: string;
  sha256: string;
  size: number;
}

export interface SqliteFixture {
  dir: string;
  /** `<dir>/rampart.sqlite`. */
  sqlitePath: string;
  /** `<dir>/rampart.sqlite-wal` when built with `wal`, otherwise null (no file). */
  walPath: string | null;
  /** `<dir>/files`, the old app's STORAGE_PATH; it exists only when a stored file does. */
  filesPath: string;
  /** `<dir>/rampart-secret.key`, holding `FIXTURE_SECRET_KEY`. */
  keyPath: string;
  keyHex: string;
  level: number;
  /** The chain as built: `legacy` below 0006, whatever was asked. */
  chain: FixtureChain;
  admin: {
    id: string;
    email: string;
    password: string;
    /** Base32, as an authenticator app holds it; null below 0006 (no MFA columns). */
    totpSecret: string | null;
    recoveryCodes: string[];
  };
  contributor: {
    id: string;
    email: string;
    password: string;
    /** The secret of the enrollment they started but never confirmed; null below 0006. */
    pendingTotpSecret: string | null;
  };
  /** Distinct stored files, in the order they were first stored. */
  files: FixtureFile[];
  /** Every version row that holds a stored file. */
  versions: FixtureVersion[];
  /** Rows per table, for every table this level has. */
  rows: Record<string, number>;
  /** `sqlite_sequence`: each AUTOINCREMENT table's highest id ever given. */
  sequences: Record<string, number>;
  audit: { events: number; head: string | null };
  /** What only the `-wal` file holds when built with `wal`: the session and the last event. */
  lastTransaction: { sessionId: string; auditEventId: number | null };
  /** Every secret the install holds or its users know, for scans of the tool's output. */
  secrets: string[];
}

type Value = string | number | null;
type Row = Record<string, Value>;

/** Argon2id hashes are slow on purpose; one per password per process is enough for fixtures. */
const hashes = new Map<string, Promise<string>>();
function argon2Of(password: string): Promise<string> {
  let hash = hashes.get(password);
  if (hash === undefined) {
    hash = hashPassword(password, 'argon2id');
    hashes.set(password, hash);
  }
  return hash;
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.byteLength, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

/**
 * The three stored files: an evidence PDF, an evidence PNG and a policy .docx. Each carries this
 * build's salt (after the PDF's end, after the PNG's last chunk, as the zip's comment), so two
 * fixtures never share an object in a bucket.
 */
function fixtureFiles(salt: string): { pdf: Uint8Array; png: Uint8Array; docx: Uint8Array } {
  const tail = new TextEncoder().encode(`%fixture ${salt}\n`);
  return {
    pdf: concat(samplePdf(), tail),
    png: concat(samplePng(), tail),
    docx: zipOf(docxEntries(), { comment: `fixture ${salt}` }),
  };
}

/** A copy of the migrations folder with only its first `count` migrations (0000 onwards). */
function migrationsUpTo(folder: string, count: number): string {
  const journal = JSON.parse(readFileSync(join(MIGRATIONS, 'meta', '_journal.json'), 'utf8')) as {
    entries: { tag: string }[];
  };
  const entries = journal.entries.slice(0, count);
  mkdirSync(join(folder, 'meta'), { recursive: true });
  for (const entry of entries) {
    copyFileSync(join(MIGRATIONS, `${entry.tag}.sql`), join(folder, `${entry.tag}.sql`));
  }
  writeFileSync(join(folder, 'meta', '_journal.json'), JSON.stringify({ ...journal, entries }));
  return folder;
}

/** The table's columns, or null when this level doesn't have the table. */
function columnsOf(sqlite: Database.Database, table: string): Set<string> | null {
  const info = sqlite.pragma(`table_info("${table}")`) as { name: string }[];
  return info.length === 0 ? null : new Set(info.map((column) => column.name));
}

/** Inserts each row's columns that this level has; a table it doesn't have is skipped. */
function insertRows(sqlite: Database.Database, table: string, rows: readonly Row[]): void {
  const columns = columnsOf(sqlite, table);
  if (columns === null) return;
  for (const row of rows) {
    const keys = Object.keys(row).filter((key) => columns.has(key));
    const names = keys.map((key) => `"${key}"`).join(', ');
    const marks = keys.map(() => '?').join(', ');
    sqlite
      .prepare(`insert into "${table}" (${names}) values (${marks})`)
      .run(...keys.map((key) => row[key] ?? null));
  }
}

type EventFields = Omit<HashedAuditFields, 'prevHash'>;
type EventBody = Omit<EventFields, 'at' | 'requestId' | 'assessmentId'>;

/** The first events of the log, in order: setup, enrollment, a user, evidence, a policy, a reset. */
function earlyEvents(): EventBody[] {
  const { admin, contributor, evidenceFiles, policy } = FIXTURE_IDS;
  return [
    {
      actorUserId: null,
      action: 'user.created',
      entityType: 'user',
      entityId: admin,
      before: null,
      after: JSON.stringify({ email: FIXTURE_ADMIN.email, role: 'admin' }),
    },
    {
      actorUserId: admin,
      action: 'auth.mfa_enrolled',
      entityType: 'user',
      entityId: admin,
      before: null,
      after: JSON.stringify({ enrolled: true }),
    },
    {
      actorUserId: admin,
      action: 'user.created',
      entityType: 'user',
      entityId: contributor,
      before: null,
      after: JSON.stringify({ email: FIXTURE_CONTRIBUTOR.email, role: 'contributor' }),
    },
    {
      actorUserId: admin,
      action: 'evidence.created',
      entityType: 'evidence_item',
      entityId: evidenceFiles,
      before: null,
      after: JSON.stringify({ title: 'SSP export — “signed” copy' }),
    },
    {
      actorUserId: contributor,
      action: 'evidence.version_added',
      entityType: 'evidence_item',
      entityId: evidenceFiles,
      before: null,
      after: JSON.stringify({ version: 1, fileName: 'ssp-export.pdf' }),
    },
    {
      actorUserId: admin,
      action: 'policy.created',
      entityType: 'policy',
      entityId: policy,
      before: null,
      after: JSON.stringify({ title: 'Access control policy' }),
    },
    {
      actorUserId: admin,
      action: 'user.mfa_reset',
      entityType: 'user',
      entityId: contributor,
      before: JSON.stringify({ enrolled: true }),
      after: JSON.stringify({ enrolled: false }),
    },
  ];
}

/** Audit event `i` (1-based) of `count`, before its chain hash. The last is the latest sign-in. */
function auditEventAt(i: number, count: number, early: readonly EventBody[]): EventFields {
  const { admin, contributor, assessment } = FIXTURE_IDS;
  const base = { at: at(60 + i), assessmentId: assessment, requestId: `req-${String(i)}` };
  if (i === count) {
    return {
      ...base,
      actorUserId: admin,
      assessmentId: null,
      action: 'auth.signed_in',
      entityType: 'session',
      entityId: admin,
      before: null,
      after: JSON.stringify({ mfa: 'challenge' }),
    };
  }
  const known = early[i - 1];
  if (known !== undefined) return { ...base, ...known };
  return {
    ...base,
    actorUserId: i % 3 === 0 ? contributor : admin,
    action: 'objective_result.updated',
    entityType: 'objective_result',
    entityId: `3.1.${String((i % 22) + 1)}[a]`,
    before: JSON.stringify({ status: 'not_assessed' }),
    after: JSON.stringify({ status: i % 2 === 0 ? 'met' : 'not_met', note: `review ${String(i)}` }),
  };
}

/** The audit rows with their ids and chain columns, as `chain` asks. */
function auditRows(count: number, chain: FixtureChain): { rows: Row[]; head: string | null } {
  const early = earlyEvents();
  const rows: Row[] = [];
  let prevHash: string | null = null;
  for (let i = 1; i <= count; i += 1) {
    const fields = auditEventAt(i, count, early);
    const hash: string | null = chain === 'legacy' ? null : auditHash({ ...fields, prevHash });
    rows.push({
      id: i,
      at: fields.at,
      actor_user_id: fields.actorUserId,
      assessment_id: fields.assessmentId,
      action: fields.action,
      entity_type: fields.entityType,
      entity_id: fields.entityId,
      before: fields.before,
      after: fields.after,
      request_id: fields.requestId,
      prev_hash: chain === 'legacy' ? null : prevHash,
      hash,
    });
    if (hash !== null) prevHash = hash;
  }
  const third = rows[2];
  if (chain === 'broken' && third !== undefined) {
    third.after = JSON.stringify({ title: 'changed after it was hashed' });
  }
  return { rows, head: chain === 'legacy' ? null : prevHash };
}

/** Who made the row and changed it last, and when. */
function stamps(by: string, seconds: number): Row {
  return { created_by: by, created_at: at(seconds), updated_by: by, updated_at: at(seconds) };
}

/** The fixture's secrets and hashes, made fresh for each build (the key stays fixed). */
async function credentials() {
  const keys = deriveKeys(Buffer.from(FIXTURE_SECRET_KEY, 'hex'));
  const [adminHash = '', contributorHash = '', ...oldHashes] = await Promise.all(
    [
      FIXTURE_ADMIN.password,
      FIXTURE_CONTRIBUTOR.password,
      'fixture admin first passphrase', // gitleaks:allow
      'fixture admin second passphrase', // gitleaks:allow
      'fixture admin third passphrase', // gitleaks:allow
    ].map(argon2Of),
  );
  const totpSecret = base32Encode(randomBytes(20));
  const pendingSecret = base32Encode(randomBytes(20));
  const recoveryCodes = generateRecoveryCodes();
  const codeHash = (code: string) =>
    hashRecoveryCode(keys.recoveryCode, normalizeRecoveryCode(code) ?? '');
  return {
    adminHash,
    contributorHash,
    oldHashes,
    totpSecret,
    pendingSecret,
    recoveryCodes,
    adminCodeHashes: recoveryCodes.map(codeHash),
    oldContributorCodeHashes: generateRecoveryCodes().map(codeHash),
    sealedAdmin: encryptSecret(keys.mfaSecret, totpSecret, `user:${FIXTURE_IDS.admin}`),
    sealedContributor: encryptSecret(
      keys.mfaSecret,
      pendingSecret,
      `user:${FIXTURE_IDS.contributor}`,
    ),
    sessionId: sha256Hex(randomBytes(32)),
    csrfToken: randomBytes(24).toString('base64url'),
  };
}

type Credentials = Awaited<ReturnType<typeof credentials>>;
type Files = ReturnType<typeof fixtureFiles>;

/** When the admin finished two-step setup. */
const ENROLLED_AT = at(30);

function userRows(c: Credentials): Row[] {
  return [
    {
      id: FIXTURE_IDS.admin,
      email: FIXTURE_ADMIN.email,
      display_name: FIXTURE_ADMIN.displayName,
      role: 'admin',
      password_hash: c.adminHash,
      active: 1,
      failed_sign_ins: 0,
      locked_until: null,
      created_at: at(1),
      updated_at: at(40),
      must_change_password: 0,
      password_changed_at: at(20),
      mfa_secret_enc: c.sealedAdmin,
      mfa_last_step: totpStep(new Date(ENROLLED_AT)),
      mfa_enrolled_at: ENROLLED_AT,
    },
    {
      id: FIXTURE_IDS.contributor,
      email: FIXTURE_CONTRIBUTOR.email,
      display_name: 'Fixture Contributor — Ünïcödé “quoted”\nsecond line',
      role: 'contributor',
      password_hash: c.contributorHash,
      active: 1,
      failed_sign_ins: 2,
      locked_until: null,
      created_at: at(2),
      updated_at: at(50),
      must_change_password: 0,
      password_changed_at: at(3),
      mfa_secret_enc: c.sealedContributor,
      mfa_last_step: null,
      mfa_enrolled_at: null,
    },
  ];
}

/** The version rows of the evidence item with files, the CUI item, and the policy. */
function versionRows(files: Files): { evidence: Row[]; policy: Row[] } {
  const { admin, contributor, evidenceFiles, evidenceCui, policy } = FIXTURE_IDS;
  const stored = (bytes: Uint8Array) => ({
    contains_cui: 0,
    size: bytes.byteLength,
    sha256: sha256Hex(bytes),
    storage_key: sha256Hex(bytes),
    reference_location: null,
    reference_note: null,
  });
  return {
    evidence: [
      {
        evidence_id: evidenceFiles,
        version: 1,
        file_name: 'ssp-export.pdf',
        ...stored(files.pdf),
        created_by: contributor,
        created_at: at(12),
      },
      {
        evidence_id: evidenceFiles,
        version: 2,
        file_name: 'network.png',
        ...stored(files.png),
        created_by: admin,
        created_at: at(13),
      },
      {
        // The same bytes again: one object.
        evidence_id: evidenceFiles,
        version: 3,
        file_name: 'ssp-export (again).pdf',
        ...stored(files.pdf),
        created_by: admin,
        created_at: at(14),
      },
      {
        evidence_id: evidenceCui,
        version: 1,
        contains_cui: 1,
        file_name: null,
        size: null,
        sha256: null,
        storage_key: null,
        reference_location: 'CUI enclave share, folder SSP/2026',
        reference_note: 'Kept only in the enclave',
        created_by: admin,
        created_at: at(15),
      },
    ],
    policy: [
      {
        policy_id: policy,
        version: 1,
        file_name: 'access-control-policy.docx',
        size: files.docx.byteLength,
        sha256: sha256Hex(files.docx),
        storage_key: sha256Hex(files.docx),
        created_by: admin,
        created_at: at(16),
      },
    ],
  };
}

/** The SSP workspace rows (migration 0005), one per table. */
function sspRows(): [string, Row[]][] {
  const { admin, assessment, evidenceFiles, systemRole, asset, provider, diagram } = FIXTURE_IDS;
  return [
    [
      'ssp_profile',
      [
        {
          assessment_id: assessment,
          categorization: null,
          security_officer: 'Fixture Admin',
          security_officer_email: FIXTURE_ADMIN.email,
          organization_address: '1 Example Way, Springfield',
          organization_phone: '+1 555 0100',
          cui_categories: 'CTI',
          cui_locations: 'The enclave file share.',
          cui_entry_exit: 'Encrypted email only.',
          topology_narrative: 'One flat network behind a firewall.',
          data_flow_narrative: null,
          inventory_reference: 'https://inventory.fixture.example/list',
          maintenance_statement: null,
          review_cadence_months: 12,
          next_review_date: '2027-10-01',
          updated_by: admin,
          updated_at: at(22),
        },
      ],
    ],
    [
      'system_role',
      [
        {
          id: systemRole,
          assessment_id: assessment,
          title: 'System administrator',
          person: 'Fixture Admin',
          responsibilities: 'Accounts and patching.',
          user_count: 2,
          privileged: 1,
          ...stamps(admin, 23),
          removed_at: null,
        },
      ],
    ],
    [
      'asset',
      [
        {
          id: asset,
          assessment_id: assessment,
          name: 'Fixture laptop 1',
          category: 'cui',
          asset_type: 'Laptop',
          owner: 'Fixture Admin',
          location: 'Office',
          treatment: 'Encrypted disk.',
          out_of_scope_justification: null,
          ...stamps(admin, 24),
          removed_at: null,
        },
      ],
    ],
    [
      'service_provider',
      [
        {
          id: provider,
          assessment_id: assessment,
          name: 'Fixture Cloud',
          provider_type: 'cloud',
          fedramp_status: 'FedRAMP Moderate',
          services: 'Email',
          agreement_reference: 'MSA-1',
          ...stamps(admin, 25),
          removed_at: null,
        },
      ],
    ],
    [
      'responsibility',
      [
        {
          assessment_id: assessment,
          requirement_id: 'AC.L2-3.1.1',
          party: 'esp',
          provider_id: provider,
          note: 'The provider runs the identity system.',
          updated_by: admin,
          updated_at: at(26),
        },
      ],
    ],
    [
      'diagram_link',
      [
        {
          id: diagram,
          assessment_id: assessment,
          evidence_id: evidenceFiles,
          version: 2,
          kind: 'network',
          caption: 'Network diagram',
          ...stamps(admin, 27),
          removed_at: null,
        },
      ],
    ],
    [
      'ssp_revision',
      [
        {
          id: FIXTURE_IDS.revision,
          assessment_id: assessment,
          kind: 'manual',
          revised_on: '2026-10-01',
          description: 'First draft',
          made_by: 'Fixture Admin',
          created_by: admin,
          created_at: at(28),
        },
      ],
    ],
    [
      'ssp_approval',
      [
        {
          id: FIXTURE_IDS.approval,
          assessment_id: assessment,
          name: 'Fixture Owner',
          title: 'Owner',
          approved_on: '2026-10-02',
          ...stamps(admin, 29),
          removed_at: null,
        },
      ],
    ],
  ];
}

/** Every table but session and audit_event, in an order the foreign keys accept. */
function tableRows(c: Credentials, files: Files): [string, Row[]][] {
  const { admin, contributor, assessment, evidenceFiles, evidenceCui, policy } = FIXTURE_IDS;
  const versions = versionRows(files);
  return [
    [
      'assessment',
      [
        {
          id: assessment,
          type: 'self',
          conditional_status_date: null,
          catalog_version: 'nist-800-171-r2@1.0.0',
          created_at: at(0),
          updated_at: at(0),
        },
      ],
    ],
    ['user', userRows(c)],
    [
      'objective_result',
      [
        {
          assessment_id: assessment,
          objective_id: '3.1.1[a]',
          status: 'met',
          note: 'Accounts reviewed — see the “access list”.',
          updated_by: contributor,
          updated_at: at(17),
        },
      ],
    ],
    [
      'requirement_state',
      [
        {
          assessment_id: assessment,
          requirement_id: 'AC.L2-3.1.1',
          implementation_level: null,
          implementation_statement: 'Only approved accounts reach the enclave.',
          owner_user_id: admin,
          updated_by: admin,
          updated_at: at(18),
          planned_implementation: null,
          na_rationale: null,
        },
      ],
    ],
    [
      'poam_item',
      [
        {
          id: FIXTURE_IDS.poamItem,
          assessment_id: assessment,
          requirement_id: 'AC.L2-3.1.5',
          status: 'open',
          plan: 'Remove local admin rights from user laptops.',
          due: '2027-03-31',
          milestones: JSON.stringify([{ title: 'Inventory', due: '2026-12-15', doneOn: null }]),
          owner_user_id: admin,
          closed_on: null,
          closeout_note: null,
          confirmed_by: null,
          c3pao_name: null,
          closed_by: null,
          ...stamps(admin, 19),
        },
      ],
    ],
    [
      'evidence_item',
      [
        {
          id: evidenceFiles,
          assessment_id: assessment,
          title: 'SSP export — “signed” copy',
          description: 'The signed SSP and the network diagram.',
          contains_cui: 0,
          ...stamps(admin, 11),
        },
        {
          id: evidenceCui,
          assessment_id: assessment,
          title: 'CUI handling record',
          description: null,
          contains_cui: 1,
          ...stamps(admin, 15),
        },
      ],
    ],
    ['evidence_version', versions.evidence],
    ['evidence_link', [{ evidence_id: evidenceFiles, objective_id: '3.1.1[a]' }]],
    [
      'policy',
      [
        {
          id: policy,
          assessment_id: assessment,
          title: 'Access control policy',
          description: 'Who may reach what.',
          ...stamps(admin, 16),
        },
      ],
    ],
    ['policy_version', versions.policy],
    ['policy_link', [{ policy_id: policy, requirement_id: 'AC.L2-3.1.1' }]],
    [
      'system_profile',
      [
        {
          assessment_id: assessment,
          system_name: 'Fixture enclave',
          system_identifier: 'FX-1',
          organization_name: 'Fixture Machining LLC',
          cage_code: 'FX123',
          description: 'A made-up system for tests.',
          authorization_boundary: 'The enclave network.',
          environment: 'On premises.',
          interconnections: null,
          information_types: 'CUI//SP-CTI',
          system_owner: 'Fixture Owner',
          system_owner_email: 'owner@fixture.example',
          security_contact: 'Fixture Admin',
          security_contact_email: FIXTURE_ADMIN.email,
          updated_by: admin,
          updated_at: at(21),
        },
      ],
    ],
    ...sspRows(),
    [
      'password_history',
      c.oldHashes.map((hash, i) => ({
        id: i + 1,
        user_id: admin,
        password_hash: hash,
        created_at: at(4 + i),
      })),
    ],
    [
      'mfa_recovery_code',
      [
        ...c.adminCodeHashes.map((hash, i) => ({
          id: i + 1,
          user_id: admin,
          code_hash: hash,
          created_at: ENROLLED_AT,
          used_at: i === 0 ? at(45) : null,
        })),
        // The contributor's codes from before their reset (deleted below).
        ...c.oldContributorCodeHashes.map((hash, i) => ({
          id: c.adminCodeHashes.length + i + 1,
          user_id: contributor,
          code_hash: hash,
          created_at: at(31),
          used_at: null,
        })),
      ],
    ],
    [
      'settings',
      [{ id: 1, sign_in_notice: FIXTURE_NOTICE, updated_by: admin, updated_at: at(32) }],
    ],
  ];
}

function countRows(sqlite: Database.Database, tables: readonly string[]): Record<string, number> {
  const present = tables.filter((table) => columnsOf(sqlite, table) !== null).sort();
  return Object.fromEntries(
    present.map((table) => {
      const { n } = sqlite.prepare(`select count(*) as n from "${table}"`).get() as { n: number };
      return [table, n];
    }),
  );
}

function readSequences(sqlite: Database.Database): Record<string, number> {
  const exists = sqlite
    .prepare("select 1 from sqlite_master where type = 'table' and name = 'sqlite_sequence'")
    .get();
  if (exists === undefined) return {};
  const rows = sqlite.prepare('select name, seq from sqlite_sequence order by name').all() as {
    name: string;
    seq: number;
  }[];
  return Object.fromEntries(rows.map(({ name, seq }) => [name, seq]));
}

/**
 * Builds a full synthetic install in `dir` (made if missing; it should be empty): the SQLite
 * database `rampart.sqlite` at migration `level`, its stored files under `files/`, and the key
 * file `rampart-secret.key`. At 0006 it has a row in all 25 tables:
 * - an admin with a real argon2 hash, a sealed TOTP secret and 10 recovery codes, and a
 *   contributor not yet enrolled (an enrollment started, its pending secret sealed)
 * - an evidence item with a PDF, a PNG and the PDF again (one object), a CUI item with a
 *   reference, and a policy with a .docx
 * - the newest `password_history` and `mfa_recovery_code` rows deleted, so `sqlite_sequence` is
 *   ahead of both tables' max id
 * - with `wal`, the last transaction (the admin's latest sign-in) only in `rampart.sqlite-wal`
 */
export async function buildSqliteFixture(
  dir: string,
  options: FixtureOptions = {},
): Promise<SqliteFixture> {
  const level = options.level ?? FIXTURE_LATEST_LEVEL;
  if (!Number.isInteger(level) || level < 0 || level > FIXTURE_LATEST_LEVEL) {
    throw new RangeError(`level must be 0 to ${String(FIXTURE_LATEST_LEVEL)}`);
  }
  const chain: FixtureChain = level < FIXTURE_LATEST_LEVEL ? 'legacy' : (options.chain ?? 'hashed');
  const eventCount = options.auditEvents ?? 12;
  if (!Number.isInteger(eventCount) || eventCount < 0) {
    throw new RangeError('auditEvents must be a whole number');
  }
  const hasMfa = level >= FIXTURE_LATEST_LEVEL;
  const c = await credentials();
  const files = fixtureFiles(randomBytes(8).toString('hex'));
  const tables = tableRows(c, files);
  const audit = auditRows(eventCount, chain);
  const lastEvent = audit.rows.at(-1);
  const session: Row = {
    id: c.sessionId,
    user_id: FIXTURE_IDS.admin,
    csrf_token: c.csrfToken,
    created_at: at(60 + eventCount),
    last_seen_at: at(60 + eventCount),
    locked_at: null,
    mfa_pending: 0,
  };

  mkdirSync(dir, { recursive: true });
  const sqlitePath = join(dir, 'rampart.sqlite');
  const walPath = options.wal === true ? `${sqlitePath}-wal` : null;
  const staging = mkdtempSync(join(tmpdir(), 'rampart-fixture-'));
  const stagedPath = join(staging, 'rampart.sqlite');
  let rows: Record<string, number>;
  let sequences: Record<string, number>;
  try {
    const handle = openDb(stagedPath);
    try {
      if (level >= FIXTURE_LATEST_LEVEL) runMigrations(handle.db);
      else {
        const folder = migrationsUpTo(join(staging, 'migrations'), level + 1);
        migrate(handle.db, { migrationsFolder: folder });
      }
      const { sqlite } = handle;
      sqlite.transaction(() => {
        for (const [table, list] of tables) insertRows(sqlite, table, list);
        insertRows(sqlite, 'audit_event', audit.rows.slice(0, -1));
        // The contributor's MFA reset, and the newest history row gone: both tables'
        // sqlite_sequence is now ahead of their max id, which Postgres must not hand out again.
        if (columnsOf(sqlite, 'mfa_recovery_code') !== null) {
          sqlite
            .prepare('delete from mfa_recovery_code where user_id = ?')
            .run(FIXTURE_IDS.contributor);
        }
        if (columnsOf(sqlite, 'password_history') !== null) {
          sqlite
            .prepare(
              'delete from password_history where id = (select max(id) from password_history)',
            )
            .run();
        }
      })();
      // Everything so far into the main file; with `wal`, the last transaction stays in the -wal.
      sqlite.pragma('wal_checkpoint(TRUNCATE)');
      if (walPath !== null) sqlite.pragma('wal_autocheckpoint = 0');
      sqlite.transaction(() => {
        insertRows(sqlite, 'session', [session]);
        if (lastEvent !== undefined) insertRows(sqlite, 'audit_event', [lastEvent]);
      })();
      rows = countRows(sqlite, [...tables.map(([table]) => table), 'session', 'audit_event']);
      sequences = readSequences(sqlite);
      // The files as the old app left them: the main file and, with `wal`, its -wal (no -shm:
      // SQLite rebuilds that index from the -wal). Copied while this connection is idle, before
      // its close checkpoints the staged copy.
      if (walPath !== null) {
        writeFileSync(sqlitePath, readFileSync(stagedPath));
        writeFileSync(walPath, readFileSync(`${stagedPath}-wal`));
      }
    } finally {
      handle.sqlite.close();
    }
    if (walPath === null) writeFileSync(sqlitePath, readFileSync(stagedPath));
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }

  const filesPath = join(dir, 'files');
  const stored: FixtureFile[] = [];
  const versions: FixtureVersion[] = [];
  if (rows.evidence_version !== undefined) {
    const { evidence, policy } = versionRows(files);
    for (const row of [...evidence, ...policy]) {
      if (typeof row.sha256 !== 'string') continue;
      const isPolicy = typeof row.policy_id === 'string';
      versions.push({
        table: isPolicy ? 'policy_version' : 'evidence_version',
        ownerId: String(isPolicy ? row.policy_id : row.evidence_id),
        version: Number(row.version),
        fileName: String(row.file_name),
        sha256: row.sha256,
        size: Number(row.size),
      });
    }
    const named: [string, Uint8Array][] = [
      ['ssp-export.pdf', files.pdf],
      ['network.png', files.png],
      ['access-control-policy.docx', files.docx],
    ];
    for (const [name, bytes] of named) {
      const sha256 = sha256Hex(bytes);
      mkdirSync(join(filesPath, sha256.slice(0, 2)), { recursive: true });
      const path = join(filesPath, sha256.slice(0, 2), sha256);
      writeFileSync(path, bytes);
      stored.push({ name, bytes, sha256, path });
    }
  }

  const keyPath = join(dir, 'rampart-secret.key');
  writeFileSync(keyPath, `${FIXTURE_SECRET_KEY}\n`);
  const key = Buffer.from(FIXTURE_SECRET_KEY, 'hex');
  return {
    dir,
    sqlitePath,
    walPath,
    filesPath,
    keyPath,
    keyHex: FIXTURE_SECRET_KEY,
    level,
    chain,
    admin: {
      id: FIXTURE_IDS.admin,
      email: FIXTURE_ADMIN.email,
      password: FIXTURE_ADMIN.password,
      totpSecret: hasMfa ? c.totpSecret : null,
      recoveryCodes: hasMfa ? c.recoveryCodes : [],
    },
    contributor: {
      id: FIXTURE_IDS.contributor,
      email: FIXTURE_CONTRIBUTOR.email,
      password: FIXTURE_CONTRIBUTOR.password,
      pendingTotpSecret: hasMfa ? c.pendingSecret : null,
    },
    files: stored,
    versions,
    rows,
    sequences,
    audit: { events: eventCount, head: audit.head },
    lastTransaction: {
      sessionId: c.sessionId,
      auditEventId: lastEvent === undefined ? null : eventCount,
    },
    secrets: [
      c.adminHash,
      c.contributorHash,
      ...c.oldHashes,
      c.totpSecret,
      c.pendingSecret,
      c.sealedAdmin,
      c.sealedContributor,
      ...c.recoveryCodes,
      ...c.adminCodeHashes,
      ...c.oldContributorCodeHashes,
      c.sessionId,
      c.csrfToken,
      FIXTURE_SECRET_KEY,
      FIXTURE_SECRET_KEY.toUpperCase(),
      key.toString('base64'),
      key.toString('base64url'),
    ],
  };
}

/**
 * Opens the fixture's own SQLite file (never a copy the tool made) and runs `edit` on it, for the
 * tests that damage an install. Closing checkpoints any `-wal` into the file.
 */
export function editFixture(
  fixture: Pick<SqliteFixture, 'sqlitePath'>,
  edit: (sqlite: Database.Database) => void,
): void {
  const handle = openDb(fixture.sqlitePath);
  try {
    edit(handle.sqlite);
  } finally {
    handle.sqlite.close();
  }
}

/**
 * Runs `edit` with the audit log's append-only triggers dropped, then puts them back exactly as
 * they were, as someone holding the database file could: for the broken-chain tests.
 */
export function withoutAuditGuard(sqlite: Database.Database, edit: () => void): void {
  const triggers = sqlite
    .prepare(
      "select name, sql from sqlite_master where type = 'trigger' and tbl_name = 'audit_event'",
    )
    .all() as { name: string; sql: string }[];
  sqlite.transaction(() => {
    for (const { name } of triggers) sqlite.exec(`drop trigger "${name}"`);
    edit();
    for (const trigger of triggers) sqlite.exec(trigger.sql);
  })();
}

/** What `make-fixture.ts` prints: the paths the tool takes and how to sign in. */
export function fixtureSummary(fixture: SqliteFixture): string[] {
  const lines = [
    `SQLite file (--sqlite): ${fixture.sqlitePath}`,
    `Files folder (--files): ${fixture.filesPath}`,
    `Key file (SECRET_KEY_PATH): ${fixture.keyPath}`,
    `Admin: ${fixture.admin.email}, password "${fixture.admin.password}"`,
    `Contributor: ${fixture.contributor.email}, password "${fixture.contributor.password}"`,
  ];
  if (fixture.admin.totpSecret !== null) {
    lines.push(
      `Admin's TOTP secret (add it to an authenticator app): ${fixture.admin.totpSecret}`,
      `Admin's recovery codes: ${fixture.admin.recoveryCodes.join(' ')}`,
    );
  }
  return lines;
}
