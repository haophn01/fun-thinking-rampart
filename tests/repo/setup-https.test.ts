// The real Caddy from the app folder (RAMPART_PACKAGE_DIR, as the package job sets it) on the
// Caddyfile Setup renders (installer/setup/https.ts), in front of a stub app on loopback. It runs
// only on Windows with RAMPART_PACKAGE_DIR set, and never trusts Caddy's root anywhere: each
// client is given the root itself. Caddy keeps its storage in a temp folder and runs as a plain
// foreground process on 3296 (https) and 3297 (the stub app), outside every slice's port range;
// RAMPART_SETUP_HTTPS_PORT and RAMPART_SETUP_APP_PORT move them.
//
// Off CI the site also gets `bind 127.0.0.1`, so a local run never listens beyond loopback (on a
// developer's PC Windows would otherwise ask to let caddy.exe through the firewall). CI runs the
// rendered file exactly as Setup writes it.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createHash, X509Certificate } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { request } from 'node:https';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect as connectTls } from 'node:tls';
import { afterAll, describe, expect, it } from 'vitest';
import { HOSTED_WEB_CSP, PERMISSIONS_POLICY } from '../../apps/api/src/security/headers.ts';
import { caddyRootPath, renderCaddyfile } from '../../installer/setup/https.ts';

const root = join(import.meta.dirname, '..', '..');
const packageDir = process.env.RAMPART_PACKAGE_DIR ?? '';
const runs = packageDir !== '' && process.platform === 'win32';
const onCi = process.env.CI === 'true' && process.env.RUNNER_OS === 'Windows';

/** A port from the environment, or the file's own default. */
function port(key: string, fallback: number): number {
  const value = process.env[key];
  if (value === undefined || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    throw new Error(`${key} must be a port number`);
  }
  return parsed;
}
const HTTPS_PORT = port('RAMPART_SETUP_HTTPS_PORT', 3296);
const APP_PORT = port('RAMPART_SETUP_APP_PORT', 3297);
/** Caddy's default admin port, which `admin off` must leave closed. */
const ADMIN_PORT = 2019;

const cleanup: (() => void | Promise<void>)[] = [];
afterAll(async () => {
  // Every step runs, newest first (Caddy stops before its folder goes), even after one fails.
  const failed: unknown[] = [];
  for (const step of cleanup.reverse()) {
    try {
      await step();
    } catch (error) {
      failed.push(error);
    }
  }
  if (failed.length > 0) throw failed[0];
});

function until<T>(what: string, ms: number, probe: () => T | null | Promise<T | null>): Promise<T> {
  const deadline = Date.now() + ms;
  return (async () => {
    for (;;) {
      const value = await probe();
      if (value !== null) return value;
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
      await new Promise((done) => setTimeout(done, 200));
    }
  })();
}

function accepts(portNumber: number): Promise<boolean> {
  return new Promise((done) => {
    const socket = connect({ host: '127.0.0.1', port: portNumber });
    socket.setTimeout(2000);
    socket.once('connect', () => {
      socket.destroy();
      done(true);
    });
    socket.once('error', () => {
      done(false);
    });
    socket.once('timeout', () => {
      socket.destroy();
      done(false);
    });
  });
}

interface Answer {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  /** Every header line as sent, name then value, so a header sent twice shows twice. */
  rawHeaders: string[];
  body: string;
}

interface Get {
  /** The SNI name, and the name the certificate is checked against; none for an IP. */
  servername?: string;
  host: string;
  /** The only CA the client trusts; undefined trusts Node's default store. */
  ca?: string;
  /** Off only where an antivirus re-signs loopback TLS, and never on CI. */
  verify?: boolean;
}

