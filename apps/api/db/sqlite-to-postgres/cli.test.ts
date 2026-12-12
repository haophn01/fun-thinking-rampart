import { spawn } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { expectNoSecrets } from '../../src/testing/redaction';
import { parseArgs, USAGE } from './args';
import { runCli } from './run';
import { suiteTempDir } from '../../src/testing/temp-dir';

const tempDir = suiteTempDir();

const apiRoot = resolve(import.meta.dirname, '..', '..');
const repoRoot = resolve(apiRoot, '..', '..');

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function scratch(): string {
  const dir = tempDir('cli-test');
  dirs.push(dir);
  return dir;
}

/** Absolute paths on this OS, and a pair of flags that parse. */
const SQLITE = resolve(tmpdir(), 'rampart-cli-test-none', 'rampart.sqlite');
const FILES = resolve(tmpdir(), 'rampart-cli-test-none', 'files');
const FLAGS = ['--sqlite', SQLITE, '--files', FILES];

/** `runCli` in this process, its lines collected per stream. */
async function cli(argv: readonly string[], env: Record<string, string>) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCli(argv, env, {
    out: (line) => out.push(line),
    err: (line) => err.push(line),
  });
  return { code, out, err, all: [...out, ...err].join('\n') };
}

// nosemgrep: generic.secrets.security.detected-generic-secret.detected-generic-secret — made-up settings for the refusals
const DB_PASSWORD = 'Not-A-Real-Password-41'; // gitleaks:allow
// nosemgrep: generic.secrets.security.detected-generic-secret.detected-generic-secret — made-up settings for the refusals
const S3_SECRET = 'not-a-real-s3-secret-41'; // gitleaks:allow

/** A full set of settings on this computer, each overridable. */
function settings(overrides: Record<string, string> = {}): Record<string, string> {
  return {
    DATABASE_URL: `postgres://tool:${DB_PASSWORD}@127.0.0.1:5432/rampart`,
    S3_ENDPOINT: 'http://127.0.0.1:9000',
    S3_BUCKET: 'rampart',
    S3_ACCESS_KEY_ID: 'tool-key-id',
    S3_SECRET_ACCESS_KEY: S3_SECRET,
    S3_REGION: 'us-east-1',
    SECRET_KEY_PATH: join(scratch(), 'rampart-secret.key'),
    ...overrides,
  };
}

