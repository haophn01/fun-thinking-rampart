// Setup.exe (installer/inno/Rampart.iss), its three services (installer/services/), Setup's
// services.ts step and build-setup.ts.
//
// Everything above "The install checks" runs everywhere (the service waits and files on Windows
// only). The install checks run Setup.exe for real: they register Windows services, add a
// firewall rule and trust a root, so they run only on a CI windows runner (CI=true,
// RUNNER_OS=Windows) with RAMPART_SETUP_DIR set to the folder build-setup.ts wrote the Setup.exe
// files into (pod-ci.yml's package job). With RAMPART_SETUP_DIR set anywhere else they fail
// before anything runs: nothing installs on a developer's machine.
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer as createHttpServer, type Server } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { getCACertificates } from 'node:tls';
import { afterEach, describe, expect, it } from 'vitest';
import { bannedWordsIn } from '../../apps/api/src/contract/ops.ts';
import { loopbackInterceptor, selfSignedCertificate } from '../../e2e/helpers/tls.ts';
import { MARKER, MARKER_TEXT } from '../../installer/assemble.ts';
import {
  BUILD_SETUP_USAGE,
  runBuildSetup,
  SETUP_STEPS,
  type BuildSetupOptions,
} from '../../installer/build-setup.ts';
import type { ToolResult } from '../../installer/setup/run.ts';
import { runServices, SERVICE_IDS, type ServicesDeps } from '../../installer/setup/services.ts';

