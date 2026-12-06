// Local HTTPS through the bundled Caddy (sprint installer, contract "HTTPS"):
//
//   https.ts caddyfile --app-dir <app> --data-dir <dir>
//     Renders <app>\caddy\Caddyfile.template to <dataDir>\config\Caddyfile for install.json's
//     server names and ports. Every name and path is validated before it reaches the file, so a
//     quote, brace or newline can't get in. The offline page's CSP is pinned to the hash of the
//     installed page's one style block, so a page with none, or more than one, stops it.
//   https.ts trust --data-dir <dir>
//     Waits up to 60 s for Caddy's root (<dataDir>\caddy\pki\authorities\local\root.crt), refuses
//     anything but a self-signed CA certificate, copies it to config\trust\root.crt, adds it to the
//     machine's Root store with System32's certutil, and records its sha1 and sha256. The same
//     root again runs no certutil; a changed root deletes the old one by its sha1 first.
//   https.ts untrust --data-dir <dir>
//     Deletes the recorded root from the Root store by its sha1 and forgets it, so a later trust
//     adds it again. With none recorded, it does nothing.
import { createHash, randomBytes, X509Certificate } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { isIPv4 } from 'node:net';
import { isAbsolute, join } from 'node:path';
import {
  installFilePath,
  isDnsName,
  isServerName,
  readInstallRecord,
  updateInstallFile,
  type InstallRecord,
} from './install-file.ts';
import {
  consoleIo,
  folderFlag,
  hasControl,
  invokedDirectly,
  runStep,
  runTool,
  sleep,
  StepError,
  systemTool,
  toolDetails,
  type Io,
  type RunTool,
} from './run.ts';

/** How long trust waits for Caddy to make its root. */
export const ROOT_WAIT_MS = 60_000;
const POLL_MS = 500;

/** certutil's CRYPT_E_NOT_FOUND (0x80092004), unsigned and signed: nothing to delete. */
const NOT_FOUND = new Set([0x80092004, 0x80092004 - 0x1_0000_0000]);

const PLAIN_SETUP =
  "Setup couldn't finish Rampart's secure connection. Restart the computer, then run Setup again.";

export interface CaddyfileInput {
  /** The names and addresses Caddy serves, from install.json. */
  names: readonly string[];
  httpsPort: number;
  appPort: number;
  dataDir: string;
  /** Rampart's program folder ({app}): its caddy\offline\ holds the page shown when it's down. */
  appDir: string;
  /** The text of that page, as installed: its CSP is pinned to its one style block. */
  offlinePage: string;
}

/**
 * A path as the Caddyfile holds it: absolute, with forward slashes, inside double quotes. A
 * quote, brace, backtick or control character is refused, so the path can't end its token.
 */
export function caddyPath(path: string): string {
  if (!isAbsolute(path) || hasControl(path) || /["{}`]/.test(path)) {
    throw new StepError(PLAIN_SETUP, [
      `the path ${JSON.stringify(path)} can't go in the Caddyfile`,
    ]);
  }
  return path.replaceAll('\\', '/');
}

function port(value: number, what: string): string {
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    throw new StepError(PLAIN_SETUP, [`${what} ${String(value)} isn't a port number`]);
  }
  return String(value);
}

/**
 * The CSP source for the page's one `<style>` block: `sha256-<base64>` of its text, as a browser
 * hashes it (the bytes between the tags, line endings included). A page with no style block, or
 * more than one, can't be pinned by one hash and is refused.
 */
export function offlineStyleHash(page: string): string {
  const opened = (page.match(/<style\b/gi) ?? []).length;
  const blocks = [...page.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi)];
  const style = blocks[0]?.[1];
  if (opened !== 1 || blocks.length !== 1 || style === undefined) {
    throw new StepError(PLAIN_SETUP, [
      `the offline page has ${String(opened)} style blocks; its CSP needs exactly one`,
    ]);
  }
  return `sha256-${createHash('sha256').update(style, 'utf8').digest('base64')}`;
}

