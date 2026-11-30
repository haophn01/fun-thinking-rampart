// `services.ts` (sprint installer, contract "Setup's steps" and "Services"): Setup's waits for
// Rampart's three Windows services.
//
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
import { request as httpRequest, type ClientRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIPv4 } from 'node:net';
import { getCACertificates } from 'node:tls';
import { isDnsName } from './install-file.ts';
import {
  consoleIo,
  invokedDirectly,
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
    } else {
      throw new StepError(STARTED_WRONG, ['the command must be wait-running or wait-health']);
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
