import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { parseUrl, readDatabaseUrl, SSL_MODES } from './security/database-url';

export { SSL_MODES };

/**
 * The `apps/api` folder. This file sits one level below it in source (`src/`) and the tsup bundle
 * does too (`dist/`), so the same relative URL works in dev and in the build.
 */
const API_ROOT = fileURLToPath(new URL('..', import.meta.url));

export const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

export const FIPS_MODES = ['off', 'required'] as const;
export type FipsMode = (typeof FIPS_MODES)[number];

export interface Config {
  /** Fixed: the api never listens beyond this machine. */
  host: '127.0.0.1';
  port: number;
  /**
   * `DATABASE_PATH`: an absolute file path, or `:memory:`. The legacy SQLite database's place,
   * kept for the data-migration tool; the app no longer opens it.
   */
  databasePath: string;
  /** Absolute: the evidence store's folder, created on its first write. */
  storagePath: string;
  logLevel: LogLevel;
  /** `HOSTED`: the api sits behind one local reverse proxy that terminates HTTPS. */
  hosted: boolean;
  /**
   * `INSTALLED`: Rampart on a shop's own Windows PC, behind the bundled Caddy on this computer,
   * with its Postgres here too and every path under `dataDir`.
   */
  installed: boolean;
  /**
   * `RAMPART_DATA_DIR`: the absolute local folder an installed Rampart keeps its files, key and
   * config in, normalized; or null when unset. In installed mode `storagePath` and
   * `secretKeyPath` are fixed under it.
   */
  dataDir: string | null;
  /** `SERVE_WEB`: the api serves the built web app as well as `/api`. */
  serveWeb: boolean;
  /** Absolute: the built web app `SERVE_WEB` serves. */
  webDistPath: string;
  /** Scales every rate limit's `max`; 1 is the real limits, and hosted mode needs it. */
  rateLimitMultiplier: number;
  /**
   * `RAMPART_SECRET_KEY`: the 32-byte master key as 64 lowercase hex characters, or null when
   * unset (locally, `loadSecretKey` then uses the key file). Never log it.
   */
  secretKeyHex: string | null;
  /** Absolute: the local key file `loadSecretKey` reads, or creates when it is missing. */
  secretKeyPath: string;
  /**
   * `FIPS_MODE`: `required` refuses to start unless Node's crypto is in FIPS mode, and new
   * passwords are hashed with PBKDF2-SHA-256 instead of Argon2id.
   */
  fipsMode: FipsMode;
  /**
   * `DATABASE_URL`: the Postgres URL the app keeps its data in, or null when unset (the server
   * then refuses to start: `database-url-required`). It carries the database password: never
   * log it.
   */
  databaseUrl: string | null;
  /** The `S3_` settings, all set together, or null when none are set. Never log them. */
  s3: S3Config | null;
}

/** Where a hosted app keeps evidence files: an S3-compatible bucket. */
export interface S3Config {
  /** `http:` or `https:`, host and port only, with no trailing slash. */
  endpoint: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** `S3_REGION`, default `auto`. */
  region: string;
}

/** Thrown when the environment is invalid. `keys` names every bad variable, sorted. */
export class ConfigError extends Error {
  constructor(
    readonly keys: string[],
    message: string,
  ) {
    super(message);
    this.name = 'ConfigError';
  }
}

/** An empty value means "not set", so `API_PORT= pnpm dev` falls back to the default. */
const unsetIfEmpty = (value: unknown) => (value === '' ? undefined : value);

/** A path setting: empty means the default, whitespace only is refused. */
const pathSetting = (fallback: string) =>
  z.preprocess(
    unsetIfEmpty,
    z
      .string()
      .refine((value) => value.trim() !== '', 'must not be blank')
      .default(fallback),
  );

/** Exactly `true` or `false`: `TRUE`, `1`, `yes` and padded values are refused. */
const booleanSetting = z.preprocess(
  unsetIfEmpty,
  z
    .enum(['true', 'false'], { error: 'must be true or false' })
    .default('false')
    .transform((value) => value === 'true'),
);

