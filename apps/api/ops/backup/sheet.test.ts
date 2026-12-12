import { createHash } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  checkSheetWord,
  confirmSheet,
  newBackupLock,
  readLockFile,
  startSheet,
  writeLockFile,
} from './lock-file';
import {
  BACKUP_PASSWORD_ALPHABET,
  WORDLIST_SHA256,
  backupPasswordId,
  formatBackupPassword,
  loadWordlist,
  newBackupPassword,
  newSheetWords,
  normalizeBackupPassword,
  parseSheetWords,
  sheetSecret,
  sheetWordChecks,
  sheetWordMatches,
} from './sheet';
import { suiteTempDir } from '../../src/testing/temp-dir';

const tempDir = suiteTempDir();

const WORDLIST = new URL('./wordlist/eff-large.txt', import.meta.url);
const SOURCES = new URL('./wordlist/SOURCES.md', import.meta.url);

/** Six list words with letters outside a-f, so none can hide inside a hex string. */
const WORDS = ['wizard', 'oxygen', 'unwrapped', 'tulip', 'jockey', 'yo-yo'];

describe('the Recovery Sheet code is six words from the pinned list', () => {
  it('reads 7,776 unique words from a file whose SHA-256 is the one SOURCES.md records', () => {
    const bytes = readFileSync(WORDLIST);
    const sha = createHash('sha256').update(bytes).digest('hex');
    const recorded = /SHA-256\s*\|\s*`([0-9a-f]{64})`/.exec(readFileSync(SOURCES, 'utf8'))?.[1];
    expect(recorded).toBe('addd35536511597a02fa0a9ff1e5284677b8883b83e986e43f15a3db996b903e');
    expect(sha).toBe(recorded);
    expect(WORDLIST_SHA256).toBe(recorded);

    const words = loadWordlist();
    expect(words).toHaveLength(7776);
    expect(new Set(words).size).toBe(7776);
    expect(words[0]).toBe('abacus');
    expect(words[7775]).toBe('zoom');
    for (const word of words) expect(word).toMatch(/^[a-z]+(?:-[a-z]+)*$/);
  });

  it('draws six words from the list, each draw its own', () => {
    const list = new Set(loadWordlist());
    const seen = new Set<string>();
    for (let draw = 0; draw < 200; draw++) {
      const words = newSheetWords();
      expect(words).toHaveLength(6);
      for (const word of words) {
        expect(list.has(word)).toBe(true);
        seen.add(word);
      }
    }
    // 1,200 draws from 7,776 words: a fixed or narrow draw would give far fewer.
    expect(seen.size).toBeGreaterThan(900);
  });

  it('reads typed words whatever their case, spacing, commas or numbering', () => {
    const typed = [
      'wizard oxygen unwrapped tulip jockey yo-yo',
      '  WIZARD   Oxygen\tunwrapped\n tulip  jockey YO-YO  ',
      'wizard, oxygen, unwrapped, tulip, jockey, yo-yo',
      '1. wizard 2. oxygen 3. unwrapped 4. tulip 5. jockey 6. yo-yo',
      '1) wizard 2) oxygen 3) unwrapped 4) tulip 5) jockey 6) yo-yo',
      '1.wizard,2)oxygen 3 unwrapped, 4. Tulip 5)JOCKEY 6. yo-yo',
    ];
    for (const input of typed) {
      expect(parseSheetWords(input)).toEqual({ ok: true, words: WORDS });
    }
    expect(
      parseSheetWords(['1. Wizard', ' oxygen ', 'UNWRAPPED,', '4) tulip', 'jockey', '6.yo-yo']),
    ).toEqual({ ok: true, words: WORDS });
    expect(sheetSecret(WORDS)).toBe('wizard oxygen unwrapped tulip jockey yo-yo');
  });

  it('refuses a word not on the list by its position, without repeating it', () => {
    const result = parseSheetWords('wizard oxygen unwraped tulip jockey yo-yo');
    expect(result).toEqual({ ok: false, reason: 'unknown_word', position: 3 });
    expect(JSON.stringify(result)).not.toContain('unwraped');

    expect(parseSheetWords(['wizard', 'oxygen', 'unwrapped', 'tulip', 'jockey', 'yoyoo'])).toEqual({
      ok: false,
      reason: 'unknown_word',
      position: 6,
    });
    // One box holding two words, or none, is that box's problem.
    expect(
      parseSheetWords(['wizard', 'oxygen tulip', 'unwrapped', 'tulip', 'jockey', 'yo-yo']),
    ).toEqual({ ok: false, reason: 'unknown_word', position: 2 });
    expect(parseSheetWords(['wizard', 'oxygen', '  ', 'tulip', 'jockey', 'yo-yo'])).toEqual({
      ok: false,
      reason: 'unknown_word',
      position: 3,
    });
  });

  it('needs exactly six words', () => {
    expect(parseSheetWords('wizard oxygen unwrapped tulip jockey')).toEqual({
      ok: false,
      reason: 'word_count',
      count: 5,
    });
    expect(parseSheetWords('wizard oxygen unwrapped tulip jockey yo-yo wizard')).toEqual({
      ok: false,
      reason: 'word_count',
      count: 7,
    });
    expect(parseSheetWords(['wizard'])).toEqual({ ok: false, reason: 'word_count', count: 1 });
    expect(parseSheetWords('')).toEqual({ ok: false, reason: 'word_count', count: 0 });
  });
});

