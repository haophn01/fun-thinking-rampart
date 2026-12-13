import type Database from 'better-sqlite3';
import postgres from 'postgres';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describePg, pgTestUrl } from '../../src/testing/pg/env';
import { createScratchDatabase, type ScratchDatabase } from '../../src/testing/pg/scratch';
import { openDb, runMigrations } from '../client';
import { POSTGRES_ONLY_TABLES } from '../sqlite-to-postgres/tables';
import { runPgMigrations } from './migrate';
import { readPgShape, readSqliteShape } from './testing/shape';

// Constraint-behaviour parity: one table of raw-SQL cases runs on a migrated SQLite database and a
// migrated Postgres one, and each engine's outcome is pinned. Where the engines differ on purpose,
// the case names both outcomes, and the list of such cases is pinned too.

const AT = '2026-11-20T10:00:00.000Z';
const SHA = 'a'.repeat(64);

/** How a statement ended, in terms both engines share. */
type Outcome = string;
type EngineName = 'sqlite' | 'postgres';

interface Step {
  /** Runs first; a refusal here is the case's outcome, as `setup refused: …`. */
  setup?: string;
  /** The statement whose outcome is the case's. */
  sql: string;
  /** A query run after `sql` in the same transaction, even when `sql` was refused. */
  after?: string;
}

interface Result {
  outcome: Outcome;
  after?: unknown[][];
}

/** Every case runs in a transaction that is rolled back, so the base rows stay as they are. */
interface Engine {
  name: EngineName;
  run(step: Step): Promise<Result>;
}

function sqliteOutcome(error: unknown): Outcome {
  const message = error instanceof Error ? error.message : String(error);
  const check = /^CHECK constraint failed: (\w+)/.exec(message);
  if (check) return `check:${check[1] ?? ''}`;
  const unique = /^UNIQUE constraint failed: (\w+)\./.exec(message);
  if (unique) return `unique:${unique[1] ?? ''}`;
  const notNull = /^NOT NULL constraint failed: (\w+\.\w+)/.exec(message);
  if (notNull) return `not-null:${notNull[1] ?? ''}`;
  if (message === 'FOREIGN KEY constraint failed') return 'fk';
  if (message === 'audit_event is append-only') return 'append-only';
  return `other:${message}`;
}

function pgOutcome(error: unknown): Outcome {
  if (!(error instanceof postgres.PostgresError)) return `other:${String(error)}`;
  switch (error.code) {
    case '23514':
      return `check:${error.constraint_name ?? ''}`;
    case '23505':
      return `unique:${error.table_name ?? ''}`;
    case '23502':
      return `not-null:${error.table_name ?? ''}.${error.column_name ?? ''}`;
    case '23503':
      return 'fk';
    case '42804':
      return 'type';
    case 'P0001':
      return error.message === 'audit_event is append-only'
        ? 'append-only'
        : `other:${error.message}`;
    default:
      return `other:${error.code} ${error.message}`;
  }
}

function sqliteEngine(sqlite: Database.Database): Engine {
  return {
    name: 'sqlite',
    run: (step) => {
      sqlite.exec('begin');
      try {
        if (step.setup !== undefined) {
          try {
            sqlite.exec(step.setup);
          } catch (error) {
            return Promise.resolve({ outcome: `setup refused: ${sqliteOutcome(error)}` });
          }
        }
        let outcome: Outcome = 'ok';
        try {
          sqlite.exec(step.sql);
        } catch (error) {
          outcome = sqliteOutcome(error);
        }
        const after =
          step.after === undefined
            ? undefined
            : (sqlite.prepare(step.after).raw().all() as unknown[][]);
        return Promise.resolve(after === undefined ? { outcome } : { outcome, after });
      } finally {
        sqlite.exec('rollback');
      }
    },
  };
}

/** Thrown to end a case's transaction with a rollback. */
class Rollback extends Error {}

function pgEngine(sql: postgres.Sql): Engine {
  return {
    name: 'postgres',
    run: async (step) => {
      let result: Result = { outcome: 'unset' };
      try {
        await sql.begin(async (tx) => {
          if (step.setup !== undefined) {
            try {
              await tx.savepoint((sp) => sp.unsafe(step.setup ?? ''));
            } catch (error) {
              result = { outcome: `setup refused: ${pgOutcome(error)}` };
              throw new Rollback();
            }
          }
          let outcome: Outcome = 'ok';
          try {
            // A savepoint, so a refusal leaves the transaction usable for `after`.
            await tx.savepoint((sp) => sp.unsafe(step.sql));
          } catch (error) {
            outcome = pgOutcome(error);
          }
          result = { outcome };
          if (step.after !== undefined) {
            const rows = await tx.unsafe(step.after).values();
            result.after = rows.map((row) => [...(row as unknown[])]);
          }
          throw new Rollback();
        });
      } catch (error) {
        if (!(error instanceof Rollback)) throw error;
      }
      return result;
    },
  };
}

