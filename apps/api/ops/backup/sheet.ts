import { createHash, createHmac, hkdfSync, randomInt, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';

/**
 * The Recovery Sheet code and the backup password: what a shop types to open a backup.
 *
 * The sheet's code is six words drawn with `crypto.randomInt` from the EFF large wordlist
 * (`wordlist/eff-large.txt`, pinned by its SHA-256 in `wordlist/SOURCES.md`). The backup password
 * is 32 Crockford base32 characters. Neither is ever logged, stored or repeated in an error: a
 * refusal names a word's position, never the word.
 */

/** `wordlist/eff-large.txt`'s SHA-256, as `wordlist/SOURCES.md` records it. */
export const WORDLIST_SHA256 = 'addd35536511597a02fa0a9ff1e5284677b8883b83e986e43f15a3db996b903e';

/** The list's size: 6^5, one word per roll of five dice. */
const WORDLIST_SIZE = 7776;

export const SHEET_WORD_COUNT = 6;

/**
 * Where the list is read from: beside this module in the source tree. A bundle that includes this
 * module must ship `wordlist/eff-large.txt` beside itself.
 */
const WORDLIST_URL = new URL('./wordlist/eff-large.txt', import.meta.url);

let wordlist: readonly string[] | null = null;
let wordSet: ReadonlySet<string> | null = null;

/**
 * The 7,776 words, in the list's order. The file is checked against `WORDLIST_SHA256` on the
 * first call, and a changed or missing file throws: a sheet drawn from another list could not be
 * typed back.
 */
export function loadWordlist(): readonly string[] {
  if (wordlist !== null) return wordlist;
  const bytes = readFileSync(WORDLIST_URL);
  const sha = createHash('sha256').update(bytes).digest('hex');
  if (sha !== WORDLIST_SHA256) {
    throw new Error(`The Recovery Sheet wordlist ${WORDLIST_URL.pathname} is not the pinned list`);
  }
  // Each line: five dice digits, a tab, the word.
  const words = bytes
    .toString('utf8')
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => line.split('\t')[1] ?? '');
  if (words.length !== WORDLIST_SIZE || new Set(words).size !== WORDLIST_SIZE) {
    throw new Error('The Recovery Sheet wordlist does not hold 7,776 different words');
  }
  wordlist = Object.freeze(words);
  wordSet = new Set(words);
  return wordlist;
}

function isListWord(word: string): boolean {
  loadWordlist();
  return wordSet?.has(word) ?? false;
}

/** Six words, each drawn uniformly from the list with `crypto.randomInt`. */
export function newSheetWords(): string[] {
  const words = loadWordlist();
  return Array.from({ length: SHEET_WORD_COUNT }, () => words[randomInt(WORDLIST_SIZE)] ?? '');
}

export type SheetWordsResult =
  | { ok: true; words: string[] }
  /** `position` is 1-based. The word itself is never repeated. */
  | { ok: false; reason: 'unknown_word'; position: number }
  | { ok: false; reason: 'word_count'; count: number };

/** A typed numbering mark before a word: `1.`, `1)` or a bare `1`. */
const NUMBERING = /^\d+[.)]?/;

/** The words in typed text: split at spaces and commas, numbering dropped, lower-cased. */
function typedTokens(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[\s,]+/)
    .map((token) => token.replace(NUMBERING, ''))
    .filter((token) => token !== '');
}

/**
 * The six words as typed, read back: case, extra spaces, commas and leading numbers ("1.", "1)")
 * are ignored. Text is split into words; a list of six holds one word per entry (a box on a
 * form), and an entry with no word or two is refused at its position. A word not on the list is
 * refused naming its position.
 */
export function parseSheetWords(typed: string | readonly string[]): SheetWordsResult {
  let words: string[];
  if (typeof typed === 'string') {
    words = typedTokens(typed);
    if (words.length !== SHEET_WORD_COUNT) {
      return { ok: false, reason: 'word_count', count: words.length };
    }
  } else {
    if (typed.length !== SHEET_WORD_COUNT) {
      return { ok: false, reason: 'word_count', count: typed.length };
    }
    words = typed.map((entry) => {
      const tokens = typedTokens(entry);
      return tokens.length === 1 ? (tokens[0] ?? '') : '';
    });
  }
  const unknown = words.findIndex((word) => !isListWord(word));
  if (unknown !== -1) return { ok: false, reason: 'unknown_word', position: unknown + 1 };
  return { ok: true, words };
}

