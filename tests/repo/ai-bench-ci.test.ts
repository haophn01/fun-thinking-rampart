/**
 * The ai-bench CI job's own pieces (sprint ai-bench, C1): the Ollama pin, and fetch-ollama.ts
 * against a small file served from 127.0.0.1. No real Ollama, no network: the script's redirect
 * rule (github.com and its two asset hosts, objects.githubusercontent.com and
 * release-assets.githubusercontent.com, only) is checked on the rule itself.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { suiteTempDir } from './helpers/temp-dir.ts';
import {
  parsePin,
  REDIRECT_HOSTS,
  refuseRedirect,
  shown,
} from '../../apps/api/ai-bench/fetch-ollama.ts';

const root = join(import.meta.dirname, '..', '..');
const benchDir = join(root, 'apps', 'api', 'ai-bench');
const pinPath = join(benchDir, 'ollama-pin.json');
const script = join(benchDir, 'fetch-ollama.ts');

const tempDir = suiteTempDir();

/** The one file the runner downloads: the Windows zip, never the installer. */
const ZIP = 'ollama-windows-amd64.zip';
const TOKEN = 'SECRET-SIGNATURE-NEVER-PRINTED';

/** The small stand-in for the zip: 64 KiB of bytes that aren't all the same. */
const payload = Buffer.alloc(64 * 1024);
for (let i = 0; i < payload.length; i += 1) payload[i] = (i * 7 + 3) & 0xff;
const payloadSha = createHash('sha256').update(payload).digest('hex');

interface Pin {
  name: string;
  version: string;
  url: string;
  sha256: string;
  bytes: number;
}

function readPin(): Pin {
  return JSON.parse(readFileSync(pinPath, 'utf8')) as Pin;
}

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
}

/**
 * Runs the script as the CI step does: bare node on the .ts file, from the repo root. Asynchronous
 * on purpose: the server it downloads from runs on this test's own event loop, and a blocking
 * spawn would never let it answer.
 */
function runFetch(args: string[]): Promise<Run> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...args], { cwd: root, timeout: 30_000 });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
    child.on('error', reject);
    child.on('close', (status) => {
      resolve({ status, stdout, stderr });
    });
  });
}

