// `services.ts` (sprint installer, contract "Setup's steps" and "Services"): Rampart's three
// Windows services' files, and Setup's waits for them.
//
//   services.ts configure --data-dir <dir> --app-dir <app>
//     Renders <app>\services\templates\<id>.xml (installer/services/) to <app>\services\<id>.xml
//     for install.json's data folder and ports, after `ports pick` and before the services are
//     registered or started. Once a cluster exists, its Postgres port never changes: when
//     install.json names another port than the cluster's own postgresql.conf, install.json gets
//     the cluster's port back and the step fails, writing no service file. It prints the address
//     Setup shows the shop and the two health addresses Setup waits on:
//       address https://<first name>[:<https>]      (no port for 443)
//       health https://<first name>:<https>/api/health
//       app-health http://127.0.0.1:<app>/api/health
//   services.ts wait-running <name>
//     Waits up to 60 s for the service to be RUNNING: past WinSW's START_PENDING (about 20 s on
//     a first start), and past a stop that Windows restarts 10 s later. A service that isn't
//     installed fails at once.
//   services.ts wait-health <url>
//     Asks Rampart's health address (GET) every second for up to 60 s, until it answers 200.
//     Plain HTTP goes only to 127.0.0.1. HTTPS goes to a DNS name or an IPv4 address and trusts
//     the system store alone (tls.getCACertificates('system')), never Node's bundled list, so a
//     200 shows that this computer trusts Rampart's root.
//
// Exit 0 is done. Exit 1 prints `rampart-setup services.ts <command>: <plain words>` on stderr,
// then `Details: …` lines for the log. sc.exe runs from System32 by absolute path, with an
// argument array and no shell. Node 24 runs this file directly: `node:` imports only.
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { rename, rm, writeFile } from 'node:fs/promises';
import { request as httpRequest, type ClientRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIPv4 } from 'node:net';
import { win32 } from 'node:path';
import { getCACertificates } from 'node:tls';
import {
  installFilePath,
  isDnsName,
  isServerName,
  readInstallRecord,
  updateInstallFile,
} from './install-file.ts';
import {
  consoleIo,
  hasControl,
  invokedDirectly,
  isWindowsAbsolute,
  runTool,
  sleep,
  StepError,
  systemTool,
  toolDetails,
  type Io,
  type RunTool,
} from './run.ts';

export const FILE = 'services.ts';

/** Rampart's three services, in the order Setup starts them. */
export const SERVICE_IDS = ['RampartPostgres', 'Rampart', 'RampartCaddy'] as const;
export type ServiceId = (typeof SERVICE_IDS)[number];

/** How long each wait lasts. */
export const WAIT_MS = 60_000;
/** How long one health request may take before it counts as no answer. */
const REQUEST_MS = 10_000;

export interface ServicesDeps {
  io: Io;
  run: RunTool;
  env: NodeJS.ProcessEnv;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  /** One GET: resolves with the status code, rejects when no answer came. defaultGet if unset. */
  get?: (url: URL, ca: readonly string[] | null) => Promise<number>;
  /** The system store's CA certificates, as PEM; tls.getCACertificates('system') if unset. */
  systemCa?: () => readonly string[];
  /** How long a wait lasts; WAIT_MS unless a test gives its own. */
  limitMs?: number;
}

const AGAIN =
  'Restart the computer, then run Setup again. If it happens again, ask your IT helper.';

const PLAIN_PART: Record<ServiceId, string> = {
  RampartPostgres: 'The part of Rampart that keeps its data',
  Rampart: 'Rampart',
  RampartCaddy: 'The part of Rampart that other computers connect to',
};

const STARTED_WRONG = 'Setup started this step the wrong way. Run Setup again.';

const STATE_NAMES: Record<string, string> = {
  '1': 'STOPPED',
  '2': 'START_PENDING',
  '3': 'STOP_PENDING',
  '4': 'RUNNING',
  '5': 'CONTINUE_PENDING',
  '6': 'PAUSE_PENDING',
  '7': 'PAUSED',
};

/** sc.exe's exit code for a service that doesn't exist (ERROR_SERVICE_DOES_NOT_EXIST). */
const NO_SUCH_SERVICE = 1060;

function isServiceId(name: string): name is ServiceId {
  return (SERVICE_IDS as readonly string[]).includes(name);
}

function seconds(ms: number): string {
  return `${String(Math.round(ms / 1000))} s`;
}

// ---------- wait-running ----------

