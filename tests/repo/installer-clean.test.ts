// The bundled Postgres on a Windows that has never had the Microsoft Visual C++ runtime (pod-ci.yml's
// clean-windows job). The runner itself has the runtime, so the proof runs in a Windows Server
// Core container of the runner's own build (process isolation), pinned by digest, which doesn't.
// The app folder, Setup's step files and the pinned VC_redist.x64.exe are mounted read-only.
//
// It runs only on a CI windows runner (CI=true, RUNNER_OS=Windows) with RAMPART_CLEAN_IMAGE set to
// that image and RAMPART_PACKAGE_DIR to the assembled app folder (installer/out/Rampart). The
// container installs the runtime into itself only, but nothing here runs on a developer's
// machine: with RAMPART_CLEAN_IMAGE set anywhere else the file fails before anything runs.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { join, win32 } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { RUNTIME_KEY, VCREDIST_PIN } from '../../installer/setup/vcredist.ts';
import { suiteTempDir } from './helpers/temp-dir.ts';

const tempDir = suiteTempDir();

const root = join(import.meta.dirname, '..', '..');
const REFUSAL = 'refusing to run the clean-Windows checks outside CI';

/** A Windows image pinned by its content digest; a tag alone can be pushed over. */
const PINNED_IMAGE = /^mcr\.microsoft\.com\/windows\/[\w.-]+(?::[\w.-]+)?@sha256:[0-9a-f]{64}$/;

interface CleanRun {
  image: string;
  packageDir: string;
}

/**
 * What the clean-Windows checks run on, or null to skip. Only a CI windows runner may run them,
 * on a digest-pinned Windows image and an app folder; RAMPART_CLEAN_IMAGE set anywhere else is
 * an error, not a skip.
 */
function cleanRunFor(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): CleanRun | null {
  const image = env.RAMPART_CLEAN_IMAGE ?? '';
  if (image === '') return null;
  if (env.CI !== 'true' || env.RUNNER_OS !== 'Windows' || platform !== 'win32') {
    throw new Error(
      `RAMPART_CLEAN_IMAGE is set, but this isn't a CI windows runner (CI=true and ` +
        `RUNNER_OS=Windows): ${REFUSAL}`,
    );
  }
  if (!PINNED_IMAGE.test(image)) {
    throw new Error(`RAMPART_CLEAN_IMAGE must be a Windows image pinned by digest: ${image}`);
  }
  const packageDir = env.RAMPART_PACKAGE_DIR ?? '';
  if (packageDir === '') throw new Error('RAMPART_CLEAN_IMAGE needs RAMPART_PACKAGE_DIR');
  return { image, packageDir };
}

