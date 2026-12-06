/**
 * Downloads the Ollama zip the CI job runs (sprint ai-bench, C1), pinned in ollama-pin.json
 * beside this file, and checks it against the pin before anything expands it:
 *
 *   node apps/api/ai-bench/fetch-ollama.ts --dest <folder> [--pin <file>]
 *
 * `<dest>/<the url's file name>` with the pinned SHA-256 is "already there" (exit 0, no network).
 * Else the file is downloaded to a `.part` name in `<dest>`, its byte count and SHA-256 checked,
 * and renamed into place; on any failure the part file is removed and the run exits 1 with plain
 * words naming the mismatch. Redirects are followed only to https on github.com or its asset
 * stores, release-assets.githubusercontent.com (where a release download's one signed 302 goes
 * today) and objects.githubusercontent.com (the older store), never anywhere else, and a
 * URL is never printed with its query string. Plain http is allowed for 127.0.0.1 alone (the
 * tests' local server). Node 24 runs this file directly (type stripping): `node:` imports only,
 * and no syntax it can't erase. Nothing here installs: the zip, never OllamaSetup.exe.
 */
import { createHash } from 'node:crypto';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  writeSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import process from 'node:process';

export const USAGE = 'usage: node apps/api/ai-bench/fetch-ollama.ts --dest <folder> [--pin <file>]';

/** The hosts a redirect may go to, over https: the release page and its two asset stores. */
export const REDIRECT_HOSTS = [
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
];

const MAX_REDIRECTS = 10;
const HEX64 = /^[0-9a-f]{64}$/;
const FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export interface Pin {
  name: string;
  version: string;
  url: string;
  /** Lowercase hex. */
  sha256: string;
  /** The exact size of the download. */
  bytes: number;
}

/** A refusal in plain words; the run prints it on stderr and exits 1. */
export class FetchError extends Error {
  override name = 'FetchError';
}

/** A URL as it is printed: never its query string (a signed redirect carries a token there). */
export function shown(url: URL): string {
  return `${url.origin}${url.pathname}`;
}

/** The file a URL downloads to: its path's last segment ('' after a trailing slash). */
function fileNameOf(url: URL): string {
  return url.pathname.split('/').at(-1) ?? '';
}

function parseUrl(text: string, base?: string): URL | null {
  try {
    return new URL(text, base);
  } catch {
    return null;
  }
}

/** Reads and checks the pin file's text. Throws a FetchError naming the rule it breaks. */
export function parsePin(text: string): Pin {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new FetchError('the pin is not JSON');
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    throw new FetchError('the pin must be an object');
  }
  const { name, version, url, sha256, bytes } = data as Record<string, unknown>;
  if (typeof name !== 'string' || name === '') throw new FetchError('pin: name must be a word');
  if (typeof version !== 'string' || version === '') {
    throw new FetchError('pin: version must be a non-empty string');
  }
  if (typeof url !== 'string') throw new FetchError('pin: url must be a URL');
  const parsed = parseUrl(url);
  if (parsed === null) throw new FetchError(`pin: url is not a URL: ${url}`);
  const loopback = parsed.protocol === 'http:' && parsed.hostname === '127.0.0.1';
  if (parsed.protocol !== 'https:' && !loopback) {
    throw new FetchError(
      `pin: url must be https (plain http only for 127.0.0.1): ${shown(parsed)}`,
    );
  }
  if (!FILE_NAME.test(fileNameOf(parsed))) {
    throw new FetchError(`pin: url must end in a plain file name: ${shown(parsed)}`);
  }
  if (typeof sha256 !== 'string' || !HEX64.test(sha256)) {
    throw new FetchError('pin: sha256 must be 64 lowercase hex characters');
  }
  if (typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes <= 0) {
    throw new FetchError('pin: bytes must be a positive integer');
  }
  return { name, version, url, sha256, bytes };
}

/**
 * Why a redirect's target can't be followed, or null when it can: an https URL (a relative one
 * resolves against the page that sent it) on one of REDIRECT_HOSTS, exactly.
 */
export function refuseRedirect(location: string, from: string): string | null {
  // "a, b and c": the list as the refusal names it.
  const allowed = `${REDIRECT_HOSTS.slice(0, -1).join(', ')} and ${REDIRECT_HOSTS.at(-1) ?? ''}`;
  const target = parseUrl(location, from);
  if (target === null) {
    return `redirect to an address that isn't a URL refused: only https on ${allowed} is followed`;
  }
  if (target.protocol !== 'https:' || !REDIRECT_HOSTS.includes(target.hostname)) {
    return `redirect to ${target.hostname} refused: only https on ${allowed} is followed`;
  }
  return null;
}

/** The SHA-256 of a file, or null when it doesn't exist. */
function hashFile(path: string): string | null {
  if (!existsSync(path)) return null;
  const hash = createHash('sha256');
  const fd = openSync(path, 'r');
  try {
    const buffer = Buffer.alloc(1 << 20);
    for (;;) {
      const read = readSync(fd, buffer, 0, buffer.length, null);
      if (read === 0) break;
      hash.update(buffer.subarray(0, read));
    }
  } finally {
    closeSync(fd);
  }
  return hash.digest('hex');
}

function describe(error: unknown): string {
  if (error instanceof Error) {
    return error.cause instanceof Error
      ? `${error.message} (${error.cause.message})`
      : error.message;
  }
  return String(error);
}

interface Download {
  body: ReadableStream<Uint8Array>;
  /** The Content-Length the server announced, or NaN. */
  announced: number;
  url: URL;
}