async function waitRunning(name: ServiceId, deps: ServicesDeps): Promise<string[]> {
  const sc = systemTool('sc.exe', deps.env);
  const limit = deps.limitMs ?? WAIT_MS;
  const start = deps.now();
  const plain = `${PLAIN_PART[name]} didn't start. ${AGAIN}`;
  for (;;) {
    const result = deps.run(sc, ['query', name]);
    if (result.status === NO_SUCH_SERVICE) {
      throw new StepError(`Rampart isn't fully installed. Run Setup again.`, [
        `${name} is not installed`,
      ]);
    }
    if (result.error !== undefined || result.status !== 0) {
      throw new StepError(plain, [`sc.exe couldn't read ${name}`, ...toolDetails(sc, result)]);
    }
    const state = /STATE\s*:\s*(\d+)/.exec(result.stdout)?.[1] ?? '';
    if (state === '4') return [`rampart-setup ${FILE} wait-running: ${name} is running`];
    if (deps.now() - start >= limit) {
      const stateName = STATE_NAMES[state] ?? `in state ${state === '' ? 'unknown' : state}`;
      throw new StepError(plain, [`${name} was ${stateName} after ${seconds(limit)}`]);
    }
    await deps.sleep(1_000);
  }
}

// ---------- wait-health ----------

/** The health address, or why it isn't one Setup asks. */
function healthUrl(text: string): URL | string {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return `${text} is not a URL`;
  }
  if (url.username !== '' || url.password !== '') return `${text} carries a user or password`;
  if (url.pathname !== '/api/health' || url.search !== '' || url.hash !== '') {
    return `${text} is not Rampart's /api/health`;
  }
  if (url.protocol === 'http:') {
    return url.hostname === '127.0.0.1' ? url : `${text}: plain HTTP goes to 127.0.0.1 only`;
  }
  if (url.protocol === 'https:') {
    return isIPv4(url.hostname) || isDnsName(url.hostname)
      ? url
      : `${text}: ${url.hostname} is not a DNS name or an IPv4 address`;
  }
  return `${text} is neither http nor https`;
}

/** One GET by Node's own client, with no proxy and no connection kept; its status code. */
export function defaultGet(url: URL, ca: readonly string[] | null): Promise<number> {
  return new Promise((done, fail) => {
    const options = { method: 'GET', timeout: REQUEST_MS, agent: false as const };
    let request: ClientRequest;
    if (url.protocol === 'https:') {
      if (ca === null) {
        fail(new Error('an https request needs its CA list'));
        return;
      }
      request = httpsRequest(url, { ...options, ca: [...ca], rejectUnauthorized: true });
    } else {
      request = httpRequest(url, options);
    }
    request.once('response', (response: IncomingMessage) => {
      response.resume();
      done(response.statusCode ?? 0);
    });
    request.once('timeout', () => {
      request.destroy(
        Object.assign(new Error(`no answer within ${seconds(REQUEST_MS)}`), { code: 'ETIMEDOUT' }),
      );
    });
    request.once('error', fail);
    request.end();
  });
}

function describeError(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const code = (error as NodeJS.ErrnoException).code;
  return code === undefined ? error.message : `${code} ${error.message}`;
}

async function waitHealth(text: string, deps: ServicesDeps): Promise<string[]> {
  const url = healthUrl(text);
  if (typeof url === 'string') throw new StepError(STARTED_WRONG, [url]);
  const ca =
    url.protocol === 'https:' ? (deps.systemCa ?? (() => getCACertificates('system')))() : null;
  const get = deps.get ?? defaultGet;
  const limit = deps.limitMs ?? WAIT_MS;
  const start = deps.now();
  for (;;) {
    let last: string;
    try {
      const status = await get(url, ca);
      if (status === 200) return [`rampart-setup ${FILE} wait-health: ${text} answered`];
      last = `answered ${String(status)}`;
    } catch (error) {
      last = `gave no answer (${describeError(error)})`;
    }
    if (deps.now() - start >= limit) {
      throw new StepError(`Rampart didn't answer. ${AGAIN}`, [
        `${text} ${last} after ${seconds(limit)}`,
      ]);
    }
    await deps.sleep(1_000);
  }
}

// ---------- configure ----------

/** The template Setup installs for `id`, and the service file WinSW reads beside its exe. */
export function templatePath(appDir: string, id: ServiceId): string {
  return win32.join(appDir, 'services', 'templates', `${id}.xml`);
}

export function serviceFilePath(appDir: string, id: ServiceId): string {
  return win32.join(appDir, 'services', `${id}.xml`);
}

/**
 * Why `dir` can't go into a service file, or null: a plain absolute folder on a drive, in its
 * resolved form, with no character WinSW expands (`%`) or XML reads (`&`, `<`, `>`, quotes).
 */
