import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { S3Config } from '../../apps/api/src/config.ts';
import { EMPTY_PAYLOAD_SHA256, signS3Request } from '../../apps/api/storage/sigv4.ts';
import { S3_TEST_VARS, s3TestGate } from '../../apps/api/storage/testing/s3-env.ts';

// The S3 tests' gate and signer are shared with the store's suites (apps/api/storage/). They need
// all five TEST_S3_* variables. With any of them unset (or empty, as windows CI sets them), the
// tests skip, unless TEST_S3_REQUIRED is exactly 'true': then they fail, naming the first missing
// variable, so a CI that should have RustFS can't pass without it.

describe('S3 test gating', () => {
  const full = {
    TEST_S3_ENDPOINT: 'http://127.0.0.1:5446/',
    TEST_S3_BUCKET: 'rampart',
    TEST_S3_ACCESS_KEY: 'rampart',
    TEST_S3_SECRET: 'rampart-dev-secret', // gitleaks:allow
    TEST_S3_REGION: 'us-east-1',
  };

  it('runs when every variable is set, without the endpoint trailing slash', () => {
    expect(s3TestGate(full)).toEqual({
      state: 'run',
      config: {
        endpoint: 'http://127.0.0.1:5446',
        bucket: 'rampart',
        accessKeyId: 'rampart',
        secretAccessKey: 'rampart-dev-secret', // gitleaks:allow
        region: 'us-east-1',
      },
    });
    // Every trailing slash goes, so the store's URLs never hold "//".
    expect(s3TestGate({ ...full, TEST_S3_ENDPOINT: 'http://127.0.0.1:5446///' })).toMatchObject({
      config: { endpoint: 'http://127.0.0.1:5446' },
    });
    // Required or not, a full set runs.
    expect(s3TestGate({ ...full, TEST_S3_REQUIRED: 'true' }).state).toBe('run');
  });

  it('skips when unset, empty or partly set, unless required', () => {
    expect(s3TestGate({})).toEqual({ state: 'skip' });
    expect(s3TestGate(Object.fromEntries(S3_TEST_VARS.map((name) => [name, ''])))).toEqual({
      state: 'skip',
    });
    expect(s3TestGate({ ...full, TEST_S3_REGION: undefined })).toEqual({ state: 'skip' });
    // Only exactly 'true' requires them.
    for (const value of ['false', '', 'TRUE', '1']) {
      expect(s3TestGate({ TEST_S3_REQUIRED: value }), value).toEqual({ state: 'skip' });
    }
  });

  it('fails naming the first missing variable when required', () => {
    expect(s3TestGate({ TEST_S3_REQUIRED: 'true' })).toEqual({
      state: 'fail',
      message: 'TEST_S3_ENDPOINT is not set; TEST_S3_REQUIRED=true needs the S3 tests to run',
    });
    const gate = s3TestGate({ ...full, TEST_S3_SECRET: '', TEST_S3_REQUIRED: 'true' });
    expect(gate.state).toBe('fail');
    // Names the variable, never a value.
    expect(gate.state === 'fail' ? gate.message : '').toMatch(/^TEST_S3_SECRET /);
    expect(JSON.stringify(gate)).not.toContain('rampart-dev-secret');
  });

  it('signs a request as AWS documents it', () => {
    // The "GET Object" example of AWS's S3 Signature Version 4 docs: its published keys,
    // request and signature (apps/api/storage/sigv4.test.ts has all four of the page's examples).
    const headers = signS3Request({
      method: 'GET',
      url: 'https://examplebucket.s3.amazonaws.com/test.txt',
      region: 'us-east-1',
      accessKeyId: 'AKIAIOSFODNN7EXAMPLE', // gitleaks:allow
      // nosemgrep: generic.secrets.security.detected-generic-secret.detected-generic-secret — AWS's published example key, not a secret
      secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', // gitleaks:allow
      now: new Date('2013-05-24T00:00:00Z'),
      payloadSha256: EMPTY_PAYLOAD_SHA256,
      headers: { range: 'bytes=0-9' },
    });
    expect(headers).toEqual({
      range: 'bytes=0-9',
      'x-amz-date': '20130524T000000Z',
      'x-amz-content-sha256': EMPTY_PAYLOAD_SHA256,
      authorization:
        'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request,' + // gitleaks:allow
        'SignedHeaders=host;range;x-amz-content-sha256;x-amz-date,' +
        'Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41',
    });
  });
});

const gate = s3TestGate(process.env);

/** The status of one request (its body read and dropped), with a timeout so a hang fails. */
async function status(url: string, init: RequestInit = {}): Promise<number> {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(10_000) });
  await response.arrayBuffer();
  return response.status;
}

/** A signed HEAD of a bucket: 200 when it exists and the root user can see it, 404 when not. */
async function headBucket(config: S3Config, bucket: string): Promise<number> {
  const url = `${config.endpoint}/${bucket}`;
  const headers = signS3Request({
    method: 'HEAD',
    url,
    region: config.region,
    accessKeyId: config.accessKeyId,
    secretAccessKey: config.secretAccessKey,
    now: new Date(),
    payloadSha256: EMPTY_PAYLOAD_SHA256,
  });
  return status(url, { method: 'HEAD', headers });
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