/** The rows every case starts from: one user, assessment, evidence item, policy and provider. */
const BASE = `
  insert into "user" (id, email, display_name, role, password_hash)
    values ('u1', 'a@example.com', 'A', 'admin', 'x');
  insert into assessment (id, catalog_version) values ('a1', 'cat@1');
  insert into evidence_item (id, assessment_id, title, contains_cui, created_by, created_at, updated_by, updated_at)
    values ('e1', 'a1', 'E', false, 'u1', '${AT}', 'u1', '${AT}');
  insert into policy (id, assessment_id, title, created_by, created_at, updated_by, updated_at)
    values ('p1', 'a1', 'P', 'u1', '${AT}', 'u1', '${AT}');
  insert into service_provider (id, assessment_id, name, provider_type, created_by, created_at, updated_by, updated_at)
    values ('sp1', 'a1', 'SP', 'cloud', 'u1', '${AT}', 'u1', '${AT}');
`;

type Row = Record<string, string | null>;

const q = (text: string) => `'${text}'`;
const created = { created_by: q('u1'), created_at: q(AT) };
const touched = { ...created, updated_by: q('u1'), updated_at: q(AT) };

/** Each table's valid row, as SQL literals. A case overrides some columns. */
const ROWS: Record<string, Row> = {
  user: {
    id: q('u9'),
    email: q('n@example.com'),
    display_name: q('N'),
    role: q('contributor'),
    password_hash: q('x'),
    active: 'true',
  },
  assessment: { id: q('a9'), type: q('self'), catalog_version: q('cat@1') },
  asset: {
    id: q('as9'),
    assessment_id: q('a1'),
    name: q('Laptop'),
    category: q('cui'),
    out_of_scope_justification: 'null',
    ...touched,
  },
  diagram_link: {
    id: q('d9'),
    assessment_id: q('a1'),
    evidence_id: q('e1'),
    version: '1',
    kind: q('network'),
    caption: q('C'),
    ...touched,
  },
  evidence_item: {
    id: q('e9'),
    assessment_id: q('a1'),
    title: q('T'),
    contains_cui: 'false',
    ...touched,
  },
  evidence_version: {
    evidence_id: q('e1'),
    version: '1',
    contains_cui: 'false',
    file_name: q('f.pdf'),
    size: '1',
    sha256: q(SHA),
    storage_key: q('k'),
    reference_location: 'null',
    reference_note: 'null',
    ...created,
  },
  objective_result: {
    assessment_id: q('a1'),
    objective_id: q('3.1.1[a]'),
    status: q('met'),
    updated_by: q('u1'),
    updated_at: q(AT),
  },
  poam_item: {
    id: q('pi9'),
    assessment_id: q('a1'),
    requirement_id: q('3.1.1'),
    status: q('open'),
    plan: q('P'),
    due: q('2027-01-01'),
    ...touched,
  },
  policy_version: {
    policy_id: q('p1'),
    version: '1',
    file_name: q('f.pdf'),
    size: '1',
    sha256: q(SHA),
    storage_key: q('k'),
    ...created,
  },
  requirement_state: {
    assessment_id: q('a1'),
    requirement_id: q('3.1.1'),
    implementation_level: q('none'),
    updated_by: q('u1'),
    updated_at: q(AT),
  },
  responsibility: {
    assessment_id: q('a1'),
    requirement_id: q('3.1.1'),
    party: q('organization'),
    provider_id: 'null',
    updated_by: q('u1'),
    updated_at: q(AT),
  },
  service_provider: {
    id: q('sp9'),
    assessment_id: q('a1'),
    name: q('S'),
    provider_type: q('msp'),
    ...touched,
  },
  settings: { id: '1', updated_by: q('u1'), updated_at: q(AT) },
  ssp_profile: {
    assessment_id: q('a1'),
    review_cadence_months: '12',
    updated_by: q('u1'),
    updated_at: q(AT),
  },
  ssp_revision: {
    id: q('r9'),
    assessment_id: q('a1'),
    kind: q('manual'),
    revised_on: q('2026-11-01'),
    description: q('D'),
    made_by: q('M'),
    ...created,
  },
  system_role: {
    id: q('sr9'),
    assessment_id: q('a1'),
    title: q('T'),
    user_count: '0',
    privileged: 'false',
    ...touched,
  },
  session: {
    id: q('s9'),
    user_id: q('u1'),
    csrf_token: q('c'),
    created_at: q(AT),
    last_seen_at: q(AT),
  },
  audit_event: {
    at: q(AT),
    actor_user_id: q('u1'),
    action: q('user.created'),
    entity_type: q('user'),
    entity_id: q('u1'),
  },
};

