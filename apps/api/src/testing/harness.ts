import { randomBytes } from 'node:crypto';
import { and, eq, isNull, max } from 'drizzle-orm';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { openDb, type DbHandle } from '../../db/client';
import { createMemoryStore, type MemoryFileStore } from '../../storage';
import { buildApp } from '../app';
import { sessionCookieName } from '../auth/cookie';
import { base32Decode } from '../auth/mfa/base32';
import { totpAt } from '../auth/mfa/totp';
import { tokenDigest } from '../auth/sessions';
import { loadConfig, type Config, type LogLevel } from '../config';
import {
  CSRF_HEADER,
  SESSION_COOKIE,
  mfaEnrollmentResponseSchema,
  sessionResponseSchema,
  type SessionUser,
} from '../contract';
import { first, migrateDatabase, writeTx, type AppDb, type AppTx } from '../db';
import { auditEvent, evidenceItem, evidenceVersion, session, user } from '../db/tables';
import { decryptSecret, deriveKeys, encryptSecret, type DerivedKeys } from '../security/secrets';

/** The admin `setupAdmin()` creates unless told otherwise. */
export const ADMIN = {
  email: 'admin@example.com',
  displayName: 'Ada Admin',
  password: 'correct horse battery',
} as const;

/** `RAMPART_SECRET_KEY` for every harness app unless `env` overrides it: a test key only. */
export const HARNESS_SECRET_KEY = '0123456789abcdef'.repeat(4);

/**
 * The TOTP secret (base32) `setupAdmin()` and `signIn()` enroll an unenrolled user with, so
 * suites get a full session. Test fixture: RFC 6238's published secret ("12345678901234567890").
 */
// nosemgrep: generic.secrets.security.detected-generic-secret.detected-generic-secret
export const HARNESS_MFA_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

/** Where every harness clock starts. */
export const START = new Date('2026-11-23T09:00:00.000Z');

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface RequestOptions {
  /** Sent as JSON with `content-type: application/json`. */
  body?: unknown;
  /**
   * Sent exactly as given, with no content type of its own: set one in `headers`. Wins over
   * `body`, for sending any bytes with any content type.
   */
  rawBody?: string | Uint8Array;
  /** Extra headers; `null` removes one the client would send (e.g. the CSRF header). */
  headers?: Record<string, string | null>;
}

/**
 * A browser stand-in: it keeps the session cookie the api sets and sends the CSRF token it was
 * given on every request, as the web app does.
 */
export interface Client {
  request(method: Method, url: string, options?: RequestOptions): Promise<LightMyRequestResponse>;
  get(url: string, options?: RequestOptions): Promise<LightMyRequestResponse>;
  post(url: string, body?: unknown, options?: RequestOptions): Promise<LightMyRequestResponse>;
  put(url: string, body?: unknown, options?: RequestOptions): Promise<LightMyRequestResponse>;
  patch(url: string, body?: unknown, options?: RequestOptions): Promise<LightMyRequestResponse>;
  delete(url: string, options?: RequestOptions): Promise<LightMyRequestResponse>;
  /**
   * POSTs `bytes` as `application/octet-stream`, with the name in `x-file-name` as
   * `encodeURIComponent(fileName)`; `null` omits the header. Cookie and CSRF go as usual, and
   * `options.headers` can still override or drop any header.
   */
  upload(
    url: string,
    bytes: Uint8Array,
    fileName: string | null,
    options?: Omit<RequestOptions, 'body' | 'rawBody'>,
  ): Promise<LightMyRequestResponse>;
  /** The session cookie's value, or null when the api cleared it or never set one. */
  cookie: string | null;
  csrfToken: string | null;
  user: SessionUser | null;
}

export interface Clock {
  now(): Date;
  set(at: Date): void;
  /** Moves the clock forward by `ms` milliseconds. */
  advance(ms: number): void;
}

