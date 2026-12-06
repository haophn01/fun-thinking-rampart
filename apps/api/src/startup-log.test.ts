import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createNetServer, type AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import postgres from 'postgres';
import { afterAll, afterEach, describe, expect, inject, it } from 'vitest';
import { databaseUsesTls } from './config';
import { redactPassword } from './security/database-url';
import { requireTestDatabaseUrl } from './testing/pg/env';
import { suiteTempDir } from './testing/temp-dir';

const newTempDir = suiteTempDir();

// What the api says at start about where a customer's data lives: one line naming the file store
// (the bucket and its endpoint's origin, or the folder), then one naming the database (host, port
// and database name), both before it listens, and neither holding a key, a secret, a password or
// a URL. The operator reads them to check a switch. Each test runs the real entry file.

const apiRoot = resolve(import.meta.dirname, '..');
const BUCKET = 'rampart-startlog';
/** The fields pino puts on every line, besides the line's own. */
const PINO_FIELDS = ['hostname', 'level', 'msg', 'pid', 'time'];
const HEALTHY = { status: 200, body: '{"status":"ok","db":"ok"}' };

interface LogLine {
  level: number;
  time: number;
  msg: string;
  [field: string]: unknown;
}

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function tempDir(): string {
  const dir = newTempDir('startlog');
  cleanups.push(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

/** A port nothing listens on now: the OS picks it, then it is closed again. */
async function freePort(): Promise<number> {
  const server = createNetServer();
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((done) => {
    server.close(() => {
      done();
    });
  });
  return port;
}

/**
 * Credentials made for one test, each with its own random part, so an output line holding one
 * can only be a leak. The password has every character a URL must escape in its user info.
 */
function credentials() {
  const tag = () => randomBytes(8).toString('hex');
  const key = randomBytes(32);
  return {
    accessKeyId: `AKSTARTLOG${tag().toUpperCase()}`,
    secretAccessKey: `startlog-s3-secret-${tag()}`,
    secretKey: key,
    dbPassword: `S1 log:pw@/#?%-${tag()}`,
  };
}
type Credentials = ReturnType<typeof credentials>;

/** Each form of each credential that no output line may hold. */
function secretForms(secrets: Credentials, { s3 = true } = {}): Record<string, string> {
  const hex = secrets.secretKey.toString('hex');
  return {
    ...(s3 && {
      'S3 access key id': secrets.accessKeyId,
      'S3 secret': secrets.secretAccessKey,
    }),
    'database password': secrets.dbPassword,
    'database password, URL-encoded': encodeURIComponent(secrets.dbPassword),
    'database password, random part': secrets.dbPassword.slice(-16),
    RAMPART_SECRET_KEY: hex,
    'RAMPART_SECRET_KEY, upper case': hex.toUpperCase(),
    'RAMPART_SECRET_KEY, base64': secrets.secretKey.toString('base64'),
    'S3 signature': 'Signature=',
  };
}

function expectNoSecret(run: Run, forms: Record<string, string>): void {
  for (const [name, value] of Object.entries(forms)) {
    expect(run.output, `the output holds the ${name}`).not.toContain(value);
  }
}

/** A stand-in bucket that answers `status` to everything and records each request. */
async function startBucket(status: number, accessKeyId: string) {
  const seen: string[] = [];
  const server = createServer((request, response) => {
    const signed = (request.headers.authorization ?? '').startsWith(
      `AWS4-HMAC-SHA256 Credential=${accessKeyId}/`,
    );
    seen.push(`${request.method ?? ''} ${request.url ?? ''}${signed ? ' signed' : ''}`);
    request.resume();
    response.writeHead(status, { 'content-length': '0' });
    response.end();
  });
  cleanups.push(
    () =>
      new Promise<void>((done) => {
        server.closeAllConnections();
        server.close(() => {
          done();
        });
      }),
  );
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  return { seen, endpoint: `http://127.0.0.1:${String(port)}` };
}

function s3Env(endpoint: string, secrets: Credentials): Record<string, string> {
  return {
    S3_ENDPOINT: endpoint,
    S3_BUCKET: BUCKET,
    S3_ACCESS_KEY_ID: secrets.accessKeyId,
    S3_SECRET_ACCESS_KEY: secrets.secretAccessKey,
    S3_REGION: 'us-east-1',
  };
}

/** Everything but the store's settings, each in `dir`, so nothing reaches the checkout's data. */
function baseEnv(dir: string, databaseUrl: string, secrets: Credentials): Record<string, string> {
  return {
    DATABASE_PATH: join(dir, 'never.sqlite'),
    DATABASE_URL: databaseUrl,
    RAMPART_SECRET_KEY: secrets.secretKey.toString('hex'),
    SECRET_KEY_PATH: join(dir, 'rampart-secret.key'),
    STORAGE_PATH: join(dir, 'files'),
  };
}

/**
 * One connection to the test server for the whole file, ended after it: a pool opened and ended
 * per statement is the pattern that crashes vitest workers on Windows
 * (known-issues/vitest-worker-crash-windows.md).
 */
let admin: postgres.Sql | undefined;
afterAll(async () => {
  await admin?.end({ timeout: 5 });
});

async function adminRun(adminUrl: string, statement: string): Promise<void> {
  admin ??= postgres(adminUrl, { max: 1, connect_timeout: 10, onnotice: () => undefined });
  try {
    await admin.unsafe(statement);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    // No cause: it could carry the URL's password; the message carries the redacted reason.
    // eslint-disable-next-line preserve-caught-error
    throw new Error(redactPassword(reason, adminUrl));
  }
}

interface OwnDatabase {
  url: string;
  user: string;
  /** host:port/database, as the startup line must name it. */
  described: string;
}

let databasesMade = 0;

/**
 * A new, empty database on the test server, owned by a login role made for it with `password`.
 * The test server's own password is often its user's and its database's name as well, so only a
 * password of the test's own can show that no line holds it. The URL carries a query beyond any
 * sslmode. The server migrates the database at start; the database and the role are dropped
 * after the test.
 */
async function ownDatabase(password: string): Promise<OwnDatabase> {
  const adminUrl = requireTestDatabaseUrl();
  databasesMade += 1;
  const name = `${inject('pgRunId')}_startlog_${String(databasesMade)}`;
  const user = `rampart_t_role_startlog_${randomBytes(4).toString('hex')}`;
  const literal = password.replaceAll("'", "''");
  await adminRun(adminUrl, `CREATE ROLE "${user}" LOGIN PASSWORD '${literal}'`);
  cleanups.push(() => adminRun(adminUrl, `DROP ROLE IF EXISTS "${user}"`));
  await adminRun(adminUrl, `CREATE DATABASE "${name}" OWNER "${user}"`);
  cleanups.push(() => adminRun(adminUrl, `DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`));
  const url = new URL(adminUrl);
  url.username = user;
  url.password = encodeURIComponent(password);
  url.pathname = `/${name}`;
  url.searchParams.append('application_name', 'rampart-startlog');
  return { url: url.toString(), user, described: `${url.hostname}:${url.port || '5432'}/${name}` };
}

interface Run {
  /** The exit code, or null when the test stopped the server once it answered. */
  exitCode: number | null;
  /** What /api/health answered, or null when the server never answered. */
  health: { status: number; body: string } | null;
  output: string;
  /** The output's JSON lines, in the order they arrived. */
  lines: LogLine[];
}

function jsonLines(output: string): LogLine[] {
  const lines: LogLine[] = [];
  for (const line of output.split(/\r?\n/)) {
    if (!line.startsWith('{')) continue;
    try {
      lines.push(JSON.parse(line) as LogLine);
    } catch {
      // A line cut off when the test stopped the server: the raw output still holds it.
    }
  }
  return lines;
}

/**
 * Runs the real entry file on `port` with only `env` (and what Windows needs to start Node) until
 * it exits or, once it answers /api/health, until its startup lines and its listening line have
 * arrived, then stops it. The server and the app log through two loggers, so their lines can
 * arrive out of order: each line's own time says when it was written.
 */
async function runServer(port: number, env: Record<string, string>): Promise<Run> {
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
    cwd: apiRoot,
    env: {
      PATH: process.env.PATH ?? '',
      SYSTEMROOT: process.env.SYSTEMROOT ?? '',
      API_PORT: String(port),
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString('utf8')));
  child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString('utf8')));
  // 'close' comes once the output has all arrived, after the exit.
  const closing = new Promise<number | null>((done, fail) => {
    child.once('error', fail);
    child.once('close', done);
  });
  const running = () => child.exitCode === null && child.signalCode === null;
  const pause = (ms: number) => new Promise((wait) => setTimeout(wait, ms));
  let health: Run['health'] = null;
  let stopped = false;
  try {
    const deadline = Date.now() + 90_000;
    while (health === null && running() && Date.now() < deadline) {
      try {
        const response = await fetch(`http://127.0.0.1:${String(port)}/api/health`);
        health = { status: response.status, body: await response.text() };
      } catch {
        await pause(250);
      }
    }
    const arrived = () =>
      output.includes('"msg":"database ready"') &&
      output.includes(`Server listening at http://127.0.0.1:${String(port)}`);
    const until = Date.now() + 10_000;
    while (health !== null && running() && !arrived() && Date.now() < until) await pause(50);
  } finally {
    if (running()) {
      stopped = true;
      child.kill();
    }
  }
  const code = await closing;
  return { exitCode: stopped ? null : code, health, output, lines: jsonLines(output) };
}