/** `insert into <table>` of its valid row with `overrides` (SQL literals; `undefined` drops one). */
function insert(table: string, overrides: Record<string, string | undefined> = {}): string {
  const row: Record<string, string | null | undefined> = { ...ROWS[table], ...overrides };
  const entries = Object.entries(row).filter(
    (entry): entry is [string, string] => typeof entry[1] === 'string',
  );
  const name = table === 'user' ? '"user"' : table;
  return `insert into ${name} (${entries.map(([column]) => column).join(', ')}) values (${entries
    .map(([, value]) => value)
    .join(', ')})`;
}

/** A closed POA&M item: status closed with the closeout columns filled. */
const CLOSED_POAM = {
  status: q('closed'),
  closed_on: q('2026-12-01'),
  confirmed_by: q('organization'),
  closed_by: q('u1'),
};
/** A CUI evidence version: a reference instead of a file. */
const CUI_VERSION = {
  contains_cui: 'true',
  file_name: 'null',
  size: 'null',
  sha256: 'null',
  storage_key: 'null',
  reference_location: q('Safe 3'),
};

interface Case {
  label: string;
  step: Step;
  /** One outcome for both engines, or each engine's when they differ on purpose. */
  expect: Outcome | Record<EngineName, Outcome>;
}

/** Each CHECK's cases: at least one passing edge and one refusal per name. */
const CHECK_CASES: Record<string, Case[]> = {};
function checkCase(name: string, label: string, sql: string, expected: Case['expect']): void {
  (CHECK_CASES[name] ??= []).push({ label, step: { sql }, expect: expected });
}
const pass = 'ok';
const refuse = (name: string) => `check:${name}`;
/** Refused by a CHECK on SQLite, by the boolean type on Postgres (its CHECK is dropped). */
const notBoolean = (name: string) => ({ sqlite: refuse(name), postgres: 'type' });

checkCase('assessment_type_check', 'c3pao', insert('assessment', { type: q('c3pao') }), pass);
checkCase(
  'assessment_type_check',
  'C3PAO',
  insert('assessment', { type: q('C3PAO') }),
  refuse('assessment_type_check'),
);

checkCase(
  'asset_category_check',
  'specialized',
  insert('asset', { category: q('specialized') }),
  pass,
);
checkCase(
  'asset_category_check',
  'CUI',
  insert('asset', { category: q('CUI') }),
  refuse('asset_category_check'),
);
checkCase(
  'asset_out_of_scope_justification_check',
  'out of scope with an empty justification',
  insert('asset', { category: q('out_of_scope'), out_of_scope_justification: q('') }),
  pass,
);
checkCase(
  'asset_out_of_scope_justification_check',
  'out of scope without one',
  insert('asset', { category: q('out_of_scope') }),
  refuse('asset_out_of_scope_justification_check'),
);

checkCase(
  'diagram_link_version_check',
  'version 1',
  insert('diagram_link', { version: '1' }),
  pass,
);
checkCase(
  'diagram_link_version_check',
  'no version',
  insert('diagram_link', { version: 'null' }),
  pass,
);
checkCase(
  'diagram_link_version_check',
  'version 0',
  insert('diagram_link', { version: '0' }),
  refuse('diagram_link_version_check'),
);
checkCase(
  'diagram_link_kind_check',
  'data_flow',
  insert('diagram_link', { kind: q('data_flow') }),
  pass,
);
checkCase(
  'diagram_link_kind_check',
  'flow',
  insert('diagram_link', { kind: q('flow') }),
  refuse('diagram_link_kind_check'),
);

checkCase(
  'evidence_item_contains_cui_check',
  'true',
  insert('evidence_item', { contains_cui: 'true' }),
  pass,
);
checkCase(
  'evidence_item_contains_cui_check',
  '2',
  insert('evidence_item', { contains_cui: '2' }),
  notBoolean('evidence_item_contains_cui_check'),
);

