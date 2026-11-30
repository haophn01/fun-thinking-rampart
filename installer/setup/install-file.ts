// `install-file.ts write --data-dir <dir> --version <v>` (sprint installer, contract "The data
// folder" › install.json): writes Rampart's version and this computer's server names into
// <dataDir>\config\install.json on every Setup run, keeping `schema`, `dataDir` and every other
// key exactly. It refuses a file that names another data folder, or isn't JSON, and then writes
// nothing. Every write here is UTF-8 with no BOM, through a temp file and a rename. ports.ts and
// https.ts write their keys through updateInstallFile too, so they refuse the same files.
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { isIPv4 } from 'node:net';
import { hostname, networkInterfaces, type NetworkInterfaceInfo } from 'node:os';
import { join, resolve, sep } from 'node:path';
import {
  consoleIo,
  folderFlag,
  invokedDirectly,
  parseRegValues,
  requiredFlag,
  runStep,
  runTool,
  StepError,
  systemTool,
  type Io,
  type RunTool,
} from './run.ts';

/** The only schema this Setup reads or writes. */
export const INSTALL_SCHEMA = 1;

/** install.json: `schema` and `dataDir` always, any other key as Setup's steps wrote it. */
export interface InstallRecord {
  schema: typeof INSTALL_SCHEMA;
  dataDir: string;
  [key: string]: unknown;
}

/** What this computer is called and the addresses it has, as Windows reports them. */
export interface Machine {
  /** The computer name. */
  hostname: string;
  /** The primary DNS suffix when the PC is in a domain, else null. */
  domain: string | null;
  interfaces: NodeJS.Dict<NetworkInterfaceInfo[]>;
}

export function installFilePath(dataDir: string): string {
  return join(dataDir, 'config', 'install.json');
}

const UNREADABLE =
  "Rampart's settings file isn't readable, so Setup changed nothing. Ask your IT helper.";

/** The same folder: resolved, without a trailing separator, and on Windows in any case. */
export function sameFolder(a: string, b: string): boolean {
  const norm = (path: string) => {
    let out = resolve(path);
    while (out.length > 1 && out.endsWith(sep) && !/^[A-Za-z]:\\$/.test(out))
      out = out.slice(0, -1);
    return process.platform === 'win32' ? out.toLowerCase() : out;
  };
  return norm(a) === norm(b);
}

/**
 * install.json for `dataDir`, or null when there is none. Throws a StepError, in plain words,
 * for a file that isn't JSON, isn't schema 1 or names another data folder. A leading BOM, which
 * some Windows tools write, is read past as the app reads it.
 */
export function readInstallRecord(dataDir: string): InstallRecord | null {
  const path = installFilePath(dataDir);
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new StepError(UNREADABLE, [`${path} can't be read: ${(error as Error).message}`]);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch (error) {
    throw new StepError(UNREADABLE, [`${path} isn't JSON: ${(error as Error).message}`]);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new StepError(UNREADABLE, [`${path} isn't a JSON object`]);
  }
  const record = parsed as Record<string, unknown>;
  if (typeof record.schema === 'number' && record.schema > INSTALL_SCHEMA) {
    throw new StepError(
      'A newer version of Rampart set up this computer, so Setup changed nothing. Use the newer Setup.',
      [`${path} has schema ${String(record.schema)}; this Setup reads only schema 1`],
    );
  }
  if (record.schema !== INSTALL_SCHEMA) {
    throw new StepError(UNREADABLE, [`${path} has no schema 1`]);
  }
  if (typeof record.dataDir !== 'string' || record.dataDir === '') {
    throw new StepError(UNREADABLE, [`${path} has no dataDir`]);
  }
  if (!sameFolder(record.dataDir, dataDir)) {
    throw new StepError(
      "Rampart's settings name another data folder, so Setup changed nothing. Ask your IT helper.",
      [`${path} names ${record.dataDir}, not ${dataDir}`],
    );
  }
  return record as InstallRecord;
}

/**
 * Reads install.json (or starts one: schema 1 and `dataDir`), applies `change`, and writes the
 * result through a temp file and a rename. `schema` and `dataDir` can't change.
 */
