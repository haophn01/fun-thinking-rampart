// A self-signed certificate and a TLS endpoint for pnpm e2e, on node:crypto, net and tls only (no
// openssl and no dependency, so both OSes make them the same way). Hosted mode refuses an http
// bucket (`hosted-s3-https`), so the hosted e2e server reaches the run's RustFS through this
// endpoint: it ends TLS and passes each connection's bytes to the bucket's http port unchanged,
// so the Host header and the request's signature still match. The server trusts the certificate
// through NODE_EXTRA_CA_CERTS, and no TLS switch enters the app.
import { generateKeyPairSync, randomBytes, sign, X509Certificate } from 'node:crypto';
import { connect, isIPv4, type AddressInfo, type Socket } from 'node:net';
import { connect as connectTls, createServer } from 'node:tls';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** Longer than any run needs; a bound keeps the dates inside what X.509 can spell. */
const MAX_DAYS = 3650;

// ---------- DER, as much of it as one certificate needs ----------

/** One DER element: the tag byte, the definite length, then the content. */
function der(tag: number, ...content: Uint8Array[]): Buffer {
  const body = Buffer.concat(content);
  if (body.length < 0x80) return Buffer.concat([Buffer.from([tag, body.length]), body]);
  const octets: number[] = [];
  for (let rest = body.length; rest > 0; rest = Math.floor(rest / 256)) octets.unshift(rest % 256);
  return Buffer.concat([Buffer.from([tag, 0x80 | octets.length, ...octets]), body]);
}

const sequence = (...items: Uint8Array[]) => der(0x30, ...items);
const set = (...items: Uint8Array[]) => der(0x31, ...items);
const TRUE = der(0x01, Buffer.from([0xff]));

/** A number in base 128, high groups first, each but the last with its top bit set. */
function base128(value: number): number[] {
  const groups = [value % 128];
  for (let rest = Math.floor(value / 128); rest > 0; rest = Math.floor(rest / 128)) {
    groups.unshift(0x80 | (rest % 128));
  }
  return groups;
}

/** An OBJECT IDENTIFIER from its dotted form. */
function oid(dotted: string): Buffer {
  const [first = 0, second = 0, ...rest] = dotted.split('.').map(Number);
  return der(0x06, Buffer.from([...base128(40 * first + second), ...rest.flatMap(base128)]));
}

/** UTCTime through 2049 and GeneralizedTime from 2050 (RFC 5280), to the second, in UTC. */
function time(date: Date): Buffer {
  const digits = date.toISOString().slice(0, 19).replace(/[-T:]/g, '');
  const year = date.getUTCFullYear();
  return year >= 1950 && year < 2050
    ? der(0x17, Buffer.from(`${digits.slice(2)}Z`, 'ascii'))
    : der(0x18, Buffer.from(`${digits}Z`, 'ascii'));
}

/** A Name of one commonName. */
function commonName(value: string): Buffer {
  return sequence(set(sequence(oid('2.5.4.3'), der(0x0c, Buffer.from(value, 'utf8')))));
}

/** An extension: its id, `critical` when set, and its value wrapped in an OCTET STRING. */
function extension(id: string, critical: boolean, value: Buffer): Buffer {
  return sequence(oid(id), ...(critical ? [TRUE] : []), der(0x04, value));
}

const ECDSA_WITH_SHA256 = sequence(oid('1.2.840.10045.4.3.2'));

function pem(label: string, bytes: Buffer): string {
  const lines = bytes.toString('base64').match(/.{1,64}/g) ?? [];
  return `-----BEGIN ${label}-----\n${lines.join('\n')}\n-----END ${label}-----\n`;
}

// ---------- the certificate ----------

export interface CertificateOptions {
  /** The IPv4 address the certificate names, in its SAN and its commonName. */
  ip?: string;
  /** How long it stays valid after `now`: more than 0 and at most 3650. */
  days?: number;
  now?: Date;
}

/**
 * A new P-256 key and an X.509 v3 certificate for `ip`, as PEM: self-signed with
 * ecdsa-with-SHA256, a SAN of that IP, a critical basicConstraints of CA TRUE (so it can be
 * trusted as its own issuer, through NODE_EXTRA_CA_CERTS or a `ca` option), valid from an hour
 * before `now` to `days` after it, to the second. Every call makes a new key and a new serial.
 */
