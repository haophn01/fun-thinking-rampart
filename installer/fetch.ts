// Downloads the components the Windows package bundles, pinned in installer/components.json, and
// checks each one against its SHA-256 before anything uses it: `node installer/fetch.ts
// [--only <name>]`. Downloads land in installer/.cache/downloads/; each component is then kept
// under installer/.cache/<name>/ (a zip unpacked, a file copied) beside a `.verified` stamp that
// holds its SHA-256. installer/COMPONENTS.md records where each pin came from.
// Node 24 runs this file directly (type stripping), so it uses `node:` imports only.
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, readFileSync } from 'node:fs';
import { copyFile, mkdir, open, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { crc32, createInflateRaw } from 'node:zlib';

export interface Component {
  name: string;
  version: string;
  /** https on the vendor's own host. */
  url: string;
  /** Lowercase hex. */
  sha256: string;
  /** The exact size of the download. */
  bytes: number;
  kind: 'zip' | 'file';
  /** An SPDX licence id. */
  licence: string;
}

export interface FetchOptions {
  componentsPath: string;
  /** installer/.cache when run from the command line. */
  cacheDir: string;
  /** Called with `redirect: 'manual'`: this script follows each redirect itself. */
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  log: (line: string) => void;
  /** How long a download may go without a byte before it is given up on (default 60 s). */
  idleTimeoutMs?: number;
}

export const USAGE = 'usage: node installer/fetch.ts [--only <name>]';
export const STAMP = '.verified';
const MAX_REDIRECTS = 10;
const DEFAULT_IDLE_TIMEOUT_MS = 60_000;
const NAME = /^[a-z][a-z0-9-]{0,31}$/;
const FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const HEX64 = /^[0-9a-f]{64}$/;

/** A refusal that names what went wrong; the run prints it and exits 1. */
export class FetchError extends Error {
  override name = 'FetchError';
}

/** Reads and checks components.json. Throws a FetchError naming the component that breaks a rule. */
export function parseComponents(text: string): Component[] {
  const data: unknown = JSON.parse(text);
  if (!Array.isArray(data)) throw new FetchError('components.json must be an array of components');
  const seen = new Set<string>();
  const files = new Set<string>();
  return data.map((item: unknown, index): Component => {
    if (typeof item !== 'object' || item === null) {
      throw new FetchError(`component ${String(index)} must be an object`);
    }
    const entry = item as Record<string, unknown>;
    const name = entry.name;
    if (typeof name !== 'string' || !NAME.test(name)) {
      throw new FetchError(`component ${String(index)}: name must match ${NAME.source}`);
    }
    const fail = (rule: string): never => {
      throw new FetchError(`${name}: ${rule}`);
    };
    if (seen.has(name)) fail('is listed twice');
    seen.add(name);
    const { version, url, sha256, bytes, kind, licence } = entry;
    if (typeof version !== 'string' || version === '') fail('version must be a non-empty string');
    if (typeof url !== 'string') fail('url must be an https URL');
    const parsed = parseHttps(url as string);
    if (parsed === null) fail(`url must be an https URL, not ${String(url)}`);
    const file = basename(decodeURIComponent((parsed as URL).pathname));
    if (!FILE_NAME.test(file)) fail(`url must end in a plain file name, not ${String(url)}`);
    if (files.has(file.toLowerCase())) fail(`downloads to ${file}, as another component does`);
    files.add(file.toLowerCase());
    if (typeof sha256 !== 'string' || !HEX64.test(sha256)) fail('sha256 must be 64 lowercase hex');
    if (typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes <= 0) {
      fail('bytes must be a positive integer');
    }
    if (kind !== 'zip' && kind !== 'file') fail("kind must be 'zip' or 'file'");
    if (typeof licence !== 'string' || licence === '') fail('licence must be a non-empty string');
    return {
      name,
      version: version as string,
      url: url as string,
      sha256: sha256 as string,
      bytes: bytes as number,
      kind: kind as Component['kind'],
      licence: licence as string,
    };
  });
}

function parseHttps(url: string, base?: string): URL | null {
  try {
    const parsed = new URL(url, base);
    return parsed.protocol === 'https:' ? parsed : null;
  } catch {
    return null;
  }
}

/** The file a component downloads to: the last part of its URL's path. */
export function downloadName(component: Component): string {
  return basename(decodeURIComponent(new URL(component.url).pathname));
}

/** The SHA-256 of a file, or null when it doesn't exist. */
async function hashFile(path: string): Promise<string | null> {
  if (!existsSync(path)) return null;
  const hash = createHash('sha256');
  await pipeline(createReadStream(path), hash);
  return hash.digest('hex');
}

function readStamp(dir: string): string | null {
  try {
    return readFileSync(join(dir, STAMP), 'utf8').trim();
  } catch {
    return null;
  }
}

/** Follows redirects by hand, only ever to https, and answers the final response. */
async function request(
  component: Component,
  fetch: FetchOptions['fetch'],
  signal: AbortSignal,
): Promise<Response> {
  let url = component.url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    let response: Response;
    try {
      response = await fetch(url, { redirect: 'manual', signal });
    } catch (error) {
      throw new FetchError(`${component.name}: download failed: ${describe(error)}`);
    }
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      const location = response.headers.get('location');
      if (location === null || location === '') {
        throw new FetchError(`${component.name}: a redirect from ${url} gave no location`);
      }
      const next = parseHttps(location, url);
      if (next === null) {
        throw new FetchError(
          `${component.name}: redirect to ${location} refused: only https is followed`,
        );
      }
      url = next.href;
      continue;
    }
    if (!response.ok || response.body === null) {
      await response.body?.cancel();
      throw new FetchError(
        `${component.name}: download failed: HTTP ${String(response.status)} from ${url}`,
      );
    }
    return response;
  }
  throw new FetchError(`${component.name}: more than ${String(MAX_REDIRECTS)} redirects`);
}

