import { createHash } from 'node:crypto';
import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  readSync,
  statSync,
  writeSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type Database from 'better-sqlite3';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { auditHash } from '../../src/audit/chain';
import { openDb, runMigrations, type DbHandle } from '../client';
import { compareShapes, readSqliteShape, type SchemaShape } from '../pg/testing/shape';
import { Refusal } from './refusal';
import {
  addRow,
  auditRowOf,
  emptyDigest,
  legacyChainFiller,
  sourceRows,
  type TableDigest,
} from './rows';
import { TABLES, tableSpec, type TableSpec } from './tables';

// The source phase (rules 1, 5, 8 and 9): the SQLite file is only read, once, into a working copy
// that alone is opened; the copy is brought to 0006 and checked against a fresh 0006, its values
// against what Postgres can hold, its audit chain as Verify walks it, and every stored file
// against its row. Nothing here writes outside the work folder.

export interface FileHash {
  path: string;
  bytes: number;
  sha256: string;
}

/** The source's files: the database, and the `-wal` or `-journal` beside it when there is one. */
export interface SourceFiles {
  main: FileHash;
  wal: FileHash | null;
  journal: FileHash | null;
}

/** `hashed`: Verify passes. `legacy`: no event has a hash yet; the copy fills them. */
export interface ChainState {
  kind: 'hashed' | 'legacy';
  events: number;
  /** The newest event's hash once copied (for `legacy`, the hash the fill gives it). */
  head: string | null;
}

/** A version row that holds a stored file. */
export interface StoredVersion {
  table: 'evidence_version' | 'policy_version';
  /** How refusals name it: `(evidence_id …, version 2)`. */
  key: string;
  sha256: string;
  size: number;
}

/** One distinct file: one object in the bucket. */
export interface StoredObject {
  sha256: string;
  size: number;
  path: string;
}

export interface StoredFiles {
  versions: StoredVersion[];
  objects: StoredObject[];
}

export interface SourceInspection {
  /** The working copy, open, at 0006. */
  db: Database.Database;
  copyPath: string;
  files: SourceFiles;
  /** The source's own migration level, before the copy was brought to 0006. */
  level: number;
  chain: ChainState;
  stored: StoredFiles;
  /** Each table's rows as Postgres must hold them (the legacy fill applied). */
  digests: ReadonlyMap<string, TableDigest>;
  /** `sqlite_sequence`: each AUTOINCREMENT table's highest id ever given. */
  sequences: ReadonlyMap<string, number>;
  close(): void;
}

/** The newest legacy migration, the level every copy is brought to. */
export const LATEST_LEVEL = 6;

/** The legacy SQLite migrations, `apps/api/db/migrations`. */
const MIGRATIONS = fileURLToPath(new URL('../migrations', import.meta.url));

/** At most this many problems are listed; the reason still counts them all. */
const MAX_DETAILS = 50;

const NOT_THERE = new Set(['ENOENT', 'ENOTDIR', 'EISDIR']);

function codeOf(error: unknown): string | undefined {
  return error instanceof Error && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined;
}

/**
 * Reads `path` once, hashing each chunk and, with `copyTo`, writing it to that new file, so the
 * copy is exactly the bytes hashed. Null when there is no file at `path`.
 */
function readHashed(path: string, copyTo: string | null): FileHash | null {
  let input: number;
  try {
    if (!statSync(path).isFile()) return null;
    input = openSync(path, 'r');
  } catch (error) {
    if (NOT_THERE.has(codeOf(error) ?? '')) return null;
    throw error;
  }
  const hash = createHash('sha256');
  const chunk = Buffer.alloc(1 << 20);
  let bytes = 0;
  let output: number | null = null;
  try {
    // A new file, never one that was there: the copy is the tool's own and writable.
    if (copyTo !== null) output = openSync(copyTo, 'wx', 0o600);
    for (;;) {
      const read = readSync(input, chunk, 0, chunk.length, null);
      if (read === 0) break;
      hash.update(chunk.subarray(0, read));
      if (output !== null) writeSync(output, chunk, 0, read);
      bytes += read;
    }
  } finally {
    closeSync(input);
    if (output !== null) closeSync(output);
  }
  return { path, bytes, sha256: hash.digest('hex') };
}

