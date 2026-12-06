import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { sql } from 'drizzle-orm';
import { DrizzleQueryError } from 'drizzle-orm/errors';
import { pino } from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { CSRF_HEADER } from './contract';
import { user } from './db/tables';
import { AppError } from './errors';
import { REDACT_PATHS, createLogger, describeDatabaseError } from './logger';
import { createHarness, type Harness } from './testing/harness';
import { requireTestDatabaseUrl } from './testing/pg/env';

const harnesses: Harness[] = [];
afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.close();
});

type RequestLine = { msg?: string; req?: { headers?: Record<string, unknown> } };

describe('logger', () => {
  it('redacts x-csrf-token', async () => {
    const h = await createHarness({ logLevel: 'info' });
    harnesses.push(h);
    const admin = await h.setupAdmin();
    const token = admin.csrfToken;
    expect(token).toEqual(expect.any(String));
    expect(token?.length).toBeGreaterThanOrEqual(16);

    // A write and a read on the session, both carrying the header the client always sends.
    const write = await admin.patch('/api/assessment', { type: 'c3pao' });
    expect(write.statusCode).toBe(200);
    const read = await admin.get('/api/session');
    expect(read.statusCode).toBe(200);
    // A refused write with a wrong token is logged too, and that value never shows either.
    const forged = 'f'.repeat(token?.length ?? 32);
    const refused = await admin.patch(
      '/api/assessment',
      { type: 'self' },
      {
        headers: { [CSRF_HEADER]: forged },
      },
    );
    expect(refused.statusCode).toBe(403);

    const incoming = (h.logs as RequestLine[]).filter((line) => line.msg === 'incoming request');
    const withHeader = incoming.filter((line) => line.req?.headers?.[CSRF_HEADER] !== undefined);
    // Setup is sent before the client has a token; every later request carries one.
    expect(withHeader.length).toBeGreaterThanOrEqual(3);
    for (const line of withHeader) expect(line.req?.headers?.[CSRF_HEADER]).toBe('[Redacted]');

    for (const line of h.logs) {
      const text = JSON.stringify(line);
      expect(text).not.toContain(token);
      expect(text).not.toContain(forged);
    }
    expect(REDACT_PATHS).toContain('req.headers["x-csrf-token"]');
  });
});

