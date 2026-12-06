import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  parseComponents,
  runFetch,
  type Component,
  type FetchOptions,
} from '../../installer/fetch.ts';
import { suiteTempDir } from './helpers/temp-dir.ts';

const tempDir = suiteTempDir();

const root = join(import.meta.dirname, '..', '..');
const componentsPath = join(root, 'installer', 'components.json');
const HEX64 = /^[0-9a-f]{64}$/;

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

interface ZipEntry {
  name: string;
  data?: string;
  /** Store the bytes instead of deflating them. */
  stored?: boolean;
}

/** A minimal zip writer, so a test can name an entry anything, `../evil.txt` included. */
function makeZip(entries: ZipEntry[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const raw = Buffer.from(entry.data ?? '', 'utf8');
    const isDir = entry.name.endsWith('/');
    const method = isDir || entry.stored === true ? 0 : 8;
    const body = method === 8 ? deflateRawSync(raw) : raw;
    const crc = crc32(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, body);
    centrals.push(central, name);
    offset += local.length + name.length + body.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

interface Call {
  url: string;
  redirect: RequestRedirect | undefined;
}

type Answer = Response | Error | (() => Response);

/** A fetch that answers from a table by URL and records every call. Unknown URLs are a 404. */
function fakeFetch(answers: Record<string, Answer | Answer[]>): {
  calls: Call[];
  fetch: FetchOptions['fetch'];
} {
  const calls: Call[] = [];
  const fetch: FetchOptions['fetch'] = (url, init) => {
    calls.push({ url, redirect: init.redirect });
    const entry = answers[url];
    const answer = Array.isArray(entry) ? entry.shift() : entry;
    if (answer === undefined) return Promise.resolve(new Response('not found', { status: 404 }));
    if (answer instanceof Error) return Promise.reject(answer);
    return Promise.resolve(typeof answer === 'function' ? answer() : answer);
  };
  return { calls, fetch };
}

function body(bytes: Uint8Array): Response {
  return new Response(Uint8Array.from(bytes), { status: 200 });
}

function component(name: string, bytes: Uint8Array, overrides: Partial<Component> = {}): Component {
  return {
    name,
    version: '1.0.0',
    url: `https://vendor.example/${name}-1.0.0.bin`,
    sha256: sha256(bytes),
    bytes: bytes.length,
    kind: 'file',
    licence: 'MIT',
    ...overrides,
  };
}

let work: string;
let cacheDir: string;
let lines: string[];

beforeEach(() => {
  work = tempDir('fetch');
  cacheDir = join(work, 'cache');
  lines = [];
});

afterEach(() => {
  rmSync(work, { recursive: true, force: true });
});

function run(
  components: Component[],
  fetch: FetchOptions['fetch'],
  args: string[] = [],
  overrides: Partial<FetchOptions> = {},
): Promise<number> {
  const path = join(work, 'components.json');
  writeFileSync(path, JSON.stringify(components));
  return runFetch(args, {
    componentsPath: path,
    cacheDir,
    fetch,
    log: (line) => {
      lines.push(line);
    },
    ...overrides,
  });
}

function output(): string {
  return lines.join('\n');
}

function downloads(): string[] {
  const dir = join(cacheDir, 'downloads');
  return existsSync(dir) ? readdirSync(dir) : [];
}

describe('installer components', () => {
  it('every component is pinned by version, size and SHA-256', () => {
    const components = parseComponents(readFileSync(componentsPath, 'utf8'));
    expect(components.map((c) => c.name)).toEqual([
      'node',
      'postgres',
      'caddy',
      'winsw',
      'innosetup',
      'vcredist',
    ]);
    // Each URL is https on the vendor's own host.
    const vendor: Record<string, string> = {
      node: 'https://nodejs.org/dist/',
      postgres: 'https://get.enterprisedb.com/postgresql/',
      caddy: 'https://github.com/caddyserver/caddy/releases/download/',
      winsw: 'https://github.com/winsw/winsw/releases/download/',
      innosetup: 'https://github.com/jrsoftware/issrc/releases/download/',
      // Microsoft's versioned download, never the aka.ms permalink that moves to each release.
      vcredist: 'https://download.visualstudio.microsoft.com/download/pr/',
    };
    for (const c of components) {
      expect(new URL(c.url).protocol, c.name).toBe('https:');
      expect(c.url.startsWith(vendor[c.name] ?? '-'), `${c.name}: ${c.url}`).toBe(true);
      expect(c.sha256, c.name).toMatch(HEX64);
      expect(Number.isSafeInteger(c.bytes) && c.bytes > 0, c.name).toBe(true);
      expect(c.licence.length, c.name).toBeGreaterThan(0);
      if (c.name === 'vcredist') continue;
      expect(c.version, c.name).toMatch(/^\d+\.\d+\.\d+$|^\d+\.\d+$/);
      expect(c.url, c.name).toContain(c.version);
    }
    const byName = new Map(components.map((c) => [c.name, c]));
    expect(byName.get('node')?.version.split('.')[0]).toBe('24');
    expect(byName.get('node')?.url).toMatch(/-win-x64\.zip$/);
    expect(byName.get('postgres')?.version).toMatch(/^17\./);
    expect(byName.get('postgres')?.url).toMatch(/-windows-x64-binaries\.zip$/);
    expect(byName.get('caddy')?.url).toMatch(/_windows_amd64\.zip$/);
    expect(byName.get('winsw')?.version).toMatch(/^2\./);
    expect(byName.get('winsw')?.url).toMatch(/\/WinSW-x64\.exe$/);
    expect(byName.get('innosetup')?.version).toMatch(/^6\./);
    // The Visual C++ v14 runtime the bundled Postgres needs: its file version, four parts.
    const vcredist = byName.get('vcredist');
    expect(vcredist?.version).toMatch(/^14\.\d+\.\d+\.\d+$/);
    expect(vcredist?.url).toMatch(/\/VC_redist\.x64\.exe$/);
    expect(vcredist?.url).not.toMatch(/aka\.ms/);
    // Microsoft's versioned URL carries the file's SHA-256, upper case, as its last folder.
    expect(vcredist?.url.split('/').at(-2)?.toLowerCase()).toBe(vcredist?.sha256);
    expect(components.map((c) => c.kind)).toEqual(['zip', 'zip', 'zip', 'file', 'file', 'file']);
  });

  it('a components file that breaks the rules is refused, naming the component', () => {
    const good = component('tool', Buffer.from('x'));
    const cases: [Partial<Component> | Record<string, unknown>, RegExp][] = [
      [{ url: 'http://vendor.example/tool.bin' }, /tool: .*https/],
      [{ sha256: 'ABC' }, /tool: .*sha256/],
      [{ bytes: 0 }, /tool: .*bytes/],
      [{ bytes: 1.5 }, /tool: .*bytes/],
      [{ kind: 'tar' }, /tool: .*kind/],
      [{ licence: '' }, /tool: .*licence/],
      [{ version: '' }, /tool: .*version/],
      [{ name: '../tool' }, /name/],
    ];
    for (const [change, message] of cases) {
      const text = JSON.stringify([{ ...good, ...change }]);
      expect(() => parseComponents(text), JSON.stringify(change)).toThrow(message);
    }
    expect(() => parseComponents(JSON.stringify([good, good]))).toThrow(/tool: .*twice/);
    expect(() => parseComponents('{}')).toThrow(/array/);
  });

  it('a wrong hash is refused and removed', async () => {
    const real = Buffer.from('the real bytes');
    const tampered = Buffer.from('other bytes!!!');
    const c = component('tool', real);
    const { fetch } = fakeFetch({ [c.url]: body(tampered) });
    expect(await run([c], fetch)).toBe(1);
    expect(output()).toContain('tool');
    expect(output()).toContain(c.sha256);
    expect(output()).toContain(sha256(tampered));
    expect(downloads()).toEqual([]);
    expect(existsSync(join(cacheDir, 'tool'))).toBe(false);
  });

  it('a short download is refused by its hash too', async () => {
    const real = Buffer.from('the real bytes');
    const c = component('tool', real);
    const { fetch } = fakeFetch({ [c.url]: body(real.subarray(0, 5)) });
    expect(await run([c], fetch)).toBe(1);
    expect(output()).toContain(sha256(real.subarray(0, 5)));
    expect(downloads()).toEqual([]);
  });

  it('a download over its pinned size is refused', async () => {
    const c = component('tool', Buffer.alloc(1000, 1));
    // An endless body: unless the run stops reading at the pinned size, it never ends.
    let pulled = 0;
    const endless = (): Response =>
      new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            pulled += 1;
            controller.enqueue(new Uint8Array(256));
          },
        }),
        { status: 200 },
      );
    const { fetch } = fakeFetch({ [c.url]: endless });
    expect(await run([c], fetch)).toBe(1);
    expect(output()).toMatch(/tool: .*over its pinned size of 1000 bytes/);
    expect(pulled).toBeLessThan(20);
    expect(downloads()).toEqual([]);

    // A Content-Length past the pin is refused before the body is read.
    lines = [];
    pulled = 0;
    const declared = fakeFetch({
      [c.url]: () => {
        const response = endless();
        return new Response(response.body, {
          status: 200,
          headers: { 'content-length': '5000' },
        });
      },
    });
    expect(await run([c], declared.fetch)).toBe(1);
    expect(output()).toMatch(/tool: .*over its pinned size of 1000 bytes/);
    expect(pulled).toBeLessThan(5);
    expect(downloads()).toEqual([]);
  });

  it('the cache is used only when its hash matches', async () => {
    const real = Buffer.from('cached bytes');
    const c = component('tool', real);

    // First run fetches; the second uses the cache and fetches nothing.
    const first = fakeFetch({ [c.url]: body(real) });
    expect(await run([c], first.fetch)).toBe(0);
    expect(first.calls).toHaveLength(1);
    const second = fakeFetch({});
    expect(await run([c], second.fetch)).toBe(0);
    expect(second.calls).toHaveLength(0);

    // A cached file that no longer matches is fetched once more.
    const cached = join(cacheDir, 'downloads', 'tool-1.0.0.bin');
    writeFileSync(cached, 'damaged');
    const third = fakeFetch({ [c.url]: body(real) });
    expect(await run([c], third.fetch)).toBe(0);
    expect(third.calls).toHaveLength(1);
    expect(readFileSync(cached)).toEqual(real);

    // ...once only: if the new copy is wrong too, the run fails instead of trying again.
    writeFileSync(cached, 'damaged');
    const fourth = fakeFetch({ [c.url]: [body(Buffer.from('also wrong')), body(real)] });
    expect(await run([c], fourth.fetch)).toBe(1);
    expect(fourth.calls).toHaveLength(1);
    expect(downloads()).toEqual([]);
  });

  it('only https, redirects included', async () => {
    const real = Buffer.from('payload');

    // An http URL is refused before anything is fetched.
    const plain = component('tool', real, { url: 'http://vendor.example/tool-1.0.0.bin' });
    const none = fakeFetch({});
    expect(await run([plain], none.fetch)).toBe(1);
    expect(output()).toMatch(/tool: .*https/);
    expect(none.calls).toHaveLength(0);

    // A redirect to http is refused, and its target is never fetched.
    lines = [];
    const c = component('tool', real);
    const toHttp = fakeFetch({
      [c.url]: new Response(null, {
        status: 302,
        headers: { location: 'http://cdn.example/tool.bin' },
      }),
      'http://cdn.example/tool.bin': body(real),
    });
    expect(await run([c], toHttp.fetch)).toBe(1);
    expect(output()).toMatch(/tool: .*redirect.*http:\/\/cdn\.example\/tool\.bin/);
    expect(toHttp.calls.map((call) => call.url)).toEqual([c.url]);
    expect(toHttp.calls.every((call) => call.redirect === 'manual')).toBe(true);
    expect(downloads()).toEqual([]);

    // A redirect to https is followed, relative locations included.
    lines = [];
    const toHttps = fakeFetch({
      [c.url]: new Response(null, { status: 301, headers: { location: '/mirror/tool.bin' } }),
      'https://vendor.example/mirror/tool.bin': new Response(null, {
        status: 307,
        headers: { location: 'https://cdn.example/tool.bin' },
      }),
      'https://cdn.example/tool.bin': body(real),
    });
    expect(await run([c], toHttps.fetch)).toBe(0);
    expect(toHttps.calls.map((call) => call.url)).toEqual([
      c.url,
      'https://vendor.example/mirror/tool.bin',
      'https://cdn.example/tool.bin',
    ]);

    // A redirect without a location, or one that never ends, is refused.
    rmSync(cacheDir, { recursive: true, force: true });
    lines = [];
    const noLocation = fakeFetch({ [c.url]: new Response(null, { status: 302 }) });
    expect(await run([c], noLocation.fetch)).toBe(1);
    expect(output()).toMatch(/tool: .*redirect/);
    lines = [];
    const loop = fakeFetch({
      [c.url]: () => new Response(null, { status: 302, headers: { location: c.url } }),
    });
    expect(await run([c], loop.fetch)).toBe(1);
    expect(output()).toMatch(/tool: .*redirects/);
    expect(loop.calls.length).toBeLessThanOrEqual(11);
  });

  it('an entry outside the target is refused', async () => {
    for (const evil of [
      '../evil.txt',
      'pkg/../../evil.txt',
      '/evil.txt',
      '\\evil.txt',
      'C:evil.txt',
      'C:/evil.txt',
      'pkg\\..\\..\\evil.txt',
    ]) {
      const zip = makeZip([
        { name: 'pkg/', data: '' },
        { name: 'pkg/good.txt', data: 'good' },
        { name: evil, data: 'evil' },
      ]);
      const c = component('bundle', zip, { kind: 'zip' });
      lines = [];
      const { fetch } = fakeFetch({ [c.url]: body(zip) });
      expect(await run([c], fetch), evil).toBe(1);
      expect(output(), evil).toContain('bundle');
      expect(output(), evil).toContain(evil);
      // Nothing is written: not the good entry, not the folder, not the evil file.
      expect(existsSync(join(cacheDir, 'bundle')), evil).toBe(false);
      expect(existsSync(join(cacheDir, 'evil.txt')), evil).toBe(false);
      expect(existsSync(join(work, 'evil.txt')), evil).toBe(false);
      rmSync(cacheDir, { recursive: true, force: true });
    }
  });

  it('a zip is unpacked once, stamped with its SHA-256, and unpacked again when the stamp differs', async () => {
    const zip = makeZip([
      { name: 'pkg/', data: '' },
      { name: 'pkg/bin/tool.txt', data: 'deflated '.repeat(50) },
      { name: 'pkg/README', data: 'stored', stored: true },
      { name: 'pkg/empty.txt', data: '' },
    ]);
    const c = component('bundle', zip, { kind: 'zip' });
    const { fetch } = fakeFetch({ [c.url]: body(zip) });
    expect(await run([c], fetch)).toBe(0);
    const target = join(cacheDir, 'bundle');
    expect(readFileSync(join(target, 'pkg', 'bin', 'tool.txt'), 'utf8')).toBe(
      'deflated '.repeat(50),
    );
    expect(readFileSync(join(target, 'pkg', 'README'), 'utf8')).toBe('stored');
    expect(readFileSync(join(target, 'pkg', 'empty.txt'), 'utf8')).toBe('');
    expect(readFileSync(join(target, '.verified'), 'utf8').trim()).toBe(c.sha256);

    // A matching stamp means the folder is kept as it is.
    writeFileSync(join(target, 'pkg', 'marker'), 'kept');
    expect(await run([c], fakeFetch({}).fetch)).toBe(0);
    expect(existsSync(join(target, 'pkg', 'marker'))).toBe(true);

    // A stamp that differs (or none, after a broken unpack) replaces the folder.
    writeFileSync(join(target, '.verified'), 'f'.repeat(64));
    expect(await run([c], fakeFetch({}).fetch)).toBe(0);
    expect(existsSync(join(target, 'pkg', 'marker'))).toBe(false);
    expect(readFileSync(join(target, '.verified'), 'utf8').trim()).toBe(c.sha256);
  });

  it('a damaged zip entry is refused', async () => {
    const zip = makeZip([{ name: 'pkg/tool.txt', data: 'hello hello hello' }]);
    // Flip the stored CRC-32 in both headers: the bytes no longer match it.
    const damaged = Buffer.from(zip);
    damaged.writeUInt32LE((damaged.readUInt32LE(14) ^ 1) >>> 0, 14);
    const central = damaged.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    damaged.writeUInt32LE((damaged.readUInt32LE(central + 16) ^ 1) >>> 0, central + 16);
    const c = component('bundle', damaged, { kind: 'zip' });
    const { fetch } = fakeFetch({ [c.url]: body(damaged) });
    expect(await run([c], fetch)).toBe(1);
    expect(output()).toMatch(/bundle: .*pkg\/tool\.txt/);
    expect(existsSync(join(cacheDir, 'bundle', '.verified'))).toBe(false);
  });

  it('a file component is kept beside its stamp', async () => {
    const real = Buffer.from('an exe');
    const c = component('tool', real, { url: 'https://vendor.example/v1.0.0/Tool-x64.exe' });
    const { fetch } = fakeFetch({ [c.url]: body(real) });
    expect(await run([c], fetch)).toBe(0);
    expect(readFileSync(join(cacheDir, 'tool', 'Tool-x64.exe'))).toEqual(real);
    expect(readFileSync(join(cacheDir, 'tool', '.verified'), 'utf8').trim()).toBe(c.sha256);
  });

  it('a failed download names its component', async () => {
    const real = Buffer.from('payload');
    const c = component('tool', real);
    const refused = fakeFetch({ [c.url]: new TypeError('fetch failed') });
    expect(await run([c], refused.fetch)).toBe(1);
    expect(output()).toMatch(/tool: .*fetch failed/);

    lines = [];
    const missing = fakeFetch({});
    expect(await run([c], missing.fetch)).toBe(1);
    expect(output()).toMatch(/tool: .*404/);

    // A body that stops arriving is given up on, not waited for forever.
    lines = [];
    const stalled = fakeFetch({
      [c.url]: () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new Uint8Array(2));
            },
          }),
          { status: 200 },
        ),
    });
    expect(await run([c], stalled.fetch, [], { idleTimeoutMs: 50 })).toBe(1);
    expect(output()).toMatch(/tool: .*stalled/);
    expect(downloads()).toEqual([]);
  });

  it('--only fetches just the named component, and a bad argument shows the usage', async () => {
    const a = component('alpha', Buffer.from('a'));
    const b = component('beta', Buffer.from('b'));
    const { calls, fetch } = fakeFetch({
      [a.url]: body(Buffer.from('a')),
      [b.url]: body(Buffer.from('b')),
    });
    expect(await run([a, b], fetch, ['--only', 'beta'])).toBe(0);
    expect(calls.map((call) => call.url)).toEqual([b.url]);

    for (const args of [['--only', 'gamma'], ['--only'], ['--everything']]) {
      lines = [];
      expect(await run([a, b], fakeFetch({}).fetch, args), args.join(' ')).toBe(1);
      expect(output(), args.join(' ')).toContain('usage: node installer/fetch.ts [--only <name>]');
    }
  });

  it('the command line runs it with node alone', { timeout: 120_000 }, () => {
    const result = spawnSync(
      process.execPath,
      [join(root, 'installer', 'fetch.ts'), '--only', 'nosuch'],
      {
        cwd: root,
        encoding: 'utf8',
      },
    );
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(1);
    expect(result.stderr + result.stdout).toContain(
      'usage: node installer/fetch.ts [--only <name>]',
    );
  });

  const componentsDir = process.env.RAMPART_COMPONENTS_DIR ?? '';
  it.skipIf(componentsDir === '')(
    'the Postgres zip has every tool Rampart runs',
    { timeout: 120_000 },
    () => {
      const postgres = parseComponents(readFileSync(componentsPath, 'utf8')).find(
        (c) => c.name === 'postgres',
      );
      expect(postgres?.version).toMatch(/^17\./);
      const dir = join(componentsDir, 'postgres');
      expect(readFileSync(join(dir, '.verified'), 'utf8').trim()).toBe(postgres?.sha256);
      for (const tool of ['postgres', 'initdb', 'pg_ctl', 'pg_dump', 'pg_restore', 'psql']) {
        const exe = join(dir, 'pgsql', 'bin', `${tool}.exe`);
        expect(existsSync(exe), exe).toBe(true);
        const result = spawnSync(exe, ['--version'], { encoding: 'utf8' });
        expect(result.error, tool).toBeUndefined();
        expect(result.status, tool).toBe(0);
        expect(result.stdout.trim(), tool).toBe(`${tool} (PostgreSQL) ${postgres?.version ?? ''}`);
      }
    },
  );

  it('COMPONENTS.md matches components.json', () => {
    const doc = readFileSync(join(root, 'installer', 'COMPONENTS.md'), 'utf8');
    const sections = new Map<string, string>();
    for (const part of doc.split(/^## /m).slice(1)) {
      const newline = part.indexOf('\n');
      sections.set(part.slice(0, newline).trim(), part.slice(newline));
    }
    for (const c of parseComponents(readFileSync(componentsPath, 'utf8'))) {
      const section = sections.get(c.name);
      expect(section, `a "## ${c.name}" section`).toBeDefined();
      expect(section, c.name).toContain(c.version);
      expect(section, c.name).toContain(c.sha256);
      expect(section, c.name).toContain(c.url);
      expect(section, c.name).toContain(`\`${c.licence}\``);
      expect(section, c.name).toMatch(/checked\s+20\d\d-\d\d-\d\d/i);
    }
    // The Postgres section lists the tools Rampart runs.
    for (const tool of ['postgres', 'initdb', 'pg_ctl', 'pg_dump', 'pg_restore', 'psql']) {
      expect(sections.get('postgres'), tool).toContain(`\`${tool}.exe\``);
    }
    // The runtime's terms: its own licence, and the Visual Studio terms that allow redistributing it.
    const vcredist = sections.get('vcredist') ?? '';
    expect(vcredist).toContain('https://aka.ms/VCRedistLicense');
    expect(vcredist).toContain('https://aka.ms/vs/18/redistribution');
    expect(vcredist).toMatch(/licensed Visual Studio users/);
    expect(vcredist).toMatch(/\*\*Redistribution:\*\*/);
  });

  it('the downloads and builds stay out of lint, typecheck, prettier and semgrep', () => {
    const tsconfig = JSON.parse(readFileSync(join(root, 'tsconfig.json'), 'utf8')) as {
      include: string[];
      exclude: string[];
    };
    expect(tsconfig.include).toContain('installer/**/*.ts');
    expect(tsconfig.exclude).toEqual(expect.arrayContaining(['installer/.cache', 'installer/out']));
    const eslint = readFileSync(join(root, 'eslint.config.js'), 'utf8');
    expect(eslint).toContain("'installer/.cache/**'");
    expect(eslint).toContain("'installer/out/**'");
    const semgrep = readFileSync(join(root, '.semgrepignore'), 'utf8').split(/\r?\n/);
    expect(semgrep).toEqual(expect.arrayContaining(['installer/.cache/', 'installer/out/']));
    // Prettier 3 skips what .gitignore lists (tests/repo/gitignore.test.ts checks those two).
    const prettier = spawnSync(
      process.execPath,
      [
        join(root, 'node_modules', 'prettier', 'bin', 'prettier.cjs'),
        '--file-info',
        'installer/.cache/node/x.js',
      ],
      { cwd: root, encoding: 'utf8' },
    );
    expect(JSON.parse(prettier.stdout)).toMatchObject({ ignored: true });
  });
});
