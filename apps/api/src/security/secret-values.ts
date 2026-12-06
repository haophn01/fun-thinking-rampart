/**
 * The log guard: values known to be secret (a database password, the master key, the backup
 * password) are remembered as they are read, and every log line has each one replaced by
 * `REDACTED` before it is written: the api's pino lines (`logger.ts`), and the backup engine's
 * `Details:` lines and `engine.log` (`ops/backup/engine.ts`). A line is guarded as the
 * text it is written as, so a value is caught wherever it sits: the message, a nested field, an
 * error's message or stack, or a url.
 *
 * Values a person types (Recovery Sheet words, codes) and session tokens are never remembered:
 * they are short or many, and are redacted by key path instead (`REDACT_PATHS`).
 */

/** The shortest value remembered: a shorter one would match ordinary text by chance. */
export const MIN_SECRET_LENGTH = 16;

/** What a remembered value is written as; the same censor pino's key paths use. */
export const REDACTED = '[Redacted]';

/** Every written form of every remembered value. */
const forms = new Set<string>();
/** The forms as one pattern, longest first; rebuilt after a new value is remembered. */
let pattern: RegExp | null = null;

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** `value` as a URL's password holds it: percent-encoded by the URL standard's own set. */
function inUserinfo(value: string): string {
  const url = new URL('postgres://user@host');
  url.password = value;
  return url.password;
}

/**
 * How `value` can sit in a written line: as it is, inside a JSON string (a quote, a backslash or
 * a control character escaped), and percent-encoded in a url, as a query value or as a URL's
 * password, each as it is and inside a JSON string.
 */
function writtenForms(value: string): string[] {
  const inJson = (text: string) => JSON.stringify(text).slice(1, -1);
  return [value, encodeURIComponent(value), inUserinfo(value)].flatMap((form) => [
    form,
    inJson(form),
  ]);
}

/**
 * Remembers `value` as a secret, so no log line written after this holds it. A value under
 * `MIN_SECRET_LENGTH` characters, or one that isn't text, is ignored. Values stay remembered for
 * the life of the process.
 */
export function rememberSecret(value: unknown): void {
  if (typeof value !== 'string' || value.length < MIN_SECRET_LENGTH) return;
  const before = forms.size;
  for (const form of writtenForms(value)) forms.add(form);
  if (forms.size !== before) pattern = null;
}

function currentPattern(): RegExp | null {
  if (forms.size === 0) return null;
  // Longest first, so a secret that holds a shorter one is replaced whole.
  pattern ??= new RegExp(
    [...forms]
      .sort((a, b) => b.length - a.length)
      .map(escapeRegExp)
      .join('|'),
    'g',
  );
  return pattern;
}

/** `text` with every remembered value replaced by `REDACTED`. */
export function redactSecrets(text: string): string {
  const found = currentPattern();
  return found === null || text === '' ? text : text.replace(found, REDACTED);
}

/**
 * Remembers a master key file's contents (64 hex characters and perhaps a newline) as the key
 * can be written: as the file holds it, in small letters and in capitals. For a reader that takes
 * the file's bytes as they are, as the backup engine does (`secret-key.ts` remembers the key it
 * loads itself).
 */
export function rememberKeyFile(contents: Buffer): void {
  const text = contents.toString('latin1').trim();
  rememberSecret(text);
  rememberSecret(text.toLowerCase());
  rememberSecret(text.toUpperCase());
}
