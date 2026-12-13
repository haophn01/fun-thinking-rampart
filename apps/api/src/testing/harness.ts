import { eq, sql } from 'drizzle-orm';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import type { MemoryFileStore } from '../../storage';
import { createOllamaClient, type OllamaClient } from '../ai/ollama';
import { buildApp } from '../app';
import { sessionCookieName } from '../auth/cookie';
import { base32Decode } from '../auth/mfa/base32';
import { totpAt } from '../auth/mfa/totp';
import { loadConfig, type Config, type LogLevel } from '../config';
import {
  CSRF_HEADER,
  SESSION_COOKIE,
  mfaEnrollmentResponseSchema,
  sessionResponseSchema,
  type SessionUser,
} from '../contract';
import { openPgDb, writeTx, type AppDb, type AppTx, type PgHandle } from '../db';
import { auditEvent } from '../db/tables';
import type {
  EngineAnswer,
  EngineRequest,
  EngineRunOptions,
  OpsRunners,
  RestoreTaskStart,
  UpdateFeedAnswer,
} from '../ops/runners';
import type { OpsMachine } from '../ops/status';
import type { DerivedKeys } from '../security/secrets';
import {
  createFakeScanner,
  createSettableAntivirus,
  type FakeScanner,
  type SettableAntivirus,
} from '../uploads/testing/fake-scanner';
import { ADMIN, HARNESS_SECRET_KEY, type Clock, type SeedFileVersion } from './fixtures';
import { HARNESS_SCHEMA } from './pg/databases';
import { createHarnessDb, type HarnessDb } from './pg/harness-db';

export {
  ADMIN,
  HARNESS_MFA_SECRET,
  HARNESS_SECRET_KEY,
  START,
  type Clock,
  type SeedFileVersion,
} from './fixtures';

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

export interface Harness {
  app: FastifyInstance;
  /** The config the app was built with, env overrides applied. */
  config: Config;
  /** The app's file store: a fresh memory store unless one was passed in. */
  store: MemoryFileStore;
  db: AppDb;
  /** This app's pool on the leased database (raw SQL: suites use the helpers below instead). */
  handle: PgHandle;
  /** The leased database's URL, for a second pool (`openPgDb(h.url)`) or a spawned process. */
  url: string;
  clock: Clock;
  /** Every log line the app wrote, parsed. */
  logs: Record<string, unknown>[];
  /** The keys the app seals MFA secrets and recovery codes with. */
  keys: DerivedKeys;
  /** The app's backup engine, restore task and update feed: fakes that record their calls. */
  ops: FakeOps;
  /**
   * Each address the harness's own Ollama client was asked for, in order. That client answers
   * nothing (every request rejects, so Ollama reads as not running). Stays empty when the suite
   * passed its own client: the fake behind it records its requests.
   */
  ollamaCalls: string[];
  /**
   * The app's upload scanner: a fake (EICAR bytes are a threat, anything else clean) whose
   * answers a suite can set and whose calls it records. Kept by `reopen`.
   */
  scanner: FakeScanner;
  /**
   * What the app reads about this PC's antivirus: a stub answering what `set` gave it, and until
   * then that nothing was read. Kept by `reopen`.
   */
  antivirus: SettableAntivirus;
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
   * A restart: closes this app (not the database) and gives a new app, on a new pool, on the
   * same database, store, clock and keys, with its own `logs`. `env` is merged over the options'
   * env, as a restart with a changed environment; the master key stays the harness's. The
   * database is released when the last harness on it closes.
   */
  reopen(options?: { env?: Record<string, string> }): Promise<Harness>;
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
  /** Makes every INSERT into audit_event fail with `message` until the returned undo runs. */
  failAuditInsert(message: string): Promise<() => Promise<void>>;
  /** Closes this app's pool under the running app, for the "database is down" checks. */
  closeDatabase(): Promise<void>;
  /** Closes the app, and the database if no other harness on it is open. A repeat does nothing. */
  close(): Promise<void>;
}

