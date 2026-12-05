// Builds Setup.exe from the app folder with the pinned Inno Setup compiler
// (installer/README.md):
//
//   node installer/build-setup.ts --install-inno
//     Installs Inno Setup in portable mode (no uninstaller, registry entry or file association)
//     into installer/out/innosetup/, from the installer fetch.ts verified into the cache. The
//     installer's SHA-256 is checked again before it runs.
//
//   node installer/build-setup.ts --version <version> [--default-data-dir <folder>]
//       [--test-fail-at <step>]
//     Compiles installer/inno/Rampart.iss over installer/out/Rampart (assemble.ts's folder) into
//     installer/out/setup/Rampart-Setup-<version>.exe, and writes its SHA-256 beside it as
//     Rampart-Setup-<version>.exe.sha256, in sha256sum's format. With --test-fail-at, a test
//     build for CI's install tests: Rampart-Setup-<version>-fail-<step>.exe fails at that step of
//     SETUP_STEPS (ISCC /DTestFailAt=<step>). A release build has no such hook.
//
// It builds Setup.exe and never runs it: a built Setup.exe installs Windows services, so only
// CI's package job runs one.
// Node 24 runs this file directly (type stripping), so it uses `node:` imports only.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readFileSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { MARKER, MARKER_TEXT } from './assemble.ts';
import { STAMP, downloadName, parseComponents } from './fetch.ts';

/**
 * Setup's steps, in the order installer/inno/Rampart.iss runs them (sprint installer, contract
 * "The Setup.exe flow"); a --test-fail-at build fails at one of them.
 */
export const SETUP_STEPS = [
  'vcredist',
  'install-file',
  'ports',
  'configure',
  'register',
  // The restore task (sprint backup-update), once Rampart's account exists.
  'task',
  'acl',
  'init',
  'postgres',
  'provision',
  'migrate',
  'rampart',
  'caddyfile',
  'caddy',
  'trust',
  'firewall',
  'health',
] as const;
export type SetupStep = (typeof SETUP_STEPS)[number];

export const BUILD_SETUP_USAGE =
  'usage: node installer/build-setup.ts --install-inno | --version <version> [--default-data-dir <folder>] [--test-fail-at <step>]';

export interface BuildSetupOptions {
  /** installer/inno/Rampart.iss. */
  scriptPath: string;
  componentsPath: string;
  /** installer/.cache, where fetch.ts verified the Inno Setup installer. */
  cacheDir: string;
  /** installer/out: the app folder is out/Rampart, the compiler goes to out/innosetup and the
   * Setup.exe files to out/setup. */
  outDir: string;
  /** Runs a program with no shell and waits for it. */
  run: (file: string, args: readonly string[]) => { status: number | null; error?: Error };
  log: (line: string) => void;
}

class BuildError extends Error {}

/** Numbers and dots: a file name, an Inno version, and the trial service's --version. */
const VERSION = /^[0-9]+(\.[0-9]+){0,3}$/;
/**
 * An Inno constant for a common folder, or a drive, then folder names. No quote, semicolon or
 * other character that would break the script's Pascal strings or Windows' paths.
 */