export async function updateInstallFile(
  dataDir: string,
  change: (record: InstallRecord) => InstallRecord,
): Promise<InstallRecord> {
  const current = readInstallRecord(dataDir) ?? { schema: INSTALL_SCHEMA, dataDir };
  const next = change({ ...current });
  if (next.dataDir !== current.dataDir) {
    throw new Error('install.json keeps its dataDir');
  }
  const path = installFilePath(dataDir);
  await mkdir(join(dataDir, 'config'), { recursive: true });
  const temp = join(dataDir, 'config', `.install.json.${randomBytes(6).toString('hex')}.tmp`);
  try {
    await writeFile(temp, `${JSON.stringify(next, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' });
    await rename(temp, path);
  } catch (error) {
    await rm(temp, { force: true });
    throw new StepError("Setup couldn't save Rampart's settings. Run Setup again.", [
      `writing ${path}: ${(error as Error).message}`,
    ]);
  }
  return next;
}

/** One DNS label: letters, digits and hyphens, 1 to 63, no hyphen at either end. */
const LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;

/** A DNS name of plain ASCII labels, at most 253 characters. */
export function isDnsName(name: string): boolean {
  return name.length <= 253 && name.split('.').every((label) => LABEL.test(label));
}

/** An IPv4 address other computers can use: not loopback, 169.254 or 0.0.0.0. */
export function isServerAddress(address: string): boolean {
  return (
    isIPv4(address) &&
    !address.startsWith('127.') &&
    !address.startsWith('169.254.') &&
    address !== '0.0.0.0'
  );
}

/** A name install.json may hold: a DNS name or a server address. */
export function isServerName(name: string): boolean {
  return isIPv4(name) ? isServerAddress(name) : isDnsName(name);
}

/**
 * The names the shop's other computers reach Rampart by (contract "HTTPS" › Server names): the
 * computer name, `<name>.local`, the FQDN in a domain, then each up IPv4 address that isn't
 * loopback or 169.254. A name that isn't a DNS name is dropped; repeats are dropped.
 */
export function serverNames(machine: Machine): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  const add = (name: string) => {
    if (seen.has(name.toLowerCase())) return;
    seen.add(name.toLowerCase());
    names.push(name);
  };
  if (LABEL.test(machine.hostname)) {
    const lower = machine.hostname.toLowerCase();
    add(machine.hostname);
    add(`${lower}.local`);
    const domain = machine.domain?.toLowerCase() ?? '';
    if (domain !== '' && isDnsName(`${lower}.${domain}`)) add(`${lower}.${domain}`);
  }
  for (const list of Object.values(machine.interfaces)) {
    for (const info of list ?? []) {
      if (info.family === 'IPv4' && !info.internal && isServerAddress(info.address)) {
        add(info.address);
      }
    }
  }
  return names;
}

const TCPIP_KEY = 'HKLM\\SYSTEM\\CurrentControlSet\\Services\\Tcpip\\Parameters';

/** This computer: its name, its domain from the registry, and its up network interfaces. */
export function readMachine(run: RunTool, env: NodeJS.ProcessEnv = process.env): Machine {
  const result = run(systemTool('reg.exe', env), ['query', TCPIP_KEY, '/v', 'Domain', '/reg:64']);
  const domain =
    result.status === 0 ? (parseRegValues(result.stdout).get('domain')?.data ?? '') : '';
  return {
    hostname: hostname(),
    domain: domain === '' ? null : domain,
    interfaces: networkInterfaces(),
  };
}

/** Numbers and dots, as build-setup.ts takes them. */
const VERSION = /^[0-9]+(\.[0-9]+){0,3}$/;

export interface InstallFileDeps {
  io: Io;
  machine: () => Machine;
}

export function runInstallFile(argv: readonly string[], deps: InstallFileDeps): Promise<number> {
  return runStep(
    'install-file',
    argv,
    {
      write: {
        flags: ['--data-dir', '--version'],
        run: async (flags) => {
          const dataDir = folderFlag(flags, '--data-dir');
          const version = requiredFlag(flags, '--version');
          if (!VERSION.test(version)) {
            throw new StepError('Setup started this step the wrong way. Run Setup again.', [
              `--version must be numbers and dots, not ${version}`,
            ]);
          }
          // Read first, so a file that is refused is refused before anything else is asked.
          readInstallRecord(dataDir);
          const names = serverNames(deps.machine());
          if (names.length === 0) {
            throw new StepError(
              "Setup couldn't find a name for this computer that the shop's other computers can use. Ask your IT helper.",
              ['no computer name is a valid DNS name, and no IPv4 address is up'],
            );
          }
          await updateInstallFile(dataDir, (record) => ({
            ...record,
            version,
            serverNames: names,
          }));
          return [`install.json: version ${version}, names ${names.join(', ')}`];
        },
      },
    },
    deps.io,
  );
}

if (invokedDirectly(import.meta.url)) {
  process.exitCode = await runInstallFile(process.argv.slice(2), {
    io: consoleIo,
    machine: () => readMachine(runTool),
  });
}