/** The stored columns `tamperAudit` may set. */
export type AuditTamper = Partial<Omit<typeof auditEvent.$inferSelect, 'id'>>;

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
   * Merged over the harness's env (`RATE_LIMIT_MULTIPLIER=1000` so suites don't trip limits,
   * `RAMPART_SECRET_KEY=HARNESS_SECRET_KEY`) before `loadConfig`; `DATABASE_URL` is always the
   * leased database's. Rate-limit tests pass `{ RATE_LIMIT_MULTIPLIER: '1' }`; hosted tests pass
   * `{ HOSTED: 'true' }`; `{ RAMPART_SECRET_KEY: '' }` runs the app on a random in-memory key.
   */
  env?: Record<string, string>;
  start?: Date;
  store?: MemoryFileStore;
  /**
   * The PC the status page checks, passed to `buildApp` (and kept by `reopen`). Omitted, a PC
   * that isn't Windows, so no suite runs the real probe by accident.
   */
  machine?: OpsMachine;
  /**
   * The backup engine, restore task and update feed the app gets (kept by `reopen`). Omitted, a
   * fresh `createFakeOps()`: nothing outside the app ever runs, and the schedule is off.
   */
  ops?: FakeOps;
  /**
   * Ollama for the app (kept by `reopen`): a client over a fake Ollama, say. Omitted, a client
   * whose every request rejects (Ollama not running) and is recorded in `ollamaCalls`, so no
   * suite reaches a real Ollama by accident.
   */
  ollama?: OllamaClient;
  /** The upload scanner (kept by `reopen`). Omitted, a fresh `createFakeScanner()`. */
  scanner?: FakeScanner;
  /** The antivirus facts (kept by `reopen`). Omitted, a fresh `createSettableAntivirus`. */
  antivirus?: SettableAntivirus;
}

/** How the fake engine answers one command. */
export type FakeEngineHandler = (
  request: EngineRequest,
  options: EngineRunOptions,
) => EngineAnswer | Promise<EngineAnswer>;

/**
 * Stand-ins for what the ops api runs outside itself (`deps.ops`). Each records its calls, and
 * answers as its `answer…` setter says. The engine keeps the real runner's one-at-a-time rule: a
 * command while one is unanswered is `busy`, and isn't recorded. The schedule is off.
 */
export interface FakeOps {
  runners: OpsRunners;
  /** Each engine command that ran, in order (a restore's secret included). */
  engineCalls: EngineRequest[];
  /** How many times the restore task was started. */
  restoreTaskStarts: number;
  /** The installed version each update check compared with, in order. */
  feedChecks: (string | null)[];
  /** The engine's answers from now on; by default every command is `not_set_up`. */
  answerEngine(handler: FakeEngineHandler): void;
  /** The restore task's answer from now on; by default it starts. */
  answerRestoreTask(answer: RestoreTaskStart): void;
  /** The update feed's answer from now on; by default `unavailable`. */
  answerFeed(answer: UpdateFeedAnswer): void;
}

/** A fresh set of fakes for one harness (and its restarts). */
export function createFakeOps(): FakeOps {
  let engine: FakeEngineHandler = (request) => ({
    ok: false,
    command: request.command,
    code: 'not_set_up',
    message: 'The harness has no backup engine.',
  });
  let task: RestoreTaskStart = { ok: true };
  let feed: UpdateFeedAnswer = { state: 'unavailable', latest: null, url: null };
  let running: EngineRequest['command'] | null = null;
  const fake: FakeOps = {
    engineCalls: [],
    restoreTaskStarts: 0,
    feedChecks: [],
    answerEngine: (handler) => {
      engine = handler;
    },
    answerRestoreTask: (answer) => {
      task = answer;
    },
    answerFeed: (answer) => {
      feed = answer;
    },
    runners: {
      scheduler: false,
      engine: {
        running: () => running,
        async run<R extends EngineRequest>(request: R, options: EngineRunOptions = {}) {
          if (running !== null) {
            return {
              ok: false,
              command: request.command,
              code: 'busy',
              message: 'Rampart is already working on a backup. Try again when it’s done.',
            };
          }
          running = request.command;
          fake.engineCalls.push(request);
          try {
            return (await engine(request, options)) as EngineAnswer<R['command']>;
          } finally {
            running = null;
          }
        },
      },
      restoreTask: {
        start() {
          fake.restoreTaskStarts += 1;
          return Promise.resolve(task);
        },
      },
      updateFeed: {
        check(installed) {
          fake.feedChecks.push(installed);
          return Promise.resolve(feed);
        },
      },
    },
  };
  return fake;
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
  base: HarnessDb;
  machine: OpsMachine;
  ops: FakeOps;
  ollama: OllamaClient;
  ollamaCalls: string[];
  scanner: FakeScanner;
  antivirus: SettableAntivirus;
  /** Harnesses on this database not yet closed. */
  open: number;
}