const DATA_DIR = /^(\{commonappdata\}|[A-Za-z]:)(\\[^\\/:*?"<>|';]+)+$/;

function isDataDir(value: string): boolean {
  for (let at = 0; at < value.length; at++) if (value.charCodeAt(at) < 0x20) return false;
  return DATA_DIR.test(value);
}

function isSetupStep(value: string): value is SetupStep {
  return (SETUP_STEPS as readonly string[]).includes(value);
}

type Command =
  | { install: true }
  | { install: false; version: string; dataDir: string | null; failAt: SetupStep | null };

function parseArgs(args: readonly string[]): Command | null {
  if (args.length === 1 && args[0] === '--install-inno') return { install: true };
  let version: string | null = null;
  let dataDir: string | null = null;
  let failAt: SetupStep | null = null;
  for (let at = 0; at < args.length; at += 2) {
    const [flag, value] = [args[at], args[at + 1]];
    if (value === undefined) return null;
    if (flag === '--version' && version === null && VERSION.test(value)) version = value;
    else if (flag === '--default-data-dir' && dataDir === null && isDataDir(value)) {
      dataDir = value;
    } else if (flag === '--test-fail-at' && failAt === null && isSetupStep(value)) {
      failAt = value;
    } else return null;
  }
  return version === null ? null : { install: false, version, dataDir, failAt };
}

async function sha256Of(path: string): Promise<string> {
  const hash = createHash('sha256');
  await pipeline(createReadStream(path), hash);
  return hash.digest('hex');
}

function runOrThrow(options: BuildSetupOptions, file: string, args: string[], what: string): void {
  options.log(`${what}: ${file}`);
  const result = options.run(file, args);
  if (result.error !== undefined) throw new BuildError(`${what} failed: ${result.error.message}`);
  if (result.status !== 0) {
    throw new BuildError(`${what} failed with exit code ${String(result.status)}`);
  }
}

/** Installs the verified Inno Setup, portable, into out/innosetup. */
async function installInno(options: BuildSetupOptions): Promise<void> {
  const inno = parseComponents(readFileSync(options.componentsPath, 'utf8')).find(
    (component) => component.name === 'innosetup',
  );
  if (inno === undefined) throw new BuildError('components.json has no innosetup');
  const dir = join(options.cacheDir, inno.name);
  const installer = join(dir, downloadName(inno));
  const fetchIt = 'run node installer/fetch.ts --only innosetup';
  let stamp: string;
  try {
    stamp = readFileSync(join(dir, STAMP), 'utf8').trim();
  } catch {
    throw new BuildError(`innosetup: ${dir} has no ${STAMP} stamp; ${fetchIt}`);
  }
  // The stamp says fetch.ts checked it; the file is checked again, since it is about to run.
  const actual = existsSync(installer) ? await sha256Of(installer) : 'missing';
  if (stamp !== inno.sha256 || actual !== inno.sha256) {
    throw new BuildError(
      `innosetup: ${installer} has SHA-256 ${actual}, not the pinned ${inno.sha256}; ${fetchIt}`,
    );
  }
  const target = join(options.outDir, 'innosetup');
  await rm(target, { recursive: true, force: true });
  runOrThrow(
    options,
    installer,
    [
      '/PORTABLE=1',
      '/CURRENTUSER',
      '/VERYSILENT',
      '/SUPPRESSMSGBOXES',
      '/NORESTART',
      '/NOICONS',
      `/DIR=${target}`,
      `/LOG=${join(options.outDir, 'innosetup-install.log')}`,
    ],
    `installing Inno Setup ${inno.version} (portable)`,
  );
  if (!existsSync(join(target, 'ISCC.exe'))) {
    throw new BuildError(`Inno Setup installed, but ${join(target, 'ISCC.exe')} isn't there`);
  }
  options.log(`Inno Setup ${inno.version}: ${target} ready`);
}

/**
 * Compiles Rampart-Setup-<version>.exe (or, for a test build, Rampart-Setup-<version>-fail-<step>.exe,
 * the name the script gives it) and writes its .sha256.
 */
async function build(
  options: BuildSetupOptions,
  version: string,
  dataDir: string | null,
  failAt: SetupStep | null,
): Promise<void> {
  const folder = join(options.outDir, 'Rampart');
  let marker = '';
  try {
    marker = readFileSync(join(folder, MARKER), 'utf8');
  } catch {
    // Reported below.
  }
  if (marker !== MARKER_TEXT || !existsSync(join(folder, 'MANIFEST.sha256'))) {
    throw new BuildError(`${folder} isn't an app folder; run node installer/assemble.ts first`);
  }
  const iscc = join(options.outDir, 'innosetup', 'ISCC.exe');
  if (!existsSync(iscc)) {
    throw new BuildError(`${iscc} is missing; run node installer/build-setup.ts --install-inno`);
  }
  const setupDir = join(options.outDir, 'setup');
  const name = `Rampart-Setup-${version}${failAt === null ? '' : `-fail-${failAt}`}.exe`;
  const exe = join(setupDir, name);
  await mkdir(setupDir, { recursive: true });
  // A Setup.exe and a .sha256 from an earlier build never outlive a failed one.
  await rm(exe, { force: true });
  await rm(`${exe}.sha256`, { force: true });
  try {
    runOrThrow(
      options,
      iscc,
      [
        '/Qp',
        `/DAppVersion=${version}`,
        ...(dataDir === null ? [] : [`/DDefaultDataDir=${dataDir}`]),
        ...(failAt === null ? [] : [`/DTestFailAt=${failAt}`]),
        `/O${setupDir}`,
        options.scriptPath,
      ],
      `compiling ${name}`,
    );
    if (!existsSync(exe)) throw new BuildError(`the compiler made no ${exe}`);
  } catch (error) {
    await rm(exe, { force: true });
    throw error;
  }
  const sum = await sha256Of(exe);
  await writeFile(`${exe}.sha256`, `${sum}  ${name}\n`);
  options.log(`${exe} ready, SHA-256 ${sum}`);
}

/** The exit code. */
export async function runBuildSetup(
  args: readonly string[],
  options: BuildSetupOptions,
): Promise<number> {
  const command = parseArgs(args);
  if (command === null) {
    options.log(BUILD_SETUP_USAGE);
    return 1;
  }
  try {
    if (command.install) await installInno(options);
    else await build(options, command.version, command.dataDir, command.failAt);
    return 0;
  } catch (error) {
    options.log(`build-setup failed: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

const invokedDirectly =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  const here = dirname(fileURLToPath(import.meta.url));
  process.exitCode = await runBuildSetup(process.argv.slice(2), {
    scriptPath: join(here, 'inno', 'Rampart.iss'),
    componentsPath: join(here, 'components.json'),
    cacheDir: join(here, '.cache'),
    outDir: join(here, 'out'),
    run: (file, args) => {
      const result = spawnSync(file, args, {
        shell: false,
        stdio: 'inherit',
        windowsHide: true,
        timeout: 30 * 60_000,
      });
      return {
        status: result.status,
        ...(result.error === undefined ? {} : { error: result.error }),
      };
    },
    log: (line) => {
      console.log(line);
    },
  });
}