describe("the backup password reads back however it's typed", () => {
  it('is 32 Crockford base32 characters, shown as 8 groups of 4', () => {
    expect(BACKUP_PASSWORD_ALPHABET).toBe('0123456789ABCDEFGHJKMNPQRSTVWXYZ');
    const seen = new Set<string>();
    for (let draw = 0; draw < 50; draw++) {
      const password = newBackupPassword();
      expect(password).toMatch(/^[0-9ABCDEFGHJKMNPQRSTVWXYZ]{32}$/);
      seen.add(password);
      const shown = formatBackupPassword(password);
      expect(shown).toMatch(/^[0-9A-Z]{4}(?:-[0-9A-Z]{4}){7}$/);
      expect(shown.replaceAll('-', '')).toBe(password);
      expect(normalizeBackupPassword(shown)).toBe(password);
    }
    expect(seen.size).toBe(50);
  });

  it('reads O as 0, I and L as 1, any case, with or without dashes and spaces', () => {
    const password = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // gitleaks:allow (a made-up test value)
    const typed = [
      '0123-4567-89AB-CDEF-GHJK-MNPQ-RSTV-WXYZ',
      '0123 4567 89ab cdef ghjk mnpq rstv wxyz',
      'O123-4567-89AB-CDEF-GHJK-MNPQ-RSTV-WXYZ',
      'o|23-4567-89AB-CDEF-GHJK-MNPQ-RSTV-WXYZ'.replace('|', 'I'),
      'Ol23 -  4567-89AB-CDEF-GHJK-MNPQ-RSTV-WXYZ ',
      ' 0123456789abcdefghjkmnpqrstvwxyz\n',
    ];
    for (const input of typed) expect(normalizeBackupPassword(input)).toBe(password);
  });

  it('refuses anything that is not 32 of its characters', () => {
    const refused = [
      '',
      '0123-4567-89AB-CDEF-GHJK-MNPQ-RSTV-WXY',
      '0123-4567-89AB-CDEF-GHJK-MNPQ-RSTV-WXYZ0',
      '0123-4567-89AB-CDEF-GHJK-MNPQ-RSTV-WXYU',
      '0123-4567-89AB-CDEF-GHJK-MNPQ-RSTV-WXY!',
      '0123_4567_89AB_CDEF_GHJK_MNPQ_RSTV_WXYZ',
    ];
    for (const input of refused) expect(normalizeBackupPassword(input)).toBeNull();
  });

  it('has a stable id from SHA-256 that reveals nothing typed', () => {
    const password = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // gitleaks:allow (a made-up test value)
    // First 16 hex of SHA-256("rampart-backup-password-id-v1:" + the 32 characters), from Python.
    expect(backupPasswordId(password)).toBe('4bd27bcb8b7e988e');
    const typed = normalizeBackupPassword('ol23-4567-89ab-cdef-ghjk-mnpq-rstv-wxyz');
    expect(typed).not.toBeNull();
    expect(backupPasswordId(typed ?? '')).toBe('4bd27bcb8b7e988e');
    expect(backupPasswordId(newBackupPassword())).toMatch(/^[0-9a-f]{16}$/);
  });
});

/** Made up for the tests: never a real master key. */
const MASTER = Buffer.alloc(32, 0x11);
const SHEET_ID = '33333333-3333-4333-8333-333333333333';
const PASSWORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // gitleaks:allow (a made-up test value)
const FAST = { N: 2 ** 14 };