/** The tool as a process, as the script runs it, with only the settings given. */
function spawnCli(
  argv: readonly string[],
  env: Record<string, string>,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((done, fail) => {
    const child = spawn(
      process.execPath,
      ['--import', 'tsx', 'db/sqlite-to-postgres/cli.ts', ...argv],
      {
        cwd: apiRoot,
        env: {
          PATH: process.env.PATH ?? '',
          SYSTEMROOT: process.env.SYSTEMROOT ?? '',
          TEMP: process.env.TEMP ?? '',
          TMP: process.env.TMP ?? '',
          TMPDIR: process.env.TMPDIR ?? '',
          ...env,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    child.on('error', fail);
    child.on('exit', (code) => {
      done({ code, stdout, stderr });
    });
  });
}

describe('flags and target settings', () => {
  it('parseArgs takes both absolute paths once each, and --check', () => {
    expect(parseArgs(FLAGS)).toEqual({ kind: 'run', sqlite: SQLITE, files: FILES, check: false });
    expect(parseArgs([...FLAGS.slice(2), '--check', ...FLAGS.slice(0, 2)])).toEqual({
      kind: 'run',
      sqlite: SQLITE,
      files: FILES,
      check: true,
    });
    expect(parseArgs([`--sqlite=${SQLITE}`, `--files=${FILES}`])).toEqual({
      kind: 'run',
      sqlite: SQLITE,
      files: FILES,
      check: false,
    });
    expect(parseArgs(['--help'])).toEqual({ kind: 'help' });
    expect(parseArgs([...FLAGS, '--help'])).toEqual({ kind: 'help' });

    const refused: [string[], RegExp][] = [
      [['--sqlite', 'rampart.sqlite', '--files', FILES], /^--sqlite needs an absolute path/],
      [['--sqlite', SQLITE, '--files', 'files'], /^--files needs an absolute path/],
      [['--files', FILES], /^--sqlite is required/],
      [['--sqlite', SQLITE], /^--files is required/],
      [[], /^--sqlite is required/],
      [['--sqlite'], /^--sqlite needs a path/],
      [['--sqlite', '--files', FILES], /^--sqlite needs a path/],
      [['--sqlite=', '--files', FILES], /^--sqlite needs a path/],
      [[...FLAGS, '--sqlite', SQLITE], /^--sqlite is given more than once/],
      [[...FLAGS, '--check', '--check'], /^--check is given more than once/],
      [[...FLAGS, '--check=yes'], /^--check takes no value/],
      [[...FLAGS, '--force'], /^unknown flag --force/],
      [[...FLAGS, '-v'], /^unknown flag -v/],
      [[...FLAGS, 'extra'], /^argument 5 isn't a flag/],
    ];
    for (const [argv, message] of refused) {
      const parsed = parseArgs(argv);
      expect(parsed.kind, argv.join(' ')).toBe('error');
      expect(parsed.kind === 'error' ? parsed.message : '', argv.join(' ')).toMatch(message);
    }
    // An unknown flag's value is never repeated: it could be a secret typed in the wrong place.
    const pasted = parseArgs([...FLAGS, '--password=hunter2-hunter2']);
    expect(pasted.kind === 'error' ? pasted.message : '').toBe('unknown flag --password');
  });

  it('a path whose separators a nested pnpm doubled is read as the path typed', () => {
    // On Windows each pnpm between the shell and the tool escapes the arguments again, and the
    // root script runs the api's, so every backslash arrives doubled twice. The report names the
    // path as typed.
    const doubled = (path: string) => path.split(sep).join(sep + sep);
    expect(parseArgs(['--sqlite', doubled(SQLITE), `--files=${doubled(FILES)}`])).toEqual({
      kind: 'run',
      sqlite: SQLITE,
      files: FILES,
      check: false,
    });
  });

  it('relative, missing, repeated and unknown flags give the usage and exit 1', async () => {
    for (const argv of [
      ['--sqlite', 'rampart.sqlite', '--files', FILES],
      ['--files', FILES],
      [...FLAGS, '--files', FILES],
      [...FLAGS, '--bogus'],
    ]) {
      const result = await cli(argv, settings());
      expect(result.code, argv.join(' ')).toBe(1);
      expect(result.err.join('\n'), argv.join(' ')).toContain(USAGE);
      expect(result.out, argv.join(' ')).toEqual([]);
    }
    const help = await cli(['--help'], {});
    expect(help).toMatchObject({ code: 0, err: [] });
    expect(help.out.join('\n')).toBe(USAGE);
  });

  it('target settings refuse, naming the setting but never its value', async () => {
    const refusals: [Record<string, string>, string][] = [
      [{ DATABASE_URL: '' }, 'DATABASE_URL is not set'],
      [
        {
          S3_ENDPOINT: '',
          S3_BUCKET: '',
          S3_ACCESS_KEY_ID: '',
          S3_SECRET_ACCESS_KEY: '',
          S3_REGION: '',
        },
        'the S3_ settings are not set',
      ],
      [
        { DATABASE_URL: `postgres://tool:${DB_PASSWORD}@db.example.com:5432/rampart` },
        'DATABASE_URL names another computer, so it needs sslmode=require, verify-ca or verify-full',
      ],
      [
        { DATABASE_URL: `postgres://tool:${DB_PASSWORD}@db.example.com/rampart?sslmode=prefer` },
        'DATABASE_URL names another computer, so it needs sslmode=require, verify-ca or verify-full',
      ],
      [
        { S3_ENDPOINT: 'http://s3.example.com' },
        'S3_ENDPOINT names another computer, so it needs https',
      ],
      [
        { S3_SECRET_ACCESS_KEY: '' },
        'S3_SECRET_ACCESS_KEY must be set with the other S3_ settings',
      ],
    ];
    for (const [overrides, named] of refusals) {
      const result = await cli(FLAGS, settings(overrides));
      expect(result.code, named).toBe(1);
      expect(result.out.at(-2), named).toMatch(/^RESULT: FAILED: /);
      expect(result.out.at(-2), named).toContain(named);
      expect(result.out.at(-1), named).toBe(
        'Nothing was written to Postgres; the source is unchanged.',
      );
      // Not the password, not the host: no part of a setting's value.
      expectNoSecrets([result.all], [DB_PASSWORD, S3_SECRET, 'example.com']);
    }

    // TLS to another computer, https to another bucket, or anything on this one, passes these
    // checks: the run goes on to the source, which this test doesn't have.
    for (const overrides of [
      { DATABASE_URL: `postgres://tool:${DB_PASSWORD}@db.example.com/rampart?sslmode=require` },
      { DATABASE_URL: `postgres://tool:${DB_PASSWORD}@db.example.com/rampart?sslmode=verify-full` },
      { DATABASE_URL: `postgres://tool:${DB_PASSWORD}@localhost:5432/rampart` },
      { DATABASE_URL: `postgres://tool:${DB_PASSWORD}@[::1]:5432/rampart` },
      { S3_ENDPOINT: 'https://s3.example.com' },
      { S3_ENDPOINT: 'http://localhost:9000' },
    ]) {
      const result = await cli(FLAGS, settings(overrides));
      expect(result.out.at(-2), JSON.stringify(overrides)).toBe(
        `RESULT: FAILED: the SQLite file ${SQLITE} does not exist`,
      );
      expectNoSecrets([result.all], [DB_PASSWORD, S3_SECRET]);
    }
  });

  it("a target URL can't point elsewhere", async () => {
    // A URL on this computer needs no TLS, but postgres.js 4.1.1 would take its query's host and
    // port instead, or its database, user, ssl or server options: the target and the "another
    // computer needs TLS" rule would then not be where the tool connects. Each is refused,
    // named, before anything is read or reached; no part of its value is shown.
    const local = `postgres://tool:${DB_PASSWORD}@127.0.0.1:5432/rampart`;
    const refusals: [query: string, named: string][] = [
      ['host=db.example.com', 'the parameter host ('],
      ['host=db.example.com&port=6543', 'the parameters host, port ('],
      ['port=6543', 'the parameter port ('],
      ['database=elsewhere_db', 'the parameter database ('],
      ['user=elsewhere_user', 'the parameter user ('],
      ['ssl=true', 'the parameter ssl ('],
      ['options=-c%20search_path%3Delsewhere_schema', 'the parameter options ('],
      ['sslmode=require&elsewhere_setting=1', 'the parameter elsewhere_setting ('],
    ];
    for (const [query, named] of refusals) {
      const result = await cli(FLAGS, settings({ DATABASE_URL: `${local}?${query}` }));
      expect(result.code, query).toBe(1);
      expect(result.out.at(-2), query).toBe(
        `RESULT: FAILED: Invalid configuration: DATABASE_URL must not carry ${named}only sslmode, channel_binding and application_name)`,
      );
      expect(result.out.at(-1), query).toBe(
        'Nothing was written to Postgres; the source is unchanged.',
      );
      expectNoSecrets(
        [result.all],
        [DB_PASSWORD, S3_SECRET, 'example.com', 'elsewhere_db', 'elsewhere_user'],
      );
      for (const value of ['6543', 'elsewhere_schema']) {
        expect(result.all, query).not.toContain(value);
      }
    }
    // An IPv6 loopback with its brackets is this computer; one host with TLS anywhere goes on.
    for (const url of [
      `postgres://tool:${DB_PASSWORD}@[::1]/rampart`,
      `postgres://tool:${DB_PASSWORD}@db.example.com/rampart?sslmode=require&channel_binding=require`,
    ]) {
      const result = await cli(FLAGS, settings({ DATABASE_URL: url }));
      expect(result.out.at(-2), url).toBe(
        `RESULT: FAILED: the SQLite file ${SQLITE} does not exist`,
      );
    }
  });

  it('the command runs the tool and exits with its code', { timeout: 120_000 }, async () => {
    const help = await spawnCli(['--help'], {});
    expect(help.code).toBe(0);
    expect(help.stdout).toBe(`${USAGE}\n`);

    const relative = await spawnCli(['--sqlite', 'rampart.sqlite', '--files', FILES], settings());
    expect(relative.code).toBe(1);
    expect(relative.stdout).toBe('');
    expect(relative.stderr).toContain('--sqlite needs an absolute path');
    expect(relative.stderr).toContain(USAGE);

    const missing = await spawnCli(FLAGS, settings({ DATABASE_URL: '' }));
    expect(missing.code).toBe(1);
    expect(missing.stdout).toMatch(/^RESULT: FAILED: DATABASE_URL is not set/);

    // The scripts that run it, at the root and in the api.
    const api = JSON.parse(readFileSync(join(apiRoot, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    const root = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    expect(api.scripts['migrate:sqlite-to-postgres']).toBe('tsx db/sqlite-to-postgres/cli.ts');
    expect(root.scripts['migrate:sqlite-to-postgres']).toBe(
      'corepack pnpm --filter @rampart/api migrate:sqlite-to-postgres',
    );
  });
});