function sideFiles(sqlitePath: string, copyPath: string | null) {
  const side = (suffix: string) =>
    readHashed(`${sqlitePath}${suffix}`, copyPath === null ? null : `${copyPath}${suffix}`);
  return { wal: side('-wal'), journal: side('-journal') };
}

/**
 * Rule 1: reads the SQLite file and any `-wal` or `-journal` once each, hashing them, into new
 * files `source.sqlite[-wal|-journal]` in `workDir`. The source is never opened by SQLite, so not
 * even a `-shm` appears beside it.
 */
export function copySource(
  sqlitePath: string,
  workDir: string,
): { copyPath: string; files: SourceFiles } {
  const copyPath = join(workDir, 'source.sqlite');
  let main: FileHash | null;
  try {
    if (existsSync(sqlitePath) && !statSync(sqlitePath).isFile()) {
      throw new Refusal(`the SQLite file ${sqlitePath} isn't a file`);
    }
    main = readHashed(sqlitePath, copyPath);
  } catch (error) {
    if (error instanceof Refusal) throw error;
    throw new Refusal(
      `the SQLite file ${sqlitePath} can't be read (${codeOf(error) ?? 'unknown error'})`,
    );
  }
  if (main === null) throw new Refusal(`the SQLite file ${sqlitePath} does not exist`);
  return { copyPath, files: { main, ...sideFiles(sqlitePath, copyPath) } };
}

/** The source's files hashed again, or null when the database file is gone. */
export function hashSource(sqlitePath: string): SourceFiles | null {
  const main = readHashed(sqlitePath, null);
  return main === null ? null : { main, ...sideFiles(sqlitePath, null) };
}

const sameFile = (a: FileHash | null, b: FileHash | null) =>
  a === null || b === null ? a === b : a.bytes === b.bytes && a.sha256 === b.sha256;

/** Whether the source still holds exactly the bytes it held: no file changed, came or went. */
export function sameSource(before: SourceFiles, after: SourceFiles | null): boolean {
  return (
    after !== null &&
    sameFile(before.main, after.main) &&
    sameFile(before.wal, after.wal) &&
    sameFile(before.journal, after.journal)
  );
}

interface KnownMigration {
  tag: string;
  hash: string;
  millis: number;
}

let known: KnownMigration[] | undefined;
/** The legacy migrations as drizzle records them: each file's SHA-256 and its journal time. */
function knownMigrations(): KnownMigration[] {
  if (known !== undefined) return known;
  const journal = JSON.parse(readFileSync(join(MIGRATIONS, 'meta', '_journal.json'), 'utf8')) as {
    entries: { tag: string; when: number }[];
  };
  const files = readMigrationFiles({ migrationsFolder: MIGRATIONS });
  known = files.map((file, at) => ({
    tag: journal.entries[at]?.tag ?? String(at),
    hash: file.hash,
    millis: file.folderMillis,
  }));
  return known;
}

/** A migration's four-digit level, `0006`. */
export const levelName = (level: number) => String(level).padStart(4, '0');

/**
 * Rule 8: the source's migration level, from drizzle's history. Each row must be the next known
 * migration with its own file's hash; no history, an unknown or changed migration, or a gap is
 * refused, naming it. Rows are named by place and `created_at`: drizzle declares the history's
 * `id` as `SERIAL`, which SQLite doesn't treat as a rowid, so every id there is null.
 */
