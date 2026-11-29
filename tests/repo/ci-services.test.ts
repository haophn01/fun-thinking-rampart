import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';

/**
 * The S3 tests' gate. They need all four TEST_S3_* variables. With any of them unset (or empty,
 * as windows CI sets them), the tests skip, unless TEST_S3_REQUIRED is exactly 'true': then they
 * fail, naming the first missing variable, so a CI that should have MinIO can't pass without it.
 */
const S3_VARS = [
  'TEST_S3_ENDPOINT',
  'TEST_S3_BUCKET',
  'TEST_S3_ACCESS_KEY_ID',
  'TEST_S3_SECRET_ACCESS_KEY',
] as const;

interface S3Config {
  endpoint: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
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
      accessKeyId: String(env.TEST_S3_ACCESS_KEY_ID),
      secretAccessKey: String(env.TEST_S3_SECRET_ACCESS_KEY),
    },
  };
}

describe('S3 test gating', () => {
  const full = {
    TEST_S3_ENDPOINT: 'http://127.0.0.1:9000/',
    TEST_S3_BUCKET: 'rampart-dev',
    TEST_S3_ACCESS_KEY_ID: 'rampart',
    TEST_S3_SECRET_ACCESS_KEY: 'rampart-dev-secret', // gitleaks:allow
  };

  it('runs when every variable is set, without the endpoint trailing slash', () => {
    expect(s3Gate(full)).toEqual({
      state: 'run',
      config: {
        endpoint: 'http://127.0.0.1:9000',
        bucket: 'rampart-dev',
        accessKeyId: 'rampart',
        secretAccessKey: 'rampart-dev-secret', // gitleaks:allow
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
    expect(s3Gate({ ...full, TEST_S3_BUCKET: undefined })).toEqual({ state: 'skip' });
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
    const gate = s3Gate({ ...full, TEST_S3_SECRET_ACCESS_KEY: '', TEST_S3_REQUIRED: 'true' });
    expect(gate.state).toBe('fail');
    // Names the variable, never a value.
    expect(gate.state === 'fail' ? gate.message : '').toMatch(/^TEST_S3_SECRET_ACCESS_KEY /);
    expect(JSON.stringify(gate)).not.toContain('rampart-dev-secret');
  });
});

const gate = s3Gate(process.env);

/** Plain fetch, no SDK: the lockfile has no S3 client yet. Unsigned, so MinIO sees anonymous. */
async function status(url: string): Promise<number> {
  const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  await response.arrayBuffer();
  return response.status;
}

const describeS3 = gate.state === 'skip' ? describe.skip : describe;

describeS3('MinIO is up and the bucket is private', () => {
  it('MinIO is up and the bucket is private', async () => {
    if (gate.state === 'fail') throw new Error(gate.message);
    if (gate.state !== 'run') return;
    const { endpoint, bucket } = gate.config;
    expect(await status(`${endpoint}/minio/health/live`)).toBe(200);
    // An anonymous list of the dev bucket is refused: its anonymous access is none.
    expect(await status(`${endpoint}/${bucket}?list-type=2`)).toBe(403);
    // A bucket that doesn't exist answers 404, so the 403 above is about access, not absence.
    const missing = `rampart-missing-${randomBytes(4).toString('hex')}`;
    expect(await status(`${endpoint}/${missing}?list-type=2`)).toBe(404);
  });
});