function get(path: string, options: Get): Promise<Answer> {
  return new Promise((done, fail) => {
    const req = request(
      {
        host: '127.0.0.1',
        port: HTTPS_PORT,
        path,
        method: 'GET',
        headers: { host: options.host },
        ...(options.servername === undefined ? {} : { servername: options.servername }),
        ...(options.ca === undefined ? {} : { ca: options.ca }),
        rejectUnauthorized: options.verify ?? true,
        agent: false,
        timeout: 10_000,
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => (body += chunk));
        res.on('end', () => {
          done({
            status: res.statusCode ?? 0,
            headers: res.headers,
            rawHeaders: res.rawHeaders,
            body,
          });
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error('timed out')));
    req.on('error', fail);
    req.end();
  });
}

/** The leaf certificate Caddy sends for `servername`, read without trusting it. */
function peerCertificate(servername: string): Promise<X509Certificate> {
  return new Promise((done, fail) => {
    const socket = connectTls({
      host: '127.0.0.1',
      port: HTTPS_PORT,
      servername,
      rejectUnauthorized: false,
    });
    socket.once('secureConnect', () => {
      const peer = socket.getPeerX509Certificate();
      socket.destroy();
      if (peer === undefined) fail(new Error('no certificate'));
      else done(peer);
    });
    socket.once('error', fail);
  });
}

/** The TCP ports `pid` listens on, from netstat. */
function listeningPorts(pid: number): number[] {
  const netstat = join(process.env.SYSTEMROOT ?? 'C:\\Windows', 'System32', 'netstat.exe');
  const out = spawnSync(netstat, ['-a', '-n', '-o'], { encoding: 'utf8', shell: false }).stdout;
  const ports = new Set<number>();
  for (const line of out.split(/\r?\n/)) {
    const match = /^\s*TCP\s+\S+:(\d+)\s+(?:0\.0\.0\.0:0|\[::\]:0)\s+\S+\s+(\d+)\s*$/.exec(line);
    if (match !== null && Number(match[2]) === pid) ports.add(Number(match[1]));
  }
  return [...ports].sort((a, b) => a - b);
}

/** Every UDP listener netstat shows, as its port and the process that holds it. */
function udpListeners(): { port: number; pid: number }[] {
  const netstat = join(process.env.SYSTEMROOT ?? 'C:\\Windows', 'System32', 'netstat.exe');
  const out = spawnSync(netstat, ['-a', '-n', '-o', '-p', 'udp'], {
    encoding: 'utf8',
    shell: false,
  }).stdout;
  const udp = spawnSync(netstat, ['-a', '-n', '-o', '-p', 'udpv6'], {
    encoding: 'utf8',
    shell: false,
  }).stdout;
  const found: { port: number; pid: number }[] = [];
  for (const line of `${out}\n${udp}`.split(/\r?\n/)) {
    const match = /^\s*UDP\s+\S+:(\d+)\s+\*:\*\s+(\d+)\s*$/.exec(line);
    if (match !== null) found.push({ port: Number(match[1]), pid: Number(match[2]) });
  }
  return found;
}

/**
 * Stops `child` (the process this file started, by its own handle) and waits until it has
 * exited, so nothing it holds open is still held. One that doesn't exit in time is a failure.
 */
function stopChild(child: ChildProcess, ms = 15_000): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((done, fail) => {
    const timer = setTimeout(() => {
      fail(new Error(`process ${String(child.pid)} did not exit within ${String(ms)} ms`));
    }, ms);
    child.once('exit', () => {
      clearTimeout(timer);
      done();
    });
    child.kill();
  });
}

/**
 * Removes `folder` and everything in it, retrying for a few seconds while Windows still lets go
 * of a file a stopped process held. A folder that still can't be removed then is a failure.
 */