/**
 * The schema the DB helpers keep their triggers, functions and tables in. The next lease of the
 * database drops it (`resetDatabase`), and with it every trigger they put on audit_event, so no
 * helper outlives its harness, and closing one opens no connection of its own.
 */
const HELPER_SCHEMA = HARNESS_SCHEMA;

/** The harness's default PC: not Windows, so the status page never probes it. */
const NO_PROBE: OpsMachine = {
  platform: 'linux',
  runProbe: () => Promise.reject(new Error('the harness PC has no probe')),
};

/** The harness's default Ollama: each request is recorded in `calls`, then rejects. */
function unreachableOllama(calls: string[]): OllamaClient {
  return createOllamaClient({
    fetch: (url) => {
      calls.push(url);
      return Promise.reject(new Error('the harness has no Ollama'));
    },
  });
}

/** The harness's env defaults, `overrides` over them, then the leased database. */
function harnessEnv(options: HarnessOptions): Record<string, string> {
  return {
    LOG_LEVEL: options.logLevel ?? 'info',
    RATE_LIMIT_MULTIPLIER: '1000',
    RAMPART_SECRET_KEY: HARNESS_SECRET_KEY,
    ...options.env,
  };
}

/**
 * A fresh app on its own leased, migrated, empty Postgres database (`createHarnessDb`), with a
 * clock the test sets. Without TEST_DATABASE_URL it rejects, naming it. A bad env value throws
 * as the server's config would, before any database is leased.
 */
export async function createHarness(options: HarnessOptions = {}): Promise<Harness> {
  const env = harnessEnv(options);
  const { secretKeyHex } = loadConfig(env);
  const base = await createHarnessDb({
    ...(options.start === undefined ? {} : { start: options.start }),
    ...(options.store === undefined ? {} : { store: options.store }),
    secretKeyHex,
  });
  const ollamaCalls: string[] = [];
  return harnessOn(
    {
      base,
      open: 0,
      machine: options.machine ?? NO_PROBE,
      ops: options.ops ?? createFakeOps(),
      ollama: options.ollama ?? unreachableOllama(ollamaCalls),
      ollamaCalls,
      scanner: options.scanner ?? createFakeScanner(),
      antivirus: options.antivirus ?? createSettableAntivirus(() => base.clock.now()),
    },
    base.handle,
    env,
  );
}

