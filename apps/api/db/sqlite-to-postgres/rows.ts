import { createHash } from 'node:crypto';
import type Database from 'better-sqlite3';
import { auditHash, type AuditRow } from '../../src/audit/chain';
import { tableSpec, type TableSpec } from './tables';

// One row as both engines are compared: its column values in schema order, with SQLite's 0/1
// booleans read as false/true. Two tables match when their rows are the same multiset of
// `JSON.stringify(cells)`, compared by a digest (rule 6).

export type Cell = string | number | boolean | null;

const MODULUS = 1n << 256n;

/**
 * A table's rows as a multiset: the count, and the sum of each row's SHA-256 modulo 2^256. Order
 * doesn't change it, and a repeated row counts twice, so equal digests mean equal multisets
 * (short of a SHA-256 collision).
 */
export interface TableDigest {
  rows: number;
  sum: bigint;
}

export function emptyDigest(): TableDigest {
  return { rows: 0, sum: 0n };
}

export function addRow(digest: TableDigest, cells: readonly Cell[]): void {
  const hash = createHash('sha256').update(JSON.stringify(cells), 'utf8').digest('hex');
  digest.rows += 1;
  digest.sum = (digest.sum + BigInt(`0x${hash}`)) % MODULUS;
}

export function sameRows(a: TableDigest, b: TableDigest): boolean {
  return a.rows === b.rows && a.sum === b.sum;
}

const AUDIT = tableSpec('audit_event');
const auditIndex = (name: string): number => {
  const at = AUDIT.columns.findIndex((column) => column.name === name);
  if (at === -1) throw new Error(`audit_event has no column ${name}`);
  return at;
};
const AUDIT_AT = {
  id: auditIndex('id'),
  at: auditIndex('at'),
  actorUserId: auditIndex('actor_user_id'),
  assessmentId: auditIndex('assessment_id'),
  action: auditIndex('action'),
  entityType: auditIndex('entity_type'),
  entityId: auditIndex('entity_id'),
  before: auditIndex('before'),
  after: auditIndex('after'),
  requestId: auditIndex('request_id'),
  prevHash: auditIndex('prev_hash'),
  hash: auditIndex('hash'),
};

const text = (cell: Cell | undefined): string | null => (typeof cell === 'string' ? cell : null);

/** An audit_event row's cells as the app's audit code reads the row. */
export function auditRowOf(cells: readonly Cell[]): AuditRow {
  return {
    id: Number(cells[AUDIT_AT.id]),
    at: text(cells[AUDIT_AT.at]) ?? '',
    actorUserId: text(cells[AUDIT_AT.actorUserId]),
    assessmentId: text(cells[AUDIT_AT.assessmentId]),
    action: text(cells[AUDIT_AT.action]) ?? '',
    entityType: text(cells[AUDIT_AT.entityType]) ?? '',
    entityId: text(cells[AUDIT_AT.entityId]) ?? '',
    before: text(cells[AUDIT_AT.before]),
    after: text(cells[AUDIT_AT.after]),
    requestId: text(cells[AUDIT_AT.requestId]),
    prevHash: text(cells[AUDIT_AT.prevHash]),
    hash: text(cells[AUDIT_AT.hash]),
  };
}

/**
 * The legacy fill: each event in id order gets `prev_hash` (the hash before it) and `hash`, the
 * way `chainAuditLog` fills an unchained log at a first start. Feed it every event in id order.
 */
export function legacyChainFiller(): (cells: readonly Cell[]) => Cell[] {
  let prevHash: string | null = null;
  return (cells) => {
    const hash = auditHash({ ...auditRowOf(cells), prevHash });
    const filled = [...cells];
    filled[AUDIT_AT.prevHash] = prevHash;
    filled[AUDIT_AT.hash] = hash;
    prevHash = hash;
    return filled;
  };
}

/** `"a", "b"` for a list of SQL names (all of them the schema's own, so nothing to escape). */
export const quotedList = (names: readonly string[]) => names.map((name) => `"${name}"`).join(', ');

/**
 * The rows of `spec` in the working copy as Postgres will hold them, in key order: booleans read
 * as false/true, and with `fillChain`, the audit log chained as `chainAuditLog` would. Values are
 * as the values check left them: integers in range, text valid UTF-8.
 */
export function* sourceRows(
  sqlite: Database.Database,
  spec: TableSpec,
  fillChain: boolean,
): Generator<Cell[]> {
  const order = spec.primaryKey.length > 0 ? quotedList(spec.primaryKey) : 'rowid';
  const statement = sqlite
    .prepare(
      `select ${quotedList(spec.columns.map((c) => c.name))} from "${spec.name}" order by ${order}`,
    )
    .raw(true);
  const booleans = spec.columns.map((column) => column.kind === 'boolean');
  const fill = fillChain && spec.name === AUDIT.name ? legacyChainFiller() : null;
  for (const raw of statement.iterate() as IterableIterator<unknown[]>) {
    const cells = raw.map((value, at): Cell => {
      if (value === null) return null;
      if (booleans[at] === true) return value === 1;
      return value as Cell;
    });
    yield fill === null ? cells : fill(cells);
  }
}
