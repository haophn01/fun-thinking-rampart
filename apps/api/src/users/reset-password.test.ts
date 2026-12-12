// `pnpm admin:reset-password <email>` without a database: the temporary password it makes, the
// policy it is held to, and every refusal that comes before the database is opened. The suite
// that resets real accounts is `reset-password.pg.test.ts`.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { RECOVERY_CODE_ALPHABET, passwordSchema } from '../contract';
import { isBlocklisted } from '../auth/blocklist';
import { verifyPassword } from '../auth/password';
import { AppError } from '../errors';
import { runResetPassword } from './reset-password';
import {
  TEMPORARY_PASSWORD_PATTERN,
  generateTemporaryPassword,
  hashTemporaryPassword,
} from './temporary-password';

const apiRoot = resolve(import.meta.dirname, '..', '..');
const repoRoot = resolve(apiRoot, '..', '..');
const USAGE = 'Usage: pnpm admin:reset-password <email>';

function runCli(args: string[], databaseUrl: string | null) {
  const result = spawnSync(
    process.execPath,
    ['--import', 'tsx', 'src/users/reset-password-cli.ts', ...args],
    {
      cwd: apiRoot,
      env: {
        PATH: process.env.PATH ?? '',
        SYSTEMROOT: process.env.SYSTEMROOT ?? '',
        ...(databaseUrl === null ? {} : { DATABASE_URL: databaseUrl }),
      },
      encoding: 'utf8',
      timeout: 60_000,
    },
  );
  return { status: result.status, stdout: result.stdout, out: `${result.stdout}${result.stderr}` };
}

describe('the temporary password', () => {
  it('is four groups of five letters and digits that are easy to read aloud', () => {
    const password = generateTemporaryPassword();
    expect(password).toMatch(/^[0-9a-z]{5}-[0-9a-z]{5}-[0-9a-z]{5}-[0-9a-z]{5}$/);
    expect(password).toMatch(TEMPORARY_PASSWORD_PATTERN);
    // No i, l, o or u: nothing to mix up with 1 or 0 when it is read out or typed.
    for (const character of password.replaceAll('-', '')) {
      expect(RECOVERY_CODE_ALPHABET).toContain(character);
    }
    expect(password).not.toMatch(/[ilou]/);
  });

  it('meets the policy every new password meets', () => {
    for (let n = 0; n < 50; n += 1) {
      const password = generateTemporaryPassword();
      expect(passwordSchema.safeParse(password).success, password).toBe(true);
      expect(isBlocklisted(password), password).toBe(false);
    }
  });

  it('is new each time: 200 draws give 200 different passwords', () => {
    const drawn = new Set(Array.from({ length: 200 }, () => generateTemporaryPassword()));
    expect(drawn.size).toBe(200);
  });

  it('takes its characters from the byte source, five bits each', () => {
    // Byte n gives the alphabet's character n % 32: 0..19 is "0123456789abcdefghjk".
    const counting = (count: number) => Uint8Array.from({ length: count }, (_, n) => n);
    expect(generateTemporaryPassword(counting)).toBe('01234-56789-abcde-fghjk');
    // High bits are dropped, so every byte maps with no bias: 32 + n is n again.
    const high = (count: number) => Uint8Array.from({ length: count }, (_, n) => 32 + n);
    expect(generateTemporaryPassword(high)).toBe('01234-56789-abcde-fghjk');
  });
});

describe('hashTemporaryPassword, shared with Settings › Users', () => {
  it('refuses a password on the common-password list', async () => {
    const refused = await hashTemporaryPassword('PassWord1234', { fipsMode: 'off' }).then(
      () => null,
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(AppError);
    expect((refused as AppError).code).toBe('password_too_common');
  });

  it('refuses a password outside 12 to 128 characters', async () => {
    for (const password of ['elevenchars', 'x'.repeat(129)]) {
      await expect(hashTemporaryPassword(password, { fipsMode: 'off' })).rejects.toThrow();
    }
  });

  it("hashes with the mode's scheme: Argon2id, or PBKDF2 when FIPS is required", async () => {
    const password = generateTemporaryPassword();
    const argon = await hashTemporaryPassword(password, { fipsMode: 'off' });
    expect(argon).toMatch(/^\$argon2id\$/);
    expect(await verifyPassword(argon, password)).toBe(true);
    const pbkdf2 = await hashTemporaryPassword(password, { fipsMode: 'required' });
    expect(pbkdf2).toMatch(/^\$pbkdf2-sha256\$/);
    expect(await verifyPassword(pbkdf2, password)).toBe(true);
    expect(await verifyPassword(pbkdf2, generateTemporaryPassword())).toBe(false);
  });
});

describe('runResetPassword before the database', () => {
  it('no email, a blank one, or two: the usage line and exit 2', async () => {
    for (const args of [[], [''], ['   '], ['a@example.com', 'b@example.com']]) {
      const result = await runResetPassword(args, 'postgres://u@127.0.0.1:5999/x');
      expect(result, JSON.stringify(args)).toEqual({ code: 2, message: USAGE });
    }
  });

  it('no DATABASE_URL: says so and exits 1', async () => {
    const result = await runResetPassword(['ada@example.com'], null);
    expect(result.code).toBe(1);
    expect(result.message).toContain('DATABASE_URL is not set');
  });

  it(
    'an unreachable database exits 1, naming it without its password',
    { timeout: 60_000 },
    async () => {
      // nosemgrep: generic.secrets.security.detected-generic-secret.detected-generic-secret — a made-up test value, not a secret
      const secret = 'resetCliOnlyPw5521'; // gitleaks:allow
      const result = await runResetPassword(
        ['ada@example.com'],
        `postgres://rampart:${secret}@127.0.0.1:5999/rampart`,
      );
      expect(result.code).toBe(1);
      expect(result.message).toContain('Could not reach the database at 127.0.0.1:5999/rampart');
      expect(result.message).not.toContain(secret);
      expect(result.message).not.toMatch(TEMPORARY_PASSWORD_PATTERN);
    },
  );
});

describe('the command', () => {
  // Each test spawns the CLI (tsx); Windows CI needs more than vitest's 5 s.
  it('prints the usage and exits 2 with no email', { timeout: 120_000 }, () => {
    const result = runCli([], 'postgres://u@127.0.0.1:5999/x');
    expect(result.status, result.out).toBe(2);
    expect(result.out).toContain(USAGE);
  });

  it('exits 1 when DATABASE_URL is not set', { timeout: 120_000 }, () => {
    const result = runCli(['ada@example.com'], null);
    expect(result.status, result.out).toBe(1);
    expect(result.out).toContain('DATABASE_URL is not set');
    expect(result.stdout).toBe('');
  });

  it('the root script calls the api script, which runs the cli', () => {
    const read = (dir: string) =>
      (
        JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as {
          scripts: Record<string, string>;
        }
      ).scripts;
    // corepack itself, so it runs where no pnpm shim is on PATH (tests/repo/tooling.test.ts).
    expect(read(repoRoot)['admin:reset-password']).toBe(
      'corepack pnpm --filter @rampart/api admin:reset-password',
    );
    expect(read(apiRoot)['admin:reset-password']).toBe('tsx src/users/reset-password-cli.ts');
  });
});