function readLevel(sqlite: Database.Database): number {
  const exists = sqlite
    .prepare("select 1 from sqlite_master where type = 'table' and name = '__drizzle_migrations'")
    .get();
  const noHistory =
    "the SQLite file has no migration history (no __drizzle_migrations table): it isn't a Rampart database, or Rampart never started on it";
  if (exists === undefined) throw new Refusal(noHistory);
  const rows = sqlite
    .prepare('select hash, created_at from __drizzle_migrations order by created_at, rowid')
    .all() as { hash: string; created_at: number | string | null }[];
  if (rows.length === 0) {
    throw new Refusal(
      noHistory.replace('no __drizzle_migrations table', 'an empty __drizzle_migrations table'),
    );
  }
  const migrations = knownMigrations();
  rows.forEach((row, at) => {
    const millis = Number(row.created_at);
    const match = migrations.find((migration) => migration.millis === millis);
    if (match === undefined) {
      throw new Refusal(
        `the SQLite file's migration history has a migration this Rampart doesn't know (entry ${String(at + 1)}, hash ${row.hash.slice(0, 12)}…, created_at ${String(row.created_at)}): it comes from a newer or changed Rampart`,
      );
    }
    if (row.hash !== match.hash) {
      throw new Refusal(
        `migration ${match.tag} in the SQLite file's history has hash ${row.hash.slice(0, 12)}…, not the hash of this Rampart's ${match.tag}: it comes from a changed Rampart`,
      );
    }
    const expected = migrations[at];
    if (expected !== match) {
      throw new Refusal(
        `the SQLite file's migration history skips or repeats migrations before ${match.tag}`,
      );
    }
  });
  return rows.length - 1;
}

let fresh: SchemaShape | undefined;
/** The shape of a fresh database at 0006, made once in memory. */
function freshShape(): SchemaShape {
  if (fresh !== undefined) return fresh;
  const handle = openDb(':memory:');
  try {
    runMigrations(handle.db);
    fresh = readSqliteShape(handle.sqlite);
  } finally {
    handle.sqlite.close();
  }
  return fresh;
}

/** `compareShapes`' words for its two sides, put as this compare's: a fresh 0006 and the source. */
function sourceDifference(line: string): string {
  return line
    .replace(': column only in sqlite', ': column missing from the source')
    .replace(' only in sqlite', ' missing from the source')
    .replace(' only in postgres', ' only in the source')
    .replaceAll('sqlite=', 'fresh 0006=')
    .replaceAll('postgres=', 'source=');
}

/** Rule 8: after the copy reaches 0006, its schema must be exactly a fresh 0006's. */
function checkShape(sqlite: Database.Database): void {
  const differences = compareShapes(freshShape(), readSqliteShape(sqlite)).map(sourceDifference);
  if (differences.length > 0) {
    throw new Refusal(
      `the SQLite schema isn't a fresh 0006's (${String(differences.length)} difference${differences.length === 1 ? '' : 's'}): it was changed by hand or by another program`,
      differences.slice(0, MAX_DETAILS),
    );
  }
}

const INT_MIN = -(2n ** 31n);
const INT_MAX = 2n ** 31n - 1n;
/** Printable ASCII only: a key value outside it is named by its rowid instead. */
const PRINTABLE = /^[ -~]*$/;
const strictUtf8 = new TextDecoder('utf-8', { fatal: true });

/** Tables whose key is a credential's digest: their rows are named by rowid, never by key. */
const ROWID_ONLY = new Set(['session']);

/** The SQLite storage class each kind must have (or null). */
const STORAGE_CLASS: Record<string, string> = {
  text: 'text',
  integer: 'integer',
  boolean: 'integer',
};

function decodeUtf8(bytes: Uint8Array): string | null {
  try {
    return strictUtf8.decode(bytes);
  } catch {
    return null;
  }
}

/** A raw value read with `safeIntegers`: bigints for integers, Buffers for blobs (text cast). */
type RawValue = bigint | number | string | Buffer | null;

/** How a refusal names a row: `(id …)` or `(evidence_id …, version 2)`, else `(rowid n)`. */
function rowKey(
  spec: TableSpec,
  rowid: RawValue,
  values: readonly RawValue[],
  badColumn: string | null,
): string {
  const byRowid = `(rowid ${String(rowid)})`;
  if (ROWID_ONLY.has(spec.name) || spec.primaryKey.length === 0) return byRowid;
  if (badColumn !== null && spec.primaryKey.includes(badColumn)) return byRowid;
  const parts: string[] = [];
  for (const name of spec.primaryKey) {
    const at = spec.columns.findIndex((column) => column.name === name);
    const value = values[at];
    let shown: string | null = null;
    if (typeof value === 'bigint' || typeof value === 'number') shown = String(value);
    else if (Buffer.isBuffer(value)) shown = decodeUtf8(value);
    if (shown === null || !PRINTABLE.test(shown)) return byRowid;
    parts.push(`${name} ${shown}`);
  }
  return `(${parts.join(', ')})`;
}

