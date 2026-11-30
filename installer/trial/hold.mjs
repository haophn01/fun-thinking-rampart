// The trial service's program: a stand-in for Rampart's own services, which sprint installer
// brings. Setup installs it with the app folder and runs it under WinSW as the service
// RampartTrial, so the CI install tests can see what a real service would go through:
//
//  - it runs the folder's own node.exe, under the service's virtual account
//    (NT SERVICE\RampartTrial), with no stored password;
//  - it holds a file in the program folder open with an exclusive lock, so an upgrade that
//    replaced files before stopping the service would fail;
//  - it answers on 127.0.0.1 (`GET /`) with its version, the account it runs as and its pid;
//  - on `GET /installed-start` it runs the folder's server.js once in installed mode, as this
//    account, in a scratch data folder under --work, with a database nobody listens on. The start
//    gets past the data folder, the key (created and locked to this account) and the key check
//    before it stops at the database, and the answer is what it logged.
//
//   node hold.mjs --version <version> --hold <file> --app <folder> --work <folder> [--port <port>]
//
// Plain Node with `node:` imports only: the folder's node.exe runs it as it is.
import { execFileSync, spawn } from 'node:child_process';
import {
  closeSync,
  constants,
  existsSync,
  mkdirSync,
  openSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';

export const USAGE =
  'usage: node hold.mjs --version <version> --hold <file> --app <folder> --work <folder> [--port <port>]';
/** The trial's own port (N1's range, 3270-3279). */
export const DEFAULT_PORT = 3271;
/** Where the installed start's database is said to be: nothing listens there. */
const NO_DATABASE_PORT = 3279;
/** The port the installed start would listen on, were it ever to get that far. */
const INSTALLED_START_PORT = 3278;
const VERSION = /^[0-9]+(\.[0-9]+){0,3}$/;
/**
 * libuv's UV_FS_O_EXLOCK: on Windows the file is opened with no sharing, so no other handle can
 * read, write, rename or delete it while this one is open. Node doesn't name it in fs.constants.
 */
const UV_FS_O_EXLOCK = 0x10000000;

/** The arguments, or an Error naming what is wrong with them. */
export function parseArgs(args) {
  const values = new Map();
  for (let at = 0; at < args.length; at += 2) {
    const flag = args[at];
    const value = args[at + 1];
    if (!['--version', '--hold', '--app', '--work', '--port'].includes(flag ?? '')) {
      return new Error(`unknown argument ${String(flag)}`);
    }
    if (value === undefined || value === '') return new Error(`${String(flag)} needs a value`);
    if (values.has(flag)) return new Error(`${String(flag)} is given twice`);
    values.set(flag, value);
  }
  for (const flag of ['--version', '--hold', '--app', '--work']) {
    if (!values.has(flag)) return new Error(`${flag} is missing`);
  }
  const version = values.get('--version');
  if (!VERSION.test(version))
    return new Error('--version must be numbers and dots, like 1 or 2.0.1');
  const port = values.has('--port') ? Number(values.get('--port')) : DEFAULT_PORT;
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    return new Error('--port must be a port number');
  }
  return {
    version,
    hold: resolve(values.get('--hold')),
    app: resolve(values.get('--app')),
    work: resolve(values.get('--work')),
    port,
  };
}

/** `whoami /user /fo csv /nh` as `{ name, sid }`: the name may hold anything, so read from the end. */
export function parseWhoami(text) {
  const match = /^"(.*)","(S-1-\d+(?:-\d+)+)"\s*$/.exec(text.trim());
  if (match === null) throw new Error('whoami named no account');
  return { name: match[1], sid: match[2] };
}

function whoami() {
  const root = process.env.SystemRoot ?? 'C:\\Windows';
  const out = execFileSync(
    win32.join(root, 'System32', 'whoami.exe'),
    ['/user', '/fo', 'csv', '/nh'],
    {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 30_000,
    },
  );
  return parseWhoami(out);
}

