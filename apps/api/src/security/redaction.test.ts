import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { LightMyRequestResponse } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as backup from '../../ops/backup';
import { loadWordlist, newBackupPassword } from '../../ops/backup';
import { sessionCookieName } from '../auth/cookie';
import { base32Decode } from '../auth/mfa/base32';
import { totpAt } from '../auth/mfa/totp';
import {
  mfaEnrolledResponseSchema,
  mfaEnrollmentResponseSchema,
  recoverySheetCreatedSchema,
  recoverySheetStateSchema,
  type BackupDrive,
  type EngineSecret,
} from '../contract';
import { openPgDb } from '../db';
import { createLogger } from '../logger';
import { listDrives } from '../ops/places-probe';
import {
  ADMIN,
  HARNESS_MFA_SECRET,
  HARNESS_SECRET_KEY,
  createHarness,
  type Client,
  type Harness,
  type HarnessOptions,
} from '../testing/harness';
import { MIN_SECRET_LENGTH, expectNoSecrets } from '../testing/redaction';
import { requireTestDatabaseUrl } from '../testing/pg/env';
import { loadSecretKey, readSecretKey, resolveMasterKey } from './secret-key';
import { REDACTED } from './secret-values';

// A new Recovery Sheet's words are drawn for real, except where a test looks for them in the
// logs: there they are the list's six longest, which no log line could hold by chance.
vi.mock('../../ops/backup', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../ops/backup')>();
  return { ...actual, newSheetWords: vi.fn(actual.newSheetWords) };
});

// This PC's drive list runs a PowerShell script, and is empty off Windows: the setup restore
// (P1: before the first admin, only a drive in this computer) gets a USB stick instead.
vi.mock('../ops/places-probe', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../ops/places-probe')>();
  return { ...actual, listDrives: vi.fn(actual.listDrives) };
});

/** A USB stick in the PC, and a folder on it: the setup restore's place. */
const STICK: BackupDrive = {
  root: 'E:\\',
  label: 'BACKUP',
  kind: 'usb',
  freeBytes: 58e9,
  totalBytes: 64e9,
};
const STICK_PLACE = 'E:\\Rampart backups';

const harnesses: Harness[] = [];

async function harness(options: HarnessOptions): Promise<Harness> {
  const made = await createHarness(options);
  harnesses.push(made);
  return made;
}

afterEach(async () => {
  vi.mocked(listDrives).mockReset();
  for (const made of harnesses.splice(0)) await made.close();
});

const WRONG_PASSWORD = 'not the right password';
const USER_EMAIL = 'casey@example.com';
const USER_PASSWORD = 'contributor first password';
const RESET_PASSWORD = 'contributor reset password';
/** On the bundled blocklist, so the change refuses it. */
const TOO_COMMON_PASSWORD = 'QwertyUiop12';
const CHANGED_PASSWORD = 'contributor chosen password';
const NOTICE = 'Authorised use only. Use of this system is monitored and recorded.';

/** The routes of sec-auth's flows, each of which must show in the logs it scans. */
const NEW_FLOW_ROUTES = [
  'POST /api/session/password',
  'POST /api/session/lock',
  'POST /api/session/unlock',
  'PUT /api/settings/sign-in-notice',
];

/** sec-mfa's session routes, each of which must show in the logs it scans. */
const MFA_FLOW_ROUTES = [
  'POST /api/session/mfa/enroll',
  'POST /api/session/mfa/enroll/confirm',
  'POST /api/session/mfa/verify',
];
/** The admin reset of a user's MFA, by its URL with the id in it. */
const MFA_RESET_URL = /^\/api\/users\/[^/]+\/mfa\/reset$/;
const STEP_MS = 30_000;

/** Every value a log line must never hold, gathered as the flows run. */
class Secrets {
  readonly values = new Set<string>([
    ADMIN.password,
    WRONG_PASSWORD,
    USER_PASSWORD,
    RESET_PASSWORD,
    TOO_COMMON_PASSWORD,
    CHANGED_PASSWORD,
    HARNESS_SECRET_KEY,
    HARNESS_MFA_SECRET,
  ]);

  /** Keeps a TOTP code as it would sit in a JSON body: quoted, so 8 characters. */
  code(code: string): string {
    this.values.add(`"${code}"`);
    return code;
  }

  /** Keeps each recovery code as shown and as normalized (no dash). */
  recoveryCodes(codes: readonly string[]): void {
    for (const code of codes) {
      this.values.add(code);
      this.values.add(code.replace('-', ''));
    }
  }

