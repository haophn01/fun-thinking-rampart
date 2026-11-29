import postgres from 'postgres';
import { afterEach, expect, it } from 'vitest';
import { pgTestUrl, describePg } from '../../src/testing/pg/env';
import { createScratchDatabase, type ScratchDatabase } from '../../src/testing/pg/scratch';
import { runPgMigrations } from './migrate';

// The Postgres port of db/sec-auth.test.ts › audit trigger allows only a one-time hash fill, plus
// TRUNCATE (which SQLite doesn't have) and what a refusal does to the caller's transaction.

const AT = '2026-11-20T10:00:00.000Z';
const HASH = 'a'.repeat(64);
const SHA = 'b'.repeat(64);

/** The audit columns other than the two hash columns, which the trigger keeps fixed. */
const AUDIT_FIXED_COLUMNS = [
  'id',
  'at',
  'actor_user_id',
  'assessment_id',
  'action',
  'entity_type',
  'entity_id',
  'before',
  'after',
  'request_id',
];

type Row = Record<string, unknown>;

const open: { scratch: ScratchDatabase; sql: postgres.Sql }[] = [];

afterEach(async () => {
  for (const { scratch, sql } of open.splice(0)) {
    await sql.end();
    await scratch.drop();
  }
});

/** A migrated scratch database with users u1 and u2 and two unhashed audit events. */
async function freshDb(label: string): Promise<postgres.Sql> {
  const scratch = await createScratchDatabase(pgTestUrl() ?? '', label);
  await runPgMigrations(scratch.url);
  const sql = postgres(scratch.url, { max: 2, onnotice: () => undefined });
  open.push({ scratch, sql });
  await sql.unsafe(`
    insert into "user" (id, email, display_name, role, password_hash) values
      ('u1', 'a@example.com', 'A', 'admin', 'x'), ('u2', 'b@example.com', 'B', 'contributor', 'x');
    insert into audit_event (at, actor_user_id, action, entity_type, entity_id, after) values
      ('${AT}', 'u1', 'user.created', 'user', 'u1', '{"a":1}'),
      ('${AT}', 'u1', 'user.created', 'user', 'u2', null);
  `);
  return sql;
}

/** Resolves to the error `run` rejects with, failing the test if it resolves. */
async function refusal(run: () => Promise<unknown>, label = ''): Promise<postgres.PostgresError> {
  const error: unknown = await run().then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error, `${label} was not refused`).toBeInstanceOf(postgres.PostgresError);
  return error as postgres.PostgresError;
}

/** Expects `run` to be refused by the audit guard: SQLSTATE P0001, "audit_event is append-only". */
async function expectAppendOnly(run: () => Promise<unknown>, label = ''): Promise<void> {
  const error = await refusal(run, label);
  expect({ code: error.code, message: error.message }, label).toEqual({
    code: 'P0001',
    message: 'audit_event is append-only',
  });
}

