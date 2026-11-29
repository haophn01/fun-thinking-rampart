import { connect as connectTcp, createServer, type AddressInfo, type Socket } from 'node:net';
import {
  createSecureContext,
  getCACertificates,
  setDefaultCACertificates,
  TLSSocket,
} from 'node:tls';
import { inspect } from 'node:util';
import { eq, sql } from 'drizzle-orm';
import type postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { selfSignedCertificate } from '../../../../e2e/helpers/tls';
import { writeTx } from '../../src/db';
import { pgTestUrl, describePg } from '../../src/testing/pg/env';
import { createScratchDatabase, type ScratchDatabase } from '../../src/testing/pg/scratch';
import { openPgDb } from './client';
import { runPgMigrations } from './migrate';
import { assessment, user } from './schema';

const ISO_MS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/**
 * PG* variables naming somewhere other than every URL here does, as a shell profile or a host's
 * environment might hold them: postgres.js 4.1.1 reads each for a part a URL leaves out,
 * PGSSLMODE, PGSSLNEGOTIATION and PGCHANNELBINDING for the TLS a URL doesn't spell out, and
 * PGDEBUG, which would put a failed query's statement and parameters on its error.
 */
const ELSEWHERE = {
  PGHOST: '192.0.2.1',
  PGPORT: '1',
  PGDATABASE: 'postgres',
  PGUSER: 'u1_not_the_user',
  // nosemgrep: generic.secrets.security.detected-generic-secret.detected-generic-secret — made up, never a password
  PGPASSWORD: 'u1-not-the-password', // gitleaks:allow
  PGAPPNAME: 'u1-not-the-app',
  PGSSLNEGOTIATION: 'direct',
  PGCHANNELBINDING: 'require',
  PGDEBUG: 'true',
} as const;

/** Runs `fn` with these variables set, then puts each back as it was, unset included. */
async function withEnv<T>(
  vars: Readonly<Record<string, string>>,
  fn: () => Promise<T>,
): Promise<T> {
  const before = Object.keys(vars).map((key) => [key, process.env[key]] as const);
  Object.assign(process.env, vars);
  try {
    return await fn();
  } finally {
    for (const [key, value] of before) {
      if (value === undefined) Reflect.deleteProperty(process.env, key);
      else process.env[key] = value;
    }
  }
}

/** `url` with its sslmode set to `mode`, replacing any it had. */
function withSslmode(url: string, mode: string): string {
  const parsed = new URL(url);
  parsed.searchParams.delete('sslmode');
  parsed.searchParams.set('sslmode', mode);
  return parsed.toString();
}

/** The code an error carries (a SQLSTATE, a postgres.js code or Node's), else its text. */
function codeOf(error: unknown): string {
  if (error instanceof Error && 'code' in error && typeof error.code === 'string')
    return error.code;
  return String(error);
}

/** Whether the server at `url` takes TLS: sslmode=require connects and pg_stat_ssl says so. */
async function speaksTls(url: string): Promise<boolean> {
  const handle = openPgDb(withSslmode(url, 'require'), { max: 1, connectTimeoutSeconds: 5 });
  try {
    const [row] = await handle.sql<{ ssl: boolean }[]>`
      select ssl from pg_stat_ssl where pid = pg_backend_pid()`;
    return row?.ssl === true;
  } catch {
    return false;
  } finally {
    await handle.close();
  }
}

/** What a proxy saw of one connection: whether the client asked for TLS, and got it. */
interface Seen {
  sslRequest: boolean;
  tls: boolean;
}

interface PgProxy {
  port: number;
  seen: Seen[];
  close(): Promise<void>;
}

/** A client's SSLRequest: length 8, then the code 80877103. */
const SSL_REQUEST = Buffer.from([0, 0, 0, 8, 0x04, 0xd2, 0x16, 0x2f]);

/**
 * A Postgres server as far as TLS goes, in front of the test server: it answers each client's
 * SSLRequest itself, with N (a server without TLS) or with S and a TLS handshake on
 * `certificate` (a server with it), then carries the plain protocol on to the test server, which
 * runs the session. A client that asks for nothing goes straight through.
 */