/** The scrypt input for a sheet: its six lower-case words joined by single spaces. */
export function sheetSecret(words: readonly string[]): string {
  return words.join(' ');
}

/** Crockford's base32: no I, L, O or U. */
export const BACKUP_PASSWORD_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // gitleaks:allow (an alphabet, not a secret)

const BACKUP_PASSWORD_LENGTH = 32;
const BACKUP_PASSWORD = /^[0-9ABCDEFGHJKMNPQRSTVWXYZ]{32}$/;

/** 32 characters drawn uniformly from `BACKUP_PASSWORD_ALPHABET`, with no dashes. */
export function newBackupPassword(): string {
  return Array.from(
    { length: BACKUP_PASSWORD_LENGTH },
    () => BACKUP_PASSWORD_ALPHABET[randomInt(BACKUP_PASSWORD_ALPHABET.length)] ?? '',
  ).join('');
}

/** As shown to a person: 8 groups of 4, joined by dashes. */
export function formatBackupPassword(password: string): string {
  return (password.match(/.{1,4}/g) ?? []).join('-');
}

/**
 * The password as typed, read back: upper-cased, spaces and dashes removed, O read as 0, and I or
 * L read as 1. Null unless that leaves exactly 32 of its characters.
 */
export function normalizeBackupPassword(typed: string): string | null {
  const password = typed
    .toUpperCase()
    .replace(/[\s-]+/g, '')
    .replaceAll('O', '0')
    .replace(/[IL]/g, '1');
  return BACKUP_PASSWORD.test(password) ? password : null;
}

/** The password's id: the first 16 hex of SHA-256(`rampart-backup-password-id-v1:` ‖ it). */
export function backupPasswordId(password: string): string {
  return createHash('sha256')
    .update(`rampart-backup-password-id-v1:${password}`, 'utf8')
    .digest('hex')
    .slice(0, 16);
}

/** HKDF `info` for the key that checks a sheet's words. */
const CHECK_INFO = 'rampart recovery-sheet check v1';

function checkKey(masterKey: Buffer): Buffer {
  return Buffer.from(hkdfSync('sha256', masterKey, Buffer.alloc(0), CHECK_INFO, 32));
}

function wordCheck(key: Buffer, sheetId: string, position: number, word: string): Buffer {
  return createHmac('sha256', key)
    .update(`${sheetId}:${String(position)}:${word}`, 'utf8')
    .digest();
}

/**
 * The sheet's word checks: `checks[i]` = HMAC-SHA-256(HKDF-SHA-256(master key, info
 * "rampart recovery-sheet check v1"), `<sheetId>:<i+1>:<word>`), as hex. They let one typed word
 * be checked later while the words themselves are never kept.
 */
export function sheetWordChecks(
  masterKey: Buffer,
  sheetId: string,
  words: readonly string[],
): string[] {
  const key = checkKey(masterKey);
  return words.map((word, index) => wordCheck(key, sheetId, index + 1, word).toString('hex'));
}

/**
 * Whether `typed` is the sheet's word at `position` (1–6), compared in constant time. The typed
 * word is read as the sheet's words are: case, spaces, commas and numbering are ignored.
 */
export function sheetWordMatches(
  masterKey: Buffer,
  sheetId: string,
  checks: readonly string[],
  position: number,
  typed: string,
): boolean {
  if (!Number.isInteger(position) || position < 1 || position > SHEET_WORD_COUNT) return false;
  const tokens = typedTokens(typed);
  const stored = checks[position - 1];
  if (tokens.length !== 1 || stored === undefined) return false;
  const expected = Buffer.from(stored, 'hex');
  const actual = wordCheck(checkKey(masterKey), sheetId, position, tokens[0] ?? '');
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