/** True when every byte of a hex key is the same one, such as 64 zeros: never a real key. */
const oneByteRepeated = (hex: string) => hex === hex.slice(0, 2).repeat(hex.length / 2);

/**
 * 64 hex characters in either case, stored lowercase. The messages never echo the value, so a
 * near-miss key never reaches a log line.
 */
const secretKeySetting = z.preprocess(
  unsetIfEmpty,
  z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/, 'must be exactly 64 hex characters (32 bytes)')
    .transform((value) => value.toLowerCase())
    .refine((value) => !oneByteRepeated(value), 'must not be one byte repeated 32 times')
    .optional(),
);

/** The sslmodes that always encrypt; `prefer` and `allow` may fall back to plain text. */
const TLS_SSL_MODES: ReadonlySet<string> = new Set(['require', 'verify-ca', 'verify-full']);

/**
 * Why a `DATABASE_URL` value is refused, or null when it is a usable Postgres URL. It is the rule
 * `openPgDb` connects by, so a URL that loads names exactly where the app connects. The reasons
 * never include the value, which holds the password.
 */
function databaseUrlProblem(value: string): string | null {
  return readDatabaseUrl(value).problem;
}

/**
 * True only when the URL is one `loadConfig` takes and its sslmode always encrypts: require,
 * verify-ca or verify-full.
 */
export function databaseUsesTls(databaseUrl: string): boolean {
  const mode = readDatabaseUrl(databaseUrl).target?.sslmode ?? null;
  return mode !== null && TLS_SSL_MODES.has(mode);
}

/** Why an `S3_ENDPOINT` is refused, or null. Never includes the value. */
function s3EndpointProblem(value: string): string | null {
  const url = parseUrl(value);
  if (url === null || (url.protocol !== 'http:' && url.protocol !== 'https:')) {
    return 'must be an http:// or https:// URL';
  }
  if (url.username !== '' || url.password !== '') return 'must not contain credentials';
  if (value.includes('?') || value.includes('#')) return 'must not have a query or hash';
  if (url.pathname !== '/') return 'must not have a path';
  return null;
}

/** An absolute path to a folder on this computer: a drive letter on Windows, `/` elsewhere. */
function isLocalAbsolute(value: string): boolean {
  return process.platform === 'win32' ? /^[A-Za-z]:[\\/]/.test(value) : value.startsWith('/');
}

/**
 * Why a `RAMPART_DATA_DIR` is refused, or null. The installer writes an absolute local path; a
 * relative one would follow the working directory, a network share can vanish under the data,
 * and a `\\?\` or `\\.\` path skips the checks Windows makes on a normal one. Never includes the
 * value.
 */
function dataDirProblem(value: string): string | null {
  if (/[\p{Cc}]/u.test(value)) {
    return 'must not hold a control character';
  }
  if (value !== value.trim()) return 'must not start or end with a space';
  const slashes = value.replaceAll('/', '\\');
  if (slashes.startsWith('\\\\?\\') || slashes.startsWith('\\\\.\\')) {
    return 'must not be a \\\\?\\ or \\\\.\\ path';
  }
  if (slashes.startsWith('\\\\')) {
    return 'must be a folder on this computer, not a network (UNC) path';
  }
  if (!isLocalAbsolute(value)) {
    return 'must be an absolute path to a folder on this computer, such as C:\\ProgramData\\Rampart';
  }
  return null;
}

/** The path settings `RAMPART_DATA_DIR` decides in installed mode, so none may be set. */
const INSTALLED_FIXED_KEYS = ['DATABASE_PATH', 'SECRET_KEY_PATH', 'STORAGE_PATH'] as const;

/**
 * A setting checked by a function that returns why the value is refused. The issue's message is
 * that reason alone, and its input is blanked, so the value never travels with the error.
 */
const checkedString = (problem: (value: string) => string | null) =>
  z.string().check((ctx) => {
    const reason = problem(ctx.value);
    if (reason !== null) ctx.issues.push({ code: 'custom', message: reason, input: '' });
  });

const IPV4_SHAPED = /^\d+\.\d+\.\d+\.\d+$/;

