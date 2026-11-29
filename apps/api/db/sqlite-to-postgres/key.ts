import {
  readSecretKey,
  SecretKeyFileError,
  type SecretKeyConfig,
} from '../../src/security/secret-key';
import { decryptSecret, deriveKeys } from '../../src/security/secrets';
import { Refusal } from './refusal';
import type { SourceInspection } from './source';

// Rule 2: the key the app will start with must open every sealed two-step secret before anything
// is written. It is read by the app's own rule, only read: a missing key file is refused, never
// made. A secret that opens is dropped at once; none is kept or printed.

/** Where the key came from: `RAMPART_SECRET_KEY`, or the key file at `SECRET_KEY_PATH`. */
export type KeySource = { kind: 'env' } | { kind: 'file'; path: string };

export interface KeyCheck {
  from: KeySource;
  /** How many sealed secrets the key opened: all of them, or the check refused. */
  opened: number;
  sealed: number;
}

interface SealedSecret {
  id: string;
  email: string;
  enc: string;
}

/** The master key, read as the app reads it; a key that can't be read refuses. */
function readKey(config: SecretKeyConfig): Buffer {
  try {
    return readSecretKey(config);
  } catch (error) {
    if (error instanceof SecretKeyFileError) {
      throw new Refusal(
        `${error.message} Point SECRET_KEY_PATH at the old app's key file, or set RAMPART_SECRET_KEY to its key`,
      );
    }
    // HOSTED=true without RAMPART_SECRET_KEY: its message names the setting, never a value.
    if (error instanceof Error) throw new Refusal(error.message);
    throw error;
  }
}

/**
 * Reads the key and opens every non-null `user.mfa_secret_enc` with
 * `decryptSecret(deriveKeys(key).mfaSecret, enc, 'user:<id>')`. Refuses with "the key opens N of
 * M sealed two-step secrets", naming each user whose secret didn't open. Zero sealed secrets
 * passes. Returns the key, for nothing but this check: the target app reads its own.
 */
export function checkKey(
  source: Pick<SourceInspection, 'db'>,
  config: SecretKeyConfig,
): { key: Buffer; check: KeyCheck } {
  const key = readKey(config);
  const from: KeySource =
    config.secretKeyHex !== null ? { kind: 'env' } : { kind: 'file', path: config.secretKeyPath };
  const { mfaSecret } = deriveKeys(key);
  const sealed = source.db
    .prepare(
      'select id, email, mfa_secret_enc as enc from user where mfa_secret_enc is not null order by email, id',
    )
    .all() as SealedSecret[];
  const failed = sealed.filter((secret) => {
    try {
      decryptSecret(mfaSecret, secret.enc, `user:${secret.id}`);
      return false;
    } catch {
      return true;
    }
  });
  if (failed.length > 0) {
    throw new Refusal(
      `the key opens ${String(sealed.length - failed.length)} of ${String(sealed.length)} sealed two-step secrets: it isn't the key the old app sealed them with. Use that key (its RAMPART_SECRET_KEY, or its key file at SECRET_KEY_PATH); without it, every one of these users must set up two-step sign-in again`,
      failed.map(
        (secret) => `${secret.email} (user ${secret.id}): their sealed secret didn't open`,
      ),
    );
  }
  return { key, check: { from, opened: sealed.length, sealed: sealed.length } };
}