/** What's wrong with one stored value for Postgres, or null. */
function valueProblem(kind: string, storageClass: string, value: RawValue): string | null {
  if (storageClass === 'null') return null;
  const wanted = STORAGE_CLASS[kind] ?? kind;
  if (storageClass !== wanted) return `is stored as ${storageClass}, not as ${wanted}`;
  if (kind === 'boolean')
    return value === 0n || value === 1n ? null : "isn't 0 or 1, as a boolean must be";
  if (kind === 'integer') {
    return typeof value === 'bigint' && value >= INT_MIN && value <= INT_MAX
      ? null
      : "is outside Postgres integer's range";
  }
  if (!Buffer.isBuffer(value)) return "isn't valid UTF-8";
  if (decodeUtf8(value) === null) return "isn't valid UTF-8";
  if (value.includes(0)) return "holds U+0000, which Postgres text can't";
  return null;
}

/** The version tables whose `storage_key` must equal their `sha256` (rule 5). */
const KEYED_BY_SHA = new Set(['evidence_version', 'policy_version']);

/**
 * Rule 9: every value's storage class is its column's (or null), integers fit Postgres
 * `integer`, booleans are 0 or 1, and text is valid UTF-8 without U+0000; and (rule 5) each
 * stored file's `storage_key` is its `sha256`. Each problem is named by table, key and column,
 * never by its value.
 */
function checkValues(sqlite: Database.Database): void {
  const encoding = sqlite.pragma('encoding', { simple: true });
  if (encoding !== 'UTF-8') {
    throw new Refusal(
      `the SQLite file is encoded as ${String(encoding)}, not UTF-8 as Rampart writes it`,
    );
  }
  const problems: string[] = [];
  let total = 0;
  for (const spec of TABLES) {
    const columns = spec.columns
      .map((column) => {
        const name = `"${column.name}"`;
        const value = column.kind === 'text' ? `cast(${name} as blob)` : name;
        return `typeof(${name}), ${value}`;
      })
      .join(', ');
    const statement = sqlite
      .prepare(`select rowid, ${columns} from "${spec.name}" order by rowid`)
      .raw(true)
      .safeIntegers(true);
    const at = (name: string) => spec.columns.findIndex((column) => column.name === name);
    const sha = at('sha256');
    const storageKey = at('storage_key');
    const cui = at('contains_cui');
    for (const raw of statement.iterate() as IterableIterator<RawValue[]>) {
      const [rowid = null, ...pairs] = raw;
      const values = spec.columns.map((_, i) => pairs[i * 2 + 1] ?? null);
      const found: [string, string][] = [];
      spec.columns.forEach((column, i) => {
        const problem = valueProblem(column.kind, String(pairs[i * 2]), values[i] ?? null);
        if (problem !== null) found.push([column.name, problem]);
      });
      if (KEYED_BY_SHA.has(spec.name) && found.length === 0) {
        const key = values[storageKey];
        const hash = values[sha];
        const holdsFile = cui === -1 || values[cui] === 0n;
        if (holdsFile && Buffer.isBuffer(key) && Buffer.isBuffer(hash) && !key.equals(hash)) {
          found.push(['storage_key', "isn't the row's sha256"]);
        }
      }
      for (const [column, problem] of found) {
        total += 1;
        if (problems.length < MAX_DETAILS) {
          problems.push(
            `${spec.name} ${rowKey(spec, rowid, values, column)}, column ${column}: ${problem}`,
          );
        }
      }
    }
  }
  if (total > 0) {
    throw new Refusal(
      `${String(total)} stored value${total === 1 ? '' : 's'} can't be stored in Postgres as ${total === 1 ? 'it is' : 'they are'}: correct ${total === 1 ? 'it' : 'them'} in the old app, then run again`,
      problems,
    );
  }
}

/**
 * Rule 8: the audit log is either legacy (no event hashed, and no stray `prev_hash`: the copy
 * fills the chain as `chainAuditLog` would) or a chain Verify passes. Otherwise the first broken
 * event is refused by its id, time, action and problem, as Verify names it.
 */
