// Runs the assembled app folder (`node installer/assemble.ts`) as the Windows package will: its
// own node.exe, Postgres, Caddy and WinSW, nothing from this checkout. It runs only on Windows
// with RAMPART_PACKAGE_DIR set to the folder (installer/out/Rampart), and never installs a
// service: WinSW is asked only for its version, from a copy in a temp folder.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseComponents } from '../../installer/fetch.ts';

const root = join(import.meta.dirname, '..', '..');
const packageDir = process.env.RAMPART_PACKAGE_DIR ?? '';
const runs = packageDir !== '' && process.platform === 'win32';
const pinned = parseComponents(readFileSync(join(root, 'installer', 'components.json'), 'utf8'));
const version = (name: string): string => pinned.find((c) => c.name === name)?.version ?? '';

/** A port from the environment, or the sprint's own (Postgres 5444, the server 3260). */
function port(key: string, fallback: number): number {
  const value = process.env[key];
  if (value === undefined || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    throw new Error(`${key} must be a port number`);
  }
  return parsed;
}
const pgPort = port('RAMPART_PACKAGE_PG_PORT', 5444);
const appPort = port('RAMPART_PACKAGE_APP_PORT', 3260);

const folder = (...parts: string[]) => join(packageDir, ...parts);
const pgBin = (tool: string) => folder('pgsql', 'bin', `${tool}.exe`);

/**
 * Only what a program needs from this shell: Windows' own folders on PATH, so no node, psql or
 * DLL is found anywhere but the folder, and never a DATABASE_URL or a PG* variable.
 */
function baseEnv(): NodeJS.ProcessEnv {
  const windows = process.env.SYSTEMROOT ?? 'C:\\Windows';
  return { SYSTEMROOT: windows, PATH: `${join(windows, 'System32')};${windows}` };
}

