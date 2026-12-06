import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app';
import { base32Decode } from '../../src/auth/mfa/base32';
import type { S3Config } from '../../src/config';
import { loadConfig } from '../../src/config';
import { openPgDb } from '../../src/db';
import { signInThroughApi } from '../../src/testing/harness';
import { pgTestUrl } from '../../src/testing/pg/env';
import { createScratchDatabase, type ScratchDatabase } from '../../src/testing/pg/scratch';
import { expectNoSecrets } from '../../src/testing/redaction';
import { s3TestGate } from '../../storage/testing/s3-env';
import { getRawObject } from '../../storage/testing/s3-objects';
import { TABLE_NAMES } from './tables';
import { buildSqliteFixture, FIXTURE_IDS, type SqliteFixture } from './testing/fixture';
import { suiteTempDir } from '../../src/testing/temp-dir';

const tempDir = suiteTempDir();

// The command as an operator runs it, spawned, into a real Postgres and the RustFS bucket at
// TEST_S3_* (ubuntu CI, or the compose RustFS locally). Without both it skips; with
// TEST_S3_REQUIRED=true and a TEST_S3_* missing, each case fails, naming it. The target is reached
// as a role of its own with a password that changes when URL-encoded, so both forms can be looked
// for in the output.

const apiRoot = resolve(import.meta.dirname, '..', '..');
const gate = s3TestGate(process.env);
const adminUrl = pgTestUrl();

function bucket(): S3Config {
  if (gate.state === 'fail') throw new Error(gate.message);
  if (gate.state === 'skip') throw new Error('TEST_S3_* are not set');
  return gate.config;
}