export interface Harness {
  app: FastifyInstance;
  /** The config the app was built with, env overrides applied. */
  config: Config;
  /** The app's file store: a fresh memory store unless one was passed in. */
  store: MemoryFileStore;
  db: AppDb;
  /** The raw SQLite handle (engine-specific: suites use the helpers below instead). */
  handle: DbHandle;
  clock: Clock;
  /** Every log line the app wrote, parsed. */
  logs: Record<string, unknown>[];
  /** The keys the app seals MFA secrets and recovery codes with. */
  keys: DerivedKeys;
  /** A client with no session. */
  client(): Client;
  /**
   * Runs first-run setup and returns the signed-in admin's client, enrolled in MFA as `signIn`
   * describes unless `{ mfa: 'as_stored' }`.
   */
  setupAdmin(
    admin?: { email?: string; displayName?: string; password?: string },
    options?: Pick<SignInOptions, 'mfa'>,
  ): Promise<Client>;
  /**
   * Signs in and returns the client; throws unless the api answers 200. It first clears the
   * user's `must_change_password` in the DB, so suites get a working session from an
   * admin-set (temporary) password; `{ temporary: true }` keeps the flag. After the api answers,
   * an unenrolled user is enrolled in the DB with `HARNESS_MFA_SECRET` and the new session is
   * made not MFA-pending, so it is a full one; `{ mfa: 'as_stored' }` skips both.
   */
  signIn(email: string, password: string, options?: SignInOptions): Promise<Client>;
  /** The TOTP code for the user's stored secret at `at` (the harness clock by default). */
  totp(email: string, at?: Date): Promise<string>;
  /**
   * Stores a file version on an evidence item as an upload from before the content guard did:
   * the bytes go into the store and the row is inserted directly, so no check runs and no audit
   * event is written. It is the item creator's, at the harness clock. Returns the version number.
   */
  seedFileVersion(input: SeedFileVersion): Promise<number>;
  /**
   * A restart: closes this app (not the database) and gives a new app on the same database,
   * store, clock and keys, with the same options and its own `logs`. The database closes when
   * the last harness on it closes.
   */
  reopen(): Promise<Harness>;
  /** Leaves the database with no assessment (and so nothing that belongs to one), for 404 checks. */
  removeAssessments(): Promise<void>;
  /**
   * Changes stored audit event `id` past the append-only guard, as someone with direct database
   * access could, in one transaction; the guard is on again after.
   */
  tamperAudit(id: number, set: AuditTamper): Promise<void>;
  /** Deletes audit event `id` past the append-only guard, in one transaction; the guard stays on. */
  deleteAuditEvent(id: number): Promise<void>;
  /**
   * Records the id of every UPDATE on audit_event from now on; the returned function reads them,
   * in the order they ran (rolled-back ones are not kept).
   */
  watchAuditUpdates(): Promise<() => Promise<number[]>>;
  /** Makes any UPDATE of audit event `id` fail with `message` until the returned undo runs. */
  failAuditUpdate(id: number, message: string): Promise<() => Promise<void>>;
  /** Closes the database under the running app, for the "database is down" checks. */
  closeDatabase(): Promise<void>;
  /** Closes the app, and the database if no other harness on it is open. A repeat does nothing. */
  close(): Promise<void>;
}

/** The stored columns `tamperAudit` may set. */
export type AuditTamper = Partial<Omit<typeof auditEvent.$inferSelect, 'id'>>;

export interface SeedFileVersion {
  evidenceItemId: string;
  bytes: Uint8Array;
  fileName: string;
}

export interface SignInOptions {
  /** Keep `must_change_password` as the DB has it, so the session is gated. */
  temporary?: boolean;
  /** `as_stored`: leave the user's MFA and the session's `mfa_pending` as the api left them. */
  mfa?: 'as_stored';
}

export interface HarnessOptions {
  /** Defaults to `info`, captured in `logs`. An `env.LOG_LEVEL` wins over it. */
  logLevel?: LogLevel;
  /**
   * Merged over the harness's env (`DATABASE_PATH=:memory:`, `RATE_LIMIT_MULTIPLIER=1000` so
   * suites don't trip limits, `RAMPART_SECRET_KEY=HARNESS_SECRET_KEY`) before `loadConfig`.
   * Rate-limit tests pass `{ RATE_LIMIT_MULTIPLIER: '1' }`; hosted tests pass `{ HOSTED: 'true' }`;
   * `{ RAMPART_SECRET_KEY: '' }` runs the app on a random in-memory key.
   */
  env?: Record<string, string>;
  start?: Date;
  store?: MemoryFileStore;
}