function removeTree(folder: string): void {
  rmSync(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}

describe.runIf(process.platform === 'win32')('the cleanup after a process', () => {
  it('a folder a stopped process held is removed', { timeout: 60_000 }, async () => {
    // A process whose working folder is inside the folder holds it open until it has exited, as
    // Caddy holds its logs and storage.
    const folder = mkdtempSync(join(tmpdir(), 'rampart-caddy-hold-'));
    const inside = join(folder, 'held');
    mkdirSync(inside);
    writeFileSync(join(inside, 'file'), 'kept open');
    const hold = "require('node:fs').writeFileSync('ready', ''); setInterval(() => {}, 1000);";
    const child = spawn(process.execPath, ['-e', hold], {
      cwd: inside,
      stdio: 'ignore',
      shell: false,
      windowsHide: true,
    });
    try {
      await until('the process to start', 10_000, () =>
        existsSync(join(inside, 'ready')) ? true : null,
      );
      await stopChild(child);
      expect(child.exitCode !== null || child.signalCode !== null).toBe(true);
      removeTree(folder);
      expect(existsSync(folder)).toBe(false);
    } finally {
      await stopChild(child);
      removeTree(folder);
    }
  });
});

/** The offline page as the repo ships it, which is what Setup installs in {app}\caddy\offline. */
const offlinePage = () =>
  readFileSync(join(root, 'installer', 'caddy', 'offline', 'index.html'), 'utf8');

/** A running Caddy in front of a stub app, as Setup's Caddyfile has it. */
interface Stack {
  /** Caddy's root, the only CA the checks trust. */
  rootPem: string;
  rootCert: X509Certificate;
  intermediate: X509Certificate;
  /** The leaf Caddy sends for localhost, read without trusting it. */
  leaf: X509Certificate;
  /** False only where an antivirus re-signs loopback TLS (never on CI). */
  verify: boolean;
  pid: number;
  /** Whether Caddy has exited. */
  exited: () => boolean;
  /** Stops the stub app, so Caddy can't reach it. */
  stopApp: () => Promise<void>;
  /** Stops Caddy and the app, and waits until both have let go of their ports. */
  stop: () => Promise<void>;
}

/**
 * Renders the Caddyfile Setup writes (with `bind 127.0.0.1` off CI), starts the stub app on
 * APP_PORT with `handler`, and starts the app folder's Caddy on it as RampartCaddy runs it. Every
 * part is stopped and removed in afterAll too, so a failed check leaves nothing running.
 */
async function startStack(handler: Parameters<typeof createServer>[1]): Promise<Stack> {
  const work = mkdtempSync(join(tmpdir(), 'rampart-caddy-'));
  cleanup.push(() => {
    removeTree(work);
  });
  const dataDir = join(work, 'data');
  mkdirSync(join(dataDir, 'config'), { recursive: true });
  mkdirSync(join(dataDir, 'logs', 'RampartCaddy'), { recursive: true });

  // The file Setup renders, for a client reaching Caddy by name (SNI) and by address (no SNI).
  let caddyfile = renderCaddyfile(
    readFileSync(join(root, 'installer', 'caddy', 'Caddyfile.template'), 'utf8'),
    {
      names: ['localhost', '127.0.0.1'],
      httpsPort: HTTPS_PORT,
      appPort: APP_PORT,
      dataDir,
      // The repo's installer folder is laid out as {app} is: caddy\offline\index.html.
      appDir: join(root, 'installer'),
      offlinePage: offlinePage(),
    },
  );
  if (!onCi) {
    caddyfile = caddyfile.replace(/^(https:\/\/\S.*\{)$/m, '$1\n\tbind 127.0.0.1');
    expect(caddyfile).toContain('\tbind 127.0.0.1');
  }
  const config = join(dataDir, 'config', 'Caddyfile');
  writeFileSync(config, caddyfile);

  const app: Server = createServer(handler);
  await new Promise<void>((done) => app.listen(APP_PORT, '127.0.0.1', done));
  let appOpen = true;
  const stopApp = () =>
    new Promise<void>((done) => {
      if (!appOpen) {
        done();
        return;
      }
      appOpen = false;
      app.close(() => {
        done();
      });
    });
  cleanup.push(stopApp);

  // Caddy as RampartCaddy runs it, with its XDG folders under the data folder.
  const caddyExe = join(packageDir, 'caddy', 'caddy.exe');
  expect(existsSync(caddyExe), caddyExe).toBe(true);
  const windows = process.env.SYSTEMROOT ?? 'C:\\Windows';
  let output = '';
  const caddy: ChildProcess = spawn(
    caddyExe,
    ['run', '--config', config, '--adapter', 'caddyfile'],
    {
      env: {
        SYSTEMROOT: windows,
        PATH: join(windows, 'System32'),
        XDG_DATA_HOME: join(dataDir, 'caddy'),
        XDG_CONFIG_HOME: join(dataDir, 'caddy'),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false,
      windowsHide: true,
    },
  );
  caddy.stdout?.on('data', (chunk: Buffer) => (output += chunk.toString()));
  caddy.stderr?.on('data', (chunk: Buffer) => (output += chunk.toString()));
  let exited = false;
  caddy.once('exit', () => (exited = true));
  cleanup.push(() => stopChild(caddy));
  const pid = caddy.pid ?? 0;
  expect(pid).toBeGreaterThan(0);

  // Its root appears in the data folder's storage, and the https port opens.
  const rootPath = caddyRootPath(dataDir);
  await until(`Caddy's root (${output})`, 30_000, () => (existsSync(rootPath) ? true : null));
  await until(`port ${String(HTTPS_PORT)} (${output})`, 30_000, async () =>
    (await accepts(HTTPS_PORT)) ? true : null,
  );
  const rootPem = readFileSync(rootPath, 'utf8');
  const rootCert = new X509Certificate(rootPem);
  const intermediate = new X509Certificate(
    readFileSync(join(rootPath, '..', 'intermediate.crt'), 'utf8'),
  );

  // On the dev machine an antivirus re-signs every loopback TLS connection Node makes
  // (pod-docs/known-issues/norton-loopback-tls.md); then no client trusting only Caddy's root
  // can connect, and only the answers are checked here. CI never skips these checks.
  const leaf = await until('a certificate', 30_000, async () => {
    try {
      return await peerCertificate('localhost');
    } catch {
      return null;
    }
  });
  const intercepted = !leaf.checkIssued(intermediate);
  if (intercepted && onCi) {
    throw new Error(`loopback TLS is re-signed by ${leaf.issuer}; CI must reach Caddy directly`);
  }
  if (intercepted) {
    console.warn(
      `loopback TLS is re-signed on this machine by ${leaf.issuer.replaceAll('\n', ', ')}; ` +
        'the root and name checks run on CI',
    );
  }
  return {
    rootPem,
    rootCert,
    intermediate,
    leaf,
    verify: !intercepted,
    pid,
    exited: () => exited,
    stopApp,
    stop: async () => {
      await stopChild(caddy);
      await stopApp();
    },
  };
}

/** The one value `answer` sent for the header `name`; sent twice or not at all fails the test. */
function once(answer: Answer, name: string): string {
  const values: string[] = [];
  for (let at = 0; at + 1 < answer.rawHeaders.length; at += 2) {
    if ((answer.rawHeaders[at] ?? '').toLowerCase() === name) {
      values.push(answer.rawHeaders[at + 1] ?? '');
    }
  }
  expect(values, name).toHaveLength(1);
  return values[0] ?? '';
}

/** The header names `answer` sent, lower case, each once. */
const headerNames = (answer: Answer) =>
  new Set(answer.rawHeaders.filter((_, at) => at % 2 === 0).map((name) => name.toLowerCase()));

/** What the stub app sends on a page, as installed Rampart does (security/headers.ts). */
const APP_HEADERS: Readonly<Record<string, string>> = {
  'content-security-policy': HOSTED_WEB_CSP,
  'strict-transport-security': 'max-age=31536000; includeSubDomains',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'permissions-policy': PERMISSIONS_POLICY,
};

describe.skipIf(!runs)('Caddy from the app folder', () => {
  it('Caddy serves the app over HTTPS from its own root', { timeout: 120_000 }, async () => {
    // The stub app answers with what reached it.
    const stack = await startStack((req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(
        JSON.stringify({
          path: req.url,
          host: req.headers.host,
          forwardedFor: req.headers['x-forwarded-for'],
        }),
      );
    });
    const { rootPem, rootCert, intermediate, leaf, verify, pid } = stack;
    expect(rootCert.ca).toBe(true);
    expect(intermediate.checkIssued(rootCert)).toBe(true);

    // By name, with SNI: a client trusting only Caddy's root reaches the app, with the name checked.
    const byName = await get('/api/health', {
      servername: 'localhost',
      host: `localhost:${String(HTTPS_PORT)}`,
      ca: rootPem,
      verify,
    });
    expect(byName.status).toBe(200);
    expect(JSON.parse(byName.body)).toEqual({
      path: '/api/health',
      host: `localhost:${String(HTTPS_PORT)}`,
      forwardedFor: '127.0.0.1',
    });
    // By address, with no SNI: the certificate names 127.0.0.1, and it is checked.
    const byAddress = await get('/api/health', {
      host: `127.0.0.1:${String(HTTPS_PORT)}`,
      ca: rootPem,
      verify,
    });
    expect(byAddress.status).toBe(200);
    expect((JSON.parse(byAddress.body) as { host: string }).host).toBe(
      `127.0.0.1:${String(HTTPS_PORT)}`,
    );
    if (verify) {
      // The leaf names localhost and 127.0.0.1, and comes from Caddy's own chain.
      expect(leaf.subjectAltName).toMatch(/DNS:localhost/);
      // A name Caddy doesn't serve fails the check, and so does a client without the root.
      await expect(
        get('/api/health', { servername: 'not-served.example', host: 'localhost', ca: rootPem }),
      ).rejects.toThrow();
      await expect(
        get('/api/health', { servername: 'localhost', host: 'localhost' }),
      ).rejects.toThrow(/self[- ]signed|unable to (get|verify)|issuer/i);
    }

    // Nothing answers on 80 or an admin port: Caddy listens on the https port alone.
    expect(listeningPorts(pid)).toEqual([HTTPS_PORT]);
    // And nothing on UDP: HTTP/3 is off, so Caddy opens no UDP listener, and none is on the https
    // port. Every Windows PC has some UDP listener, so an empty list means netstat wasn't read.
    const udp = udpListeners();
    expect(udp.length).toBeGreaterThan(0);
    expect(udp.filter((entry) => entry.pid === pid)).toEqual([]);
    expect(udp.filter((entry) => entry.port === HTTPS_PORT)).toEqual([]);
    expect(await accepts(ADMIN_PORT)).toBe(false);

    // With the app stopped, the offline page answers with the 502 kept.
    await stack.stopApp();
    const offline = await get('/', {
      servername: 'localhost',
      host: `localhost:${String(HTTPS_PORT)}`,
      ca: rootPem,
      verify,
    });
    expect(offline.status).toBe(502);
    expect(String(offline.headers['content-type'])).toMatch(/^text\/html/);
    expect(offline.headers['cache-control']).toBe('no-store');
    expect(offline.body).toContain("Rampart isn't answering");
    expect(offline.body).toBe(offlinePage());
    const offlineApi = await get('/api/health', {
      host: `127.0.0.1:${String(HTTPS_PORT)}`,
      ca: rootPem,
      verify,
    });
    expect(offlineApi.status).toBe(502);
    expect(offlineApi.body).toContain("Rampart isn't answering");
    expect(stack.exited()).toBe(false);
    await stack.stop();
  });

  it('every answer through Caddy carries the security headers', { timeout: 120_000 }, async () => {
    // The stub app sends a page with the headers installed Rampart sends.
    const stack = await startStack((_req, res) => {
      for (const [name, value] of Object.entries(APP_HEADERS)) res.setHeader(name, value);
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.end('<!doctype html><title>Rampart</title>');
    });
    const at = { servername: 'localhost', host: `localhost:${String(HTTPS_PORT)}` };
    const reach = (path: string) => get(path, { ...at, ca: stack.rootPem, verify: stack.verify });

    // A proxied page carries the app's headers exactly once each, as the app sent them: Caddy
    // adds no second CSP, no Server or Via header that names it, and no Alt-Svc offering HTTP/3.
    const page = await reach('/assessment');
    expect(page.status).toBe(200);
    for (const [name, value] of Object.entries(APP_HEADERS)) {
      expect(once(page, name), name).toBe(value);
    }
    for (const name of ['server', 'via', 'alt-svc']) {
      expect(headerNames(page).has(name), name).toBe(false);
    }
    expect(page.body).toBe('<!doctype html><title>Rampart</title>');

    // With the app stopped, Caddy's own page carries its own headers, once each, with a CSP
    // that lets in only the page's one style block, by the hash of what was served.
    await stack.stopApp();
    const style = [...offlinePage().matchAll(/<style>([\s\S]*?)<\/style>/g)].map((m) => m[1] ?? '');
    expect(style).toHaveLength(1);
    const hash = createHash('sha256')
      .update(style[0] ?? '', 'utf8')
      .digest('base64');
    for (const path of ['/', '/assessment?x=1', '/api/health']) {
      const offline = await reach(path);
      expect(offline.status, path).toBe(502);
      expect(offline.body, path).toBe(offlinePage());
      expect(once(offline, 'content-security-policy'), path).toBe(
        `default-src 'none'; style-src 'sha256-${hash}'; base-uri 'none'; ` +
          "form-action 'none'; frame-ancestors 'none'",
      );
      expect(once(offline, 'strict-transport-security'), path).toBe(
        'max-age=31536000; includeSubDomains',
      );
      expect(once(offline, 'x-content-type-options'), path).toBe('nosniff');
      expect(once(offline, 'x-frame-options'), path).toBe('DENY');
      expect(once(offline, 'referrer-policy'), path).toBe('no-referrer');
      expect(once(offline, 'permissions-policy'), path).toBe(PERMISSIONS_POLICY);
      expect(once(offline, 'cache-control'), path).toBe('no-store');
      for (const name of ['server', 'via', 'alt-svc']) {
        expect(headerNames(offline).has(name), `${path} ${name}`).toBe(false);
      }
    }
    expect(stack.exited()).toBe(false);
    await stack.stop();
  });
});