function run(
  file: string,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
) {
  const result = spawnSync(file, args, {
    cwd: options.cwd ?? packageDir,
    env: { ...baseEnv(), ...options.env },
    encoding: 'utf8',
    timeout: 90_000,
  });
  return {
    status: result.status,
    error: result.error,
    out: `${result.stdout}${result.stderr}`.trim(),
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

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function tempDir(label: string): string {
  const dir = mkdtempSync(join(tmpdir(), `rampart-folder-${label}-`));
  cleanups.push(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

async function answers(url: string): Promise<boolean> {
  try {
    await fetch(url, { signal: AbortSignal.timeout(2_000) });
    return true;
  } catch {
    return false;
  }
}

describe.skipIf(!runs)('the assembled app folder', () => {
  it('every bundled tool reports its pinned version', { timeout: 120_000 }, () => {
    const node = run(folder('node', 'node.exe'), ['--version']);
    expect(node.error).toBeUndefined();
    expect(node.out).toBe(`v${version('node')}`);

    for (const tool of ['postgres', 'initdb', 'pg_ctl', 'pg_dump', 'pg_restore', 'psql']) {
      const result = run(pgBin(tool), ['--version']);
      expect(result.error, tool).toBeUndefined();
      expect(result.status, `${tool}: ${result.out}`).toBe(0);
      expect(result.out, tool).toBe(`${tool} (PostgreSQL) ${version('postgres')}`);
    }

    const caddy = run(folder('caddy', 'caddy.exe'), ['version']);
    expect(caddy.status, caddy.out).toBe(0);
    expect(caddy.out).toMatch(new RegExp(`^v${version('caddy').replaceAll('.', '\\.')} `));

    // WinSW 2.x answers `version` only beside a service file, and writes a log there: a copy in
    // a temp folder answers, so the folder gets neither. Nothing is installed.
    const probe = tempDir('winsw');
    copyFileSync(folder('winsw', 'WinSW-x64.exe'), join(probe, 'WinSW-x64.exe'));
    writeFileSync(
      join(probe, 'WinSW-x64.xml'),
      [
        '<service>',
        '  <id>rampart-version-probe</id>',
        '  <name>Rampart version probe</name>',
        '  <description>Asked for its version only; never installed.</description>',
        '  <executable>node.exe</executable>',
        '</service>',
        '',
      ].join('\n'),
    );
    const winsw = run(join(probe, 'WinSW-x64.exe'), ['version'], { cwd: probe });
    expect(winsw.status, winsw.out).toBe(0);
    expect(winsw.out).toBe(`WinSW ${version('winsw')}.0`);
  });

  it(
    'the folder runs Rampart in local mode on its own Postgres',
    { timeout: 240_000 },
    async () => {
      const before = filesUnder(packageDir);
      const work = tempDir('local');
      const data = join(work, 'pgdata');
      // A password of its own, so the server signs in with SCRAM as an install's would.
      const password = randomBytes(18).toString('hex');
      const pwfile = join(work, 'pwfile');
      writeFileSync(pwfile, `${password}\n`);
      const pgEnv = { PGPASSWORD: password };

      // A cluster from the folder's own initdb, started with its own pg_ctl on loopback.
      const init = run(pgBin('initdb'), [
        '-D',
        data,
        '-U',
        'postgres',
        '--pwfile',
        pwfile,
        '-A',
        'scram-sha-256',
        '-E',
        'UTF8',
        '--locale=C',
      ]);
      expect(init.status, init.out).toBe(0);
      rmSync(pwfile);
      const pgLog = join(work, 'pg.log');
      const start = spawnSync(
        pgBin('pg_ctl'),
        [
          '-D',
          data,
          '-l',
          pgLog,
          '-o',
          `-p ${String(pgPort)} -h 127.0.0.1`,
          '-w',
          '-t',
          '60',
          'start',
        ],
        // pg_ctl leaves the server running: it gets no pipe of this process to hold open.
        { env: baseEnv(), stdio: 'ignore', timeout: 90_000 },
      );
      cleanups.push(() => {
        spawnSync(pgBin('pg_ctl'), ['-D', data, '-m', 'fast', '-w', 'stop'], {
          env: baseEnv(),
          stdio: 'ignore',
          timeout: 90_000,
        });
      });
      const readLog = () => {
        try {
          return readFileSync(pgLog, 'utf8');
        } catch {
          return '(no log)';
        }
      };
      expect(start.status, readLog()).toBe(0);
      const psql = (database: string, command: string) =>
        run(
          pgBin('psql'),
          [
            '-h',
            '127.0.0.1',
            '-p',
            String(pgPort),
            '-U',
            'postgres',
            '-d',
            database,
            '-At',
            '-c',
            command,
          ],
          { env: pgEnv },
        );
      const created = psql('postgres', 'create database rampart');
      expect(created.status, created.out).toBe(0);

      // The server, from the folder's node.exe and bundle, run from another folder: everything it
      // finds (migrations, pages, packages) comes from the folder, and its data goes elsewhere.
      const base = `http://127.0.0.1:${String(appPort)}`;
      expect(await answers(`${base}/api/health`), `something already answers on ${base}`).toBe(
        false,
      );
      const env = {
        ...baseEnv(),
        DATABASE_URL: `postgres://postgres:${password}@127.0.0.1:${String(pgPort)}/rampart`,
        SERVE_WEB: 'true',
        API_PORT: String(appPort),
        SECRET_KEY_PATH: join(work, 'key', 'rampart-secret.key'),
        STORAGE_PATH: join(work, 'files'),
      };
      const server: ChildProcess = spawn(
        folder('node', 'node.exe'),
        [folder('app', 'api', 'dist', 'server.js')],
        { cwd: work, env, stdio: ['ignore', 'pipe', 'pipe'] },
      );
      let output = '';
      server.stdout?.on('data', (chunk: Buffer) => (output += chunk.toString('utf8')));
      server.stderr?.on('data', (chunk: Buffer) => (output += chunk.toString('utf8')));
      const exited = new Promise<void>((resolve) => {
        server.once('exit', () => {
          resolve();
        });
      });
      cleanups.push(async () => {
        if (server.exitCode === null && server.signalCode === null) {
          server.kill();
          await exited;
        }
      });

      let health: Response | null = null;
      for (let tries = 0; tries < 240 && health === null; tries += 1) {
        if (server.exitCode !== null) break;
        health = await fetch(`${base}/api/health`).catch(() => null);
        if (health === null) await new Promise((resolve) => setTimeout(resolve, 250));
      }
      expect(health?.status, output).toBe(200);
      expect(output).toContain('database ready');

      const page = await fetch(`${base}/`);
      expect(page.status).toBe(200);
      expect(page.headers.get('content-security-policy')).toContain("default-src 'self'");
      expect(await page.text()).toContain('<div id="root">');

      // Setup hashes the admin's password with argon2: @node-rs/argon2 loads in this node.exe.
      const setup = await fetch(`${base}/api/setup`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          email: 'admin@example.com',
          displayName: 'Folder Admin',
          password: 'folder check passphrase 7319',
        }),
      });
      expect(setup.status, await setup.clone().text()).toBe(201);
      const hash = psql('rampart', 'select password_hash from "user"');
      expect(hash.status, hash.out).toBe(0);
      expect(hash.out).toMatch(/^\$argon2id\$/);

      // The folder's reset-mfa bundle runs on the same database.
      const reset = run(
        folder('node', 'node.exe'),
        [folder('app', 'api', 'dist', 'reset-mfa.js'), 'admin@example.com'],
        { cwd: work, env: { DATABASE_URL: env.DATABASE_URL } },
      );
      expect(reset.status, reset.out).toBe(0);
      expect(reset.out).toContain('admin@example.com has no two-step sign-in set up');

      server.kill();
      await exited;
      // A run writes nothing into the folder (Program Files, once installed).
      expect(filesUnder(packageDir)).toEqual(before);
    },
  );
});