/** Follows redirects by hand, onto the GitHub hosts alone, and answers the final 2xx response. */
async function request(pin: Pin): Promise<Download> {
  let url = new URL(pin.url);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    let response: Response;
    try {
      response = await fetch(url, { redirect: 'manual' });
    } catch (error) {
      throw new FetchError(`download failed: ${describe(error)} (${shown(url)})`);
    }
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      const location = response.headers.get('location');
      if (location === null || location === '') {
        throw new FetchError(`a redirect from ${shown(url)} gave no location`);
      }
      const refused = refuseRedirect(location, url.href);
      if (refused !== null) throw new FetchError(refused);
      url = new URL(location, url);
      continue;
    }
    if (!response.ok || response.body === null) {
      await response.body?.cancel();
      throw new FetchError(`download failed: HTTP ${String(response.status)} from ${shown(url)}`);
    }
    return {
      body: response.body,
      announced: Number(response.headers.get('content-length') ?? Number.NaN),
      url,
    };
  }
  throw new FetchError(`more than ${String(MAX_REDIRECTS)} redirects`);
}

/**
 * Downloads to `<file>.part`, never past the pinned size, and renames it to `file` only when
 * its byte count and SHA-256 both match. On any failure the part file is removed.
 */
async function download(pin: Pin, file: string, log: (line: string) => void): Promise<void> {
  const part = `${file}.part`;
  rmSync(part, { force: true });
  let fd: number | null = null;
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  try {
    const { body, announced, url } = await request(pin);
    log(`downloading ${shown(url)} (${String(pin.bytes)} bytes)`);
    if (Number.isFinite(announced) && announced > pin.bytes) {
      await body.cancel();
      throw new FetchError(
        `the download announces ${String(announced)} bytes, the pin says ${String(pin.bytes)}; refused`,
      );
    }
    fd = openSync(part, 'wx');
    reader = body.getReader();
    const hash = createHash('sha256');
    let received = 0;
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      received += chunk.value.length;
      if (received > pin.bytes) {
        throw new FetchError(
          `the download runs over the pinned ${String(pin.bytes)} bytes; refused`,
        );
      }
      hash.update(chunk.value);
      writeSync(fd, chunk.value);
    }
    if (received !== pin.bytes) {
      throw new FetchError(
        `size mismatch: expected ${String(pin.bytes)} bytes, got ${String(received)}`,
      );
    }
    const actual = hash.digest('hex');
    if (actual !== pin.sha256) {
      throw new FetchError(`SHA-256 mismatch: expected ${pin.sha256}, got ${actual}`);
    }
    closeSync(fd);
    fd = null;
    renameSync(part, file);
  } catch (error) {
    await reader?.cancel().catch(() => undefined);
    if (fd !== null) closeSync(fd);
    rmSync(part, { force: true });
    const words =
      error instanceof FetchError ? error.message : `download failed: ${describe(error)}`;
    throw new FetchError(fd === null ? words : `${words}; the partial download was removed`);
  }
}

/** `--dest <folder> [--pin <file>]`, or null when the arguments are wrong. */
export function parseArgs(args: string[]): { dest: string; pin: string | null } | null {
  let dest: string | null = null;
  let pin: string | null = null;
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i];
    const value = args[i + 1];
    if (value === undefined || value.startsWith('--')) return null;
    if (flag === '--dest' && dest === null) dest = value;
    else if (flag === '--pin' && pin === null) pin = value;
    else return null;
  }
  return dest === null ? null : { dest, pin };
}

export interface FetchIo {
  out: (line: string) => void;
  err: (line: string) => void;
  /** The pin read when `--pin` isn't given: ollama-pin.json beside this file. */
  defaultPin: string;
}

/** The whole run: the exit code, with its words already printed. */
export async function fetchOllama(args: string[], io: FetchIo): Promise<number> {
  const parsed = parseArgs(args);
  if (parsed === null) {
    io.err(USAGE);
    return 1;
  }
  const pinPath = resolve(parsed.pin ?? io.defaultPin);
  try {
    let text: string;
    try {
      text = readFileSync(pinPath, 'utf8');
    } catch (error) {
      throw new FetchError(`the pin ${pinPath} can't be read: ${describe(error)}`);
    }
    let pin: Pin;
    try {
      pin = parsePin(text);
    } catch (error) {
      throw new FetchError(`${pinPath}: ${describe(error)}`);
    }
    const dest = resolve(parsed.dest);
    const file = join(dest, fileNameOf(new URL(pin.url)));
    mkdirSync(dest, { recursive: true });
    const present = hashFile(file);
    if (present === pin.sha256) {
      io.out(`${pin.name} ${pin.version}: ${file} is already there and matches the pin`);
      return 0;
    }
    if (present !== null) {
      io.out(`${pin.name}: ${file} doesn't match its SHA-256; downloading again`);
      rmSync(file, { force: true });
    }
    await download(pin, file, io.out);
    io.out(`${pin.name} ${pin.version}: downloaded and verified (${pin.sha256}) at ${file}`);
    return 0;
  } catch (error) {
    io.err(error instanceof FetchError ? error.message : `fetch-ollama failed: ${describe(error)}`);
    return 1;
  }
}

// The main runs only when this file is the one node was started with: a test may import the
// rule functions above without a download.
const invokedDirectly =
  process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename;

if (invokedDirectly) {
  process.exitCode = await fetchOllama(process.argv.slice(2), {
    out: (line) => {
      console.log(line);
    },
    err: (line) => {
      console.error(line);
    },
    defaultPin: join(import.meta.dirname, 'ollama-pin.json'),
  });
}
