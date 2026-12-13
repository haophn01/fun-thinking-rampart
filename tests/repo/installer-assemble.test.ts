import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync,
  cpSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import tsupConfig from '../../apps/api/tsup.config.ts';
import {
  BUNDLES,
  MARKER,
  MARKER_TEXT,
  runAssemble,
  type AssembleOptions,
} from '../../installer/assemble.ts';
import { parseComponents } from '../../installer/fetch.ts';
import { suiteTempDir } from './helpers/temp-dir.ts';

const newTempDir = suiteTempDir();

const root = join(import.meta.dirname, '..', '..');
const apiRoot = join(root, 'apps', 'api');
const componentsPath = join(root, 'installer', 'components.json');
const pinned = parseComponents(readFileSync(componentsPath, 'utf8'));
const pin = (name: string) => {
  const component = pinned.find((c) => c.name === name);
  if (component === undefined) throw new Error(`components.json has no ${name}`);
  return component;
};

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(label: string): string {
  const dir = newTempDir(`assemble-${label}`);
  temps.push(dir);
  return dir;
}

/** A plain environment for a spawned bundle: no DATABASE_URL, nothing from this shell. */
function plainEnv(): NodeJS.ProcessEnv {
  return { PATH: process.env.PATH ?? '', SYSTEMROOT: process.env.SYSTEMROOT ?? '' };
}

