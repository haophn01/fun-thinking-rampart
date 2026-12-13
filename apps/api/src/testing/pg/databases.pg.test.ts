import postgres from 'postgres';
import { afterEach, expect, it, vi } from 'vitest';
import { describePg } from './env';
import { leaseDatabase, resetDatabase, type Lease } from './databases';

const AT = '2026-11-20T10:00:00.000Z';
const SHA = 'c'.repeat(64);

const leases: Lease[] = [];
const pools: postgres.Sql[] = [];

afterEach(async () => {
  for (const pool of pools.splice(0)) await pool.end();
  for (const leased of leases.splice(0)) await leased.release();
});

async function lease(): Promise<Lease> {
  const leased = await leaseDatabase();
  leases.push(leased);
  return leased;
}

/** The `public` tables, by name. */
async function publicTables(sql: postgres.Sql): Promise<string[]> {
  const rows = await sql<{ tablename: string }[]>`
    select tablename from pg_tables where schemaname = 'public' order by tablename`;
  return rows.map((row) => row.tablename);
}

/** Each `public` table's row count. */
async function rowCounts(sql: postgres.Sql): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const table of await publicTables(sql)) {
    const [row] = await sql<{ n: number }[]>`select count(*)::int as n from ${sql(table)}`;
    counts[table] = row?.n ?? -1;
  }
  return counts;
}

const allZero = (tables: readonly string[]) =>
  Object.fromEntries(tables.map((table) => [table, 0]));

/** One valid row in every table of today's schema (29), audit events included. */
async function fillEveryTable(sql: postgres.Sql): Promise<void> {
  await sql.unsafe(`
    insert into "user" (id, email, display_name, role, password_hash)
      values ('u1', 'a@example.com', 'A', 'admin', 'x');
    insert into session (id, user_id, csrf_token, created_at, last_seen_at)
      values ('s1', 'u1', 't', '${AT}', '${AT}');
    insert into password_history (user_id, password_hash, created_at) values ('u1', 'x', '${AT}');
    insert into mfa_recovery_code (user_id, code_hash, created_at) values ('u1', 'h', '${AT}');
    insert into settings (id, updated_by, updated_at) values (1, 'u1', '${AT}');
    insert into ops_settings (key, value, updated_by, updated_at)
      values ('helper', 'null', 'u1', '${AT}');
    insert into assessment (id, catalog_version) values ('a1', 'r2');
    insert into ssp_ai_draft (id, assessment_id, requirement_id, state, queued_by, queued_at)
      values ('00000000-0000-4000-8000-000000000001', 'a1', '3.1.1', 'queued', 'u1', '${AT}');
    insert into file_scan (sha256, state, antivirus, threat, checked_at)
      values ('${SHA}', 'threat', 'Windows Security', 'Malware found', '${AT}');
    insert into refused_upload (id, file_name, sha256, size, threat, antivirus, place, item_id,
      uploaded_by, uploaded_at, reviewed_by, reviewed_at)
      values ('00000000-0000-4000-8000-000000000002', 'invoice.pdf', '${SHA}', 10,
        'Malware found', null, 'evidence', 'e1', 'u1', '${AT}', 'u1', '${AT}');
    insert into audit_event (at, actor_user_id, assessment_id, action, entity_type, entity_id)
      values ('${AT}', 'u1', 'a1', 'user.created', 'user', 'u1');
    insert into objective_result (assessment_id, objective_id, status, updated_by, updated_at)
      values ('a1', '3.1.1[a]', 'met', 'u1', '${AT}');
    insert into requirement_state (assessment_id, requirement_id, updated_by, updated_at)
      values ('a1', '3.1.1', 'u1', '${AT}');
    insert into poam_item (id, assessment_id, requirement_id, plan, due, created_by, created_at,
        updated_by, updated_at)
      values ('p1', 'a1', '3.1.1', 'plan', '2027-01-01', 'u1', '${AT}', 'u1', '${AT}');
    insert into evidence_item (id, assessment_id, title, contains_cui, created_by, created_at,
        updated_by, updated_at)
      values ('e1', 'a1', 'E', false, 'u1', '${AT}', 'u1', '${AT}');
    insert into evidence_version (evidence_id, version, contains_cui, file_name, size, sha256,
        storage_key, created_by, created_at)
      values ('e1', 1, false, 'f.pdf', 1, '${SHA}', '${SHA}', 'u1', '${AT}');
    insert into evidence_link (evidence_id, objective_id) values ('e1', '3.1.1[a]');
    insert into policy (id, assessment_id, title, created_by, created_at, updated_by, updated_at)
      values ('pol1', 'a1', 'P', 'u1', '${AT}', 'u1', '${AT}');
    insert into policy_version (policy_id, version, file_name, size, sha256, storage_key,
        created_by, created_at)
      values ('pol1', 1, 'p.pdf', 1, '${SHA}', '${SHA}', 'u1', '${AT}');
    insert into policy_link (policy_id, requirement_id) values ('pol1', '3.1.1');
    insert into system_profile (assessment_id, updated_by, updated_at) values ('a1', 'u1', '${AT}');
    insert into ssp_profile (assessment_id, review_cadence_months, updated_by, updated_at)
      values ('a1', 12, 'u1', '${AT}');
    insert into system_role (id, assessment_id, title, user_count, privileged, created_by,
        created_at, updated_by, updated_at)
      values ('r1', 'a1', 'Admin', 1, true, 'u1', '${AT}', 'u1', '${AT}');
    insert into asset (id, assessment_id, name, category, created_by, created_at, updated_by,
        updated_at)
      values ('as1', 'a1', 'Laptop', 'cui', 'u1', '${AT}', 'u1', '${AT}');
    insert into service_provider (id, assessment_id, name, provider_type, created_by, created_at,
        updated_by, updated_at)
      values ('sp1', 'a1', 'Cloud', 'cloud', 'u1', '${AT}', 'u1', '${AT}');
    insert into responsibility (assessment_id, requirement_id, party, provider_id, updated_by,
        updated_at)
      values ('a1', '3.1.1', 'esp', 'sp1', 'u1', '${AT}');
    insert into diagram_link (id, assessment_id, evidence_id, version, kind, caption, created_by,
        created_at, updated_by, updated_at)
      values ('d1', 'a1', 'e1', 1, 'network', 'Net', 'u1', '${AT}', 'u1', '${AT}');
    insert into ssp_revision (id, assessment_id, kind, revised_on, description, made_by,
        created_by, created_at)
      values ('rev1', 'a1', 'manual', '2026-11-20', 'First', 'A', 'u1', '${AT}');
    insert into ssp_approval (id, assessment_id, name, title, created_by, created_at, updated_by,
        updated_at)
      values ('ap1', 'a1', 'A', 'CEO', 'u1', '${AT}', 'u1', '${AT}');
  `);
}

