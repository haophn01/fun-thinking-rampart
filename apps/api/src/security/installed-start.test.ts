import {
  closeSync,
  linkSync,
  mkdirSync,
  openSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { FileStore } from '../../storage';
import { loadConfig, type Config } from '../config';
import type { PgHandle } from '../db';
import { RESTORE_TASK_NAME, type RestoreTaskStart } from '../ops/runners';
import { SecretKeyFileError } from './secret-key';
import { lockKeyFile } from './key-acl';
import {
  INSTALLED_START_RULE_IDS,
  InstalledStartError,
  RESTORE_UNFINISHED,
  checkUnfinishedRestore,
  databasePasswordPath,
  installFilePath,
  restoreJournalPath,
  sameFolder,
  startInstalled,
  startMode,
  type InstalledStartSteps,
  type StartClock,
} from './installed-start';
import { suiteTempDir } from '../testing/temp-dir';

const newTempDir = suiteTempDir();

// The installed start's runtime checks, with every probe swapped for a recorder: each step is
// seen in order, and a failure stops the start before anything later is touched.

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = newTempDir('installed-start');
  dirs.push(dir);
  return dir;
}

/** What the installer's service sets: the app role, with no password. */
const APP_URL = 'postgres://rampart_app@127.0.0.1:5999/rampart';
// nosemgrep: generic.secrets.security.detected-generic-secret.detected-generic-secret — a made-up test value, not a secret
const FILE_PASSWORD = 'installedStartFilePw77QxZ0aB9cD8eF7gH6jK5'; // gitleaks:allow
/** APP_URL with the password file's password, as the pool must get it. */
const APP_URL_WITH_PASSWORD = `postgres://rampart_app:${FILE_PASSWORD}@127.0.0.1:5999/rampart`;

function installedConfig(dataDir: string): Config {
  return loadConfig({
    INSTALLED: 'true',
    RAMPART_DATA_DIR: dataDir,
    SERVE_WEB: 'true',
    DATABASE_URL: APP_URL,
  });
}

/** What every refusal ends with: what a shop does about it. */
const ADVICE = "restart the computer; if that doesn't fix it, run Setup again and choose Repair";

const STEPS = [
  'readInstallFile',
  'readRestoreJournal',
  'loadSecretKey',
  'checkKeyFileLocked',
  'openFileStore',
  'checkPasswordFileLocked',
  'readPasswordFile',
  'openPool',
  'checkAppRole',
  'readSchemaLevel',
] as const;
type Step = (typeof STEPS)[number];

const KEY = Buffer.alloc(32, 7);
KEY[0] = 1;
const STORE: FileStore = {
  put: () => Promise.reject(new Error('not in this test')),
  get: () => Promise.reject(new Error('not in this test')),
};

/** What `readFileSync` throws for a file that isn't there. */
function notFound(path: string): Error {
  return Object.assign(new Error(`ENOENT: no such file or directory, open '${path}'`), {
    code: 'ENOENT',
  });
}

/** A restore journal as J1's restore task writes one, at `step`. */
function journal(step: string, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    schema: 1,
    backupId: '6f1c1e2a-3b4c-4d5e-8f60-718293a4b5c6',
    startedAt: '2026-12-05T10:00:00.000Z',
    at: '2026-12-05T10:01:00.000Z',
    step,
    added: ['ab'.repeat(32)],
    keys: [{ name: 'rampart-secret.key', kept: true }],
    ...extra,
  });
}

/** Every journal step but the last, `starting`, in the order the restore task writes them. */
const UNFINISHED_STEPS = [
  'stopping',
  'renaming',
  'creating',
  'restoring',
  'files',
  'keys',
  'rolling-back',
] as const;

/** Steps that each record their call and answer as a healthy install does. */
function recorder(config: Config) {
  const calls: Step[] = [];
  /** Each start of the restore task, and what it answers (started, by default). */
  const tasks: string[] = [];
  let taskAnswer: () => Promise<RestoreTaskStart> = () => Promise.resolve({ ok: true });
  /** The paths the journal reader was asked for. */
  const journalReads: string[] = [];
  /** Every warning line, its fields and its message, as JSON. */
  const warned: string[] = [];
  const closed: string[] = [];
  /** The URLs the pool was opened on. */
  const opened: string[] = [];
  const logged: string[] = [];
  /** Every info line, its fields and its message, as JSON. */
  const lines: string[] = [];
  const handle = {
    sql: {},
    db: {},
    close: () => {
      closed.push('pool');
      return Promise.resolve();
    },
  } as unknown as PgHandle;
  const healthy: InstalledStartSteps = {
    readInstallFile: () => {
      calls.push('readInstallFile');
      return JSON.stringify({ schema: 1, dataDir: config.dataDir });
    },
    readRestoreJournal: (path) => {
      calls.push('readRestoreJournal');
      journalReads.push(path);
      throw notFound(path);
    },
    startRestoreTask: () => {
      tasks.push('start');
      return taskAnswer();
    },
    loadSecretKey: () => {
      calls.push('loadSecretKey');
      return KEY;
    },
    checkKeyFileLocked: () => {
      calls.push('checkKeyFileLocked');
      return { ok: true };
    },
    openFileStore: () => {
      calls.push('openFileStore');
      return Promise.resolve(STORE);
    },
    checkPasswordFileLocked: () => {
      calls.push('checkPasswordFileLocked');
      return { ok: true };
    },
    readPasswordFile: () => {
      calls.push('readPasswordFile');
      return `${FILE_PASSWORD}\n`;
    },
    openPool: (url) => {
      calls.push('openPool');
      opened.push(url);
      return Promise.resolve(handle);
    },
    checkAppRole: () => {
      calls.push('checkAppRole');
      return Promise.resolve([]);
    },
    readSchemaLevel: () => {
      calls.push('readSchemaLevel');
      return Promise.resolve({ state: 'current' as const, applied: 9, expected: 9 });
    },
  };
  const log = {
    info: (fields: Record<string, unknown>, message: string) => {
      logged.push(message);
      lines.push(JSON.stringify({ ...fields, msg: message }));
    },
    warn: (fields: Record<string, unknown>, message: string) => {
      warned.push(JSON.stringify({ ...fields, msg: message }));
    },
  };
  /** The journal reader, answering `text` (or throwing it, when it is an error) as the file. */
  const journalSays = (text: string | Error): Pick<InstalledStartSteps, 'readRestoreJournal'> => ({
    readRestoreJournal: (path) => {
      calls.push('readRestoreJournal');
      journalReads.push(path);
      if (text instanceof Error) throw text;
      return text;
    },
  });
  const taskAnswers = (answer: () => Promise<RestoreTaskStart>) => {
    taskAnswer = answer;
  };
  return {
    calls,
    closed,
    opened,
    logged,
    lines,
    warned,
    tasks,
    journalReads,
    handle,
    healthy,
    log,
    journalSays,
    taskAnswers,
  };
}