describe('the api build', () => {
  // Builds the api with tsup into a temp folder, then runs each bundle; Windows CI is slow.
  it(
    'tsup builds server, migrate, provision, reset-mfa and reset-password',
    { timeout: 180_000 },
    () => {
      const config = tsupConfig as unknown as Record<string, unknown>;
      expect(config.entry).toEqual({
        server: 'src/server.ts',
        migrate: 'db/migrate.ts',
        provision: 'db/provision.ts',
        'reset-mfa': 'src/auth/mfa/cli.ts',
        'reset-password': 'src/users/reset-password-cli.ts',
        backup: 'ops/backup/cli.ts',
        'ai-bench': 'ai-bench/cli.ts',
      });
      // The bench is built for CI but never packed: the app folder's bundles stay the six.
      expect(BUNDLES).toEqual([
        'server',
        'migrate',
        'provision',
        'reset-mfa',
        'reset-password',
        'backup',
      ]);
      // `pnpm start` runs dist/server.js, and the folder keeps that path.
      expect(config.outDir).toBe('dist');

      // dist/ in a folder of its own, beside a link to the api's node_modules, as in apps/api.
      const folder = tempDir('tsup');
      const out = join(folder, 'dist');
      mkdirSync(out);
      symlinkSync(join(apiRoot, 'node_modules'), join(folder, 'node_modules'), 'junction');
      const built = spawnSync(
        process.execPath,
        [join(apiRoot, 'node_modules', 'tsup', 'dist', 'cli-default.js'), '--out-dir', out],
        { cwd: apiRoot, encoding: 'utf8', env: plainEnv(), timeout: 170_000 },
      );
      expect(built.status, `${built.stdout}${built.stderr}`).toBe(0);
      // Each entry is one file of its own: no shared chunk the folder's layout doesn't name. The
      // Recovery Sheet's wordlist and its attribution go beside them: sheet.ts, bundled into
      // server.js and backup.js, reads ./wordlist/eff-large.txt from its own folder.
      expect(readdirSync(out).sort()).toEqual([
        'ai-bench.js',
        'ai-bench.js.map',
        'backup.js',
        'backup.js.map',
        'migrate.js',
        'migrate.js.map',
        'provision.js',
        'provision.js.map',
        'reset-mfa.js',
        'reset-mfa.js.map',
        'reset-password.js',
        'reset-password.js.map',
        'server.js',
        'server.js.map',
        'wordlist',
      ]);
      expect(readdirSync(join(out, 'wordlist')).sort()).toEqual(['SOURCES.md', 'eff-large.txt']);
      expect(readFileSync(join(out, 'wordlist', 'eff-large.txt'))).toEqual(
        readFileSync(join(apiRoot, 'ops', 'backup', 'wordlist', 'eff-large.txt')),
      );

      // The AMSI binding loads on the first scan: the server reaches koffi only by a dynamic
      // import (assemble refuses a static one), and only server.js reaches it.
      const serverCode = readFileSync(join(out, 'server.js'), 'utf8');
      expect(serverCode).toMatch(/\bimport\(\s*["']koffi["']\s*\)/);
      expect(serverCode).not.toMatch(
        /(?:^|[;}\s])(?:import|export)\s*(?:[\w$*{}\s,]+?\s*from\s*)?["']koffi["']/,
      );
      for (const bundle of ['migrate', 'provision', 'reset-mfa', 'reset-password', 'backup']) {
        expect(readFileSync(join(out, `${bundle}.js`), 'utf8'), bundle).not.toContain('koffi');
      }

      // Each bundle runs on its own and answers as its command does.
      const run = (file: string, args: string[]) => {
        const result = spawnSync(process.execPath, [join(out, file), ...args], {
          cwd: out,
          encoding: 'utf8',
          env: plainEnv(),
          timeout: 60_000,
        });
        return { status: result.status, out: `${result.stdout}${result.stderr}` };
      };
      const server = run('server.js', []);
      expect(server.status, server.out).toBe(1);
      expect(server.out).toContain('database-url-required');
      const migrate = run('migrate.js', ['--no-such-flag']);
      expect(migrate.status, migrate.out).toBe(1);
      expect(migrate.out).toContain('--app-role');
      const provision = run('provision.js', ['--no-such-flag']);
      expect(provision.status, provision.out).toBe(1);
      expect(provision.out).toContain('--database');
      const reset = run('reset-mfa.js', []);
      expect(reset.status, reset.out).toBe(2);
      expect(reset.out).toContain('Usage: pnpm admin:reset-mfa <email>');
      const resetPassword = run('reset-password.js', []);
      expect(resetPassword.status, resetPassword.out).toBe(2);
      expect(resetPassword.out).toContain('Usage: pnpm admin:reset-password <email>');
      const backup = run('backup.js', []);
      expect(backup.status, backup.out).toBe(1);
      expect(backup.out).toContain('usage: backup.js');
      const bench = run('ai-bench.js', []);
      expect(bench.status, bench.out).toBe(1);
      expect(bench.out).toContain('usage: ai-bench.js');

      // backup.js from outside the source tree, laid out as the app folder lays it out (the
      // migrations at ../db/pg/migrations): the format 1 sample, opened with its Recovery Sheet
      // words, which only the shipped wordlist can read, is staged for a restore.
      cpSync(join(apiRoot, 'db', 'pg', 'migrations'), join(folder, 'db', 'pg', 'migrations'), {
        recursive: true,
      });
      const data = join(folder, 'data');
      mkdirSync(join(data, 'key'), { recursive: true });
      writeFileSync(join(data, 'key', 'backup-password'), 'ABCD'.repeat(8));
      const testing = join(apiRoot, 'ops', 'backup', 'testing');
      const record = JSON.parse(readFileSync(join(testing, 'format-1-sample.json'), 'utf8')) as {
        words: string[];
      };
      const staged = spawnSync(
        process.execPath,
        [
          join(out, 'backup.js'),
          'stage-restore',
          '--data-dir',
          data,
          '--file',
          join(testing, 'format-1-sample.rampart'),
        ],
        {
          cwd: folder,
          encoding: 'utf8',
          env: plainEnv(),
          input: JSON.stringify({ method: 'sheet', words: record.words }),
          timeout: 120_000,
        },
      );
      const lines = staged.stdout.trim().split(/\r?\n/);
      expect(staged.status, `${staged.stdout}${staged.stderr}`).toBe(0);
      expect(lines[0]).toBe('{"phase":"unlocked"}');
      expect(JSON.parse(lines.at(-1) ?? '')).toMatchObject({ ok: true, command: 'stage-restore' });
      expect(readdirSync(join(data, 'restore', 'staged', 'key')).sort()).toEqual([
        'backup-lock.json',
        'rampart-secret.key',
      ]);
    },
  );
});

// ---------- fake inputs: a built repo with a pnpm install, and a verified cache ----------

function write(path: string, content: string | Buffer = ''): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

function writeJson(path: string, value: unknown): void {
  write(path, `${JSON.stringify(value, null, 2)}\n`);
}

/**
 * A minimal 64-bit Windows image whose import table names `imports` and whose delay-import
 * table names `delayed`: enough for the folder's DLL check, nothing that runs.
 */
function fakePe(imports: string[], delayed: string[] = []): Buffer {
  const pe = 0x40;
  const optional = pe + 24;
  const sectionHeader = optional + 240;
  const raw = 0x200;
  const address = 0x1000;
  const delayAt = (imports.length + 1) * 20;
  let namesAt = delayAt + (delayed.length + 1) * 32;
  const section = Buffer.alloc(namesAt + [...imports, ...delayed].join('\0').length + 64);
  const putName = (name: string): number => {
    const at = namesAt;
    section.write(`${name}\0`, at, 'latin1');
    namesAt += name.length + 1;
    return address + at;
  };
  imports.forEach((name, i) => section.writeUInt32LE(putName(name), i * 20 + 12));
  delayed.forEach((name, i) => {
    section.writeUInt32LE(1, delayAt + i * 32);
    section.writeUInt32LE(putName(name), delayAt + i * 32 + 4);
  });
  const head = Buffer.alloc(raw);
  head.write('MZ', 0, 'latin1');
  head.writeUInt32LE(pe, 0x3c);
  head.write('PE\0\0', pe, 'latin1');
  head.writeUInt16LE(0x8664, pe + 4);
  head.writeUInt16LE(1, pe + 6);
  head.writeUInt16LE(240, pe + 20);
  head.writeUInt16LE(0x20b, optional);
  head.writeBigUInt64LE(0x140000000n, optional + 24);
  head.writeUInt32LE(16, optional + 108);
  head.writeUInt32LE(address, optional + 112 + 8);
  head.writeUInt32LE((imports.length + 1) * 20, optional + 112 + 12);
  if (delayed.length > 0) {
    head.writeUInt32LE(address + delayAt, optional + 112 + 13 * 8);
    head.writeUInt32LE((delayed.length + 1) * 32, optional + 112 + 13 * 8 + 4);
  }
  head.write('.idata\0\0', sectionHeader, 'latin1');
  head.writeUInt32LE(section.length, sectionHeader + 8);
  head.writeUInt32LE(address, sectionHeader + 12);
  head.writeUInt32LE(section.length, sectionHeader + 16);
  head.writeUInt32LE(raw, sectionHeader + 20);
  return Buffer.concat([head, section]);
}

interface Fake {
  repo: string;
  cache: string;
  out: string;
  options: AssembleOptions;
  lines: string[];
}

/** A link like pnpm's (a junction on Windows), from `path` to the folder `target`. */
function link(target: string, path: string): void {
  mkdirSync(dirname(path), { recursive: true });
  symlinkSync(target, path, 'junction');
}

/** A package folder with its package.json, an index.js and `files`. */
function fakePackage(
  dir: string,
  meta: Record<string, unknown>,
  files: Record<string, string> = {},
): void {
  writeJson(join(dir, 'package.json'), { license: 'MIT', ...meta });
  write(join(dir, 'index.js'), `export const name = ${JSON.stringify(meta.name)};\n`);
  for (const [path, content] of Object.entries(files)) write(join(dir, path), content);
}

function fakeInputs(): Fake {
  const base = tempDir('fake');
  const repo = join(base, 'repo');
  const cache = join(base, 'cache');
  const out = join(base, 'out', 'Rampart');

  // The api: its package.json, the six bundles and the wordlist, its migrations, and things never packed.
  const api = join(repo, 'apps', 'api');
  writeJson(join(api, 'package.json'), {
    name: '@rampart/api',
    version: '0.0.0',
    private: true,
    type: 'module',
    dependencies: {
      '@node-rs/argon2': '^2.0.0',
      '@rampart/catalog': 'workspace:*',
      'better-sqlite3': '^12.0.0',
      docx: '^9.0.0',
      fastify: '^5.0.0',
    },
    devDependencies: {
      '@types/node': '^24.0.0',
      fflate: '^0.8.0',
      tsx: '^4.0.0',
      typescript: '~6.0.0',
    },
  });
  const bundles: Record<string, string> = {
    server: [
      'import Fastify from "fastify";',
      'import { hash } from "@node-rs/argon2";',
      'import { createHash } from "crypto";',
      'import { readFile } from "node:fs/promises";',
      'import {\n  local\n} from "./local.js";',
    ].join('\n'),
    migrate: 'import { Document } from "docx";\nexport { x } from "./x.js";',
    provision: 'const plugin = await import("fastify/plugin");',
    'reset-mfa': 'import "docx";',
    'reset-password': 'import "docx";',
    backup: 'import { z } from "fastify";',
  };
  for (const [name, code] of Object.entries(bundles)) {
    write(join(api, 'dist', `${name}.js`), `${code}\n`);
    write(join(api, 'dist', `${name}.js.map`), '{"version":3}');
  }
  write(join(api, 'dist', 'wordlist', 'eff-large.txt'), '11111\tabacus\n');
  write(join(api, 'dist', 'wordlist', 'SOURCES.md'), '# The wordlist\n');
  write(join(api, 'db', 'pg', 'migrations', '0000_baseline.sql'), 'create table t ();\n');
  writeJson(join(api, 'db', 'pg', 'migrations', 'meta', '_journal.json'), { entries: [] });
  writeJson(join(api, 'db', 'pg', 'migrations', 'meta', '0000_snapshot.json'), {});
  write(join(api, 'src', 'server.ts'), '// source\n');
  write(join(api, 'data', 'rampart-secret.key'), 'not a real key');
  write(join(api, 'data', 'rampart.sqlite'), 'not a real database');
  write(join(api, 'data', 'files', 'ab', 'abcd'), 'an uploaded file');
  write(join(api, '.env'), 'LOG_LEVEL=debug');
  write(join(repo, 'apps', 'web', 'dist', 'index.html'), '<!doctype html>');
  write(join(repo, 'apps', 'web', 'dist', 'assets', 'index-abc.js'), '');
  write(join(repo, 'apps', 'web', 'dist', '.env.local'), 'VITE_X=1');
  write(join(repo, 'apps', 'web', 'src', 'main.tsx'), '// source\n');
  fakePackage(join(repo, 'packages', 'catalog'), { name: '@rampart/catalog', version: '0.0.0' });
  write(join(repo, 'LICENSE'), 'The Rampart licence, with its 7(b) term\n');
  write(join(repo, 'THIRD-PARTY-NOTICES.md'), '# Third-party notices\n\nThe hand-written part.\n');

  // pnpm's store: each package with its dependencies as siblings; the api links to its own.
  const store = join(repo, 'node_modules', '.pnpm');
  fakePackage(
    join(store, 'fastify@5.0.0', 'node_modules', 'fastify'),
    {
      name: 'fastify',
      version: '5.0.0',
      dependencies: { abstract: '^2.0.0' },
      peerDependencies: { pino: '*', typescript: '*' },
      peerDependenciesMeta: { typescript: { optional: true } },
    },
    {
      LICENSE: 'Fastify licence text',
      'test/fixture.key': 'a test key',
      '.env': 'X=1',
      'node_modules/.bin/tool.cmd': '@echo off',
    },
  );
  fakePackage(join(store, 'fastify@5.0.0', 'node_modules', 'abstract'), {
    name: 'abstract',
    version: '2.0.0',
  });
  fakePackage(join(store, 'fastify@5.0.0', 'node_modules', 'pino'), {
    name: 'pino',
    version: '9.0.0',
  });
  fakePackage(join(store, 'fastify@5.0.0', 'node_modules', 'typescript'), {
    name: 'typescript',
    version: '6.0.0',
  });
  fakePackage(join(store, 'docx@9.0.0', 'node_modules', 'docx'), {
    name: 'docx',
    version: '9.0.0',
    // fflate is a devDependency of the api's too, and docx runs it; @types/node never runs.
    dependencies: { abstract: '^1.0.0', fflate: '^0.8.0', '@types/node': '*' },
  });
  fakePackage(join(store, 'docx@9.0.0', 'node_modules', 'abstract'), {
    name: 'abstract',
    version: '1.0.0',
  });
  fakePackage(join(store, 'docx@9.0.0', 'node_modules', 'fflate'), {
    name: 'fflate',
    version: '0.8.0',
  });
  fakePackage(join(store, 'docx@9.0.0', 'node_modules', '@types', 'node'), {
    name: '@types/node',
    version: '26.0.0',
  });
  const argon = join(store, '@node-rs+argon2@2.0.0', 'node_modules', '@node-rs');
  fakePackage(join(argon, 'argon2'), {
    name: '@node-rs/argon2',
    version: '2.0.0',
    optionalDependencies: {
      '@node-rs/argon2-win32-x64-msvc': '2.0.0',
      '@node-rs/argon2-linux-x64-gnu': '2.0.0',
    },
  });
  fakePackage(
    join(argon, 'argon2-win32-x64-msvc'),
    { name: '@node-rs/argon2-win32-x64-msvc', version: '2.0.0' },
    { 'argon2.win32-x64-msvc.node': 'native' },
  );
  fakePackage(join(store, 'better-sqlite3@12.0.0', 'node_modules', 'better-sqlite3'), {
    name: 'better-sqlite3',
    version: '12.0.0',
  });
  fakePackage(join(store, 'tsx@4.0.0', 'node_modules', 'tsx'), { name: 'tsx', version: '4.0.0' });
  const linked: Record<string, string> = {
    fastify: join(store, 'fastify@5.0.0', 'node_modules', 'fastify'),
    docx: join(store, 'docx@9.0.0', 'node_modules', 'docx'),
    '@node-rs/argon2': join(argon, 'argon2'),
    'better-sqlite3': join(store, 'better-sqlite3@12.0.0', 'node_modules', 'better-sqlite3'),
    tsx: join(store, 'tsx@4.0.0', 'node_modules', 'tsx'),
    typescript: join(store, 'fastify@5.0.0', 'node_modules', 'typescript'),
    '@rampart/catalog': join(repo, 'packages', 'catalog'),
  };
  for (const [name, target] of Object.entries(linked)) {
    link(target, join(api, 'node_modules', ...name.split('/')));
  }

  // The pages' production tree: web's dependencies from the same store, a workspace package
  // (whose code is the repo's own) left out, and a package with a licence field but no file.
  const web = join(repo, 'apps', 'web');
  writeJson(join(web, 'package.json'), {
    name: '@rampart/web',
    version: '0.0.0',
    private: true,
    dependencies: {
      '@fontsource/inter': '^5.0.0',
      '@rampart/catalog': 'workspace:*',
      react: '^19.0.0',
      'react-dom': '^19.0.0',
    },
    devDependencies: { vite: '^7.0.0' },
  });
  fakePackage(
    join(store, 'react@19.0.0', 'node_modules', 'react'),
    { name: 'react', version: '19.0.0' },
    { LICENSE: 'MIT licence of React', 'cjs/react.development.js': '// not a licence' },
  );
  fakePackage(
    join(store, 'react-dom@19.0.0', 'node_modules', 'react-dom'),
    {
      name: 'react-dom',
      version: '19.0.0',
      dependencies: { scheduler: '^0.25.0' },
      peerDependencies: { react: '^19.0.0' },
    },
    { LICENSE: 'MIT licence of React DOM', NOTICE: 'A notice of React DOM' },
  );
  link(
    join(store, 'react@19.0.0', 'node_modules', 'react'),
    join(store, 'react-dom@19.0.0', 'node_modules', 'react'),
  );
  fakePackage(join(store, 'react-dom@19.0.0', 'node_modules', 'scheduler'), {
    name: 'scheduler',
    version: '0.25.0',
  });
  fakePackage(
    join(store, '@fontsource+inter@5.0.0', 'node_modules', '@fontsource', 'inter'),
    { name: '@fontsource/inter', version: '5.0.0', license: 'OFL-1.1' },
    { LICENSE: 'SIL Open Font Licence 1.1' },
  );
  fakePackage(join(store, 'vite@7.0.0', 'node_modules', 'vite'), {
    name: 'vite',
    version: '7.0.0',
  });
  const webLinked: Record<string, string> = {
    '@fontsource/inter': join(
      store,
      '@fontsource+inter@5.0.0',
      'node_modules',
      '@fontsource',
      'inter',
    ),
    '@rampart/catalog': join(repo, 'packages', 'catalog'),
    react: join(store, 'react@19.0.0', 'node_modules', 'react'),
    'react-dom': join(store, 'react-dom@19.0.0', 'node_modules', 'react-dom'),
    vite: join(store, 'vite@7.0.0', 'node_modules', 'vite'),
  };
  for (const [name, target] of Object.entries(webLinked)) {
    link(target, join(web, 'node_modules', ...name.split('/')));
  }

  // The verified cache, as installer/fetch.ts leaves it.
  const stamp = (name: string) => {
    write(join(cache, name, '.verified'), `${pin(name).sha256}\n`);
  };
  const node = join(cache, 'node', 'node-v24.22.3-win-x64');
  write(join(node, 'node.exe'), fakePe(['kernel32.dll']));
  write(join(node, 'LICENSE'), 'Node.js is licensed for use as follows: MIT');
  write(join(node, 'npm.cmd'), '@echo npm');
  write(join(node, 'README.md'), '# Node.js');
  write(join(node, 'node_modules', 'npm', 'package.json'), '{"name":"npm"}');
  stamp('node');

  const pgsql = join(cache, 'postgres', 'pgsql');
  const bin = (file: string, imports: string[], delayed: string[] = []) => {
    write(join(pgsql, 'bin', file), fakePe(imports, delayed));
  };
  bin('postgres.exe', ['libintl-9.dll', 'LIBSSL-3-X64.DLL', 'kernel32.dll', 'VCRUNTIME140.dll']);
  for (const tool of ['initdb', 'pg_ctl', 'pg_dump', 'pg_restore', 'psql']) {
    bin(`${tool}.exe`, ['libpq.dll', 'kernel32.dll']);
  }
  bin('libpq.dll', ['libintl-9.dll', 'libssl-3-x64.dll', 'ws2_32.dll']);
  bin('libintl-9.dll', ['libiconv-2.dll']);
  bin('libiconv-2.dll', ['kernel32.dll']);
  bin('libssl-3-x64.dll', ['libcrypto-3-x64.dll']);
  bin('libcrypto-3-x64.dll', []);
  bin('libxslt.dll', ['libxml2.dll']);
  bin('libxml2.dll', []);
  bin('clusterdb.exe', ['libpq.dll']);
  bin('stackbuilder.exe', ['wxbase3212u_vc_x64_custom.dll', 'libcurl.dll']);
  bin('wxbase3212u_vc_x64_custom.dll', []);
  bin('libcurl.dll', []);
  write(join(pgsql, 'bin', 'libcurl.lib'), 'an import library');
  write(join(pgsql, 'lib', 'plpgsql.dll'), fakePe(['postgres.exe', 'kernel32.dll']));
  write(join(pgsql, 'lib', 'pgxml.dll'), fakePe(['postgres.exe'], ['libxslt.dll']));
  write(join(pgsql, 'share', 'extension', 'citext.control'), 'comment = citext');
  write(join(pgsql, 'share', 'timezone', 'UTC'), 'TZif');
  write(join(pgsql, 'doc', 'postgresql', 'html', 'index.html'), '<html>');
  write(join(pgsql, 'include', 'libpq-fe.h'), '/* header */');
  write(join(pgsql, 'symbols', 'postgres.pdb'), 'symbols');
  write(join(pgsql, 'pgAdmin 4', 'runtime', 'pgAdmin4.exe'), fakePe([]));
  write(join(pgsql, 'StackBuilder', 'share', 'x.txt'), 'x');
  write(join(pgsql, 'server_license.txt'), 'PostgreSQL Database Management System');
  write(join(pgsql, 'commandlinetools_3rd_party_licenses.txt'), 'OpenSSL, ICU and the rest');
  write(join(pgsql, 'pgAdmin_license.txt'), 'pgAdmin');
  write(join(pgsql, 'StackBuilder_3rd_party_licenses.txt'), 'wxWidgets');
  stamp('postgres');

  write(join(cache, 'caddy', 'caddy.exe'), fakePe([]));
  write(join(cache, 'caddy', 'LICENSE'), 'Apache License 2.0');
  write(join(cache, 'caddy', 'README.md'), '# Caddy');
  stamp('caddy');
  write(join(cache, 'winsw', 'WinSW-x64.exe'), fakePe([]));
  stamp('winsw');

  const lines: string[] = [];
  return {
    repo,
    cache,
    out,
    lines,
    options: {
      repoRoot: repo,
      componentsPath,
      cacheDir: cache,
      outDir: out,
      log: (line) => {
        lines.push(line);
      },
      platform: 'win32',
    },
  };
}

/** Every file under `dir`, `/`-separated and sorted. */
function filesUnder(dir: string, at = ''): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(join(dir, at), { withFileTypes: true })) {
    const path = at === '' ? entry.name : `${at}/${entry.name}`;
    if (entry.isDirectory()) files.push(...filesUnder(dir, path));
    else files.push(path);
  }
  return files.sort();
}

/** The six tools, and the DLLs they and the server's modules load, through each other. */
const PGSQL_BIN = [
  'initdb.exe',
  'libcrypto-3-x64.dll',
  'libiconv-2.dll',
  'libintl-9.dll',
  'libpq.dll',
  'libssl-3-x64.dll',
  'libxml2.dll',
  'libxslt.dll',
  'pg_ctl.exe',
  'pg_dump.exe',
  'pg_restore.exe',
  'postgres.exe',
  'psql.exe',
];

const BUNDLE_FILES = [
  ...['server', 'migrate', 'provision', 'reset-mfa', 'reset-password', 'backup'].flatMap((name) => [
    `app/api/dist/${name}.js`,
    `app/api/dist/${name}.js.map`,
  ]),
  'app/api/dist/wordlist/SOURCES.md',
  'app/api/dist/wordlist/eff-large.txt',
];

/**
 * Adds koffi to the fake api, as pnpm would install it with every platform's build present (as
 * `supportedArchitectures` can make it): its Windows x64 build, a Linux one, a Windows ARM one,
 * and a macOS one not installed. `server.js` reaches it as `reach` says.
 */
function addKoffi(fake: Fake, reach: 'dynamic' | 'static'): void {
  const api = join(fake.repo, 'apps', 'api');
  const meta = JSON.parse(readFileSync(join(api, 'package.json'), 'utf8')) as {
    dependencies: Record<string, string>;
  };
  meta.dependencies.koffi = '3.5.0';
  writeJson(join(api, 'package.json'), meta);
  const server = join(api, 'dist', 'server.js');
  const line =
    reach === 'dynamic'
      ? 'async function amsi() { return (await import("koffi")).default; }'
      : 'import koffi from "koffi";';
  write(server, `${readFileSync(server, 'utf8')}${line}\n`);

  const holder = join(fake.repo, 'node_modules', '.pnpm', 'koffi@3.5.0', 'node_modules');
  fakePackage(
    join(holder, 'koffi'),
    {
      name: 'koffi',
      version: '3.5.0',
      type: 'module',
      optionalDependencies: {
        '@koromix/koffi-darwin-arm64': '3.5.0',
        '@koromix/koffi-linux-x64': '3.5.0',
        '@koromix/koffi-win32-arm64': '3.5.0',
        '@koromix/koffi-win32-x64': '3.5.0',
      },
    },
    { 'LICENSE.txt': 'MIT licence of Koffi', 'src/koffi/index.js': '// the loader\n' },
  );
  const build = (name: string, os: string, cpu: string, triplet: string) => {
    fakePackage(
      join(holder, '@koromix', name),
      { name: `@koromix/${name}`, version: '3.5.0', os: [os], cpu: [cpu] },
      { [`${triplet}/koffi.node`]: `native ${triplet}` },
    );
  };
  build('koffi-win32-x64', 'win32', 'x64', 'win32_x64');
  build('koffi-linux-x64', 'linux', 'x64', 'linux_x64');
  build('koffi-win32-arm64', 'win32', 'arm64', 'win32_arm64');
  link(join(holder, 'koffi'), join(api, 'node_modules', 'koffi'));
}

describe('the app folder', () => {
  it("the folder has exactly the contract's layout", { timeout: 120_000 }, async () => {
    const fake = fakeInputs();
    expect(await runAssemble([], fake.options), fake.lines.join('\n')).toBe(0);
    const packages = [
      '@node-rs/argon2',
      'abstract',
      'docx',
      'fastify',
      // Another version of abstract than the one at the top, so under the package that needs it.
      'fastify/node_modules/abstract',
      'fflate',
      'pino',
    ];
    const expected = [
      MARKER,
      'MANIFEST.sha256',
      'VERSION',
      'app/api/db/pg/migrations/0000_baseline.sql',
      'app/api/db/pg/migrations/meta/0000_snapshot.json',
      'app/api/db/pg/migrations/meta/_journal.json',
      ...BUNDLE_FILES,
      ...packages.flatMap((pkg) => [
        `app/api/node_modules/${pkg}/index.js`,
        `app/api/node_modules/${pkg}/package.json`,
      ]),
      'app/api/node_modules/@node-rs/argon2-win32-x64-msvc/argon2.win32-x64-msvc.node',
      'app/api/node_modules/@node-rs/argon2-win32-x64-msvc/index.js',
      'app/api/node_modules/@node-rs/argon2-win32-x64-msvc/package.json',
      'app/api/package.json',
      'app/web/dist/assets/index-abc.js',
      'app/web/dist/index.html',
      'app/api/node_modules/fastify/LICENSE',
      'caddy/caddy.exe',
      'licenses/THIRD-PARTY-NOTICES.txt',
      'licenses/caddy/LICENSE',
      'licenses/node/LICENSE',
      'licenses/postgres/commandlinetools_3rd_party_licenses.txt',
      'licenses/postgres/server_license.txt',
      'licenses/rampart/LICENSE',
      'licenses/web/@fontsource/inter@5.0.0/LICENSE',
      'licenses/web/react-dom@19.0.0/LICENSE',
      'licenses/web/react-dom@19.0.0/NOTICE',
      'licenses/web/react@19.0.0/LICENSE',
      'licenses/winsw/LICENSE.txt',
      'node/LICENSE',
      'node/node.exe',
      ...PGSQL_BIN.map((file) => `pgsql/bin/${file}`),
      'pgsql/lib/pgxml.dll',
      'pgsql/lib/plpgsql.dll',
      'pgsql/share/extension/citext.control',
      'pgsql/share/timezone/UTC',
      'winsw/WinSW-x64.exe',
    ].sort();
    expect(filesUnder(fake.out)).toEqual(expected);

    // Each copy is the source's bytes.
    const cachedNode = join(fake.cache, 'node', 'node-v24.22.3-win-x64');
    expect(readFileSync(join(fake.out, 'node', 'node.exe'))).toEqual(
      readFileSync(join(cachedNode, 'node.exe')),
    );
    expect(readFileSync(join(fake.out, 'app', 'api', 'dist', 'server.js'), 'utf8')).toContain(
      'from "fastify"',
    );
    // Node resolves each package to its own version.
    const version = (path: string) =>
      (
        JSON.parse(readFileSync(join(fake.out, 'app', 'api', path, 'package.json'), 'utf8')) as {
          version: string;
        }
      ).version;
    expect(version('node_modules/abstract')).toBe('1.0.0');
    expect(version('node_modules/fastify/node_modules/abstract')).toBe('2.0.0');

    // The bundles are ES modules; the package lists what it runs on, and nothing to build.
    expect(JSON.parse(readFileSync(join(fake.out, 'app', 'api', 'package.json'), 'utf8'))).toEqual({
      name: '@rampart/api',
      version: '0.0.0',
      private: true,
      type: 'module',
      dependencies: {
        '@node-rs/argon2': '2.0.0',
        '@node-rs/argon2-win32-x64-msvc': '2.0.0',
        abstract: '1.0.0',
        docx: '9.0.0',
        fastify: '5.0.0',
        fflate: '0.8.0',
        pino: '9.0.0',
      },
    });
    expect(readFileSync(join(fake.out, 'VERSION'), 'utf8')).toBe(
      'rampart 0.0.0\nnode 24.22.3\npostgres 17.12\ncaddy 2.11.9\nwinsw 2.12.0\n',
    );
    expect(readFileSync(join(fake.out, 'licenses', 'winsw', 'LICENSE.txt'), 'utf8')).toMatch(
      /^MIT License\n\nCopyright \(c\) 2008-2020 Kohsuke Kawaguchi/,
    );
    expect(readFileSync(join(fake.out, MARKER), 'utf8')).toBe(MARKER_TEXT);
    // Nothing is left beside the folder: it was built in a stage folder and moved in.
    expect(readdirSync(dirname(fake.out))).toEqual(['Rampart']);
  });

  it('only the Postgres parts Rampart runs are kept', { timeout: 120_000 }, async () => {
    const fake = fakeInputs();
    expect(await runAssemble([], fake.options), fake.lines.join('\n')).toBe(0);
    expect(readdirSync(join(fake.out, 'pgsql', 'bin')).sort()).toEqual(PGSQL_BIN);
    expect(readdirSync(join(fake.out, 'pgsql')).sort()).toEqual(['bin', 'lib', 'share']);
    const files = filesUnder(fake.out);
    for (const left of ['pgAdmin', 'StackBuilder', 'stackbuilder', 'wxbase', 'clusterdb', 'curl']) {
      expect(
        files.filter((path) => path.includes(left)),
        left,
      ).toEqual([]);
    }
    expect(readdirSync(join(fake.out, 'licenses', 'postgres')).sort()).toEqual([
      'commandlinetools_3rd_party_licenses.txt',
      'server_license.txt',
    ]);

    // A tool that is missing, or isn't a Windows program, is refused by name.
    const missing = fakeInputs();
    rmSync(join(missing.cache, 'postgres', 'pgsql', 'bin', 'pg_restore.exe'));
    expect(await runAssemble([], missing.options)).toBe(1);
    expect(missing.lines.join('\n')).toContain('pg_restore.exe is missing');
    expect(existsSync(missing.out)).toBe(false);
    const broken = fakeInputs();
    write(join(broken.cache, 'postgres', 'pgsql', 'bin', 'psql.exe'), 'not a program');
    expect(await runAssemble([], broken.options)).toBe(1);
    expect(broken.lines.join('\n')).toContain('psql.exe is not a Windows program');
    expect(existsSync(broken.out)).toBe(false);
  });

  it("nothing from the developer's machine is packed", { timeout: 120_000 }, async () => {
    const fake = fakeInputs();
    expect(await runAssemble([], fake.options), fake.lines.join('\n')).toBe(0);
    const files = filesUnder(fake.out);
    expect(files.filter((path) => /(^|\/)data\//.test(path))).toEqual([]);
    expect(files.filter((path) => /\.(key|env|sqlite)$|(^|\/)\.env/.test(path))).toEqual([]);
    expect(files.filter((path) => path.includes('/src/') || path.endsWith('.ts'))).toEqual([]);
    // No devDependency (typescript is also an optional peer of fastify, and stays out), no type
    // definitions (they never run), no workspace package (the bundles carry them), and no
    // dependency that no bundle imports. A devDependency that a packed package runs (docx's
    // fflate) is that package's dependency, and is packed for it.
    const packageDirs = files
      .filter((path) => path.startsWith('app/api/node_modules/'))
      .map((path) => dirname(path));
    for (const name of ['tsx', 'typescript', '@types/node', '@rampart/catalog', 'better-sqlite3']) {
      expect(
        packageDirs.filter((dir) => dir.endsWith(`node_modules/${name}`)),
        name,
      ).toEqual([]);
    }
    // Node's own extras stay in the cache: only node.exe and its licence are taken.
    expect(files.filter((path) => path.startsWith('node/'))).toEqual([
      'node/LICENSE',
      'node/node.exe',
    ]);

    // A bundle that imports a package the api doesn't depend on (a devDependency) is refused.
    const dev = fakeInputs();
    write(join(dev.repo, 'apps', 'api', 'dist', 'migrate.js'), 'import { x } from "tsx/esm/api";');
    expect(await runAssemble([], dev.options)).toBe(1);
    expect(dev.lines.join('\n')).toContain(
      "the bundles import tsx, which isn't in apps/api's dependencies",
    );
    expect(existsSync(dev.out)).toBe(false);

    // A link inside a package could point anywhere, apps/api/data included: refused.
    const linkedIn = fakeInputs();
    link(
      join(linkedIn.repo, 'apps', 'api', 'data'),
      join(linkedIn.repo, 'node_modules', '.pnpm', 'docx@9.0.0', 'node_modules', 'docx', 'data'),
    );
    expect(await runAssemble([], linkedIn.options)).toBe(1);
    expect(linkedIn.lines.join('\n')).toContain('is a link');
    expect(existsSync(linkedIn.out)).toBe(false);
  });

  it(
    "the app folder carries Rampart's licence and every notice",
    { timeout: 120_000 },
    async () => {
      const fake = fakeInputs();
      expect(await runAssemble([], fake.options), fake.lines.join('\n')).toBe(0);
      // Rampart's own licence, byte for byte.
      expect(readFileSync(join(fake.out, 'licenses', 'rampart', 'LICENSE'))).toEqual(
        readFileSync(join(fake.repo, 'LICENSE')),
      );
      const text = readFileSync(join(fake.out, 'licenses', 'THIRD-PARTY-NOTICES.txt'), 'utf8');
      // The hand-written file comes first, whole.
      expect(text.startsWith(readFileSync(join(fake.repo, 'THIRD-PARTY-NOTICES.md'), 'utf8'))).toBe(
        true,
      );
      const lines = text.split('\n');

      // Every package the api's node_modules holds has its line: name@version, licence, and the
      // licence file's path in the folder (or none, for a package that holds only a licence field).
      const api = filesUnder(join(fake.out, 'app', 'api', 'node_modules'))
        .filter((path) => path.endsWith('/package.json') || path === 'package.json')
        .map((path) => path.replace(/package\.json$/, ''));
      expect(api.length).toBeGreaterThanOrEqual(8);
      for (const dir of api) {
        const meta = JSON.parse(
          readFileSync(join(fake.out, 'app', 'api', 'node_modules', dir, 'package.json'), 'utf8'),
        ) as { name: string; version: string };
        expect(
          lines.some((line) => line.startsWith(`${meta.name}@${meta.version} | MIT | `)),
          `${meta.name}@${meta.version}`,
        ).toBe(true);
      }
      expect(lines).toContain('fastify@5.0.0 | MIT | app/api/node_modules/fastify/LICENSE');
      expect(lines).toContain('docx@9.0.0 | MIT | (the package has no licence file)');
      // The one nested above another version of the same name is listed with its own path.
      expect(lines).toContain('abstract@2.0.0 | MIT | (the package has no licence file)');

      // The pages' packages: listed, and their licence files copied to licenses/web.
      expect(lines).toContain('react@19.0.0 | MIT | licenses/web/react@19.0.0/LICENSE');
      expect(lines).toContain(
        'react-dom@19.0.0 | MIT | licenses/web/react-dom@19.0.0/LICENSE, licenses/web/react-dom@19.0.0/NOTICE',
      );
      expect(lines).toContain('scheduler@0.25.0 | MIT | (the package has no licence file)');
      expect(lines).toContain(
        '@fontsource/inter@5.0.0 | OFL-1.1 | licenses/web/@fontsource/inter@5.0.0/LICENSE',
      );
      expect(
        readFileSync(join(fake.out, 'licenses', 'web', 'react@19.0.0', 'LICENSE'), 'utf8'),
      ).toBe('MIT licence of React');
      // What isn't a licence file stays out, and so do a workspace package and a devDependency.
      expect(text).not.toContain('react.development.js');
      expect(text).not.toContain('@rampart/catalog@');
      expect(text).not.toContain('vite@');

      // A package with neither a licence field nor a licence file stops assemble, named, in
      // either group; and a build without Rampart's own licence or notices stops it too.
      const bareApi = fakeInputs();
      writeJson(
        join(
          bareApi.repo,
          'node_modules',
          '.pnpm',
          'docx@9.0.0',
          'node_modules',
          'docx',
          'package.json',
        ),
        { name: 'docx', version: '9.0.0', dependencies: { fflate: '^0.8.0' } },
      );
      expect(await runAssemble([], bareApi.options)).toBe(1);
      expect(bareApi.lines.join('\n')).toContain('docx@9.0.0 has no licence');
      expect(existsSync(bareApi.out)).toBe(false);
      const bareWeb = fakeInputs();
      writeJson(
        join(
          bareWeb.repo,
          'node_modules',
          '.pnpm',
          'react-dom@19.0.0',
          'node_modules',
          'scheduler',
          'package.json',
        ),
        { name: 'scheduler', version: '0.25.0' },
      );
      expect(await runAssemble([], bareWeb.options)).toBe(1);
      expect(bareWeb.lines.join('\n')).toContain('scheduler@0.25.0 has no licence');
      expect(existsSync(bareWeb.out)).toBe(false);
      for (const file of ['LICENSE', 'THIRD-PARTY-NOTICES.md']) {
        const missing = fakeInputs();
        rmSync(join(missing.repo, file));
        expect(await runAssemble([], missing.options), file).toBe(1);
        expect(missing.lines.join('\n'), file).toContain(`${file} is missing`);
        expect(existsSync(missing.out), file).toBe(false);
      }

      // A licence given as the older object form, or a list of them, is read too.
      const old = fakeInputs();
      writeJson(
        join(
          old.repo,
          'node_modules',
          '.pnpm',
          'react-dom@19.0.0',
          'node_modules',
          'scheduler',
          'package.json',
        ),
        { name: 'scheduler', version: '0.25.0', license: { type: 'ISC' } },
      );
      writeJson(
        join(
          old.repo,
          'node_modules',
          '.pnpm',
          'docx@9.0.0',
          'node_modules',
          'fflate',
          'package.json',
        ),
        { name: 'fflate', version: '0.8.0', licenses: [{ type: 'MIT' }, { type: 'Apache-2.0' }] },
      );
      expect(await runAssemble([], old.options), old.lines.join('\n')).toBe(0);
      const oldText = readFileSync(join(old.out, 'licenses', 'THIRD-PARTY-NOTICES.txt'), 'utf8');
      expect(oldText).toContain('scheduler@0.25.0 | ISC | ');
      expect(oldText).toContain('fflate@0.8.0 | MIT OR Apache-2.0 | ');
    },
  );

  it('the manifest names every file', { timeout: 120_000 }, async () => {
    const fake = fakeInputs();
    expect(await runAssemble([], fake.options), fake.lines.join('\n')).toBe(0);
    const manifest = readFileSync(join(fake.out, 'MANIFEST.sha256'), 'utf8');
    expect(manifest.endsWith('\n')).toBe(true);
    const lines = manifest.trimEnd().split('\n');
    // sha256sum's own format (64 hex, two spaces, the path), so `sha256sum -c` reads it as is.
    for (const line of lines) expect(line).toMatch(/^[0-9a-f]{64} {2}\S.*$/);
    const listed = lines.map((line) => line.slice(66));
    expect(listed).toEqual(filesUnder(fake.out).filter((path) => path !== 'MANIFEST.sha256'));
    for (const line of lines) {
      const bytes = readFileSync(join(fake.out, line.slice(66)));
      expect(line.slice(0, 64), line.slice(66)).toBe(
        createHash('sha256').update(bytes).digest('hex'),
      );
    }
  });

  it('unverified components are refused', { timeout: 120_000 }, async () => {
    for (const name of ['node', 'postgres', 'caddy', 'winsw']) {
      const unstamped = fakeInputs();
      rmSync(join(unstamped.cache, name, '.verified'));
      expect(await runAssemble([], unstamped.options), name).toBe(1);
      expect(unstamped.lines.join('\n'), name).toContain(
        `${name}: ${join(unstamped.cache, name)} has no .verified stamp; run node installer/fetch.ts --only ${name}`,
      );
      expect(existsSync(unstamped.out), name).toBe(false);
      const parent = dirname(unstamped.out);
      expect(existsSync(parent) ? readdirSync(parent) : [], name).toEqual([]);

      const other = fakeInputs();
      write(join(other.cache, name, '.verified'), `${'0'.repeat(64)}\n`);
      expect(await runAssemble([], other.options), name).toBe(1);
      expect(other.lines.join('\n'), name).toContain(
        `was verified as ${'0'.repeat(64)}, not the pinned ${pin(name).sha256}`,
      );
      expect(existsSync(other.out), name).toBe(false);
    }
    // Inno Setup builds Setup.exe and isn't in the folder, so the folder doesn't need it.
    const fake = fakeInputs();
    expect(existsSync(join(fake.cache, 'innosetup'))).toBe(false);
    expect(await runAssemble([], fake.options), fake.lines.join('\n')).toBe(0);
  });

  it('an existing folder is replaced only if assemble made it', { timeout: 120_000 }, async () => {
    // Someone's own folder at the output path: refused, and left exactly as it was.
    const theirs = fakeInputs();
    write(join(theirs.out, 'notes.txt'), 'mine');
    expect(await runAssemble([], theirs.options)).toBe(1);
    expect(theirs.lines.join('\n')).toContain(
      `wasn't made by installer/assemble.ts (no ${MARKER})`,
    );
    expect(filesUnder(theirs.out)).toEqual(['notes.txt']);
    expect(readdirSync(dirname(theirs.out))).toEqual(['Rampart']);

    // A marker with other words, and a file where the folder goes, are refused too.
    const forged = fakeInputs();
    write(join(forged.out, MARKER), 'something else\n');
    expect(await runAssemble([], forged.options)).toBe(1);
    expect(filesUnder(forged.out)).toEqual([MARKER]);
    const file = fakeInputs();
    write(file.out, 'a file');
    expect(await runAssemble([], file.options)).toBe(1);
    expect(readFileSync(file.out, 'utf8')).toBe('a file');

    // Its own folder is replaced whole: a file left there is gone after the next run.
    const again = fakeInputs();
    expect(await runAssemble([], again.options), again.lines.join('\n')).toBe(0);
    const first = filesUnder(again.out);
    write(join(again.out, 'stale.txt'), 'left behind');
    expect(await runAssemble([], again.options), again.lines.join('\n')).toBe(0);
    expect(filesUnder(again.out)).toEqual(first);

    // A run that fails keeps the folder the last good run made, and leaves nothing beside it.
    rmSync(join(again.repo, 'apps', 'api', 'dist', 'reset-mfa.js'));
    expect(await runAssemble([], again.options)).toBe(1);
    expect(again.lines.join('\n')).toContain(
      'reset-mfa.js is missing; run corepack pnpm build first',
    );
    expect(filesUnder(again.out)).toEqual(first);
    expect(readdirSync(dirname(again.out))).toEqual(['Rampart']);
  });

  // On Windows a file held open (a node.exe running from the folder) blocks moving its folder.
  it.skipIf(process.platform !== 'win32')(
    'a folder in use is kept whole, not half replaced',
    { timeout: 120_000 },
    async () => {
      const fake = fakeInputs();
      expect(await runAssemble([], fake.options), fake.lines.join('\n')).toBe(0);
      const first = filesUnder(fake.out);
      const held = openSync(join(fake.out, 'app', 'api', 'dist', 'server.js'), 'r');
      try {
        expect(await runAssemble([], fake.options)).toBe(1);
      } finally {
        closeSync(held);
      }
      expect(filesUnder(fake.out)).toEqual(first);
      expect(readdirSync(dirname(fake.out))).toEqual(['Rampart']);
      // Once nothing holds it, the next run replaces it.
      expect(await runAssemble([], fake.options), fake.lines.join('\n')).toBe(0);
      expect(filesUnder(fake.out)).toEqual(first);
    },
  );

  it('the folder carries the AMSI binding for Windows only', { timeout: 120_000 }, async () => {
    const fake = fakeInputs();
    addKoffi(fake, 'dynamic');
    expect(await runAssemble([], fake.options), fake.lines.join('\n')).toBe(0);
    const files = filesUnder(fake.out);
    // koffi, and of its builds only the Windows x64 one: no other platform's, installed or not.
    expect(files.filter((path) => path.includes('koffi'))).toEqual([
      'app/api/node_modules/@koromix/koffi-win32-x64/index.js',
      'app/api/node_modules/@koromix/koffi-win32-x64/package.json',
      'app/api/node_modules/@koromix/koffi-win32-x64/win32_x64/koffi.node',
      'app/api/node_modules/koffi/LICENSE.txt',
      'app/api/node_modules/koffi/index.js',
      'app/api/node_modules/koffi/package.json',
      'app/api/node_modules/koffi/src/koffi/index.js',
    ]);
    expect(files.filter((path) => /linux|darwin|arm64/.test(path))).toEqual([]);
    // Where koffi's loader looks for its build: three folders up from src/koffi.
    expect(
      existsSync(
        join(
          fake.out,
          'app/api/node_modules/koffi/src/koffi/../../../@koromix/koffi-win32-x64/index.js',
        ),
      ),
    ).toBe(true);
    const meta = JSON.parse(readFileSync(join(fake.out, 'app', 'api', 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>;
    };
    expect(meta.dependencies['@koromix/koffi-win32-x64']).toBe('3.5.0');
    expect(meta.dependencies.koffi).toBe('3.5.0');
    expect(Object.keys(meta.dependencies).filter((name) => name.startsWith('@koromix/'))).toEqual([
      '@koromix/koffi-win32-x64',
    ]);

    // server.js reaches koffi only by a dynamic import, so it loads on the first scan, never at
    // start: a bundle that imports it statically is refused.
    const eager = fakeInputs();
    addKoffi(eager, 'static');
    expect(await runAssemble([], eager.options)).toBe(1);
    expect(eager.lines.join('\n')).toContain(
      'server.js imports koffi statically; it may load koffi only by a dynamic import',
    );
    expect(existsSync(eager.out)).toBe(false);
  });

  it('assemble refuses a run it cannot do right', { timeout: 120_000 }, async () => {
    const fake = fakeInputs();
    expect(await runAssemble(['--fast'], fake.options)).toBe(1);
    expect(fake.lines).toContain('usage: node installer/assemble.ts');
    expect(existsSync(fake.out)).toBe(false);
    // The native packages are this machine's: on another platform they'd be the wrong ones.
    const linux = fakeInputs();
    expect(await runAssemble([], { ...linux.options, platform: 'linux' })).toBe(1);
    expect(linux.lines.join('\n')).toContain('the folder is for Windows');
    expect(existsSync(linux.out)).toBe(false);
    // No build yet: refused, naming the command that makes it.
    const unbuilt = fakeInputs();
    rmSync(join(unbuilt.repo, 'apps', 'web', 'dist'), { recursive: true });
    expect(await runAssemble([], unbuilt.options)).toBe(1);
    expect(unbuilt.lines.join('\n')).toContain(
      'index.html is missing; run corepack pnpm build first',
    );
    expect(existsSync(unbuilt.out)).toBe(false);
    // A build without the Recovery Sheet's wordlist: refused, since no sheet could be made.
    const noWords = fakeInputs();
    rmSync(join(noWords.repo, 'apps', 'api', 'dist', 'wordlist', 'eff-large.txt'));
    expect(await runAssemble([], noWords.options)).toBe(1);
    expect(noWords.lines.join('\n')).toContain(
      'eff-large.txt is missing; run corepack pnpm build first',
    );
    expect(existsSync(noWords.out)).toBe(false);
  });
});