  /** Keeps the client's session token and CSRF token as they are now. */
  client(c: Client): void {
    if (c.cookie !== null) this.values.add(c.cookie);
    if (c.csrfToken !== null) this.values.add(c.csrfToken);
  }

  /** Keeps every Set-Cookie line and the value it sets. */
  response(response: LightMyRequestResponse): LightMyRequestResponse {
    const header = response.headers['set-cookie'];
    const lines = header === undefined ? [] : Array.isArray(header) ? header : [header];
    for (const line of lines) {
      this.values.add(line);
      const value = /^[^=]+=([^;]*)/.exec(line)?.[1] ?? '';
      if (value !== '') this.values.add(value);
    }
    return response;
  }
}

/**
 * The auth flows: setup, sign-in right and wrong, creating a user with a temporary password,
 * their forced change (refused as too common, refused as reused, then done), resetting their
 * password, lock and unlock (wrong, then right), setting the sign-in notice and an acknowledged
 * sign-in, a CSRF-checked write, sign-out, and a 500. Returns every secret they used or were
 * handed.
 */
async function runFlows(h: Harness): Promise<string[]> {
  const secrets = new Secrets();
  secrets.values.add(h.keys.mfaSecret.toString('hex'));
  secrets.values.add(h.keys.recoveryCode.toString('hex'));
  const cookieName = sessionCookieName(h.config);

  const setup = h.client();
  const made = secrets.response(await setup.post('/api/setup', ADMIN));
  expect(made.statusCode).toBe(201);
  expect(setup.cookie).not.toBeNull();
  secrets.client(setup);

  // Setup leaves the admin to enroll: a new secret, its URI, then confirm and the recovery codes.
  const enrolling = secrets.response(await setup.post('/api/session/mfa/enroll'));
  expect(enrolling.statusCode).toBe(200);
  const enrollment = mfaEnrollmentResponseSchema.parse(enrolling.json());
  secrets.values.add(enrollment.secret);
  secrets.values.add(enrollment.otpauthUri);
  secrets.values.add(enrollment.qr.path);
  const adminSecret = base32Decode(enrollment.secret);
  const codeNow = () => secrets.code(totpAt(adminSecret, h.clock.now()));
  const confirmed = secrets.response(
    await setup.post('/api/session/mfa/enroll/confirm', { code: codeNow() }),
  );
  expect(confirmed.statusCode).toBe(200);
  const recoveryCodes = mfaEnrolledResponseSchema.parse(confirmed.json()).recoveryCodes;
  secrets.recoveryCodes(recoveryCodes);
  secrets.client(setup);

  const wrong = h.client();
  const refused = secrets.response(
    await wrong.post('/api/session', { email: ADMIN.email, password: WRONG_PASSWORD }),
  );
  expect(refused.statusCode).toBe(401);

  const admin = h.client();
  const signedIn = secrets.response(
    await admin.post('/api/session', { email: ADMIN.email, password: ADMIN.password }),
  );
  expect(signedIn.statusCode).toBe(200);
  expect(admin.cookie).not.toBeNull();
  expect(admin.csrfToken).not.toBeNull();
  expect(signedIn.cookies.map((c) => c.name)).toEqual([cookieName]);
  secrets.client(admin);
  // The challenge: a wrong code, then the next step's right one (each step is accepted once).
  const wrongCode = secrets.response(
    await admin.post('/api/session/mfa/verify', { code: secrets.code('000000') }),
  );
  expect(wrongCode.statusCode).toBe(401);
  h.clock.advance(STEP_MS);
  const verified = secrets.response(
    await admin.post('/api/session/mfa/verify', { code: codeNow() }),
  );
  expect(verified.statusCode, verified.body).toBe(200);
  secrets.client(admin);
  // A second sign-in passes with a recovery code instead.
  const byCode = h.client();
  expect(
    secrets.response(
      await byCode.post('/api/session', { email: ADMIN.email, password: ADMIN.password }),
    ).statusCode,
  ).toBe(200);
  secrets.client(byCode);
  const recovered = secrets.response(
    await byCode.post('/api/session/mfa/verify', { recoveryCode: recoveryCodes[0] }),
  );
  expect(recovered.statusCode, recovered.body).toBe(200);
  secrets.client(byCode);

  const created = secrets.response(
    await admin.post('/api/users', {
      email: USER_EMAIL,
      displayName: 'Casey Contributor',
      role: 'contributor',
      password: USER_PASSWORD,
    }),
  );
  expect(created.statusCode).toBe(201);
  const userId = created.json<{ user: { id: string } }>().user.id;

  // The admin-set password is temporary: the user must change it before anything else.
  const user = await h.signIn(USER_EMAIL, USER_PASSWORD, { temporary: true });
  secrets.client(user);
  expect(user.user).not.toBeNull();
  const gated = secrets.response(await user.get('/api/assessment'));
  expect(gated.statusCode).toBe(403);
  expect(gated.json<{ error: { code: string } }>().error.code).toBe('password_change_required');
  const common = secrets.response(
    await user.post('/api/session/password', {
      currentPassword: USER_PASSWORD,
      newPassword: TOO_COMMON_PASSWORD,
    }),
  );
  expect(common.statusCode).toBe(400);
  expect(common.json<{ error: { code: string } }>().error.code).toBe('password_too_common');
  const reused = secrets.response(
    await user.post('/api/session/password', {
      currentPassword: USER_PASSWORD,
      newPassword: USER_PASSWORD,
    }),
  );
  expect(reused.statusCode).toBe(400);
  expect(reused.json<{ error: { code: string } }>().error.code).toBe('password_reused');
  const changed = secrets.response(
    await user.post('/api/session/password', {
      currentPassword: USER_PASSWORD,
      newPassword: CHANGED_PASSWORD,
    }),
  );
  expect(changed.statusCode).toBe(200);
  expect(changed.json<{ mustChangePassword: boolean }>().mustChangePassword).toBe(false);
  // The change rotates the session: keep the new token and CSRF token too.
  secrets.client(user);

  // A reset sets a new temporary password and ends the user's sessions.
  const reset = secrets.response(
    await admin.patch(`/api/users/${userId}`, { password: RESET_PASSWORD }),
  );
  expect(reset.statusCode).toBe(200);
  // An admin reset of the user's two-step sign-in (the harness enrolled them).
  const mfaReset = secrets.response(await admin.post(`/api/users/${userId}/mfa/reset`));
  expect(mfaReset.statusCode, mfaReset.body).toBe(200);
  const again = await h.signIn(USER_EMAIL, RESET_PASSWORD);
  secrets.client(again);

  // Lock, a wrong unlock, then the right one.
  const locked = secrets.response(await again.post('/api/session/lock'));
  expect(locked.statusCode).toBe(204);
  const wrongUnlock = secrets.response(
    await again.post('/api/session/unlock', { password: WRONG_PASSWORD }),
  );
  expect(wrongUnlock.statusCode).toBe(401);
  const unlocked = secrets.response(
    await again.post('/api/session/unlock', { password: RESET_PASSWORD }),
  );
  expect(unlocked.statusCode).toBe(200);
  expect(unlocked.json<{ locked: boolean }>().locked).toBe(false);

  // The admin sets a sign-in notice; the next sign-in acknowledges it by its digest.
  const notice = secrets.response(
    await admin.put('/api/settings/sign-in-notice', { text: NOTICE }),
  );
  expect(notice.statusCode).toBe(200);
  const digest = notice.json<{ signInNotice: { digest: string } }>().signInNotice.digest;
  const acknowledging = h.client();
  const acknowledged = secrets.response(
    await acknowledging.post('/api/session', {
      email: USER_EMAIL,
      password: RESET_PASSWORD,
      noticeDigest: digest,
    }),
  );
  expect(acknowledged.statusCode).toBe(200);
  secrets.client(acknowledging);

  // A write that passes the CSRF check, and one sent with no token, which it refuses.
  const write = secrets.response(await admin.patch('/api/assessment', { type: 'c3pao' }));
  expect(write.statusCode).toBe(200);
  const forged = secrets.response(
    await admin.patch('/api/assessment', { type: 'self' }, { headers: { 'x-csrf-token': null } }),
  );
  expect(forged.statusCode).toBe(403);

  const signedOut = secrets.response(await again.delete('/api/session'));
  expect(signedOut.statusCode).toBeLessThan(300);

  // A 500: the database goes away under a signed-in request.
  await h.closeDatabase();
  const failed = secrets.response(await admin.get('/api/users'));
  expect(failed.statusCode).toBe(500);

  return [...secrets.values];
}

