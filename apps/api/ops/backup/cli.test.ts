import { spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ENGINE_COMMANDS,
  engineProgressSchema,
  engineResultLineSchema,
  engineResultSchemas,
  type EngineCommand,
} from '../../src/contract';
import { redactSecrets } from '../../src/security/secret-values';
import { runEngine } from './engine';
import { exportAnswerSchema } from './export';
import {
  confirmSheet,
  formatBackupPassword,
  newBackupLock,
  normalizeBackupPassword,
  readLockFile,
  startSheet,
  writeLockFile,
} from './index';
import { sampleBytes } from './testing/make-sample';
import { suiteTempDir } from '../../src/testing/temp-dir';

const newTempDir = suiteTempDir();

// The engine as the app's runner and Setup's update step run it: `node backup.js <command>
// --data-dir <dir> [--parent-pid <pid>] [args]`, the secret only on stdin. Every run must end
// with one JSON line (exit 0 with `ok: true`, exit 1 with a code and plain words), and nothing
// it prints or logs may hold a Recovery Sheet word, a backup password, a slot key or a database
// password. These runs need no database: they read the format 1 sample, or fail before one.

const API = fileURLToPath(new URL('../../', import.meta.url));
const SAMPLE = fileURLToPath(new URL('./testing/format-1-sample.rampart', import.meta.url));
const RECORD = JSON.parse(
  readFileSync(new URL('./testing/format-1-sample.json', import.meta.url), 'utf8'),
) as { words: string[]; passwordGroups: string[]; fixed: { backupId: string } };
const SAMPLE_PASSWORD = RECORD.passwordGroups.join('');
/** This computer's backup password, made up for the tests. */
const PC_PASSWORD = 'E2CL1PASSWRD0123456789ABCDEFGHJK'; // gitleaks:allow (made up for the tests)
const DB_PASSWORD = 'e2DatabasePasswordNeverPrinted4417'; // gitleaks:allow (made up for the tests)
const MASTER_HEX = 'ab'.repeat(32);

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(label: string): string {
  const dir = newTempDir(`e2-cli-${label}`);
  temps.push(dir);
  return dir;
}

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
  /** Every line the engine printed on stdout. */
  lines: string[];
  /** The last stdout line, parsed. */
  last: unknown;
}

/** The engine's CLI from source, as `node backup.js` runs it, with only `env` set. */
function engine(args: string[], options: { input?: string; env?: Record<string, string> } = {}) {
  const result = spawnSync(process.execPath, ['--import', 'tsx', 'ops/backup/cli.ts', ...args], {
    cwd: API,
    encoding: 'utf8',
    input: options.input ?? '',
    env: {
      PATH: process.env.PATH ?? '',
      SystemRoot: process.env.SystemRoot ?? '',
      TEMP: process.env.TEMP ?? tmpdir(),
      TMP: process.env.TMP ?? tmpdir(),
      ...options.env,
    },
    timeout: 120_000,
  });
  const lines = result.stdout.split('\n').filter((line) => line.trim() !== '');
  let last: unknown;
  try {
    last = JSON.parse(lines.at(-1) ?? 'null');
  } catch {
    last = null;
  }
  const run: Run = {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    lines,
    last,
  };
  return run;
}

/** The answer line, which must be the contract's, its exit code matching. */
function answerOf(run: Run, command: EngineCommand) {
  const line = engineResultLineSchema.parse(run.last);
  expect(line.command).toBe(command);
  expect(run.status, `${run.stdout}${run.stderr}`).toBe(line.ok ? 0 : 1);
  // Every line before the last is a progress line.
  for (const earlier of run.lines.slice(0, -1)) {
    engineProgressSchema.parse(JSON.parse(earlier));
  }
  return line;
}

/** A data folder with this computer's backup password and key, as Setup leaves it. */
function dataFolder(): string {
  const dir = join(tempDir('data'), 'data');
  mkdirSync(join(dir, 'key'), { recursive: true });
  mkdirSync(join(dir, 'config'), { recursive: true });
  writeFileSync(join(dir, 'key', 'backup-password'), PC_PASSWORD);
  writeFileSync(join(dir, 'key', 'rampart-secret.key'), `${MASTER_HEX}\n`);
  return dir;
}