/** What the restore task answers when Windows won't start it. */
const TASK_FAILED: RestoreTaskStart = {
  ok: false,
  code: 'restore_task_failed',
  message: 'Rampart couldn’t start the restore. Nothing was changed.',
};

/** A clock that only moves when the start sleeps on it, and records each sleep. */
function fakeClock(): StartClock & { sleeps: number[] } {
  let now = 1_000_000;
  const sleeps: number[] = [];
  return {
    sleeps,
    now: () => now,
    sleep: (ms) => {
      sleeps.push(ms);
      now += ms;
      return Promise.resolve();
    },
  };
}

/** A connection error as postgres.js or Node gives one, wrapped as drizzle wraps it. */
function connectionError(code: string): Error {
  const cause = Object.assign(new Error(`connect ${code} 127.0.0.1:5999`), { code });
  return Object.assign(new Error('Failed query: select 1'), {
    name: 'DrizzleQueryError',
    cause,
  });
}

/** What `startInstalled` rejected with; fails the test when it resolved. */
async function refusal(run: Promise<unknown>): Promise<Error> {
  try {
    await run;
  } catch (error) {
    if (error instanceof Error) return error;
    throw error;
  }
  return expect.unreachable('expected the installed start to refuse');
}

/** `error` as a rule's refusal; fails the test when it is any other error. */
function refused(error: Error): InstalledStartError {
  if (error instanceof InstalledStartError) return error;
  return expect.unreachable(`expected an InstalledStartError, got ${error.name}: ${error.message}`);
}

/** `steps` without the install.json reader, so the real one reads the file. */
function withoutReader(steps: InstalledStartSteps): Partial<InstalledStartSteps> {
  const rest: Partial<InstalledStartSteps> = { ...steps };
  delete rest.readInstallFile;
  return rest;
}