interface Spawned {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** The command with only the given settings, as the script runs it. */
function runTool(argv: readonly string[], env: Record<string, string>): Promise<Spawned> {
  return new Promise((done, fail) => {
    const child = spawn(
      process.execPath,
      ['--import', 'tsx', 'db/sqlite-to-postgres/cli.ts', ...argv],
      {
        cwd: apiRoot,
        env: {
          PATH: process.env.PATH ?? '',
          SYSTEMROOT: process.env.SYSTEMROOT ?? '',
          TEMP: process.env.TEMP ?? '',
          TMP: process.env.TMP ?? '',
          TMPDIR: process.env.TMPDIR ?? '',
          ...env,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    child.on('error', fail);
    child.on('exit', (code) => {
      done({ code, stdout, stderr });
    });
  });
}

/** A port nothing listens on: an S3 endpoint that can't be reached. */
async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  const address = server.address();
  await new Promise<void>((closed) => {
    server.close(() => {
      closed();
    });
  });
  return typeof address === 'object' && address !== null ? address.port : 1;
}

describe.skipIf(adminUrl === null || gate.state === 'skip')(
  'the command on Postgres and RustFS',
  () => {
    const role = `rampart_t_m1_${randomBytes(4).toString('hex')}`;
    // A password with characters URL-encoding changes. Test credentials for a throwaway role.
    const password = `p@ss:w/rd-${randomBytes(6).toString('hex')}`; // gitleaks:allow
    let dir = '';
    let install: SqliteFixture;
    let moved: ScratchDatabase;
    let spare: ScratchDatabase;
    let success: Spawned | undefined;

    /** The target as the role reaches it. */
    const urlOf = (db: ScratchDatabase) => {
      const admin = new URL(adminUrl ?? '');
      return `postgres://${role}:${encodeURIComponent(password)}@${admin.host}/${db.name}`;
    };
    const settings = (db: ScratchDatabase, overrides: Record<string, string> = {}) => {
      const s3 = bucket();
      return {
        DATABASE_URL: urlOf(db),
        S3_ENDPOINT: s3.endpoint,
        S3_BUCKET: s3.bucket,
        S3_ACCESS_KEY_ID: s3.accessKeyId,
        S3_SECRET_ACCESS_KEY: s3.secretAccessKey,
        S3_REGION: s3.region,
        SECRET_KEY_PATH: install.keyPath,
        ...overrides,
      };
    };
    const flags = () => ['--sqlite', install.sqlitePath, '--files', install.filesPath];

    beforeAll(async () => {
      dir = tempDir('cli-pg-test');
      install = await buildSqliteFixture(join(dir, 'install'));
      const admin = postgres(adminUrl ?? '', { max: 1, onnotice: () => undefined });
      try {
        // The role and password are made here from hex: nothing to escape.
        await admin.unsafe(`create role "${role}" login password '${password}'`);
        moved = await createScratchDatabase(adminUrl ?? '', 'm1cli');
        spare = await createScratchDatabase(adminUrl ?? '', 'm1clispare');
        for (const db of [moved, spare]) {
          await admin.unsafe(`alter database "${db.name}" owner to "${role}"`);
        }
      } finally {
        await admin.end({ timeout: 5 });
      }
    });

    afterAll(async () => {
      for (const db of [moved, spare]) await db.drop();
      const admin = postgres(adminUrl ?? '', { max: 1, onnotice: () => undefined });
      try {
        await admin.unsafe(`drop role if exists "${role}"`);
      } finally {
        await admin.end({ timeout: 5 });
      }
      rmSync(dir, { recursive: true, force: true });
    });

    it('moves an install into Postgres and the bucket', { timeout: 120_000 }, async () => {
      const s3 = bucket();
      // The fixture's files are salted: nothing of this run is in the bucket yet.
      for (const file of install.files) {
        expect((await getRawObject(s3, `files/${file.sha256}`)).status).toBe(404);
      }

      success = await runTool(flags(), settings(moved));
      expect(success.stderr).toBe('');
      expect(success.code, success.stdout).toBe(0);
      const lines = success.stdout.trimEnd().split('\n');
      const expected: RegExp[] = [
        /^Source: .+, \d+ bytes, SHA-256 [0-9a-f]{64}; write-ahead log none$/,
        /^Schema: migration 0006$/,
        /^Key: the key file .+; opens 2 of 2 sealed two-step secrets$/,
        new RegExp(
          `^Target: [^ ]+/${moved.name}, empty; bucket ${s3.bucket} at ${s3.endpoint.replace(/[.]/g, '[.]')}, checked$`,
        ),
        ...TABLE_NAMES.map(
          (name) => new RegExp(`^Table ${name}: source (\\d+), target \\1, rows match$`),
        ),
        /^Next ids: audit_event 13, mfa_recovery_code 21, password_history 4$/,
        /^Files: 4 versions, 3 objects, \d+ bytes, each SHA-256 matched after read-back$/,
        /^Audit chain: Verify ok, 12 of 12 events, head [0-9a-f]{64}$/,
        /^Source unchanged: SHA-256 the same before and after$/,
        /^RESULT: OK$/,
      ];
      expect(lines).toHaveLength(expected.length);
      lines.forEach((line, at) => {
        expect(line).toMatch(expected[at] ?? /^$/);
      });

      // Each object at files/<sha256>, holding its bytes.
      for (const file of install.files) {
        const object = await getRawObject(s3, `files/${file.sha256}`);
        expect(object.status).toBe(200);
        expect(Buffer.from(object.bytes)).toEqual(Buffer.from(file.bytes));
      }

      // The app on that database and bucket signs the admin in and serves every file.
      const handle = openPgDb(urlOf(moved), { max: 2 });
      const app = buildApp({
        config: loadConfig({
          DATABASE_URL: urlOf(moved),
          S3_ENDPOINT: s3.endpoint,
          S3_BUCKET: s3.bucket,
          S3_ACCESS_KEY_ID: s3.accessKeyId,
          S3_SECRET_ACCESS_KEY: s3.secretAccessKey,
          S3_REGION: s3.region,
          RAMPART_SECRET_KEY: install.keyHex,
          RATE_LIMIT_MULTIPLIER: '1000',
          LOG_LEVEL: 'silent',
        }),
        db: handle.db,
      });
      try {
        const at = new Date();
        const session = (await app.inject({ method: 'GET', url: '/api/session' })).json<{
          signInNotice: { digest: string } | null;
        }>();
        const headers = await signInThroughApi(
          app,
          '/api/session',
          {
            email: install.admin.email,
            password: install.admin.password,
            ...(session.signInNotice === null ? {} : { noticeDigest: session.signInNotice.digest }),
          },
          {
            at,
            secrets: new Map([[install.admin.email, base32Decode(install.admin.totpSecret ?? '')]]),
          },
        );
        for (const [url, name] of [
          [`/api/evidence/${FIXTURE_IDS.evidenceFiles}/versions/1/file`, 'ssp-export.pdf'],
          [`/api/evidence/${FIXTURE_IDS.evidenceFiles}/versions/2/file`, 'network.png'],
          [`/api/policies/${FIXTURE_IDS.policy}/versions/1/file`, 'access-control-policy.docx'],
        ] as const) {
          const download = await app.inject({ method: 'GET', url, headers });
          expect(download.statusCode, url).toBe(200);
          const file = install.files.find((candidate) => candidate.name === name);
          expect(download.rawPayload, url).toEqual(Buffer.from(file?.bytes ?? []));
        }
      } finally {
        await app.close();
        await handle.close();
      }
    });

    it('never prints a secret', { timeout: 120_000 }, async () => {
      expect(success?.code, 'the moving run comes first').toBe(0);
      const otherKey = randomBytes(32).toString('hex');

      const wrongKey = await runTool(flags(), settings(spare, { RAMPART_SECRET_KEY: otherKey }));
      expect(wrongKey.code).toBe(1);
      expect(wrongKey.stdout).toMatch(
        /\nRESULT: FAILED: the key opens 0 of 2 sealed two-step secrets: /,
      );

      const notEmpty = await runTool(flags(), settings(moved));
      expect(notEmpty.code).toBe(1);
      expect(notEmpty.stdout).toContain(
        `RESULT: FAILED: the target database ${new URL(adminUrl ?? '').hostname}:`,
      );
      expect(notEmpty.stdout).toMatch(/isn't empty: give the tool a new, empty database/);

      const port = await closedPort();
      const unreachable = await runTool(
        flags(),
        settings(spare, { S3_ENDPOINT: `http://127.0.0.1:${String(port)}` }),
      );
      expect(unreachable.code).toBe(1);
      expect(unreachable.stdout).toContain(
        `RESULT: FAILED: the bucket ${bucket().bucket} at http://127.0.0.1:${String(port)} failed its check: `,
      );

      const key = Buffer.from(install.keyHex, 'hex');
      const other = Buffer.from(otherKey, 'hex');
      const secrets = [
        password,
        encodeURIComponent(password),
        bucket().secretAccessKey,
        ...install.secrets,
        ...[key, other].flatMap((bytes) => [
          bytes.toString('hex'),
          bytes.toString('hex').toUpperCase(),
          bytes.toString('base64'),
          bytes.toString('base64url'),
        ]),
      ];
      const outputs = [success, wrongKey, notEmpty, unreachable].flatMap((run) =>
        run === undefined ? [] : [...run.stdout.split('\n'), ...run.stderr.split('\n')],
      );
      expect(outputs.length).toBeGreaterThan(40);
      expectNoSecrets(outputs, secrets);
    });
  },
);