function describe(error: unknown): string {
  if (error instanceof Error) {
    const cause = (error as { cause?: unknown }).cause;
    return cause instanceof Error ? `${error.message} (${cause.message})` : error.message;
  }
  return String(error);
}

/**
 * Downloads a component to `<file>.part`, never past its pinned size, and renames it to `file`
 * only when its SHA-256 matches. On any failure the part file is removed.
 */
async function download(component: Component, file: string, options: FetchOptions): Promise<void> {
  const part = `${file}.part`;
  const controller = new AbortController();
  const idleMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
  await rm(part, { force: true });
  const handle = await open(part, 'wx');
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  try {
    const response = await request(component, options.fetch, controller.signal);
    const declared = Number(response.headers.get('content-length') ?? Number.NaN);
    reader = (response.body as ReadableStream<Uint8Array>).getReader();
    const overSize = (): FetchError =>
      new FetchError(
        `${component.name}: the download is over its pinned size of ${String(component.bytes)} bytes; refused`,
      );
    if (Number.isFinite(declared) && declared > component.bytes) throw overSize();
    const hash = createHash('sha256');
    let received = 0;
    for (;;) {
      const chunk = await readWithin(reader, idleMs, component);
      if (chunk.done) break;
      received += chunk.value.length;
      if (received > component.bytes) throw overSize();
      hash.update(chunk.value);
      await handle.write(chunk.value);
    }
    const actual = hash.digest('hex');
    if (actual !== component.sha256) {
      throw new FetchError(
        `${component.name}: SHA-256 mismatch: expected ${component.sha256}, got ${actual}; the download was deleted`,
      );
    }
    await handle.close();
    await rename(part, file);
  } catch (error) {
    controller.abort();
    await reader?.cancel().catch(() => undefined);
    await handle.close().catch(() => undefined);
    await rm(part, { force: true });
    throw error;
  }
}

/** The next chunk, or a FetchError when none arrives within `ms`. */
async function readWithin(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  ms: number,
  component: Component,
): Promise<ReadableStreamReadResult<Uint8Array>> {
  let timer: NodeJS.Timeout | undefined;
  const stalled = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(
        new FetchError(
          `${component.name}: download stalled: no data for ${String(Math.round(ms / 1000))} s`,
        ),
      );
    }, ms);
  });
  try {
    return await Promise.race([reader.read(), stalled]);
  } catch (error) {
    if (error instanceof FetchError) throw error;
    throw new FetchError(`${component.name}: download failed: ${describe(error)}`);
  } finally {
    clearTimeout(timer);
  }
}

/** The verified download: the cached file when its hash matches, else one fresh download. */
async function ensureDownload(component: Component, options: FetchOptions): Promise<string> {
  const dir = join(options.cacheDir, 'downloads');
  await mkdir(dir, { recursive: true });
  const file = join(dir, downloadName(component));
  const cached = await hashFile(file);
  if (cached === component.sha256) {
    options.log(`${component.name} ${component.version}: cached download verified`);
    return file;
  }
  if (cached !== null) {
    options.log(`${component.name}: the cached download doesn't match its SHA-256; fetching again`);
    await rm(file, { force: true });
  }
  options.log(`${component.name} ${component.version}: fetching ${component.url}`);
  await download(component, file, options);
  options.log(
    `${component.name} ${component.version}: downloaded and verified (${component.sha256})`,
  );
  return file;
}