/** Everything the engine printed or logged, for the secret checks. */
function everything(runs: Run[], dataDir: string): string {
  const log = join(dataDir, 'backup', 'engine.log');
  return [
    ...runs.flatMap((run) => [run.stdout, run.stderr]),
    existsSync(log) ? readFileSync(log, 'utf8') : '',
  ].join('\n');
}

describe('the engine CLI', () => {
  it('the engine speaks one JSON line and never a secret', { timeout: 300_000 }, async () => {
    const dataDir = dataFolder();
    const place = tempDir('place');
    copyFileSync(SAMPLE, join(place, 'Rampart-backup-20261203T000000Z.rampart'));
    const runs: Run[] = [];
    const record = (run: Run) => {
      runs.push(run);
      return run;
    };

    // Not a command: nothing to answer for, so no JSON line; exit 1 with the usage.
    const unknown = record(engine(['backup-everything', '--data-dir', dataDir]));
    expect(unknown.status).toBe(1);
    expect(unknown.lines).toEqual([]);
    expect(unknown.stderr).toContain('usage:');

    // A command started the wrong way answers `internal`, for that command.
    for (const args of [['list'], ['run', '--data-dir', dataDir], ['list', '--data-dir', '']]) {
      const wrong = answerOf(record(engine(args)), args[0] as EngineCommand);
      expect(wrong).toMatchObject({ ok: false, code: 'internal' });
    }

    // list --place reads headers only: exit 0 and the contract's result.
    const listed = answerOf(
      record(engine(['list', '--data-dir', dataDir, '--place', place])),
      'list',
    );
    expect(listed.ok).toBe(true);
    expect(engineResultSchemas.list.parse(listed.ok ? listed.result : null).backups).toMatchObject([
      { backupId: RECORD.fixed.backupId, opensHere: false, damaged: false },
    ]);

    // stage-restore: wrong words are unlock_failed; the right ones print `unlocked` first.
    const file = join(place, 'Rampart-backup-20261203T000000Z.rampart');
    const wrongWords = [...RECORD.words.slice(0, 5), 'abacus'];
    const refused = record(
      engine(['stage-restore', '--data-dir', dataDir, '--file', file], {
        input: JSON.stringify({ method: 'sheet', words: wrongWords }),
      }),
    );
    expect(answerOf(refused, 'stage-restore')).toMatchObject({ ok: false, code: 'unlock_failed' });
    expect(refused.lines).toHaveLength(1);

    const staged = record(
      engine(['stage-restore', '--data-dir', dataDir, '--file', file], {
        input: `${JSON.stringify({ method: 'sheet', words: RECORD.words })}\n`,
      }),
    );
    const stagedAnswer = answerOf(staged, 'stage-restore');
    expect(stagedAnswer.ok, staged.stdout + staged.stderr).toBe(true);
    expect(staged.lines[0]).toBe('{"phase":"unlocked"}');
    expect(
      engineResultSchemas['stage-restore'].parse(stagedAnswer.ok ? stagedAnswer.result : null),
    ).toMatchObject({ backupId: RECORD.fixed.backupId, rampartVersion: '1.0.0' });
    const adopted = await readLockFile(
      join(dataDir, 'restore', 'staged', 'key', 'backup-lock.json'),
    );

    const byPassword = record(
      engine(['stage-restore', '--data-dir', dataDir, '--file', file], {
        input: JSON.stringify({
          method: 'password',
          password: formatBackupPassword(SAMPLE_PASSWORD),
        }),
      }),
    );
    expect(answerOf(byPassword, 'stage-restore').ok).toBe(true);

    // No secret on stdin, or one that isn't the contract's, is `internal`.
    for (const input of ['', 'not json', '{"method":"sheet","words":["one"]}']) {
      const bad = record(
        engine(['stage-restore', '--data-dir', dataDir, '--file', file], { input }),
      );
      expect(answerOf(bad, 'stage-restore')).toMatchObject({ ok: false, code: 'internal' });
    }

    // A run that can't reach its database says so, and never prints its password.
    const lock = await newBackupLock(
      { installId: randomUUID(), password: PC_PASSWORD },
      { N: 2 ** 14 },
    );
    const started = await startSheet(lock, Buffer.from(MASTER_HEX, 'hex'), RECORD.words, {
      cost: { N: 2 ** 14 },
    });
    const [a, b] = started.confirm;
    const confirmed = confirmSheet(started.lock, Buffer.from(MASTER_HEX, 'hex'), started.sheetId, {
      [String(a)]: RECORD.words[a - 1] ?? '',
      [String(b)]: RECORD.words[b - 1] ?? '',
    });
    if (!confirmed.ok) throw new Error('could not confirm the test sheet');
    await writeLockFile(join(dataDir, 'key', 'backup-lock.json'), confirmed.lock);
    const down = record(
      engine(['run', '--data-dir', dataDir, '--reason', 'manual'], {
        env: {
          RAMPART_BACKUP_DATABASE_URL: `postgres://rampart_backup:${DB_PASSWORD}@127.0.0.1:3259/rampart`,
        },
      }),
    );
    expect(answerOf(down, 'run')).toMatchObject({ ok: false, code: 'database_unreachable' });
    expect(down.stderr).toMatch(/^Details: /m);

    // A parent already gone stops the command before it starts.
    const gone = spawnSync(process.execPath, ['-e', ''], { timeout: 30_000 }).pid;
    const orphan = record(
      engine(['list', '--data-dir', dataDir, '--place', place, '--parent-pid', String(gone)]),
    );
    expect(answerOf(orphan, 'list')).toMatchObject({ ok: false, code: 'internal' });

    // Every command answers in this shape, and the log keeps each one's outcome.
    expect(ENGINE_COMMANDS).toContain('stage-restore');
    const log = readFileSync(join(dataDir, 'backup', 'engine.log'), 'utf8');
    expect(log).toMatch(/ stage-restore unlock_failed\n/);
    expect(log).toMatch(/ run database_unreachable\n/);
    expect(log).toMatch(/^Details: /m);

    // No output, and no log line, holds a secret.
    const said = everything(runs, dataDir);
    const secrets = [
      ...RECORD.words,
      ...wrongWords.slice(5),
      SAMPLE_PASSWORD,
      ...RECORD.passwordGroups,
      PC_PASSWORD,
      DB_PASSWORD,
      MASTER_HEX,
      adopted?.sheet?.kek ?? 'no adopted sheet',
      adopted?.password.kek ?? 'no adopted password',
      confirmed.lock.password.kek,
      confirmed.lock.sheet?.kek ?? 'no sheet',
    ];
    for (const secret of secrets) {
      expect(said.toLowerCase().includes(secret.toLowerCase()), secret).toBe(false);
    }
    expect(readdirSync(join(dataDir, 'restore'))).toEqual(['staged']);
  });

  it('export runs without a data folder', { timeout: 300_000 }, () => {
    // `export` reads the install's own settings (DATABASE_URL, the file store, the key) from the
    // window it runs in, as a local or hosted Rampart does: it takes --out and --pg-bin, and no
    // --data-dir. Its last line is its own answer, for the command `export`.
    const out = tempDir('out');
    const keyDir = tempDir('key');
    const keyPath = join(keyDir, 'rampart-secret.key');
    const keyHex = randomBytes(32).toString('hex');
    writeFileSync(keyPath, `${keyHex}\n`);
    const settings = {
      SECRET_KEY_PATH: keyPath,
      STORAGE_PATH: join(keyDir, 'files'),
      DATABASE_URL: `postgres://rampart:${DB_PASSWORD}@127.0.0.1:3259/rampart`,
    };
    const runs: Run[] = [];
    const exported = (args: string[], env: Record<string, string> = settings) => {
      const run = engine(['export', ...args], { env });
      runs.push(run);
      const answer = exportAnswerSchema.parse(run.last);
      expect(answer.command).toBe('export');
      expect(run.status, `${run.stdout}${run.stderr}`).toBe(answer.ok ? 0 : 1);
      for (const earlier of run.lines.slice(0, -1)) {
        engineProgressSchema.parse(JSON.parse(earlier));
      }
      return { run, answer };
    };

    // With its flags and no data folder it gets as far as the data, which isn't there.
    const down = exported(['--out', out]);
    expect(down.answer).toMatchObject({ ok: false, code: 'database_unreachable' });
    expect(down.run.stderr).toMatch(/^Details: /m);
    const withBin = exported(['--out', out, '--pg-bin', tempDir('bin')]);
    expect(withBin.answer).toMatchObject({ ok: false, code: 'database_unreachable' });

    // Started the wrong way: each is `internal`, saying what was wrong.
    const wrong: [string[], string][] = [
      [['--out', out, '--data-dir', tempDir('data')], 'export takes no --data-dir'],
      [[], '--out must be an absolute folder'],
      [['--out', 'backups'], '--out must be an absolute folder'],
      [['--out', out, '--pg-bin', 'bin'], '--pg-bin must be an absolute folder'],
      [['--out', out, 'extra'], 'export takes no'],
    ];
    for (const [args, problem] of wrong) {
      const refused = exported(args);
      expect(refused.answer, args.join(' ')).toMatchObject({ ok: false, code: 'internal' });
      expect(refused.run.stderr, args.join(' ')).toContain(problem);
    }

    // Without the install's settings in the window, it says so.
    const unset = exported(['--out', out], {});
    expect(unset.answer).toMatchObject({ ok: false, code: 'internal' });
    expect(unset.run.stderr).toContain('DATABASE_URL is not set');

    // It wrote nothing anywhere: no backup, no log, and nothing beside the key.
    expect(readdirSync(out)).toEqual([]);
    expect(readdirSync(keyDir)).toEqual(['rampart-secret.key']);
    const said = runs.flatMap((run) => [run.stdout, run.stderr]).join('\n');
    expect(said).not.toContain(DB_PASSWORD);
    expect(said.toLowerCase()).not.toContain(keyHex);
  });

  it('engine.log holds no password, key or word', { timeout: 300_000 }, async () => {
    const dataDir = dataFolder();
    const place = tempDir('place');
    const file = join(place, 'Rampart-backup-20261203T000000Z.rampart');
    copyFileSync(SAMPLE, file);
    // Setup's files: install.json and the backup role's password, which `run` signs in with.
    writeFileSync(
      join(dataDir, 'config', 'install.json'),
      JSON.stringify({ schema: 1, dataDir, version: '1.0.0', ports: { postgres: 3249 } }),
    );
    writeFileSync(join(dataDir, 'key', 'backup-database-password'), `${DB_PASSWORD}\r\n`);
    const lock = await newBackupLock(
      { installId: randomUUID(), password: PC_PASSWORD },
      { N: 2 ** 14 },
    );
    const started = await startSheet(lock, Buffer.from(MASTER_HEX, 'hex'), RECORD.words, {
      cost: { N: 2 ** 14 },
    });
    const [a, b] = started.confirm;
    const confirmed = confirmSheet(started.lock, Buffer.from(MASTER_HEX, 'hex'), started.sheetId, {
      [String(a)]: RECORD.words[a - 1] ?? '',
      [String(b)]: RECORD.words[b - 1] ?? '',
    });
    if (!confirmed.ok) throw new Error('could not confirm the test sheet');
    await writeLockFile(join(dataDir, 'key', 'backup-lock.json'), confirmed.lock);
    const runs: Run[] = [];

    // A run: it reads the database password and the key, and can't reach the database.
    const ran = engine(['run', '--data-dir', dataDir, '--reason', 'daily']);
    runs.push(ran);
    expect(answerOf(ran, 'run')).toMatchObject({ ok: false, code: 'database_unreachable' });
    // A line naming the master key: here the backup role is named by the key itself, so the line
    // saying who the run signed in as names it, in the other case from the file's. The engine
    // remembered the key as it read it, so the line holds [Redacted] instead.
    const keyFile = join(dataDir, 'key', 'rampart-secret.key');
    for (const [inFile, inName] of [
      [MASTER_HEX, MASTER_HEX.toUpperCase()],
      [MASTER_HEX.toUpperCase(), MASTER_HEX],
    ] as const) {
      writeFileSync(keyFile, `${inFile}\n`);
      const keyNamed = engine(['run', '--data-dir', dataDir, '--reason', 'daily'], {
        env: { RAMPART_BACKUP_DATABASE_URL: `postgres://${inName}@127.0.0.1:3249/rampart` },
      });
      runs.push(keyNamed);
      expect(answerOf(keyNamed, 'run')).toMatchObject({ ok: false, code: 'database_unreachable' });
      expect(keyNamed.stderr).toContain('Details: signing in as [Redacted] on 127.0.0.1:3249');
    }
    writeFileSync(keyFile, `${MASTER_HEX}\n`);

    // Failed unlocks: wrong words, and a wrong password typed grouped, in small letters.
    const wrongWords = [...RECORD.words.slice(0, 5), 'abacus'];
    const byWords = engine(['stage-restore', '--data-dir', dataDir, '--file', file], {
      input: JSON.stringify({ method: 'sheet', words: wrongWords }),
    });
    runs.push(byWords);
    expect(answerOf(byWords, 'stage-restore')).toMatchObject({ ok: false, code: 'unlock_failed' });
    const typed = formatBackupPassword(PC_PASSWORD).toLowerCase();
    const byPassword = engine(['stage-restore', '--data-dir', dataDir, '--file', file], {
      input: JSON.stringify({ method: 'password', password: typed }),
    });
    runs.push(byPassword);
    expect(answerOf(byPassword, 'stage-restore')).toMatchObject({
      ok: false,
      code: 'unlock_failed',
    });
    // A detail names what it was given as it was given: a path holding the typed password in
    // another form (as the engine reads it: ungrouped, in capitals, L read as 1) is redacted.
    const normalized = normalizeBackupPassword(typed) ?? 'not a password';
    expect(normalized).toHaveLength(32);
    const named = join(place, `${normalized}.rampart`);
    const byPath = engine(['stage-restore', '--data-dir', dataDir, '--file', named], {
      input: JSON.stringify({ method: 'password', password: typed }),
    });
    runs.push(byPath);
    expect(answerOf(byPath, 'stage-restore')).toMatchObject({ ok: false, code: 'not_found' });

    const log = readFileSync(join(dataDir, 'backup', 'engine.log'), 'utf8');
    expect(log.match(/ run database_unreachable\n/g)).toHaveLength(3);
    expect(log).toContain('Details: signing in as [Redacted] on 127.0.0.1:3249');
    expect(log.match(/ stage-restore unlock_failed\n/g)).toHaveLength(2);
    expect(log).toContain(`Details: ${join(place, '[Redacted]')}.rampart is not a file`);
    const said = everything(runs, dataDir);
    const secrets = [
      DB_PASSWORD,
      PC_PASSWORD,
      normalized,
      formatBackupPassword(normalized),
      typed,
      MASTER_HEX,
      ...RECORD.words,
      'abacus',
      confirmed.lock.password.kek,
      confirmed.lock.sheet?.kek ?? 'no sheet',
    ];
    for (const secret of secrets) {
      expect(said.toLowerCase().includes(secret.toLowerCase()), secret).toBe(false);
    }
  });

  it("stage-restore hides the backup's own key from every later line", async () => {
    // The sample's key entry, as make-sample.ts made it: once staging reads it, the log guard
    // replaces it in any line, in either case. Before, nothing in this process knew it.
    const keyHex = sampleBytes('key')(32).toString('hex');
    expect(redactSecrets(`key ${keyHex}`)).toBe(`key ${keyHex}`);
    const dataDir = dataFolder();
    const place = tempDir('place');
    const file = join(place, 'Rampart-backup-20261203T000000Z.rampart');
    copyFileSync(SAMPLE, file);
    const staged = await runEngine(
      { command: 'stage-restore', file, secret: { method: 'sheet', words: RECORD.words } },
      { dataDir, env: {}, keyCost: { N: 2 ** 14 } },
    );
    expect(staged.ok, JSON.stringify(staged)).toBe(true);
    expect(redactSecrets(`key ${keyHex}`)).toBe('key [Redacted]');
    expect(redactSecrets(keyHex.toUpperCase())).toBe('[Redacted]');
  });
});