async function startPgProxy(
  target: { host: string; port: number },
  certificate: { cert: string; key: string } | null,
): Promise<PgProxy> {
  const seen: Seen[] = [];
  const open = new Set<Socket>();
  const track = (socket: Socket) => {
    open.add(socket);
    socket.once('close', () => open.delete(socket));
  };
  const context = certificate === null ? null : createSecureContext(certificate);

  /** Carries `client` to the test server both ways, after what was already read of it. */
  const carry = (client: Socket, head: Buffer) => {
    const upstream = connectTcp(target);
    track(upstream);
    upstream.on('error', () => client.destroy());
    client.on('close', () => upstream.destroy());
    upstream.on('close', () => client.destroy());
    if (head.length > 0) upstream.write(head);
    client.pipe(upstream);
    upstream.pipe(client);
  };

  const server = createServer((socket) => {
    track(socket);
    socket.on('error', () => socket.destroy());
    const record: Seen = { sslRequest: false, tls: false };
    seen.push(record);
    let read = Buffer.alloc(0);
    const first = (chunk: Buffer) => {
      read = Buffer.concat([read, chunk]);
      if (read.length < SSL_REQUEST.length) return;
      socket.off('data', first);
      if (!read.subarray(0, SSL_REQUEST.length).equals(SSL_REQUEST)) {
        carry(socket, read);
        return;
      }
      record.sslRequest = true;
      if (context === null) {
        socket.write('N');
        carry(socket, read.subarray(SSL_REQUEST.length));
        return;
      }
      socket.write('S');
      // Wrapped in the same turn, so the client's handshake can't arrive before it.
      const secure = new TLSSocket(socket, { isServer: true, secureContext: context });
      track(secure);
      secure.on('error', () => socket.destroy());
      secure.once('secure', () => {
        record.tls = true;
        carry(secure, Buffer.alloc(0));
      });
    };
    socket.on('data', first);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const { port } = server.address() as AddressInfo;
  return {
    port,
    seen,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of open) socket.destroy();
        server.close(() => {
          resolve();
        });
      }),
  };
}

/**
 * How one query through `proxy` at `url` went: `plain` (no TLS asked), `asked, then plain` (the
 * server said N), `tls`, or `refused <code>`.
 */
async function attempt(url: string, proxy: PgProxy): Promise<string> {
  const before = proxy.seen.length;
  const handle = openPgDb(url, { max: 1, connectTimeoutSeconds: 5 });
  let refused: string | null = null;
  try {
    await handle.sql`select 1 as one`;
  } catch (error) {
    refused = `refused ${codeOf(error)}`;
  } finally {
    await handle.close();
  }
  if (refused !== null) return refused;
  const connections = proxy.seen.slice(before);
  const [only] = connections;
  if (only === undefined || connections.length !== 1) {
    return `connected over ${String(connections.length)} connections`;
  }
  if (!only.sslRequest) return 'plain';
  return only.tls ? 'tls' : 'asked, then plain';
}

/** No sslmode, then each of the six. */
const MODES = ['none', 'disable', 'allow', 'prefer', 'require', 'verify-ca', 'verify-full'];

/**
 * What each sslmode does with postgres.js 4.1.1 when the URL carries it, against a server without
 * TLS, then servers with TLS on an untrusted certificate, a trusted one, and a trusted one for
 * another address. allow and prefer ask, and fall back to plain only when the server says no;
 * require encrypts without checking the certificate; verify-ca checks the host name as
 * verify-full does.
 */
const TODAY: Record<string, string[]> = {
  none: ['plain', 'plain', 'plain', 'plain'],
  disable: ['plain', 'plain', 'plain', 'plain'],
  allow: ['asked, then plain', 'tls', 'tls', 'tls'],
  prefer: ['asked, then plain', 'tls', 'tls', 'tls'],
  require: ['refused SSL_NOT_SUPPORTED', 'tls', 'tls', 'tls'],
  'verify-ca': [
    'refused SSL_NOT_SUPPORTED',
    'refused DEPTH_ZERO_SELF_SIGNED_CERT',
    'tls',
    'refused ERR_TLS_CERT_ALTNAME_INVALID',
  ],
  'verify-full': [
    'refused SSL_NOT_SUPPORTED',
    'refused DEPTH_ZERO_SELF_SIGNED_CERT',
    'tls',
    'refused ERR_TLS_CERT_ALTNAME_INVALID',
  ],
};