describe('the clean-Windows guard', () => {
  it('the clean-Windows checks refuse to run outside CI', { timeout: 120_000 }, () => {
    const ci = { CI: 'true', RUNNER_OS: 'Windows' };
    const image = `mcr.microsoft.com/windows/servercore:ltsc2025@sha256:${'a'.repeat(64)}`;
    const run = { RAMPART_CLEAN_IMAGE: image, RAMPART_PACKAGE_DIR: 'C:\\p' };
    expect(cleanRunFor({}, 'win32')).toBeNull();
    expect(cleanRunFor(ci, 'win32')).toBeNull();
    expect(cleanRunFor({ ...ci, ...run }, 'win32')).toEqual({ image, packageDir: 'C:\\p' });
    for (const [env, platform] of [
      [run, 'win32'],
      [{ ...run, CI: 'true' }, 'win32'],
      [{ ...run, RUNNER_OS: 'Windows' }, 'win32'],
      [{ ...run, CI: '1', RUNNER_OS: 'Windows' }, 'win32'],
      [{ ...run, CI: 'true', RUNNER_OS: 'Linux' }, 'win32'],
      [{ ...run, ...ci }, 'linux'],
    ] as const) {
      expect(() => cleanRunFor(env, platform), JSON.stringify(env)).toThrow(REFUSAL);
    }
    // On CI: only a digest-pinned Windows image, and never without the app folder.
    for (const bad of [
      'mcr.microsoft.com/windows/servercore:ltsc2025',
      'mcr.microsoft.com/windows/servercore@sha256:abc',
      `servercore:ltsc2025@sha256:${'a'.repeat(64)}`,
    ]) {
      expect(() => cleanRunFor({ ...ci, ...run, RAMPART_CLEAN_IMAGE: bad }, 'win32'), bad).toThrow(
        /pinned by digest/,
      );
    }
    expect(() => cleanRunFor({ ...ci, RAMPART_CLEAN_IMAGE: image }, 'win32')).toThrow(
      /RAMPART_PACKAGE_DIR/,
    );

    // And as vitest runs this file: with RAMPART_CLEAN_IMAGE set and no CI, the file fails before
    // any check runs, so no container starts.
    const marker = tempDir('clean-guard');
    try {
      const env = Object.fromEntries(
        Object.entries(process.env).filter(
          ([name]) => !/^(CI|RUNNER_OS|GITHUB_ACTIONS)$/i.test(name) && !/^VITEST/i.test(name),
        ),
      );
      const child = spawnSync(
        process.execPath,
        [
          join(root, 'node_modules', 'vitest', 'vitest.mjs'),
          'run',
          '--project',
          'repo',
          'tests/repo/installer-clean.test.ts',
          '-t',
          'on a Windows without the runtime',
        ],
        {
          cwd: root,
          env: { ...env, ...run, RAMPART_PACKAGE_DIR: marker, NO_COLOR: '1' },
          encoding: 'utf8',
          timeout: 110_000,
        },
      );
      const output = `${child.stdout}${child.stderr}`;
      expect(child.status, output).not.toBe(0);
      expect(output).toContain(REFUSAL);
      expect(output).not.toMatch(/docker/i);
      expect(readdirSync(marker)).toEqual([]);
    } finally {
      rmSync(marker, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------------------------
// The check itself, in the container.

/** Windows' STATUS_DLL_NOT_FOUND, as an exit code: a program whose DLL isn't there never starts. */
const DLL_NOT_FOUND = [0xc0000135, 0xc0000135 - 0x1_0000_0000];

/** Where the container sees the mounted folders. */
const IN = {
  app: 'C:\\rampart\\app',
  setup: 'C:\\rampart\\setup',
  vcredist: 'C:\\rampart\\vcredist',
};
const inApp = (...parts: string[]) => win32.join(IN.app, ...parts);
const PG_PORT = 5467;
const PG_DATA = 'C:\\pgdata';
// Inside the cluster's folder: pg_ctl starts Postgres without admin rights, which can't write
// a file at the root of C:.
const PG_LOG = win32.join(PG_DATA, 'server.log');

function run(file: string, args: string[], timeout = 600_000) {
  const result = spawnSync(file, args, {
    encoding: 'utf8',
    timeout,
    windowsHide: true,
    shell: false,
  });
  return {
    status: result.status,
    out: `${result.stdout}${result.stderr}`,
    error: result.error,
  };
}

const docker = (args: string[], timeout?: number) => run('docker', args, timeout);

/** Windows' own build, `10.0.<build>`, from `ver`. */
function buildOf(verOutput: string): string | undefined {
  return /\b10\.0\.(\d+)\./.exec(verOutput)?.[1];
}

describe('the bundled Postgres in a clean Windows container', () => {
  const clean = cleanRunFor(process.env, process.platform);
  if (clean === null) {
    it.skip('needs RAMPART_CLEAN_IMAGE on a CI windows runner', () => undefined);
    return;
  }
  const name = `rampart-clean-${randomBytes(6).toString('hex')}`;
  let started = false;
  afterAll(() => {
    if (started) docker(['rm', '--force', name], 120_000);
  });

  /** A program in the container, by its own absolute path, with an argument array. */
  const exec = (file: string, args: string[] = [], timeout?: number) =>
    docker(['exec', name, file, ...args], timeout);
  const nodeIn = (script: string) => exec(inApp('node', 'node.exe'), ['-e', script]).out.trim();
  const exists = (path: string) =>
    nodeIn(`console.log(require('node:fs').existsSync(${JSON.stringify(path)}))`);

  it(
    'the bundled Postgres starts on a Windows without the runtime once Setup\u2019s step installs it',
    { timeout: 1_800_000 },
    () => {
      const vcredist = join(root, 'installer', '.cache', 'vcredist');
      expect(existsSync(join(vcredist, 'VC_redist.x64.exe')), vcredist).toBe(true);
      expect(existsSync(join(clean.packageDir, 'pgsql', 'bin', 'postgres.exe'))).toBe(true);

      // The container: the runner's own build, process-isolated, with the folders read-only.
      const up = docker([
        'run',
        '--detach',
        '--isolation=process',
        '--name',
        name,
        '--volume',
        `${clean.packageDir}:${IN.app}:ro`,
        '--volume',
        `${join(root, 'installer', 'setup')}:${IN.setup}:ro`,
        '--volume',
        `${vcredist}:${IN.vcredist}:ro`,
        clean.image,
        'ping',
        '-t',
        '127.0.0.1',
      ]);
      expect(up.status, up.out).toBe(0);
      started = true;
      const hostBuild = buildOf(
        run(win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'cmd.exe'), [
          '/d',
          '/c',
          'ver',
        ]).out,
      );
      const containerBuild = buildOf(exec('cmd.exe', ['/d', '/c', 'ver']).out);
      expect(hostBuild).toBeDefined();
      expect(containerBuild).toBe(hostBuild);

      // No runtime: not in System32, not in the registry, and Postgres can't load.
      const system32 = 'C:\\Windows\\System32';
      expect(exists(win32.join(system32, 'vcruntime140.dll'))).toBe('false');
      expect(exists(win32.join(system32, 'msvcp140.dll'))).toBe('false');
      expect(exec('reg.exe', ['query', RUNTIME_KEY, '/reg:64']).status).not.toBe(0);
      const before = exec(inApp('pgsql', 'bin', 'postgres.exe'), ['--version']);
      expect(DLL_NOT_FOUND, before.out).toContain(before.status);
      expect(before.out).not.toMatch(/PostgreSQL/);

      // Setup's own step, as Setup runs it: the folder's node on the step file.
      const ensure = (installer: string) =>
        exec(inApp('node', 'node.exe'), [
          win32.join(IN.setup, 'vcredist.ts'),
          'ensure',
          '--installer',
          installer,
        ]);
      const installed = ensure(win32.join(IN.vcredist, 'VC_redist.x64.exe'));
      expect(installed.status, installed.out).toBe(0);
      expect(installed.out).toContain(
        `installed the Visual C++ runtime ${VCREDIST_PIN.version} (was missing)`,
      );
      // Which way the installer answered (0, or 3010 with `restart-later`), for the report.
      console.log(`vcredist ensure in a clean container:\n${installed.out}`);
      expect(exists(win32.join(system32, 'vcruntime140.dll'))).toBe('true');
      expect(exists(win32.join(system32, 'msvcp140.dll'))).toBe('true');
      // A second run finds it and changes nothing, even with no installer to hand.
      const again = ensure(win32.join(IN.vcredist, 'missing.exe'));
      expect(again.status, again.out).toBe(0);
      expect(again.out).toMatch(/is installed; nothing to do/);

      // Now Postgres loads, makes a cluster, starts and answers.
      const after = exec(inApp('pgsql', 'bin', 'postgres.exe'), ['--version']);
      expect(after.status, after.out).toBe(0);
      expect(after.out).toMatch(/^postgres \(PostgreSQL\) 17\./);
      const initdb = exec(inApp('pgsql', 'bin', 'initdb.exe'), [
        '-D',
        PG_DATA,
        '-U',
        'postgres',
        '-A',
        'trust',
        '-E',
        'UTF8',
        '--locale=C',
      ]);
      expect(initdb.status, initdb.out).toBe(0);
      // Start, query and stop in one session of the container: a server started by one
      // `docker exec` outlives that session, and its later backends then fail to start
      // (0xC0000142), which a real service never meets. The folder's node runs the three.
      const bin = (tool: string) => inApp('pgsql', 'bin', tool);
      const steps: [string, string[]][] = [
        [
          bin('pg_ctl.exe'),
          [
            '-D',
            PG_DATA,
            '-l',
            PG_LOG,
            '-o',
            `-p ${String(PG_PORT)} -h 127.0.0.1`,
            '-w',
            '-t',
            '120',
            'start',
          ],
        ],
        [
          bin('psql.exe'),
          [
            '-X',
            '-A',
            '-t',
            '-h',
            '127.0.0.1',
            '-p',
            String(PG_PORT),
            '-U',
            'postgres',
            '-d',
            'postgres',
            '-c',
            'select 1',
          ],
        ],
        [bin('pg_ctl.exe'), ['-D', PG_DATA, '-m', 'fast', '-w', 'stop']],
      ];
      const session = exec(inApp('node', 'node.exe'), [
        '-e',
        `const { spawnSync } = require('node:child_process');
        const out = [];
        for (const [at, [file, args]] of ${JSON.stringify(steps)}.entries()) {
          // The server inherits what it is given, so the start gets no pipe to hold open.
          const stdio = at === 0 ? 'ignore' : 'pipe';
          const r = spawnSync(file, args, { encoding: 'utf8', timeout: 180000, stdio });
          out.push({ status: r.status, out: String(r.stdout) + String(r.stderr) });
          if (r.status !== 0) break;
        }
        console.log(JSON.stringify(out));`,
      ]);
      const serverLog = () => exec('cmd.exe', ['/d', '/c', 'type', PG_LOG]).out;
      expect(session.status, session.out).toBe(0);
      const lastLine = session.out.trim().split('\n').at(-1) ?? '[]';
      const [start, query, stop] = JSON.parse(lastLine) as { status: number | null; out: string }[];
      expect(start?.status, `${String(start?.out)}\n${serverLog()}`).toBe(0);
      expect(query?.status, `${String(query?.out)}\n${serverLog()}`).toBe(0);
      expect(query?.out.trim()).toBe('1');
      expect(stop?.status, `${String(stop?.out)}\n${serverLog()}`).toBe(0);
    },
  );
});