describe('the installed start', () => {
  it('the installed checks run in order and stop at the first', async () => {
    const config = installedConfig(tempDir());

    // Healthy: every step once, in the contract's order, and what the server needs back.
    const ok = recorder(config);
    const started = await startInstalled(config, ok.log, {
      migrationsFolder: 'migrations',
      steps: ok.healthy,
    });
    expect(ok.calls).toEqual([...STEPS]);
    expect(started.secretKey).toBe(KEY);
    expect(started.store).toBe(STORE);
    expect(started.handle).toBe(ok.handle);
    expect(ok.closed).toEqual([]);
    expect(ok.logged).toContain('file store opened');
    // The pool signs in with the password file's password, its newline dropped.
    expect(ok.opened).toEqual([APP_URL_WITH_PASSWORD]);
    // With no journal the restore task is left alone, and nothing is said about it.
    expect(ok.journalReads).toEqual([restoreJournalPath(config.dataDir ?? '')]);
    expect(ok.tasks).toEqual([]);
    expect(ok.warned).toEqual([]);

    // The same with the real reader, on a data folder with no journal folder at all (an install
    // not repaired since this version), with the folder but no journal in it, and with a file
    // where the folder goes (no journal can be written there).
    for (const label of ['no journal folder', 'an empty journal folder', 'a file for the folder']) {
      const dataDir = tempDir();
      const real = installedConfig(dataDir);
      if (label === 'an empty journal folder') mkdirSync(join(dataDir, 'restore-journal'));
      if (label === 'a file for the folder') writeFileSync(join(dataDir, 'restore-journal'), 'x');
      const run = recorder(real);
      const rest: Partial<InstalledStartSteps> = { ...run.healthy };
      delete rest.readRestoreJournal;
      await startInstalled(real, run.log, { migrationsFolder: 'migrations', steps: rest });
      expect(run.calls, label).toEqual(STEPS.filter((step) => step !== 'readRestoreJournal'));
      expect(run.tasks, label).toEqual([]);
    }

    // POSIX says ENOTDIR for a file where the journal folder goes: no journal there either.
    const notDir = recorder(config);
    await startInstalled(config, notDir.log, {
      migrationsFolder: 'migrations',
      steps: {
        ...notDir.healthy,
        ...notDir.journalSays(Object.assign(new Error('ENOTDIR: journal'), { code: 'ENOTDIR' })),
      },
    });
    expect(notDir.calls).toEqual([...STEPS]);
    expect(notDir.tasks).toEqual([]);

    // Each step failing in turn: the start rejects with that step's failure, and no later step
    // runs. The pool, once open, is closed again.
    const boom = (step: Step) => new Error(`${step} failed`);
    const failures: Record<Step, { breaks: Partial<InstalledStartSteps>; rule: string }> = {
      readInstallFile: {
        breaks: { readInstallFile: () => JSON.stringify({ schema: 2, dataDir: config.dataDir }) },
        rule: 'installed-data-dir',
      },
      readRestoreJournal: {
        breaks: { readRestoreJournal: () => journal('files') },
        rule: 'installed-restore-unfinished',
      },
      loadSecretKey: {
        breaks: {
          loadSecretKey: () => {
            throw new SecretKeyFileError(config.secretKeyPath, 'holds one byte repeated 32 times');
          },
        },
        rule: 'installed-key-unreadable',
      },
      checkKeyFileLocked: {
        breaks: {
          checkKeyFileLocked: () => ({
            ok: false,
            problems: ['gives access to S-1-5-32-545, which is not this account or Administrators'],
          }),
        },
        rule: 'installed-key-not-locked',
      },
      openFileStore: {
        breaks: { openFileStore: () => Promise.reject(boom('openFileStore')) },
        rule: 'installed-file-store',
      },
      checkPasswordFileLocked: {
        breaks: {
          checkPasswordFileLocked: () => ({
            ok: false,
            problems: ['inherits entries from its folder'],
          }),
        },
        rule: 'installed-database-password',
      },
      readPasswordFile: {
        breaks: { readPasswordFile: () => 'too short' },
        rule: 'installed-database-password',
      },
      openPool: {
        breaks: { openPool: () => Promise.reject(connectionError('3D000')) },
        rule: 'installed-database-unreachable',
      },
      checkAppRole: {
        breaks: { checkAppRole: () => Promise.resolve(['rampart_owner is a superuser']) },
        rule: 'installed-limited-role',
      },
      readSchemaLevel: {
        breaks: {
          readSchemaLevel: () => Promise.resolve({ state: 'behind', applied: 8, expected: 9 }),
        },
        rule: 'installed-schema-not-current',
      },
    };
    // Every step breaks a rule of its own, and the rules come in the contract's order.
    const rulesInOrder = [...new Set(STEPS.map((step) => failures[step].rule))];
    expect(rulesInOrder).toEqual([...INSTALLED_START_RULE_IDS]);
    for (const [at, step] of STEPS.entries()) {
      const run = recorder(config);
      const { breaks, rule } = failures[step];
      // The broken step still records its call, so the prefix includes it.
      const wrapped = Object.fromEntries(
        Object.entries(breaks).map(([name, fn]) => [
          name,
          (...args: unknown[]) => {
            run.calls.push(name as Step);
            return (fn as (...a: unknown[]) => unknown)(...args);
          },
        ]),
      ) as Partial<InstalledStartSteps>;
      const error = await refusal(
        startInstalled(config, run.log, {
          migrationsFolder: 'migrations',
          steps: { ...run.healthy, ...wrapped },
        }),
      );
      expect(run.calls, step).toEqual(STEPS.slice(0, at + 1));
      expect(error, step).toBeInstanceOf(InstalledStartError);
      expect(refused(error).rule, step).toBe(rule);
      expect(error.message.startsWith(`${rule}: `), step).toBe(true);
      // What to do comes last: the restore task's own promise, or the shop's advice.
      expect(
        error.message.endsWith(step === 'readRestoreJournal' ? RESTORE_UNFINISHED : ADVICE),
        step,
      ).toBe(true);
      // Only a journal starts the restore task.
      expect(run.tasks, step).toEqual(step === 'readRestoreJournal' ? ['start'] : []);
      // The pool is closed exactly when it was opened before the failure.
      expect(run.closed, step).toEqual(at > STEPS.indexOf('openPool') ? ['pool'] : []);
      // `file store opened` only once the store is open.
      expect(run.logged.includes('file store opened'), step).toBe(
        at > STEPS.indexOf('openFileStore'),
      );
    }
  });

  it('a check that throws closes the pool and passes the error on', async () => {
    const config = installedConfig(tempDir());
    for (const step of ['checkAppRole', 'readSchemaLevel'] as const) {
      const run = recorder(config);
      const error = await refusal(
        startInstalled(config, run.log, {
          migrationsFolder: 'migrations',
          steps: { ...run.healthy, [step]: () => Promise.reject(new Error('connection lost')) },
        }),
      );
      expect(error.message, step).toBe('connection lost');
      expect(run.closed, step).toEqual(['pool']);
    }
  });

  it('the key and the file store fail with their own rule ids', async () => {
    const config = installedConfig(tempDir());
    // A key file that can't be read or isn't a key, a key that can't be made, and any other
    // failure of the key step: installed-key-unreadable, naming the file but nothing in it.
    const keyFailures: [string, () => Buffer, string][] = [
      [
        'not a key',
        () => {
          throw new SecretKeyFileError(
            config.secretKeyPath,
            'must hold exactly 64 hex characters and one optional newline',
          );
        },
        '64 hex characters',
      ],
      [
        'a folder it cannot write',
        () => {
          throw Object.assign(new Error('EPERM: operation not permitted, open x'), {
            code: 'EPERM',
          });
        },
        'EPERM',
      ],
    ];
    for (const [label, loadSecretKey, says] of keyFailures) {
      const run = recorder(config);
      const error = refused(
        await refusal(
          startInstalled(config, run.log, {
            migrationsFolder: 'migrations',
            steps: { ...run.healthy, loadSecretKey },
          }),
        ),
      );
      expect(error.rule, label).toBe('installed-key-unreadable');
      expect(error.message, label).toContain(config.secretKeyPath);
      expect(error.message, label).toContain(says);
      expect(error.message.endsWith(ADVICE), label).toBe(true);
      expect(run.calls, label).toEqual(['readInstallFile', 'readRestoreJournal']);
    }

    // A key check that can't run (icacls needs a writable TEMP) is a key not shown locked.
    const unchecked = recorder(config);
    const notChecked = refused(
      await refusal(
        startInstalled(config, unchecked.log, {
          migrationsFolder: 'migrations',
          steps: {
            ...unchecked.healthy,
            checkKeyFileLocked: () => {
              throw Object.assign(new Error('EPERM: mkdtemp'), { code: 'EPERM' });
            },
          },
        }),
      ),
    );
    expect(notChecked.rule).toBe('installed-key-not-locked');
    expect(notChecked.message).toContain("can't be checked (EPERM)");
    expect(notChecked.message.endsWith(ADVICE)).toBe(true);

    // A folder store that won't open: installed-file-store, naming the folder.
    const store = recorder(config);
    const noStore = refused(
      await refusal(
        startInstalled(config, store.log, {
          migrationsFolder: 'migrations',
          steps: {
            ...store.healthy,
            openFileStore: () =>
              Promise.reject(Object.assign(new Error('EACCES: files'), { code: 'EACCES' })),
          },
        }),
      ),
    );
    expect(noStore.rule).toBe('installed-file-store');
    expect(noStore.message).toContain(config.storagePath);
    expect(noStore.message).toContain('EACCES');
    expect(noStore.message.endsWith(ADVICE)).toBe(true);
    expect(store.logged).not.toContain('file store opened');
    expect(store.calls).not.toContain('openPool');
  });

  it('installed-database-password refuses a missing or unlocked password file', async () => {
    /** Made as Setup makes it: an empty file, locked, then written. */
    const locked = (text: string) => (path: string) => {
      closeSync(openSync(path, 'wx'));
      lockKeyFile(path);
      writeFileSync(path, text);
    };
    const letters = (count: number) => 'aB3'.repeat(50).slice(0, count);
    const refusals: [string, ((path: string) => void) | null, string][] = [
      ['missing', null, 'does not exist'],
      [
        'a folder in its place',
        (path) => {
          mkdirSync(path);
        },
        'is not a file',
      ],
      [
        'not locked',
        (path) => {
          writeFileSync(path, FILE_PASSWORD);
        },
        process.platform === 'win32' ? 'inherits entries from its folder' : 'has mode',
      ],
      ['empty', locked(''), 'is empty'],
      ['a newline alone', locked('\n'), 'is empty'],
      ['31 characters', locked(letters(31)), '32 to 128 letters and digits'],
      ['129 characters', locked(letters(129)), '32 to 128 letters and digits'],
      ['a symbol', locked(`${letters(40)}-${letters(4)}`), '32 to 128 letters and digits'],
      ['a space before it', locked(` ${letters(40)}`), '32 to 128 letters and digits'],
      ['two newlines', locked(`${letters(40)}\n\n`), '32 to 128 letters and digits'],
      ['a byte-order mark', locked(`\uFEFF${letters(40)}`), '32 to 128 letters and digits'],
    ];
    for (const [label, write, says] of refusals) {
      const dataDir = tempDir();
      const config = installedConfig(dataDir);
      const path = databasePasswordPath(dataDir);
      mkdirSync(join(dataDir, 'key'), { recursive: true });
      write?.(path);
      const run = recorder(config);
      const rest: Partial<InstalledStartSteps> = { ...run.healthy };
      delete rest.checkPasswordFileLocked;
      delete rest.readPasswordFile;
      const error = refused(
        await refusal(
          startInstalled(config, run.log, { migrationsFolder: 'migrations', steps: rest }),
        ),
      );
      expect(error.rule, label).toBe('installed-database-password');
      expect(error.message, label).toContain(path);
      expect(error.message, label).toContain(says);
      expect(error.message.endsWith(ADVICE), label).toBe(true);
      // What the file holds is never said.
      expect(error.message, label).not.toContain(letters(31));
      expect(error.message, label).not.toContain(FILE_PASSWORD);
      // No pool opens.
      expect(run.calls, label).not.toContain('openPool');
      expect(run.opened, label).toEqual([]);
    }

    // 32 and 128 letters and digits pass, with one newline (LF or CRLF) or none.
    for (const text of [letters(32), letters(128), `${letters(48)}\n`, `${letters(48)}\r\n`]) {
      const dataDir = tempDir();
      const config = installedConfig(dataDir);
      mkdirSync(join(dataDir, 'key'), { recursive: true });
      locked(text)(databasePasswordPath(dataDir));
      const run = recorder(config);
      const rest: Partial<InstalledStartSteps> = { ...run.healthy };
      delete rest.checkPasswordFileLocked;
      delete rest.readPasswordFile;
      await startInstalled(config, run.log, { migrationsFolder: 'migrations', steps: rest });
      const password = text.replace(/\r?\n$/, '');
      expect(run.opened, JSON.stringify(text.length)).toEqual([
        `postgres://rampart_app:${password}@127.0.0.1:5999/rampart`,
      ]);
    }

    // A lock check that can't run refuses too.
    const config = installedConfig(tempDir());
    const run = recorder(config);
    const unchecked = refused(
      await refusal(
        startInstalled(config, run.log, {
          migrationsFolder: 'migrations',
          steps: {
            ...run.healthy,
            checkPasswordFileLocked: () => {
              throw Object.assign(new Error('EPERM: mkdtemp'), { code: 'EPERM' });
            },
          },
        }),
      ),
    );
    expect(unchecked.rule).toBe('installed-database-password');
    expect(unchecked.message).toContain("can't be checked (EPERM)");
    expect(run.opened).toEqual([]);
  });

  it('the installed start waits up to 60 s for its database', async () => {
    const config = installedConfig(tempDir());

    // Refused for 3 s, then up: tried every second, one line said, and the start goes on.
    const late = recorder(config);
    const clock = fakeClock();
    const startedAt = clock.now();
    let tries = 0;
    const started = await startInstalled(config, late.log, {
      migrationsFolder: 'migrations',
      clock,
      steps: {
        ...late.healthy,
        openPool: (url) => {
          tries += 1;
          if (clock.now() - startedAt < 3_000)
            return Promise.reject(connectionError('ECONNREFUSED'));
          return late.healthy.openPool(url);
        },
      },
    });
    expect(started.handle).toBe(late.handle);
    expect(tries).toBe(4);
    expect(clock.sleeps).toEqual([1_000, 1_000, 1_000]);
    expect(late.logged.filter((message) => message === 'waiting for the database')).toHaveLength(1);
    const waiting = late.lines.find((line) => line.includes('waiting for the database')) ?? '';
    expect(waiting).toContain('127.0.0.1:5999');
    expect(waiting).not.toContain(FILE_PASSWORD);
    expect(late.calls.slice(-2)).toEqual(['checkAppRole', 'readSchemaLevel']);

    // Each way a database that is still starting answers is waited for in the same way.
    for (const code of [
      'ECONNREFUSED',
      'ECONNRESET',
      'ETIMEDOUT',
      'CONNECT_TIMEOUT',
      'CONNECTION_CLOSED',
      '57P03',
    ]) {
      const run = recorder(config);
      const each = fakeClock();
      let failed = false;
      await startInstalled(config, run.log, {
        migrationsFolder: 'migrations',
        clock: each,
        steps: {
          ...run.healthy,
          openPool: (url) => {
            if (!failed) {
              failed = true;
              return Promise.reject(connectionError(code));
            }
            return run.healthy.openPool(url);
          },
        },
      });
      expect(each.sleeps, code).toEqual([1_000]);
      expect(
        run.logged.filter((m) => m === 'waiting for the database'),
        code,
      ).toHaveLength(1);
    }

    // Never up: it gives up 60 s after the first try, naming the database's host and port.
    const never = recorder(config);
    const stuck = fakeClock();
    const from = stuck.now();
    let attempts = 0;
    const error = refused(
      await refusal(
        startInstalled(config, never.log, {
          migrationsFolder: 'migrations',
          clock: stuck,
          steps: {
            ...never.healthy,
            openPool: () => {
              attempts += 1;
              return Promise.reject(connectionError('ECONNREFUSED'));
            },
          },
        }),
      ),
    );
    expect(error.rule).toBe('installed-database-unreachable');
    expect(error.message).toContain('127.0.0.1:5999');
    expect(error.message).toContain('60 s');
    expect(error.message).toContain('ECONNREFUSED');
    expect(error.message.endsWith(ADVICE)).toBe(true);
    expect(error.message).not.toContain(FILE_PASSWORD);
    expect(stuck.now() - from).toBe(60_000);
    expect(attempts).toBe(61);
    expect(never.logged.filter((m) => m === 'waiting for the database')).toHaveLength(1);
    expect(never.calls).not.toContain('checkAppRole');

    // Any other answer stops the start at once, naming its code; so does an error with none.
    for (const [label, failure, says] of [
      ['no such database', connectionError('3D000'), '3D000'],
      ['no code', new Error('something else'), 'unknown error'],
    ] as const) {
      const run = recorder(config);
      const once = fakeClock();
      const other = refused(
        await refusal(
          startInstalled(config, run.log, {
            migrationsFolder: 'migrations',
            clock: once,
            steps: { ...run.healthy, openPool: () => Promise.reject(failure) },
          }),
        ),
      );
      expect(other.rule, label).toBe('installed-database-unreachable');
      expect(other.message, label).toContain(says);
      expect(other.message, label).toContain('127.0.0.1:5999');
      expect(once.sleeps, label).toEqual([]);
      expect(run.logged, label).not.toContain('waiting for the database');
    }
  });

  it('a refused password is not retried', async () => {
    const config = installedConfig(tempDir());
    const cases: [string, Error[]][] = [
      ['at once', [connectionError('28P01')]],
      ['after a refused try', [connectionError('ECONNREFUSED'), connectionError('28P01')]],
    ];
    for (const [label, answers] of cases) {
      const run = recorder(config);
      const clock = fakeClock();
      let tries = 0;
      const error = refused(
        await refusal(
          startInstalled(config, run.log, {
            migrationsFolder: 'migrations',
            clock,
            steps: {
              ...run.healthy,
              openPool: () => {
                const answer = answers[Math.min(tries, answers.length - 1)];
                tries += 1;
                return Promise.reject(answer ?? new Error('no answer'));
              },
            },
          }),
        ),
      );
      expect(error.rule, label).toBe('installed-database-password');
      expect(error.message, label).toContain('28P01');
      expect(error.message, label).toContain(databasePasswordPath(config.dataDir ?? ''));
      expect(error.message.endsWith(ADVICE), label).toBe(true);
      expect(error.message, label).not.toContain(FILE_PASSWORD);
      // Tried once more than it was refused, and never again after 28P01.
      expect(tries, label).toBe(answers.length);
      expect(clock.sleeps, label).toEqual(answers.slice(1).map(() => 1_000));
      expect(run.calls, label).not.toContain('checkAppRole');
    }
  });

  it('the password file lives at <dataDir>/key/database-password', () => {
    const dataDir = tempDir();
    expect(databasePasswordPath(dataDir)).toBe(join(dataDir, 'key', 'database-password'));
  });

  it('the rule ids are the contract’s, in order', () => {
    expect(INSTALLED_START_RULE_IDS).toEqual([
      'installed-data-dir',
      'installed-restore-unfinished',
      'installed-key-unreadable',
      'installed-key-not-locked',
      'installed-file-store',
      'installed-database-password',
      'installed-database-unreachable',
      'installed-limited-role',
      'installed-schema-not-current',
    ]);
  });

  it('database ready names the mode', () => {
    expect(startMode({ hosted: false, installed: false })).toBe('local');
    expect(startMode({ hosted: true, installed: false })).toBe('hosted');
    expect(startMode({ hosted: false, installed: true })).toBe('installed');
  });
});