/** Inserts an audit event and gives its id. */
async function auditId(sql: postgres.Sql): Promise<number> {
  const [row] = await sql<{ id: number }[]>`
    insert into audit_event (at, action, entity_type, entity_id)
    values (${AT}, 'user.created', 'user', 'u1') returning id`;
  return row?.id ?? -1;
}

/** Each audit trigger's `tgenabled` ('O' is enabled), by trigger name. */
async function auditTriggers(sql: postgres.Sql): Promise<Record<string, string>> {
  const rows = await sql<{ tgname: string; tgenabled: string }[]>`
    select tgname, tgenabled from pg_trigger
    where tgrelid = 'public.audit_event'::regclass and not tgisinternal order by tgname`;
  return Object.fromEntries(rows.map((row) => [row.tgname, row.tgenabled]));
}

const GUARD_ON = {
  audit_event_no_delete: 'O',
  audit_event_no_truncate: 'O',
  audit_event_no_update: 'O',
};

/** The SQLSTATE `run` is refused with, or 'accepted'. */
async function refusedWith(run: () => Promise<unknown>): Promise<string> {
  return run().then(
    () => 'accepted',
    (error: unknown) => (error instanceof postgres.PostgresError ? error.code : String(error)),
  );
}

/** The audit triggers are enabled, and TRUNCATE and UPDATE of audit_event are refused. */
async function expectGuardOn(sql: postgres.Sql): Promise<void> {
  expect(await auditTriggers(sql)).toEqual(GUARD_ON);
  const id = await auditId(sql);
  expect(await refusedWith(() => sql`truncate audit_event`)).toBe('P0001');
  expect(await refusedWith(() => sql`update audit_event set action = 'x' where id = ${id}`)).toBe(
    'P0001',
  );
}

/** A promise and the function that settles it. */
function signal(): { done: Promise<void>; fire: () => void } {
  let fire = (): void => undefined;
  const done = new Promise<void>((resolve) => {
    fire = resolve;
  });
  return { done, fire };
}