describePg('audit_event triggers', () => {
  it('audit trigger allows only a one-time hash fill', { timeout: 60_000 }, async () => {
    const sql = await freshDb('fill');
    const audit = async () => [...(await sql<Row[]>`select * from audit_event order by id`)];
    const original = await audit();
    expect(original.map((row) => [row.id, row.prev_hash, row.hash])).toEqual([
      [1, null, null],
      [2, null, null],
    ]);
    const update = (set: string, id: number, ...params: postgres.ParameterOrJSON<never>[]) =>
      sql.unsafe(`update audit_event set ${set} where id = $${String(params.length + 1)}`, [
        ...params,
        id,
      ]);

    // Any other column, alone or alongside a valid fill, is refused. Each value differs from
    // row 1's (null columns get a value), so none of these is a no-op.
    const changed: Record<string, string | number> = {
      id: 99,
      at: '2027-01-01T00:00:00.000Z',
      actor_user_id: 'u2',
      assessment_id: 'missing',
      action: 'user.updated',
      entity_type: 'assessment',
      entity_id: 'u2',
      before: '{}',
      after: '{}',
      request_id: 'req-1',
    };
    expect(Object.keys(changed)).toEqual(AUDIT_FIXED_COLUMNS);
    for (const column of AUDIT_FIXED_COLUMNS) {
      expect(changed[column], column).not.toEqual(original[0]?.[column]);
      const value = changed[column] ?? '';
      await expectAppendOnly(() => update(`"${column}" = $1`, 1, value), column);
      await expectAppendOnly(
        () => update(`"${column}" = $1, prev_hash = null, hash = $2`, 1, value, HASH),
        `${column} with a fill`,
      );
    }
    // Setting a column to its own value is still an edit attempt, and so is a fill with no hash.
    await expectAppendOnly(() => update('action = action', 1), 'action = action');
    await expectAppendOnly(() => update('hash = null', 1), 'hash = null');
    await expectAppendOnly(() => update('prev_hash = $1', 1, HASH), 'prev_hash alone');
    expect(await audit()).toEqual(original);

    // The first row of a chain has no previous hash; later rows have one. Each fills once.
    await update('prev_hash = null, hash = $1', 1, HASH);
    await update('prev_hash = $1, hash = $2', 2, HASH, SHA);
    expect(await audit()).toEqual([
      { ...original[0], prev_hash: null, hash: HASH },
      { ...original[1], prev_hash: HASH, hash: SHA },
    ]);
    const filled = await audit();
    await expectAppendOnly(() => update('hash = $1', 1, SHA), 'second fill of hash');
    await expectAppendOnly(() => update('prev_hash = $1', 1, SHA), 'prev_hash after fill');
    await expectAppendOnly(() => update('hash = $1', 2, SHA), 'second fill of row 2');
    await expectAppendOnly(() => update('prev_hash = null, hash = null', 2), 'unfill');

    // A row written with its hash already set can never be changed.
    await sql`insert into audit_event (at, action, entity_type, entity_id, prev_hash, hash)
      values (${AT}, 'user.created', 'user', 'u2', ${SHA}, ${HASH})`;
    await expectAppendOnly(() => update('hash = $1', 3, SHA), 'pre-hashed row');

    // DELETE is refused, one row or all.
    await expectAppendOnly(() => sql`delete from audit_event where id = 1`, 'delete one');
    await expectAppendOnly(() => sql`delete from audit_event`, 'delete all');
    expect((await audit()).slice(0, 2)).toEqual(filled);
    expect(await audit()).toHaveLength(3);
  });

  it('truncate is refused, directly and by cascade', { timeout: 60_000 }, async () => {
    const sql = await freshDb('truncate');
    await expectAppendOnly(() => sql`truncate audit_event`, 'truncate');
    await expectAppendOnly(() => sql`truncate audit_event restart identity`, 'truncate restart');
    // "user" is referenced by audit_event, so a cascading TRUNCATE reaches it too.
    await expectAppendOnly(() => sql`truncate "user" cascade`, 'truncate "user" cascade');
    const [counts] = await sql<{ users: number; events: number }[]>`
      select (select count(*)::int from "user") as users,
        (select count(*)::int from audit_event) as events`;
    expect(counts).toEqual({ users: 2, events: 2 });

    // Exactly the three guards, all on audit_event; no other table has a trigger.
    const triggers = await sql<{ name: string; table: string }[]>`
      select t.tgname as name, c.relname as table
      from pg_trigger t join pg_class c on c.oid = t.tgrelid
      where not t.tgisinternal order by t.tgname`;
    expect([...triggers]).toEqual([
      { name: 'audit_event_no_delete', table: 'audit_event' },
      { name: 'audit_event_no_truncate', table: 'audit_event' },
      { name: 'audit_event_no_update', table: 'audit_event' },
    ]);
    // One guard function, pinned to a search_path.
    const [guard] = await sql<{ config: string[] | null }[]>`
      select proconfig as config from pg_proc where proname = 'audit_event_guard'`;
    expect(guard?.config).toEqual(['search_path=pg_catalog, public']);
  });

  it("a refused edit aborts the caller's transaction", { timeout: 60_000 }, async () => {
    const sql = await freshDb('abort');
    const conn = await sql.reserve();
    try {
      await conn.unsafe('begin');
      await conn`insert into "user" (id, email, display_name, role, password_hash)
        values ('u9', 'c@example.com', 'C', 'admin', 'x')`;
      await expectAppendOnly(
        () => conn`update audit_event set action = 'x' where id = 1`,
        'update in a transaction',
      );
      // Every later statement fails until the transaction ends.
      const aborted = await refusal(() => conn`select 1`, 'select after the refusal');
      expect(aborted.code).toBe('25P02');
      const again = await refusal(
        () => conn`insert into "user" (id, email, display_name, role, password_hash)
          values ('u10', 'd@example.com', 'D', 'admin', 'x')`,
        'insert after the refusal',
      );
      expect(again.code).toBe('25P02');
      // COMMIT of an aborted transaction rolls it back.
      const commit = await conn.unsafe('commit');
      expect(commit.command).toBe('ROLLBACK');
      const users = await conn<{ id: string }[]>`select id from "user" order by id`;
      expect(users.map((row) => row.id)).toEqual(['u1', 'u2']);
    } finally {
      conn.release();
    }
  });
});