describe('the restore journal', () => {
  /** The start of `config` on `steps` (the real ones for any left out): its refusal, or null. */
  async function startWith(
    config: Config,
    run: ReturnType<typeof recorder>,
    steps: Partial<InstalledStartSteps>,
  ): Promise<InstalledStartError | null> {
    try {
      await startInstalled(config, run.log, { migrationsFolder: 'migrations', steps });
      return null;
    } catch (error) {
      if (error instanceof Error) return refused(error);
      throw error;
    }
  }

  /** Holds: refused by the rule, before any key, file store, password or pool is touched. */
  function expectHeld(
    error: InstalledStartError | null,
    run: ReturnType<typeof recorder>,
    label: string,
  ): InstalledStartError {
    if (error === null) return expect.unreachable(`${label}: expected the start to be held`);
    expect(error.rule, label).toBe('installed-restore-unfinished');
    expect(error.message.startsWith('installed-restore-unfinished: '), label).toBe(true);
    expect(run.calls, label).toEqual(['readInstallFile', 'readRestoreJournal']);
    expect(run.opened, label).toEqual([]);
    expect(run.logged, label).not.toContain('file store opened');
    // The restore task is started once, whatever the journal says.
    expect(run.tasks, label).toEqual(['start']);
    return error;
  }

  it('lives at <dataDir>/restore-journal/journal.json', () => {
    const dataDir = tempDir();
    expect(restoreJournalPath(dataDir)).toBe(join(dataDir, 'restore-journal', 'journal.json'));
  });

  it('an unfinished restore starts the restore task and holds the start', async () => {
    const dataDir = tempDir();
    const config = installedConfig(dataDir);
    for (const step of UNFINISHED_STEPS) {
      const run = recorder(config);
      const error = expectHeld(
        await startWith(config, run, { ...run.healthy, ...run.journalSays(journal(step)) }),
        run,
        step,
      );
      // The contract's sentence, word for word, after the rule.
      expect(error.message, step).toBe(`installed-restore-unfinished: ${RESTORE_UNFINISHED}`);
      expect(run.journalReads, step).toEqual([restoreJournalPath(dataDir)]);
      expect(run.warned, step).toEqual([]);
    }
    expect(RESTORE_UNFINISHED).toBe(
      'a restore was cut short and Rampart is putting your data right; it will start by itself ' +
        "in a few minutes. If it hasn't started in 10 minutes, ask your IT helper",
    );

    // The real reader, on a journal the restore task wrote, holds the start the same way.
    mkdirSync(join(dataDir, 'restore-journal'));
    for (const step of UNFINISHED_STEPS) {
      writeFileSync(restoreJournalPath(dataDir), journal(step));
      const run = recorder(config);
      const rest: Partial<InstalledStartSteps> = { ...run.healthy };
      delete rest.readRestoreJournal;
      const error = await startWith(config, run, rest);
      if (error === null) return expect.unreachable(`${step}: expected the start to be held`);
      expect(error.rule, step).toBe('installed-restore-unfinished');
      expect(run.calls, step).toEqual(['readInstallFile']);
      expect(run.tasks, step).toEqual(['start']);
      expect(run.opened, step).toEqual([]);
    }
  });

  it('a restore at its last step lets Rampart start', async () => {
    const dataDir = tempDir();
    const config = installedConfig(dataDir);
    const run = recorder(config);
    const started = await startInstalled(config, run.log, {
      migrationsFolder: 'migrations',
      steps: { ...run.healthy, ...run.journalSays(journal('starting')) },
    });
    // The task is started once, then every check runs and the start goes on.
    expect(run.tasks).toEqual(['start']);
    expect(run.calls).toEqual([...STEPS]);
    expect(started.handle).toBe(run.handle);
    expect(run.warned).toEqual([]);

    // The same from the real reader; a byte-order mark before the JSON is not part of it.
    mkdirSync(join(dataDir, 'restore-journal'));
    for (const text of [journal('starting'), String.fromCharCode(0xfeff) + journal('starting')]) {
      writeFileSync(restoreJournalPath(dataDir), text);
      const real = recorder(config);
      const rest: Partial<InstalledStartSteps> = { ...real.healthy };
      delete rest.readRestoreJournal;
      await startInstalled(config, real.log, { migrationsFolder: 'migrations', steps: rest });
      expect(real.tasks).toEqual(['start']);
      expect(real.calls).toEqual(STEPS.filter((step) => step !== 'readRestoreJournal'));
    }
  });

  it("a restore task that won't start", async () => {
    const config = installedConfig(tempDir());
    const fails: [string, () => Promise<RestoreTaskStart>][] = [
      ['refused by Windows', () => Promise.resolve(TASK_FAILED)],
      ['a starter that throws', () => Promise.reject(new Error('spawn EACCES'))],
    ];
    for (const [label, answer] of fails) {
      // Before the last step: still held, and the refusal names the task that wouldn't start.
      for (const step of ['stopping', 'keys', 'rolling-back']) {
        const run = recorder(config);
        run.taskAnswers(answer);
        const error = expectHeld(
          await startWith(config, run, { ...run.healthy, ...run.journalSays(journal(step)) }),
          run,
          `${label} at ${step}`,
        );
        expect(error.message, label).toContain(RESTORE_TASK_NAME);
        expect(error.message, label).toContain('cut short');
        expect(error.message, label).not.toContain(RESTORE_UNFINISHED);
        expect(error.message, label).not.toContain('EACCES');
      }

      // At the last step: one warning line naming the task, and the start goes on.
      const run = recorder(config);
      run.taskAnswers(answer);
      const started = await startInstalled(config, run.log, {
        migrationsFolder: 'migrations',
        steps: { ...run.healthy, ...run.journalSays(journal('starting')) },
      });
      expect(started.handle, label).toBe(run.handle);
      expect(run.calls, label).toEqual([...STEPS]);
      expect(run.tasks, label).toEqual(['start']);
      expect(run.warned, label).toHaveLength(1);
      expect(run.warned[0], label).toContain(JSON.stringify(RESTORE_TASK_NAME).slice(1, -1));
    }
  });

  it("a journal Rampart can't read holds the start", async () => {
    const dataDir = tempDir();
    const config = installedConfig(dataDir);
    const errno = (code: string) => Object.assign(new Error(`${code}: journal`), { code });
    const unreadable: [string, string | Error][] = [
      ['garbled', '{ "schema": 1, "step": "star'],
      ['empty', ''],
      ['a newline alone', '\n'],
      ['an array', '[]'],
      ['null', 'null'],
      ['a string', '"starting"'],
      ['schema 2', journal('starting', { schema: 2 })],
      ['schema "1"', journal('starting', { schema: '1' })],
      ['no schema', journal('starting', { schema: undefined })],
      ['no step', journal('starting', { step: undefined })],
      ['an unknown step', journal('finishing')],
      ['a step in capitals', journal('STARTING')],
      ['a step that is not text', journal('starting', { step: 9 })],
      ['access denied', errno('EACCES')],
      ['not permitted', errno('EPERM')],
      ['a folder in its place', errno('EISDIR')],
      ['an error with no code', new Error('something else')],
    ];
    for (const [label, text] of unreadable) {
      const run = recorder(config);
      const error = expectHeld(
        await startWith(config, run, { ...run.healthy, ...run.journalSays(text) }),
        run,
        label,
      );
      expect(error.message, label).toBe(`installed-restore-unfinished: ${RESTORE_UNFINISHED}`);
    }

    // The real reader: a folder at the journal's path, and a journal at its last step with a
    // second name (a hard link), are not one plain file.
    const real: [string, (path: string) => void][] = [
      [
        'a folder in its place',
        (path) => {
          mkdirSync(path, { recursive: true });
        },
      ],
      [
        'a second name',
        (path) => {
          mkdirSync(join(path, '..'), { recursive: true });
          writeFileSync(path, journal('starting'));
          linkSync(path, join(path, '..', 'other-name.json'));
        },
      ],
    ];
    // A link to a journal at its last step, where this account may make one (POSIX, or Windows
    // with Developer Mode): a link is not the journal.
    const linked = tempDir();
    mkdirSync(join(linked, 'restore-journal'));
    writeFileSync(join(linked, 'elsewhere.json'), journal('starting'));
    let canLink = true;
    try {
      symlinkSync(join(linked, 'elsewhere.json'), restoreJournalPath(linked), 'file');
    } catch {
      canLink = false;
    }
    if (canLink) {
      real.push(['a link', () => undefined]);
    }
    for (const [label, make] of real) {
      const here = label === 'a link' ? linked : tempDir();
      const at = installedConfig(here);
      make(restoreJournalPath(here));
      const run = recorder(at);
      const rest: Partial<InstalledStartSteps> = { ...run.healthy };
      delete rest.readRestoreJournal;
      const error = await startWith(at, run, rest);
      if (error === null) return expect.unreachable(`${label}: expected the start to be held`);
      expect(error.rule, label).toBe('installed-restore-unfinished');
      expect(run.calls, label).toEqual(['readInstallFile']);
      expect(run.tasks, label).toEqual(['start']);
      expect(run.opened, label).toEqual([]);
    }
  });

  it('local and hosted starts never read a restore journal', async () => {
    // A data folder holding a journal mid-restore, set on configs that aren't installed.
    const dataDir = tempDir();
    mkdirSync(join(dataDir, 'restore-journal'));
    writeFileSync(restoreJournalPath(dataDir), journal('files'));
    const configs: [string, Config][] = [
      ['local', loadConfig({ RAMPART_DATA_DIR: dataDir, DATABASE_URL: APP_URL })],
      [
        'hosted',
        loadConfig({
          HOSTED: 'true',
          SERVE_WEB: 'true',
          RAMPART_DATA_DIR: dataDir,
          DATABASE_URL: APP_URL,
        }),
      ],
    ];
    for (const [label, config] of configs) {
      expect(config.installed, label).toBe(false);
      expect(config.dataDir, label).not.toBeNull();
      const run = recorder(config);
      let reads = 0;
      await checkUnfinishedRestore(config, run.log, {
        readRestoreJournal: () => {
          reads += 1;
          return journal('files');
        },
        startRestoreTask: run.healthy.startRestoreTask,
      });
      expect(reads, label).toBe(0);
      expect(run.tasks, label).toEqual([]);
    }

    // The same check holds an installed start on that folder.
    const installed = installedConfig(dataDir);
    const run = recorder(installed);
    const error = await refusal(
      checkUnfinishedRestore(installed, run.log, {
        startRestoreTask: run.healthy.startRestoreTask,
      }),
    );
    expect(refused(error).rule).toBe('installed-restore-unfinished');
    expect(run.tasks).toEqual(['start']);
  });
});

