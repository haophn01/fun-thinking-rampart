import { spawn, spawnSync } from 'node:child_process';
import { getFips } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import postgres from 'postgres';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../config';
import { describePg, pgTestUrl } from '../testing/pg/env';
import { createScratchDatabase, type ScratchDatabase } from '../testing/pg/scratch';
import { assertSafeStartup, STARTUP_RULE_IDS, StartupCheckError } from './startup';

const apiRoot = resolve(import.meta.dirname, '..', '..');

/** How a spawned server ended, as spawnSync or a child's `close` event reports it. */
interface ServerExit {
  status: number | null;
  signal: NodeJS.Signals | null;
  error?: Error | undefined;
}

/**
 * The message for an exit that isn't the one expected: the status, the signal and the spawn
 * error, then the output. A server still running at the timeout shows its kill signal and
 * spawnSync's ETIMEDOUT here, where a bare null status would hide them.
 */
function exitReport(exit: ServerExit, output: string): string {
  const error = exit.error === undefined ? 'none' : `${exit.error.name}: ${exit.error.message}`;
  return `status ${String(exit.status)}, signal ${String(exit.signal)}, error ${error}\n${output}`;
}

function startupError(env: Record<string, string>): StartupCheckError {
  try {
    assertSafeStartup(loadConfig(env));
  } catch (error) {
    if (error instanceof StartupCheckError) return error;
    throw error;
  }
  return expect.unreachable(`expected assertSafeStartup to refuse ${JSON.stringify(env)}`);
}

const SECRET_KEY = 'fedcba9876543210'.repeat(4);
// nosemgrep: generic.secrets.security.detected-generic-secret.detected-generic-secret — a made-up test value, not a secret
const DB_PASSWORD = 'pgStartupOnlyPw4419'; // gitleaks:allow
/** A Postgres URL with a password and no sslmode: never TLS. */
const NO_TLS_DB = `postgres://rampart:${DB_PASSWORD}@127.0.0.1:5999/rampart`;
const TLS_DB = `${NO_TLS_DB}?sslmode=require`;
const S3_HTTPS = {
  S3_ENDPOINT: 'https://objects.example.test',
  S3_BUCKET: 'rampart-files',
  S3_ACCESS_KEY_ID: 'AKEXAMPLEKEY',
  // nosemgrep: generic.secrets.security.detected-generic-secret.detected-generic-secret — a made-up test value, not a secret
  S3_SECRET_ACCESS_KEY: 'startup-only-s3-secret', // gitleaks:allow
};
const S3_HTTP = { ...S3_HTTPS, S3_ENDPOINT: 'http://127.0.0.1:9000' };
/** What every config needs since the switch to Postgres: a database, here over TLS, and its store. */
const POSTGRES = { DATABASE_URL: TLS_DB, ...S3_HTTPS };

