// What the harness and its database half share, in a module of its own so neither imports the
// other. `harness.ts` re-exports all of it.

/** The admin `setupAdmin()` creates unless told otherwise. */
export const ADMIN = {
  email: 'admin@example.com',
  displayName: 'Ada Admin',
  password: 'correct horse battery',
} as const;

/** `RAMPART_SECRET_KEY` for every harness app unless `env` overrides it: a test key only. */
export const HARNESS_SECRET_KEY = '0123456789abcdef'.repeat(4); // gitleaks:allow

/**
 * The TOTP secret (base32) `setupAdmin()` and `signIn()` enroll an unenrolled user with, so
 * suites get a full session. Test fixture: RFC 6238's published secret ("12345678901234567890").
 */
// nosemgrep: generic.secrets.security.detected-generic-secret.detected-generic-secret
export const HARNESS_MFA_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'; // gitleaks:allow

/** Where every harness clock starts. */
export const START = new Date('2026-11-23T09:00:00.000Z');

export interface Clock {
  now(): Date;
  set(at: Date): void;
  /** Moves the clock forward by `ms` milliseconds. */
  advance(ms: number): void;
}

export interface SeedFileVersion {
  evidenceItemId: string;
  bytes: Uint8Array;
  fileName: string;
}

/** A clock that stands still at `start` until the test moves it. */
export function createClock(start: Date): Clock {
  let current = new Date(start.getTime());
  return {
    now: () => new Date(current.getTime()),
    set: (at) => {
      current = new Date(at.getTime());
    },
    advance: (ms) => {
      current = new Date(current.getTime() + ms);
    },
  };
}