describe('install.json', () => {
  /** The real file reader on a new data folder, with everything after it recorded. */
  async function checkFile(write: ((path: string, here: string) => void) | null) {
    const dataDir = tempDir();
    const config = installedConfig(dataDir);
    const path = installFilePath(dataDir);
    if (write !== null) {
      mkdirSync(join(dataDir, 'config'), { recursive: true });
      write(path, config.dataDir ?? '');
    }
    const run = recorder(config);
    const rest = withoutReader(run.healthy);
    try {
      await startInstalled(config, run.log, { migrationsFolder: 'migrations', steps: rest });
      return { error: null, calls: run.calls, dataDir, path };
    } catch (error) {
      return { error: error as Error, calls: run.calls, dataDir, path };
    }
  }

  it('lives at <dataDir>/config/install.json', () => {
    const dataDir = tempDir();
    expect(installFilePath(dataDir)).toBe(join(dataDir, 'config', 'install.json'));
  });

  it('installed-data-dir refuses a file that does not name this folder', async () => {
    /** Writes what `value` makes of this data folder, as JSON. */
    const json = (value: (here: string) => unknown) => (path: string, here: string) => {
      writeFileSync(path, JSON.stringify(value(here)));
    };
    const cases: [string, ((path: string, here: string) => void) | null, string][] = [
      ['missing', null, 'is missing'],
      [
        'a folder in its place',
        (path) => {
          mkdirSync(path);
        },
        "can't be read",
      ],
      [
        'not JSON',
        (path) => {
          writeFileSync(path, '{ schema: 1');
        },
        'is not JSON',
      ],
      ['an array', json(() => [1]), 'is not a JSON object'],
      ['null', json(() => null), 'is not a JSON object'],
      ['schema 2', json((here) => ({ schema: 2, dataDir: here })), 'schema'],
      ['schema "1"', json((here) => ({ schema: '1', dataDir: here })), 'schema'],
      ['no schema', json((here) => ({ dataDir: here })), 'schema'],
      ['no dataDir', json(() => ({ schema: 1 })), 'dataDir'],
      ['a relative dataDir', json(() => ({ schema: 1, dataDir: 'Rampart' })), 'dataDir'],
      [
        'another folder',
        json((here) => ({ schema: 1, dataDir: `${here}-other` })),
        'names another folder',
      ],
    ];
    for (const [label, write, says] of cases) {
      const { error, calls, dataDir, path } = await checkFile(write);
      if (error === null) return expect.unreachable(`${label}: expected installed-data-dir`);
      expect(error, label).toBeInstanceOf(InstalledStartError);
      expect(refused(error).rule, label).toBe('installed-data-dir');
      expect(error.message, label).toContain(says);
      expect(error.message, label).toContain(path);
      expect(error.message, label).toContain('run Setup again and choose Repair');
      // Nothing after the file is touched: no key, no store, no database.
      expect(calls, label).toEqual([]);
      expect(
        readdirSync(dataDir).filter((name) => name !== 'config'),
        label,
      ).toEqual([]);
    }
  });

  it('a file naming this folder passes, however it is written', async () => {
    const dataDir = tempDir();
    const variants: [string, (here: string) => string][] = [
      ['as written', (here) => JSON.stringify({ schema: 1, dataDir: here })],
      ['with other keys', (here) => JSON.stringify({ schema: 1, dataDir: here, port: 443 })],
      ['with a BOM', (here) => `\uFEFF${JSON.stringify({ schema: 1, dataDir: here })}`],
      [
        'with a trailing separator',
        (here) => JSON.stringify({ schema: 1, dataDir: join(here, '/') }),
      ],
      ['through a dot segment', (here) => JSON.stringify({ schema: 1, dataDir: join(here, '.') })],
    ];
    for (const [label, text] of variants) {
      const config = installedConfig(dataDir);
      mkdirSync(join(dataDir, 'config'), { recursive: true });
      writeFileSync(installFilePath(dataDir), text(config.dataDir ?? ''));
      const run = recorder(config);
      const rest = withoutReader(run.healthy);
      await startInstalled(config, run.log, { migrationsFolder: 'migrations', steps: rest });
      expect(run.calls, label).toEqual(STEPS.slice(1));
    }
  });

  it('folders compare by case on Windows only', () => {
    expect(sameFolder('C:\\ProgramData\\Rampart', 'c:\\programdata\\rampart', 'win32')).toBe(true);
    expect(sameFolder('C:\\ProgramData\\Rampart\\', 'C:/ProgramData/Rampart', 'win32')).toBe(true);
    expect(sameFolder('C:\\ProgramData\\Rampart', 'D:\\ProgramData\\Rampart', 'win32')).toBe(false);
    expect(sameFolder('C:\\ProgramData\\Rampart', 'C:\\ProgramData\\Rampart2', 'win32')).toBe(
      false,
    );
    expect(sameFolder('/var/lib/rampart', '/var/lib/rampart/', 'linux')).toBe(true);
    expect(sameFolder('/var/lib/rampart', '/var/lib/Rampart', 'linux')).toBe(false);
  });
});