export function selfSignedCertificate({
  ip = '127.0.0.1',
  days = 2,
  now = new Date(),
}: CertificateOptions = {}): { cert: string; key: string } {
  if (!isIPv4(ip))
    throw new Error('selfSignedCertificate takes an IPv4 address, such as 127.0.0.1');
  if (!(days > 0 && days <= MAX_DAYS)) {
    throw new Error(`selfSignedCertificate needs days above 0 and at most ${String(MAX_DAYS)}`);
  }
  if (Number.isNaN(now.getTime())) throw new Error('selfSignedCertificate needs a valid now');

  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const toSecond = (ms: number) => new Date(Math.floor(ms / 1000) * 1000);
  const notBefore = toSecond(now.getTime() - HOUR_MS);
  const notAfter = toSecond(now.getTime() + days * DAY_MS);
  // A positive serial of 16 random bytes whose first byte is 0x40 to 0x7f: no sign padding.
  const serial = randomBytes(16);
  serial.writeUInt8((serial.readUInt8(0) & 0x3f) | 0x40, 0);
  const name = commonName(ip);

  const tbs = sequence(
    der(0xa0, der(0x02, Buffer.from([2]))), // version v3
    der(0x02, serial),
    ECDSA_WITH_SHA256,
    name, // issuer: itself
    sequence(time(notBefore), time(notAfter)),
    name,
    publicKey.export({ type: 'spki', format: 'der' }),
    der(
      0xa3,
      sequence(
        extension('2.5.29.19', true, sequence(TRUE)), // basicConstraints: CA TRUE
        extension('2.5.29.17', false, sequence(der(0x87, Buffer.from(ip.split('.').map(Number))))),
      ),
    ),
  );
  // An EC key signs as a DER ECDSA-Sig-Value, which is what X.509 carries.
  const signature = sign('sha256', tbs, privateKey);
  const certificate = sequence(tbs, ECDSA_WITH_SHA256, der(0x03, Buffer.from([0]), signature));
  return {
    cert: pem('CERTIFICATE', certificate),
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  };
}

// ---------- the endpoint ----------

export interface TlsEndpoint {
  /** `https://127.0.0.1:<port>`: no trailing slash, so it is an S3_ENDPOINT as it stands. */
  url: string;
  port: number;
  /** How many connections it has carried: each whose TLS handshake completed counts once. */
  connections(): number;
  /** Stops listening and ends every open connection. Resolves once closed, however often called. */
  close(): Promise<void>;
}

export interface TlsEndpointOptions {
  cert: string;
  key: string;
  /** Where each connection's bytes go, unchanged: the bucket's plain http host and port. */
  target: { host: string; port: number };
}

/**
 * Listens on 127.0.0.1 at an OS-assigned port, ends TLS with `cert` and `key`, and pipes each
 * connection to `target` both ways without reading it. A failed or dead target ends the client's
 * connection. The server is unref'd, so a forgotten endpoint never keeps a process alive.
 */
export async function startTlsEndpoint({
  cert,
  key,
  target,
}: TlsEndpointOptions): Promise<TlsEndpoint> {
  const open = new Set<Socket>();
  const track = (socket: Socket) => {
    open.add(socket);
    socket.once('close', () => open.delete(socket));
  };
  let carried = 0;

  const server = createServer({ cert, key }, (client) => {
    carried += 1;
    track(client);
    const upstream = connect({ host: target.host, port: target.port });
    track(upstream);
    // A failure on either side ends the other: a dead target ends the client's connection, and a
    // client that goes away frees the target's. A clean end travels through the pipes instead,
    // so the last bytes of an answer are never cut off.
    upstream.on('error', () => client.destroy());
    client.on('error', () => upstream.destroy());
    client.on('close', () => upstream.destroy());
    client.pipe(upstream);
    upstream.pipe(client);
  });
  // The raw sockets too, so close() also ends a handshake still in progress.
  server.on('connection', track);
  server.on('tlsClientError', (_error, socket) => socket.destroy());

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  server.unref();
  const { port } = server.address() as AddressInfo;

  let closed: Promise<void> | undefined;
  return {
    url: `https://127.0.0.1:${String(port)}`,
    port,
    connections: () => carried,
    close() {
      closed ??= new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
        for (const socket of open) socket.destroy();
      });
      return closed;
    },
  };
}

/**
 * Who re-signs a TLS connection to `endpoint` on its way, or null when the certificate that
 * arrives is `cert` itself. Some antivirus does it to every loopback connection (Norton's
 * Web/Mail Shield on the dev machine re-signs each one with its own root), and then no client
 * that trusts only `cert` can connect. It reads the certificate that arrives without trusting it,
 * sends nothing, and closes.
 */
export function loopbackInterceptor(
  endpoint: { port: number },
  cert: string,
): Promise<string | null> {
  const ours = new X509Certificate(cert).fingerprint256;
  return new Promise((resolve, reject) => {
    const socket = connectTls({
      host: '127.0.0.1',
      port: endpoint.port,
      rejectUnauthorized: false,
    });
    socket.once('secureConnect', () => {
      const served = socket.getPeerX509Certificate();
      socket.destroy();
      resolve(
        served === undefined || served.fingerprint256 === ours
          ? null
          : served.issuer.replaceAll('\n', ', '),
      );
    });
    socket.once('error', reject);
  });
}