/** The name header the upload protocol uses (K2's `FILE_NAME_HEADER`). */
const FILE_NAME_HEADER = 'x-file-name';

const COOKIE_VALUE = /^[^=]+=([^;]*)/;

function cookieFrom(
  response: LightMyRequestResponse,
  name: string,
  current: string | null,
): string | null {
  const header = response.headers['set-cookie'];
  const lines = header === undefined ? [] : Array.isArray(header) ? header : [header];
  let cookie = current;
  for (const line of lines) {
    if (!line.startsWith(`${name}=`)) continue;
    const value = COOKIE_VALUE.exec(line)?.[1] ?? '';
    const cleared =
      value === '' || /Max-Age=0\b/i.test(line) || /Expires=Thu, 01 Jan 1970/i.test(line);
    cookie = cleared ? null : value;
  }
  return cookie;
}

/** What every harness on one database shares: `reopen` hands it to the next app. */
interface Shared {
  handle: DbHandle;
  store: MemoryFileStore;
  clock: Clock;
  config: Config;
  masterKey: Buffer;
  keys: DerivedKeys;
  options: HarnessOptions;
  /** Harnesses on this database not yet closed. */
  open: number;
}

/** A fresh app on a migrated in-memory DB with a clock the test sets. */
export async function createHarness(options: HarnessOptions = {}): Promise<Harness> {
  const store = options.store ?? createMemoryStore();
  const handle = openDb(':memory:');
  await migrateDatabase(handle.db);
  let current = new Date((options.start ?? START).getTime());
  const clock: Clock = {
    now: () => new Date(current.getTime()),
    set: (at) => {
      current = new Date(at.getTime());
    },
    advance: (ms) => {
      current = new Date(current.getTime() + ms);
    },
  };
  const config = loadConfig({
    DATABASE_PATH: ':memory:',
    LOG_LEVEL: options.logLevel ?? 'info',
    RATE_LIMIT_MULTIPLIER: '1000',
    RAMPART_SECRET_KEY: HARNESS_SECRET_KEY,
    ...options.env,
  });
  // The harness holds the master key, so it can seal the secrets it enrolls under the app's keys.
  const masterKey =
    config.secretKeyHex === null ? randomBytes(32) : Buffer.from(config.secretKeyHex, 'hex');
  const keys = deriveKeys(masterKey);
  return harnessOn({ handle, store, clock, config, masterKey, keys, options, open: 0 });
}