checkCase('evidence_version_version_check', 'version 1', insert('evidence_version'), pass);
checkCase(
  'evidence_version_version_check',
  'version 0',
  insert('evidence_version', { version: '0' }),
  refuse('evidence_version_version_check'),
);
const kind = 'evidence_version_kind_check';
checkCase(kind, 'a file of 1 byte', insert('evidence_version', { size: '1' }), pass);
checkCase(kind, 'a CUI reference', insert('evidence_version', CUI_VERSION), pass);
checkCase(
  kind,
  'a sha256 of 63',
  insert('evidence_version', { sha256: q('a'.repeat(63)) }),
  refuse(kind),
);
checkCase(
  kind,
  'a sha256 with G',
  insert('evidence_version', { sha256: q(`${'a'.repeat(63)}G`) }),
  refuse(kind),
);
checkCase(
  kind,
  'an upper-case sha256',
  insert('evidence_version', { sha256: q('A'.repeat(64)) }),
  refuse(kind),
);
checkCase(kind, 'a file of 0 bytes', insert('evidence_version', { size: '0' }), refuse(kind));
checkCase(
  kind,
  'a file with a reference note',
  insert('evidence_version', { reference_note: q('n') }),
  refuse(kind),
);
checkCase(
  kind,
  'a CUI reference with a file name',
  insert('evidence_version', { ...CUI_VERSION, file_name: q('f') }),
  refuse(kind),
);
checkCase(
  kind,
  'a CUI reference without a location',
  insert('evidence_version', { ...CUI_VERSION, reference_location: 'null' }),
  refuse(kind),
);

checkCase(
  'objective_result_status_check',
  'not_assessed',
  insert('objective_result', { status: q('not_assessed') }),
  pass,
);
checkCase(
  'objective_result_status_check',
  'MET',
  insert('objective_result', { status: q('MET') }),
  refuse('objective_result_status_check'),
);

checkCase('poam_item_status_check', 'closed', insert('poam_item', CLOSED_POAM), pass);
// No row breaks the status CHECK alone: the closeout CHECK needs open or closed too. SQLite names
// the first failing CHECK in table order, Postgres the first by name.
checkCase('poam_item_status_check', 'pending', insert('poam_item', { status: q('pending') }), {
  sqlite: refuse('poam_item_status_check'),
  postgres: refuse('poam_item_closeout_check'),
});
checkCase(
  'poam_item_confirmed_by_check',
  'c3pao',
  insert('poam_item', { ...CLOSED_POAM, confirmed_by: q('c3pao'), c3pao_name: q('C') }),
  pass,
);
checkCase(
  'poam_item_confirmed_by_check',
  'auditor',
  insert('poam_item', { ...CLOSED_POAM, confirmed_by: q('auditor') }),
  refuse('poam_item_confirmed_by_check'),
);
checkCase('poam_item_closeout_check', 'open with nothing closed', insert('poam_item'), pass);
checkCase(
  'poam_item_closeout_check',
  'closed without a note',
  insert('poam_item', CLOSED_POAM),
  pass,
);
checkCase(
  'poam_item_closeout_check',
  'open with a closed date',
  insert('poam_item', { closed_on: q('2026-12-01') }),
  refuse('poam_item_closeout_check'),
);
checkCase(
  'poam_item_closeout_check',
  'closed without closed_by',
  insert('poam_item', { ...CLOSED_POAM, closed_by: 'null' }),
  refuse('poam_item_closeout_check'),
);

checkCase('policy_version_version_check', 'version 1', insert('policy_version'), pass);
checkCase(
  'policy_version_version_check',
  'version 0',
  insert('policy_version', { version: '0' }),
  refuse('policy_version_version_check'),
);
checkCase(
  'policy_version_file_check',
  'a file of 1 byte',
  insert('policy_version', { size: '1' }),
  pass,
);
checkCase(
  'policy_version_file_check',
  'a sha256 of 63',
  insert('policy_version', { sha256: q('a'.repeat(63)) }),
  refuse('policy_version_file_check'),
);
checkCase(
  'policy_version_file_check',
  'a sha256 with G',
  insert('policy_version', { sha256: q(`G${'a'.repeat(63)}`) }),
  refuse('policy_version_file_check'),
);
checkCase(
  'policy_version_file_check',
  'a file of 0 bytes',
  insert('policy_version', { size: '0' }),
  refuse('policy_version_file_check'),
);

checkCase(
  'requirement_state_level_check',
  'partial',
  insert('requirement_state', { implementation_level: q('partial') }),
  pass,
);
checkCase(
  'requirement_state_level_check',
  'no level',
  insert('requirement_state', { implementation_level: 'null' }),
  pass,
);
checkCase(
  'requirement_state_level_check',
  'full',
  insert('requirement_state', { implementation_level: q('full') }),
  refuse('requirement_state_level_check'),
);