/** Fills the template's @@NAME@@ markers with validated values; an unknown marker is an error. */
export function renderCaddyfile(template: string, input: CaddyfileInput): string {
  if (input.names.length === 0) {
    throw new StepError(PLAIN_SETUP, ['install.json has no server names']);
  }
  for (const name of input.names) {
    if (!(isIPv4(name) || isDnsName(name))) {
      throw new StepError(PLAIN_SETUP, [`the server name ${JSON.stringify(name)} isn't valid`]);
    }
  }
  const https = port(input.httpsPort, 'the https port');
  const values: Record<string, string> = {
    STORAGE_DIR: caddyPath(join(input.dataDir, 'caddy')),
    HTTPS_PORT: https,
    LOG_FILE: caddyPath(join(input.dataDir, 'logs', 'RampartCaddy', 'caddy.log')),
    SITE_ADDRESSES: input.names.map((name) => `https://${name}:${https}`).join(', '),
    APP_PORT: port(input.appPort, 'the app port'),
    OFFLINE_DIR: caddyPath(join(input.appDir, 'caddy', 'offline')),
    OFFLINE_STYLE_HASH: offlineStyleHash(input.offlinePage),
  };
  return template.replace(/@@([A-Z_]+)@@/g, (marker, name: string) => {
    const value = values[name];
    if (value === undefined) throw new Error(`the Caddyfile template has an unknown ${marker}`);
    return value;
  });
}

/** Writes `text` to `path` through a temp file beside it and a rename. */
async function writeAtomic(path: string, text: string): Promise<void> {
  const temp = `${path}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    await writeFile(temp, text, { encoding: 'utf8', flag: 'wx' });
    await rename(temp, path);
  } catch (error) {
    await rm(temp, { force: true });
    throw new StepError(PLAIN_SETUP, [`writing ${path}: ${(error as Error).message}`]);
  }
}

function requireRecord(dataDir: string): InstallRecord {
  const record = readInstallRecord(dataDir);
  if (record === null) {
    throw new StepError(PLAIN_SETUP, [`${installFilePath(dataDir)} is missing`]);
  }
  return record;
}

async function caddyfile(appDir: string, dataDir: string): Promise<string[]> {
  const record = requireRecord(dataDir);
  const ports = (record.ports ?? {}) as { https?: unknown; app?: unknown };
  const names = record.serverNames;
  if (
    !Array.isArray(names) ||
    !names.every((name): name is string => typeof name === 'string' && isServerName(name))
  ) {
    throw new StepError(PLAIN_SETUP, ['install.json holds no valid serverNames']);
  }
  if (typeof ports.https !== 'number' || typeof ports.app !== 'number') {
    throw new StepError(PLAIN_SETUP, ['install.json has no https and app ports']);
  }
  const templatePath = join(appDir, 'caddy', 'Caddyfile.template');
  const offline = join(appDir, 'caddy', 'offline', 'index.html');
  if (!existsSync(templatePath) || !existsSync(offline)) {
    throw new StepError(PLAIN_SETUP, [`${templatePath} or ${offline} is missing`]);
  }
  const text = renderCaddyfile(readFileSync(templatePath, 'utf8'), {
    names,
    httpsPort: ports.https,
    appPort: ports.app,
    dataDir,
    appDir,
    offlinePage: readFileSync(offline, 'utf8'),
  });
  await mkdir(join(dataDir, 'config'), { recursive: true });
  // Caddy's log folder: Caddy makes the file, not always the folder.
  await mkdir(join(dataDir, 'logs', 'RampartCaddy'), { recursive: true });
  const target = join(dataDir, 'config', 'Caddyfile');
  await writeAtomic(target, text);
  return [`Caddyfile: ${target} for ${names.join(', ')} on ${String(ports.https)}`];
}

/** Caddy's root, where its storage puts it. */
export function caddyRootPath(dataDir: string): string {
  return join(dataDir, 'caddy', 'pki', 'authorities', 'local', 'root.crt');
}

export interface Root {
  pem: string;
  sha1: string;
  sha256: string;
}

/**
 * The root in `path`, or null while it isn't there or can't be read yet (Caddy may be writing
 * it). A certificate that reads but isn't a self-signed CA is refused at once.
 */
function readRoot(path: string): Root | null {
  let x509: X509Certificate;
  try {
    x509 = new X509Certificate(readFileSync(path));
  } catch {
    return null;
  }
  if (!x509.ca || !x509.checkIssued(x509)) {
    throw new StepError(PLAIN_SETUP, [
      `${path} isn't a self-signed CA certificate (subject ${x509.subject.replaceAll('\n', ', ')})`,
    ]);
  }
  return {
    pem: x509.toString(),
    sha1: createHash('sha1').update(x509.raw).digest('hex'),
    sha256: createHash('sha256').update(x509.raw).digest('hex'),
  };
}