interface Line {
  msg?: string;
  level?: number;
  req?: { method?: string; url?: string; headers?: Record<string, unknown> };
  res?: { headers?: Record<string, unknown> };
}

/** Proof the logs were really written and redaction really ran, so a clean scan means something. */
function expectRedactedTraffic(h: Harness): void {
  const lines = h.logs as Line[];
  const incoming = lines.filter((line) => line.msg === 'incoming request');
  expect(incoming.length).toBeGreaterThanOrEqual(10);
  // This sprint's routes were all logged: change password, lock, unlock and the notice.
  const routes = new Set(
    incoming.map((line) => `${line.req?.method ?? ''} ${line.req?.url ?? ''}`),
  );
  for (const route of NEW_FLOW_ROUTES) expect(routes, route).toContain(route);
  for (const route of MFA_FLOW_ROUTES) expect(routes, route).toContain(route);
  expect(incoming.some((line) => MFA_RESET_URL.test(line.req?.url ?? ''))).toBe(true);
  const withCookie = incoming.filter((line) => line.req?.headers?.cookie !== undefined);
  expect(withCookie.length).toBeGreaterThan(0);
  for (const line of withCookie) expect(line.req?.headers?.cookie).toBe('[Redacted]');
  const withCsrf = incoming.filter((line) => line.req?.headers?.['x-csrf-token'] !== undefined);
  expect(withCsrf.length).toBeGreaterThan(0);
  for (const line of withCsrf) expect(line.req?.headers?.['x-csrf-token']).toBe('[Redacted]');
  const setting = lines.filter((line) => line.res?.headers?.['set-cookie'] !== undefined);
  expect(setting.length).toBeGreaterThan(0);
  for (const line of setting) expect(line.res?.headers?.['set-cookie']).toBe('[Redacted]');
  // The 500 was logged with its error.
  expect(lines.some((line) => line.level === 50 && line.msg === 'request failed')).toBe(true);
}

