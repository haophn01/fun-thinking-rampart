// The EICAR test file, built at run time from pieces, so the whole string is never in any file
// (tests/repo/no-eicar.test.ts checks every tracked file). Antivirus products treat it as a
// threat by agreement; it does nothing. Keep it in memory: never write it to disk outside CI.
// Plain Node, no test framework import, so any suite can use it.

/** The pieces, in order. No piece is the whole string, and none of them is a threat alone. */
const PIECES = [
  'X5O!P%@AP[4\\PZX54(P^)7CC)7}$',
  'EICAR-STANDARD-',
  'ANTIVIRUS-TEST-',
  'FILE!$H+H*',
];

/** The EICAR test string (68 characters, ASCII). */
export function eicarText(): string {
  return PIECES.join('');
}

/** The EICAR test file's bytes. */
export function eicarBytes(): Uint8Array {
  return new TextEncoder().encode(eicarText());
}
