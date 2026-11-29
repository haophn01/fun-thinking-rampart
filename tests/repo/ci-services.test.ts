import { createHash, createHmac, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';

/**
 * The S3 tests' gate. They need all five TEST_S3_* variables. With any of them unset (or empty,
 * as windows CI sets them), the tests skip, unless TEST_S3_REQUIRED is exactly 'true': then they
 * fail, naming the first missing variable, so a CI that should have RustFS can't pass without it.
 */
const S3_VARS = [
  'TEST_S3_ENDPOINT',
  'TEST_S3_BUCKET',
  'TEST_S3_ACCESS_KEY',
  'TEST_S3_SECRET',
  'TEST_S3_REGION',
] as const;

interface S3Config {
  endpoint: string;
  bucket: string;
  accessKey: string;
  secret: string;
  region: string;
}

type S3Gate =
  { state: 'run'; config: S3Config } | { state: 'skip' } | { state: 'fail'; message: string };

function s3Gate(env: Record<string, string | undefined>): S3Gate {
  const missing = S3_VARS.find((name) => (env[name] ?? '') === '');
  if (missing !== undefined) {
    return env.TEST_S3_REQUIRED === 'true'
      ? {
          state: 'fail',
          message: `${missing} is not set; TEST_S3_REQUIRED=true needs the S3 tests to run`,
        }
      : { state: 'skip' };
  }
  return {
    state: 'run',
    config: {
      endpoint: String(env.TEST_S3_ENDPOINT).replace(/\/+$/, ''),
      bucket: String(env.TEST_S3_BUCKET),
      accessKey: String(env.TEST_S3_ACCESS_KEY),
      secret: String(env.TEST_S3_SECRET),
      region: String(env.TEST_S3_REGION),
    },
  };
}

interface SignInput {
  method: string;
  url: string;
  region: string;
  accessKey: string;
  secret: string;
  now: Date;
  /** Extra headers to sign and send; fetch adds `host` itself, from the URL. */
  headers?: Record<string, string>;
}

/** The SHA-256 of an empty body: these requests never send one. */
const EMPTY_SHA256 = createHash('sha256').update('').digest('hex');

/** RFC 3986 encoding, as SigV4 wants it (encodeURIComponent leaves !'()* alone). */
function uriEncode(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/**
 * AWS Signature Version 4 for a bodiless S3 request, with node:crypto and no SDK (the lockfile
 * has no S3 client yet). Gives the headers to send: the extras, `x-amz-date`,
 * `x-amz-content-sha256` and `authorization`.
 */
function signV4(input: SignInput): Record<string, string> {
  const url = new URL(input.url);
  const amzDate = input.now
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '');
  const day = amzDate.slice(0, 8);
  const scope = `${day}/${input.region}/s3/aws4_request`;
  const sent: Record<string, string> = {
    ...input.headers,
    'x-amz-date': amzDate,
    'x-amz-content-sha256': EMPTY_SHA256,
  };
  const signed: Record<string, string> = { ...sent, host: url.host };
  const names = Object.keys(signed)
    .map((name) => name.toLowerCase())
    .sort();
  const lower = Object.fromEntries(
    Object.entries(signed).map(([name, value]) => [name.toLowerCase(), value.trim()]),
  );
  const query = [...url.searchParams.entries()]
    .map(([key, value]) => `${uriEncode(key)}=${uriEncode(value)}`)
    .sort()
    .join('&');
  const canonical = [
    input.method,
    url.pathname.split('/').map(uriEncode).join('/'),
    query,
    names.map((name) => `${name}:${String(lower[name])}\n`).join(''),
    names.join(';'),
    EMPTY_SHA256,
  ].join('\n');
  const toSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    scope,
    createHash('sha256').update(canonical).digest('hex'),
  ].join('\n');
  const hmac = (key: string | Buffer, data: string) =>
    createHmac('sha256', key).update(data).digest();
  let key = hmac(`AWS4${input.secret}`, day);
  for (const part of [input.region, 's3', 'aws4_request']) key = hmac(key, part);
  const signature = createHmac('sha256', key).update(toSign).digest('hex');
  return {
    ...sent,
    authorization: `AWS4-HMAC-SHA256 Credential=${input.accessKey}/${scope},SignedHeaders=${names.join(';')},Signature=${signature}`,
  };
}