describe('redaction paths', () => {
  /** A logger at `trace` whose lines land, parsed, in the returned list. */
  function captured() {
    const lines: Record<string, unknown>[] = [];
    const log = createLogger('trace', {
      write(line: string) {
        lines.push(JSON.parse(line) as Record<string, unknown>);
      },
    });
    return { log, lines };
  }

  it('redacts secret keys one level deep', () => {
    const { log, lines } = captured();
    const secrets = {
      password: 'top-level-password-1',
      currentPassword: 'top-level-current-2',
      newPassword: 'top-level-new-3',
      csrfToken: 'top-level-csrf-4',
      token: 'top-level-token-5',
      code: 'totp-code-918273',
      recoveryCode: 'top-level-recovery-6',
      secret: 'top-level-secret-7',
      otpauthUri: 'otpauth://totp/top-level-uri-8',
      recoveryCodes: ['top-level-codes-9'],
    };
    const nested = {
      password: 'nested-password-1',
      currentPassword: 'nested-current-2',
      newPassword: 'nested-new-3',
      csrfToken: 'nested-csrf-4',
      token: 'nested-token-5',
      code: 'totp-code-372819',
      recoveryCode: 'nested-recovery-6',
      secret: 'nested-secret-7',
      otpauthUri: 'otpauth://totp/nested-uri-8',
      recoveryCodes: ['nested-codes-9'],
    };

    log.info(
      {
        password: secrets.password,
        body: { newPassword: nested.newPassword, code: nested.code, secret: nested.secret },
      },
      'direct',
    );
    log.info(
      { otpauthUri: secrets.otpauthUri, body: { recoveryCodes: nested.recoveryCodes } },
      'mfa',
    );
    log.trace({ ...secrets, body: nested, user: { ...nested } }, 'every key');

    expect(lines).toHaveLength(3);
    const [direct, mfa, every] = lines;
    expect(mfa).toMatchObject({
      msg: 'mfa',
      otpauthUri: '[Redacted]',
      body: { recoveryCodes: '[Redacted]' },
    });
    expect(direct).toMatchObject({
      msg: 'direct',
      password: '[Redacted]',
      body: { newPassword: '[Redacted]', code: '[Redacted]', secret: '[Redacted]' },
    });
    const censored = Object.fromEntries(Object.keys(secrets).map((key) => [key, '[Redacted]']));
    expect(every).toMatchObject({ ...censored, body: censored, user: censored });

    const text = JSON.stringify(lines);
    for (const value of [...Object.values(secrets), ...Object.values(nested)].flat()) {
      expect(text).not.toContain(value);
    }
    for (const key of Object.keys(secrets)) {
      expect(REDACT_PATHS).toContain(key);
      expect(REDACT_PATHS).toContain(`*.${key}`);
    }
  });

  it('sheet words and unlock secrets are redacted by key', () => {
    const { log, lines } = captured();
    // Short or many, so never remembered by value: the key decides.
    const words = ['abacus', 'cabin', 'dwelling', 'echo', 'fable', 'gadget'];
    const unlock = { method: 'password', password: 'G1UN-L0CK-PASS-W0RD' }; // gitleaks:allow (made up for the test)
    const backupPassword = 'G1BK-PASS-W0RD-0123'; // gitleaks:allow (made up for the test)
    const sheet = { words: ['hamper', 'idle'], confirm: [2, 5] };
    // The yearly check sends one word.
    const word = 'jackknife';
    log.info({ words, unlock, backupPassword, sheet, word }, 'top level');
    log.info({ body: { words, unlock, word }, request: { backupPassword, sheet } }, 'one down');
    // Two down is past the paths, as for every other secret key.
    log.info({ outer: { body: { backupPassword: 'two-down-kept' } } }, 'two down');

    expect(lines[0]).toMatchObject({
      words: '[Redacted]',
      unlock: '[Redacted]',
      backupPassword: '[Redacted]',
      sheet: '[Redacted]',
      word: '[Redacted]',
    });
    expect(lines[1]).toMatchObject({
      body: { words: '[Redacted]', unlock: '[Redacted]', word: '[Redacted]' },
      request: { backupPassword: '[Redacted]', sheet: '[Redacted]' },
    });
    expect(lines[2]).toMatchObject({ outer: { body: { backupPassword: 'two-down-kept' } } });
    const text = JSON.stringify(lines.slice(0, 2));
    for (const value of [...words, ...sheet.words, unlock.password, backupPassword, word]) {
      expect(text).not.toContain(value);
    }
    for (const key of ['words', 'unlock', 'backupPassword', 'sheet', 'word']) {
      expect(REDACT_PATHS).toContain(key);
      expect(REDACT_PATHS).toContain(`*.${key}`);
    }
    // The cookie paths stay as they were.
    expect(REDACT_PATHS).toContain('req.headers.cookie');
    expect(REDACT_PATHS).toContain('res.headers["set-cookie"]');
  });

  it('leaves other keys alone and never touches the logged object', () => {
    const { log, lines } = captured();
    const body = { email: 'someone@example.com', password: 'a-password-value' };
    log.info({ body, passwordless: true }, 'kept');
    expect(lines[0]).toMatchObject({
      body: { email: 'someone@example.com', password: '[Redacted]' },
      passwordless: true,
    });
    // Redaction works on the serialized copy: the caller's object keeps its value.
    expect(body.password).toBe('a-password-value');
  });
});