function inspectChain(sqlite: Database.Database): ChainState {
  const spec = tableSpec('audit_event');
  const broken = (id: number, at: string, action: string, problem: string) =>
    new Refusal(
      `the audit chain is broken at event ${String(id)} (${at}, ${action}): ${problem}. Verify in the old app names the same event; the log moves only intact`,
    );
  const hashed = sqlite
    .prepare('select count(*) from audit_event where hash is not null')
    .pluck()
    .get();
  if (hashed === 0) {
    const stray = sqlite
      .prepare(
        'select id, at, action from audit_event where prev_hash is not null order by id limit 1',
      )
      .get() as { id: number; at: string; action: string } | undefined;
    if (stray !== undefined) throw broken(stray.id, stray.at, stray.action, 'unchained');
    const fill = legacyChainFiller();
    let events = 0;
    let head: string | null = null;
    for (const cells of sourceRows(sqlite, spec, false)) {
      head = auditRowOf(fill(cells)).hash;
      events += 1;
    }
    return { kind: 'legacy', events, head };
  }
  let expected: string | null = null;
  let events = 0;
  for (const cells of sourceRows(sqlite, spec, false)) {
    const row = auditRowOf(cells);
    const problem =
      row.hash === null
        ? 'unchained'
        : row.prevHash !== expected
          ? 'prev_mismatch'
          : row.hash !== auditHash(row)
            ? 'hash_mismatch'
            : null;
    if (problem !== null) throw broken(row.id, row.at, row.action, problem);
    expected = row.hash;
    events += 1;
  }
  return { kind: 'hashed', events, head: expected };
}

/** A stored file as read: its size and SHA-256, or why it can't be. */
type FileRead =
  | { kind: 'read'; bytes: number; sha256: string }
  | { kind: 'missing' }
  | { kind: 'unreadable'; code: string };

function readStored(path: string): FileRead {
  try {
    const bytes = readFileSync(path);
    return {
      kind: 'read',
      bytes: bytes.byteLength,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    };
  } catch (error) {
    const code = codeOf(error) ?? 'unknown error';
    return NOT_THERE.has(code) ? { kind: 'missing' } : { kind: 'unreadable', code };
  }
}

/**
 * Rule 5: every version that holds a file (an evidence version with `contains_cui = 0`, every
 * policy version) needs `<files>/<first 2 hex>/<sha256>` with its size and SHA-256. A missing or
 * changed file refuses, listing each version, its SHA-256 and the path; no flag overrides it.
 * With no stored file, the folder isn't needed at all.
 */
function inspectFiles(sqlite: Database.Database, filesPath: string): StoredFiles {
  const rows = sqlite
    .prepare(
      `select 'evidence_version' as tbl, 'evidence_id' as owner_column, evidence_id as owner, version, size, sha256
       from evidence_version where contains_cui = 0
       union all
       select 'policy_version', 'policy_id', policy_id, version, size, sha256 from policy_version
       order by tbl, owner, version`,
    )
    .all() as {
    tbl: StoredVersion['table'];
    owner_column: string;
    owner: string;
    version: number;
    size: number;
    sha256: string;
  }[];
  const reads = new Map<string, FileRead>();
  const objects: StoredObject[] = [];
  const versions: StoredVersion[] = [];
  const problems: string[] = [];
  for (const row of rows) {
    const path = join(filesPath, row.sha256.slice(0, 2), row.sha256);
    let read = reads.get(row.sha256);
    if (read === undefined) {
      read = readStored(path);
      reads.set(row.sha256, read);
      if (read.kind === 'read') objects.push({ sha256: row.sha256, size: read.bytes, path });
    }
    const key = `(${row.owner_column} ${row.owner}, version ${String(row.version)})`;
    versions.push({ table: row.tbl, key, sha256: row.sha256, size: row.size });
    const problem =
      read.kind === 'missing'
        ? 'missing at'
        : read.kind === 'unreadable'
          ? `can't be read (${read.code}) at`
          : read.bytes !== row.size
            ? `${String(read.bytes)} bytes, not ${String(row.size)}, at`
            : read.sha256 !== row.sha256
              ? 'changed (its SHA-256 differs) at'
              : null;
    if (problem !== null)
      problems.push(`${row.tbl} ${key}, SHA-256 ${row.sha256}: ${problem} ${path}`);
  }
  if (problems.length > 0) {
    const one = problems.length === 1;
    throw new Refusal(
      `${String(problems.length)} stored file${one ? ' is' : 's are'} missing or changed: restore ${one ? 'it' : 'them'} from a backup of the files folder, then run again`,
      problems.slice(0, MAX_DETAILS),
    );
  }
  return { versions, objects };
}