describe('S3 test gating', () => {
  const full = {
    TEST_S3_ENDPOINT: 'http://127.0.0.1:5446/',
    TEST_S3_BUCKET: 'rampart',
    TEST_S3_ACCESS_KEY: 'rampart',
    TEST_S3_SECRET: 'rampart-dev-secret', // gitleaks:allow
    TEST_S3_REGION: 'us-east-1',
  };

  it('runs when every variable is set, without the endpoint trailing slash', () => {
    expect(s3Gate(full)).toEqual({
      state: 'run',
      config: {
        endpoint: 'http://127.0.0.1:5446',
        bucket: 'rampart',
        accessKey: 'rampart',
        secret: 'rampart-dev-secret', // gitleaks:allow
        region: 'us-east-1',
      },
    });
    // Required or not, a full set runs.
    expect(s3Gate({ ...full, TEST_S3_REQUIRED: 'true' }).state).toBe('run');
  });

  it('skips when unset, empty or partly set, unless required', () => {
    expect(s3Gate({})).toEqual({ state: 'skip' });
    expect(s3Gate(Object.fromEntries(S3_VARS.map((name) => [name, ''])))).toEqual({
      state: 'skip',
    });
    expect(s3Gate({ ...full, TEST_S3_REGION: undefined })).toEqual({ state: 'skip' });
    // Only exactly 'true' requires them.
    for (const value of ['false', '', 'TRUE', '1']) {
      expect(s3Gate({ TEST_S3_REQUIRED: value }), value).toEqual({ state: 'skip' });
    }
  });

  it('fails naming the first missing variable when required', () => {
    expect(s3Gate({ TEST_S3_REQUIRED: 'true' })).toEqual({
      state: 'fail',
      message: 'TEST_S3_ENDPOINT is not set; TEST_S3_REQUIRED=true needs the S3 tests to run',
    });
    const gate = s3Gate({ ...full, TEST_S3_SECRET: '', TEST_S3_REQUIRED: 'true' });
    expect(gate.state).toBe('fail');
    // Names the variable, never a value.
    expect(gate.state === 'fail' ? gate.message : '').toMatch(/^TEST_S3_SECRET /);
    expect(JSON.stringify(gate)).not.toContain('rampart-dev-secret');
  });

  it('signs a request as AWS documents it', () => {
    // The "GET Object" example of AWS's S3 Signature Version 4 docs: its published keys,
    // request and signature.
    const headers = signV4({
      method: 'GET',
      url: 'https://examplebucket.s3.amazonaws.com/test.txt',
      region: 'us-east-1',
      accessKey: 'AKIAIOSFODNN7EXAMPLE', // gitleaks:allow
      // nosemgrep: generic.secrets.security.detected-generic-secret.detected-generic-secret — AWS's published example key, not a secret
      secret: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', // gitleaks:allow
      now: new Date('2013-05-24T00:00:00Z'),
      headers: { range: 'bytes=0-9' },
    });
    expect(headers).toEqual({
      range: 'bytes=0-9',
      'x-amz-date': '20130524T000000Z',
      'x-amz-content-sha256': EMPTY_SHA256,
      authorization:
        'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request,' + // gitleaks:allow
        'SignedHeaders=host;range;x-amz-content-sha256;x-amz-date,' +
        'Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41',
    });
  });
});

const gate = s3Gate(process.env);

/** The status of one request (its body read and dropped), with a timeout so a hang fails. */
async function status(url: string, init: RequestInit = {}): Promise<number> {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(10_000) });
  await response.arrayBuffer();
  return response.status;
}

/** A signed HEAD of a bucket: 200 when it exists and the root user can see it, 404 when not. */
async function headBucket(config: S3Config, bucket: string): Promise<number> {
  const url = `${config.endpoint}/${bucket}`;
  return status(url, {
    method: 'HEAD',
    headers: signV4({ ...config, method: 'HEAD', url, now: new Date() }),
  });
}

const describeS3 = gate.state === 'skip' ? describe.skip : describe;

describeS3('RustFS is up and the bucket is private', () => {
  it('RustFS is up and the bucket is private', async () => {
    if (gate.state === 'fail') throw new Error(gate.message);
    if (gate.state !== 'run') return;
    const { config } = gate;
    expect(await status(`${config.endpoint}/health/ready`)).toBe(200);
    // The bucket exists, and the test credentials (and their signature) are accepted.
    expect(await headBucket(config, config.bucket)).toBe(200);
    // A signed check tells a missing bucket apart (an anonymous one answers 403 for both).
    const missing = `rampart-missing-${randomBytes(4).toString('hex')}`;
    expect(await headBucket(config, missing)).toBe(404);
    // An anonymous list of the existing bucket is refused: its anonymous access is private.
    expect(await status(`${config.endpoint}/${config.bucket}?list-type=2`)).toBe(403);
  });
});