/** A new app, with its own logs, on `handle` (a pool on the shared database). */
function harnessOn(shared: Shared, handle: PgHandle, env: Record<string, string>): Harness {
  const { base } = shared;
  const { store, clock, keys, url } = base;
  const config = loadConfig({ ...env, DATABASE_URL: url });
  shared.open += 1;
  const logs: Record<string, unknown>[] = [];
  // The client keeps whichever session cookie the app's mode uses.
  const cookieName = sessionCookieName(config);
  const app = buildApp({
    config,
    db: handle.db,
    machine: shared.machine,
    ops: shared.ops.runners,
    ollama: shared.ollama,
    scanner: shared.scanner,
    antivirus: shared.antivirus,
    now: () => clock.now(),
    secretKey: base.secretKey,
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
      async request(method, path, { body, rawBody, headers = {} } = {}) {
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
          url: path,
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
      get: (path, opts) => self.request('GET', path, opts),
      post: (path, body, opts) => self.request('POST', path, { ...opts, body }),
      put: (path, body, opts) => self.request('PUT', path, { ...opts, body }),
      patch: (path, body, opts) => self.request('PATCH', path, { ...opts, body }),
      delete: (path, opts) => self.request('DELETE', path, opts),
      upload: (path, bytes, fileName, opts = {}) =>
        self.request('POST', path, {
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
    await base.enrollForHarness(signedIn.id);
    await base.makeSessionFull(cookie);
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

  async function signIn(email: string, password: string, options: SignInOptions = {}) {
    if (options.temporary !== true) await base.clearMustChangePassword(email);
    const c = client();
    const response = await c.post('/api/session', { email, password });
    if (response.statusCode !== 200) {
      throw new Error(`sign-in answered ${String(response.statusCode)}: ${response.body}`);
    }
    if (options.mfa !== 'as_stored') await completeMfa(c);
    return c;
  }

  /**
   * Runs `fn` in one write transaction with the named audit guard trigger disabled; it is enabled
   * again before the commit, and a rollback restores it too (DDL is transactional on Postgres).
   */
  async function bypassAuditGuard(
    which: 'update' | 'delete' | 'truncate',
    fn: (tx: AppTx) => Promise<unknown>,
  ): Promise<void> {
    const trigger = sql.raw(`audit_event_no_${which}`);
    await writeTx(handle.db, async (tx) => {
      await tx.execute(sql`alter table audit_event disable trigger ${trigger}`);
      await fn(tx);
      await tx.execute(sql`alter table audit_event enable trigger ${trigger}`);
    });
  }

  /** Runs helper DDL in the helpers' schema, which the database's next lease drops. */
  async function helperDdl(statements: string): Promise<void> {
    await handle.sql.unsafe(`create schema if not exists ${HELPER_SCHEMA}; ${statements}`);
  }

  /** `text` as a SQL string literal. */
  const literal = (text: string) => `'${text.replaceAll("'", "''")}'`;

  let counter = 0;
  /** A trigger on audit_event that raises `message` (for rows that match `when`), and its undo. */
  async function failingTrigger(
    timing: 'update' | 'insert',
    when: string | null,
    message: string,
  ): Promise<() => Promise<void>> {
    counter += 1;
    const name = `harness_fail_${timing}_${String(counter)}`;
    await helperDdl(`
      create function ${HELPER_SCHEMA}.${name}() returns trigger language plpgsql as $fn$
      begin raise exception using message = ${literal(message)}; end $fn$;
      create trigger ${name} before ${timing} on public.audit_event for each row
      ${when === null ? '' : `when (${when})`} execute function ${HELPER_SCHEMA}.${name}();
    `);
    return async () => {
      await handle.sql.unsafe(`
        drop trigger if exists ${name} on public.audit_event;
        drop function if exists ${HELPER_SCHEMA}.${name}();
      `);
    };
  }

  let closed = false;
  async function closeApp(): Promise<void> {
    if (closed) return;
    closed = true;
    await app.close();
    if (handle !== base.handle) await handle.close();
    shared.open -= 1;
    if (shared.open === 0) await base.close();
  }

  return {
    app,
    config,
    store,
    db: handle.db,
    handle,
    url,
    clock,
    logs,
    keys,
    ops: shared.ops,
    ollamaCalls: shared.ollamaCalls,
    scanner: shared.scanner,
    antivirus: shared.antivirus,
    client,
    setupAdmin,
    signIn,
    totp: (email, at) => base.totp(email, at),
    seedFileVersion: (input) => base.seedFileVersion(input),
    async reopen(reopenOptions = {}) {
      if (closed) throw new Error('this harness is closed');
      // This app's env, with the changes over it: a restart keeps what the last one changed.
      const nextEnv = { ...env, ...reopenOptions.env };
      // The new app counts as open first, so closing this one keeps the database.
      const next = harnessOn(shared, openPgDb(url, { max: 4 }), nextEnv);
      await closeApp();
      return next;
    },
    removeAssessments: () =>
      bypassAuditGuard('truncate', async (tx) => {
        await tx.execute(sql`truncate table assessment cascade`);
      }),
    tamperAudit: (id, set) =>
      bypassAuditGuard('update', (tx) =>
        tx.update(auditEvent).set(set).where(eq(auditEvent.id, id)),
      ),
    deleteAuditEvent: (id) =>
      bypassAuditGuard('delete', (tx) => tx.delete(auditEvent).where(eq(auditEvent.id, id))),
    async watchAuditUpdates() {
      await helperDdl(`
        create table if not exists ${HELPER_SCHEMA}.seen_update (seq bigserial primary key, row_id integer);
        delete from ${HELPER_SCHEMA}.seen_update;
        create or replace function ${HELPER_SCHEMA}.watch_update() returns trigger language plpgsql as $fn$
        begin insert into ${HELPER_SCHEMA}.seen_update (row_id) values (new.id); return new; end $fn$;
        drop trigger if exists harness_watch_update on public.audit_event;
        create trigger harness_watch_update after update on public.audit_event for each row
        execute function ${HELPER_SCHEMA}.watch_update();
      `);
      return async () => {
        const rows = await handle.sql.unsafe<{ row_id: number }[]>(
          `select row_id from ${HELPER_SCHEMA}.seen_update order by seq`,
        );
        return rows.map((row) => row.row_id);
      };
    },
    failAuditUpdate: (id, message) =>
      failingTrigger('update', `new.id = ${String(Math.trunc(id))}`, message),
    failAuditInsert: (message) => failingTrigger('insert', null, message),
    closeDatabase: () => handle.close(),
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