// "vendor" breaks the provider CHECK too; both engines name the party CHECK first.
checkCase(
  'responsibility_party_check',
  'shared with a provider',
  insert('responsibility', { party: q('shared'), provider_id: q('sp1') }),
  pass,
);
checkCase(
  'responsibility_party_check',
  'vendor',
  insert('responsibility', { party: q('vendor') }),
  refuse('responsibility_party_check'),
);
const provider = 'responsibility_provider_check';
checkCase(provider, 'no party, no provider', insert('responsibility', { party: 'null' }), pass);
checkCase(
  provider,
  'esp with a provider',
  insert('responsibility', { party: q('esp'), provider_id: q('sp1') }),
  pass,
);
checkCase(
  provider,
  'organization with a provider',
  insert('responsibility', { provider_id: q('sp1') }),
  refuse(provider),
);
checkCase(
  provider,
  'esp without one',
  insert('responsibility', { party: q('esp') }),
  refuse(provider),
);

checkCase(
  'service_provider_type_check',
  'other',
  insert('service_provider', { provider_type: q('other') }),
  pass,
);
checkCase(
  'service_provider_type_check',
  'saas',
  insert('service_provider', { provider_type: q('saas') }),
  refuse('service_provider_type_check'),
);

checkCase('settings_single_row_check', 'id 1', insert('settings'), pass);
checkCase(
  'settings_single_row_check',
  'id 2',
  insert('settings', { id: '2' }),
  refuse('settings_single_row_check'),
);
checkCase(
  'settings_single_row_check',
  'id 0',
  insert('settings', { id: '0' }),
  refuse('settings_single_row_check'),
);

const cadence = 'ssp_profile_review_cadence_check';
checkCase(cadence, '1 month', insert('ssp_profile', { review_cadence_months: '1' }), pass);
checkCase(cadence, '60 months', insert('ssp_profile', { review_cadence_months: '60' }), pass);
checkCase(
  cadence,
  '0 months',
  insert('ssp_profile', { review_cadence_months: '0' }),
  refuse(cadence),
);
checkCase(
  cadence,
  '61 months',
  insert('ssp_profile', { review_cadence_months: '61' }),
  refuse(cadence),
);

checkCase('ssp_revision_kind_check', 'export', insert('ssp_revision', { kind: q('export') }), pass);
checkCase(
  'ssp_revision_kind_check',
  'auto',
  insert('ssp_revision', { kind: q('auto') }),
  refuse('ssp_revision_kind_check'),
);

checkCase(
  'system_role_user_count_check',
  '0 users',
  insert('system_role', { user_count: '0' }),
  pass,
);
checkCase(
  'system_role_user_count_check',
  '-1 users',
  insert('system_role', { user_count: '-1' }),
  refuse('system_role_user_count_check'),
);
checkCase(
  'system_role_privileged_check',
  'true',
  insert('system_role', { privileged: 'true' }),
  pass,
);
checkCase(
  'system_role_privileged_check',
  '2',
  insert('system_role', { privileged: '2' }),
  notBoolean('system_role_privileged_check'),
);

checkCase('user_role_check', 'admin', insert('user', { role: q('admin') }), pass);
checkCase(
  'user_role_check',
  'owner',
  insert('user', { role: q('owner') }),
  refuse('user_role_check'),
);
checkCase('user_active_check', 'false', insert('user', { active: 'false' }), pass);
checkCase(
  'user_active_check',
  '2',
  insert('user', { active: '2' }),
  notBoolean('user_active_check'),
);

/** Runs every case on both engines; gives each mismatch with what was expected and seen. */
async function runCases(engines: Engine[], cases: Case[]): Promise<string[]> {
  const mismatches: string[] = [];
  for (const testCase of cases) {
    for (const engine of engines) {
      const expected =
        typeof testCase.expect === 'string' ? testCase.expect : testCase.expect[engine.name];
      const { outcome } = await engine.run(testCase.step);
      if (outcome !== expected) {
        mismatches.push(
          `${testCase.label} on ${engine.name}: expected ${expected}, got ${outcome}`,
        );
      }
    }
  }
  return mismatches;
}

