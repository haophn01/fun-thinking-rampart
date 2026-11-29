import type { S3Config } from '../../src/config';
import type { AuditVerifyResponse } from '../../src/contract';
import { describeUrl } from '../../src/security/database-url';
import type { KeyCheck } from './key';
import { levelName, LATEST_LEVEL, type FileHash, type SourceFiles } from './source';

// The report: one line on stdout as each step ends. No line holds a secret: the database is
// named by host, port and name, the bucket by its name and its endpoint's origin.

const n = (value: number) => String(value);

const fileHash = (label: string, file: FileHash) =>
  `${label} ${n(file.bytes)} bytes, SHA-256 ${file.sha256}`;

export function sourceLine(files: SourceFiles): string {
  const { main } = files;
  const parts = [`Source: ${main.path}, ${n(main.bytes)} bytes, SHA-256 ${main.sha256}`];
  if (files.wal !== null) parts.push(fileHash('write-ahead log', files.wal));
  if (files.journal !== null) parts.push(fileHash('rollback journal', files.journal));
  if (files.wal === null && files.journal === null) parts.push('write-ahead log none');
  return parts.join('; ');
}

export function schemaLine(level: number): string {
  return level === LATEST_LEVEL
    ? `Schema: migration ${levelName(level)}`
    : `Schema: migration ${levelName(level)}, brought to ${levelName(LATEST_LEVEL)} in the working copy`;
}

export function keyLine({ from, opened, sealed }: KeyCheck): string {
  const source = from.kind === 'env' ? 'RAMPART_SECRET_KEY' : `the key file ${from.path}`;
  const opens = `opens ${n(opened)} of ${n(sealed)} sealed two-step secrets`;
  return sealed === 0
    ? `Key: ${source}; ${opens}: no one has set up two-step sign-in`
    : `Key: ${source}; ${opens}`;
}

/** The S3 endpoint's origin, which is all of it: the config refuses a path, query or login. */
export const endpointOrigin = (s3: Pick<S3Config, 'endpoint'>) => new URL(s3.endpoint).origin;

export function targetLine(databaseUrl: string, s3: Pick<S3Config, 'bucket' | 'endpoint'>): string {
  return `Target: ${describeUrl(databaseUrl)}, empty; bucket ${s3.bucket} at ${endpointOrigin(s3)}, checked`;
}

export interface TableResult {
  name: string;
  source: number;
  target: number;
  match: boolean;
}

export function tableLine({ name, source, target, match }: TableResult): string {
  return `Table ${name}: source ${n(source)}, target ${n(target)}, ${match ? 'rows match' : 'rows DIFFER'}`;
}

export function nextIdsLine(next: ReadonlyMap<string, number>): string {
  const parts = [...next]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([table, id]) => `${table} ${n(id)}`);
  return `Next ids: ${parts.length === 0 ? 'none' : parts.join(', ')}`;
}

export interface FilesMoved {
  versions: number;
  objects: number;
  bytes: number;
}

export function filesLine({ versions, objects, bytes }: FilesMoved): string {
  const counts = `${n(versions)} versions, ${n(objects)} objects, ${n(bytes)} bytes`;
  return objects === 0
    ? `Files: ${counts}; no stored file to move`
    : `Files: ${counts}, each SHA-256 matched after read-back`;
}

export function chainLine(verify: AuditVerifyResponse, legacyChained: number): string {
  const legacy = legacyChained > 0 ? `, ${n(legacyChained)} legacy events chained` : '';
  return `Audit chain: Verify ok, ${n(verify.checked)} of ${n(verify.total)} events${legacy}, head ${verify.headHash ?? 'none'}`;
}

export const SOURCE_UNCHANGED = 'Source unchanged: SHA-256 the same before and after';
export const RESULT_OK = 'RESULT: OK';
export const RESULT_CHECK_OK = 'RESULT: CHECK OK: nothing was written';
export const failed = (reason: string) => `RESULT: FAILED: ${reason}`;
export const NOTHING_WRITTEN = 'Nothing was written to Postgres; the source is unchanged.';
export const NOTHING_WRITTEN_SOURCE_CHANGED =
  'Nothing was written to Postgres; the source changed during the run, so stop the old app before the next run.';
export const NOTHING_WRITTEN_SOURCE_UNREAD = 'Nothing was written to Postgres.';
export const ROWS_STAY = 'The rows stay in Postgres: run again only into a new, empty database.';
