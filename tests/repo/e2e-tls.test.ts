import { spawn } from 'node:child_process';
import { createHash, createPrivateKey, randomBytes, X509Certificate } from 'node:crypto';
import { rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer, type IncomingHttpHeaders, type Server } from 'node:http';
import { Agent, request as httpsRequest } from 'node:https';
import { createServer as createNetServer, type AddressInfo, type Socket } from 'node:net';
import { join } from 'node:path';
import { connect as tlsConnect } from 'node:tls';
import { afterEach, describe, expect, it } from 'vitest';
import {
  loopbackInterceptor,
  selfSignedCertificate,
  startTlsEndpoint,
} from '../../e2e/helpers/tls.ts';
import { suiteTempDir } from './helpers/temp-dir.ts';

const tempDir = suiteTempDir();

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** One certificate for the endpoint tests; the first test checks how it is made. */
const { cert, key } = selfSignedCertificate();

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** How often `part` (hex) occurs in `whole` (hex), at byte boundaries. */
function occurrences(whole: string, part: string): number {
  let count = 0;
  for (let at = whole.indexOf(part); at !== -1; at = whole.indexOf(part, at + 1)) {
    if (at % 2 === 0) count += 1;
  }
  return count;
}

interface Answer {
  status: number;
  headers: IncomingHttpHeaders;
  body: Buffer;
}

interface CallOptions {
  /** The only certificate the call trusts. */
  ca: string;
  method?: string;
  headers?: Record<string, string>;
  body?: Buffer;
  agent?: Agent;
}

/** One https request that trusts only `ca`, with its whole answer. */
function httpsCall(url: string, { ca, method = 'GET', headers = {}, body, agent }: CallOptions) {
  return new Promise<Answer>((resolve, reject) => {
    const request = httpsRequest(
      url,
      { method, headers, ca, agent: agent ?? false },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => {
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            body: Buffer.concat(chunks),
          });
        });
        response.on('error', reject);
      },
    );
    request.on('error', reject);
    request.end(body);
  });
}

interface Seen {
  method: string | undefined;
  url: string | undefined;
  host: string | undefined;
  marker: string | string[] | undefined;
  bodySha256: string;
}

const servers: Server[] = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((done) =>
      server.close(() => {
        done();
      }),
    );
  }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A plain http target on an OS-assigned port: it records each request and answers `answer`. */
async function startTarget(answer: Buffer) {
  const seen: Seen[] = [];
  const server = createHttpServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      seen.push({
        method: request.method,
        url: request.url,
        host: request.headers.host,
        marker: request.headers['x-e2e-marker'],
        bodySha256: sha256(Buffer.concat(chunks)),
      });
      response.writeHead(201, {
        'content-type': 'application/octet-stream',
        'x-e2e-answer': 'whole',
      });
      response.end(answer);
    });
  });
  // Only the endpoint's close() may end a kept-alive connection in these tests.
  server.keepAliveTimeout = 60_000;
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return { seen, port: (server.address() as AddressInfo).port };
}

/** A port nothing listens on: listened on once by the OS's choice, then closed. */
async function closedPort(): Promise<number> {
  const server = createNetServer();
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((done) =>
    server.close(() => {
      done();
    }),
  );
  return port;
}

/** A fetch in a fresh node process, with only PATH, SYSTEMROOT and `extra` in its env. */
const CHILD_FETCH = [
  'fetch(process.argv[1]).then(',
  "  async (response) => console.log('answered ' + response.status + ' ' + (await response.text())),",
  '  (error) => {',
  "    console.log('refused ' + String(error.cause?.code ?? error.code ?? error.message));",
  '    process.exitCode = 2;',
  '  },',
  ');',
].join('\n');

function fetchInChild(url: string, extra: Record<string, string>) {
  // No NODE_EXTRA_CA_CERTS, NODE_TLS_REJECT_UNAUTHORIZED or NODE_OPTIONS from this process.
  const env: Record<string, string> = { PATH: process.env.PATH ?? '', ...extra };
  if (process.env.SYSTEMROOT !== undefined) env.SYSTEMROOT = process.env.SYSTEMROOT;
  return new Promise<{ code: number | null; out: string }>((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', CHILD_FETCH, url], {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (chunk: Buffer) => (out += chunk.toString()));
    child.on('error', reject);
    child.on('close', (code) => {
      resolve({ code, out: out.trim() });
    });
  });
}