function readSequences(sqlite: Database.Database): Map<string, number> {
  const exists = sqlite
    .prepare("select 1 from sqlite_master where type = 'table' and name = 'sqlite_sequence'")
    .get();
  if (exists === undefined) return new Map();
  const rows = sqlite.prepare('select name, seq from sqlite_sequence').all() as {
    name: string;
    seq: number;
  }[];
  return new Map(rows.map(({ name, seq }) => [name, seq]));
}

function openCopy(copyPath: string, sqlitePath: string): DbHandle {
  try {
    return openDb(copyPath);
  } catch (error) {
    const code = codeOf(error);
    if (code === 'SQLITE_NOTADB' || code === 'SQLITE_CORRUPT') {
      throw new Refusal(`${sqlitePath} isn't a SQLite database, or it is damaged`);
    }
    throw error;
  }
}

export interface SourceInput {
  /** The old app's SQLite file (DATABASE_PATH): only read. */
  sqlitePath: string;
  /** The old app's files folder (STORAGE_PATH): only read. */
  filesPath: string;
  /** An empty folder of the tool's own for the working copy. */
  workDir: string;
}

/**
 * The whole source phase: the copy (rule 1), its level and schema (rule 8), its values (rule 9),
 * its audit chain (rule 8) and its stored files (rule 5), then each table's digest as Postgres
 * must hold it. Throws a Refusal naming the first kind of problem found. The caller closes the
 * inspection, which closes the copy; the source itself was never opened.
 */
export function inspectSource({ sqlitePath, filesPath, workDir }: SourceInput): SourceInspection {
  const { copyPath, files } = copySource(sqlitePath, workDir);
  return inspectCopy({ sqlitePath, filesPath, copyPath, files });
}

/**
 * `inspectSource` after its copy: everything but reading the source. `onSchema` hears the
 * source's level as soon as the copy's schema has passed, so the report's Schema line comes as
 * its step ends, before the values, chain and files are checked.
 */
export function inspectCopy({
  sqlitePath,
  filesPath,
  copyPath,
  files,
  onSchema,
}: {
  sqlitePath: string;
  filesPath: string;
  copyPath: string;
  files: SourceFiles;
  onSchema?: (level: number) => void;
}): SourceInspection {
  const handle = openCopy(copyPath, sqlitePath);
  const { sqlite } = handle;
  try {
    let level: number;
    try {
      level = readLevel(sqlite);
    } catch (error) {
      const code = codeOf(error);
      if (code === 'SQLITE_NOTADB' || code === 'SQLITE_CORRUPT') {
        throw new Refusal(`${sqlitePath} isn't a SQLite database, or it is damaged`);
      }
      throw error;
    }
    if (level < LATEST_LEVEL) runMigrations(handle.db);
    checkShape(sqlite);
    onSchema?.(level);
    checkValues(sqlite);
    const chain = inspectChain(sqlite);
    const stored = inspectFiles(sqlite, filesPath);
    const digests = new Map<string, TableDigest>();
    for (const spec of TABLES) {
      const digest = emptyDigest();
      for (const cells of sourceRows(sqlite, spec, chain.kind === 'legacy')) addRow(digest, cells);
      digests.set(spec.name, digest);
    }
    return {
      db: sqlite,
      copyPath,
      files,
      level,
      chain,
      stored,
      digests,
      sequences: readSequences(sqlite),
      close: () => {
        if (sqlite.open) sqlite.close();
      },
    };
  } catch (error) {
    sqlite.close();
    throw error;
  }
}