describePg('leased test databases', () => {
  it('leases are isolated', async () => {
    const a = await lease();
    const b = await lease();
    expect(a.name).not.toBe(b.name);
    expect(a.name).toMatch(/^rampart_t_\d+_[0-9a-f]{8}_w\d+_\d+$/);
    await a.handle.sql`insert into "user" (id, email, display_name, role, password_hash)
      values ('u1', 'a@example.com', 'A', 'admin', 'x')`;
    const users = async (l: Lease) =>
      (await l.handle.sql<{ n: number }[]>`select count(*)::int as n from "user"`)[0]?.n;
    expect(await users(a)).toBe(1);
    expect(await users(b)).toBe(0);
  });

  it('a re-lease starts empty', async () => {
    const first = await lease();
    await fillEveryTable(first.handle.sql);
    const tables = await publicTables(first.handle.sql);
    expect(tables).toHaveLength(29);
    expect(Object.values(await rowCounts(first.handle.sql)).every((n) => n >= 1)).toBe(true);
    await first.release();
    await first.release();

    const next = await lease();
    // The worker's released database is reused, so this checks the reset, not a fresh clone.
    expect(next.name).toBe(first.name);
    expect(await rowCounts(next.handle.sql)).toEqual(allZero(tables));
    const sequences = await next.handle.sql<{ sequencename: string; last_value: number | null }[]>`
      select sequencename, last_value from pg_sequences where schemaname = 'public'
      order by sequencename`;
    expect([...sequences]).toEqual([
      { sequencename: 'audit_event_id_seq', last_value: null },
      { sequencename: 'mfa_recovery_code_id_seq', last_value: null },
      { sequencename: 'password_history_id_seq', last_value: null },
    ]);
    expect(await auditId(next.handle.sql)).toBe(1);
  });

  it('reset never leaves the audit guard off', { timeout: 60_000 }, async () => {
    const leased = await lease();
    const { sql } = leased.handle;
    await fillEveryTable(sql);
    await resetDatabase(sql);
    expect(await rowCounts(sql)).toEqual(allZero(await publicTables(sql)));
    await expectGuardOn(sql);

    // A reset that fails midway: the trigger is already disabled when TRUNCATE waits on a lock
    // another session holds, and gives up. Its transaction rolls back with the trigger on.
    await resetDatabase(sql);
    await fillEveryTable(sql);
    const before = await rowCounts(sql);
    const locker = postgres(leased.url, { max: 1, onnotice: () => undefined });
    const impatient = postgres(leased.url, {
      max: 1,
      onnotice: () => undefined,
      connection: { lock_timeout: 500 },
    });
    pools.push(locker, impatient);
    const locked = signal();
    const unlock = signal();
    const holding = locker.begin(async (tx) => {
      await tx`lock table policy in access exclusive mode`;
      locked.fire();
      await unlock.done;
    });
    await locked.done;
    const outcome = await refusedWith(() => resetDatabase(impatient));
    unlock.fire();
    await holding;
    expect(outcome).toBe('55P03');
    expect(await rowCounts(sql)).toEqual(before);
    await expectGuardOn(sql);
  });

  it('a lease takes over, reset, a database an earlier test file on its worker left', async () => {
    // A fresh module stands in for the next test file on this worker: its counter starts at 0
    // again, so its first name is one the earlier file already made.
    vi.resetModules();
    const earlier = await import('./databases');
    const left = await earlier.leaseDatabase();
    await fillEveryTable(left.handle.sql);
    await left.release();
    vi.resetModules();
    const later = await import('./databases');
    const taken = await later.leaseDatabase();
    leases.push(taken);
    expect(taken.name).toBe(left.name);
    expect(await rowCounts(taken.handle.sql)).toEqual(
      allZero(await publicTables(taken.handle.sql)),
    );
    expect(await auditId(taken.handle.sql)).toBe(1);
  });

  it('reset is fast', { timeout: 120_000 }, async () => {
    const started = performance.now();
    for (let cycle = 0; cycle < 20; cycle += 1) {
      const leased = await lease();
      const { sql } = leased.handle;
      expect(await rowCounts(sql), `cycle ${String(cycle)}`).toEqual(
        allZero(await publicTables(sql)),
      );
      await fillEveryTable(sql);
      await leased.release();
    }
    const ms = performance.now() - started;
    console.log(`20 lease, write, release cycles: ${ms.toFixed(0)} ms`);
    expect(ms).toBeLessThan(30_000);
  });
});