function folderProblem(flag: string, dir: string): string | null {
  if (!isWindowsAbsolute(dir) || win32.resolve(dir) !== dir || win32.parse(dir).root === dir) {
    return `${flag} must be an absolute folder on a drive, in its plain form, not ${dir}`;
  }
  if (hasControl(dir) || /[%&<>"']/.test(dir)) {
    return `${flag} ${dir} holds a character a service file can't carry (% & < > " ' or a control character)`;
  }
  return null;
}

const NOT_READY = "Setup couldn't find what it recorded about Rampart. Run Setup again.";
const PORT_TAKEN = `Another program on this computer is using what Rampart needs to keep its data, so Setup stopped. ${AGAIN}`;
const DATA_CHANGED =
  "Rampart's data settings were changed by hand, so Setup stopped. Ask your IT helper.";

interface Ports {
  https: number;
  app: number;
  postgres: number;
}

function portsOf(value: unknown, path: string): Ports {
  const ports: Partial<Ports> = {};
  const record = typeof value === 'object' && value !== null ? value : {};
  for (const kind of ['https', 'app', 'postgres'] as const) {
    const port = (record as Record<string, unknown>)[kind];
    if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) {
      throw new StepError(NOT_READY, [`${path} has no ports.${kind}`]);
    }
    ports[kind] = port;
  }
  return ports as Ports;
}

function firstServerName(value: unknown, path: string): string {
  if (!Array.isArray(value) || value.length === 0) {
    throw new StepError(NOT_READY, [`${path} has no serverNames`]);
  }
  for (const name of value) {
    if (typeof name !== 'string' || !isServerName(name)) {
      throw new StepError(NOT_READY, [`${path} names a server that isn't one: ${String(name)}`]);
    }
  }
  return value[0] as string;
}

/**
 * The port the cluster in `cluster` listens on: the last `port` setting in postgresql.conf,
 * then in postgresql.auto.conf, which wins as it does for Postgres. The `=` is optional and the
 * value may be quoted, as Postgres reads it. Null when neither file sets one.
 */
export function clusterPort(cluster: string): number | null {
  let port: number | null = null;
  for (const name of ['postgresql.conf', 'postgresql.auto.conf']) {
    const path = win32.join(cluster, name);
    if (!existsSync(path)) continue;
    for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
      const match = /^\s*port\s*(?:=\s*|\s)\s*'?(\d{1,5})'?\s*(?:#.*)?$/i.exec(line);
      if (match !== null) port = Number(match[1]);
    }
  }
  return port;
}

/**
 * Once a cluster exists its port is fixed in its own configuration, so install.json must name
 * that port. When `ports pick` moved it (the port wasn't free, which with Rampart's services
 * stopped means another program holds it), install.json gets the cluster's port back and Setup
 * stops, so Rampart is never pointed at a port its data store doesn't listen on.
 */