/**
 * Who re-signs loopback TLS on this machine, if anyone. Where an antivirus sits between every
 * local client and server (Norton's Web/Mail Shield on the dev machine re-signs each connection
 * with its own root), no client that trusts only our certificate can connect, so the tests that
 * need one skip there, naming it. CI (CI=true), where nothing may sit in between, runs them and
 * fails instead.
 */
const interceptor = await (async () => {
  const probe = await startTlsEndpoint({
    cert,
    key,
    target: { host: '127.0.0.1', port: await closedPort() },
  });
  try {
    return await loopbackInterceptor(probe, cert);
  } finally {
    await probe.close();
  }
})();
const SKIP_INTERCEPTED = interceptor !== null && process.env.CI !== 'true';
const INTERCEPTED = `loopback TLS is re-signed on this machine by ${String(interceptor)}; CI runs this`;

describe('the e2e TLS helpers', () => {
  it('makes a self-signed certificate for 127.0.0.1', () => {
    const now = new Date('2026-11-29T12:34:56.789Z');
    const made = selfSignedCertificate({ now });
    expect(made.cert).toMatch(
      /^-----BEGIN CERTIFICATE-----\n(?:[A-Za-z0-9+/=]{1,64}\n)+-----END CERTIFICATE-----\n$/,
    );
    expect(made.key).toMatch(/^-----BEGIN PRIVATE KEY-----\n/);
    const x509 = new X509Certificate(made.cert);

    // A SAN for the IP and CA true: what a client checking https://127.0.0.1 needs.
    expect(x509.subjectAltName).toBe('IP Address:127.0.0.1');
    expect(x509.checkIP('127.0.0.1')).toBe('127.0.0.1');
    expect(x509.ca).toBe(true);
    // Self-signed with the P-256 key it gives back.
    expect(x509.issuer).toBe(x509.subject);
    expect(x509.verify(x509.publicKey)).toBe(true);
    const privateKey = createPrivateKey(made.key);
    expect(privateKey.asymmetricKeyDetails?.namedCurve).toBe('prime256v1');
    expect(x509.checkPrivateKey(privateKey)).toBe(true);
    // From an hour before now (to the second), ending at most 2 days after now.
    expect(x509.validFromDate.getTime()).toBeLessThanOrEqual(now.getTime());
    expect(x509.validFromDate.toISOString()).toBe('2026-11-29T11:34:56.000Z');
    expect(x509.validToDate.getTime()).toBeLessThanOrEqual(now.getTime() + 2 * DAY_MS);
    expect(x509.validToDate.toISOString()).toBe('2026-12-01T12:34:56.000Z');

    // The DER: X.509 v3 ([0] INTEGER 2), signed ecdsa-with-SHA256 (1.2.840.10045.4.3.2, no
    // parameters) inside and out, and basicConstraints (2.5.29.19) critical with CA TRUE.
    const der = x509.raw.toString('hex');
    expect(occurrences(der, 'a003020102')).toBe(1);
    expect(occurrences(der, '300a06082a8648ce3d040302')).toBe(2);
    expect(occurrences(der, '300f0603551d130101ff040530030101ff')).toBe(1);
    // The SAN is one iPAddress ([7]) of 127.0.0.1, not critical.
    expect(occurrences(der, '300f0603551d110408300687047f000001')).toBe(1);

    // Every call is a new key and a new positive serial.
    const again = new X509Certificate(selfSignedCertificate({ now }).cert);
    expect(again.serialNumber).not.toBe(x509.serialNumber);
    expect(again.publicKey.equals(x509.publicKey)).toBe(false);
    expect(Number.parseInt(x509.serialNumber.slice(0, 2), 16)).toBeLessThan(0x80);

    // The defaults: valid at the moment it is made; days and the IP can be given.
    const current = new X509Certificate(selfSignedCertificate().cert);
    expect(current.validFromDate.getTime()).toBeLessThanOrEqual(Date.now());
    expect(current.validToDate.getTime()).toBeGreaterThan(Date.now() + DAY_MS);
    const oneDay = new X509Certificate(selfSignedCertificate({ now, days: 1 }).cert);
    expect(oneDay.validToDate.toISOString()).toBe('2026-11-30T12:34:56.000Z');
    // Across 2050, where X.509 dates switch from UTCTime to GeneralizedTime (RFC 5280).
    const late = selfSignedCertificate({ now: new Date('2049-12-31T12:00:00Z') });
    const lateX509 = new X509Certificate(late.cert);
    expect(lateX509.validFromDate.toISOString()).toBe('2049-12-31T11:00:00.000Z');
    expect(lateX509.validToDate.toISOString()).toBe('2050-01-02T12:00:00.000Z');
    const other = new X509Certificate(selfSignedCertificate({ ip: '10.1.2.3' }).cert);
    expect(other.subjectAltName).toBe('IP Address:10.1.2.3');
    for (const days of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, 3651]) {
      expect(() => selfSignedCertificate({ days }), String(days)).toThrow(/days/);
    }
    for (const ip of ['', 'localhost', '::1', '127.0.0.256', '127.1']) {
      expect(() => selfSignedCertificate({ ip }), ip).toThrow(/IPv4/);
    }
    expect(() => selfSignedCertificate({ now: new Date(Number.NaN) })).toThrow(/now/);
  });

  it('the TLS endpoint passes bytes unchanged', { timeout: 30_000 }, async ({ skip }) => {
    skip(SKIP_INTERCEPTED, INTERCEPTED);
    expect(interceptor, 'a client here gets the endpoint its own certificate').toBeNull();
    const answer = randomBytes(256 * 1024);
    const target = await startTarget(answer);
    const endpoint = await startTlsEndpoint({
      cert,
      key,
      target: { host: '127.0.0.1', port: target.port },
    });
    try {
      expect(endpoint.url).toBe(`https://127.0.0.1:${String(endpoint.port)}`);
      expect(endpoint.port).not.toBe(target.port);
      expect(endpoint.connections()).toBe(0);

      // A signed-looking S3 PUT: its method, path, query, headers and body reach the target as
      // sent, Host included (the host the client signed), and the answer comes back whole.
      const body = randomBytes(64 * 1024);
      const path = '/rampart/files/%24e2e%20object?x-id=PutObject&b=2&a=1';
      const reply = await httpsCall(`${endpoint.url}${path}`, {
        ca: cert,
        method: 'PUT',
        headers: { 'x-e2e-marker': 'kept as sent', 'content-type': 'application/octet-stream' },
        body,
      });
      expect(target.seen).toEqual([
        {
          method: 'PUT',
          url: path,
          host: `127.0.0.1:${String(endpoint.port)}`,
          marker: 'kept as sent',
          bodySha256: sha256(body),
        },
      ]);
      expect(reply.status).toBe(201);
      expect(reply.headers['x-e2e-answer']).toBe('whole');
      expect(reply.body.length).toBe(answer.length);
      expect(sha256(reply.body)).toBe(sha256(answer));
      expect(endpoint.connections()).toBe(1);

      // Each connection counts once: a second one, then two requests on one kept-alive one.
      await httpsCall(`${endpoint.url}/rampart`, { ca: cert, method: 'HEAD' });
      expect(endpoint.connections()).toBe(2);
      const agent = new Agent({ keepAlive: true });
      try {
        await httpsCall(`${endpoint.url}/rampart/a`, { ca: cert, agent });
        await httpsCall(`${endpoint.url}/rampart/b`, { ca: cert, agent });
        expect(endpoint.connections()).toBe(3);
        expect(target.seen.map((seen) => seen.url)).toEqual([
          path,
          '/rampart',
          '/rampart/a',
          '/rampart/b',
        ]);

        // close() ends the open kept-alive connection, and resolves however often it is called.
        const [held] = Object.values(agent.freeSockets).flat();
        expect(held, 'a kept-alive socket').toBeDefined();
        const heldClosed = new Promise<void>((done) =>
          held?.once('close', () => {
            done();
          }),
        );
        await Promise.all([endpoint.close(), endpoint.close()]);
        await heldClosed;
        await expect(endpoint.close()).resolves.toBeUndefined();
      } finally {
        agent.destroy();
      }
      // Nothing listens there any more.
      await expect(httpsCall(`${endpoint.url}/rampart`, { ca: cert })).rejects.toThrow();
    } finally {
      await endpoint.close();
    }
  });

  it('trusted only through NODE_EXTRA_CA_CERTS', { timeout: 120_000 }, async ({ skip }) => {
    skip(SKIP_INTERCEPTED, INTERCEPTED);
    expect(interceptor, 'a client here gets the endpoint its own certificate').toBeNull();
    const target = await startTarget(Buffer.from('through the endpoint'));
    const endpoint = await startTlsEndpoint({
      cert,
      key,
      target: { host: '127.0.0.1', port: target.port },
    });
    const dir = tempDir('e2e-tls');
    dirs.push(dir);
    try {
      const caFile = join(dir, 's3-ca.pem');
      writeFileSync(caFile, cert);
      const url = `${endpoint.url}/rampart`;

      // Node's own fetch, as the hosted server makes its requests, trusts it through the variable,
      const trusted = await fetchInChild(url, { NODE_EXTRA_CA_CERTS: caFile });
      expect(trusted).toEqual({ code: 0, out: 'answered 201 through the endpoint' });
      expect(endpoint.connections()).toBe(1);

      // and refuses it without, with a certificate error; the refused handshake carried nothing.
      const untrusted = await fetchInChild(url, {});
      expect(untrusted.code).toBe(2);
      expect(untrusted.out).toMatch(/^refused [A-Z_]*CERT[A-Z_]*$/);
      expect(target.seen).toHaveLength(1);
      expect(endpoint.connections()).toBe(1);
    } finally {
      await endpoint.close();
    }
  });

  it('a dead target ends the connection', { timeout: 30_000 }, async ({ skip }) => {
    skip(SKIP_INTERCEPTED, INTERCEPTED);
    expect(interceptor, 'a client here gets the endpoint its own certificate').toBeNull();
    const endpoint = await startTlsEndpoint({
      cert,
      key,
      target: { host: '127.0.0.1', port: await closedPort() },
    });
    try {
      // The endpoint itself answers: the handshake completes. Then, with nothing behind it, it
      // ends the connection instead of holding it open.
      const started = Date.now();
      const connection = await new Promise<{ secured: boolean; closedAfterMs: number }>(
        (resolve) => {
          let secured = false;
          const socket: Socket = tlsConnect({ host: '127.0.0.1', port: endpoint.port, ca: cert });
          socket.on('secureConnect', () => {
            secured = true;
            socket.write('HEAD /rampart HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n');
          });
          socket.on('error', () => undefined);
          socket.on('close', () => {
            resolve({ secured, closedAfterMs: Date.now() - started });
          });
        },
      );
      expect(connection.secured).toBe(true);
      expect(connection.closedAfterMs).toBeLessThan(5_000);

      // So a request through it fails, within 5 s.
      const requested = Date.now();
      await expect(
        httpsCall(`${endpoint.url}/rampart`, { ca: cert, method: 'HEAD' }),
      ).rejects.toThrow();
      expect(Date.now() - requested).toBeLessThan(5_000);
    } finally {
      await endpoint.close();
    }
  });

  it('tells a re-signed certificate from its own', { timeout: 30_000 }, async ({ skip }) => {
    // A stand-in for an interceptor: an endpoint whose certificate isn't the one we trust.
    const other = selfSignedCertificate();
    const issuer = new X509Certificate(other.cert).issuer;
    const target = { host: '127.0.0.1', port: await closedPort() };
    const impostor = await startTlsEndpoint({ ...other, target });
    try {
      const found = await loopbackInterceptor(impostor, cert);
      // Its issuer, on one line (Norton's, where Norton re-signs everything first).
      expect(found).not.toBeNull();
      expect(found).not.toContain('\n');
      if (interceptor === null) expect(found).toBe(issuer);
    } finally {
      await impostor.close();
    }
    skip(SKIP_INTERCEPTED, INTERCEPTED);
    // Its own certificate is no interception.
    const own = await startTlsEndpoint({ cert, key, target });
    try {
      await expect(loopbackInterceptor(own, cert)).resolves.toBeNull();
    } finally {
      await own.close();
    }
  });
});