describe('unsafe hosted combinations are refused', () => {
  const safeHosted = {
    HOSTED: 'true',
    SERVE_WEB: 'true',
    RAMPART_SECRET_KEY: SECRET_KEY,
    ...POSTGRES,
  };

  it('a hosted app that serves the web with real limits and a quiet log passes', () => {
    expect(() => {
      assertSafeStartup(loadConfig(safeHosted));
    }).not.toThrow();
    for (const level of ['fatal', 'error', 'warn', 'info', 'silent']) {
      expect(() => {
        assertSafeStartup(loadConfig({ ...safeHosted, LOG_LEVEL: level }));
      }, level).not.toThrow();
    }
  });

  it('hosted-needs-serve-web fires alone', () => {
    for (const serveWeb of [{}, { SERVE_WEB: 'false' }]) {
      const error = startupError({
        HOSTED: 'true',
        RAMPART_SECRET_KEY: SECRET_KEY,
        ...POSTGRES,
        ...serveWeb,
      });
      expect(error.rules).toEqual(['hosted-needs-serve-web']);
      expect(error.name).toBe('StartupCheckError');
      expect(error.message).toContain('hosted-needs-serve-web');
    }
  });

  it('hosted-real-rate-limits fires alone, for any multiplier but 1', () => {
    for (const multiplier of ['2', '100', '1000']) {
      const error = startupError({ ...safeHosted, RATE_LIMIT_MULTIPLIER: multiplier });
      expect(error.rules, multiplier).toEqual(['hosted-real-rate-limits']);
      expect(error.message).toContain('hosted-real-rate-limits');
    }
  });

  it('hosted-log-level fires alone, for debug and trace', () => {
    for (const level of ['debug', 'trace']) {
      const error = startupError({ ...safeHosted, LOG_LEVEL: level });
      expect(error.rules, level).toEqual(['hosted-log-level']);
      expect(error.message).toContain('hosted-log-level');
    }
  });

  it('hosted-needs-secret-key fires alone, for a missing or empty key', () => {
    const withoutKey = { HOSTED: 'true', SERVE_WEB: 'true', ...POSTGRES };
    for (const env of [withoutKey, { ...withoutKey, RAMPART_SECRET_KEY: '' }]) {
      const error = startupError(env);
      expect(error.rules).toEqual(['hosted-needs-secret-key']);
      expect(error.message).toContain('hosted-needs-secret-key');
      expect(error.message).toContain('RAMPART_SECRET_KEY');
    }
  });

  it('several broken rules are all listed, in order, the secret key last', () => {
    const error = startupError({
      HOSTED: 'true',
      RATE_LIMIT_MULTIPLIER: '5',
      LOG_LEVEL: 'trace',
      ...POSTGRES,
    });
    expect(error.rules).toEqual([
      'hosted-needs-serve-web',
      'hosted-real-rate-limits',
      'hosted-log-level',
      'hosted-needs-secret-key',
    ]);
    const at = error.rules.map((rule) => error.message.indexOf(rule));
    expect(at.every((index) => index >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);

    expect(
      startupError({
        HOSTED: 'true',
        LOG_LEVEL: 'debug',
        RAMPART_SECRET_KEY: SECRET_KEY,
        ...POSTGRES,
      }).rules,
    ).toEqual(['hosted-needs-serve-web', 'hosted-log-level']);
    expect(
      startupError({ HOSTED: 'true', SERVE_WEB: 'true', LOG_LEVEL: 'debug', ...POSTGRES }).rules,
    ).toEqual(['hosted-log-level', 'hosted-needs-secret-key']);

    // The Postgres and object-store rules come after the secret key and before FIPS, which is
    // last. hosted-needs-object-store needs no S3 and hosted-s3-https needs S3, so no single
    // config breaks both: each order is checked on its own config.
    const fipsOff = { fipsEnabled: () => false };
    const everyOldRule = {
      HOSTED: 'true',
      RATE_LIMIT_MULTIPLIER: '5',
      LOG_LEVEL: 'trace',
      FIPS_MODE: 'required',
      DATABASE_URL: NO_TLS_DB,
    };
    const ordered = (env: Record<string, string>) => {
      try {
        assertSafeStartup(loadConfig(env), fipsOff);
      } catch (caught) {
        if (caught instanceof StartupCheckError) {
          const where = caught.rules.map((rule) => caught.message.indexOf(rule));
          expect(where.every((index) => index >= 0)).toBe(true);
          expect([...where].sort((a, b) => a - b)).toEqual(where);
          return caught.rules;
        }
        throw caught;
      }
      throw new Error('expected a refusal');
    };
    expect(ordered(everyOldRule)).toEqual([
      'hosted-needs-serve-web',
      'hosted-real-rate-limits',
      'hosted-log-level',
      'hosted-needs-secret-key',
      'hosted-database-tls',
      'hosted-needs-object-store',
      'fips-required-not-enabled',
    ]);
    expect(ordered({ ...everyOldRule, ...S3_HTTP })).toEqual([
      'hosted-needs-serve-web',
      'hosted-real-rate-limits',
      'hosted-log-level',
      'hosted-needs-secret-key',
      'hosted-database-tls',
      'hosted-s3-https',
      'fips-required-not-enabled',
    ]);
  });

  it('local mode passes any combination, with or without a secret key', () => {
    expect(() => {
      assertSafeStartup(loadConfig({ RAMPART_SECRET_KEY: SECRET_KEY, DATABASE_URL: NO_TLS_DB }));
    }).not.toThrow();
    for (const serveWeb of ['true', 'false']) {
      for (const multiplier of ['1', '1000']) {
        for (const level of ['info', 'debug', 'trace']) {
          const env = {
            SERVE_WEB: serveWeb,
            RATE_LIMIT_MULTIPLIER: multiplier,
            LOG_LEVEL: level,
            DATABASE_URL: NO_TLS_DB,
          };
          expect(() => {
            assertSafeStartup(loadConfig(env));
          }, JSON.stringify(env)).not.toThrow();
          expect(() => {
            assertSafeStartup(loadConfig({ ...env, HOSTED: 'false' }));
          }).not.toThrow();
        }
      }
    }
  });
});

describe('hosted Postgres and object-store rules', () => {
  const safeHosted = { HOSTED: 'true', SERVE_WEB: 'true', RAMPART_SECRET_KEY: SECRET_KEY };

  it('hosted Postgres and object-store rules', () => {
    // A hosted env with no DATABASE_URL no longer passes: database-url-required, alone.
    expect(startupError({ ...safeHosted, ...S3_HTTPS }).rules).toEqual(['database-url-required']);
    // Postgres over TLS with an https object store passes, for each TLS mode.
    for (const mode of ['require', 'verify-ca', 'verify-full']) {
      const env = { ...safeHosted, ...S3_HTTPS, DATABASE_URL: `${NO_TLS_DB}?sslmode=${mode}` };
      expect(() => {
        assertSafeStartup(loadConfig(env));
      }, mode).not.toThrow();
    }

    // hosted-database-tls fires alone: no sslmode, or one that isn't TLS.
    for (const query of ['', '?sslmode=disable', '?sslmode=allow', '?sslmode=prefer']) {
      const error = startupError({ ...safeHosted, ...S3_HTTPS, DATABASE_URL: NO_TLS_DB + query });
      expect(error.rules, query).toEqual(['hosted-database-tls']);
      expect(error.message).toContain(
        'HOSTED=true needs DATABASE_URL with sslmode=require, verify-ca or verify-full (TLS to the database)',
      );
    }

    // hosted-needs-object-store: no S3_ settings, whatever DATABASE_URL is. Alone with Postgres
    // over TLS, and after the database's own rule when it has no TLS or isn't set at all.
    const OBJECT_STORE =
      'hosted-needs-object-store: HOSTED=true needs the S3_ settings; a hosted app never keeps files in STORAGE_PATH';
    const withoutStore: [Record<string, string>, string[]][] = [
      [{ DATABASE_URL: TLS_DB }, ['hosted-needs-object-store']],
      [{ DATABASE_URL: NO_TLS_DB }, ['hosted-database-tls', 'hosted-needs-object-store']],
      [{}, ['database-url-required', 'hosted-needs-object-store']],
    ];
    for (const [db, rules] of withoutStore) {
      const error = startupError({ ...safeHosted, ...db });
      expect(error.rules, JSON.stringify(db)).toEqual(rules);
      expect(error.message, JSON.stringify(db)).toContain(OBJECT_STORE);
    }

    // hosted-s3-https fires alone, with Postgres over TLS.
    for (const db of [{ DATABASE_URL: TLS_DB }]) {
      const error = startupError({ ...safeHosted, ...S3_HTTP, ...db });
      expect(error.rules, JSON.stringify(db)).toEqual(['hosted-s3-https']);
      expect(error.message).toContain('HOSTED=true needs an https S3_ENDPOINT');
    }
    // The scheme is read from the parsed URL, so an upper-case HTTPS counts as https.
    expect(() => {
      assertSafeStartup(
        loadConfig({
          ...safeHosted,
          ...S3_HTTPS,
          S3_ENDPOINT: 'HTTPS://objects.example.test',
          DATABASE_URL: TLS_DB,
        }),
      );
    }).not.toThrow();
    // Local mode never trips them, whatever the database and store.
    for (const db of [{ DATABASE_URL: NO_TLS_DB }, { DATABASE_URL: TLS_DB }]) {
      for (const store of [{}, S3_HTTP, S3_HTTPS]) {
        for (const hosted of [{}, { HOSTED: 'false' }]) {
          const env = { ...db, ...store, ...hosted };
          expect(() => {
            assertSafeStartup(loadConfig(env));
          }, JSON.stringify(env)).not.toThrow();
        }
      }
    }
  });
});

describe('installed mode and the database host', () => {
  const DATA_DIR = resolve(tmpdir(), 'rampart-startup-installed');
  const fipsOff = { fipsEnabled: () => false };
  /** `url` with no password, as an installed config names its database. */
  const withoutPassword = (url: string) => url.replace(`:${DB_PASSWORD}@`, '@');
  /**
   * What the installer writes: its folder, the pages served, Postgres here without TLS, and no
   * password (it's in the locked password file).
   */
  const safeInstalled = {
    INSTALLED: 'true',
    RAMPART_DATA_DIR: DATA_DIR,
    SERVE_WEB: 'true',
    DATABASE_URL: withoutPassword(NO_TLS_DB),
  };
  /** Another computer's database, over TLS. */
  const REMOTE_TLS_DB = `postgres://rampart:${DB_PASSWORD}@db.internal:5432/rampart?sslmode=verify-full`;

  function rulesOf(env: Record<string, string>): string[] {
    try {
      assertSafeStartup(loadConfig(env), fipsOff);
    } catch (error) {
      if (error instanceof StartupCheckError) {
        // Every id is in the message, in the order of `rules`, and no password is.
        const at = error.rules.map((rule) => error.message.indexOf(rule));
        expect(at.every((index) => index >= 0)).toBe(true);
        expect([...at].sort((a, b) => a - b)).toEqual(at);
        expect(error.message).not.toContain(DB_PASSWORD);
        return error.rules;
      }
      throw error;
    }
    return [];
  }

  it('installed-mode rules, each alone', () => {
    // The ids, in the contract's order: the old ones, database-remote-needs-tls right after
    // hosted-database-tls, and the installed ones after fips-required-not-enabled.
    expect(STARTUP_RULE_IDS).toEqual([
      'hosted-needs-serve-web',
      'hosted-real-rate-limits',
      'hosted-log-level',
      'hosted-needs-secret-key',
      'database-url-required',
      'hosted-database-tls',
      'database-remote-needs-tls',
      'hosted-needs-object-store',
      'hosted-s3-https',
      'fips-required-not-enabled',
      'one-mode-only',
      'installed-needs-data-dir',
      'data-dir-needs-installed',
      'installed-needs-serve-web',
      'installed-real-rate-limits',
      'installed-log-level',
      'installed-key-file-only',
      'installed-database-url-no-password',
      'installed-no-object-store',
      'installed-database-loopback',
    ]);

    // A valid installed config passes, for each quiet log level and each loopback name.
    expect(rulesOf(safeInstalled)).toEqual([]);
    for (const level of ['fatal', 'error', 'warn', 'info', 'silent']) {
      expect(rulesOf({ ...safeInstalled, LOG_LEVEL: level }), level).toEqual([]);
    }
    for (const host of ['127.0.0.1', '[::1]', 'localhost', 'LOCALHOST']) {
      const url = `postgres://rampart@${host}:5433/rampart`;
      expect(rulesOf({ ...safeInstalled, DATABASE_URL: url }), host).toEqual([]);
      expect(rulesOf({ ...safeInstalled, DATABASE_URL: `${url}?sslmode=require` })).toEqual([]);
    }
    expect(rulesOf({ ...safeInstalled, RATE_LIMIT_MULTIPLIER: '1' })).toEqual([]);

    // Each rule alone, with what the operator reads.
    const alone: [string, Record<string, string>, string][] = [
      [
        'installed-needs-data-dir',
        { ...safeInstalled, RAMPART_DATA_DIR: '' },
        'INSTALLED=true needs RAMPART_DATA_DIR',
      ],
      [
        'data-dir-needs-installed',
        { RAMPART_DATA_DIR: DATA_DIR, DATABASE_URL: NO_TLS_DB },
        'RAMPART_DATA_DIR is set but INSTALLED=true is not',
      ],
      [
        'data-dir-needs-installed',
        { ...safeInstalled, INSTALLED: 'false' },
        'RAMPART_DATA_DIR is set but INSTALLED=true is not',
      ],
      [
        'installed-needs-serve-web',
        { ...safeInstalled, SERVE_WEB: 'false' },
        'INSTALLED=true needs SERVE_WEB=true',
      ],
      [
        'installed-needs-serve-web',
        { ...safeInstalled, SERVE_WEB: '' },
        'INSTALLED=true needs SERVE_WEB=true',
      ],
      [
        'installed-key-file-only',
        { ...safeInstalled, RAMPART_SECRET_KEY: SECRET_KEY },
        'INSTALLED=true refuses RAMPART_SECRET_KEY',
      ],
      [
        'installed-no-object-store',
        { ...safeInstalled, ...S3_HTTPS },
        'INSTALLED=true keeps its files under RAMPART_DATA_DIR',
      ],
      [
        'installed-no-object-store',
        { ...safeInstalled, ...S3_HTTP },
        'INSTALLED=true keeps its files under RAMPART_DATA_DIR',
      ],
      [
        'installed-database-loopback',
        { ...safeInstalled, DATABASE_URL: withoutPassword(REMOTE_TLS_DB) },
        'INSTALLED=true needs DATABASE_URL on this computer',
      ],
      [
        'installed-database-url-no-password',
        { ...safeInstalled, DATABASE_URL: NO_TLS_DB },
        'INSTALLED=true refuses a password in DATABASE_URL',
      ],
    ];
    for (const multiplier of ['2', '100', '1000']) {
      alone.push([
        'installed-real-rate-limits',
        { ...safeInstalled, RATE_LIMIT_MULTIPLIER: multiplier },
        'INSTALLED=true needs RATE_LIMIT_MULTIPLIER=1',
      ]);
    }
    for (const level of ['debug', 'trace']) {
      alone.push([
        'installed-log-level',
        { ...safeInstalled, LOG_LEVEL: level },
        'INSTALLED=true refuses LOG_LEVEL debug and trace',
      ]);
    }
    for (const [rule, env, explain] of alone) {
      const error = startupError(env);
      expect(error.rules, `${rule} ${JSON.stringify(env)}`).toEqual([rule]);
      expect(error.message).toContain(`${rule}: ${explain}`);
    }

    // Installed with no DATABASE_URL breaks only the rule every mode has.
    expect(rulesOf({ ...safeInstalled, DATABASE_URL: '' })).toEqual(['database-url-required']);

    // Many at once, listed in order.
    expect(
      rulesOf({
        INSTALLED: 'true',
        HOSTED: 'true',
        RATE_LIMIT_MULTIPLIER: '5',
        LOG_LEVEL: 'trace',
        RAMPART_SECRET_KEY: SECRET_KEY,
        FIPS_MODE: 'required',
        DATABASE_URL: `postgres://rampart:${DB_PASSWORD}@db.internal/rampart`,
        ...S3_HTTP,
      }),
    ).toEqual([
      'hosted-needs-serve-web',
      'hosted-real-rate-limits',
      'hosted-log-level',
      'hosted-database-tls',
      'hosted-s3-https',
      'fips-required-not-enabled',
      'one-mode-only',
      'installed-needs-data-dir',
      'installed-needs-serve-web',
      'installed-real-rate-limits',
      'installed-log-level',
      'installed-key-file-only',
      'installed-database-url-no-password',
      'installed-no-object-store',
      'installed-database-loopback',
    ]);

    // Local mode keeps its freedoms: any multiplier, debug, an env key, a bucket.
    expect(
      rulesOf({
        DATABASE_URL: NO_TLS_DB,
        RATE_LIMIT_MULTIPLIER: '1000',
        LOG_LEVEL: 'trace',
        RAMPART_SECRET_KEY: SECRET_KEY,
        ...S3_HTTP,
      }),
    ).toEqual([]);
  });

  it('one mode only', () => {
    // HOSTED and INSTALLED together, however the rest is set.
    const both = { HOSTED: 'true', INSTALLED: 'true' };
    for (const env of [
      { ...safeInstalled, ...both },
      { ...safeInstalled, ...both, RAMPART_SECRET_KEY: SECRET_KEY, ...S3_HTTPS },
      { ...both, SERVE_WEB: 'true', RAMPART_SECRET_KEY: SECRET_KEY, ...POSTGRES },
    ]) {
      const error = startupError(env);
      expect(error.rules, JSON.stringify(env)).toContain('one-mode-only');
      expect(error.message).toContain(
        'one-mode-only: HOSTED=true and INSTALLED=true are both set; choose one mode',
      );
    }
    // Either one alone, or neither, never breaks it.
    for (const env of [
      safeInstalled,
      { ...safeInstalled, HOSTED: 'false' },
      { HOSTED: 'true', SERVE_WEB: 'true', RAMPART_SECRET_KEY: SECRET_KEY, ...POSTGRES },
      {
        HOSTED: 'true',
        INSTALLED: 'false',
        SERVE_WEB: 'true',
        RAMPART_SECRET_KEY: SECRET_KEY,
        ...POSTGRES,
      },
      { DATABASE_URL: NO_TLS_DB, HOSTED: 'false', INSTALLED: 'false' },
    ]) {
      expect(rulesOf(env), JSON.stringify(env)).not.toContain('one-mode-only');
    }
  });

  it('a database on another computer needs TLS in every mode', () => {
    const RULE = 'database-remote-needs-tls';
    const EXPLAIN =
      'database-remote-needs-tls: DATABASE_URL names another computer, so it needs sslmode=require, verify-ca or verify-full (TLS to the database); only 127.0.0.1, ::1 and localhost may go without';
    const remote = (host: string, query = '') =>
      `postgres://rampart:${DB_PASSWORD}@${host}:5432/rampart${query}`;
    const notLoopback = ['db.internal', '10.0.0.5', '127.0.0.2', '0.0.0.0', 'localhost.', '[::2]'];

    // Local mode: refused alone without an encrypting sslmode, passes with one.
    for (const host of notLoopback) {
      for (const query of ['', '?sslmode=disable', '?sslmode=allow', '?sslmode=prefer']) {
        const error = startupError({ DATABASE_URL: remote(host, query) });
        expect(error.rules, host + query).toEqual([RULE]);
        expect(error.message).toContain(EXPLAIN);
        expect(error.message).not.toContain(DB_PASSWORD);
      }
      for (const mode of ['require', 'verify-ca', 'verify-full']) {
        expect(rulesOf({ DATABASE_URL: remote(host, `?sslmode=${mode}`) }), host).toEqual([]);
      }
    }
    // Hosted: hosted-database-tls alone names it, as it names every URL without TLS there.
    const hosted = {
      HOSTED: 'true',
      SERVE_WEB: 'true',
      RAMPART_SECRET_KEY: SECRET_KEY,
      ...S3_HTTPS,
    };
    expect(rulesOf({ ...hosted, DATABASE_URL: remote('db.internal') })).toEqual([
      'hosted-database-tls',
    ]);
    expect(rulesOf({ ...hosted, DATABASE_URL: remote('db.internal', '?sslmode=require') })).toEqual(
      [],
    );
    // Installed: with installed-database-loopback, which no sslmode lifts.
    expect(
      rulesOf({ ...safeInstalled, DATABASE_URL: withoutPassword(remote('db.internal')) }),
    ).toEqual([RULE, 'installed-database-loopback']);

    // Loopback without TLS is fine outside hosted mode, for each of the three names.
    for (const host of ['127.0.0.1', '[::1]', 'localhost', 'LocalHost']) {
      for (const query of ['', '?sslmode=disable', '?sslmode=prefer']) {
        expect(rulesOf({ DATABASE_URL: remote(host, query) }), host + query).toEqual([]);
        expect(
          rulesOf({ ...safeInstalled, DATABASE_URL: withoutPassword(remote(host, query)) }),
        ).toEqual([]);
      }
      // Hosted mode keeps hosted-database-tls, even on loopback.
      expect(rulesOf({ ...hosted, DATABASE_URL: remote(host) }), host).toEqual([
        'hosted-database-tls',
      ]);
    }
  });

  it('installed mode keeps its database on this computer', () => {
    const RULE = 'installed-database-loopback';
    const EXPLAIN =
      'installed-database-loopback: INSTALLED=true needs DATABASE_URL on this computer (127.0.0.1, ::1 or localhost), TLS or not';
    for (const host of ['db.internal', '10.0.0.5', '127.0.0.2', '0.0.0.0', 'localhost.', '[::2]']) {
      for (const mode of ['require', 'verify-ca', 'verify-full']) {
        const url = `postgres://rampart@${host}:5432/rampart?sslmode=${mode}`;
        const error = startupError({ ...safeInstalled, DATABASE_URL: url });
        expect(error.rules, `${host} ${mode}`).toEqual([RULE]);
        expect(error.message).toContain(EXPLAIN);
      }
    }
    // Outside installed mode the same URLs pass.
    expect(rulesOf({ DATABASE_URL: REMOTE_TLS_DB })).toEqual([]);
  });

  it('installed mode keeps the database password out of the service file', () => {
    const RULE = 'installed-database-url-no-password';
    const EXPLAIN = `${RULE}: INSTALLED=true refuses a password in DATABASE_URL`;
    // nosemgrep: generic.secrets.security.detected-generic-secret.detected-generic-secret — a made-up test value, not a secret
    const ODD_PASSWORD = 'p@ss:w/rd#1%'; // gitleaks:allow
    const withPassword = [
      NO_TLS_DB,
      `${NO_TLS_DB}?sslmode=require`,
      `postgres://rampart_app:${DB_PASSWORD}@[::1]:41180/rampart`,
      `postgres://rampart_app:${encodeURIComponent(ODD_PASSWORD)}@localhost/rampart`,
    ];
    for (const url of withPassword) {
      const error = startupError({ ...safeInstalled, DATABASE_URL: url });
      // Alone, naming the setting and where the password lives, never the password.
      expect(error.rules, url).toEqual([RULE]);
      expect(error.message, url).toContain(EXPLAIN);
      expect(error.message, url).toContain('DATABASE_URL');
      expect(error.message, url).toContain('database-password');
      for (const secret of [DB_PASSWORD, ODD_PASSWORD, encodeURIComponent(ODD_PASSWORD)]) {
        expect(error.message, url).not.toContain(secret);
      }
    }
    // No password, or an empty one, passes.
    for (const url of [
      'postgres://rampart_app@127.0.0.1:41180/rampart',
      'postgres://rampart_app:@127.0.0.1:41180/rampart',
    ]) {
      expect(rulesOf({ ...safeInstalled, DATABASE_URL: url }), url).toEqual([]);
    }
    // Local and hosted mode keep their passwords in the URL.
    expect(rulesOf({ DATABASE_URL: NO_TLS_DB })).toEqual([]);
    expect(
      rulesOf({ HOSTED: 'true', SERVE_WEB: 'true', RAMPART_SECRET_KEY: SECRET_KEY, ...POSTGRES }),
    ).toEqual([]);
  });
});

describe('DATABASE_URL is required', () => {
  const RULE = 'database-url-required';
  const EXPLAIN =
    'DATABASE_URL is not set: Rampart keeps its data in Postgres (see the Smoke recipe)';
  const safeHosted = {
    HOSTED: 'true',
    SERVE_WEB: 'true',
    RAMPART_SECRET_KEY: SECRET_KEY,
    ...S3_HTTPS,
  };

  it('DATABASE_URL is required', { timeout: 120_000 }, () => {
    // Alone, in local mode and in a hosted config that is otherwise safe.
    for (const env of [{}, { HOSTED: 'false' }, { RAMPART_SECRET_KEY: SECRET_KEY }, safeHosted]) {
      const error = startupError(env);
      expect(error.rules, JSON.stringify(env)).toEqual([RULE]);
      expect(error.message).toBe(`Unsafe startup configuration: ${RULE}: ${EXPLAIN}`);
    }
    // With a URL it passes, locally and hosted over TLS.
    expect(() => {
      assertSafeStartup(loadConfig({ DATABASE_URL: NO_TLS_DB }));
    }).not.toThrow();
    expect(() => {
      assertSafeStartup(loadConfig({ ...safeHosted, DATABASE_URL: TLS_DB }));
    }).not.toThrow();

    // With every hosted rule broken: after the secret key, and before hosted-needs-object-store,
    // which a hosted config without the S3_ settings breaks too, with or without DATABASE_URL.
    const everything = startupError({
      HOSTED: 'true',
      RATE_LIMIT_MULTIPLIER: '5',
      LOG_LEVEL: 'trace',
    });
    expect(everything.rules).toEqual([
      'hosted-needs-serve-web',
      'hosted-real-rate-limits',
      'hosted-log-level',
      'hosted-needs-secret-key',
      RULE,
      'hosted-needs-object-store',
    ]);

    // The real server: it exits 1 naming the rule, before it opens or creates anything.
    const dir = mkdtempSync(join(tmpdir(), 'rampart-startup-url-'));
    try {
      const databasePath = join(dir, 'never.sqlite');
      const result = spawnSync(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
        cwd: apiRoot,
        env: {
          PATH: process.env.PATH ?? '',
          SYSTEMROOT: process.env.SYSTEMROOT ?? '',
          API_PORT: '3221',
          DATABASE_PATH: databasePath,
          STORAGE_PATH: join(dir, 'files'),
          SECRET_KEY_PATH: join(dir, 'rampart-secret.key'),
        },
        encoding: 'utf8',
        timeout: 60_000,
      });
      const output = `${result.stdout}${result.stderr}`;
      expect(result.status, exitReport(result, output)).toBe(1);
      expect(output).toContain(RULE);
      expect(output).toContain('"level":60');
      expect(existsSync(databasePath)).toBe(false);
      expect(readdirSync(dir)).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('fips-required-not-enabled', () => {
  const fipsOff = { fipsEnabled: () => false };
  const fipsOn = { fipsEnabled: () => true };
  const RULE = 'fips-required-not-enabled';

  function refusal(env: Record<string, string>, probe: { fipsEnabled: () => boolean }) {
    try {
      assertSafeStartup(loadConfig(env), probe);
    } catch (error) {
      if (error instanceof StartupCheckError) return error;
      throw error;
    }
    throw new Error(`expected assertSafeStartup to refuse ${JSON.stringify(env)}`);
  }

  it('required with the probe off breaks only this rule, in local and hosted mode', () => {
    const local = refusal({ FIPS_MODE: 'required', DATABASE_URL: NO_TLS_DB }, fipsOff);
    expect(local.rules).toEqual([RULE]);
    expect(local.message).toContain(RULE);
    expect(local.message).toContain('crypto.getFips() is 0');
    expect(local.message).toContain('--enable-fips');
    expect(local.message).toContain('FIPS_MODE=off');

    const safeHosted = {
      HOSTED: 'true',
      SERVE_WEB: 'true',
      RAMPART_SECRET_KEY: SECRET_KEY,
      ...POSTGRES,
    };
    expect(refusal({ ...safeHosted, FIPS_MODE: 'required' }, fipsOff).rules).toEqual([RULE]);
  });

  it('is listed last, after every hosted rule', () => {
    const error = refusal(
      {
        HOSTED: 'true',
        RATE_LIMIT_MULTIPLIER: '5',
        LOG_LEVEL: 'trace',
        FIPS_MODE: 'required',
        ...POSTGRES,
      },
      fipsOff,
    );
    expect(error.rules).toEqual([
      'hosted-needs-serve-web',
      'hosted-real-rate-limits',
      'hosted-log-level',
      'hosted-needs-secret-key',
      RULE,
    ]);
    const at = error.rules.map((rule) => error.message.indexOf(rule));
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });

  it('the probe on, or FIPS_MODE off, passes', () => {
    const safeHosted = {
      HOSTED: 'true',
      SERVE_WEB: 'true',
      RAMPART_SECRET_KEY: SECRET_KEY,
      ...POSTGRES,
    };
    for (const env of [{ DATABASE_URL: NO_TLS_DB }, safeHosted]) {
      expect(() => {
        assertSafeStartup(loadConfig({ ...env, FIPS_MODE: 'required' }), fipsOn);
      }).not.toThrow();
      for (const off of [{}, { FIPS_MODE: 'off' }, { FIPS_MODE: '' }]) {
        expect(() => {
          assertSafeStartup(loadConfig({ ...env, ...off }), fipsOff);
        }).not.toThrow();
      }
    }
  });

  it('asks the probe only when FIPS is required, and by default asks crypto.getFips()', () => {
    let asked = 0;
    const counting = {
      fipsEnabled: () => {
        asked += 1;
        return false;
      },
    };
    assertSafeStartup(loadConfig({ DATABASE_URL: NO_TLS_DB }), counting);
    expect(asked).toBe(0);

    // No probe passed: the real one. On a Node without FIPS it refuses; with FIPS it passes.
    const required = loadConfig({ FIPS_MODE: 'required', DATABASE_URL: NO_TLS_DB });
    if (getFips() === 1) {
      expect(() => {
        assertSafeStartup(required);
      }).not.toThrow();
    } else {
      expect(() => {
        assertSafeStartup(required);
      }).toThrow(StartupCheckError);
    }
  });
});

describe('server refuses an unsafe hosted config before opening the database', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  /**
   * Runs the real entry file on a scratch folder: its database, files and key file all live there.
   * A server that wrongly starts is killed by the timeout.
   */
  function runServer(
    env: Record<string, string>,
    prepare?: (dir: string) => void,
    preload?: string,
  ) {
    const dir = mkdtempSync(join(tmpdir(), 'rampart-startup-'));
    dirs.push(dir);
    prepare?.(dir);
    const databasePath = join(dir, 'never.sqlite');
    // `preload` runs before the server, as an ES module from a data: URL.
    const preloads =
      preload === undefined
        ? []
        : ['--import', `data:text/javascript,${encodeURIComponent(preload)}`];
    const result = spawnSync(process.execPath, ['--import', 'tsx', ...preloads, 'src/server.ts'], {
      cwd: apiRoot,
      env: {
        PATH: process.env.PATH ?? '',
        SYSTEMROOT: process.env.SYSTEMROOT ?? '',
        API_PORT: '3221',
        DATABASE_PATH: databasePath,
        // Unreachable on purpose: each of these must stop before connecting.
        DATABASE_URL: NO_TLS_DB,
        STORAGE_PATH: join(dir, 'files'),
        SECRET_KEY_PATH: join(dir, 'rampart-secret.key'),
        ...env,
      },
      encoding: 'utf8',
      timeout: 60_000,
    });
    return { result, dir, databasePath, output: `${result.stdout}${result.stderr}` };
  }

  it('server refuses FIPS_MODE=required without FIPS crypto', { timeout: 120_000 }, ({ skip }) => {
    // Only meaningful on a Node without FIPS crypto, which is every standard build.
    skip(getFips() === 1, 'this Node is in FIPS mode, so FIPS_MODE=required starts');
    const { result, dir, databasePath, output } = runServer({
      FIPS_MODE: 'required',
      API_PORT: '3230',
    });
    expect(result.status, exitReport(result, output)).toBe(1);
    expect(output).toContain('fips-required-not-enabled');
    expect(output).toContain('"level":60');
    expect(existsSync(databasePath)).toBe(false);
    expect(readdirSync(dir)).toEqual([]);
  });

  it('server refuses a hosted database without TLS', { timeout: 120_000 }, () => {
    const { result, dir, databasePath, output } = runServer({
      HOSTED: 'true',
      SERVE_WEB: 'true',
      RAMPART_SECRET_KEY: SECRET_KEY,
      DATABASE_URL: NO_TLS_DB,
      ...S3_HTTPS,
      API_PORT: '3811',
    });
    expect(result.status, exitReport(result, output)).toBe(1);
    expect(output).toContain('hosted-database-tls');
    expect(output).toContain('"level":60');
    expect(output).not.toContain(DB_PASSWORD);
    expect(output).not.toContain(S3_HTTPS.S3_SECRET_ACCESS_KEY);
    expect(existsSync(databasePath)).toBe(false);
    expect(readdirSync(dir)).toEqual([]);
  });

  it('server refuses a hosted config without the S3 settings', { timeout: 120_000 }, () => {
    const hosted = { HOSTED: 'true', SERVE_WEB: 'true', RAMPART_SECRET_KEY: SECRET_KEY };
    // None of the S3_ settings, with Postgres over TLS or with no DATABASE_URL at all: the rule.
    for (const db of [{ DATABASE_URL: TLS_DB }, { DATABASE_URL: '' }]) {
      const label = JSON.stringify(db);
      const { result, dir, databasePath, output } = runServer({ ...hosted, ...db });
      expect(result.status, exitReport(result, output)).toBe(1);
      expect(output, label).toContain(
        'hosted-needs-object-store: HOSTED=true needs the S3_ settings; a hosted app never keeps files in STORAGE_PATH',
      );
      expect(output, label).toContain('"level":60');
      expect(output, label).not.toContain(DB_PASSWORD);
      expect(existsSync(databasePath), label).toBe(false);
      expect(readdirSync(dir), label).toEqual([]);
    }
    // Three of the four: the missing one, by name, and never the secret.
    for (const missing of [
      'S3_ENDPOINT',
      'S3_BUCKET',
      'S3_ACCESS_KEY_ID',
      'S3_SECRET_ACCESS_KEY',
    ]) {
      const { result, dir, output } = runServer({
        ...hosted,
        DATABASE_URL: TLS_DB,
        ...S3_HTTPS,
        [missing]: '',
      });
      expect(result.status, exitReport(result, output)).toBe(1);
      expect(output, missing).toContain('ConfigError');
      expect(output, missing).toContain(`${missing} must be set with the other S3_ settings`);
      expect(output, missing).not.toContain(S3_HTTPS.S3_SECRET_ACCESS_KEY);
      expect(output, missing).not.toContain(DB_PASSWORD);
      expect(readdirSync(dir), missing).toEqual([]);
    }
  });

  it('HOSTED=true without SERVE_WEB exits 1, names the rule and creates no database', () => {
    const { result, dir, databasePath, output } = runServer({ HOSTED: 'true' });
    expect(result.status, exitReport(result, output)).toBe(1);
    expect(output).toContain('hosted-needs-serve-web');
    expect(output).toContain('"level":60');
    expect(existsSync(databasePath)).toBe(false);
    expect(readdirSync(dir)).toEqual([]);
  }, 120_000);

  /** Says on stderr each time process.exit is called, then calls it. */
  const WATCH_EXIT = `
    const exit = process.exit.bind(process);
    process.exit = (code) => {
      process.stderr.write('process.exit(' + String(code) + ') called\\n');
      return exit(code);
    };
  `;

  // process.exit shuts Node's V8 platform down while the isolate still runs, and a background
  // compile job waiting for a garbage collection then never ends: on Linux a refused start now
  // and then hung after its fatal line. A server that fails to start ends on its own instead.
  it(
    'a refused start ends with status 1 without calling process.exit',
    { timeout: 120_000 },
    () => {
      const { result, output } = runServer({ HOSTED: 'true' }, undefined, WATCH_EXIT);
      expect(result.status, exitReport(result, output)).toBe(1);
      expect(output).toContain('api failed to start');
      expect(output).not.toContain('process.exit(');
    },
  );

  it(
    'a refused start that leaves a handle open still exits 1, by process.exit',
    { timeout: 120_000 },
    () => {
      // A timer that would keep the process alive for a minute.
      const holdOpen = `${WATCH_EXIT}\nsetInterval(() => undefined, 60_000);`;
      const { result, output } = runServer({ HOSTED: 'true' }, undefined, holdOpen);
      expect(result.status, exitReport(result, output)).toBe(1);
      expect(output).toContain('api failed to start');
      expect(output).toContain('process.exit(1) called');
    },
  );
});

describe('server refuses a bad key before opening the database', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it('a corrupt key file exits 1 naming the file, leaves it alone and creates no database', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rampart-startup-key-'));
    dirs.push(dir);
    const keyPath = join(dir, 'rampart-secret.key');
    const corrupt = `${'ab12'.repeat(15)}xyz
`;
    writeFileSync(keyPath, corrupt);
    const databasePath = join(dir, 'never.sqlite');
    const result = spawnSync(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
      cwd: apiRoot,
      env: {
        PATH: process.env.PATH ?? '',
        SYSTEMROOT: process.env.SYSTEMROOT ?? '',
        API_PORT: '3221',
        DATABASE_PATH: databasePath,
        // Unreachable on purpose: a bad key must stop the server before it connects.
        DATABASE_URL: NO_TLS_DB,
        STORAGE_PATH: join(dir, 'files'),
        SECRET_KEY_PATH: keyPath,
      },
      encoding: 'utf8',
      timeout: 60_000,
    });
    const output = `${result.stdout}${result.stderr}`;
    expect(result.status, exitReport(result, output)).toBe(1);
    expect(output).toContain('"level":60');
    expect(output).toContain('SecretKeyFileError');
    // JSON log lines escape the path's backslashes on Windows.
    expect(output).toContain(JSON.stringify(keyPath).slice(1, -1));
    expect(output).not.toContain(corrupt.trim());
    expect(existsSync(databasePath)).toBe(false);
    expect(readdirSync(dir)).toEqual(['rampart-secret.key']);
    expect(readFileSync(keyPath, 'utf8')).toBe(corrupt);
  }, 120_000);
});

describe('server checks its bucket at startup', () => {
  const BUCKET = 'rampart-startup';
  const KEY_ID = 'AKSTARTUPKEY';
  const dirs: string[] = [];
  const servers: Server[] = [];
  afterEach(async () => {
    for (const server of servers.splice(0)) {
      server.closeAllConnections();
      await new Promise<void>((done) => {
        server.close(() => {
          done();
        });
      });
    }
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  /** A stand-in bucket that answers `status` to everything and records each request. */
  async function startBucket(status: number) {
    const seen: string[] = [];
    const server = createServer((request, response) => {
      const signed = (request.headers.authorization ?? '').startsWith(
        `AWS4-HMAC-SHA256 Credential=${KEY_ID}/`,
      );
      seen.push(`${request.method ?? ''} ${request.url ?? ''}${signed ? ' signed' : ''}`);
      request.resume();
      response.writeHead(status, { 'content-length': '0' });
      response.end();
    });
    servers.push(server);
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const { port } = server.address() as AddressInfo;
    const env = {
      S3_ENDPOINT: `http://127.0.0.1:${String(port)}`,
      S3_BUCKET: BUCKET,
      S3_ACCESS_KEY_ID: KEY_ID,
      S3_SECRET_ACCESS_KEY: S3_HTTPS.S3_SECRET_ACCESS_KEY,
      S3_REGION: 'us-east-1',
    };
    return { seen, env };
  }

  /**
   * The real entry file, in local mode on a scratch folder, without blocking this process, so the
   * stand-in bucket can answer it. Its database is unreachable on purpose; a server that wrongly
   * starts is killed after a minute.
   */
  async function runServer(env: Record<string, string>, prepare?: (dir: string) => void) {
    const dir = mkdtempSync(join(tmpdir(), 'rampart-startup-s3-'));
    dirs.push(dir);
    prepare?.(dir);
    const child = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
      cwd: apiRoot,
      env: {
        PATH: process.env.PATH ?? '',
        SYSTEMROOT: process.env.SYSTEMROOT ?? '',
        API_PORT: '3221',
        DATABASE_PATH: join(dir, 'never.sqlite'),
        DATABASE_URL: NO_TLS_DB,
        RAMPART_SECRET_KEY: SECRET_KEY,
        STORAGE_PATH: join(dir, 'files'),
        SECRET_KEY_PATH: join(dir, 'rampart-secret.key'),
        ...env,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const chunks: string[] = [];
    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => chunks.push(chunk.toString()));
    const timer = setTimeout(() => child.kill(), 60_000);
    try {
      const exit = await new Promise<ServerExit>((done) => {
        // A spawn error ends it too, reported with the exit rather than thrown past it.
        child.once('error', (error) => {
          done({ status: null, signal: null, error });
        });
        child.once('close', (status, signal) => {
          done({ status, signal });
        });
      });
      return { ...exit, dir, output: chunks.join('') };
    } finally {
      clearTimeout(timer);
    }
  }

  /** What no startup output may hold: the credentials and a signature. */
  const SECRETS = [DB_PASSWORD, S3_HTTPS.S3_SECRET_ACCESS_KEY, 'Signature='];
  /** What a server that tried its database logs: the refusal and the database's port. */
  const REACHED_DATABASE = ['ECONNREFUSED', '5999'];

  /**
   * Where a server's log would name its database had it tried to reach it: each JSON line's
   * message and error. Never its `time` (epoch ms, which holds any digits) or its pid.
   */
  function messagesOf(output: string): string {
    return output
      .split(/\r?\n/)
      .filter((line) => line.trim() !== '')
      .map((line) => {
        try {
          const parsed = JSON.parse(line) as Record<string, unknown>;
          return JSON.stringify([parsed.msg, parsed.err]);
        } catch {
          // A line that isn't the logger's counts whole.
          return line;
        }
      })
      .join('\n');
  }

  it('server checks its bucket before it opens the database', { timeout: 120_000 }, async () => {
    // A line whose clock happens to read ...5999... names no database.
    expect(
      messagesOf('{"level":30,"time":1764599912345,"pid":45999,"msg":"file store opened"}\n'),
    ).not.toContain('5999');

    // A bucket that answers 503: the check is tried 3 times, each signed, then the server exits 1
    // naming the ObjectStoreError and the bucket, and never reaches the database.
    const down = await startBucket(503);
    const failed = await runServer(down.env);
    expect(failed.status, exitReport(failed, failed.output)).toBe(1);
    expect(down.seen).toEqual(Array<string>(3).fill(`HEAD /${BUCKET} signed`));
    expect(failed.output).toContain('"level":60');
    expect(failed.output).toContain('"type":"ObjectStoreError"');
    expect(failed.output).toContain(
      `S3 check of bucket ${BUCKET} failed: HTTP 503 after 3 attempts`,
    );
    for (const absent of SECRETS) expect(failed.output, absent).not.toContain(absent);
    for (const absent of REACHED_DATABASE) {
      expect(messagesOf(failed.output), absent).not.toContain(absent);
    }
    // Nothing made: no STORAGE_PATH, no database file, no key file.
    expect(readdirSync(failed.dir)).toEqual([]);

    // A refusal, such as 403 for a wrong key, is final: one HEAD.
    const refusing = await startBucket(403);
    const refused = await runServer(refusing.env);
    expect(refused.status, exitReport(refused, refused.output)).toBe(1);
    expect(refusing.seen).toEqual([`HEAD /${BUCKET} signed`]);
    expect(refused.output).toContain(
      `S3 check of bucket ${BUCKET} failed: HTTP 403 after 1 attempt`,
    );
    for (const absent of SECRETS) expect(refused.output, absent).not.toContain(absent);
    for (const absent of REACHED_DATABASE) {
      expect(messagesOf(refused.output), absent).not.toContain(absent);
    }
    expect(readdirSync(refused.dir)).toEqual([]);

    // A bucket that answers 200: one HEAD, and only then the database, which isn't there.
    const up = await startBucket(200);
    const opened = await runServer(up.env);
    expect(opened.status, exitReport(opened, opened.output)).toBe(1);
    expect(up.seen).toEqual([`HEAD /${BUCKET} signed`]);
    expect(opened.output).toContain('ECONNREFUSED');
    expect(opened.output).not.toContain('ObjectStoreError');
    for (const absent of SECRETS) expect(opened.output, absent).not.toContain(absent);
    expect(readdirSync(opened.dir)).toEqual([]);
  });

  it(
    'server checks its bucket after the startup rules and the key',
    { timeout: 120_000 },
    async () => {
      const bucket = await startBucket(200);
      // A broken startup rule (no DATABASE_URL) stops it first, and so does a corrupt key file
      // (no RAMPART_SECRET_KEY): neither sends anything to the bucket.
      const unsafe = await runServer({ ...bucket.env, DATABASE_URL: '' });
      expect(unsafe.status, exitReport(unsafe, unsafe.output)).toBe(1);
      expect(unsafe.output).toContain('database-url-required');
      const keyless = await runServer({ ...bucket.env, RAMPART_SECRET_KEY: '' }, (dir) => {
        writeFileSync(join(dir, 'rampart-secret.key'), 'not a key at all');
      });
      expect(keyless.status, exitReport(keyless, keyless.output)).toBe(1);
      expect(keyless.output).toContain('SecretKeyFileError');
      expect(bucket.seen).toEqual([]);
      // With the rules met and the key read, the check runs.
      const safe = await runServer(bucket.env);
      expect(safe.status, exitReport(safe, safe.output)).toBe(1);
      expect(bucket.seen).toEqual([`HEAD /${BUCKET} signed`]);
    },
  );
});

describePg('local mode still migrates at start', () => {
  const dirs: string[] = [];
  const databases: ScratchDatabase[] = [];
  afterEach(async () => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
    for (const database of databases.splice(0)) await database.drop();
  });

  it('local mode still migrates at start', { timeout: 120_000 }, async () => {
    // An empty database: the local start migrates it and chains it, as before installed mode.
    const database = await createScratchDatabase(pgTestUrl() ?? '', 'localstart');
    databases.push(database);
    const dir = mkdtempSync(join(tmpdir(), 'rampart-startup-local-'));
    dirs.push(dir);
    const env: Record<string, string> = {
      PATH: process.env.PATH ?? '',
      SYSTEMROOT: process.env.SYSTEMROOT ?? '',
      API_PORT: '3250',
      DATABASE_URL: database.url,
      STORAGE_PATH: join(dir, 'files'),
      SECRET_KEY_PATH: join(dir, 'rampart-secret.key'),
    };
    // The new key's lock reads its ACL through a scratch file in the temp folder.
    for (const name of ['TEMP', 'TMP', 'TMPDIR']) {
      const value = process.env[name];
      if (value !== undefined) env[name] = value;
    }
    const child = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
      cwd: apiRoot,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const chunks: string[] = [];
    const output = () => chunks.join('');
    const exited = new Promise<ServerExit>((done) => {
      child.once('error', (error) => {
        done({ status: null, signal: null, error });
      });
      child.once('close', (status, signal) => {
        done({ status, signal });
      });
    });
    child.stderr.on('data', (chunk: Buffer) => chunks.push(chunk.toString()));
    const listened = await new Promise<boolean>((done) => {
      const timer = setTimeout(() => {
        done(false);
      }, 60_000);
      child.stdout.on('data', (chunk: Buffer) => {
        chunks.push(chunk.toString());
        if (output().includes('Server listening')) {
          clearTimeout(timer);
          done(true);
        }
      });
      void exited.then(() => {
        clearTimeout(timer);
        done(false);
      });
    });
    child.kill();
    const exit = await exited;
    expect(listened, exitReport(exit, output())).toBe(true);

    const ready = output()
      .split(/\r?\n/)
      .filter((line) => line.startsWith('{'))
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .find((line) => line.msg === 'database ready');
    expect(ready, output()).toMatchObject({ mode: 'local', tls: false });
    const journal = JSON.parse(
      readFileSync(join(apiRoot, 'db', 'pg', 'migrations', 'meta', '_journal.json'), 'utf8'),
    ) as { entries: unknown[] };
    const sql = postgres(database.url, { max: 1, onnotice: () => undefined });
    try {
      const [applied] = await sql<{ n: number }[]>`
        select count(*)::int as n from drizzle.__drizzle_migrations`;
      expect(applied?.n).toBe(journal.entries.length);
    } finally {
      await sql.end({ timeout: 5 });
    }
  });
});