describe('ai-bench CI', () => {
  it('the Ollama pin', () => {
    const pin = readPin();
    expect(pin.name).toBe('ollama');
    expect(pin.version).toBe('0.40.21');
    expect(pin.url).toBe(
      'https://github.com/ollama/ollama/releases/download/v0.40.21/ollama-windows-amd64.zip',
    );
    expect(pin.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(Number.isSafeInteger(pin.bytes) && pin.bytes > 0, String(pin.bytes)).toBe(true);
    // The url's version is the pinned one: a bump edits both or neither.
    const inUrl = /\/releases\/download\/v([\d.]+)\//.exec(pin.url)?.[1];
    expect(inUrl).toBe(pin.version);
    // The zip from the project's own GitHub release, never OllamaSetup.exe (no installer, no
    // service), and nothing else in the file: it is data the script and the cache key read.
    const url = new URL(pin.url);
    expect(url.protocol).toBe('https:');
    expect(url.host).toBe('github.com');
    expect(url.pathname.split('/').at(-1)).toBe(ZIP);
    expect(url.search).toBe('');
    expect(Object.keys(pin).sort()).toEqual(['bytes', 'name', 'sha256', 'url', 'version']);
    // The script reads it the same way the test does.
    expect(parsePin(readFileSync(pinPath, 'utf8'))).toEqual(pin);
  });

  describe('fetch-ollama against a local server', () => {
    let server: Server;
    let base = '';
    const hits: string[] = [];

    beforeAll(async () => {
      server = createServer((request, response) => {
        const url = new URL(request.url ?? '/', 'http://127.0.0.1');
        hits.push(url.pathname);
        const [, route] = url.pathname.split('/');
        switch (route) {
          case 'good':
            // An honest Content-Length, as GitHub's asset store sends one.
            response.writeHead(200, {
              'content-type': 'application/zip',
              'content-length': String(payload.length),
            });
            response.end(payload);
            return;
          case 'short':
            // An honest Content-Length, one byte under the pin.
            response.writeHead(200, {
              'content-type': 'application/zip',
              'content-length': String(payload.length - 1),
            });
            response.end(payload.subarray(0, payload.length - 1));
            return;
          case 'long':
            // Chunked, no Content-Length: the overrun shows only while reading.
            response.writeHead(200, { 'content-type': 'application/zip' });
            response.write(payload);
            response.end(Buffer.from('extra'));
            return;
          case 'off-github':
            response.writeHead(302, {
              location: `https://downloads.example.invalid/${ZIP}?${TOKEN}`,
            });
            response.end();
            return;
          case 'to-local':
            response.writeHead(302, { location: `${base}/good/${ZIP}` });
            response.end();
            return;
          case 'no-location':
            response.writeHead(302);
            response.end();
            return;
          default:
            response.writeHead(404, { 'content-type': 'text/plain' });
            response.end('not found');
        }
      });
      await new Promise<void>((resolve) => {
        server.listen(0, '127.0.0.1', resolve);
      });
      base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
    });

    afterAll(async () => {
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
    });

    /** A test pin at `route` on the local server. */
    function pinFor(route: string, overrides: Partial<Pin> & { query?: string } = {}): Pin {
      const { query = '', ...rest } = overrides;
      return {
        name: 'ollama',
        version: '0.0.0-test',
        url: `${base}/${route}/${ZIP}${query}`,
        sha256: payloadSha,
        bytes: payload.length,
        ...rest,
      };
    }

    /** The pin written beside the dest folders; its path. */
    function writePin(
      dir: string,
      route: string,
      overrides: Partial<Pin> & { query?: string } = {},
    ): string {
      const file = join(dir, `${route}-pin.json`);
      writeFileSync(file, JSON.stringify(pinFor(route, overrides)));
      return file;
    }

    it('fetch-ollama downloads once and verifies always', async () => {
      const dir = tempDir('fetch-ollama');
      const dest = join(dir, 'first', 'ollama');
      const pin = writePin(dir, 'good');

      // A first run: the folder is made, the file downloaded and verified.
      const first = await runFetch(['--dest', dest, '--pin', pin]);
      expect(first.status, first.stderr).toBe(0);
      expect(first.stdout).toContain('downloaded and verified');
      expect(readFileSync(join(dest, ZIP)).equals(payload)).toBe(true);
      expect(readdirSync(dest)).toEqual([ZIP]);
      expect(hits).toEqual([`/good/${ZIP}`]);

      // A second run with the file present: verified by its SHA-256, nothing downloaded.
      const second = await runFetch(['--dest', dest, '--pin', pin]);
      expect(second.status, second.stderr).toBe(0);
      expect(second.stdout).toContain('already there');
      expect(hits).toEqual([`/good/${ZIP}`]);

      // A file of the right name but the wrong bytes (a damaged cache) is replaced, and a stale
      // partial download is swept first.
      writeFileSync(join(dest, ZIP), 'damaged');
      writeFileSync(join(dest, `${ZIP}.part`), 'stale');
      const replaced = await runFetch(['--dest', dest, '--pin', pin]);
      expect(replaced.status, replaced.stderr).toBe(0);
      expect(replaced.stdout).toContain("doesn't match");
      expect(readFileSync(join(dest, ZIP)).equals(payload)).toBe(true);
      expect(readdirSync(dest)).toEqual([ZIP]);
      expect(hits).toEqual([`/good/${ZIP}`, `/good/${ZIP}`]);

      // A wrong SHA-256: exit 1 naming both hashes, and no file left at --dest.
      const wrongSha = 'a'.repeat(64);
      const shaDest = join(dir, 'sha');
      const sha = await runFetch([
        '--dest',
        shaDest,
        '--pin',
        writePin(dir, 'good', { sha256: wrongSha }),
      ]);
      expect(sha.status).toBe(1);
      expect(sha.stderr).toContain('SHA-256');
      expect(sha.stderr).toContain(`expected ${wrongSha}`);
      expect(sha.stderr).toContain(`got ${payloadSha}`);
      expect(readdirSync(shaDest)).toEqual([]);

      // A wrong byte count, the download one byte under it: exit 1 naming both counts, no file.
      const shortDest = join(dir, 'short');
      const short = await runFetch(['--dest', shortDest, '--pin', writePin(dir, 'short')]);
      expect(short.status).toBe(1);
      expect(short.stderr).toContain(`expected ${String(payload.length)} bytes`);
      expect(short.stderr).toContain(`got ${String(payload.length - 1)}`);
      expect(readdirSync(shortDest)).toEqual([]);

      // A download that runs over the pin while it is read (no Content-Length): refused, no file.
      const longDest = join(dir, 'long');
      const long = await runFetch(['--dest', longDest, '--pin', writePin(dir, 'long')]);
      expect(long.status).toBe(1);
      expect(long.stderr).toContain(`over the pinned ${String(payload.length)} bytes`);
      expect(readdirSync(longDest)).toEqual([]);

      // A Content-Length over the pin: refused before a byte of the body is read.
      const announcedDest = join(dir, 'announced');
      const announced = await runFetch([
        '--dest',
        announcedDest,
        '--pin',
        writePin(dir, 'good', { bytes: payload.length - 1 }),
      ]);
      expect(announced.status).toBe(1);
      expect(announced.stderr).toContain(`announces ${String(payload.length)} bytes`);
      expect(announced.stderr).toContain(`pin says ${String(payload.length - 1)}`);
      expect(readdirSync(announcedDest)).toEqual([]);

      // A 404: exit 1 in plain words, and the URL's query string is never printed.
      const missingDest = join(dir, 'missing');
      const missing = await runFetch([
        '--dest',
        missingDest,
        '--pin',
        writePin(dir, 'missing', { query: `?${TOKEN}` }),
      ]);
      expect(missing.status).toBe(1);
      expect(missing.stderr).toContain('HTTP 404');
      expect(missing.stderr).toContain(`/missing/${ZIP}`);
      expect(missing.stderr + missing.stdout).not.toContain(TOKEN);
      expect(readdirSync(missingDest)).toEqual([]);
    });

    it('fetch-ollama refuses a redirect off GitHub, a bad pin and bad arguments', async () => {
      const dir = tempDir('fetch-ollama-refusals');
      // The good file is never fetched here: every run below is refused before a download.
      const goodHits = () => hits.filter((path) => path === `/good/${ZIP}`).length;
      const before = goodHits();

      // A redirect to another host: refused, the host named, the signed query never printed.
      const off = await runFetch([
        '--dest',
        join(dir, 'off'),
        '--pin',
        writePin(dir, 'off-github'),
      ]);
      expect(off.status).toBe(1);
      expect(off.stderr).toContain('redirect to downloads.example.invalid refused');
      expect(off.stderr).toContain('github.com');
      expect(off.stderr + off.stdout).not.toContain(TOKEN);
      expect(readdirSync(join(dir, 'off'))).toEqual([]);
      // Back to the local server too: only the GitHub hosts are ever followed.
      const local = await runFetch([
        '--dest',
        join(dir, 'local'),
        '--pin',
        writePin(dir, 'to-local'),
      ]);
      expect(local.status).toBe(1);
      expect(local.stderr).toContain('redirect to 127.0.0.1 refused');
      expect(goodHits()).toBe(before);
      // A redirect without a Location.
      const nowhere = await runFetch([
        '--dest',
        join(dir, 'nowhere'),
        '--pin',
        writePin(dir, 'no-location'),
      ]);
      expect(nowhere.status).toBe(1);
      expect(nowhere.stderr).toContain('redirect');
      expect(nowhere.stderr).toContain('no location');

      // A server that isn't there: exit 1 in plain words, no file.
      const gone = createServer();
      await new Promise<void>((resolve) => {
        gone.listen(0, '127.0.0.1', resolve);
      });
      const port = (gone.address() as AddressInfo).port;
      await new Promise<void>((resolve) => {
        gone.close(() => {
          resolve();
        });
      });
      const refused = await runFetch([
        '--dest',
        join(dir, 'gone'),
        '--pin',
        writePin(dir, 'good', { url: `http://127.0.0.1:${String(port)}/good/${ZIP}` }),
      ]);
      expect(refused.status).toBe(1);
      expect(refused.stderr).toContain('download failed');
      expect(readdirSync(join(dir, 'gone'))).toEqual([]);

      // Plain http is only ever for 127.0.0.1 (this test); the real pin must be https.
      const http = await runFetch([
        '--dest',
        join(dir, 'http'),
        '--pin',
        writePin(dir, 'good', { url: `http://downloads.example.invalid/${ZIP}` }),
      ]);
      expect(http.status).toBe(1);
      expect(http.stderr).toContain('https');
      expect(existsSync(join(dir, 'http'))).toBe(false);

      // Pins that break a rule, each named: missing, not JSON, a short hash, uppercase hex, no
      // bytes, a url that isn't a plain file name.
      const missingPin = await runFetch([
        '--dest',
        join(dir, 'p1'),
        '--pin',
        join(dir, 'absent.json'),
      ]);
      expect(missingPin.status).toBe(1);
      expect(missingPin.stderr).toContain('absent.json');
      const badJson = join(dir, 'bad.json');
      writeFileSync(badJson, '{');
      const notJson = await runFetch(['--dest', join(dir, 'p2'), '--pin', badJson]);
      expect(notJson.status).toBe(1);
      expect(notJson.stderr).toContain('bad.json');
      for (const [label, overrides] of Object.entries<Partial<Pin>>({
        'short-hash': { sha256: 'abc' },
        'upper-hash': { sha256: payloadSha.toUpperCase() },
        'no-bytes': { bytes: 0 },
        'dir-url': { url: `${base}/good/` },
      })) {
        const file = join(dir, `${label}.json`);
        writeFileSync(file, JSON.stringify({ ...pinFor('good'), ...overrides }));
        const run = await runFetch(['--dest', join(dir, label), '--pin', file]);
        expect(run.status, label).toBe(1);
        expect(run.stderr, label).toMatch(/sha256|bytes|url/);
        expect(existsSync(join(dir, label)), label).toBe(false);
      }
      // No download was attempted for any bad pin.
      expect(goodHits()).toBe(before);

      // Arguments: --dest is required, nothing else is accepted.
      for (const args of [
        [],
        ['--pin', join(dir, 'x.json')],
        ['--dest'],
        ['--dest', 'a', '--bogus'],
      ]) {
        const run = await runFetch(args);
        expect(run.status, args.join(' ')).toBe(1);
        expect(run.stderr, args.join(' ')).toContain(
          'usage: node apps/api/ai-bench/fetch-ollama.ts --dest <folder> [--pin <file>]',
        );
      }
    });
  });

  it('the redirect rule follows only https on the GitHub hosts', () => {
    expect(REDIRECT_HOSTS).toEqual([
      'github.com',
      'objects.githubusercontent.com',
      'release-assets.githubusercontent.com',
    ]);
    const from =
      'https://github.com/ollama/ollama/releases/download/v0.40.21/ollama-windows-amd64.zip';
    // Followed: the release asset's signed redirect on either asset host (release-assets is
    // where github.com sends a release download today, in one 302; objects is the older
    // store), and a path on github.com itself.
    expect(
      refuseRedirect(`https://objects.githubusercontent.com/a/b?X-Amz-Signature=${TOKEN}`, from),
    ).toBeNull();
    expect(
      refuseRedirect(`https://release-assets.githubusercontent.com/a/b.zip?sig=${TOKEN}`, from),
    ).toBeNull();
    expect(
      refuseRedirect('https://github.com/ollama/ollama/releases/download/x.zip', from),
    ).toBeNull();
    expect(refuseRedirect('/ollama/ollama/other.zip', from)).toBeNull();
    // Refused: another host, a look-alike, plain http, loopback, another scheme, not a URL.
    for (const bad of [
      'https://downloads.example.invalid/x.zip',
      'https://github.com.example.invalid/x.zip',
      'https://objects.githubusercontent.com.example.invalid/x.zip',
      'https://release-assets.githubusercontent.com.example.invalid/x.zip',
      'http://github.com/x.zip',
      'http://127.0.0.1/x.zip',
      'ftp://github.com/x.zip',
      'https://',
    ]) {
      const why = refuseRedirect(`${bad}?${TOKEN}`, from);
      expect(why, bad).not.toBeNull();
      expect(why, bad).toContain('refused');
      expect(why, bad).not.toContain(TOKEN);
    }
    // A URL is shown without its query string.
    expect(shown(new URL(`https://objects.githubusercontent.com/a/b.zip?sig=${TOKEN}`))).toBe(
      'https://objects.githubusercontent.com/a/b.zip',
    );
  });

  it('runs under bare node', () => {
    // Every import is a Node built-in by its `node:` name: nothing from node_modules, so the CI
    // step can run the file before `pnpm install` has to have happened, and nothing is bundled.
    const source = readFileSync(script, 'utf8');
    // Either quote style, and a bare side-effect import too; the check itself sees every form.
    const IMPORT = /^import\b(?:[^;]*?\bfrom)?\s+(['"])([^'"]+)\1/gm;
    const specifiersIn = (text: string) => [...text.matchAll(IMPORT)].map((m) => m[2] ?? '');
    expect(
      specifiersIn(`import { a } from 'node:fs';\nimport b from "yaml";\nimport 'side-effect';\n`),
    ).toEqual(['node:fs', 'yaml', 'side-effect']);
    const specifiers = specifiersIn(source);
    expect(specifiers.length).toBeGreaterThanOrEqual(3);
    for (const specifier of specifiers) expect(specifier, specifier).toMatch(/^node:/);
    expect(source).not.toMatch(/\brequire\(/);
    expect(source).not.toMatch(/\bimport\(/);

    // Node 24 strips the types itself; syntax it can't erase (an enum, a parameter property, a
    // namespace) is refused at load. Loading the module runs nothing: the script's main runs
    // only when the file is the one node was started with.
    const load = (file: string) =>
      spawnSync(
        process.execPath,
        ['--input-type=module', '-e', 'await import(process.env.AI_BENCH_FETCH_MODULE)'],
        {
          cwd: root,
          encoding: 'utf8',
          env: { ...process.env, AI_BENCH_FETCH_MODULE: pathToFileURL(file).href },
          timeout: 30_000,
        },
      );
    const loaded = load(script);
    expect(loaded.status, loaded.stderr).toBe(0);
    expect(loaded.stdout + loaded.stderr).not.toContain('usage:');
    // The check itself bites: a file with an enum fails the same load.
    const dir = tempDir('fetch-ollama-strip');
    mkdirSync(dir, { recursive: true });
    const withEnum = join(dir, 'with-enum.ts');
    writeFileSync(withEnum, 'enum Kind {\n  A,\n}\nexport const kind: Kind = Kind.A;\n');
    const refused = load(withEnum);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain('ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX');
  });
});