interface ZipEntry {
  name: string;
  /** Path parts under the target folder. */
  parts: string[];
  directory: boolean;
  method: number;
  crc: number;
  compressedSize: number;
  size: number;
  localOffset: number;
}

/** Why a zip entry's name can't be unpacked safely, or null when it can. */
function unsafeName(name: string): string | null {
  if (name === '' || name.includes('\0')) return 'an empty or NUL name';
  if (name.startsWith('/') || name.startsWith('\\') || isAbsolute(name)) return 'an absolute path';
  if (/^[A-Za-z]:/.test(name) || name.includes(':')) return 'a drive letter or a colon';
  if (name.split(/[\\/]/).includes('..')) return 'a ".." part';
  return null;
}

/** Reads a zip's central directory and checks every entry, writing nothing. */
async function readZip(path: string, label: string): Promise<ZipEntry[]> {
  const handle = await open(path, 'r');
  try {
    const { size } = await handle.stat();
    const tailSize = Math.min(size, 22 + 0xffff);
    const tail = Buffer.alloc(tailSize);
    await handle.read(tail, 0, tailSize, size - tailSize);
    let end = -1;
    for (let i = tailSize - 22; i >= 0; i -= 1) {
      if (tail.readUInt32LE(i) === 0x06054b50) {
        end = i;
        break;
      }
    }
    if (end < 0) throw new FetchError(`${label}: not a zip file`);
    const count = tail.readUInt16LE(end + 10);
    const directorySize = tail.readUInt32LE(end + 12);
    const directoryOffset = tail.readUInt32LE(end + 16);
    if (
      tail.readUInt16LE(end + 4) !== 0 ||
      tail.readUInt16LE(end + 6) !== 0 ||
      tail.readUInt16LE(end + 8) !== count
    ) {
      throw new FetchError(`${label}: multi-part zips aren't supported`);
    }
    if (count === 0xffff || directorySize === 0xffffffff || directoryOffset === 0xffffffff) {
      throw new FetchError(`${label}: ZIP64 isn't supported`);
    }
    if (directoryOffset + directorySize > size) throw new FetchError(`${label}: damaged zip`);
    const directory = Buffer.alloc(directorySize);
    await handle.read(directory, 0, directorySize, directoryOffset);

    const entries: ZipEntry[] = [];
    const seen = new Set<string>();
    let at = 0;
    for (let i = 0; i < count; i += 1) {
      if (at + 46 > directory.length || directory.readUInt32LE(at) !== 0x02014b50) {
        throw new FetchError(`${label}: damaged zip directory`);
      }
      const flags = directory.readUInt16LE(at + 8);
      const method = directory.readUInt16LE(at + 10);
      const nameLength = directory.readUInt16LE(at + 28);
      const extraLength = directory.readUInt16LE(at + 30);
      const commentLength = directory.readUInt16LE(at + 32);
      const rawName = directory.subarray(at + 46, at + 46 + nameLength);
      const name = rawName.toString((flags & 0x0800) !== 0 ? 'utf8' : 'latin1');
      const problem = unsafeName(name);
      if (problem !== null) {
        throw new FetchError(`${label}: zip entry ${name} has ${problem}; nothing was unpacked`);
      }
      if ((flags & 0x0001) !== 0) throw new FetchError(`${label}: zip entry ${name} is encrypted`);
      if (method !== 0 && method !== 8) {
        throw new FetchError(
          `${label}: zip entry ${name} uses compression method ${String(method)}`,
        );
      }
      const directoryEntry = name.endsWith('/');
      const parts = name.split('/').filter((part) => part !== '' && part !== '.');
      const key = parts.join('/').toLowerCase();
      if (parts.length === 0 || (seen.has(key) && !directoryEntry)) {
        throw new FetchError(`${label}: zip entry ${name} is empty or listed twice`);
      }
      seen.add(key);
      entries.push({
        name,
        parts,
        directory: directoryEntry,
        method,
        crc: directory.readUInt32LE(at + 16),
        compressedSize: directory.readUInt32LE(at + 20),
        size: directory.readUInt32LE(at + 24),
        localOffset: directory.readUInt32LE(at + 42),
      });
      at += 46 + nameLength + extraLength + commentLength;
    }
    return entries;
  } finally {
    await handle.close();
  }
}

/**
 * Unpacks a zip into `target`, replacing it. Every entry is checked before anything is written:
 * one that would land outside the target refuses the whole zip. Each file's size and CRC-32 are
 * checked as it is written.
 */
