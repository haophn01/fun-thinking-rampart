import { randomBytes } from 'node:crypto';
import {
  closeSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { Config } from '../config';
import { KeyLockError, lockKeyFile } from './key-acl';
import { rememberSecret } from './secret-values';

const KEY_BYTES = 32;

/** 64 hex characters, then at most one `\n` or `\r\n`. */
const KEY_FILE = /^([0-9a-fA-F]{64})(?:\r?\n)?$/;

/** What `loadSecretKey` reads from the config. */
export type SecretKeyConfig = Pick<Config, 'hosted' | 'secretKeyHex' | 'secretKeyPath'>;

/** The one log call `loadSecretKey` makes: a pino logger fits. */
export interface SecretKeyLog {
  info(fields: Record<string, unknown>, message: string): void;
}

/** What tests can swap in `loadSecretKey`: the lock step, so its order can be seen. */
export interface SecretKeyOptions {
  /** Locks an empty file to this account, or throws; `key-acl.ts`'s `lockKeyFile` by default. */
  lockKeyFile?: (path: string) => void;
}

/**
 * The key file exists but can't be used. The message names the path and why, never what the file
 * holds. The file is left exactly as it is: a new key would orphan every secret sealed with it.
 */
export class SecretKeyFileError extends Error {
  constructor(
    readonly path: string,
    reason: string,
    options?: ErrorOptions,
  ) {
    super(
      `The secret key file ${path} ${reason}. Fix or restore it; it is never replaced.`,
      options,
    );
    this.name = 'SecretKeyFileError';
  }
}

const oneByteRepeated = (key: Buffer) => key.every((byte) => byte === key[0]);

/**
 * `key`, remembered by the log guard (`secret-values.ts`) as hex in either case, so no log line
 * holds it however it was written.
 */
function remembered(key: Buffer): Buffer {
  const hex = key.toString('hex');
  rememberSecret(hex);
  rememberSecret(hex.toUpperCase());
  return key;
}

function errorCode(error: unknown): string | undefined {
  return error instanceof Error && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined;
}

/** The key in an existing file, or null when there is no file. */
function readKeyFile(path: string): Buffer | null {
  let text: string;
  try {
    text = readFileSync(path, 'latin1');
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return null;
    throw new SecretKeyFileError(path, `can't be read (${errorCode(error) ?? 'unknown error'})`);
  }
  const hex = KEY_FILE.exec(text)?.[1];
  if (hex === undefined) {
    throw new SecretKeyFileError(
      path,
      'must hold exactly 64 hex characters and one optional newline',
    );
  }
  const key = remembered(Buffer.from(hex, 'hex'));
  // As written, too: mixed case is neither of the forms `remembered` keeps.
  rememberSecret(hex);
  if (oneByteRepeated(key)) throw new SecretKeyFileError(path, 'holds one byte repeated 32 times');
  return key;
}

/**
 * Creates the key file atomically and locked: an empty temp file next to it is made (`wx`, 0600),
 * locked to this account, and only then given the key, so the key never sits in a file with the
 * folder's permissions. The temp file is then linked to the path. `link` fails with EEXIST when
 * another start won the race, so no start ever sees a half-written file and every start ends up
 * with the winner's key. Returns null when it lost. The temp name is always removed, and a lock
 * that fails leaves no file at all.
 */
function createKeyFile(path: string, lock: (path: string) => void): Buffer | null {
  const folder = dirname(path);
  mkdirSync(folder, { recursive: true });
  const temp = join(
    folder,
    `.${basename(path)}.${String(process.pid)}.${randomBytes(6).toString('hex')}.tmp`,
  );
  let fd: number | null = openSync(temp, 'wx', 0o600);
  try {
    try {
      lock(temp);
    } catch (error) {
      throw new SecretKeyFileError(path, `can't be locked to this account (${lockReason(error)})`, {
        cause: error,
      });
    }
    const key = remembered(randomBytes(KEY_BYTES));
    // Through the handle made with the file, so the key goes into the file that was locked.
    writeFileSync(fd, `${key.toString('hex')}\n`);
    closeSync(fd);
    fd = null;
    try {
      linkSync(temp, path);
      return key;
    } catch (error) {
      if (errorCode(error) === 'EEXIST') return null;
      throw new SecretKeyFileError(
        path,
        `can't be created (${errorCode(error) ?? 'unknown error'})`,
      );
    }
  } finally {
    if (fd !== null) closeSync(fd);
    rmSync(temp, { force: true });
  }
}

/** Why the lock step failed: icacls's exit code, or the error's code; never the error text. */
function lockReason(error: unknown): string {
  if (error instanceof KeyLockError) return error.reason;
  return errorCode(error) ?? 'unknown error';
}

/**
 * The master key, remembered by the log guard as it is read. `RAMPART_SECRET_KEY` wins, and then the file is never read or written. Hosted,
 * the env var is required (the startup check has already refused without it). Locally, the key
 * file is read, or created on the first start, locked to this account (`key-acl.ts`), with one
 * info line naming its path.
 */
export function loadSecretKey(
  config: SecretKeyConfig,
  log?: SecretKeyLog,
  options: SecretKeyOptions = {},
): Buffer {
  const fromEnv = envKey(config);
  if (fromEnv !== null) return fromEnv;
  const path = config.secretKeyPath;
  // An existing file is only ever read, never re-locked: installed mode checks it instead.
  const existing = readKeyFile(path);
  if (existing !== null) return existing;
  const created = createKeyFile(
    path,
    options.lockKeyFile ??
      ((temp) => {
        lockKeyFile(temp);
      }),
  );
  if (created === null) {
    // Another start created it first: its key is complete, since it was linked whole.
    const winner = readKeyFile(path);
    if (winner === null) throw new SecretKeyFileError(path, 'vanished while being created');
    return winner;
  }
  log?.info({ path }, 'created the secret key file; back it up with the database');
  return created;
}

/**
 * The master key by `loadSecretKey`'s rules, only ever read: `RAMPART_SECRET_KEY`, else the key
 * file (hosted, the env var is required). A missing file throws `SecretKeyFileError` instead of
 * being created, and nothing is written or logged, so a tool that must use the key the app will
 * start with (the data-migration tool) can't make a new one, which would open nothing sealed.
 */
export function readSecretKey(config: SecretKeyConfig): Buffer {
  const fromEnv = envKey(config);
  if (fromEnv !== null) return fromEnv;
  const key = readKeyFile(config.secretKeyPath);
  if (key === null) throw new SecretKeyFileError(config.secretKeyPath, 'does not exist');
  return key;
}

/** `RAMPART_SECRET_KEY` as bytes, or null when the key file decides; hosted needs the variable. */
function envKey(config: SecretKeyConfig): Buffer | null {
  if (config.secretKeyHex !== null) {
    rememberSecret(config.secretKeyHex);
    return remembered(Buffer.from(config.secretKeyHex, 'hex'));
  }
  if (config.hosted) {
    throw new Error('HOSTED=true needs RAMPART_SECRET_KEY; no key file is used when hosted');
  }
  return null;
}

/**
 * The key `buildApp` derives its keys from: the option, else `RAMPART_SECRET_KEY`, else a random
 * in-memory key, for tests (the server always passes the loaded key).
 */
export function resolveMasterKey(option: Buffer | undefined, config: SecretKeyConfig): Buffer {
  if (option !== undefined) {
    if (option.length !== KEY_BYTES) throw new RangeError('The secret key must be 32 bytes');
    return remembered(option);
  }
  if (config.secretKeyHex !== null) {
    rememberSecret(config.secretKeyHex);
    return remembered(Buffer.from(config.secretKeyHex, 'hex'));
  }
  return remembered(randomBytes(KEY_BYTES));
}