function recordedRoot(record: InstallRecord | null): { sha1: string; sha256: string } | null {
  const root = record?.root as { sha1?: unknown; sha256?: unknown } | undefined;
  if (
    typeof root?.sha1 === 'string' &&
    /^[0-9a-f]{40}$/.test(root.sha1) &&
    typeof root.sha256 === 'string' &&
    /^[0-9a-f]{64}$/.test(root.sha256)
  ) {
    return { sha1: root.sha1, sha256: root.sha256 };
  }
  return null;
}

/** install.json without its `root`, so a later trust adds the root again. */
function withoutRoot(record: InstallRecord): InstallRecord {
  const next = { ...record };
  delete next.root;
  return next;
}

export interface HttpsDeps {
  io: Io;
  run: RunTool;
  env: NodeJS.ProcessEnv;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}

/** Deletes a root from the machine's Root store by its sha1; one that isn't there is fine. */
function deleteRoot(deps: HttpsDeps, sha1: string): void {
  const certutil = systemTool('certutil.exe', deps.env);
  const result = deps.run(certutil, ['-delstore', 'Root', sha1]);
  if (result.error === undefined && (result.status === 0 || NOT_FOUND.has(result.status ?? 1))) {
    return;
  }
  throw new StepError(PLAIN_SETUP, [`removing the root ${sha1}`, ...toolDetails(certutil, result)]);
}

async function trust(dataDir: string, deps: HttpsDeps): Promise<string[]> {
  requireRecord(dataDir);
  const source = caddyRootPath(dataDir);
  const deadline = deps.now() + ROOT_WAIT_MS;
  let root = readRoot(source);
  while (root === null) {
    if (deps.now() >= deadline) {
      throw new StepError(PLAIN_SETUP, [`${source} didn't appear within 60 s`]);
    }
    await deps.sleep(POLL_MS);
    root = readRoot(source);
  }
  const trustDir = join(dataDir, 'config', 'trust');
  await mkdir(trustDir, { recursive: true });
  const copy = join(trustDir, 'root.crt');
  await writeAtomic(copy, root.pem);

  const recorded = recordedRoot(readInstallRecord(dataDir));
  if (recorded?.sha256 === root.sha256) return [`the root ${root.sha1} is trusted already`];
  if (recorded !== null) {
    deleteRoot(deps, recorded.sha1);
    await updateInstallFile(dataDir, withoutRoot);
  }
  const certutil = systemTool('certutil.exe', deps.env);
  const added = deps.run(certutil, ['-addstore', '-f', 'Root', copy]);
  if (added.error !== undefined || added.status !== 0) {
    throw new StepError(PLAIN_SETUP, ['adding the root', ...toolDetails(certutil, added)]);
  }
  const { sha1, sha256 } = root;
  await updateInstallFile(dataDir, (record) => ({ ...record, root: { sha1, sha256 } }));
  return [
    recorded === null
      ? `trusted the root ${sha1}`
      : `trusted the root ${sha1} in place of ${recorded.sha1}`,
  ];
}

async function untrust(dataDir: string, deps: HttpsDeps): Promise<string[]> {
  const recorded = recordedRoot(readInstallRecord(dataDir));
  if (recorded === null) return ['no root is recorded; nothing to remove'];
  deleteRoot(deps, recorded.sha1);
  await updateInstallFile(dataDir, withoutRoot);
  return [`removed the root ${recorded.sha1}`];
}

export function runHttps(argv: readonly string[], deps: HttpsDeps): Promise<number> {
  return runStep(
    'https',
    argv,
    {
      caddyfile: {
        flags: ['--app-dir', '--data-dir'],
        run: (flags) => caddyfile(folderFlag(flags, '--app-dir'), folderFlag(flags, '--data-dir')),
      },
      trust: {
        flags: ['--data-dir'],
        run: (flags) => trust(folderFlag(flags, '--data-dir'), deps),
      },
      untrust: {
        flags: ['--data-dir'],
        run: (flags) => untrust(folderFlag(flags, '--data-dir'), deps),
      },
    },
    deps.io,
  );
}

if (invokedDirectly(import.meta.url)) {
  process.exitCode = await runHttps(process.argv.slice(2), {
    io: consoleIo,
    run: runTool,
    env: process.env,
    now: () => Date.now(),
    sleep,
  });
}