/** An optional setting: empty means unset; a set value must pass its checks. */
const optionalSetting = (schema: z.ZodType<string>) =>
  z.preprocess(unsetIfEmpty, schema.optional());

/** The four S3 settings that are set together or not at all. */
const S3_REQUIRED_KEYS = [
  'S3_ACCESS_KEY_ID',
  'S3_BUCKET',
  'S3_ENDPOINT',
  'S3_SECRET_ACCESS_KEY',
] as const;

const envSchema = z.object({
  API_PORT: z.preprocess(
    unsetIfEmpty,
    z
      .string()
      // Digits only: rejects signs, decimals, exponents, hex and surrounding spaces.
      .regex(/^\d+$/, 'must be an integer from 1 to 65535')
      .transform(Number)
      .pipe(
        z.number().int().min(1, 'must be from 1 to 65535').max(65535, 'must be from 1 to 65535'),
      )
      .default(3001),
  ),
  DATABASE_PATH: pathSetting('data/rampart.sqlite'),
  DATABASE_URL: optionalSetting(checkedString(databaseUrlProblem)),
  // Exactly `off` or `required`: `on`, `REQUIRED`, `true` and padded values are refused.
  FIPS_MODE: z.preprocess(
    unsetIfEmpty,
    z.enum(FIPS_MODES, { error: 'must be off or required' }).default('off'),
  ),
  HOSTED: booleanSetting,
  INSTALLED: booleanSetting,
  LOG_LEVEL: z.preprocess(unsetIfEmpty, z.enum(LOG_LEVELS).default('info')),
  RAMPART_DATA_DIR: optionalSetting(checkedString(dataDirProblem)),
  RAMPART_SECRET_KEY: secretKeySetting,
  RATE_LIMIT_MULTIPLIER: z.preprocess(
    unsetIfEmpty,
    z
      .string()
      .regex(/^\d+$/, 'must be an integer from 1 to 1000')
      .transform(Number)
      .pipe(z.number().int().min(1, 'must be from 1 to 1000').max(1000, 'must be from 1 to 1000'))
      .default(1),
  ),
  S3_ACCESS_KEY_ID: optionalSetting(
    z.string().regex(/^\S{1,128}$/, 'must be 1 to 128 characters with no whitespace'),
  ),
  S3_BUCKET: optionalSetting(
    z
      .string()
      .regex(
        /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/,
        'must be 3 to 63 lowercase letters, digits, dots or hyphens, starting and ending with a letter or digit',
      )
      .refine((value) => !value.includes('..'), 'must not contain two dots in a row')
      .refine((value) => !IPV4_SHAPED.test(value), 'must not look like an IPv4 address'),
  ),
  S3_ENDPOINT: optionalSetting(checkedString(s3EndpointProblem)),
  S3_REGION: optionalSetting(
    z.string().regex(/^[a-z0-9-]{1,32}$/, 'must be 1 to 32 lowercase letters, digits or hyphens'),
  ),
  S3_SECRET_ACCESS_KEY: optionalSetting(
    z.string().regex(/^\S{8,256}$/, 'must be 8 to 256 characters with no whitespace'),
  ),
  SECRET_KEY_PATH: pathSetting('data/rampart-secret.key'),
  SERVE_WEB: booleanSetting,
  STORAGE_PATH: pathSetting('data/files'),
  WEB_DIST_PATH: pathSetting('../web/dist'),
});

function resolveDatabasePath(value: string): string {
  if (value === ':memory:' || isAbsolute(value)) return value;
  return resolve(API_ROOT, value);
}

/** Relative paths resolve against `apps/api`, never the working directory. */
function resolveApiPath(value: string): string {
  return resolve(API_ROOT, value);
}

/**
 * The S3 keys a partial set leaves out: the four go together, and S3_REGION needs them. Empty
 * means none when nothing S3 is set, or when all four are.
 */
function missingS3Keys(env: Readonly<Record<string, string | undefined>>): string[] {
  const isSet = (key: string) => env[key] !== undefined && env[key] !== '';
  const missing = S3_REQUIRED_KEYS.filter((key) => !isSet(key));
  const anySet = missing.length < S3_REQUIRED_KEYS.length || isSet('S3_REGION');
  return anySet ? missing : [];
}

