import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { createServer as createNetServer, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig, type Config } from '../../apps/api/src/config.ts';
import { assertSafeStartup, StartupCheckError } from '../../apps/api/src/security/startup.ts';
import { s3TestGate } from '../../apps/api/storage/testing/s3-env.ts';
import { setupE2eBucket } from '../../e2e/global-setup.ts';
import { e2eDatabase } from '../../e2e/helpers/databases.ts';
import {
  anonymousHead,
  bucketTarget,
  e2eBucket,
  hostedEnv,
  serverS3Env,
} from '../../e2e/helpers/object-store.ts';
import {
  loopbackInterceptor,
  selfSignedCertificate,
  startTlsEndpoint,
} from '../../e2e/helpers/tls.ts';

const ADMIN_URL = 'postgres://ram%40part:p%3Ass%2Fword@db.example.test:5433/rampart'; // gitleaks:allow
// A fixed test key only, the same shape the hosted e2e server uses.
const HOSTED_KEY = '0f1e2d3c4b5a69788796a5b4c3d2e1f0'.repeat(2); // gitleaks:allow
const NO_FIPS = { fipsEnabled: () => false };

/** The five variables as the compose RustFS and ubuntu CI give them. */
const RUN = {
  TEST_S3_ENDPOINT: 'http://127.0.0.1:5446',
  TEST_S3_BUCKET: 'rampart',
  TEST_S3_ACCESS_KEY: 'rampart',
  TEST_S3_SECRET: 'rampart-dev-secret', // gitleaks:allow
  TEST_S3_REGION: 'us-east-1',
};
const VARS = Object.keys(RUN);

/** What `e2eBucket` makes of `RUN`: the api's S3Config. */
const BUCKET = {
  endpoint: 'http://127.0.0.1:5446',
  bucket: 'rampart',
  accessKeyId: 'rampart',
  secretAccessKey: 'rampart-dev-secret', // gitleaks:allow
  region: 'us-east-1',
};

/** A hosted server's own settings, as security.spec.ts starts it, around `env`. */
function hostedServer(env: Record<string, string>) {
  return {
    HOSTED: 'true',
    SERVE_WEB: 'true',
    RATE_LIMIT_MULTIPLIER: '1',
    LOG_LEVEL: 'warn',
    RAMPART_SECRET_KEY: HOSTED_KEY,
    ...env,
  };
}

/** The startup rules `config` breaks, in order. */
function brokenRules(config: Config): string[] {
  try {
    assertSafeStartup(config, NO_FIPS);
    return [];
  } catch (error) {
    if (error instanceof StartupCheckError) return error.rules;
    throw error;
  }
}

const servers: Server[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((done) =>
      server.close(() => {
        done();
      }),
    );
  }
});

