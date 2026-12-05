import { getFips } from 'node:crypto';
import { type Config, databaseUsesTls } from '../config';
import { isLoopbackHost, readDatabaseUrl } from './database-url';

/** What `assertSafeStartup` asks about the running process; tests inject their own answer. */
export interface StartupProbe {
  /** Whether Node's crypto is in FIPS mode. */
  fipsEnabled: () => boolean;
}

/** The real process: `crypto.getFips()` is 1 only when Node runs with a FIPS provider. */
const PROCESS_PROBE: StartupProbe = { fipsEnabled: () => getFips() === 1 };

/**
 * Whether a DATABASE_URL's host is this computer. A URL `loadConfig` took always reads; one that
 * somehow doesn't counts as another computer.
 */
function databaseOnThisComputer(databaseUrl: string): boolean {
  const { target } = readDatabaseUrl(databaseUrl);
  return target !== null && isLoopbackHost(target.host);
}

/** Whether a DATABASE_URL carries a password; an empty one is none. */
function databaseUrlHasPassword(databaseUrl: string): boolean {
  const { target } = readDatabaseUrl(databaseUrl);
  return target !== null && target.password !== '';
}

/** A rule `assertSafeStartup` enforces, with what the operator reads when it breaks. */
interface StartupRule {
  id: string;
  broken: (config: Config, probe: StartupProbe) => boolean;
  explain: string;
}