describePg('openPgDb', () => {
  let scratch: ScratchDatabase;

  beforeAll(async () => {
    scratch = await createScratchDatabase(pgTestUrl() ?? '', 'client');
    await runPgMigrations(scratch.url);
  });

  afterAll(async () => {
    await scratch.drop();
  });

  it('connects, reads and writes, closes once', async () => {
    const handle = openPgDb(scratch.url);
    try {
      await handle.db.insert(assessment).values({ id: 'a1', catalogVersion: 'nist-800-171-r2@1' });
      const [row] = await handle.db.select().from(assessment).where(eq(assessment.id, 'a1'));
      expect(row).toMatchObject({
        id: 'a1',
        type: 'self',
        conditionalStatusDate: null,
        catalogVersion: 'nist-800-171-r2@1',
      });
      // The isoNow default writes the SQLite format, within a few seconds of the server clock.
      expect(row?.createdAt).toMatch(ISO_MS);
      expect(row?.updatedAt).toMatch(ISO_MS);
      const [clock] = await handle.sql<{ ms: number }[]>`
        select (extract(epoch from now()) * 1000)::float8 as ms`;
      expect(Math.abs(Date.parse(row?.createdAt ?? '') - (clock?.ms ?? 0))).toBeLessThan(5_000);

      // Booleans round-trip as booleans, with the SQLite defaults; email compares without case.
      await handle.db.insert(user).values({
        id: 'u1',
        email: 'admin@example.com',
        displayName: 'Admin',
        role: 'admin',
        passwordHash: '$argon2id$not-a-real-hash',
      });
      const [stored] = await handle.db
        .select()
        .from(user)
        .where(eq(user.email, 'ADMIN@Example.com'));
      expect(stored).toMatchObject({
        id: 'u1',
        active: true,
        mustChangePassword: false,
        failedSignIns: 0,
        mfaLastStep: null,
      });

      const [settings] = await handle.sql<{ app: string }[]>`
        select current_setting('application_name') as app`;
      expect(settings?.app).toBe('rampart');
    } finally {
      await handle.close();
    }
    await expect(handle.close()).resolves.toBeUndefined();
    await expect(handle.sql`select 1`).rejects.toThrow();
  });

  it('connects only where the URL says', async () => {
    const named = new URL(scratch.url);
    // The server the URL names, as it sees itself: one in a container behind a mapped port
    // reports the container's own port.
    const reference = openPgDb(scratch.url, { max: 1 });
    let serverPort: number | undefined;
    try {
      const [row] = await reference.sql<{ port: number }[]>`select inet_server_port() as port`;
      serverPort = row?.port;
    } finally {
      await reference.close();
    }
    const tls = await speaksTls(scratch.url);

    // Each URL against a PGSSLMODE that says the opposite, and every other PG* variable set.
    const cases: { url: string; ssl: boolean; pgsslmode: string }[] = [
      { url: scratch.url, ssl: false, pgsslmode: 'require' },
      { url: withSslmode(scratch.url, 'disable'), ssl: false, pgsslmode: 'require' },
      ...(tls
        ? [{ url: withSslmode(scratch.url, 'require'), ssl: true, pgsslmode: 'disable' }]
        : []),
    ];
    for (const { url, ssl, pgsslmode } of cases) {
      const where = await withEnv({ ...ELSEWHERE, PGSSLMODE: pgsslmode }, async () => {
        const handle = openPgDb(url, { max: 1, connectTimeoutSeconds: 5 });
        try {
          const [row] = await handle.sql<Record<string, unknown>[]>`
            select current_database() as database, inet_server_port() as port,
              current_user as "user", current_setting('application_name') as app,
              (select ssl from pg_stat_ssl where pid = pg_backend_pid()) as ssl`;
          return row;
        } catch (error) {
          return { refused: codeOf(error) };
        } finally {
          await handle.close();
        }
      });
      const label = `sslmode ${new URL(url).searchParams.get('sslmode') ?? 'none'}, PGSSLMODE ${pgsslmode}`;
      expect(where, label).toEqual({
        database: scratch.name,
        port: serverPort,
        user: decodeURIComponent(named.username),
        app: 'rampart',
        ssl,
      });
    }

    // A URL without a port names 5432, whatever PGPORT says, and an IPv6 host is that address.
    // Read from the options postgres.js connects with, without connecting: nothing need listen.
    await withEnv({ ...ELSEWHERE, PGSSLMODE: 'require' }, async () => {
      const parts = [
        ['postgres://u1_user@127.0.0.1/u1_database', '127.0.0.1', 5432],
        ['postgres://u1_user@[::1]:5433/u1_database', '::1', 5433],
      ] as const;
      for (const [url, host, port] of parts) {
        const handle = openPgDb(url);
        try {
          const { options } = handle.sql;
          expect(
            {
              host: options.host,
              port: options.port,
              database: options.database,
              user: options.user,
              ssl: options.ssl,
              sslnegotiation: options.sslnegotiation,
              channel_binding: options.channel_binding,
              application_name: options.connection.application_name,
              debug: options.debug,
            },
            url,
          ).toEqual({
            host: [host],
            port: [port],
            database: 'u1_database',
            user: 'u1_user',
            ssl: false,
            sslnegotiation: null,
            channel_binding: 'prefer',
            application_name: 'rampart',
            debug: false,
          });
        } finally {
          await handle.close();
        }
      }
    });
  });

  it('sslmode keeps its meaning', async () => {
    const admin = new URL(pgTestUrl() ?? '');
    const target = {
      host: admin.hostname.replace(/^\[(.*)\]$/, '$1'),
      port: Number(admin.port || '5432'),
    };
    const trusted = selfSignedCertificate();
    const misnamed = selfSignedCertificate({ ip: '10.1.2.3' });
    const proxies = [
      await startPgProxy(target, null),
      await startPgProxy(target, selfSignedCertificate()),
      await startPgProxy(target, trusted),
      await startPgProxy(target, misnamed),
    ];
    const urlFor = (proxy: PgProxy, mode: string) => {
      const url = new URL(admin.toString());
      url.hostname = '127.0.0.1';
      url.port = String(proxy.port);
      url.searchParams.delete('sslmode');
      if (mode !== 'none') url.searchParams.set('sslmode', mode);
      return url.toString();
    };
    // Two of the certificates trusted as Node's own CAs would be, for this test only.
    const defaults = getCACertificates('default');
    setDefaultCACertificates([...defaults, trusted.cert, misnamed.cert]);
    try {
      const seen: Record<string, string[]> = {};
      // Whatever the environment says about TLS: the URL's sslmode is the only word on it.
      await withEnv({ PGSSLMODE: 'require', PGSSLNEGOTIATION: 'direct' }, async () => {
        for (const mode of MODES) {
          const row: string[] = [];
          for (const proxy of proxies) row.push(await attempt(urlFor(proxy, mode), proxy));
          seen[mode] = row;
        }
      });
      expect(seen).toEqual(TODAY);
    } finally {
      setDefaultCACertificates(defaults);
      for (const proxy of proxies) await proxy.close();
    }
  });
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The code on `error`, or on the first error in its cause chain that has one. */
function deepCode(error: unknown): string | undefined {
  const seen = new Set<unknown>();
  let at: unknown = error;
  while (at instanceof Error && !seen.has(at)) {
    seen.add(at);
    const { code } = at as { code?: unknown };
    if (typeof code === 'string') return code;
    at = at.cause;
  }
  return undefined;
}

interface Limits {
  statement: string;
  idle: string;
  pid: number;
}

/** The time limits of the connection `query` runs on, as the server reports them. */
async function limitsOf(
  query: postgres.Sql | postgres.ReservedSql | postgres.TransactionSql,
): Promise<Limits> {
  const [row] = await query<Limits[]>`
    select current_setting('statement_timeout') as statement,
      current_setting('idle_in_transaction_session_timeout') as idle,
      pg_backend_pid() as pid`;
  if (row === undefined) throw new Error('no row');
  return row;
}

const CATALOG = 'nist-800-171-r2@1';

describePg('openPgDb time limits', () => {
  let scratch: ScratchDatabase;

  beforeAll(async () => {
    scratch = await createScratchDatabase(pgTestUrl() ?? '', 'limits');
    await runPgMigrations(scratch.url);
  });

  afterAll(async () => {
    await scratch.drop();
  });

  /** The assessment ids stored, read on a pool of its own. */
  async function storedIds(): Promise<string[]> {
    const reader = openPgDb(scratch.url, { max: 1 });
    try {
      const rows = await reader.db.select({ id: assessment.id }).from(assessment);
      return rows.map((row) => row.id).sort();
    } finally {
      await reader.close();
    }
  }

  async function clear(): Promise<void> {
    const cleaner = openPgDb(scratch.url, { max: 1 });
    try {
      await cleaner.db.delete(assessment);
    } finally {
      await cleaner.close();
    }
  }

  it('the app pool sets its time limits', async () => {
    const handle = openPgDb(scratch.url, { max: 2 });
    try {
      // Two connections at once, so the pool opens two: each one carries the limits.
      const [a, b] = await Promise.all([handle.sql.reserve(), handle.sql.reserve()]);
      try {
        const seen = [await limitsOf(a), await limitsOf(b)];
        expect(seen[0]?.pid).not.toBe(seen[1]?.pid);
        for (const { statement, idle } of seen) {
          expect({ statement, idle }).toEqual({ statement: '30s', idle: '1min' });
        }
      } finally {
        a.release();
        b.release();
      }
      // A transaction runs under them too.
      const { statement, idle } = await handle.sql.begin((tx) => limitsOf(tx));
      expect({ statement, idle }).toEqual({ statement: '30s', idle: '1min' });
    } finally {
      await handle.close();
    }
  });

  it('a statement over its limit is cancelled and the pool goes on', async () => {
    const handle = openPgDb(scratch.url, { max: 1, statementTimeoutMs: 300 });
    try {
      const before = await limitsOf(handle.sql);
      expect(before.statement).toBe('300ms');
      // A statement under the limit runs.
      await handle.sql`select pg_sleep(0.05)`;

      const started = Date.now();
      const error: unknown = await writeTx(handle.db, async (tx) => {
        await tx.insert(assessment).values({ id: 'slow', catalogVersion: CATALOG });
        await tx.execute(sql`select pg_sleep(5)`);
      }).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(Error);
      expect(deepCode(error)).toBe('57014');
      expect(Date.now() - started).toBeLessThan(3_000);
      expect(await storedIds()).toEqual([]);

      // The next query on the pool succeeds, on the same connection: a cancel, not a disconnect.
      const after = await limitsOf(handle.sql);
      expect(after.pid).toBe(before.pid);
      await writeTx(handle.db, async (tx) => {
        await tx.insert(assessment).values({ id: 'next', catalogVersion: CATALOG });
      });
      expect(await storedIds()).toEqual(['next']);
    } finally {
      await handle.close();
      await clear();
    }
  });

  it('a transaction left idle is ended and the pool reconnects', async () => {
    const handle = openPgDb(scratch.url, { max: 1, idleInTransactionTimeoutMs: 300 });
    try {
      const before = await limitsOf(handle.sql);
      expect(before.idle).toBe('300ms');
      // Idle outside a transaction is no limit: the same connection, after twice the limit.
      await sleep(600);
      expect((await limitsOf(handle.sql)).pid).toBe(before.pid);

      const error: unknown = await writeTx(handle.db, async (tx) => {
        await tx.insert(assessment).values({ id: 'idle', catalogVersion: CATALOG });
        // Idle in the transaction past the limit, as a stuck caller would leave it.
        await sleep(1_000);
        await tx.insert(assessment).values({ id: 'idle-2', catalogVersion: CATALOG });
      }).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(Error);
      // The server ended the session (25P03), and the transaction with it.
      expect(deepCode(error)).toBe('25P03');
      expect(await storedIds()).toEqual([]);

      // The next query reconnects: another server process, with the same limits.
      const after = await limitsOf(handle.sql);
      expect(after.pid).not.toBe(before.pid);
      expect(after.idle).toBe('300ms');
      await writeTx(handle.db, async (tx) => {
        await tx.insert(assessment).values({ id: 'next', catalogVersion: CATALOG });
      });
      expect(await storedIds()).toEqual(['next']);
    } finally {
      await handle.close();
      await clear();
    }
  });

  it('time limit options: 0 is off, others must be positive integers', async () => {
    const listener = await countingListener();
    try {
      const url = `postgres://u1_user:${PASSWORD}@127.0.0.1:${String(listener.port)}/rampart`;
      const refused: unknown[] = [-1, -0.5, 1.5, Number.NaN, Infinity, -Infinity, 2 ** 31, '100'];
      for (const key of ['statementTimeoutMs', 'idleInTransactionTimeoutMs'] as const) {
        for (const value of refused) {
          let caught: unknown = null;
          try {
            openPgDb(url, { [key]: value as number });
          } catch (error) {
            caught = error;
          }
          const label = `${key} ${String(value)}`;
          expect(caught, label).toBeInstanceOf(RangeError);
          expect((caught as Error).message, label).toContain(key);
          expect((caught as Error).message, label).not.toContain(PASSWORD);
        }
      }
      // Refused before anything connects, even a moment later.
      await sleep(200);
      expect(listener.count()).toBe(0);
    } finally {
      await listener.close();
    }

    // 0 turns each limit off on the server; the largest value the server takes is taken as given.
    const off = openPgDb(scratch.url, {
      max: 1,
      statementTimeoutMs: 0,
      idleInTransactionTimeoutMs: 0,
    });
    const edges = openPgDb(scratch.url, {
      max: 1,
      statementTimeoutMs: 2_147_483_647,
      idleInTransactionTimeoutMs: 1,
    });
    try {
      const seenOff = await limitsOf(off.sql);
      expect({ statement: seenOff.statement, idle: seenOff.idle }).toEqual({
        statement: '0',
        idle: '0',
      });
      const seenEdges = await limitsOf(edges.sql);
      expect({ statement: seenEdges.statement, idle: seenEdges.idle }).toEqual({
        statement: '2147483647ms',
        idle: '1ms',
      });
    } finally {
      await off.close();
      await edges.close();
    }
  });
});

describe('openPgDb without a server', () => {
  it(
    'an unreachable database fails fast without leaking the password',
    { timeout: 30_000 },
    async () => {
      // nosemgrep: generic.secrets.security.detected-generic-secret — fake password of a closed port
      const url = 'postgres://rampart:s3cr3t-pw@127.0.0.1:5449/rampart';
      // It connects lazily: opening and closing an unused handle never touches the network.
      const unused = openPgDb(url);
      await unused.close();

      const handle = openPgDb(url);
      const started = Date.now();
      try {
        const error: unknown = await handle.db
          .select()
          .from(assessment)
          .then(
            () => null,
            (caught: unknown) => caught,
          );
        expect(Date.now() - started).toBeLessThan(15_000);
        expect(error).toBeInstanceOf(Error);
        const text = [String(error), (error as Error).stack, inspect(error, { depth: 10 })].join(
          '\n',
        );
        expect(text).not.toContain('s3cr3t-pw');
        expect(text).not.toContain('s3cr3t');
      } finally {
        await handle.close();
      }
    },
  );

  it('refuses a URL that could point elsewhere', async () => {
    // Two listeners that count connections: the URL's own host and port, and where its query
    // would send postgres.js instead.
    const own = await countingListener();
    const elsewhere = await countingListener();
    try {
      const base = `postgres://u1_user:${PASSWORD}@127.0.0.1:${String(own.port)}/rampart`;
      const away = String(elsewhere.port);
      const refusals: [url: string, named: string][] = [
        [`${base}?host=127.0.0.1&port=${away}`, 'must not carry the parameters host, port ('],
        [`${base}?port=${away}`, 'must not carry the parameter port ('],
        [`${base}?database=u1_elsewhere`, 'must not carry the parameter database ('],
        [`${base}?user=u1_elsewhere`, 'must not carry the parameter user ('],
        [`${base}?ssl=true`, 'must not carry the parameter ssl ('],
        [
          `${base}?options=-c%20search_path%3Du1_elsewhere`,
          'must not carry the parameter options (',
        ],
        [
          `${base}?sslmode=require&search_path=u1_elsewhere`,
          'must not carry the parameter search_path (',
        ],
        [
          `postgres://u1_user:${PASSWORD}@127.0.0.1,127.0.0.1:${away}/rampart`,
          'must name one host, by name or IP address',
        ],
      ];
      for (const [url, named] of refusals) {
        let caught: unknown = null;
        try {
          openPgDb(url);
        } catch (error) {
          caught = error;
        }
        const message = caught instanceof Error ? caught.message : String(caught);
        expect(message, url).toContain(named);
        for (const value of [PASSWORD, away, 'u1_elsewhere']) {
          expect(message, url).not.toContain(value);
        }
      }
      // Nothing was sent anywhere, even a moment later.
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect([own.count(), elsewhere.count()]).toEqual([0, 0]);
      // While the URL's own host and port answer: a pool that tries is counted there.
      const valid = openPgDb(base, { max: 1, connectTimeoutSeconds: 5 });
      await valid.sql`select 1`.catch(() => undefined);
      await valid.close();
      expect(own.count()).toBeGreaterThan(0);
      expect(elsewhere.count()).toBe(0);
    } finally {
      await own.close();
      await elsewhere.close();
    }
  });
});

// nosemgrep: generic.secrets.security.detected-generic-secret.detected-generic-secret — a made-up password for the refusals
const PASSWORD = 'u1-not-a-real-password'; // gitleaks:allow

/** A local listener that counts the connections it gets and closes each at once. */
async function countingListener(): Promise<{
  port: number;
  count(): number;
  close(): Promise<void>;
}> {
  let count = 0;
  const server = createServer((socket) => {
    count += 1;
    socket.destroy();
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address() as AddressInfo;
  return {
    port,
    count: () => count,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      }),
  };
}