/** The variables a Windows program needs from this service's environment, and nothing else. */
const PASSED_ON = new Set([
  'SYSTEMROOT',
  'WINDIR',
  'PATH',
  'PATHEXT',
  'TEMP',
  'TMP',
  'PROGRAMDATA',
  'ALLUSERSPROFILE',
  'COMPUTERNAME',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
]);

/**
 * Runs `<app>\app\api\dist\server.js` once in installed mode, as this account, and answers with
 * what it logged. It never reaches a database, so it always stops at the pool, after the key.
 */
function installedStart(options) {
  const dataDir = join(options.work, 'installed-start');
  rmSync(dataDir, { recursive: true, force: true });
  mkdirSync(join(dataDir, 'config'), { recursive: true });
  writeFileSync(
    join(dataDir, 'config', 'install.json'),
    `${JSON.stringify({ schema: 1, dataDir })}\n`,
  );
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => PASSED_ON.has(name.toUpperCase())),
  );
  Object.assign(env, {
    INSTALLED: 'true',
    RAMPART_DATA_DIR: dataDir,
    SERVE_WEB: 'true',
    API_PORT: String(INSTALLED_START_PORT),
    DATABASE_URL: `postgres://rampart_app@127.0.0.1:${String(NO_DATABASE_PORT)}/rampart`,
  });
  return new Promise((done) => {
    const child = spawn(process.execPath, [join(options.app, 'app', 'api', 'dist', 'server.js')], {
      cwd: dataDir,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk.toString('utf8')));
    child.stderr.on('data', (chunk) => (output += chunk.toString('utf8')));
    // A start that got past the database would listen: it is stopped, and the answer says so.
    const timer = setTimeout(() => child.kill(), 60_000);
    const finish = (exitCode, signal, error) => {
      clearTimeout(timer);
      const lines = output
        .split(/\r?\n/)
        .filter((line) => line.trim() !== '')
        .map((line) => {
          try {
            return JSON.parse(line);
          } catch {
            return { text: line };
          }
        });
      const keyFile = join(dataDir, 'key', 'rampart-secret.key');
      done({
        exitCode,
        signal,
        error: error === undefined ? null : String(error),
        dataDir,
        keyFile,
        keyExists: existsSync(keyFile),
        lines,
      });
    };
    child.once('error', (error) => finish(null, null, error));
    child.once('exit', (code, signal) => finish(code, signal));
  });
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options instanceof Error) {
    console.error(`hold: ${options.message}`);
    console.error(USAGE);
    process.exitCode = 1;
    return;
  }
  // Exclusive: no other handle, Setup's included, may open the file while this one is open.
  const held = openSync(options.hold, constants.O_RDONLY | UV_FS_O_EXLOCK);
  const account = whoami();
  let starting = null;
  const server = createServer((request, response) => {
    const reply = (status, body) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(`${JSON.stringify(body)}\n`);
    };
    if (request.method !== 'GET') return reply(405, { error: 'GET only' });
    if (request.url === '/') {
      return reply(200, {
        service: 'RampartTrial',
        version: options.version,
        account: account.name,
        sid: account.sid,
        pid: process.pid,
      });
    }
    if (request.url === '/installed-start') {
      // One at a time: they share the scratch data folder.
      starting ??= installedStart(options).finally(() => {
        starting = null;
      });
      starting.then(
        (result) => reply(200, result),
        (error) => reply(500, { error: String(error) }),
      );
      return undefined;
    }
    return reply(404, { error: 'not found' });
  });
  const stop = () => {
    server.close();
    closeSync(held);
    process.exit(0);
  };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGBREAK']) process.on(signal, stop);
  server.listen(options.port, '127.0.0.1', () => {
    const address = server.address();
    const port = typeof address === 'object' && address !== null ? address.port : options.port;
    console.log(
      `hold ${options.version}: listening on 127.0.0.1:${String(port)} as ${account.name}`,
    );
  });
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
