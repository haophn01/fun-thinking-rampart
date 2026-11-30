import { closeSync, mkdirSync, mkdtempSync, openSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { FileStore } from '../../storage';
import { loadConfig, type Config } from '../config';
import type { PgHandle } from '../db';
import { SecretKeyFileError } from './secret-key';
import { lockKeyFile } from './key-acl';
import {
  INSTALLED_START_RULE_IDS,
  InstalledStartError,
  databasePasswordPath,
  installFilePath,
  sameFolder,
  startInstalled,
  startMode,
  type InstalledStartSteps,
} from './installed-start';

// The installed start's runtime checks, with every probe swapped for a recorder: each step is
// seen in order, and a failure stops the start before anything later is touched.

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'rampart-installed-start-'));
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

/** Steps that each record their call and answer as a healthy install does. */
function recorder(config: Config) {
  const calls: Step[] = [];
  const closed: string[] = [];
  /** The URLs the pool was opened on. */
  const opened: string[] = [];
  const logged: string[] = [];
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
    info: (_fields: Record<string, unknown>, message: string) => {
      logged.push(message);
    },
  };
  return { calls, closed, opened, logged, handle, healthy, log };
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

    // Each step failing in turn: the start rejects with that step's failure, and no later step
    // runs. The pool, once open, is closed again.
    const boom = (step: Step) => new Error(`${step} failed`);
    const failures: Record<Step, { breaks: Partial<InstalledStartSteps>; rule: string | null }> = {
      readInstallFile: {
        breaks: { readInstallFile: () => JSON.stringify({ schema: 2, dataDir: config.dataDir }) },
        rule: 'installed-data-dir',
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
          checkPasswordFileLocked: () => ({ ok: false, problems: ['inherits entries from its folder'] }),
        },
        rule: 'installed-database-password',
      },
      readPasswordFile: {
        breaks: { readPasswordFile: () => 'too short' },
        rule: 'installed-database-password',
      },
      openPool: { breaks: { openPool: () => Promise.reject(boom('openPool')) }, rule: null },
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
      if (rule === null) {
        expect(error.message, step).toBe(`${step} failed`);
      } else {
        expect(error, step).toBeInstanceOf(InstalledStartError);
        expect(refused(error).rule, step).toBe(rule);
        expect(error.message.startsWith(`${rule}: `), step).toBe(true);
        // What to do comes last.
        expect(error.message.endsWith(ADVICE), step).toBe(true);
      }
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
      expect(run.calls, label).toEqual(['readInstallFile']);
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
      ['a folder in its place', (path) => mkdirSync(path), 'is not a file'],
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
        await refusal(startInstalled(config, run.log, { migrationsFolder: 'migrations', steps: rest })),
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

  it('the password file lives at <dataDir>/key/database-password', () => {
    const dataDir = tempDir();
    expect(databasePasswordPath(dataDir)).toBe(join(dataDir, 'key', 'database-password'));
  });

  it('the rule ids are the contract’s, in order', () => {
    expect(INSTALLED_START_RULE_IDS).toEqual([
      'installed-data-dir',
      'installed-key-unreadable',
      'installed-key-not-locked',
      'installed-file-store',
      'installed-database-password',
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