export async function unzip(zipPath: string, target: string, label: string): Promise<void> {
  const entries = await readZip(zipPath, label);
  const root = resolve(target);
  for (const entry of entries) {
    const out = relative(root, resolve(root, ...entry.parts));
    if (out === '' || out.startsWith('..') || isAbsolute(out)) {
      throw new FetchError(`${label}: zip entry ${entry.name} lands outside the folder`);
    }
  }
  await rm(root, { recursive: true, force: true });
  await mkdir(root, { recursive: true });
  const handle = await open(zipPath, 'r');
  try {
    for (const entry of entries) {
      const out = resolve(root, ...entry.parts);
      if (entry.directory) {
        await mkdir(out, { recursive: true });
        continue;
      }
      await mkdir(dirname(out), { recursive: true });
      const header = Buffer.alloc(30);
      await handle.read(header, 0, 30, entry.localOffset);
      if (header.readUInt32LE(0) !== 0x04034b50) {
        throw new FetchError(`${label}: zip entry ${entry.name} is damaged`);
      }
      const start = entry.localOffset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
      await writeEntry(zipPath, start, entry, out, label);
    }
  } finally {
    await handle.close();
  }
}

async function writeEntry(
  zipPath: string,
  start: number,
  entry: ZipEntry,
  out: string,
  label: string,
): Promise<void> {
  let crc = 0;
  let size = 0;
  const check = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      crc = crc32(chunk, crc);
      size += chunk.length;
      if (size > entry.size) {
        callback(new FetchError(`${label}: zip entry ${entry.name} is larger than it says`));
        return;
      }
      callback(null, chunk);
    },
  });
  if (entry.compressedSize === 0) {
    await writeFile(out, '');
  } else {
    const source = createReadStream(zipPath, {
      start,
      end: start + entry.compressedSize - 1,
    });
    try {
      if (entry.method === 8) {
        await pipeline(source, createInflateRaw(), check, createWriteStream(out));
      } else {
        await pipeline(source, check, createWriteStream(out));
      }
    } catch (error) {
      if (error instanceof FetchError) throw error;
      throw new FetchError(`${label}: zip entry ${entry.name} is damaged: ${describe(error)}`);
    }
  }
  if (size !== entry.size || crc >>> 0 !== entry.crc) {
    throw new FetchError(`${label}: zip entry ${entry.name} doesn't match its size or CRC-32`);
  }
}

/** Puts a verified download under `<cacheDir>/<name>/` with its stamp, unless the stamp is current. */
async function place(component: Component, file: string, options: FetchOptions): Promise<void> {
  const dir = join(options.cacheDir, component.name);
  if (readStamp(dir) === component.sha256) {
    options.log(`${component.name}: ${dir} is current`);
    return;
  }
  if (component.kind === 'zip') {
    options.log(`${component.name}: unpacking into ${dir}`);
    await unzip(file, dir, component.name);
  } else {
    await rm(dir, { recursive: true, force: true });
    await mkdir(dir, { recursive: true });
    await copyFile(file, join(dir, downloadName(component)));
  }
  // The stamp goes last: a folder without it is never trusted.
  await writeFile(join(dir, STAMP), `${component.sha256}\n`);
  options.log(`${component.name}: ${dir} ready`);
}

/** `[--only <name>]`: the names to fetch, or null when the arguments are wrong. */
function selected(args: string[], components: Component[]): Component[] | null {
  if (args.length === 0) return components;
  if (args.length !== 2 || args[0] !== '--only') return null;
  const match = components.filter((c) => c.name === args[1]);
  return match.length === 1 ? match : null;
}

/** Fetches, checks and places each selected component in order; the exit code. */
export async function runFetch(args: string[], options: FetchOptions): Promise<number> {
  let components: Component[];
  try {
    components = parseComponents(readFileSync(options.componentsPath, 'utf8'));
  } catch (error) {
    options.log(`fetch failed: ${describe(error)}`);
    return 1;
  }
  const chosen = selected(args, components);
  if (chosen === null) {
    options.log(USAGE);
    options.log(`components: ${components.map((c) => c.name).join(', ')}`);
    return 1;
  }
  for (const component of chosen) {
    try {
      const file = await ensureDownload(component, options);
      await place(component, file, options);
    } catch (error) {
      options.log(
        error instanceof FetchError ? error.message : `${component.name}: ${describe(error)}`,
      );
      return 1;
    }
  }
  return 0;
}

const invokedDirectly =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  const here = dirname(fileURLToPath(import.meta.url));
  process.exitCode = await runFetch(process.argv.slice(2), {
    componentsPath: join(here, 'components.json'),
    cacheDir: join(here, '.cache'),
    fetch: (url, init) => fetch(url, init),
    log: (line) => {
      console.log(line);
    },
  });
}