describe('log redaction', () => {
  it('no secret reaches the logs in local mode', async () => {
    const h = await harness({ logLevel: 'trace' });
    expect(h.config.hosted).toBe(false);
    expect(h.config.logLevel).toBe('trace');

    const secrets = await runFlows(h);
    expect(secrets.length).toBeGreaterThanOrEqual(10);
    expectRedactedTraffic(h);
    expectNoSecrets(h.logs, secrets);
  });

  it('no secret reaches the logs in hosted mode', async () => {
    // `info` is the most a hosted api logs: the startup check refuses `debug` and `trace`.
    const h = await harness({ env: { HOSTED: 'true', LOG_LEVEL: 'info' } });
    expect(h.config.hosted).toBe(true);
    expect(h.config.logLevel).toBe('info');
    expect(sessionCookieName(h.config)).toBe('__Host-rampart_session');

    const secrets = await runFlows(h);
    expect(secrets.length).toBeGreaterThanOrEqual(10);
    expectRedactedTraffic(h);
    expectNoSecrets(h.logs, secrets);
  });

  it('a rejected request logs its error code, not hidden by the code redaction', async () => {
    const h = await harness({ logLevel: 'info' });
    await h.app.ready();
    const res = await h.app.inject({ method: 'GET', url: '/api/assessment' });
    expect(res.statusCode).toBe(401);
    const rejected = h.logs.filter((line) => line.msg === 'request rejected');
    expect(rejected.length).toBeGreaterThan(0);
    expect(rejected.at(-1)?.errorCode).toBe('unauthenticated');
  });

  it('expectNoSecrets catches and guards', () => {
    const secret = 'planted-session-token';
    const logs = [
      { msg: 'incoming request' },
      { msg: 'request completed', res: { headers: { 'set-cookie': `s=${secret}` } } },
    ];

    expect(() => {
      expectNoSecrets(logs, ['some-other-secret', secret]);
    }).toThrow(/log line 2/);
    // The failure names the line without printing the secret again.
    let message = '';
    try {
      expectNoSecrets(logs, [secret]);
    } catch (error) {
      message = String(error);
    }
    expect(message).toContain('request completed');
    expect(message).not.toContain(secret);

    // Clean lines pass, including a value that only comes close.
    expect(() => {
      expectNoSecrets(logs, ['planted-session-tokem', 'another-secret']);
    }).not.toThrow();
    expect(() => {
      expectNoSecrets([], [secret]);
    }).not.toThrow();

    // A short secret would match by chance, so it is refused even when the logs are empty.
    expect(MIN_SECRET_LENGTH).toBe(8);
    expect(() => {
      expectNoSecrets([], ['x'.repeat(MIN_SECRET_LENGTH - 1)]);
    }).toThrow(/at least 8 characters/);
    expect(() => {
      expectNoSecrets([], ['x'.repeat(MIN_SECRET_LENGTH)]);
    }).not.toThrow();
  });

  it('the database password and the master key never reach a log', async () => {
    // Made up for the test: a pool's password as Setup makes one, and one a URL must escape.
    const poolPassword = 'G1poolPasswordFromTheKeyFile0123456789abcdefABCD'; // gitleaks:allow
    const escapedPassword = 'g1 pool/pass@word+4417:#?'; // gitleaks:allow
    const envKey = 'a1'.repeat(32);
    const fileKey = 'B2C3'.repeat(16);
    const readKey = 'c4D5'.repeat(16);
    const buildKey = 'e6'.repeat(32);
    const folder = mkdtempSync(join(tmpdir(), 'rampart-g1-keys-'));
    let createdKey: string;
    let randomKey: string;
    try {
      // The master key, as each start reads it: from RAMPART_SECRET_KEY, from the key file (here
      // written in capitals, as a person might), created on a first start, and only read by the
      // data-migration tool (here in mixed case). buildApp's own: from RAMPART_SECRET_KEY, or a
      // random key when there is none.
      loadSecretKey({ hosted: false, secretKeyHex: envKey, secretKeyPath: join(folder, 'none') });
      writeFileSync(
        join(folder, 'file.key'),
        `${fileKey}
`,
      );
      loadSecretKey({ hosted: false, secretKeyHex: null, secretKeyPath: join(folder, 'file.key') });
      createdKey = loadSecretKey(
        { hosted: false, secretKeyHex: null, secretKeyPath: join(folder, 'new.key') },
        undefined,
        { lockKeyFile: () => undefined },
      ).toString('hex');
      expect(readFileSync(join(folder, 'new.key'), 'latin1')).toBe(`${createdKey}
`);
      writeFileSync(join(folder, 'read.key'), readKey);
      readSecretKey({ hosted: false, secretKeyHex: null, secretKeyPath: join(folder, 'read.key') });
      resolveMasterKey(undefined, { hosted: false, secretKeyHex: buildKey, secretKeyPath: '' });
      randomKey = resolveMasterKey(undefined, {
        hosted: false,
        secretKeyHex: null,
        secretKeyPath: '',
      }).toString('hex');
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }

    // Each pool's password, as openPgDb opens it (it connects on the first query only).
    const server = new URL(requireTestDatabaseUrl());
    const urls = [poolPassword, escapedPassword].map((password) => {
      const url = new URL(server);
      url.username = 'g1_pool_role';
      url.password = password;
      return url.toString();
    });
    for (const url of urls) await openPgDb(url, { max: 1 }).close();

    // A failure that names them all, in its message, its fields and a url.
    const named = [
      poolPassword,
      escapedPassword,
      envKey,
      fileKey,
      fileKey.toLowerCase(),
      readKey,
      createdKey,
      buildKey,
      randomKey,
    ];
    const lines: string[] = [];
    const log = createLogger('trace', {
      write(line: string) {
        lines.push(line);
      },
    });
    const failure = Object.assign(new Error(`could not sign in with ${named.join(' and ')}`), {
      url: urls[1],
      keys: named,
    });
    log.error({ err: failure }, 'request failed');
    log.fatal(
      { databaseUrl: urls[0], key: envKey.toUpperCase() },
      `api failed to start ${urls[1] ?? ''}`,
    );

    // An app's own request lines: its master key and a pool's password in a url's query.
    const h = await harness({ logLevel: 'trace' });
    await h.app.ready();
    const query = `?key=${HARNESS_SECRET_KEY}&password=${encodeURIComponent(escapedPassword)}`;
    expect((await h.app.inject({ method: 'GET', url: `/api/nothing${query}` })).statusCode).toBe(
      404,
    );
    const requested = h.logs.filter((line) => line.msg === 'incoming request');
    expect(requested.length).toBeGreaterThan(0);
    for (const line of requested) {
      expect((line.req as { url: string }).url).toBe(
        `/api/nothing?key=${REDACTED}&password=${REDACTED}`,
      );
    }

    const written = [...lines, ...h.logs.map((line) => JSON.stringify(line))];
    expect(lines).toHaveLength(2);
    for (const line of lines) expect(line).toContain(REDACTED);
    const forms = [
      ...named,
      envKey.toUpperCase(),
      HARNESS_SECRET_KEY,
      encodeURIComponent(escapedPassword),
      new URL(urls[1] ?? '').password,
    ];
    expectNoSecrets(written, forms);
  });

  it("no request's secret reaches a log, accepted or refused", async () => {
    const root = mkdtempSync(join(tmpdir(), 'rampart-g1-flows-'));
    try {
      await secretFlows(root);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

// ---------- every route that takes a secret, accepted and refused with a bad body ----------

const SAMPLE = fileURLToPath(
  new URL('../../ops/backup/testing/format-1-sample.rampart', import.meta.url),
);
const SAMPLE_INFO = JSON.parse(readFileSync(SAMPLE.replace(/\.rampart$/, '.json'), 'utf8')) as {
  words: string[];
  passwordGroups: string[];
  fixed: { backupId: string };
};
const SAMPLE_FILE = 'Rampart-backup-20261203T000000Z.rampart';
const SAMPLE_PASSWORD = SAMPLE_INFO.passwordGroups.join('-');

/** An installed data folder (install.json, this PC's backup password) and a place with a backup. */
function installedFolders(root: string, name: string): { dataDir: string; place: string } {
  const dataDir = join(root, name, 'data');
  mkdirSync(join(dataDir, 'config'), { recursive: true });
  mkdirSync(join(dataDir, 'key'), { recursive: true });
  writeFileSync(
    join(dataDir, 'config', 'install.json'),
    JSON.stringify({ schema: 1, dataDir, version: '1.0.0' }),
  );
  writeFileSync(join(dataDir, 'key', 'backup-password'), `${newBackupPassword()}\r\n`);
  const place = join(root, name, 'place');
  mkdirSync(place, { recursive: true });
  copyFileSync(SAMPLE, join(place, SAMPLE_FILE));
  return { dataDir, place };
}

/** An engine that stages any backup at once, as the real one does once it is unlocked. */
const stagingEngine =
  (dataDir: string): Parameters<Harness['ops']['answerEngine']>[0] =>
  (request, options) => {
    if (request.command !== 'stage-restore') {
      return { ok: false, command: request.command, code: 'not_set_up', message: 'No backups.' };
    }
    options.onLine?.({ phase: 'unlocked' });
    mkdirSync(join(dataDir, 'restore', 'staged'), { recursive: true });
    return {
      ok: true,
      command: 'stage-restore',
      result: {
        backupId: SAMPLE_INFO.fixed.backupId,
        rampartVersion: '1.0.0',
        stagedAt: new Date(0).toISOString(),
      },
    };
  };

/** Each status, in order, that `send` must answer. */
async function expectStatuses(
  label: string,
  sends: [number, () => Promise<LightMyRequestResponse>][],
): Promise<void> {
  for (const [index, [status, send]] of sends.entries()) {
    const response = await send();
    expect(response.statusCode, `${label} ${String(index + 1)}: ${response.body}`).toBe(status);
  }
}

/** Raw JSON that doesn't parse, holding `secret`: Node's parse error quotes the text it read. */
const brokenJson = (field: string, secret: string) => `{"${field}": "${secret}", "x": tru}`;

/**
 * Setup, sign-in, MFA, a password change, the Recovery Sheet's confirm and check, and restore
 * with words and with a password (before the first admin and after), each sent once with a body
 * it accepts and with bodies it refuses (400): the wrong shape, an unknown field, a value too
 * long, JSON that doesn't parse. The logs, at `trace`, hold none of what was sent.
 */
async function secretFlows(root: string): Promise<void> {
  const secrets = new Set<string>([SAMPLE_PASSWORD, SAMPLE_PASSWORD.replaceAll('-', '')]);
  for (const word of SAMPLE_INFO.words) secrets.add(`"${word}"`);
  const keep = <T extends string>(value: T): T => {
    secrets.add(value);
    return value;
  };
  const rare = [...loadWordlist()].sort((a, b) => b.length - a.length).slice(0, 6);
  for (const word of rare) keep(word);

  // Before the first admin: a restore from Setup's page, with the sheet's words, from a folder on
  // a USB stick in this PC (the engine is a stand-in, so nothing reads it).
  vi.mocked(listDrives).mockResolvedValue([STICK]);
  const before = installedFolders(root, 'before');
  const first = await harness({ logLevel: 'trace', env: installedEnv(before.dataDir) });
  first.ops.answerEngine(stagingEngine(before.dataDir));
  const shop = first.client();
  const words: EngineSecret = { method: 'sheet', words: SAMPLE_INFO.words };
  await expectStatuses('setup restore', [
    [
      400,
      () =>
        shop.post('/api/setup/restore', {
          place: STICK_PLACE,
          file: SAMPLE_FILE,
          unlock: { method: 'sheet', words: SAMPLE_INFO.words.slice(0, 5) },
        }),
    ],
    [
      400,
      () =>
        shop.post('/api/setup/restore', {
          place: STICK_PLACE,
          file: SAMPLE_FILE,
          unlock: words,
          words: SAMPLE_INFO.words,
        }),
    ],
    [
      400,
      () =>
        shop.post('/api/setup/restore', {
          place: STICK_PLACE,
          file: SAMPLE_FILE,
          unlock: { method: 'password', password: keep('g1-setup-restore-password-'.repeat(8)) },
        }),
    ],
    [
      400,
      () =>
        shop.post('/api/setup/restore', undefined, {
          rawBody: brokenJson('password', keep('G1BROKENJSONSETUPRESTORE01')),
          headers: { 'content-type': 'application/json' },
        }),
    ],
    [
      202,
      () =>
        shop.post('/api/setup/restore', { place: STICK_PLACE, file: SAMPLE_FILE, unlock: words }),
    ],
  ]);

  // After it: setup, sign-in, MFA, a password change, the sheet, and an admin's restore.
  const after = installedFolders(root, 'after');
  const h = await harness({ logLevel: 'trace', env: installedEnv(after.dataDir) });
  h.ops.answerEngine(stagingEngine(after.dataDir));
  const admin = h.client();
  const password = keep('g1 the first admin passphrase');
  await expectStatuses('setup', [
    [400, () => admin.post('/api/setup', { ...ADMIN, password: [password] })],
    [400, () => admin.post('/api/setup', { ...ADMIN, password, passwordAgain: password })],
    [
      400,
      () =>
        admin.post('/api/setup', undefined, {
          rawBody: brokenJson('password', password),
          headers: { 'content-type': 'application/json' },
        }),
    ],
    [201, () => admin.post('/api/setup', { ...ADMIN, password })],
  ]);
  secrets.add(admin.cookie ?? 'no cookie yet');

  const enrolling = await admin.post('/api/session/mfa/enroll');
  expect(enrolling.statusCode).toBe(200);
  const enrollment = mfaEnrollmentResponseSchema.parse(enrolling.json());
  keep(enrollment.secret);
  keep(enrollment.otpauthUri);
  const mfaSecret = base32Decode(enrollment.secret);
  const codeNow = () => {
    h.clock.advance(STEP_MS);
    return totpAt(mfaSecret, h.clock.now());
  };
  const code = codeNow();
  secrets.add(`"${code}"`);
  await expectStatuses('enroll confirm', [
    [400, () => admin.post('/api/session/mfa/enroll/confirm', { code: Number(code) })],
    [400, () => admin.post('/api/session/mfa/enroll/confirm', { code, secret: enrollment.secret })],
    [
      400,
      () =>
        admin.post('/api/session/mfa/enroll/confirm', { code: keep(`${code}${'9'.repeat(40)}`) }),
    ],
    [200, () => admin.post('/api/session/mfa/enroll/confirm', { code })],
  ]);
  secrets.add(admin.cookie ?? 'no cookie yet');

  const signingIn = h.client();
  await expectStatuses('sign-in', [
    [
      400,
      () => signingIn.post('/api/session', { email: ADMIN.email, password: { value: password } }),
    ],
    [
      400,
      () => signingIn.post('/api/session', { email: ADMIN.email, password, remember: password }),
    ],
    [
      400,
      () =>
        signingIn.post('/api/session', undefined, {
          rawBody: brokenJson('password', password),
          headers: { 'content-type': 'application/json' },
        }),
    ],
    [200, () => signingIn.post('/api/session', { email: ADMIN.email, password })],
  ]);
  secrets.add(signingIn.cookie ?? 'no cookie yet');
  const verifyCode = codeNow();
  secrets.add(`"${verifyCode}"`);
  await expectStatuses('verify', [
    [400, () => signingIn.post('/api/session/mfa/verify', { code: [verifyCode] })],
    [
      400,
      () =>
        signingIn.post('/api/session/mfa/verify', {
          code: verifyCode,
          recoveryCode: keep('G1RECOVERYCODETYPED'),
        }),
    ],
    [200, () => signingIn.post('/api/session/mfa/verify', { code: verifyCode })],
  ]);
  secrets.add(signingIn.cookie ?? 'no cookie yet');
  secrets.add(signingIn.csrfToken ?? 'no token yet');

  const changed = keep('g1 a changed admin passphrase');
  await expectStatuses('password change', [
    [
      400,
      () =>
        signingIn.post('/api/session/password', {
          currentPassword: password,
          newPassword: [changed],
        }),
    ],
    [
      400,
      () =>
        signingIn.post('/api/session/password', {
          currentPassword: password,
          newPassword: changed,
          confirm: changed,
        }),
    ],
    [
      400,
      () =>
        signingIn.post('/api/session/password', undefined, {
          rawBody: brokenJson('newPassword', changed),
          headers: { 'content-type': 'application/json' },
        }),
    ],
    [
      200,
      () =>
        signingIn.post('/api/session/password', {
          currentPassword: password,
          newPassword: changed,
        }),
    ],
  ]);
  secrets.add(signingIn.cookie ?? 'no cookie yet');
  secrets.add(signingIn.csrfToken ?? 'no token yet');

  // The Recovery Sheet: a new one, its confirm, then the yearly check.
  vi.mocked(backup.newSheetWords).mockReturnValueOnce([...rare]);
  const created = await signingIn.post('/api/ops/recovery-sheet');
  expect(created.statusCode, created.body).toBe(201);
  const sheet = recoverySheetCreatedSchema.parse(created.json());
  expect(sheet.words).toEqual(rare);
  const [a, b] = sheet.confirm;
  const typed = (at: number) => keep(` ${String(at)}. ${(rare[at - 1] ?? '').toUpperCase()},`);
  const confirmWords = { [String(a)]: typed(a), [String(b)]: typed(b) };
  const third = sheet.confirm.includes(1) ? (sheet.confirm.includes(2) ? 3 : 2) : 1;
  await expectStatuses('sheet confirm', [
    [
      400,
      () =>
        signingIn.post('/api/ops/recovery-sheet/confirm', {
          sheetId: sheet.sheetId,
          words: { ...confirmWords, [String(third)]: typed(third) },
        }),
    ],
    [
      400,
      () =>
        signingIn.post('/api/ops/recovery-sheet/confirm', {
          sheetId: sheet.sheetId,
          words: confirmWords,
          sheet: rare,
        }),
    ],
    [
      400,
      () =>
        signingIn.post('/api/ops/recovery-sheet/confirm', {
          sheetId: 'not-a-sheet',
          words: confirmWords,
        }),
    ],
    [
      200,
      () =>
        signingIn.post('/api/ops/recovery-sheet/confirm', {
          sheetId: sheet.sheetId,
          words: confirmWords,
        }),
    ],
  ]);
  const state = recoverySheetStateSchema.parse(
    (await signingIn.get('/api/ops/recovery-sheet')).json(),
  );
  const at = state.checkPosition ?? 1;
  await expectStatuses('sheet check', [
    [400, () => signingIn.post('/api/ops/recovery-sheet/check', { position: 7, word: typed(at) })],
    [
      400,
      () =>
        signingIn.post('/api/ops/recovery-sheet/check', {
          position: at,
          word: typed(at),
          words: rare,
        }),
    ],
    [
      400,
      () =>
        signingIn.post('/api/ops/recovery-sheet/check', {
          position: at,
          word: keep(`g1-${'w'.repeat(120)}`),
        }),
    ],
    [200, () => signingIn.post('/api/ops/recovery-sheet/check', { position: at, word: typed(at) })],
  ]);

  // An admin's restore, with the backup password.
  const byPassword: EngineSecret = { method: 'password', password: SAMPLE_PASSWORD };
  await expectStatuses('restore', [
    [
      400,
      () =>
        signingIn.post('/api/ops/restore', {
          place: after.place,
          file: SAMPLE_FILE,
          unlock: { method: 'password', password: [SAMPLE_PASSWORD] },
        }),
    ],
    [
      400,
      () =>
        signingIn.post('/api/ops/restore', {
          place: after.place,
          file: SAMPLE_FILE,
          unlock: byPassword,
          backupPassword: SAMPLE_PASSWORD,
        }),
    ],
    [
      400,
      () =>
        signingIn.post('/api/ops/restore', {
          place: after.place,
          file: '../escape.rampart',
          unlock: byPassword,
        }),
    ],
    [
      202,
      () =>
        signingIn.post('/api/ops/restore', {
          place: after.place,
          file: SAMPLE_FILE,
          unlock: byPassword,
        }),
    ],
  ]);

  // The logs were written, every refusal was logged, and none holds what was sent.
  const logs = [...first.logs, ...h.logs];
  const rejected = logs.filter((line) => line.msg === 'request rejected');
  expect(rejected.length).toBeGreaterThanOrEqual(25);
  for (const line of rejected) expect(line.errorCode).toEqual(expect.any(String));
  expectNoSecrets(logs, [...secrets]);
  const text = JSON.stringify(logs).toLowerCase();
  for (const word of [...rare, ...SAMPLE_INFO.words]) expect(text).not.toContain(`"${word}"`);
}

const installedEnv = (dataDir: string) => ({ INSTALLED: 'true', RAMPART_DATA_DIR: dataDir });
