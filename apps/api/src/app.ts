import { randomUUID } from 'node:crypto';
import Fastify, { LogController, type FastifyInstance } from 'fastify';
import type { DestinationStream } from 'pino';
import { createFileStore, type FileStore } from '../storage';
import { createOllamaClient, type OllamaClient } from './ai/ollama';
import type { Config } from './config';
import { healthResponseSchema } from './contract';
import { ping, type AppDb } from './db';
import { AppError, registerEarlyNotFound, registerErrorHandling } from './errors';
import { createLogger } from './logger';
import { respond } from './respond';
import { realOpsRunners, type OpsRunners } from './ops/runners';
import { createAntivirusInfo } from './ops/antivirus-probe';
import { FRESH_EVERY_MS, REAL_MACHINE, type OpsMachine } from './ops/status';
import { registerApiRoutes } from './routes';
import type { SecurityContext } from './security/context';
import { registerSecurityHeaders } from './security/headers';
import { registerHttpsOnly } from './security/https-only';
import { servesOverHttps } from './security/mode';
import { registerRateLimit } from './security/rate-limit';
import { registerRouteTable } from './security/route-table';
import { resolveMasterKey } from './security/secret-key';
import { deriveKeys } from './security/secrets';
import { registerWebApp } from './security/web-app';
import { createScanner, type AntivirusInfo, type Scanner } from './uploads/scan';

/** JSON bodies over 1 MiB are refused with 413. */
export const BODY_LIMIT_BYTES = 1024 * 1024;

const REQUEST_ID = /^[A-Za-z0-9-]{1,64}$/;

export interface BuildAppOptions {
  config: Config;
  db: AppDb;
  /** Where log lines go; stdout when omitted. */
  logStream?: DestinationStream;
  /** The app clock; the real one when omitted. Tests pass a clock they can move. */
  now?: () => Date;
  /**
   * The 32-byte master key `server.ts` loaded. Omitted, `config.secretKeyHex` is used, else a
   * random in-memory key (tests only: nothing sealed with it outlives the app).
   */
  secretKey?: Buffer;
  /**
   * Where uploaded files live. Omitted, the store `config` names (`createFileStore`): the bucket
   * when the S3_ settings are set, otherwise the folder at `config.storagePath`. Tests pass a
   * memory store.
   */
  store?: FileStore;
  /**
   * The PC the status page checks: its OS, and the probe that reads it. Omitted, this PC, probed
   * for real. Tests pass a fake one.
   */
  machine?: OpsMachine;
  /**
   * The backup engine, the restore task, the update feed and whether the backup schedule runs.
   * Omitted, the real ones for `config` (nothing runs until a route calls it). Tests pass fakes.
   */
  ops?: OpsRunners;
  /**
   * Ollama on this PC. Omitted, the real client at its default address, which opens no connection
   * until a route calls it (and none does while AI drafts are off). Tests pass one for a fake.
   */
  ollama?: OllamaClient;
  /**
   * The upload scanner. Omitted, this PC's antivirus through AMSI (`createScanner()`), which loads
   * nothing until the first scan. Tests pass the harness's fake.
   */
  scanner?: Scanner;
  /**
   * What Windows says about this PC's antivirus. Omitted, the real probe on `machine`'s OS
   * (`createAntivirusInfo`), each read serving 10 s, so the status page's "Check again" and each
   * upload see a change within 10 s. Tests pass a settable stub.
   */
  antivirus?: AntivirusInfo;
}

/** Reuses a well-formed incoming `x-request-id`; anything else gets a fresh UUID. */
export function resolveRequestId(header: string | string[] | undefined): string {
  return typeof header === 'string' && REQUEST_ID.test(header) ? header : randomUUID();
}

/**
 * Builds the API without listening, so tests can drive it with `inject`. The order below is the
 * request order: each security part lives in its own file under `security/`, so changing one
 * never edits this function.
 */
export function buildApp({
  config,
  db,
  logStream,
  now = () => new Date(),
  secretKey,
  store = createFileStore(config),
  machine = REAL_MACHINE,
  ops = realOpsRunners(config.installed ? config.dataDir : null, config.installed),
  ollama = createOllamaClient(),
  scanner = createScanner(),
  antivirus = createAntivirusInfo({
    platform: machine.platform,
    now: () => now().getTime(),
    cacheMs: FRESH_EVERY_MS,
  }),
}: BuildAppOptions): FastifyInstance {
  const keys = deriveKeys(resolveMasterKey(secretKey, config));
  const app = Fastify({
    loggerInstance: createLogger(config.logLevel, logStream),
    logController: new LogController({ requestIdLogLabel: 'requestId' }),
    genReqId: (request) => resolveRequestId(request.headers['x-request-id']),
    bodyLimit: BODY_LIMIT_BYTES,
    // Behind HTTPS (hosted's proxy, installed's Caddy), only the one reverse proxy on 127.0.0.1
    // is believed about X-Forwarded-For. Locally the header never changes request.ip.
    trustProxy: servesOverHttps(config) ? '127.0.0.1' : false,
  });
  const ctx: SecurityContext = { config, now };

  // First, so it sees every route, the ones below and the plugins' alike.
  registerRouteTable(app);

  app.addHook('onRequest', (request, reply, done) => {
    void reply.header('x-request-id', request.id);
    done();
  });

  registerSecurityHeaders(app, ctx);
  // Before the routes and the guard, so a flood gets 429 and never touches the database.
  registerRateLimit(app, ctx);
  // Installed, a page asked for over plain http (not through Caddy) is sent to the https
  // address; `/api` on loopback answers as before. Before the early 404, so every page path is.
  registerHttpsOnly(app, ctx);

  // Unknown routes answer 404 before the body is read (the test checks the headers still run).
  registerEarlyNotFound(app);

  // JSON is the only body the api reads: anything else is 415 before a handler runs, so a
  // cross-site form post (text/plain, urlencoded, multipart) can never reach one.
  app.removeContentTypeParser('text/plain');
  registerErrorHandling(app);

  app.get('/api/health', async () => {
    try {
      await ping(db);
    } catch (error) {
      throw new AppError('db_unavailable', 'The database is not available', { cause: error });
    }
    return respond(healthResponseSchema, { status: 'ok', db: 'ok' });
  });

  // Everything else under /api needs a session unless the route says it is public.
  registerApiRoutes(app, {
    config,
    db,
    keys,
    now,
    store,
    machine,
    ops,
    ollama,
    scanner,
    antivirus,
  });

  // Last, so the api routes always win over the web app's fallback.
  registerWebApp(app, ctx);

  return app;
}