/** The S3 settings, or null when none are set. `loadConfig` has already refused a partial set. */
function s3Config(data: z.infer<typeof envSchema>): S3Config | null {
  const { S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY, S3_REGION } = data;
  if (
    S3_ENDPOINT === undefined ||
    S3_BUCKET === undefined ||
    S3_ACCESS_KEY_ID === undefined ||
    S3_SECRET_ACCESS_KEY === undefined
  ) {
    return null;
  }
  return {
    endpoint: S3_ENDPOINT.replace(/\/$/, ''),
    bucket: S3_BUCKET,
    accessKeyId: S3_ACCESS_KEY_ID,
    secretAccessKey: S3_SECRET_ACCESS_KEY,
    region: S3_REGION ?? 'auto',
  };
}

/** The fixed path settings an installed env sets anyway; empty means unset, as everywhere. */
function pathsSetBesideDataDir(env: Readonly<Record<string, string | undefined>>): string[] {
  if (env.INSTALLED !== 'true') return [];
  return INSTALLED_FIXED_KEYS.filter((key) => env[key] !== undefined && env[key] !== '');
}

/**
 * Where the files and the key live: fixed under the data folder when installed, otherwise the
 * settings, resolved against `apps/api`. Installed without a data folder keeps the settings'
 * defaults, and the startup rule `installed-needs-data-dir` refuses that start.
 */
function filePaths(
  data: z.infer<typeof envSchema>,
  dataDir: string | null,
): Pick<Config, 'storagePath' | 'secretKeyPath'> {
  if (data.INSTALLED && dataDir !== null) {
    return {
      storagePath: join(dataDir, 'files'),
      secretKeyPath: join(dataDir, 'key', 'rampart-secret.key'),
    };
  }
  return {
    storagePath: resolveApiPath(data.STORAGE_PATH),
    secretKeyPath: resolveApiPath(data.SECRET_KEY_PATH),
  };
}

/** Reads and validates the api's settings from environment variables. Pure: touches no files. */
export function loadConfig(env: Readonly<Record<string, string | undefined>>): Config {
  const result = envSchema.safeParse(env);
  const problems = new Map<string, string>();
  for (const key of missingS3Keys(env)) {
    problems.set(key, 'must be set with the other S3_ settings');
  }
  for (const key of pathsSetBesideDataDir(env)) {
    problems.set(key, 'is set by RAMPART_DATA_DIR in installed mode');
  }
  if (!result.success) {
    for (const issue of result.error.issues) {
      const key = String(issue.path[0]);
      if (!problems.has(key)) problems.set(key, issue.message);
    }
  }
  if (!result.success || problems.size > 0) {
    const keys = [...problems.keys()].sort();
    const detail = keys.map((key) => `${key} ${problems.get(key) ?? 'is invalid'}`).join('; ');
    throw new ConfigError(keys, `Invalid configuration: ${detail}`);
  }
  const dataDir =
    result.data.RAMPART_DATA_DIR === undefined ? null : resolve(result.data.RAMPART_DATA_DIR);
  const { storagePath, secretKeyPath } = filePaths(result.data, dataDir);
  return {
    host: '127.0.0.1',
    port: result.data.API_PORT,
    databasePath: resolveDatabasePath(result.data.DATABASE_PATH),
    storagePath,
    logLevel: result.data.LOG_LEVEL,
    hosted: result.data.HOSTED,
    installed: result.data.INSTALLED,
    dataDir,
    serveWeb: result.data.SERVE_WEB,
    webDistPath: resolveApiPath(result.data.WEB_DIST_PATH),
    rateLimitMultiplier: result.data.RATE_LIMIT_MULTIPLIER,
    secretKeyHex: result.data.RAMPART_SECRET_KEY ?? null,
    secretKeyPath,
    fipsMode: result.data.FIPS_MODE,
    databaseUrl: result.data.DATABASE_URL ?? null,
    s3: s3Config(result.data),
  };
}