describePg('constraint behaviour', () => {
  let scratch: ScratchDatabase;
  let sql: postgres.Sql;
  let handle: ReturnType<typeof openDb>;
  let engines: Engine[];

  beforeAll(async () => {
    scratch = await createScratchDatabase(pgTestUrl() ?? '', 'constraints');
    await runPgMigrations(scratch.url);
    sql = postgres(scratch.url, { max: 1, onnotice: () => undefined });
    await sql.unsafe(BASE);
    handle = openDb(':memory:');
    runMigrations(handle.db);
    handle.sqlite.exec(BASE);
    engines = [sqliteEngine(handle.sqlite), pgEngine(sql)];
  });

  afterAll(async () => {
    handle.sqlite.close();
    await sql.end();
    await scratch.drop();
  });

  it('every CHECK behaves the same on both engines', async () => {
    // Every CHECK on either engine has a case, and each has a passing edge and a refusal.
    const names = new Set<string>();
    for (const table of Object.values(readSqliteShape(handle.sqlite).tables)) {
      for (const name of table.checks) names.add(name);
    }
    // The tables only Postgres has have no SQLite twin to compare with; their checks are tested
    // case by case in migrate.pg.test.ts (ssp_ai_draft's in "0004 adds the AI draft store",
    // file_scan's and refused_upload's in "0005 adds the virus check store"), and ops_settings
    // has none.
    const pgTables = Object.values((await readPgShape(sql)).tables);
    expect(
      pgTables
        .filter((table) => POSTGRES_ONLY_TABLES.includes(table.name))
        .map((table) => table.name),
    ).toEqual(['file_scan', 'ops_settings', 'refused_upload', 'ssp_ai_draft']);
    for (const table of pgTables) {
      if (POSTGRES_ONLY_TABLES.includes(table.name)) continue;
      for (const name of table.checks) names.add(name);
    }
    expect(names.size).toBe(25);
    expect(Object.keys(CHECK_CASES).sort()).toEqual([...names].sort());
    for (const [name, cases] of Object.entries(CHECK_CASES)) {
      expect(
        cases.some((c) => c.expect === 'ok'),
        `${name} has a passing case`,
      ).toBe(true);
      expect(
        cases.some((c) => c.expect !== 'ok'),
        `${name} has a refusal`,
      ).toBe(true);
    }

    const cases = Object.values(CHECK_CASES).flat();
    expect(await runCases(engines, cases)).toEqual([]);

    // The engines differ only where pinned: the three booleans (a type, not a CHECK, on Postgres)
    // and which CHECK is named when a row breaks two.
    expect(cases.filter((c) => typeof c.expect !== 'string').map((c) => c.label)).toEqual([
      '2',
      'pending',
      '2',
      '2',
    ]);
  });

  it('email is unique without case', async () => {
    const [locale] = await sql<{ ctype: string }[]>`
      select case when datlocprovider = 'c' then datctype else coalesce(datlocale, datctype) end
        as ctype
      from pg_database where datname = current_database()`;
    // citext folds with the database's ctype: a C or POSIX database folds ASCII only, like NOCASE.
    const pgFoldsNonAscii = !['C', 'POSIX'].includes(locale?.ctype ?? '');
    console.info(
      `postgres ctype ${locale?.ctype ?? '?'}: folds non-ASCII = ${String(pgFoldsNonAscii)}`,
    );

    const cases: Case[] = [
      {
        label: 'the same email in another case',
        step: { sql: insert('user', { email: q('A@Example.COM') }) },
        expect: 'unique:user',
      },
      {
        label: 'a lookup in another case',
        step: { sql: 'select 1', after: `select id from "user" where email = 'A@EXAMPLE.com'` },
        expect: 'ok',
      },
      {
        label: 'a different email',
        step: { sql: insert('user', { email: q('b@example.com') }) },
        expect: 'ok',
      },
      {
        label: 'no email',
        step: { sql: insert('user', { email: 'null' }) },
        expect: 'not-null:user.email',
      },
      // The one known difference: NOCASE folds ASCII only, citext follows the database locale.
      {
        label: 'É when é is taken',
        step: {
          setup: insert('user', { id: q('u8'), email: q('é@example.com') }),
          sql: insert('user', { email: q('É@example.com') }),
        },
        expect: { sqlite: 'ok', postgres: pgFoldsNonAscii ? 'unique:user' : 'ok' },
      },
    ];
    expect(await runCases(engines, cases)).toEqual([]);

    for (const engine of engines) {
      const lookup = await engine.run({
        sql: 'select 1',
        after: `select id from "user" where email = 'A@EXAMPLE.com'`,
      });
      expect(lookup.after, engine.name).toEqual([['u1']]);
      const accented = await engine.run({
        setup: insert('user', { id: q('u8'), email: q('é@example.com') }),
        sql: 'select 1',
        after: `select id from "user" where email = 'É@example.com'`,
      });
      const folds = engine.name === 'postgres' && pgFoldsNonAscii;
      expect(accented.after, engine.name).toEqual(folds ? [['u8']] : []);
    }
  });

  it('keys, partial unique and foreign keys behave the same', async () => {
    const sessionsOf = (user: string) =>
      `select cast(count(*) as integer) from session where user_id = '${user}'`;
    const userU7 = `${insert('user', { id: q('u7'), email: q('u7@example.com') })};
      ${insert('session', { id: q('s7'), user_id: q('u7') })};`;
    const cases: Case[] = [
      {
        label: 'a second open POA&M item for a requirement',
        step: { setup: insert('poam_item', { id: q('pi1') }), sql: insert('poam_item') },
        expect: 'unique:poam_item',
      },
      {
        label: 'a closed one next to the open one',
        step: {
          setup: insert('poam_item', { id: q('pi1') }),
          sql: insert('poam_item', CLOSED_POAM),
        },
        expect: 'ok',
      },
      {
        label: 'two closed ones',
        step: {
          setup: insert('poam_item', { ...CLOSED_POAM, id: q('pi1') }),
          sql: insert('poam_item', CLOSED_POAM),
        },
        expect: 'ok',
      },
      {
        label: 'an open one for another requirement',
        step: {
          setup: insert('poam_item', { id: q('pi1') }),
          sql: insert('poam_item', { requirement_id: q('3.1.2') }),
        },
        expect: 'ok',
      },
      {
        label: 'reopening a closed one beside an open one',
        step: {
          setup: `${insert('poam_item', { id: q('pi1') })}; ${insert('poam_item', CLOSED_POAM)};`,
          sql: `update poam_item set status = 'open', closed_on = null, confirmed_by = null, closed_by = null where id = 'pi9'`,
        },
        expect: 'unique:poam_item',
      },
      {
        label: 'an asset of a missing assessment',
        step: { sql: insert('asset', { assessment_id: q('nope') }) },
        expect: 'fk',
      },
      {
        label: 'a session of a missing user',
        step: { sql: insert('session', { user_id: q('ghost') }) },
        expect: 'fk',
      },
      {
        label: 'a link to missing evidence',
        step: { sql: `insert into evidence_link (evidence_id, objective_id) values ('nope', 'o')` },
        expect: 'fk',
      },
      {
        label: 'a version of a missing policy',
        step: { sql: insert('policy_version', { policy_id: q('nope') }) },
        expect: 'fk',
      },
      {
        label: 'a responsibility of a missing provider',
        step: { sql: insert('responsibility', { party: q('esp'), provider_id: q('nope') }) },
        expect: 'fk',
      },
      {
        label: 'deleting a user with only sessions',
        step: { setup: userU7, sql: `delete from "user" where id = 'u7'`, after: sessionsOf('u7') },
        expect: 'ok',
      },
      {
        label: 'deleting a user with a password history',
        step: {
          setup: `${userU7} insert into password_history (user_id, password_hash, created_at) values ('u7', 'x', '${AT}');`,
          sql: `delete from "user" where id = 'u7'`,
          after: sessionsOf('u7'),
        },
        expect: 'fk',
      },
      {
        label: 'deleting a user who made rows',
        step: { sql: `delete from "user" where id = 'u1'` },
        expect: 'fk',
      },
      {
        label: 'deleting an assessment with rows',
        step: { sql: `delete from assessment where id = 'a1'` },
        expect: 'fk',
      },
      {
        label: 'settings id 2',
        step: { sql: insert('settings', { id: '2' }) },
        expect: 'check:settings_single_row_check',
      },
      {
        label: 'a second settings row',
        step: { setup: insert('settings'), sql: insert('settings') },
        expect: 'unique:settings',
      },
      {
        label: 'a duplicate composite key',
        step: {
          setup: insert('objective_result'),
          sql: insert('objective_result', { status: q('na') }),
        },
        expect: 'unique:objective_result',
      },
      {
        label: 'a duplicate text key',
        step: { sql: insert('assessment', { id: q('a1') }) },
        expect: 'unique:assessment',
      },
    ];
    expect(await runCases(engines, cases)).toEqual([]);

    const stepOf = (label: string): Step => {
      const found = cases.find((c) => c.label === label);
      if (found === undefined) throw new Error(`no case ${label}`);
      return found.step;
    };
    // The cascade reaches session only: after deleting u7 its session is gone; when the delete
    // is refused, the session is still there.
    for (const engine of engines) {
      const deleted = await engine.run(stepOf('deleting a user with only sessions'));
      expect(deleted, engine.name).toEqual({ outcome: 'ok', after: [[0]] });
      const refused = await engine.run(stepOf('deleting a user with a password history'));
      expect(refused, engine.name).toEqual({ outcome: 'fk', after: [[1]] });
    }
    // Only session cascades, on both engines.
    const cascading = (shape: Awaited<ReturnType<typeof readPgShape>>) =>
      Object.values(shape.tables).flatMap((t) =>
        t.foreignKeys
          .filter((fk) => fk.onDelete !== 'no action')
          .map((fk) => `${t.name}:${fk.onDelete}`),
      );
    expect(cascading(readSqliteShape(handle.sqlite))).toEqual(['session:cascade']);
    expect(cascading(await readPgShape(sql))).toEqual(['session:cascade']);
  });

  it('the audit guard behaves the same on both engines', async () => {
    const event = insert('audit_event');
    const fill = `update audit_event set hash = '${SHA}'`;
    const cases: Case[] = [
      { label: 'a one-time hash fill', step: { setup: event, sql: fill }, expect: 'ok' },
      {
        label: 'a second fill',
        step: {
          setup: `${event}; ${fill};`,
          sql: `update audit_event set hash = '${'c'.repeat(64)}'`,
        },
        expect: 'append-only',
      },
      {
        label: 'a fill with an edit',
        step: { setup: event, sql: `update audit_event set hash = '${SHA}', action = 'x'` },
        expect: 'append-only',
      },
      {
        label: 'an edit alone',
        step: { setup: event, sql: `update audit_event set action = action` },
        expect: 'append-only',
      },
      {
        label: 'a fill of a pre-hashed row',
        step: {
          setup: insert('audit_event', { prev_hash: q(SHA), hash: q(SHA) }),
          sql: `update audit_event set hash = '${'c'.repeat(64)}'`,
        },
        expect: 'append-only',
      },
      {
        label: 'a delete',
        step: { setup: event, sql: 'delete from audit_event' },
        expect: 'append-only',
      },
      // SQLite has no TRUNCATE; its "delete everything" is the delete above.
      {
        label: 'a truncate',
        step: { setup: event, sql: 'truncate audit_event' },
        expect: { sqlite: 'other:near "truncate": syntax error', postgres: 'append-only' },
      },
    ];
    expect(await runCases(engines, cases)).toEqual([]);

    // Ids. Both keep an id given explicitly. Two intended differences, both harmless to the chain
    // (it walks by id order, never by id + 1):
    // - a rolled-back insert gives its id back on SQLite (sqlite_sequence is transactional) and
    //   leaves a gap on Postgres (sequences never roll back);
    // - after an explicit id, SQLite's AUTOINCREMENT goes on from it and the Postgres identity
    //   doesn't, so a copy that keeps ids must move the sequence on (setval) before the app inserts.
    const ids = 'select id from audit_event order by id';
    const idOf = async (engine: Engine) => {
      const [[id]] = (await engine.run({ sql: event, after: ids })).after as [[number]];
      return id;
    };
    for (const engine of engines) {
      const first = await idOf(engine);
      const second = await idOf(engine);
      expect(second - first, engine.name).toBe(engine.name === 'sqlite' ? 0 : 1);

      const explicit = await engine.run({
        setup: insert('audit_event', { id: '1000' }),
        sql: event,
        after: ids,
      });
      expect(explicit.outcome, engine.name).toBe('ok');
      expect(explicit.after, engine.name).toEqual(
        engine.name === 'sqlite' ? [[1000], [1001]] : [[second + 1], [1000]],
      );
    }
  });

  it('text sorts in byte order on both engines', async () => {
    const setup = ['B', 'a', 'é', 'A', 'b', 'É']
      .map((id) => insert('assessment', { id: q(id) }))
      .join('; ');
    for (const engine of engines) {
      const sorted = await engine.run({
        setup,
        sql: 'select 1',
        after: `select id from assessment where id <> 'a1' order by id`,
      });
      expect(sorted.after?.flat(), engine.name).toEqual(['A', 'B', 'a', 'b', 'É', 'é']);
      // A range on the column follows the same order.
      const range = await engine.run({
        setup,
        sql: 'select 1',
        after: `select id from assessment where id > 'Z' and id <> 'a1' order by id`,
      });
      expect(range.after?.flat(), engine.name).toEqual(['a', 'b', 'É', 'é']);
    }
  });
});