describe('database errors', () => {
  /** The app's logger at `trace`, its lines parsed into the returned list. */
  function captured() {
    const lines: Record<string, unknown>[] = [];
    const log = createLogger('trace', {
      write(line: string) {
        lines.push(JSON.parse(line) as Record<string, unknown>);
      },
    });
    return { log, lines };
  }

  it('database errors never log their values', async () => {
    const h = await createHarness({ logLevel: 'silent' });
    harnesses.push(h);
    // A row the user table's role check refuses. drizzle's error holds the statement and every
    // parameter, in its message and stack too, and the server's detail holds the whole row.
    const notARole: string = 'superuser';
    const row = {
      id: 'u1-row-id-4417',
      email: 'u1-row-4417@example.com',
      displayName: 'U1 Row 4417',
      role: notARole as 'admin',
      passwordHash: '$argon2id$v=19$m=19456,t=2,p=1$dTFzYWx0NDQxNw$dTFoYXNoNDQxNw', // gitleaks:allow
      mfaSecretEnc: 'v1.dTFpdjQ0MTc.dTFzZWFsZWQ0NDE3.dTF0YWc0NDE3', // gitleaks:allow
    };
    const failed: unknown = await h.db
      .insert(user)
      .values(row)
      .then(
        () => null,
        (error: unknown) => error,
      );
    expect(failed).toBeInstanceOf(DrizzleQueryError);
    const query = failed as DrizzleQueryError;
    expect(query.message).toContain(row.passwordHash);
    expect(query.cause).toMatchObject({ code: '23514', constraint_name: 'user_role_check' });
    const server = query.cause as Error & { detail?: string };
    expect(server.detail).toContain(row.mfaSecretEnc);

    const { log, lines } = captured();
    log.error({ err: failed }, 'request failed');
    // Without a message pino would take the error's own, which holds every parameter.
    log.error(failed);
    log.error({ err: failed });
    // Fastify's default error handler passes the error's message as the line's.
    log.error({ err: failed }, query.message);
    log.warn({ err: server }, 'the server refused a row');
    log.error(
      { err: new AppError('db_unavailable', 'The database is not available', { cause: failed }) },
      'wrapped',
    );
    log.error({ err: new AggregateError([failed], 'several writes failed') }, 'several');

    const kept = [
      row.id,
      row.email,
      row.displayName,
      row.passwordHash,
      row.mfaSecretEnc,
      'dTFoYXNoNDQxNw',
      'dTFzZWFsZWQ0NDE3',
      'insert into',
      '"password_hash"',
      'Failed query',
      'params:',
      'Failing row',
      'superuser',
    ];
    for (const [index, line] of lines.entries()) {
      const text = JSON.stringify(line);
      for (const value of kept) expect(text, `line ${String(index + 1)}`).not.toContain(value);
    }
    // Each is its class, code, constraint and table, and nothing else: no message, no stack.
    const named = { errorCode: '23514', constraint: 'user_role_check', table: 'user' };
    const drizzle = { type: 'DrizzleQueryError', ...named };
    expect(lines.map((line) => [line.msg, line.err])).toEqual([
      ['request failed', drizzle],
      ['database error', drizzle],
      ['database error', drizzle],
      ['database error', drizzle],
      ['the server refused a row', { type: 'PostgresError', ...named }],
      [
        'wrapped',
        expect.objectContaining({
          type: 'AppError',
          message: 'The database is not available',
          cause: drizzle,
        }),
      ],
      [
        'several',
        expect.objectContaining({
          type: 'AggregateError',
          message: 'several writes failed',
          aggregateErrors: [drizzle],
        }),
      ],
    ]);

    // The server's own message can hold a value too: here the parameter it couldn't read as a
    // number. postgres.js keeps the statement and parameters on its error unenumerated, so pino
    // never copied those, but it copied the message.
    const unreadable: unknown = await h.db
      .execute(sql`select ${'u1-not-a-number-4417'}::int as n`)
      .then(
        () => null,
        (error: unknown) => error,
      );
    const serverError = (unreadable as DrizzleQueryError).cause;
    expect(serverError).toBeInstanceOf(Error);
    expect((serverError as Error).message).toContain('u1-not-a-number-4417');
    const before = lines.length;
    log.error({ err: unreadable }, 'request failed');
    log.error({ err: serverError }, 'server error');
    expect(lines.slice(before).map((line) => line.err)).toEqual([
      { type: 'DrizzleQueryError', errorCode: '22P02' },
      { type: 'PostgresError', errorCode: '22P02' },
    ]);
    expect(JSON.stringify(lines.slice(before))).not.toContain('u1-not-a-number-4417');

    // Other errors log as they always have: pino's own serializer, message, stack and fields.
    const plain = Object.assign(new Error('a plain failure'), { reason: 'kept as today' });
    const wrapped = new Error('an outer failure', { cause: plain });
    log.error({ err: plain }, 'plain');
    log.error({ err: wrapped }, 'wrapped plain');
    const asPino = (error: Error): unknown =>
      JSON.parse(JSON.stringify(pino.stdSerializers.err(error))) as unknown;
    expect(lines.slice(-2).map((line) => line.err)).toEqual([asPino(plain), asPino(wrapped)]);
  });

  // Spawns reset-mfa (tsx); Windows CI needs far more than vitest's 30 s.
  it('describeDatabaseError gives the logged fields', { timeout: 120_000 }, async () => {
    const h = await createHarness({ logLevel: 'silent' });
    harnesses.push(h);
    const refused = (promise: Promise<unknown>): Promise<unknown> =>
      promise.then(
        () => null,
        (error: unknown) => error,
      );
    // A row the role check refuses, and a value the server can't read as a number.
    const notARole: string = 'superuser';
    const failed = await refused(
      h.db.insert(user).values({
        id: 'e2-row-id-5521',
        email: 'e2-row-5521@example.com',
        displayName: 'E2 Row 5521',
        role: notARole as 'admin',
        passwordHash: 'e2-not-a-hash-5521',
      }),
    );
    const unreadable = await refused(h.db.execute(sql`select ${'e2-not-a-number-5521'}::int`));
    const server = (failed as DrizzleQueryError).cause;
    const databaseErrors = [failed, server, unreadable, (unreadable as Error).cause];

    // Each is described exactly as the logger logs it, and holds none of its values.
    const { log, lines } = captured();
    for (const error of databaseErrors) log.error({ err: error }, 'logged');
    expect(databaseErrors.map((error) => describeDatabaseError(error))).toEqual(
      lines.map((line) => line.err),
    );
    expect(describeDatabaseError(failed)).toEqual({
      type: 'DrizzleQueryError',
      errorCode: '23514',
      constraint: 'user_role_check',
      table: 'user',
    });
    expect(JSON.stringify(databaseErrors.map((e) => describeDatabaseError(e)))).not.toMatch(
      /e2-|superuser|insert into/,
    );

    // Anything else is not a database error, even one that holds one: it keeps its own message.
    const wrapped = new AppError('db_unavailable', 'The database is not available', {
      cause: failed,
    });
    for (const other of [new Error('plain'), wrapped, 'text', null, { message: 'like' }]) {
      expect(describeDatabaseError(other)).toBeNull();
    }

    // reset-mfa prints a failure by the same fields: here, a database that doesn't exist.
    const missing = new URL(requireTestDatabaseUrl());
    missing.pathname = '/rampart_e2_no_such_database';
    const reset = spawnSync(
      process.execPath,
      ['--import', 'tsx', 'src/auth/mfa/cli.ts', 'e2@example.com'],
      {
        cwd: fileURLToPath(new URL('..', import.meta.url)),
        encoding: 'utf8',
        env: { PATH: process.env.PATH ?? '', DATABASE_URL: missing.toString() },
        timeout: 60_000,
      },
    );
    expect(reset.status, `${reset.stdout}${reset.stderr}`).toBe(1);
    expect(reset.stderr).toContain(": database error 3D000: the database doesn't exist\n");
  });
});