/** A new app, with its own logs, on the shared database. */
function harnessOn(shared: Shared): Harness {
  const { handle, store, clock, config, masterKey, keys } = shared;
  shared.open += 1;
  const logs: Record<string, unknown>[] = [];
  // The client keeps whichever session cookie the app's mode uses.
  const cookieName = sessionCookieName(config);
  const app = buildApp({
    config,
    db: handle.db,
    now: () => clock.now(),
    secretKey: masterKey,
    store,
    logStream: {
      write(line: string) {
        logs.push(JSON.parse(line) as Record<string, unknown>);
      },
    },
  });

  function client(): Client {
    const self: Client = {
      cookie: null,
      csrfToken: null,
      user: null,
      async request(method, url, { body, rawBody, headers = {} } = {}) {
        const sent: Record<string, string> = {};
        if (self.cookie !== null) sent.cookie = `${cookieName}=${self.cookie}`;
        if (self.csrfToken !== null) sent[CSRF_HEADER] = self.csrfToken;
        const payload = payloadOf(body, rawBody);
        if (rawBody === undefined && body !== undefined) sent['content-type'] = 'application/json';
        for (const [name, value] of Object.entries(headers)) {
          if (value === null) Reflect.deleteProperty(sent, name);
          else sent[name] = value;
        }
        const response = await app.inject({
          method,
          url,
          headers: sent,
          ...(payload === undefined ? {} : { payload }),
        });
        self.cookie = cookieFrom(response, cookieName, self.cookie);
        if (self.cookie === null) {
          self.csrfToken = null;
          self.user = null;
        }
        const parsed = sessionResponseSchema.safeParse(safeJson(response.body));
        if (response.statusCode < 300 && parsed.success) {
          self.csrfToken = parsed.data.csrfToken;
          self.user = parsed.data.user;
        }
        return response;
      },
      get: (url, opts) => self.request('GET', url, opts),
      post: (url, body, opts) => self.request('POST', url, { ...opts, body }),
      put: (url, body, opts) => self.request('PUT', url, { ...opts, body }),
      patch: (url, body, opts) => self.request('PATCH', url, { ...opts, body }),
      delete: (url, opts) => self.request('DELETE', url, opts),
      upload: (url, bytes, fileName, opts = {}) =>
        self.request('POST', url, {
          ...opts,
          rawBody: bytes,
          headers: {
            'content-type': 'application/octet-stream',
            ...(fileName === null ? {} : { [FILE_NAME_HEADER]: encodeURIComponent(fileName) }),
            ...opts.headers,
          },
        }),
    };
    return self;
  }

  /** Enrolls the client's user with `HARNESS_MFA_SECRET` if unenrolled; its session is made full. */
  async function completeMfa(c: Client): Promise<void> {
    const { user: signedIn, cookie } = c;
    if (signedIn === null || cookie === null) throw new Error('the api left no session');
    const userId = signedIn.id;
    await writeTx(handle.db, async (tx) => {
      await tx
        .update(user)
        .set({
          mfaSecretEnc: encryptSecret(keys.mfaSecret, HARNESS_MFA_SECRET, `user:${userId}`),
          mfaLastStep: null,
          mfaEnrolledAt: clock.now().toISOString(),
        })
        .where(and(eq(user.id, userId), isNull(user.mfaEnrolledAt)));
      await tx
        .update(session)
        .set({ mfaPending: false })
        .where(eq(session.id, tokenDigest(cookie)));
    });
  }

  async function setupAdmin(
    admin: { email?: string; displayName?: string; password?: string } = {},
    options: Pick<SignInOptions, 'mfa'> = {},
  ) {
    const c = client();
    const response = await c.post('/api/setup', { ...ADMIN, ...admin });
    if (response.statusCode !== 201) {
      throw new Error(`setup answered ${String(response.statusCode)}: ${response.body}`);
    }
    if (options.mfa !== 'as_stored') await completeMfa(c);
    return c;
  }

  async function totp(email: string, at: Date = clock.now()): Promise<string> {
    const row = first(
      await handle.db
        .select({ id: user.id, enc: user.mfaSecretEnc })
        .from(user)
        .where(eq(user.email, email.trim().toLowerCase()))
        .limit(1),
    );
    if (row === undefined || row.enc === null) throw new Error(`no stored MFA secret for ${email}`);
    const secret = decryptSecret(keys.mfaSecret, row.enc, `user:${row.id}`);
    return totpAt(base32Decode(secret), at);
  }

  async function signIn(email: string, password: string, options: SignInOptions = {}) {
    if (options.temporary !== true) {
      // Emails are stored trimmed and lowercased.
      const stored = email.trim().toLowerCase();
      await writeTx(handle.db, async (tx) => {
        await tx.update(user).set({ mustChangePassword: false }).where(eq(user.email, stored));
      });
    }
    const c = client();
    const response = await c.post('/api/session', { email, password });
    if (response.statusCode !== 200) {
      throw new Error(`sign-in answered ${String(response.statusCode)}: ${response.body}`);
    }
    if (options.mfa !== 'as_stored') await completeMfa(c);
    return c;
  }

  async function seedFileVersion({ evidenceItemId, bytes, fileName }: SeedFileVersion) {
    const item = first(
      await handle.db
        .select({ createdBy: evidenceItem.createdBy })
        .from(evidenceItem)
        .where(eq(evidenceItem.id, evidenceItemId))
        .limit(1),
    );
    if (item === undefined) throw new Error(`no evidence item ${evidenceItemId}`);
    const stored = await store.put(bytes);
    return writeTx(handle.db, async (tx) => {
      const newest = first(
        await tx
          .select({ version: max(evidenceVersion.version) })
          .from(evidenceVersion)
          .where(eq(evidenceVersion.evidenceId, evidenceItemId)),
      );
      const version = (newest?.version ?? 0) + 1;
      await tx.insert(evidenceVersion).values({
        evidenceId: evidenceItemId,
        version,
        containsCui: false,
        fileName,
        size: stored.size,
        sha256: stored.sha256,
        storageKey: stored.key,
        createdBy: item.createdBy,
        createdAt: clock.now().toISOString(),
      });
      return version;
    });
  }

  /**
   * Runs `fn` in one write transaction with the named audit guard trigger dropped, and puts the
   * trigger back, as it was defined, before the commit (a rollback restores it too).
   */
  async function bypassAuditGuard(
    which: 'update' | 'delete',
    fn: (tx: AppTx) => Promise<unknown>,
  ): Promise<void> {
    const name = `audit_event_no_${which}`;
    await writeTx(handle.db, async (tx) => {
      const trigger = handle.sqlite
        .prepare("select sql from sqlite_master where type = 'trigger' and name = ?")
        .get(name) as { sql: string } | undefined;
      if (trigger === undefined) throw new Error(`no trigger ${name}`);
      handle.sqlite.exec(`DROP TRIGGER ${name}`);
      try {
        await fn(tx);
      } finally {
        handle.sqlite.exec(trigger.sql);
      }
    });
  }

  let closed = false;
  async function closeApp(): Promise<void> {
    if (closed) return;
    closed = true;
    await app.close();
    shared.open -= 1;
    if (shared.open === 0 && handle.sqlite.open) handle.sqlite.close();
  }

  return {
    app,
    config,
    store,
    db: handle.db,
    handle,
    clock,
    logs,
    keys,
    client,
    setupAdmin,
    signIn,
    totp,
    seedFileVersion,
    async reopen() {
      if (closed) throw new Error('this harness is closed');
      // The new app counts as open first, so closing this one keeps the database.
      const next = harnessOn(shared);
      await closeApp();
      return next;
    },
    removeAssessments() {
      handle.sqlite.pragma('foreign_keys = OFF');
      try {
        handle.sqlite.exec('DELETE FROM assessment');
      } finally {
        handle.sqlite.pragma('foreign_keys = ON');
      }
      return Promise.resolve();
    },
    tamperAudit: (id, set) =>
      bypassAuditGuard('update', (tx) =>
        tx.update(auditEvent).set(set).where(eq(auditEvent.id, id)),
      ),
    deleteAuditEvent: (id) =>
      bypassAuditGuard('delete', (tx) => tx.delete(auditEvent).where(eq(auditEvent.id, id))),
    watchAuditUpdates() {
      handle.sqlite.exec(`
        CREATE TEMP TABLE IF NOT EXISTS harness_seen_update (row_id INTEGER);
        DELETE FROM harness_seen_update;
        CREATE TEMP TRIGGER IF NOT EXISTS harness_watch_update AFTER UPDATE ON main.audit_event
        BEGIN INSERT INTO harness_seen_update VALUES (NEW.id); END;
      `);
      const read = handle.sqlite.prepare('select row_id from harness_seen_update order by rowid');
      return Promise.resolve(() =>
        Promise.resolve((read.all() as { row_id: number }[]).map((row) => row.row_id)),
      );
    },
    failAuditUpdate(id, message) {
      const name = `harness_fail_update_${String(id)}`;
      handle.sqlite.exec(`
        CREATE TEMP TRIGGER ${name} BEFORE UPDATE ON main.audit_event WHEN NEW.id = ${String(id)}
        BEGIN SELECT RAISE(ABORT, '${message.replaceAll("'", "''")}'); END;
      `);
      return Promise.resolve(() => {
        handle.sqlite.exec(`DROP TRIGGER IF EXISTS temp.${name}`);
        return Promise.resolve();
      });
    },
    closeDatabase() {
      if (handle.sqlite.open) handle.sqlite.close();
      return Promise.resolve();
    },
    close: closeApp,
  };
}