async function keepClusterPort(dataDir: string, ports: Ports): Promise<void> {
  const cluster = win32.join(dataDir, 'data');
  if (!existsSync(win32.join(cluster, 'PG_VERSION'))) return;
  const port = clusterPort(cluster);
  if (port === null || port < 1 || port > 65535) {
    throw new StepError(DATA_CHANGED, [`the cluster in ${cluster} names no port`]);
  }
  if (port === ports.postgres) return;
  await updateInstallFile(dataDir, (current) => {
    const recorded =
      typeof current.ports === 'object' && current.ports !== null ? current.ports : {};
    return { ...current, ports: { ...recorded, postgres: port } };
  });
  throw new StepError(PORT_TAKEN, [
    `install.json named ${String(ports.postgres)} for Postgres, but the cluster in ${cluster} listens on ${String(port)}; install.json names ${String(port)} again`,
    `ports.ts pick keeps a recorded port only while it is free, so another program held ${String(port)} while Rampart was stopped`,
  ]);
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** `template` with each `@@NAME@@` marker filled from `values`; an unknown marker is refused. */
function render(template: string, values: Readonly<Record<string, string>>, path: string): string {
  const filled = template.replace(/@@([A-Z_]+)@@/g, (marker, name: string) => {
    const value = values[name];
    if (value === undefined) {
      throw new StepError(STARTED_WRONG, [
        `${path} holds the marker ${marker}, which Setup doesn't fill`,
      ]);
    }
    return escapeXml(value);
  });
  if (filled.includes('@@')) {
    throw new StepError(STARTED_WRONG, [`${path} holds a marker Setup can't read`]);
  }
  return filled;
}

async function writeThrough(path: string, text: string): Promise<void> {
  const temp = `${path}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    await writeFile(temp, text, { encoding: 'utf8', flag: 'wx' });
    await rename(temp, path);
  } catch (error) {
    await rm(temp, { force: true });
    throw new StepError(`Setup couldn't save Rampart's settings. ${AGAIN}`, [
      `writing ${path}: ${describeError(error)}`,
    ]);
  }
}

function configureFlags(rest: readonly string[]): { dataDir: string; appDir: string } {
  const flags = new Map<string, string>();
  for (let at = 0; at < rest.length; at += 2) {
    const flag = rest[at] ?? '';
    const value = rest[at + 1];
    if (flag !== '--data-dir' && flag !== '--app-dir') {
      throw new StepError(STARTED_WRONG, [`configure takes no ${flag}`]);
    }
    if (value === undefined) throw new StepError(STARTED_WRONG, [`${flag} needs a value`]);
    if (flags.has(flag)) throw new StepError(STARTED_WRONG, [`${flag} is given twice`]);
    flags.set(flag, value);
  }
  const dataDir = flags.get('--data-dir');
  const appDir = flags.get('--app-dir');
  if (dataDir === undefined || appDir === undefined) {
    throw new StepError(STARTED_WRONG, ['configure needs --data-dir and --app-dir']);
  }
  for (const [flag, dir] of [
    ['--data-dir', dataDir],
    ['--app-dir', appDir],
  ] as const) {
    const problem = folderProblem(flag, dir);
    if (problem !== null) throw new StepError(STARTED_WRONG, [problem]);
  }
  return { dataDir, appDir };
}

async function configure(rest: readonly string[]): Promise<string[]> {
  const { dataDir, appDir } = configureFlags(rest);
  const record = readInstallRecord(dataDir);
  const path = installFilePath(dataDir);
  if (record === null) throw new StepError(NOT_READY, [`${path} is missing`]);
  const ports = portsOf(record.ports, path);
  const first = firstServerName(record.serverNames, path);
  await keepClusterPort(dataDir, ports);

  const values = {
    DATA_DIR: dataDir,
    APP_PORT: String(ports.app),
    POSTGRES_PORT: String(ports.postgres),
  };
  // Every file is rendered before any is written: a bad template leaves the old files as they were.
  const rendered = SERVICE_IDS.map((id) => {
    const template = templatePath(appDir, id);
    let text: string;
    try {
      text = readFileSync(template, 'utf8');
    } catch (error) {
      throw new StepError(STARTED_WRONG, [`${template} can't be read: ${describeError(error)}`]);
    }
    return { id, text: render(text, values, template) };
  });
  for (const { id, text } of rendered) await writeThrough(serviceFilePath(appDir, id), text);

  const address = `https://${first}${ports.https === 443 ? '' : `:${String(ports.https)}`}`;
  return [
    `rampart-setup ${FILE} configure: wrote Rampart's service files for ${dataDir}`,
    `address ${address}`,
    `health https://${first}:${String(ports.https)}/api/health`,
    `app-health http://127.0.0.1:${String(ports.app)}/api/health`,
  ];
}

// ---------- the command ----------

/** Runs one command line; the exit code. */
export async function runServices(argv: readonly string[], deps: ServicesDeps): Promise<number> {
  const [command = '', ...rest] = argv;
  try {
    let lines: string[];
    if (command === 'wait-running') {
      const [name] = rest;
      if (rest.length !== 1 || name === undefined || !isServiceId(name)) {
        throw new StepError(STARTED_WRONG, [`wait-running takes one of ${SERVICE_IDS.join(', ')}`]);
      }
      lines = await waitRunning(name, deps);
    } else if (command === 'wait-health') {
      const [text] = rest;
      if (rest.length !== 1 || text === undefined) {
        throw new StepError(STARTED_WRONG, ['wait-health takes one URL']);
      }
      lines = await waitHealth(text, deps);
    } else if (command === 'configure') {
      lines = await configure(rest);
    } else {
      throw new StepError(STARTED_WRONG, [
        'the command must be configure, wait-running or wait-health',
      ]);
    }
    for (const line of lines) deps.io.out(line);
    return 0;
  } catch (error) {
    const name = command === '' ? '-' : command;
    const plain =
      error instanceof StepError ? error.message : `Setup hit a problem it didn't expect. ${AGAIN}`;
    deps.io.err(`rampart-setup ${FILE} ${name}: ${plain}`);
    const details = error instanceof StepError ? error.details : [describeError(error)];
    for (const detail of details) deps.io.err(`Details: ${detail}`);
    return 1;
  }
}

if (invokedDirectly(import.meta.url)) {
  process.exitCode = await runServices(process.argv.slice(2), {
    io: consoleIo,
    run: runTool,
    env: process.env,
    now: () => Date.now(),
    sleep,
  });
}
