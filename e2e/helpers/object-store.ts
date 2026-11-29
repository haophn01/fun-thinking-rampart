// The run's bucket for pnpm e2e. TEST_S3_* name it (the compose RustFS, locally and on ubuntu
// CI), and every e2e server takes its S3_ settings from here, never from the shell: the bucket's,
// or blanks when the run has none. Hosted mode refuses an http bucket, so the hosted server gets
// it over https, through the TLS endpoint security.spec.ts starts in front of it (`./tls.ts`).
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { S3Config } from '../../apps/api/src/config.ts';
import { withSslmodeRequire } from './databases.ts';

/** The five variables that name the run's bucket, in the order a missing one is reported. */
const TEST_S3_VARS = [
  'TEST_S3_ENDPOINT',
  'TEST_S3_BUCKET',
  'TEST_S3_ACCESS_KEY',
  'TEST_S3_SECRET',
  'TEST_S3_REGION',
] as const;

/**
 * The run's bucket, by the S3 test gate's rule: all five TEST_S3_* set give it (the endpoint
 * without its trailing slashes), and any of them unset or empty gives null. With
 * TEST_S3_REQUIRED=true a missing one throws instead, naming it and no value.
 */
export function e2eBucket(env: NodeJS.ProcessEnv = process.env): S3Config | null {
  const value = (name: (typeof TEST_S3_VARS)[number]) => env[name] ?? '';
  const missing = TEST_S3_VARS.find((name) => value(name) === '');
  if (missing !== undefined) {
    if (env.TEST_S3_REQUIRED === 'true') {
      throw new Error(`${missing} is not set; TEST_S3_REQUIRED=true needs the S3 tests to run`);
    }
    return null;
  }
  return {
    endpoint: value('TEST_S3_ENDPOINT').replace(/\/+$/, ''),
    bucket: value('TEST_S3_BUCKET'),
    accessKeyId: value('TEST_S3_ACCESS_KEY'),
    secretAccessKey: value('TEST_S3_SECRET'),
    region: value('TEST_S3_REGION'),
  };
}

/** The five S3_ settings a server reads. A type, not an interface, so it fits any env record. */
export type S3ServerEnv = {
  S3_ENDPOINT: string;
  S3_BUCKET: string;
  S3_ACCESS_KEY_ID: string;
  S3_SECRET_ACCESS_KEY: string;
  S3_REGION: string;
};

/**
 * What every e2e server's env spreads: the bucket's five S3_ settings, or '' for each when there
 * is none, so an S3_* in the shell never reaches a server.
 */
export function serverS3Env(bucket: S3Config | null): S3ServerEnv {
  return {
    S3_ENDPOINT: bucket?.endpoint ?? '',
    S3_BUCKET: bucket?.bucket ?? '',
    S3_ACCESS_KEY_ID: bucket?.accessKeyId ?? '',
    S3_SECRET_ACCESS_KEY: bucket?.secretAccessKey ?? '',
    S3_REGION: bucket?.region ?? '',
  };
}

/** The run's TLS endpoint in front of the bucket: its https URL and its certificate's file. */
export interface HostedTls {
  url: string;
  caFile: string;
}

/**
 * What the hosted server's env spreads: its database with `sslmode=require`, the bucket at the
 * TLS endpoint's https URL, and `NODE_EXTRA_CA_CERTS`, so it trusts that endpoint's certificate.
 */
export function hostedEnv(
  databaseUrl: string,
  bucket: S3Config,
  tls: HostedTls,
): S3ServerEnv & { DATABASE_URL: string; NODE_EXTRA_CA_CERTS: string } {
  return {
    DATABASE_URL: withSslmodeRequire(databaseUrl),
    ...serverS3Env({ ...bucket, endpoint: tls.url }),
    NODE_EXTRA_CA_CERTS: tls.caFile,
  };
}

/**
 * Where the TLS endpoint passes the hosted server's bytes: the bucket endpoint's host and port.
 * It forwards plain bytes, so the bucket must speak http.
 */
export function bucketTarget(bucket: S3Config): { host: string; port: number } {
  const url = new URL(bucket.endpoint);
  if (url.protocol !== 'http:') {
    throw new Error(
      'TEST_S3_ENDPOINT must be http:// (the compose RustFS): the hosted checks reach it through a TLS endpoint of their own',
    );
  }
  return { host: url.hostname.replace(/^\[(.*)\]$/, '$1'), port: Number(url.port || '80') };
}

export interface HeadOptions {
  /** For an https URL: the only certificate to trust. */
  ca?: string;
  /** How long to wait for an answer, from the start; 10 s by default. */
  timeoutMs?: number;
}

/**
 * The status of one unsigned HEAD of `url`: any HTTP answer counts, read and dropped. Rejects when
 * nothing answers in time, naming the wait, or when the connection fails.
 */
export function anonymousHead(url: string, { ca, timeoutMs = 10_000 }: HeadOptions = {}) {
  // A URL that doesn't parse throws here, which rejects the promise.
  return new Promise<number>((resolve, reject) => {
    const request =
      new URL(url).protocol === 'https:'
        ? httpsRequest(url, { method: 'HEAD', agent: false, ...(ca === undefined ? {} : { ca }) })
        : httpRequest(url, { method: 'HEAD', agent: false });
    const timer = setTimeout(() => {
      request.destroy(new Error(`no answer in ${String(timeoutMs)} ms`));
    }, timeoutMs);
    request.on('response', (response) => {
      clearTimeout(timer);
      response.resume();
      resolve(response.statusCode ?? 0);
    });
    request.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    request.end();
  });
}
