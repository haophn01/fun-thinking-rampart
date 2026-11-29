import { isAbsolute, normalize } from 'node:path';

// The command's flags. Plain, with nothing that runs, so the runbook's tests can check its
// commands with `parseArgs` without starting the tool.

export const USAGE = `Usage: corepack pnpm migrate:sqlite-to-postgres --sqlite <file> --files <folder> [--check]

Copies a Rampart install from its SQLite file and files folder into an empty Postgres and an
S3 bucket, then checks the copy row by row and file by file. It only reads the SQLite file, the
files and the key.

  --sqlite <file>     the old app's SQLite database (its DATABASE_PATH), as an absolute path
  --files <folder>    the old app's files folder (its STORAGE_PATH), as an absolute path
  --check             run every check, then stop: nothing is written
  --help              show this

Settings, from the environment:
  DATABASE_URL        the empty Postgres to copy into; on another computer it needs
                      sslmode=require, verify-ca or verify-full
  S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY, S3_REGION
                      the bucket for the files; on another computer it needs https
  RAMPART_SECRET_KEY, or else the key file at SECRET_KEY_PATH
                      the key the old app sealed two-step secrets with; it is only read

It exits 0 only after "RESULT: OK", or with --check after "RESULT: CHECK OK".`;

export type ParsedArgs =
  | { kind: 'run'; sqlite: string; files: string; check: boolean }
  | { kind: 'help' }
  | { kind: 'error'; message: string };

const PATH_FLAGS = ['--sqlite', '--files'] as const;
type PathFlag = (typeof PATH_FLAGS)[number];
const isPathFlag = (name: string): name is PathFlag =>
  (PATH_FLAGS as readonly string[]).includes(name);

/**
 * `--sqlite <file> --files <folder> [--check]`, each once, either path also as `--flag=value`;
 * both paths absolute (on this OS), and normalized: on Windows each pnpm between the shell and
 * the tool doubles every backslash, which names the same file but not the path typed. `--help`
 * anywhere asks for the usage. A message names the flag, never what was given with it: a value
 * typed in the wrong place could be a secret.
 */
export function parseArgs(argv: readonly string[]): ParsedArgs {
  if (argv.includes('--help')) return { kind: 'help' };
  const paths = new Map<PathFlag, string>();
  let check = false;
  const error = (message: string): ParsedArgs => ({ kind: 'error', message });
  for (let at = 0; at < argv.length; at += 1) {
    const arg = argv[at] ?? '';
    if (!arg.startsWith('-')) return error(`argument ${String(at + 1)} isn't a flag`);
    const equals = arg.indexOf('=');
    const name = equals === -1 ? arg : arg.slice(0, equals);
    if (name === '--check') {
      if (equals !== -1) return error('--check takes no value');
      if (check) return error('--check is given more than once');
      check = true;
      continue;
    }
    if (!isPathFlag(name)) return error(`unknown flag ${name}`);
    if (paths.has(name)) return error(`${name} is given more than once`);
    let value: string;
    if (equals !== -1) value = arg.slice(equals + 1);
    else {
      const next = argv[at + 1];
      if (next === undefined || next.startsWith('--')) return error(`${name} needs a path`);
      value = next;
      at += 1;
    }
    if (value === '') return error(`${name} needs a path`);
    if (!isAbsolute(value)) return error(`${name} needs an absolute path`);
    paths.set(name, normalize(value));
  }
  const sqlite = paths.get('--sqlite');
  const files = paths.get('--files');
  if (sqlite === undefined) return error('--sqlite is required');
  if (files === undefined) return error('--files is required');
  return { kind: 'run', sqlite, files, check };
}
