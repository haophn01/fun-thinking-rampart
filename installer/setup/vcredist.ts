// `vcredist.ts ensure --installer <exe>` (sprint installer, contract "Setup's steps"): installs the
// Visual C++ v14 runtime that the bundled Postgres needs, only when it is missing or older than
// the pin. It reads HKLM\SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\x64 (`Installed`,
// `Version`) from the 64-bit registry; when the runtime is needed, it checks the installer's
// SHA-256 against the pin, then runs it with `/install /quiet /norestart`. Exit codes 0, 1638 (a
// newer one is installed) and 3010 (done, a restart is needed) are success; 3010 prints
// `restart-later` on stdout for Setup. installer/COMPONENTS.md records the pin and its terms.
import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import {
  consoleIo,
  invokedDirectly,
  isWindowsAbsolute,
  parseRegValues,
  requiredFlag,
  runStep,
  runTool,
  StepError,
  systemTool,
  toolDetails,
  type Io,
  type RunTool,
} from './run.ts';

/** components.json's `vcredist`, repeated here because Setup doesn't install components.json. */
export const VCREDIST_PIN = {
  version: '14.52.37029.0',
  sha256: '9c02c9ed120f671b900e6b9471d890e3b2414117a7e53f4ae2e855466fa2b7c9',
};

export const RUNTIME_KEY = 'HKLM\\SOFTWARE\\Microsoft\\VisualStudio\\14.0\\VC\\Runtimes\\x64';

/** The installer's exit codes that mean the runtime is in place. */
const DONE = 0;
const NEWER_INSTALLED = 1638;
const RESTART_NEEDED = 3010;

const PLAIN_FAILED =
  "Setup couldn't install a Microsoft program Rampart needs. Restart the computer, then run Setup again.";

/** `14.52.37029.0` or `v14.52.37029.00` as numbers, or null. */
export function parseVersion(text: string): number[] | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:\.(\d+))?$/.exec(text.trim());
  if (match === null) return null;
  return [match[1], match[2], match[3], match[4] ?? '0'].map(Number);
}

export function compareVersions(a: readonly number[], b: readonly number[]): number {
  for (let at = 0; at < Math.max(a.length, b.length); at += 1) {
    const diff = (a[at] ?? 0) - (b[at] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/** A REG_DWORD's `0x…` text as a number, or null. */
function dword(value: { type: string; data: string } | undefined): number | null {
  if (value?.type !== 'REG_DWORD' || !/^0x[0-9a-f]+$/i.test(value.data)) return null;
  return Number.parseInt(value.data.slice(2), 16);
}

/**
 * The installed runtime's version, or null when it isn't installed: the key is missing, or
 * `Installed` isn't 1. `Version` is read first, then Major, Minor, Bld and Rbld.
 */
export function installedRuntime(run: RunTool, env: NodeJS.ProcessEnv): number[] | null {
  const result = run(systemTool('reg.exe', env), ['query', RUNTIME_KEY, '/reg:64']);
  if (result.status !== 0) return null;
  const values = parseRegValues(result.stdout);
  if (dword(values.get('installed')) !== 1) return null;
  const version = values.get('version');
  const parsed = version?.type === 'REG_SZ' ? parseVersion(version.data) : null;
  if (parsed !== null) return parsed;
  const parts = ['major', 'minor', 'bld', 'rbld'].map((name) => dword(values.get(name)));
  return parts.every((part) => part !== null) ? parts : null;
}

async function sha256Of(path: string): Promise<string> {
  const hash = createHash('sha256');
  await pipeline(createReadStream(path), hash);
  return hash.digest('hex');
}

export interface VcredistDeps {
  io: Io;
  run: RunTool;
  env: NodeJS.ProcessEnv;
  /** VCREDIST_PIN unless a test gives its own. */
  pin?: { version: string; sha256: string };
}

export function runVcredist(argv: readonly string[], deps: VcredistDeps): Promise<number> {
  const pin = deps.pin ?? VCREDIST_PIN;
  return runStep(
    'vcredist',
    argv,
    {
      ensure: {
        flags: ['--installer', '--data-dir'],
        run: async (flags) => {
          const installer = requiredFlag(flags, '--installer');
          const wanted = parseVersion(pin.version);
          if (wanted === null) throw new Error(`the pinned version ${pin.version} isn't a version`);
          const installed = installedRuntime(deps.run, deps.env);
          if (installed !== null && compareVersions(installed, wanted) >= 0) {
            return [`the Visual C++ runtime ${installed.join('.')} is installed; nothing to do`];
          }
          if (!isWindowsAbsolute(installer) || !existsSync(installer)) {
            throw new StepError(PLAIN_FAILED, [`the runtime installer ${installer} isn't there`]);
          }
          const actual = await sha256Of(installer);
          if (actual !== pin.sha256) {
            throw new StepError(
              'A file Setup carries is damaged, so Setup changed nothing. Download Setup again.',
              [`${installer} has SHA-256 ${actual}, not the pinned ${pin.sha256}`],
            );
          }
          const result = deps.run(installer, ['/install', '/quiet', '/norestart']);
          const was = installed === null ? 'missing' : installed.join('.');
          if (result.error === undefined && result.status === RESTART_NEEDED) {
            return [
              `installed the Visual C++ runtime ${pin.version} (was ${was})`,
              'restart-later',
            ];
          }
          if (
            result.error === undefined &&
            (result.status === DONE || result.status === NEWER_INSTALLED)
          ) {
            return [`installed the Visual C++ runtime ${pin.version} (was ${was})`];
          }
          throw new StepError(PLAIN_FAILED, toolDetails(installer, result));
        },
      },
    },
    deps.io,
  );
}

if (invokedDirectly(import.meta.url)) {
  process.exitCode = await runVcredist(process.argv.slice(2), {
    io: consoleIo,
    run: runTool,
    env: process.env,
  });
}