const root = join(import.meta.dirname, '..', '..');
const servicesDir = join(root, 'installer', 'services');

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function tempDir(label: string): string {
  const dir = mkdtempSync(join(tmpdir(), `rampart-setup-${label}-`));
  cleanups.push(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

// ---------------------------------------------------------------------------------------------
// services.ts, with a stand-in for sc.exe and a clock that moves only when the step sleeps.

const SC = 'C:\\Windows\\System32\\sc.exe';
const STATE_NAMES: Record<number, string> = {
  1: 'STOPPED',
  2: 'START_PENDING',
  3: 'STOP_PENDING',
  4: 'RUNNING',
};

/** What `sc.exe query <name>` prints for a service in `state`. */
function scQuery(name: string, state: number): ToolResult {
  return {
    status: 0,
    stdout: [
      '',
      `SERVICE_NAME: ${name} `,
      '        TYPE               : 10  WIN32_OWN_PROCESS  ',
      `        STATE              : ${String(state)}  ${STATE_NAMES[state] ?? ''} `,
      '                                (STOPPABLE, NOT_PAUSABLE, ACCEPTS_SHUTDOWN)',
      '        WIN32_EXIT_CODE    : 0  (0x0)',
      '',
    ].join('\r\n'),
    stderr: '',
  };
}

const NO_SUCH_SERVICE: ToolResult = {
  status: 1060,
  stdout:
    '[SC] EnumQueryServicesStatus:OpenService FAILED 1060:\r\n\r\nThe specified service does not exist as an installed service.\r\n',
  stderr: '',
};

function harness(answer: (args: readonly string[], at: number) => ToolResult) {
  let now = 0;
  const ran: { file: string; args: string[] }[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const deps: ServicesDeps = {
    io: { out: (line) => out.push(line), err: (line) => err.push(line) },
    run: (file, args) => {
      ran.push({ file, args: [...args] });
      return answer(args, now);
    },
    env: { SystemRoot: 'C:\\Windows' },
    now: () => now,
    sleep: (ms) => {
      now += ms;
      return Promise.resolve();
    },
  };
  return { deps, ran, out, err, at: () => now };
}

const noTool = () => {
  throw new Error('no tool runs here');
};

/** The loopback app port and the HTTPS port these tests name (never listened on). */
const APP_PORT = 41081;
const HTTPS_PORT = 8443;
const loopbackHealth = `http://127.0.0.1:${String(APP_PORT)}/api/health`;

function refused(): Error {
  return Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
}

describe.skipIf(process.platform !== 'win32')('services.ts', () => {
  it('services are waited for past START_PENDING', { timeout: 120_000 }, async () => {
    // START_PENDING for 20 s (WinSW's first start on a runner), then RUNNING.
    const pending = harness((_args, at) => scQuery('RampartPostgres', at < 20_000 ? 2 : 4));
    expect(await runServices(['wait-running', 'RampartPostgres'], pending.deps)).toBe(0);
    expect(pending.at()).toBeGreaterThanOrEqual(20_000);
    expect(pending.at()).toBeLessThan(22_000);
    expect(pending.ran.length).toBeGreaterThan(1);
    for (const call of pending.ran) {
      expect(call).toEqual({ file: SC, args: ['query', 'RampartPostgres'] });
    }
    expect(pending.out).toEqual([
      'rampart-setup services.ts wait-running: RampartPostgres is running',
    ]);
    expect(pending.err).toEqual([]);

    // Stopped, then started again by Windows after its 10 s restart delay: still waited for.
    const restarted = harness((_args, at) => scQuery('Rampart', at < 15_000 ? 1 : 4));
    expect(await runServices(['wait-running', 'Rampart'], restarted.deps)).toBe(0);

    // Never running: 60 s, then plain words for the shop and the state for the log.
    const stuck = harness(() => scQuery('RampartCaddy', 2));
    expect(await runServices(['wait-running', 'RampartCaddy'], stuck.deps)).toBe(1);
    expect(stuck.at()).toBeGreaterThanOrEqual(60_000);
    expect(stuck.at()).toBeLessThan(62_000);
    const [plain = '', ...details] = stuck.err;
    expect(plain).toMatch(/^rampart-setup services\.ts wait-running: \S/);
    expect(bannedWordsIn(plain.replace(/^rampart-setup services\.ts wait-running: /, ''))).toEqual(
      [],
    );
    expect(details.join('\n')).toContain('Details: RampartCaddy was START_PENDING after 60 s');

    // Not there at all: nothing to wait for.
    const missing = harness(() => NO_SUCH_SERVICE);
    expect(await runServices(['wait-running', 'Rampart'], missing.deps)).toBe(1);
    expect(missing.at()).toBe(0);
    expect(missing.err.join('\n')).toContain('Rampart is not installed');

    // Only Rampart's own three, named once.
    for (const argv of [
      ['wait-running'],
      ['wait-running', 'Spooler'],
      ['wait-running', 'rampart postgres'],
      ['wait-running', 'Rampart', 'RampartCaddy'],
      ['wait-running', '--data-dir', 'C:\\x'],
      ['stop', 'Rampart'],
    ]) {
      const refusedRun = harness(noTool);
      expect(await runServices(argv, refusedRun.deps), argv.join(' ')).toBe(1);
      expect(refusedRun.ran, argv.join(' ')).toEqual([]);
      expect(refusedRun.err[0], argv.join(' ')).toMatch(/^rampart-setup services\.ts \S+: /);
    }
    expect([...SERVICE_IDS]).toEqual(['RampartPostgres', 'Rampart', 'RampartCaddy']);

    // wait-health: Rampart on loopback over plain HTTP, refused, then 503 while it waits for its
    // database, then 200. No CA list for plain HTTP.
    const asked: { url: string; ca: readonly string[] | null }[] = [];
    const loop = harness(noTool);
    loop.deps.systemCa = () => ['the system store'];
    loop.deps.get = (url, ca) => {
      asked.push({ url: url.href, ca });
      if (loop.at() < 10_000) return Promise.reject(refused());
      return Promise.resolve(loop.at() < 30_000 ? 503 : 200);
    };
    expect(await runServices(['wait-health', loopbackHealth], loop.deps)).toBe(0);
    expect(loop.at()).toBeGreaterThanOrEqual(30_000);
    expect(loop.at()).toBeLessThan(32_000);
    expect(new Set(asked.map(({ url }) => url))).toEqual(new Set([loopbackHealth]));
    expect(new Set(asked.map(({ ca }) => ca))).toEqual(new Set([null]));
    expect(loop.out).toEqual([`rampart-setup services.ts wait-health: ${loopbackHealth} answered`]);

    // Over HTTPS, the system store is the only trust: the CA list is exactly that store's.
    const store = ['the system store'];
    const secure = harness(noTool);
    secure.deps.systemCa = () => store;
    const cas: (readonly string[] | null)[] = [];
    secure.deps.get = (_url, ca) => {
      cas.push(ca);
      return Promise.resolve(200);
    };
    const shopHealth = `https://SHOP-PC:${String(HTTPS_PORT)}/api/health`;
    expect(await runServices(['wait-health', shopHealth], secure.deps)).toBe(0);
    expect(cas).toEqual([store]);
    expect(cas[0]).toBe(store);

    // Never 200: 60 s, then plain words and the last answer for the log.
    const down = harness(noTool);
    down.deps.get = () => Promise.resolve(502);
    expect(await runServices(['wait-health', shopHealth], down.deps)).toBe(1);
    expect(down.at()).toBeGreaterThanOrEqual(60_000);
    expect(down.at()).toBeLessThan(62_000);
    const [downPlain = '', ...downDetails] = down.err;
    expect(
      bannedWordsIn(downPlain.replace(/^rampart-setup services\.ts wait-health: /, '')),
    ).toEqual([]);
    expect(downDetails.join('\n')).toContain(`${shopHealth} answered 502 after 60 s`);

    // Only Rampart's health address: plain HTTP to 127.0.0.1 alone, HTTPS to a server name, and
    // nothing else is ever asked.
    for (const url of [
      'http://SHOP-PC/api/health',
      'http://localhost:41081/api/health',
      'https://user:secret@SHOP-PC/api/health',
      'https://SHOP-PC/api/other',
      'https://SHOP-PC/api/health?x=1',
      'https://shop_pc/api/health',
      'ftp://127.0.0.1/api/health',
      'not a url',
    ]) {
      const odd = harness(noTool);
      let gets = 0;
      odd.deps.get = () => {
        gets += 1;
        return Promise.resolve(200);
      };
      expect(await runServices(['wait-health', url], odd.deps), url).toBe(1);
      expect(gets, url).toBe(0);
    }
  });

  it(
    'wait-health asks for real and trusts nothing but the system store',
    {
      timeout: 120_000,
    },
    async () => {
      const listen = (server: Server) =>
        new Promise<number>((done) => {
          server.listen(0, '127.0.0.1', () => {
            const address = server.address();
            done(typeof address === 'object' && address !== null ? address.port : 0);
          });
        });
      const closeLater = (server: Server) => {
        cleanups.push(
          () =>
            new Promise<void>((done) => {
              server.closeAllConnections();
              server.close(() => {
                done();
              });
            }),
        );
      };
      const realDeps = (): ServicesDeps & { lines: string[] } => {
        const lines: string[] = [];
        return {
          lines,
          io: { out: (line) => lines.push(line), err: (line) => lines.push(line) },
          run: noTool,
          env: process.env,
          now: () => Date.now(),
          sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
          limitMs: 3_000,
        };
      };

      // Plain HTTP on loopback, through the real request.
      const plain = createHttpServer((request, response) => {
        response.writeHead(request.url === '/api/health' ? 200 : 404).end('{}');
      });
      closeLater(plain);
      const plainPort = await listen(plain);
      const plainDeps = realDeps();
      const plainUrl = `http://127.0.0.1:${String(plainPort)}/api/health`;
      expect(
        await runServices(['wait-health', plainUrl], plainDeps),
        plainDeps.lines.join('\n'),
      ).toBe(0);
      expect(plainDeps.lines).toEqual([
        `rampart-setup services.ts wait-health: ${plainUrl} answered`,
      ]);
      // Nothing listening: the wait ends at its limit, naming what went wrong.
      await new Promise<void>((done) => {
        plain.closeAllConnections();
        plain.close(() => {
          done();
        });
      });
      const goneDeps = realDeps();
      const started = Date.now();
      expect(await runServices(['wait-health', plainUrl], goneDeps)).toBe(1);
      expect(Date.now() - started).toBeGreaterThanOrEqual(3_000);
      expect(goneDeps.lines.join('\n')).toContain('ECONNREFUSED');

      // HTTPS from a root no store holds: refused for the certificate, never answered.
      const { cert, key } = selfSignedCertificate();
      const secure = createHttpsServer({ cert, key }, (_request, response) => {
        response.writeHead(200).end('{}');
      });
      closeLater(secure);
      const securePort = await listen(secure);
      const interceptor = await loopbackInterceptor({ port: securePort }, cert);
      if (interceptor !== null && process.env.CI !== 'true') {
        // Antivirus re-signs every loopback connection here with a root the system store holds.
        console.warn(`skipping the untrusted-root check: ${interceptor} re-signs loopback TLS`);
        return;
      }
      const secureDeps = realDeps();
      const secureUrl = `https://127.0.0.1:${String(securePort)}/api/health`;
      expect(await runServices(['wait-health', secureUrl], secureDeps)).toBe(1);
      expect(secureDeps.lines.join('\n')).toMatch(
        /SELF_SIGNED|self.signed|UNABLE_TO_VERIFY|issuer/i,
      );
      // The same server answers a client that trusts its root: the refusal was the trust alone.
      const trusted = realDeps();
      trusted.systemCa = () => [cert];
      expect(await runServices(['wait-health', secureUrl], trusted), trusted.lines.join('\n')).toBe(
        0,
      );
      // And the store it trusts by default is the system's own, not Node's bundled list.
      expect(getCACertificates('system').length).toBeGreaterThan(0);
    },
  );
});

// ---------------------------------------------------------------------------------------------
// The three service files (installer/services/), as services.ts configure renders them.

interface ServiceFile {
  text: string;
  /** Every `<name>text</name>` element, at any depth, by name. */
  leaves: Map<string, string[]>;
  envNames: string[];
  env: Map<string, string>;
  /** Each `<onfailure>` as `<action> <delay>`. */
  onfailure: string[];
  logMode: string | null;
}

function unescapeXml(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function parseService(xml: string): ServiceFile {
  const text = xml.replace(/<!--[^]*?-->/g, '');
  const leaves = new Map<string, string[]>();
  for (const match of text.matchAll(/<(\w+)>([^<]*)<\/\1>/g)) {
    const name = match[1] ?? '';
    leaves.set(name, [...(leaves.get(name) ?? []), unescapeXml((match[2] ?? '').trim())]);
  }
  const envNames: string[] = [];
  const env = new Map<string, string>();
  for (const match of text.matchAll(/<env\s+name="([^"]*)"\s+value="([^"]*)"\s*\/>/g)) {
    envNames.push(match[1] ?? '');
    env.set(match[1] ?? '', unescapeXml(match[2] ?? ''));
  }
  const onfailure = [...text.matchAll(/<onfailure\s+action="(\w+)"\s+delay="([^"]*)"\s*\/>/g)].map(
    (match) => `${match[1] ?? ''} ${match[2] ?? ''}`,
  );
  const logMode = /<log\s+mode="([^"]*)"\s*>/.exec(text)?.[1] ?? null;
  return { text, leaves, envNames, env, onfailure, logMode };
}

function one(file: ServiceFile, name: string): string {
  const values = file.leaves.get(name) ?? [];
  expect(values, `<${name}>`).toHaveLength(1);
  return values[0] ?? '';
}

interface Fixture {
  appDir: string;
  dataDir: string;
  installFile: string;
}

const SHOP = {
  ports: { https: HTTPS_PORT, app: APP_PORT, postgres: 41182 },
  serverNames: ['SHOP-PC', 'shop-pc.local', '192.168.1.20'],
};

/** A program folder with the three templates, and a data folder whose install.json is `record`. */
function configureFixture(record: Record<string, unknown>): Fixture {
  const appDir = tempDir('app');
  mkdirSync(join(appDir, 'services', 'templates'), { recursive: true });
  for (const id of SERVICE_IDS) {
    cpSync(join(servicesDir, `${id}.xml`), join(appDir, 'services', 'templates', `${id}.xml`));
  }
  const dataDir = tempDir('data');
  mkdirSync(join(dataDir, 'config'));
  const installFile = join(dataDir, 'config', 'install.json');
  writeInstallFile(installFile, { schema: 1, dataDir, ...record });
  return { appDir, dataDir, installFile };
}

function writeInstallFile(path: string, record: Record<string, unknown>): void {
  writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`);
}

async function configure(fixture: Fixture, dataDir = fixture.dataDir, appDir = fixture.appDir) {
  const run = harness(noTool);
  const code = await runServices(
    ['configure', '--data-dir', dataDir, '--app-dir', appDir],
    run.deps,
  );
  return { code, out: run.out, err: run.err };
}

function serviceFile(fixture: Fixture, id: string): string {
  return join(fixture.appDir, 'services', `${id}.xml`);
}

/** A cluster folder as database.ts init leaves it: PG_VERSION, and its port at the end. */
function makeCluster(dataDir: string, conf: string): string {
  const cluster = join(dataDir, 'data');
  mkdirSync(cluster);
  writeFileSync(join(cluster, 'PG_VERSION'), '17\n');
  writeFileSync(join(cluster, 'postgresql.conf'), conf);
  return cluster;
}

function initConf(port: number): string {
  return [
    '#port = 5432\t\t\t\t# (change requires restart)',
    'max_connections = 100',
    '',
    "# Rampart Setup: only this computer, on Rampart's own port.",
    "listen_addresses = '127.0.0.1'",
    `port = ${String(port)}`,
    '',
  ].join('\r\n');
}

const configurePlain = (line: string) =>
  line.replace(/^rampart-setup services\.ts configure: /, '');

describe.skipIf(process.platform !== 'win32')('the service files', () => {
  it('each service runs as its own account with its own folders', async () => {
    const shop = configureFixture(SHOP);
    const result = await configure(shop);
    expect(result.code, result.err.join('\n')).toBe(0);
    expect(result.out).toEqual([
      `rampart-setup services.ts configure: wrote Rampart's service files for ${shop.dataDir}`,
      `address https://SHOP-PC:${String(HTTPS_PORT)}`,
      `health https://SHOP-PC:${String(HTTPS_PORT)}/api/health`,
      `app-health ${loopbackHealth}`,
    ]);
    const at = (...parts: string[]) => win32.join(shop.dataDir, ...parts);
    const files = new Map<string, ServiceFile>(
      SERVICE_IDS.map((id) => [id, parseService(readFileSync(serviceFile(shop, id), 'utf8'))]),
    );
    const file = (id: string): ServiceFile => {
      const found = files.get(id);
      expect(found, id).toBeDefined();
      return found as ServiceFile;
    };
    for (const id of SERVICE_IDS) {
      const service = file(id);
      expect(one(service, 'id')).toBe(id);
      // Its own virtual account, NT SERVICE\<id>, with no password stored anywhere.
      expect(one(service, 'domain')).toBe('NT SERVICE');
      expect(one(service, 'user')).toBe(id);
      expect(service.text).not.toMatch(/<password|<allowservicelogon|<prestart|<poststart/i);
      expect(one(service, 'startmode')).toBe('Automatic');
      expect(service.leaves.has('delayedAutoStart')).toBe(false);
      // Its own temp folder (Node and icacls /save need one it can write) and its own logs,
      // rolled by size with 3 files kept.
      expect(service.env.get('TEMP'), id).toBe(at('temp', id));
      expect(service.env.get('TMP'), id).toBe(at('temp', id));
      expect(one(service, 'logpath')).toBe(at('logs', id));
      expect(service.logMode).toBe('roll-by-size');
      expect(one(service, 'keepFiles')).toBe('3');
      expect(Number(one(service, 'sizeThreshold'))).toBeGreaterThan(0);
      // Windows starts it again 10 s after a failure, every time, the count reset after an hour.
      expect(service.onfailure).toEqual(['restart 10 sec']);
      expect(one(service, 'resetfailure')).toBe('1 hour');
      // Every marker filled, and only the program folder's own programs.
      expect(service.text).not.toContain('@@');
      expect(one(service, 'executable')).toMatch(/^%BASE%\\\.\.\\/);
    }

    // Rampart: the folder's node.exe on the built server, after its database, in installed mode
    // with no password and no key in its settings (the password is the locked file's).
    const rampart = file('Rampart');
    expect(one(rampart, 'executable')).toBe('%BASE%\\..\\node\\node.exe');
    expect(one(rampart, 'arguments')).toBe('"%BASE%\\..\\app\\api\\dist\\server.js"');
    expect(rampart.leaves.get('depend')).toEqual(['RampartPostgres']);
    expect([...rampart.envNames].sort()).toEqual([
      'API_PORT',
      'DATABASE_URL',
      'INSTALLED',
      'LOG_LEVEL',
      'RAMPART_DATA_DIR',
      'SERVE_WEB',
      'TEMP',
      'TMP',
    ]);
    expect(Object.fromEntries(rampart.env)).toMatchObject({
      INSTALLED: 'true',
      RAMPART_DATA_DIR: shop.dataDir,
      SERVE_WEB: 'true',
      API_PORT: String(APP_PORT),
      LOG_LEVEL: 'info',
      DATABASE_URL: 'postgres://rampart_app@127.0.0.1:41182/rampart',
    });
    expect(new URL(rampart.env.get('DATABASE_URL') ?? '').password).toBe('');
    expect(rampart.text).not.toMatch(/RAMPART_SECRET_KEY|PGPASSWORD|password/i);

    // RampartPostgres: postgres.exe on the cluster, stopped by pg_ctl's fast shutdown within 60 s.
    // WinSW adds <arguments> to the stop command, so the start has <startarguments> instead.
    const postgres = file('RampartPostgres');
    const cluster = at('data');
    expect(one(postgres, 'executable')).toBe('%BASE%\\..\\pgsql\\bin\\postgres.exe');
    expect(one(postgres, 'startarguments')).toBe(`-D "${cluster}"`);
    expect(postgres.leaves.has('arguments')).toBe(false);
    expect(one(postgres, 'stopexecutable')).toBe('%BASE%\\..\\pgsql\\bin\\pg_ctl.exe');
    expect(one(postgres, 'stoparguments')).toBe(`stop -D "${cluster}" -m fast -w -t 60`);
    expect(one(postgres, 'stoptimeout')).toBe('60 sec');
    expect(postgres.leaves.has('depend')).toBe(false);
    expect([...postgres.envNames].sort()).toEqual(['TEMP', 'TMP']);

    // RampartCaddy: caddy.exe on the rendered Caddyfile, its own data and config under caddy\.
    const caddy = file('RampartCaddy');
    expect(one(caddy, 'executable')).toBe('%BASE%\\..\\caddy\\caddy.exe');
    expect(one(caddy, 'arguments')).toBe(
      `run --config "${at('config', 'Caddyfile')}" --adapter caddyfile`,
    );
    expect(caddy.leaves.has('depend')).toBe(false);
    expect([...caddy.envNames].sort()).toEqual(['TEMP', 'TMP', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME']);
    expect(caddy.env.get('XDG_DATA_HOME')).toBe(at('caddy', 'data'));
    expect(caddy.env.get('XDG_CONFIG_HOME')).toBe(at('caddy', 'config'));

    // The templates name no folder and no port: Setup fills them in on every run.
    for (const id of SERVICE_IDS) {
      const template = readFileSync(join(servicesDir, `${id}.xml`), 'utf8');
      expect(template, id).toContain('@@DATA_DIR@@');
      expect(template, id).not.toMatch(/[A-Za-z]:\\|\b4\d{4}\b/);
    }

    // Port 443 is left out of the address the shop sees, never out of the health address.
    const usual = configureFixture({ ...SHOP, ports: { ...SHOP.ports, https: 443 } });
    const usualResult = await configure(usual);
    expect(usualResult.out.slice(1, 3)).toEqual([
      'address https://SHOP-PC',
      'health https://SHOP-PC:443/api/health',
    ]);
  });

  it('a Repair never moves the Postgres port of an existing cluster', async () => {
    // The cluster was made on 41180; a later ports pick found 41180 busy and moved install.json.
    const moved = configureFixture({ ...SHOP, ports: { ...SHOP.ports, postgres: 41181 } });
    const cluster = makeCluster(moved.dataDir, initConf(41180));
    const result = await configure(moved);
    expect(result.code).toBe(1);
    const [plain = '', ...details] = result.err;
    expect(plain).toMatch(/^rampart-setup services\.ts configure: \S/);
    expect(bannedWordsIn(configurePlain(plain))).toEqual([]);
    expect(details.join('\n')).toMatch(/41181[^]*41180/);
    // install.json names the cluster's own port again, everything else as it was, and no service
    // file was written with the moved port.
    expect(JSON.parse(readFileSync(moved.installFile, 'utf8'))).toEqual({
      schema: 1,
      dataDir: moved.dataDir,
      ...SHOP,
      ports: { ...SHOP.ports, postgres: 41180 },
    });
    for (const id of SERVICE_IDS) expect(existsSync(serviceFile(moved, id)), id).toBe(false);
    // So the next run, on the cluster's port, goes on, and Rampart is pointed at that port.
    const again = await configure(moved);
    expect(again.code, again.err.join('\n')).toBe(0);
    const url = parseService(readFileSync(serviceFile(moved, 'Rampart'), 'utf8')).env.get(
      'DATABASE_URL',
    );
    expect(url).toBe('postgres://rampart_app@127.0.0.1:41180/rampart');

    // postgresql.auto.conf wins over postgresql.conf, as it does for Postgres, and a quoted
    // value, or one without `=`, is read the same way.
    writeFileSync(
      join(cluster, 'postgresql.auto.conf'),
      "# Do not edit this file manually!\nport '41185' # set by hand\n",
    );
    expect((await configure(moved)).code).toBe(1);
    const recorded = JSON.parse(readFileSync(moved.installFile, 'utf8')) as typeof SHOP;
    expect(recorded.ports.postgres).toBe(41185);

    // A cluster that names no port: nothing is guessed, and install.json is left as it is.
    const unknown = configureFixture(SHOP);
    makeCluster(unknown.dataDir, '#port = 5432\r\nmax_connections = 100\r\n');
    const before = readFileSync(unknown.installFile);
    const unknownResult = await configure(unknown);
    expect(unknownResult.code).toBe(1);
    expect(unknownResult.err.join('\n')).toContain('names no port');
    expect(readFileSync(unknown.installFile)).toEqual(before);
    for (const id of SERVICE_IDS) expect(existsSync(serviceFile(unknown, id)), id).toBe(false);
  });

  it('configure writes only plain values into the service files', async () => {
    const record = (fixture: Fixture, change: Record<string, unknown>) => {
      writeInstallFile(fixture.installFile, {
        schema: 1,
        dataDir: fixture.dataDir,
        ...SHOP,
        ...change,
      });
    };
    const templates = (fixture: Fixture) => join(fixture.appDir, 'services', 'templates');
    const broken: [string, (fixture: Fixture) => void][] = [
      [
        'no ports',
        (f) => {
          record(f, { ports: undefined });
        },
      ],
      [
        'a port that is not one',
        (f) => {
          record(f, { ports: { ...SHOP.ports, app: 70000 } });
        },
      ],
      [
        'a port as text',
        (f) => {
          record(f, { ports: { ...SHOP.ports, postgres: '41182' } });
        },
      ],
      [
        'no server names',
        (f) => {
          record(f, { serverNames: [] });
        },
      ],
      [
        'a name that is not a DNS name',
        (f) => {
          record(f, { serverNames: ['shop_pc'] });
        },
      ],
      [
        'another data folder',
        (f) => {
          record(f, { dataDir: 'C:\\Elsewhere' });
        },
      ],
      [
        'not JSON',
        (f) => {
          writeFileSync(f.installFile, 'not json');
        },
      ],
      [
        'no install.json',
        (f) => {
          rmSync(f.installFile);
        },
      ],
      [
        'no template',
        (f) => {
          rmSync(join(templates(f), 'RampartCaddy.xml'));
        },
      ],
      [
        'a marker Setup does not fill',
        (f) => {
          writeFileSync(
            join(templates(f), 'Rampart.xml'),
            '<service><id>Rampart</id><env name="X" value="@@SECRET@@" /></service>',
          );
        },
      ],
    ];
    for (const [what, breakIt] of broken) {
      const fixture = configureFixture(SHOP);
      breakIt(fixture);
      const result = await configure(fixture);
      expect(result.code, what).toBe(1);
      expect(result.err[0], what).toMatch(/^rampart-setup services\.ts configure: \S/);
      for (const id of SERVICE_IDS) {
        expect(existsSync(serviceFile(fixture, id)), `${what}: ${id}`).toBe(false);
      }
    }

    // A folder whose name would change a service file's meaning: WinSW expands %…%, and XML
    // reads & and quotes. Refused before anything is read or written.
    for (const name of ['data%TEMP%', 'a&b', "it's"]) {
      const fixture = configureFixture(SHOP);
      const odd = join(tempDir('odd'), name);
      mkdirSync(join(odd, 'config'), { recursive: true });
      writeInstallFile(join(odd, 'config', 'install.json'), { schema: 1, dataDir: odd, ...SHOP });
      const result = await configure(fixture, odd);
      expect(result.code, name).toBe(1);
      expect(result.err.join('\n'), name).toContain('--data-dir');
      const oddApp = join(tempDir('oddapp'), name);
      mkdirSync(oddApp);
      const appResult = await configure(fixture, fixture.dataDir, oddApp);
      expect(appResult.code, name).toBe(1);
      expect(appResult.err.join('\n'), name).toContain('--app-dir');
      for (const id of SERVICE_IDS) expect(existsSync(serviceFile(fixture, id)), name).toBe(false);
    }
    for (const argv of [
      ['configure'],
      ['configure', '--data-dir', 'relative\\data', '--app-dir', 'C:\\Program Files\\Rampart'],
      ['configure', '--data-dir', 'C:\\ProgramData\\Rampart'],
      ['configure', '--data-dir', 'C:\\a', '--data-dir', 'C:\\b', '--app-dir', 'C:\\c'],
      ['configure', '--data-dir', 'C:\\a', '--app-dir', 'C:\\c', '--extra', 'x'],
    ]) {
      const run = harness(noTool);
      expect(await runServices(argv, run.deps), argv.join(' ')).toBe(1);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// build-setup.ts, with a stand-in for the compiler and the Inno Setup installer.

interface Ran {
  file: string;
  args: string[];
}

/** A repo-shaped temp folder: the script, an assembled folder and a verified Inno installer. */
function fakeRepo(options: { marker?: boolean; innoBytes?: string } = {}) {
  const repo = tempDir('build');
  const innoBytes = options.innoBytes ?? 'the inno setup installer';
  const sha = createHash('sha256').update(innoBytes).digest('hex');
  const components = [
    {
      name: 'innosetup',
      version: '6.7.4',
      url: 'https://github.com/jrsoftware/issrc/releases/download/is-6_7_4/innosetup-6.7.4.exe',
      sha256: createHash('sha256').update('the inno setup installer').digest('hex'),
      bytes: 24,
      kind: 'file',
      licence: 'InnoSetup',
    },
  ];
  const at = (...parts: string[]) => join(repo, ...parts);
  const write = (path: string, text: string) => {
    rmSync(path, { force: true });
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, text);
  };
  write(at('installer', 'components.json'), JSON.stringify(components));
  write(at('installer', 'inno', 'Rampart.iss'), '; script');
  write(at('installer', '.cache', 'innosetup', 'innosetup-6.7.4.exe'), innoBytes);
  write(at('installer', '.cache', 'innosetup', '.verified'), `${sha}\n`);
  write(at('installer', 'out', 'Rampart', 'MANIFEST.sha256'), '');
  if (options.marker ?? true) {
    write(at('installer', 'out', 'Rampart', MARKER), MARKER_TEXT);
  }
  const ran: Ran[] = [];
  const lines: string[] = [];
  const buildOptions: BuildSetupOptions = {
    scriptPath: at('installer', 'inno', 'Rampart.iss'),
    componentsPath: at('installer', 'components.json'),
    cacheDir: at('installer', '.cache'),
    outDir: at('installer', 'out'),
    run: (file, args) => {
      ran.push({ file, args: [...args] });
      // The compiler writes the Setup.exe the script names: /O, /DAppVersion and, for a test
      // build, /DTestFailAt (the script's OutputBaseFilename). The installer writes ISCC.exe.
      const out = args.find((arg) => arg.startsWith('/O'))?.slice(2);
      const define = (name: string) =>
        args.find((arg) => arg.startsWith(`/D${name}=`))?.slice(name.length + 3);
      const version = define('AppVersion');
      const failAt = define('TestFailAt');
      if (out !== undefined && version !== undefined) {
        const name = `Rampart-Setup-${version}${failAt === undefined ? '' : `-fail-${failAt}`}`;
        write(join(out, `${name}.exe`), `setup ${name}`);
      }
      const dir = args.find((arg) => arg.startsWith('/DIR='))?.slice('/DIR='.length);
      if (dir !== undefined) write(join(dir, 'ISCC.exe'), 'iscc');
      return { status: 0 };
    },
    log: (line) => lines.push(line),
  };
  return { repo, at, ran, lines, buildOptions };
}

const sha256sum = (name: string, bytes: string) =>
  `${createHash('sha256').update(bytes).digest('hex')}  ${name}\n`;

describe('build-setup.ts', () => {
  it('builds Setup.exe at a version and writes its SHA-256', async () => {
    const repo = fakeRepo();
    expect(await runBuildSetup(['--install-inno'], repo.buildOptions)).toBe(0);
    const inno = repo.ran[0];
    expect(inno?.file).toBe(repo.at('installer', '.cache', 'innosetup', 'innosetup-6.7.4.exe'));
    // Portable, for this account, silent: no uninstaller, registry entry or file association.
    expect(inno?.args).toEqual([
      '/PORTABLE=1',
      '/CURRENTUSER',
      '/VERYSILENT',
      '/SUPPRESSMSGBOXES',
      '/NORESTART',
      '/NOICONS',
      `/DIR=${repo.at('installer', 'out', 'innosetup')}`,
      `/LOG=${repo.at('installer', 'out', 'innosetup-install.log')}`,
    ]);

    expect(
      await runBuildSetup(
        ['--version', '2', '--default-data-dir', '{commonappdata}\\RampartOther'],
        repo.buildOptions,
      ),
    ).toBe(0);
    const setupDir = repo.at('installer', 'out', 'setup');
    expect(repo.ran[1]).toEqual({
      file: repo.at('installer', 'out', 'innosetup', 'ISCC.exe'),
      args: [
        '/Qp',
        '/DAppVersion=2',
        '/DDefaultDataDir={commonappdata}\\RampartOther',
        `/O${setupDir}`,
        repo.at('installer', 'inno', 'Rampart.iss'),
      ],
    });
    const two = 'Rampart-Setup-2.exe';
    expect(readFileSync(join(setupDir, `${two}.sha256`), 'utf8')).toBe(
      sha256sum(two, 'setup Rampart-Setup-2'),
    );
    expect(repo.lines.join('\n')).toContain(
      createHash('sha256').update('setup Rampart-Setup-2').digest('hex'),
    );

    // Without a default data folder, the script's own default stands.
    expect(await runBuildSetup(['--version', '1'], repo.buildOptions)).toBe(0);
    expect(repo.ran[2]?.args).toEqual([
      '/Qp',
      '/DAppVersion=1',
      `/O${setupDir}`,
      repo.at('installer', 'inno', 'Rampart.iss'),
    ]);
    expect(readdirSync(setupDir).sort()).toEqual([
      'Rampart-Setup-1.exe',
      'Rampart-Setup-1.exe.sha256',
      'Rampart-Setup-2.exe',
      'Rampart-Setup-2.exe.sha256',
    ]);
  });

  it('builds a Setup that fails at one of its steps, for CI alone', async () => {
    // Setup's steps, in the order Rampart.iss runs them (contract "The Setup.exe flow").
    expect([...SETUP_STEPS]).toEqual([
      'vcredist',
      'install-file',
      'ports',
      'configure',
      'register',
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
    ]);
    const repo = fakeRepo();
    await runBuildSetup(['--install-inno'], repo.buildOptions);
    const setupDir = repo.at('installer', 'out', 'setup');
    for (const step of ['acl', 'health']) {
      expect(
        await runBuildSetup(['--version', '1', '--test-fail-at', step], repo.buildOptions),
        step,
      ).toBe(0);
      expect(repo.ran.at(-1)?.args).toEqual([
        '/Qp',
        '/DAppVersion=1',
        `/DTestFailAt=${step}`,
        `/O${setupDir}`,
        repo.at('installer', 'inno', 'Rampart.iss'),
      ]);
      const name = `Rampart-Setup-1-fail-${step}.exe`;
      expect(readFileSync(join(setupDir, `${name}.sha256`), 'utf8')).toBe(
        sha256sum(name, `setup Rampart-Setup-1-fail-${step}`),
      );
    }
    // A release build of the same version is a file of its own, with no hook.
    expect(await runBuildSetup(['--version', '1'], repo.buildOptions)).toBe(0);
    expect(repo.ran.at(-1)?.args.some((arg) => arg.includes('TestFailAt'))).toBe(false);
    expect(readdirSync(setupDir).sort()).toEqual([
      'Rampart-Setup-1-fail-acl.exe',
      'Rampart-Setup-1-fail-acl.exe.sha256',
      'Rampart-Setup-1-fail-health.exe',
      'Rampart-Setup-1-fail-health.exe.sha256',
      'Rampart-Setup-1.exe',
      'Rampart-Setup-1.exe.sha256',
    ]);
  });

  it('refuses what it would not build safely', async () => {
    for (const args of [
      [],
      ['--version'],
      ['--version', '1;2'],
      ['--version', '1', '--version', '2'],
      ['--version', '1', '--default-data-dir', "{commonappdata}\\it's"],
      ['--version', '1', '--default-data-dir', 'relative\\folder'],
      ['--version', '1', '--default-data-dir', '\\\\server\\share'],
      ['--version', '1', '--define', 'X=1'],
      ['--version', '1', '--test-fail-at', 'everything'],
      ['--version', '1', '--test-fail-at', "acl' or '1"],
      ['--version', '1', '--test-fail-at', 'acl', '--test-fail-at', 'init'],
      ['--test-fail-at', 'acl'],
      ['--install-inno', '--version', '1'],
    ]) {
      const repo = fakeRepo();
      expect(await runBuildSetup(args, repo.buildOptions), args.join(' ')).toBe(1);
      expect(repo.lines.join('\n'), args.join(' ')).toContain(BUILD_SETUP_USAGE);
      expect(repo.ran, args.join(' ')).toEqual([]);
    }
    expect(BUILD_SETUP_USAGE).toContain('--test-fail-at <step>');

    // A folder assemble didn't make, and a compiler that isn't there.
    const unmarked = fakeRepo({ marker: false });
    await runBuildSetup(['--install-inno'], unmarked.buildOptions);
    expect(await runBuildSetup(['--version', '1'], unmarked.buildOptions)).toBe(1);
    expect(unmarked.lines.join('\n')).toContain('installer/assemble.ts');
    expect(unmarked.ran).toHaveLength(1);
    const noCompiler = fakeRepo();
    expect(await runBuildSetup(['--version', '1'], noCompiler.buildOptions)).toBe(1);
    expect(noCompiler.lines.join('\n')).toContain('--install-inno');
    expect(noCompiler.ran).toEqual([]);

    // An Inno Setup installer that isn't the pinned one is never run.
    const swapped = fakeRepo({ innoBytes: 'another installer' });
    expect(await runBuildSetup(['--install-inno'], swapped.buildOptions)).toBe(1);
    expect(swapped.lines.join('\n')).toMatch(/innosetup.*SHA-256/);
    expect(swapped.ran).toEqual([]);

    // A compiler that fails leaves no Setup.exe and no .sha256 behind.
    const failing = fakeRepo();
    await runBuildSetup(['--install-inno'], failing.buildOptions);
    const run = failing.buildOptions.run;
    failing.buildOptions.run = (file, args) => {
      run(file, args);
      return { status: 2 };
    };
    expect(
      await runBuildSetup(['--version', '1', '--test-fail-at', 'acl'], failing.buildOptions),
    ).toBe(1);
    expect(failing.lines.join('\n')).toContain('exit code 2');
    expect(readdirSync(failing.at('installer', 'out', 'setup'))).toEqual([]);
  });
});