describe('one word can be checked without keeping the words', () => {
  it('keeps an HMAC per word, keyed from the master key by HKDF', () => {
    // From Python: HKDF-SHA-256(master, salt empty, info "rampart recovery-sheet check v1", 32),
    // then HMAC-SHA-256 of "<sheetId>:<position>:<word>".
    expect(sheetWordChecks(MASTER, SHEET_ID, WORDS)).toEqual([
      'cb254562133c05853a6179e1fb2c3359888f0ee064406cd05cdab663bdb0447c',
      'd552778225677211f18735e922684e2721b3a02fdba9e8fbfa9275889a655d51',
      '6b5cdcd04db25cd7c728637cda374460b4c8555ae56c53e0c8c708b126d0956e',
      'ed0de6981c17c8e31efd87216d43d24939f312dfca56cbc163cbd6dbcf60349a',
      'ca563d25f85a2f5a083b7a049589f9e882c7a0dfc6ca4bf7e44b11bfed9ef09c',
      'dcce56095f155d13d307709d055a04e0d407cc5527534ec49d0f5c48d8dcd72b',
    ]);
  });

  it('passes the right word at its position and nothing else', () => {
    const checks = sheetWordChecks(MASTER, SHEET_ID, WORDS);
    WORDS.forEach((word, index) => {
      expect(sheetWordMatches(MASTER, SHEET_ID, checks, index + 1, word)).toBe(true);
    });
    expect(sheetWordMatches(MASTER, SHEET_ID, checks, 1, '  WIZARD, ')).toBe(true);
    expect(sheetWordMatches(MASTER, SHEET_ID, checks, 1, '1. Wizard')).toBe(true);
    // The same word at another position, another sheet, another key, or not one word.
    expect(sheetWordMatches(MASTER, SHEET_ID, checks, 2, 'wizard')).toBe(false);
    expect(
      sheetWordMatches(MASTER, '44444444-4444-4444-8444-444444444444', checks, 1, 'wizard'),
    ).toBe(false);
    expect(sheetWordMatches(Buffer.alloc(32, 0x22), SHEET_ID, checks, 1, 'wizard')).toBe(false);
    expect(sheetWordMatches(MASTER, SHEET_ID, checks, 1, 'wizard oxygen')).toBe(false);
    expect(sheetWordMatches(MASTER, SHEET_ID, checks, 1, '')).toBe(false);
    for (const position of [0, 7, 1.5, Number.NaN]) {
      expect(sheetWordMatches(MASTER, SHEET_ID, checks, position, 'wizard')).toBe(false);
    }
  });

  it('starts, confirms and checks a sheet with no word in the lock file or any answer', async () => {
    const folder = tempDir('sheet');
    try {
      const path = join(folder, 'backup-lock.json');
      const installId = '22222222-2222-4222-8222-222222222222';
      const base = await newBackupLock({ installId, password: PASSWORD }, FAST);
      const said: unknown[] = [];

      const started = await startSheet(base, MASTER, WORDS, { cost: FAST });
      said.push(started.sheetId, started.confirm);
      expect(started.lock.sheet).toBeNull();
      expect(started.lock.pending?.id).toBe(started.sheetId);
      expect(started.confirm).toHaveLength(2);
      const [a, b] = started.confirm;
      expect(a).toBeLessThan(b);
      expect(a).toBeGreaterThanOrEqual(1);
      expect(b).toBeLessThanOrEqual(6);
      await writeLockFile(path, started.lock);

      // Wrong: the positions are named, the words are not, and nothing changes.
      const wrong = confirmSheet(started.lock, MASTER, started.sheetId, {
        [String(a)]: WORDS[a - 1] ?? '',
        [String(b)]: 'zoom',
      });
      said.push(wrong);
      expect(wrong).toEqual({ ok: false, reason: 'words_wrong', positions: [b] });
      expect(
        confirmSheet(started.lock, MASTER, started.sheetId, { [String(a)]: WORDS[a - 1] ?? '' }),
      ).toEqual({ ok: false, reason: 'words_wrong', positions: [b] });
      expect(confirmSheet(started.lock, MASTER, SHEET_ID, {})).toEqual({
        ok: false,
        reason: 'not_pending',
      });

      const confirmed = confirmSheet(started.lock, MASTER, started.sheetId, {
        [String(a)]: (WORDS[a - 1] ?? '').toUpperCase(),
        [String(b)]: ` ${WORDS[b - 1] ?? ''} `,
      });
      said.push(confirmed);
      if (!confirmed.ok) throw new Error('the right words were refused');
      expect(confirmed.lock.pending).toBeNull();
      expect(confirmed.lock.sheet?.id).toBe(started.sheetId);
      expect(confirmed.lock.password).toEqual(base.password);
      await writeLockFile(path, confirmed.lock);
      const back = await readLockFile(path);
      expect(back).toEqual(confirmed.lock);

      WORDS.forEach((word, index) => {
        expect(checkSheetWord(confirmed.lock, MASTER, index + 1, word)).toBe(true);
        expect(checkSheetWord(confirmed.lock, MASTER, ((index + 1) % 6) + 1, word)).toBe(false);
      });
      expect(checkSheetWord(base, MASTER, 1, 'wizard')).toBe(false);

      // A second sheet replaces the active one only once it is confirmed.
      const next = await startSheet(confirmed.lock, MASTER, [...WORDS].reverse(), { cost: FAST });
      expect(next.lock.sheet?.id).toBe(started.sheetId);
      const again = await startSheet(next.lock, MASTER, WORDS, { cost: FAST });
      expect(again.lock.pending?.id).not.toBe(next.sheetId);
      expect(again.lock.sheet?.id).toBe(started.sheetId);

      const text = readFileSync(path, 'utf8');
      const everything = `${text} ${JSON.stringify(said)} ${JSON.stringify(next)}`;
      for (const word of WORDS) expect(everything).not.toContain(word);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