/** A stand-in bucket: answers `status` to everything and records each request. */
async function startStub(status: number) {
  const seen: { method: string | undefined; url: string | undefined; signed: boolean }[] = [];
  const server = createServer((request, response) => {
    seen.push({
      method: request.method,
      url: request.url,
      signed: request.headers.authorization !== undefined,
    });
    response.writeHead(status);
    response.end();
  });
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

/** What a call rejected with, or null when it resolved. */
async function rejection(promise: Promise<unknown>): Promise<Error | null> {
  try {
    await promise;
    return null;
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
}

describe('the e2e run and its bucket', () => {
  it('the run has a bucket only when all five TEST_S3_* are set', () => {
    expect(VARS).toEqual([
      'TEST_S3_ENDPOINT',
      'TEST_S3_BUCKET',
      'TEST_S3_ACCESS_KEY',
      'TEST_S3_SECRET',
      'TEST_S3_REGION',
    ]);
    expect(e2eBucket(RUN)).toEqual(BUCKET);
    // The endpoint loses its trailing slashes; required or not, a full set is the bucket.
    expect(e2eBucket({ ...RUN, TEST_S3_ENDPOINT: 'http://127.0.0.1:5446//' })).toEqual(BUCKET);
    expect(e2eBucket({ ...RUN, TEST_S3_REQUIRED: 'true' })).toEqual(BUCKET);

    // Unset, empty or partial: no bucket.
    expect(e2eBucket({})).toBeNull();
    expect(e2eBucket(Object.fromEntries(VARS.map((name) => [name, ''])))).toBeNull();
    for (const name of VARS) {
      expect(e2eBucket({ ...RUN, [name]: undefined }), name).toBeNull();
      expect(e2eBucket({ ...RUN, [name]: '' }), name).toBeNull();
    }
    // Only exactly 'true' requires one.
    for (const value of ['false', '', 'TRUE', '1']) {
      expect(e2eBucket({ TEST_S3_REQUIRED: value }), value).toBeNull();
    }

    // Required with one missing: it throws naming the first one missing, and no value.
    expect(() => e2eBucket({ TEST_S3_REQUIRED: 'true' })).toThrow(
      /^TEST_S3_ENDPOINT is not set; TEST_S3_REQUIRED=true/,
    );
    for (const name of VARS) {
      let message = '';
      try {
        e2eBucket({ ...RUN, [name]: '', TEST_S3_REQUIRED: 'true' });
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }
      expect(message, name).toBe(
        `${name} is not set; TEST_S3_REQUIRED=true needs the S3 tests to run`,
      );
      for (const value of Object.values(RUN)) expect(message, name).not.toContain(value);
    }

    // One rule for every S3 suite: these answers come from the api's gate, s3TestGate, so e2e
    // and the S3 test suites can't drift apart, and the e2e helper keeps no list of its own.
    const envs: NodeJS.ProcessEnv[] = [
      RUN,
      { ...RUN, TEST_S3_ENDPOINT: 'http://127.0.0.1:5446//' },
      { ...RUN, TEST_S3_REQUIRED: 'true' },
      {},
      { TEST_S3_REQUIRED: 'true' },
      { TEST_S3_REQUIRED: 'TRUE' },
      ...VARS.flatMap((name) => [
        { ...RUN, [name]: undefined },
        { ...RUN, [name]: '' },
        { ...RUN, [name]: '', TEST_S3_REQUIRED: 'true' },
      ]),
    ];
    for (const env of envs) {
      const gate = s3TestGate(env);
      const label = JSON.stringify(env);
      if (gate.state === 'fail') {
        expect(() => e2eBucket(env), label).toThrow(gate.message);
      } else {
        expect(e2eBucket(env), label).toEqual(gate.state === 'run' ? gate.config : null);
      }
    }
    const helper = readFileSync(
      join(import.meta.dirname, '..', '..', 'e2e', 'helpers', 'object-store.ts'),
      'utf8',
    );
    expect(helper).toContain("from '../../apps/api/storage/testing/s3-env.ts'");
    expect(helper).not.toMatch(/'TEST_S3_(?:ENDPOINT|BUCKET|ACCESS_KEY|SECRET|REGION)'/);
  });

  it('servers without a bucket get the S3 keys blank', () => {
    expect(serverS3Env(null)).toEqual({
      S3_ENDPOINT: '',
      S3_BUCKET: '',
      S3_ACCESS_KEY_ID: '',
      S3_SECRET_ACCESS_KEY: '',
      S3_REGION: '',
    });
    expect(serverS3Env(BUCKET)).toEqual({
      S3_ENDPOINT: 'http://127.0.0.1:5446',
      S3_BUCKET: 'rampart',
      S3_ACCESS_KEY_ID: 'rampart',
      S3_SECRET_ACCESS_KEY: 'rampart-dev-secret', // gitleaks:allow
      S3_REGION: 'us-east-1',
    });
    // Spread over a shell's S3_*, the blanks leave a server with no S3 settings, and the bucket
    // leaves it with exactly the bucket's.
    const shell = {
      S3_ENDPOINT: 'https://s3.shell.example',
      S3_BUCKET: 'shell-bucket',
      S3_ACCESS_KEY_ID: 'shell-key',
      S3_SECRET_ACCESS_KEY: 'shell-secret-value', // gitleaks:allow
      S3_REGION: 'eu-west-1',
    };
    expect(loadConfig({ ...shell, ...serverS3Env(null) }).s3).toBeNull();
    expect(loadConfig({ ...shell, ...serverS3Env(BUCKET) }).s3).toEqual(BUCKET);
  });

  it('the hosted env passes the hosted startup rules', () => {
    const tls = { url: 'https://127.0.0.1:52143', caFile: join('run', 'hosted', 's3-ca.pem') };
    const { url: databaseUrl } = e2eDatabase('hosted', {
      adminUrl: `${ADMIN_URL}?sslmode=disable`,
    });
    const env = hostedEnv(databaseUrl, BUCKET, tls);
    expect(env).toEqual({
      DATABASE_URL: expect.any(String) as string,
      S3_ENDPOINT: 'https://127.0.0.1:52143',
      S3_BUCKET: 'rampart',
      S3_ACCESS_KEY_ID: 'rampart',
      S3_SECRET_ACCESS_KEY: 'rampart-dev-secret', // gitleaks:allow
      S3_REGION: 'us-east-1',
      NODE_EXTRA_CA_CERTS: tls.caFile,
    });
    // Whatever URL it is given, the hosted server's has sslmode=require, and the bucket is https
    // on 127.0.0.1: the run's TLS endpoint, whose certificate it trusts through the variable.
    expect(new URL(env.DATABASE_URL).searchParams.getAll('sslmode')).toEqual(['require']);
    const endpoint = new URL(env.S3_ENDPOINT);
    expect([endpoint.protocol, endpoint.hostname]).toEqual(['https:', '127.0.0.1']);

    // With HOSTED, SERVE_WEB and the key it passes loadConfig and every startup rule.
    const config = loadConfig(hostedServer(env));
    expect(config.hosted).toBe(true);
    expect(config.serveWeb).toBe(true);
    expect(config.secretKeyHex).toBe(HOSTED_KEY);
    expect(config.databaseUrl).toBe(env.DATABASE_URL);
    expect(config.s3).toEqual({ ...BUCKET, endpoint: tls.url });
    expect(brokenRules(config)).toEqual([]);

    // The bucket's own http endpoint is what hosted mode refuses.
    const plain = hostedEnv(databaseUrl, BUCKET, { ...tls, url: BUCKET.endpoint });
    expect(brokenRules(loadConfig(hostedServer(plain)))).toEqual(['hosted-s3-https']);
  });

  it('without sslmode, hosted-database-tls fires', () => {
    const tls = { url: 'https://127.0.0.1:52143', caFile: join('run', 'hosted', 's3-ca.pem') };
    const { url } = e2eDatabase('hosted', { adminUrl: ADMIN_URL });
    const config = loadConfig({ ...hostedServer(hostedEnv(url, BUCKET, tls)), DATABASE_URL: url });
    expect(brokenRules(config)).toEqual(['hosted-database-tls']);
  });

  it('the TLS endpoint fronts the bucket http host and port', () => {
    expect(bucketTarget(BUCKET)).toEqual({ host: '127.0.0.1', port: 5446 });
    expect(bucketTarget({ ...BUCKET, endpoint: 'http://localhost' })).toEqual({
      host: 'localhost',
      port: 80,
    });
    expect(bucketTarget({ ...BUCKET, endpoint: 'http://[::1]:9000' })).toEqual({
      host: '::1',
      port: 9000,
    });
    // An https bucket can't sit behind it: the endpoint passes plain bytes on.
    expect(() => bucketTarget({ ...BUCKET, endpoint: 'https://s3.example.test' })).toThrow(
      /TEST_S3_ENDPOINT must be http/,
    );
  });

  it('the bucket probe needs an answer', { timeout: 30_000 }, async () => {
    // A stand-in for RustFS, which answers an anonymous HEAD with 403.
    const bucket = await startStub(403);
    const env: NodeJS.ProcessEnv = {
      ...RUN,
      TEST_S3_ENDPOINT: `http://127.0.0.1:${String(bucket.port)}/`,
    };
    const logged: string[] = [];
    await setupE2eBucket(env, (line) => logged.push(line));
    // One unsigned HEAD of the bucket, and one line naming it.
    expect(bucket.seen).toEqual([{ method: 'HEAD', url: '/rampart', signed: false }]);
    expect(logged).toEqual([`e2e: bucket rampart at http://127.0.0.1:${String(bucket.port)}`]);
    // Workers load the config again: they see the marker and skip it.
    await setupE2eBucket(env, (line) => logged.push(line));
    expect(bucket.seen).toHaveLength(1);
    expect(logged).toHaveLength(1);

    // Any HTTP answer passes.
    for (const status of [200, 404, 500]) {
      const other = await startStub(status);
      const fresh = { ...RUN, TEST_S3_ENDPOINT: `http://127.0.0.1:${String(other.port)}` };
      await expect(
        setupE2eBucket(fresh, () => undefined),
        String(status),
      ).resolves.toBeUndefined();
    }

    // A closed port stops the run, naming TEST_S3_ENDPOINT, logs nothing and marks nothing.
    const closed: NodeJS.ProcessEnv = {
      ...RUN,
      TEST_S3_ENDPOINT: `http://127.0.0.1:${String(await closedPort())}`,
    };
    const quiet: string[] = [];
    const refused = await rejection(setupE2eBucket(closed, (line) => quiet.push(line)));
    expect(refused?.message).toMatch(/^TEST_S3_ENDPOINT /);
    expect(String(refused?.message)).not.toContain(RUN.TEST_S3_SECRET);
    expect(quiet).toEqual([]);
    expect(Object.keys(closed).filter((name) => name.startsWith('E2E_'))).toEqual([]);

    // No bucket: one line saying so, and nothing sent.
    const none: NodeJS.ProcessEnv = {};
    await setupE2eBucket(none, (line) => quiet.push(line));
    expect(quiet).toEqual(['e2e: no bucket (TEST_S3_* unset), so the hosted checks skip']);
    // Required and missing: it throws before it sends anything.
    await expect(setupE2eBucket({ TEST_S3_REQUIRED: 'true' }, () => undefined)).rejects.toThrow(
      /^TEST_S3_ENDPOINT is not set/,
    );

    // A bucket that never answers: the probe gives up instead of holding the run. (It reads and
    // drops what it gets, so it sees the probe hang up and can close.)
    const silent = createNetServer((socket) => socket.resume());
    await new Promise<void>((done) => silent.listen(0, '127.0.0.1', done));
    try {
      const { port } = silent.address() as AddressInfo;
      await expect(
        anonymousHead(`http://127.0.0.1:${String(port)}/rampart`, { timeoutMs: 300 }),
      ).rejects.toThrow(/no answer in 300 ms/);
    } finally {
      await new Promise<void>((done) => {
        silent.close(() => {
          done();
        });
      });
    }
  });

  it(
    'the probe reaches the bucket through the TLS endpoint, trusting only its certificate',
    { timeout: 30_000 },
    async ({ skip }) => {
      const bucket = await startStub(403);
      const { cert, key } = selfSignedCertificate();
      const endpoint = await startTlsEndpoint({
        cert,
        key,
        target: bucketTarget({ ...BUCKET, endpoint: `http://127.0.0.1:${String(bucket.port)}` }),
      });
      try {
        // Where an antivirus re-signs loopback TLS (Norton on the dev machine), no client that
        // trusts only this certificate can connect: skip there, and fail in CI.
        const interceptor = await loopbackInterceptor(endpoint, cert);
        skip(
          interceptor !== null && process.env.CI !== 'true',
          `loopback TLS is re-signed on this machine by ${String(interceptor)}; CI runs this`,
        );
        expect(interceptor).toBeNull();
        await expect(anonymousHead(`${endpoint.url}/rampart`, { ca: cert })).resolves.toBe(403);
        expect(bucket.seen).toEqual([{ method: 'HEAD', url: '/rampart', signed: false }]);
        // Another certificate is refused.
        const other = selfSignedCertificate().cert;
        await expect(anonymousHead(`${endpoint.url}/rampart`, { ca: other })).rejects.toThrow();
        expect(bucket.seen).toHaveLength(1);
      } finally {
        await endpoint.close();
      }
    },
  );
});