describe('what each refusal says', () => {
  async function refusedWith(
    config: Config,
    breaks: Partial<InstalledStartSteps>,
  ): Promise<InstalledStartError> {
    const run = recorder(config);
    const error = await refusal(
      startInstalled(config, run.log, {
        migrationsFolder: 'migrations',
        steps: { ...run.healthy, ...breaks },
      }),
    );
    expect(error).toBeInstanceOf(InstalledStartError);
    return refused(error);
  }

  it('installed-key-not-locked names the file and every problem', async () => {
    const config = installedConfig(tempDir());
    const error = await refusedWith(config, {
      checkKeyFileLocked: () => ({
        ok: false,
        problems: [
          'gives access to S-1-5-32-545, which is not this account or Administrators',
          'gives access to S-1-1-0, which is not this account or Administrators',
        ],
      }),
    });
    expect(error.rule).toBe('installed-key-not-locked');
    expect(error.message).toContain(config.secretKeyPath);
    expect(error.message).toContain('S-1-5-32-545');
    expect(error.message).toContain('S-1-1-0');
    expect(error.message).toContain('run Setup again and choose Repair');
  });

  it('installed-limited-role lists a few owned objects, then counts the rest', async () => {
    const config = installedConfig(tempDir());
    const owned = Array.from({ length: 37 }, (_, i) => `rampart_owner owns table t${String(i)}`);
    const error = await refusedWith(config, {
      checkAppRole: () =>
        Promise.resolve([
          'rampart_owner can create roles',
          ...owned,
          'rampart_owner is a member of x',
        ]),
    });
    expect(error.rule).toBe('installed-limited-role');
    expect(error.message).toContain('rampart_owner can create roles');
    expect(error.message).toContain('rampart_owner is a member of x');
    expect(error.message).toContain('owns table t0');
    expect(error.message).toContain('owns table t2');
    expect(error.message).not.toContain('owns table t3');
    expect(error.message).toContain('and 34 more objects it owns');
    expect(error.message).toContain('run Setup again and choose Repair');

    // A few owned objects are all listed.
    const few = await refusedWith(config, {
      checkAppRole: () => Promise.resolve(owned.slice(0, 3)),
    });
    expect(few.message).toContain('owns table t2');
    expect(few.message).not.toContain('more objects');
  });

  it('installed-schema-not-current says behind, ahead or changed', async () => {
    const config = installedConfig(tempDir());
    const says = {
      behind: ['behind', '8 of 9', 'run Setup again and choose Repair'],
      ahead: ['ahead', 'newer'],
      changed: ['differs'],
    } as const;
    for (const state of ['behind', 'ahead', 'changed'] as const) {
      const applied = state === 'ahead' ? 10 : 8;
      const error = await refusedWith(config, {
        readSchemaLevel: () => Promise.resolve({ state, applied, expected: 9 }),
      });
      expect(error.rule, state).toBe('installed-schema-not-current');
      for (const words of says[state]) expect(error.message, state).toContain(words);
    }
  });
});