/** In the order the error lists them. */
const STARTUP_RULES: readonly StartupRule[] = [
  {
    id: 'hosted-needs-serve-web',
    broken: (config) => config.hosted && !config.serveWeb,
    explain: 'HOSTED=true needs SERVE_WEB=true, so the hosted HTML carries the CSP',
  },
  {
    id: 'hosted-real-rate-limits',
    broken: (config) => config.hosted && config.rateLimitMultiplier !== 1,
    explain: 'HOSTED=true needs RATE_LIMIT_MULTIPLIER=1 (the real limits)',
  },
  {
    id: 'hosted-log-level',
    broken: (config) =>
      config.hosted && (config.logLevel === 'debug' || config.logLevel === 'trace'),
    explain: 'HOSTED=true refuses LOG_LEVEL debug and trace',
  },
  {
    id: 'hosted-needs-secret-key',
    broken: (config) => config.hosted && config.secretKeyHex === null,
    explain:
      'HOSTED=true needs RAMPART_SECRET_KEY (64 hex characters); hosted mode never uses a key file',
  },
  {
    // Every mode: the app keeps its data only in Postgres.
    id: 'database-url-required',
    broken: (config) => config.databaseUrl === null,
    explain: 'DATABASE_URL is not set: Rampart keeps its data in Postgres (see the Smoke recipe)',
  },
  {
    id: 'hosted-database-tls',
    broken: (config) =>
      config.hosted && config.databaseUrl !== null && !databaseUsesTls(config.databaseUrl),
    explain:
      'HOSTED=true needs DATABASE_URL with sslmode=require, verify-ca or verify-full (TLS to the database)',
  },
  {
    // Every mode: the database carries every password hash and sealed secret, so it is reached
    // in clear only on this computer. Hosted mode is held to more by hosted-database-tls (TLS
    // even on loopback), which already names every URL this rule would, so it isn't said twice.
    id: 'database-remote-needs-tls',
    broken: (config) =>
      !config.hosted &&
      config.databaseUrl !== null &&
      !databaseOnThisComputer(config.databaseUrl) &&
      !databaseUsesTls(config.databaseUrl),
    explain:
      'DATABASE_URL names another computer, so it needs sslmode=require, verify-ca or verify-full (TLS to the database); only 127.0.0.1, ::1 and localhost may go without',
  },
  {
    // Whatever DATABASE_URL is: a hosted config without either breaks database-url-required too.
    id: 'hosted-needs-object-store',
    broken: (config) => config.hosted && config.s3 === null,
    explain: 'HOSTED=true needs the S3_ settings; a hosted app never keeps files in STORAGE_PATH',
  },
  {
    id: 'hosted-s3-https',
    broken: (config) =>
      config.hosted && config.s3 !== null && new URL(config.s3.endpoint).protocol !== 'https:',
    explain: 'HOSTED=true needs an https S3_ENDPOINT',
  },
  {
    // Local and hosted alike. The probe is asked only when FIPS is required.
    id: 'fips-required-not-enabled',
    broken: (config, probe) => config.fipsMode === 'required' && !probe.fipsEnabled(),
    explain:
      "FIPS_MODE=required but Node's crypto isn't in FIPS mode (crypto.getFips() is 0); run Node with --enable-fips and a FIPS-validated OpenSSL provider, or set FIPS_MODE=off",
  },
  {
    id: 'one-mode-only',
    broken: (config) => config.hosted && config.installed,
    explain: 'HOSTED=true and INSTALLED=true are both set; choose one mode',
  },
  {
    id: 'installed-needs-data-dir',
    broken: (config) => config.installed && config.dataDir === null,
    explain:
      'INSTALLED=true needs RAMPART_DATA_DIR, the folder Rampart was installed with (run Setup again and choose Repair)',
  },
  {
    id: 'data-dir-needs-installed',
    broken: (config) => !config.installed && config.dataDir !== null,
    explain:
      'RAMPART_DATA_DIR is set but INSTALLED=true is not; set INSTALLED=true, or unset RAMPART_DATA_DIR',
  },
  {
    id: 'installed-needs-serve-web',
    broken: (config) => config.installed && !config.serveWeb,
    explain: 'INSTALLED=true needs SERVE_WEB=true, so the pages carry the CSP',
  },
  {
    id: 'installed-real-rate-limits',
    broken: (config) => config.installed && config.rateLimitMultiplier !== 1,
    explain: 'INSTALLED=true needs RATE_LIMIT_MULTIPLIER=1 (the real limits)',
  },
  {
    id: 'installed-log-level',
    broken: (config) =>
      config.installed && (config.logLevel === 'debug' || config.logLevel === 'trace'),
    explain: 'INSTALLED=true refuses LOG_LEVEL debug and trace',
  },
  {
    // A variable would sit in plain text in the service's settings, readable beside the key's
    // locked file.
    id: 'installed-key-file-only',
    broken: (config) => config.installed && config.secretKeyHex !== null,
    explain:
      'INSTALLED=true refuses RAMPART_SECRET_KEY: the key lives in its locked file under RAMPART_DATA_DIR, never in a setting; unset RAMPART_SECRET_KEY',
  },
  {
    // The same reason: the service's settings are readable beside the locked files. The installed
    // start reads the password from `<dataDir>\key\database-password` (installed-start.ts).
    id: 'installed-database-url-no-password',
    broken: (config) =>
      config.installed && config.databaseUrl !== null && databaseUrlHasPassword(config.databaseUrl),
    explain:
      'INSTALLED=true refuses a password in DATABASE_URL: the database password lives in its locked file, key\\database-password under RAMPART_DATA_DIR, never in a setting; remove the password from DATABASE_URL',
  },
  {
    id: 'installed-no-object-store',
    broken: (config) => config.installed && config.s3 !== null,
    explain: 'INSTALLED=true keeps its files under RAMPART_DATA_DIR; unset the S3_ settings',
  },
  {
    // TLS or not: the installer runs Postgres beside the app, and nothing else.
    id: 'installed-database-loopback',
    broken: (config) =>
      config.installed &&
      config.databaseUrl !== null &&
      !databaseOnThisComputer(config.databaseUrl),
    explain:
      'INSTALLED=true needs DATABASE_URL on this computer (127.0.0.1, ::1 or localhost), TLS or not',
  },
];

/** Every rule's id, in the order the error lists them. */
export const STARTUP_RULE_IDS: readonly string[] = STARTUP_RULES.map((rule) => rule.id);

/** Thrown when the config is unsafe to start; `rules` names every broken rule, in order. */
export class StartupCheckError extends Error {
  constructor(
    readonly rules: string[],
    message: string,
  ) {
    super(message);
    this.name = 'StartupCheckError';
  }
}

/**
 * Refuses a config without DATABASE_URL, a database on another computer without TLS, unsafe
 * hosted or installed combinations, both modes at once, and FIPS_MODE=required without FIPS
 * crypto. `server.ts` calls it before opening the database; `buildApp` never does, so tests can
 * build any combination. Local mode with a DATABASE_URL on this computer passes unless FIPS is
 * required and missing.
 */
export function assertSafeStartup(config: Config, probe: StartupProbe = PROCESS_PROBE): void {
  const broken = STARTUP_RULES.filter((rule) => rule.broken(config, probe));
  if (broken.length === 0) return;
  const detail = broken.map((rule) => `${rule.id}: ${rule.explain}`).join('; ');
  throw new StartupCheckError(
    broken.map((rule) => rule.id),
    `Unsafe startup configuration: ${detail}`,
  );
}