/** What `inject` sends: raw bytes as they are (only the view's own bytes), JSON as text. */
function payloadOf(body: unknown, rawBody: string | Uint8Array | undefined) {
  if (typeof rawBody === 'string') return rawBody;
  if (rawBody !== undefined) {
    return Buffer.from(rawBody.buffer, rawBody.byteOffset, rawBody.byteLength);
  }
  return body === undefined ? undefined : JSON.stringify(body);
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** A session's request headers, for suites that call `app.inject` themselves. */
export type SessionHeaders = Record<'cookie' | typeof CSRF_HEADER, string>;

/** Each email's TOTP secret, kept across apps (and restarts) by `signInThroughApi`. */
export type MfaSecrets = Map<string, Buffer>;

const TOTP_STEP_MS = 30_000;

/**
 * Setup or sign-in for suites that drive `buildApp` without the harness (the restart tests),
 * finishing the MFA step through the api as a user would. `enroll`: enroll and confirm, keeping
 * the new secret in `secrets` under the user's email. `challenge`: verify with the kept secret,
 * using the code of `at`'s step or, if that step was used, the next one's. Build those apps with
 * `RAMPART_SECRET_KEY: HARNESS_SECRET_KEY`, so a secret stored before a restart opens after it.
 * Throws when any step isn't a success. The full session's headers.
 */
export async function signInThroughApi(
  app: FastifyInstance,
  url: string,
  payload: unknown,
  options: { at: Date; secrets: MfaSecrets; cookieName?: string },
): Promise<SessionHeaders> {
  const name = options.cookieName ?? SESSION_COOKIE;
  const post = async (path: string, headers: SessionHeaders | null, body?: unknown) => {
    const response = await app.inject({
      method: 'POST',
      url: path,
      headers: {
        ...headers,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
    });
    return response;
  };
  const ok = (response: LightMyRequestResponse, what: string) => {
    if (response.statusCode >= 300) {
      throw new Error(`${what} answered ${String(response.statusCode)}: ${response.body}`);
    }
    return response;
  };
  const headersOf = (response: LightMyRequestResponse): SessionHeaders => {
    const cookie = response.cookies.find((item) => item.name === name)?.value ?? '';
    const { csrfToken } = sessionResponseSchema.parse(response.json());
    return { cookie: `${name}=${cookie}`, [CSRF_HEADER]: csrfToken ?? '' };
  };

  const signedIn = ok(await post(url, null, payload), url);
  const state = sessionResponseSchema.parse(signedIn.json());
  const email = state.user?.email ?? '';
  let headers = headersOf(signedIn);
  if (state.mfa === 'enroll') {
    const started = ok(await post('/api/session/mfa/enroll', headers), 'enroll');
    const secret = base32Decode(mfaEnrollmentResponseSchema.parse(started.json()).secret);
    const code = totpAt(secret, options.at);
    const confirmed = ok(
      await post('/api/session/mfa/enroll/confirm', headers, { code }),
      'enroll confirm',
    );
    options.secrets.set(email, secret);
    headers = headersOf(confirmed);
  } else if (state.mfa === 'challenge') {
    const secret = options.secrets.get(email);
    if (secret === undefined) throw new Error(`no TOTP secret kept for ${email}`);
    const next = new Date(options.at.getTime() + TOTP_STEP_MS);
    let verified = await post('/api/session/mfa/verify', headers, {
      code: totpAt(secret, options.at),
    });
    // The step was used already (a sign-in in the same 30 s): the next step's code is in window.
    if (verified.statusCode === 401) {
      verified = await post('/api/session/mfa/verify', headers, { code: totpAt(secret, next) });
    }
    headers = headersOf(ok(verified, 'verify'));
  }
  return headers;
}