/** The lines with message `msg`. */
function linesSaying(run: Run, msg: string): LogLine[] {
  return run.lines.filter((line) => line.msg === msg);
}

/** The one line with message `msg`; fails unless there is exactly one. */
function only(run: Run, msg: string): LogLine {
  const found = linesSaying(run, msg);
  expect(found, `"${msg}" lines in:\n${run.output}`).toHaveLength(1);
  return found[0] ?? expect.unreachable(`no "${msg}" line`);
}

/** Fastify's line for the listen on `port`: the server that answered is the one this test ran. */
function listening(run: Run, port: number): LogLine {
  return only(run, `Server listening at http://127.0.0.1:${String(port)}`);
}

function fields(line: LogLine): string[] {
  return Object.keys(line).sort();
}

describe('the startup lines', () => {
  it('names the file store and database at start', { timeout: 120_000 }, async () => {
    const secrets = credentials();
    const bucket = await startBucket(200, secrets.accessKeyId);
    const database = await ownDatabase(secrets.dbPassword);
    const dir = tempDir();
    const port = await freePort();
    const run = await runServer(port, {
      ...baseEnv(dir, database.url, secrets),
      ...s3Env(bucket.endpoint, secrets),
    });
    expect(run.health, run.output).toEqual(HEALTHY);
    const listen = listening(run, port);

    // The bucket by name and endpoint origin, and the database as host:port/database with
    // whether its URL requires TLS: each line holds those and pino's own fields, nothing more.
    const store = only(run, 'file store opened');
    expect(store).toMatchObject({
      level: 30,
      store: 's3',
      bucket: BUCKET,
      endpoint: bucket.endpoint,
    });
    expect(fields(store)).toEqual([...PINO_FIELDS, 'bucket', 'endpoint', 'store'].sort());
    const ready = only(run, 'database ready');
    expect(ready).toMatchObject({
      level: 30,
      database: database.described,
      tls: databaseUsesTls(database.url),
    });
    expect(fields(ready)).toEqual([...PINO_FIELDS, 'database', 'mode', 'tls'].sort());

    // The store first, then the database, and both before it listened. The two come from one
    // logger, so the output keeps their order; the listening line is the app's, so its time says.
    // Building the app comes between them and takes far more than a millisecond, so a line
    // written at the listen would share its time or come later.
    expect(run.lines.indexOf(store)).toBeLessThan(run.lines.indexOf(ready));
    expect(store.time).toBeLessThanOrEqual(ready.time);
    expect(ready.time).toBeLessThan(listen.time);

    // The bucket it named is the one it checked, with one signed HEAD, and STORAGE_PATH, the key
    // file and the SQLite path were never made.
    expect(bucket.seen).toEqual([`HEAD /${BUCKET} signed`]);
    expect(readdirSync(dir)).toEqual([]);

    // No output line holds a credential, the URL or its user.
    expectNoSecret(run, {
      ...secretForms(secrets),
      'database URL': database.url,
      'database user': database.user,
    });
  });

  it('names the folder when there is no bucket', { timeout: 120_000 }, async () => {
    const secrets = credentials();
    const database = await ownDatabase(secrets.dbPassword);
    const dir = tempDir();
    const port = await freePort();
    // Forward slashes and a step back, as an env file may hold it: the line names the folder as
    // the folder store resolves it.
    const run = await runServer(port, {
      ...baseEnv(dir, database.url, secrets),
      STORAGE_PATH: `${dir}/nested/../files`,
    });
    expect(run.health, run.output).toEqual(HEALTHY);
    const listen = listening(run, port);

    const store = only(run, 'file store opened');
    expect(store).toMatchObject({ level: 30, store: 'folder', path: resolve(dir, 'files') });
    expect(fields(store)).toEqual([...PINO_FIELDS, 'path', 'store'].sort());
    const ready = only(run, 'database ready');
    expect(ready).toMatchObject({ level: 30, database: database.described });
    expect(run.lines.indexOf(store)).toBeLessThan(run.lines.indexOf(ready));
    expect(ready.time).toBeLessThan(listen.time);

    // Listening, and still no folder: the folder store makes it on the first upload, and naming
    // it made nothing, so the scratch folder is as empty as it began.
    expect(existsSync(resolve(dir, 'files'))).toBe(false);
    expect(readdirSync(dir)).toEqual([]);
    expectNoSecret(run, {
      ...secretForms(secrets, { s3: false }),
      'database URL': database.url,
      'database user': database.user,
    });
  });

  it('names the host whole when the password is part of it', { timeout: 120_000 }, async () => {
    // The password is the host itself. A line made by hiding the password in the URL would hide
    // the host with it; the line names host, port and database from the URL's parts instead.
    const host = new URL(requireTestDatabaseUrl()).hostname;
    const secrets = credentials();
    const database = await ownDatabase(host);
    const dir = tempDir();
    const port = await freePort();
    const run = await runServer(port, baseEnv(dir, database.url, secrets));
    expect(run.health, run.output).toEqual(HEALTHY);

    const ready = only(run, 'database ready');
    expect(ready).toMatchObject({
      level: 30,
      database: database.described,
      tls: databaseUsesTls(database.url),
    });
    expect(String(ready.database).startsWith(`${host}:`)).toBe(true);
    expect(fields(ready)).toEqual([...PINO_FIELDS, 'database', 'mode', 'tls'].sort());
    // The URL's user info, which holds that password, appears nowhere.
    expectNoSecret(run, {
      ...secretForms(secrets, { s3: false }),
      'password as the URL holds it': `:${encodeURIComponent(host)}@`,
      'database URL': database.url,
      'database user': database.user,
    });
  });

  it('logs each line only once its step has passed', { timeout: 120_000 }, async () => {
    const secrets = credentials();
    // Nothing listens there: the database can't be reached.
    const unreachable = `postgres://startlog:${encodeURIComponent(secrets.dbPassword)}@127.0.0.1:${String(await freePort())}/startlog`;

    // A bucket that refuses its check: the server stops before naming a store or a database.
    const refusing = await startBucket(403, secrets.accessKeyId);
    const refused = await runServer(await freePort(), {
      ...baseEnv(tempDir(), unreachable, secrets),
      ...s3Env(refusing.endpoint, secrets),
    });
    expect(refused.exitCode, refused.output).toBe(1);
    expect(refusing.seen).toEqual([`HEAD /${BUCKET} signed`]);
    expect(refused.output).toContain('"level":60');
    expect(linesSaying(refused, 'file store opened')).toEqual([]);
    expect(linesSaying(refused, 'database ready')).toEqual([]);
    expectNoSecret(refused, secretForms(secrets));

    // A bucket that passes and a database that can't be reached: the store is named, then the
    // server stops without naming the database.
    const bucket = await startBucket(200, secrets.accessKeyId);
    const failed = await runServer(await freePort(), {
      ...baseEnv(tempDir(), unreachable, secrets),
      ...s3Env(bucket.endpoint, secrets),
    });
    expect(failed.exitCode, failed.output).toBe(1);
    expect(bucket.seen).toEqual([`HEAD /${BUCKET} signed`]);
    expect(only(failed, 'file store opened')).toMatchObject({
      store: 's3',
      bucket: BUCKET,
      endpoint: bucket.endpoint,
    });
    expect(failed.output).toContain('"level":60');
    expect(linesSaying(failed, 'database ready')).toEqual([]);
    expectNoSecret(failed, secretForms(secrets));
  });
});
