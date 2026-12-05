// Setup.exe (installer/inno/Rampart.iss), its three services (installer/services/), Setup's
// services.ts step and build-setup.ts.
//
// Everything above "The install checks" runs everywhere (the service waits and files on Windows
// only). The install checks run Setup.exe for real: they register Windows services, add a
// firewall rule and trust a root, so they run only on a CI windows runner (CI=true,
// RUNNER_OS=Windows) with RAMPART_SETUP_DIR set to the folder build-setup.ts wrote the Setup.exe
// files into (pod-ci.yml's package job). With RAMPART_SETUP_DIR set anywhere else they fail
// before anything runs: nothing installs on a developer's machine.
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes, X509Certificate } from 'node:crypto';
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
import { createServer as createHttpServer, request as httpRequest, type Server } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { hostname, networkInterfaces, tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { getCACertificates } from 'node:tls';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { base32Decode } from '../../apps/api/src/auth/mfa/base32.ts';
import { totpAt } from '../../apps/api/src/auth/mfa/totp.ts';
import { sessionResponseSchema } from '../../apps/api/src/contract/auth.ts';
import { CSRF_HEADER } from '../../apps/api/src/contract/common.ts';
import { mfaEnrollmentResponseSchema } from '../../apps/api/src/contract/mfa.ts';
import { bannedWordsIn, statusResponseSchema } from '../../apps/api/src/contract/ops.ts';
import {
  PART_TIMEOUT_MS,
  driveLetterOf,
  probeChecks,
  runProbeParts,
} from '../../apps/api/src/ops/probes.ts';
import { PERMISSIONS_POLICY } from '../../apps/api/src/security/headers.ts';
import { checkKeyFileLocked } from '../../apps/api/src/security/key-acl.ts';
import { loopbackInterceptor, selfSignedCertificate } from '../../e2e/helpers/tls.ts';
import { MARKER, MARKER_TEXT } from '../../installer/assemble.ts';
import {
  BUILD_SETUP_USAGE,
  runBuildSetup,
  SETUP_STEPS,
  type BuildSetupOptions,
} from '../../installer/build-setup.ts';
import {
  ADMINISTRATORS,
  aclProblems,
  currentSid,
  folderAcls,
  parseDacl,
  readSddl,
  runTool as runAclTool,
  virtualAccountSid,
} from '../../installer/setup/data-folder.ts';
import { CHECK_WORDS } from '../../installer/setup/check.ts';
import { isServerName } from '../../installer/setup/install-file.ts';
import { TASK_NAME } from '../../installer/setup/tasks.ts';
import type { ToolResult } from '../../installer/setup/run.ts';
import { runServices, SERVICE_IDS, type ServicesDeps } from '../../installer/setup/services.ts';

const root = join(import.meta.dirname, '..', '..');
const servicesDir = join(root, 'installer', 'services');
const scriptPath = join(root, 'installer', 'inno', 'Rampart.iss');

/** Every Rampart Setup carries this AppId; a new one would install beside, not upgrade. */
const APP_ID = '0EF8D47F-2113-40E7-B2A4-0D0F1CD968CF';
const REFUSAL = 'refusing to install outside CI';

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
  it(
    'each service runs as its own account with its own folders',
    { timeout: 120_000 },
    async () => {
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
      expect([...caddy.envNames].sort()).toEqual([
        'TEMP',
        'TMP',
        'XDG_CONFIG_HOME',
        'XDG_DATA_HOME',
      ]);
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
    },
  );

  it(
    'a Repair never moves the Postgres port of an existing cluster',
    { timeout: 120_000 },
    async () => {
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
    },
  );

  it(
    'configure writes only plain values into the service files',
    { timeout: 120_000 },
    async () => {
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
        for (const id of SERVICE_IDS)
          expect(existsSync(serviceFile(fixture, id)), name).toBe(false);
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
    },
  );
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
  it('builds Setup.exe at a version and writes its SHA-256', { timeout: 120_000 }, async () => {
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

  it(
    'builds a Setup that fails at one of its steps, for CI alone',
    { timeout: 120_000 },
    async () => {
      // Setup's steps, in the order Rampart.iss runs them (contract "The Setup.exe flow").
      expect([...SETUP_STEPS]).toEqual([
        'vcredist',
        'install-file',
        'ports',
        'configure',
        'register',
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
    },
  );

  it('refuses what it would not build safely', { timeout: 120_000 }, async () => {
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

// ---------------------------------------------------------------------------------------------
// The script, read as Inno Setup reads it.

/** Each `[Section]`'s lines, without blank lines, `;` comments and preprocessor lines. */
function sections(text: string): Map<string, string[]> {
  const found = new Map<string, string[]>();
  let current = '';
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const header = /^\[(\w+)\]$/.exec(line);
    if (header !== null) {
      current = header[1]?.toLowerCase() ?? '';
      found.set(current, []);
      continue;
    }
    if (current === 'code') {
      found.get(current)?.push(raw);
      continue;
    }
    if (line === '' || line.startsWith(';') || line.startsWith('#')) continue;
    found.get(current)?.push(line);
  }
  return found;
}

function section(text: string, name: string): string[] {
  const lines = sections(text).get(name.toLowerCase());
  expect(lines, `[${name}]`).toBeDefined();
  return lines ?? [];
}

/** `[Setup]`'s directives by lowercase name. */
function directives(text: string): Map<string, string> {
  return new Map(
    section(text, 'Setup').map((line) => {
      const at = line.indexOf('=');
      return [line.slice(0, at).trim().toLowerCase(), line.slice(at + 1).trim()];
    }),
  );
}

/** `[Messages]` or `[CustomMessages]`: each `Name=Text`. */
function messagesOf(text: string, name: string): Map<string, string> {
  return new Map(
    (sections(text).get(name.toLowerCase()) ?? []).map((line) => {
      const at = line.indexOf('=');
      return [line.slice(0, at).trim(), line.slice(at + 1)];
    }),
  );
}

/** One entry line's parameters (`Name: "a"; Flags: b c`), by lowercase name, unquoted. */
function parameters(line: string): Map<string, string> {
  const found = new Map<string, string>();
  let at = 0;
  while (at < line.length) {
    const colon = line.indexOf(':', at);
    if (colon < 0) break;
    const name = line.slice(at, colon).trim().toLowerCase();
    let rest = colon + 1;
    while (line[rest] === ' ') rest++;
    let value = '';
    if (line[rest] === '"') {
      rest++;
      for (; rest < line.length; rest++) {
        if (line[rest] === '"' && line[rest + 1] === '"') {
          value += '"';
          rest++;
        } else if (line[rest] === '"') {
          rest++;
          break;
        } else value += line.charAt(rest);
      }
      const semi = line.indexOf(';', rest);
      at = semi < 0 ? line.length : semi + 1;
    } else {
      const semi = line.indexOf(';', rest);
      value = line.slice(rest, semi < 0 ? line.length : semi).trim();
      at = semi < 0 ? line.length : semi + 1;
    }
    found.set(name, value);
  }
  return found;
}

function entries(text: string, name: string): Map<string, string>[] {
  return (sections(text).get(name.toLowerCase()) ?? []).map(parameters);
}

const flags = (entry: Map<string, string> | undefined) =>
  (entry?.get('flags') ?? '').toLowerCase().split(/\s+/).filter(Boolean);

/** A Pascal routine's text, from its header to the next routine. */
function routine(code: string, name: string): string {
  const start = new RegExp(`^(?:procedure|function)\\s+${name}\\b`, 'im').exec(code);
  expect(start, `routine ${name}`).not.toBeNull();
  const from = start?.index ?? 0;
  const next = /^(?:procedure|function)\s+\w+/im.exec(code.slice(from + 1));
  return code.slice(from, next === null ? code.length : from + 1 + next.index);
}

/**
 * Each `{ … }` comment in Pascal `code` that holds a `{`: Pascal ends a brace comment at its
 * first `}`, so a constant such as {app} inside one cuts it short and the rest is read as code.
 * Strings and `//` comments are skipped.
 */
function bracesInBraceComments(code: string): string[] {
  const found: string[] = [];
  for (let at = 0; at < code.length; at++) {
    const char = code[at];
    if (char === "'") {
      at = code.indexOf("'", at + 1);
      if (at < 0) break;
    } else if (char === '/' && code[at + 1] === '/') {
      at = code.indexOf('\n', at);
      if (at < 0) break;
    } else if (char === '{') {
      const end = code.indexOf('}', at + 1);
      const comment = code.slice(at + 1, end < 0 ? code.length : end);
      if (comment.includes('{')) found.push(comment.trim().slice(0, 80));
      if (end < 0) break;
      at = end;
    }
  }
  return found;
}

/** Pascal `code` with its `{ … }` and `//` comments taken out; strings are kept as they are. */
function withoutPascalComments(code: string): string {
  let out = '';
  for (let at = 0; at < code.length; at++) {
    const char = code.charAt(at);
    if (char === "'") {
      const end = code.indexOf("'", at + 1);
      out += code.slice(at, end < 0 ? code.length : end + 1);
      if (end < 0) break;
      at = end;
    } else if (char === '/' && code[at + 1] === '/') {
      const end = code.indexOf('\n', at);
      if (end < 0) break;
      at = end - 1;
    } else if (char === '{') {
      const end = code.indexOf('}', at + 1);
      if (end < 0) break;
      at = end;
    } else out += char;
  }
  return out;
}

/** The routines `from` runs, itself included, following every call to a routine of `code`. */
function reachable(code: string, from: string): string[] {
  const bare = withoutPascalComments(code);
  const names = [...bare.matchAll(/^(?:procedure|function)\s+(\w+)/gim)].map((m) => m[1] ?? '');
  const found = [from];
  for (let at = 0; at < found.length; at++) {
    const body = routine(bare, found[at] ?? '').replace(/^.*\n/, '');
    for (const name of names) {
      if (!found.includes(name) && new RegExp(`\\b${name}\\b`).test(body)) found.push(name);
    }
  }
  return found;
}

/** The routines of `code` whose bodies call `name`. */
function callersOf(code: string, name: string): string[] {
  const bare = withoutPascalComments(code);
  return [...bare.matchAll(/^(?:procedure|function)\s+(\w+)/gim)]
    .map((m) => m[1] ?? '')
    .filter((each) => new RegExp(`\\b${name}\\b`).test(routine(bare, each).replace(/^.*\n/, '')));
}

/** The lines that name `symbol` outside an `#ifdef <symbol>` branch, comments left out. */
function outsideIfdef(text: string, symbol: string): string[] {
  const outside: string[] = [];
  // One entry per open #if: true while in `#ifdef <symbol>`'s own branch.
  const open: boolean[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (new RegExp(`^#ifdef\\s+${symbol}\\b`).test(line)) open.push(true);
    else if (/^#if/.test(line)) open.push(false);
    else if (/^#else\b/.test(line)) open.splice(-1, 1, false);
    else if (/^#endif\b/.test(line)) open.pop();
    else if (line.startsWith(';') || line.startsWith('//') || line.startsWith('{')) continue;
    else if (!open.includes(true) && line.includes(symbol)) outside.push(line);
  }
  return outside;
}

/** Each step's calls, as RunSteps makes them (contract "The Setup.exe flow" › Order). */
const STEP_CALLS: Record<string, string[]> = {
  vcredist: [
    "RunStep('vcredist.ts', 'ensure --installer ' + Quoted(ExpandConstant('{tmp}\\VC_redist.x64.exe')) + DataDirArg)",
  ],
  'install-file': ["RunStep('install-file.ts', 'write --version {#AppVersion}' + DataDirArg)"],
  ports: ["RunStep('ports.ts', 'pick' + DataDirArg)"],
  configure: [
    "ReadAddresses(RunStep('services.ts', 'configure' + DataDirArg + ' --app-dir ' + Quoted(AppDir)))",
  ],
  register: [
    "RegisterService('RampartPostgres')",
    "RegisterService('Rampart')",
    "RegisterService('RampartCaddy')",
  ],
  // The restore task, once Rampart's account exists (its SID is in the task's rights).
  task: ["RunStep('tasks.ts', 'register' + DataDirArg + ' --app-dir ' + Quoted(AppDir))"],
  acl: ["RunStep('data-folder.ts', 'acl' + DataDirArg)"],
  init: ["RunStep('database.ts', 'init' + DataDirArg + ' --pgsql ' + Quoted(AppDir + '\\pgsql'))"],
  postgres: ["StartService('RampartPostgres')"],
  provision: ["RunStep('database.ts', 'provision' + DataDirArg + ' --app-dir ' + Quoted(AppDir))"],
  migrate: ["RunStep('database.ts', 'migrate' + DataDirArg + ' --app-dir ' + Quoted(AppDir))"],
  rampart: ["StartService('Rampart')", 'WaitHealth(AppHealthUrl)'],
  caddyfile: ["RunStep('https.ts', 'caddyfile --app-dir ' + Quoted(AppDir) + DataDirArg)"],
  caddy: ["StartService('RampartCaddy')"],
  trust: ["RunStep('https.ts', 'trust' + DataDirArg)"],
  firewall: [
    "RunStep('firewall.ts', 'allow --caddy ' + Quoted(AppDir + '\\caddy\\caddy.exe') + DataDirArg)",
  ],
  health: ['WaitHealth(HealthUrl)'],
};

/** What may reach a page: a message from the script's own lists, or a step's own plain words. */
const SHOWN = /^(?:FmtMessage\()?CustomMessage\(|^(?:Plain|Failure)$/;

describe('the Setup script', () => {
  it('the script installs by its steps and rolls back on failure', () => {
    const text = readFileSync(scriptPath, 'utf8');
    const setup = directives(text);
    // `{{` is a literal brace: the AppId is the GUID itself, the same in every build, unchanged
    // since the trial, so Windows keeps knowing the install by it.
    expect(setup.get('appid')).toBe(`{{${APP_ID}}`);
    expect(setup.get('appversion')).toBe('{#AppVersion}');
    expect(setup.get('privilegesrequired')).toBe('admin');
    expect(setup.has('privilegesrequiredoverridesallowed')).toBe(false);
    expect(setup.get('architecturesallowed')).toBe('x64os');
    expect(setup.get('architecturesinstallin64bitmode')).toBe('x64os');
    expect(setup.get('minversion')).toBe('10.0.17763');
    expect(setup.get('defaultdirname')).toBe('{autopf}\\Rampart');
    for (const name of ['usepreviousappdir', 'uninstallable', 'createuninstallregkey']) {
      expect(setup.get(name) ?? 'yes', name).toBe('yes');
    }
    // Setup's own pages are plain: welcome, then working, then finish with the address.
    expect(setup.get('disablewelcomepage')).toBe('no');
    for (const page of ['disabledirpage', 'disableprogramgrouppage', 'disablereadypage']) {
      expect(setup.get(page), page).toBe('yes');
    }
    expect(setup.get('disablefinishedpage') ?? 'no').toBe('no');
    expect(text).toMatch(/^#ifndef AppVersion\r?\n\s*#error /m);
    expect(text).toMatch(
      /^#ifndef DefaultDataDir\r?\n\s*#define DefaultDataDir "\{commonappdata\}\\Rampart"\r?\n#endif/m,
    );

    // What it installs: the app folder, Setup's steps, Caddy's template and offline page, each
    // service's template and WinSW under the service's name, and the runtime's installer in
    // Setup's own temp folder.
    const files = entries(text, 'Files');
    expect(
      files.map((entry) => [
        entry.get('source'),
        entry.get('destdir'),
        entry.get('destname') ?? null,
      ]),
    ).toEqual([
      // The pre-install check's node.exe and steps, taken out into Setup's own temp folder.
      ['{#AppFolder}\\node\\node.exe', '{tmp}\\node', null],
      ['..\\setup\\*.ts', '{tmp}\\setup', null],
      ['{#AppFolder}\\*', '{app}', null],
      ['..\\setup\\*.ts', '{app}\\setup', null],
      ['..\\caddy\\Caddyfile.template', '{app}\\caddy', null],
      ['..\\caddy\\offline\\index.html', '{app}\\caddy\\offline', null],
      ...SERVICE_IDS.map((id) => [`..\\services\\${id}.xml`, '{app}\\services\\templates', null]),
      ...SERVICE_IDS.map((id) => [
        '{#AppFolder}\\winsw\\WinSW-x64.exe',
        '{app}\\services',
        `${id}.exe`,
      ]),
      ['{#VcRedist}', '{tmp}', null],
    ]);
    for (const entry of files.slice(2, -1)) expect(flags(entry)).toContain('ignoreversion');
    expect(text).toMatch(/#define AppFolder AddBackslash\(SourcePath\) \+ "\.\.\\out\\Rampart"/);
    // fetch.ts's download of the pinned runtime (installer/.cache/vcredist/<its file name>).
    expect(text).toMatch(
      /#define VcRedist AddBackslash\(SourcePath\) \+ "\.\.\\\.cache\\vcredist\\VC_redist\.x64\.exe"/,
    );

    // The steps run while Inno expands the DataDir [Registry] entry's key, {code:SetUpRampart},
    // after every file is in place. An exception there reaches Inno's install loop, which rolls
    // Setup back. Inno 6.7.4 swallows any exception raised by a BeforeInstall, AfterInstall or
    // Check function ("Don't allow exceptions raised by Before/AfterInstall functions to be
    // propagated out", Setup.MainFunc.pas) and goes on installing: CI runs 46358713824 and
    // 46360994256 showed both a [Files] and a [Registry] AfterInstall failure "succeed". Nothing
    // else runs code at install, and nothing runs at ssPostInstall.
    const registry = entries(text, 'Registry');
    expect(registry.map((entry) => [entry.get('subkey'), entry.get('valuename')])).toEqual([
      ['{code:SetUpRampart}', 'DataDir'],
    ]);
    for (const name of ['Dirs', 'Files', 'Icons', 'Registry', 'Run']) {
      for (const entry of entries(text, name)) {
        expect(entry.has('afterinstall') || entry.has('beforeinstall'), name).toBe(false);
      }
    }
    // [Icons] would be made before the steps know the address: the shortcuts are the steps' own.
    expect(sections(text).has('icons')).toBe(false);
    const code = section(text, 'Code').join('\n');
    expect(code).not.toMatch(/ssPostInstall|CurStepChanged/);
    // A [Code] line never starts with a bracket: Inno would read a section header.
    expect(section(text, 'Code').filter((line) => line.startsWith('['))).toEqual([]);
    // And no brace comment holds a brace: the first `}` would end it, and Inno would compile the
    // rest of it as code.
    expect(bracesInBraceComments(code)).toEqual([]);

    // The steps, in the contract's order, each as Setup runs it.
    const steps = routine(code, 'RunSteps');
    expect([...steps.matchAll(/BeginStep\('([a-z-]+)'\);/g)].map((match) => match[1])).toEqual([
      ...SETUP_STEPS,
    ]);
    expect(Object.keys(STEP_CALLS)).toEqual([...SETUP_STEPS]);
    for (const [at, name] of SETUP_STEPS.entries()) {
      const next = SETUP_STEPS[at + 1];
      const segment = steps.slice(
        steps.indexOf(`BeginStep('${name}');`),
        next === undefined ? steps.length : steps.indexOf(`BeginStep('${next}');`),
      );
      for (const call of STEP_CALLS[name] ?? []) expect(segment, name).toContain(call);
    }
    for (const match of steps.matchAll(/RunStep\('([\w-]+\.ts)'/g)) {
      expect(existsSync(join(root, 'installer', 'setup', match[1] ?? '')), match[1]).toBe(true);
    }
    // A step is {app}\node\node.exe {app}\setup\<file> <command> …, and when it fails the shop
    // sees its own plain words. Recovering from a failed update runs the same way from the kept
    // copy of the previous version instead.
    expect(routine(code, 'RunNode')).toContain(
      'Result := RunNodeIn(AppDir, FileName, Args, Lines, Plain);',
    );
    const runNodeIn = routine(code, 'RunNodeIn');
    expect(runNodeIn).toContain("ExecAndCaptureOutput(Folder + '\\node\\node.exe',");
    expect(runNodeIn).toContain("Quoted(Folder + '\\setup\\' + FileName) + ' ' + Args, Folder,");
    expect(routine(code, 'AppDir')).toContain("Result := ExpandConstant('{app}');");
    expect(routine(code, 'RunStep')).toMatch(
      /if not RunNode\(FileName, Args, Result, Plain\) then\s+RaiseException\(Plain\);/,
    );
    // A service starts, and Setup waits past START_PENDING; health is services.ts's wait.
    expect(routine(code, 'StartService')).toMatch(
      /MustRun\(ServiceExe\(Id\), 'start'\);\s+RunStep\('services\.ts', 'wait-running ' \+ Id\);/,
    );
    expect(routine(code, 'WaitHealth')).toContain(
      "RunStep('services.ts', 'wait-health ' + Quoted(Url));",
    );
    // Registered by WinSW on a first install. On a Repair, Windows' own sc.exe sets the same
    // settings again: WinSW 2.12's `refresh` exits -1 on a stopped service under a virtual
    // account (CI run 46363756222). Then each is checked to run as NT SERVICE\<id>.
    const register = routine(code, 'RegisterService');
    expect(register).toContain("MustRun(ServiceExe(Id), 'install');");
    expect(register).toContain('ResetService(Id);');
    expect(register).not.toContain("'refresh'");
    expect(register).toContain('CheckAccount(Id);');
    const reset = routine(code, 'ResetService');
    // Started with Windows, as its own account; Rampart after its database; and restarted 10 s
    // after a failure, the count reset after an hour, as the service files say.
    expect(reset).toContain(
      "MustRun(ScExe, 'config ' + Id + ' start= auto obj= \"NT SERVICE\\' + Id + '\"' + Depends);",
    );
    expect(reset).toMatch(/if Id = 'Rampart' then\s+Depends := ' depend= RampartPostgres'/);
    expect(reset).toContain(
      "MustRun(ScExe, 'failure ' + Id + ' reset= 3600 actions= restart/10000');",
    );
    expect(routine(code, 'CheckAccount')).toContain("Wanted := 'NT SERVICE\\' + Id;");
    expect(
      [...routine(code, 'ServiceId').matchAll(/'(Rampart\w*)'/g)].map((match) => match[1]),
    ).toEqual([...SERVICE_IDS]);

    // Before anything changes (contract "Updates" › Setup.exe): an update that stopped part way
    // is put back first, and Setup stops in its words if that fails. Then the installed version
    // decides: none is a first install, the same is a Repair, an older one is an update (it needs
    // its own setup\update.ts, or it is too old to update this way), and a newer one refuses.
    // Each refusal changes nothing.
    expect(code).toContain(
      `UninstallKey = 'SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\{${APP_ID}}_is1';`,
    );
    const init = routine(code, 'InitializeSetup');
    expect(init).toContain(
      "RegQueryStringValue(HKLM64, UninstallKey, 'Inno Setup: App Path', InstalledApp)",
    );
    expect(init).toMatch(
      /if UpdateUnfinished then\s+begin[^]*?if \(InstalledApp = ''\) or not RecoverUpdate\(InstalledApp, Plain\) then\s+begin[^]*?SuppressibleMsgBox\(Plain, mbCriticalError, MB_OK, IDOK\);\s+Result := False;\s+Exit;/,
    );
    expect(init.indexOf('UpdateUnfinished')).toBeLessThan(init.indexOf('DecideVersion'));
    const decide = routine(code, 'DecideVersion');
    expect(decide).toContain(
      "RegQueryStringValue(HKLM64, UninstallKey, 'DisplayVersion', Installed)",
    );
    expect(decide).toMatch(/if Installed = '\{#AppVersion\}' then\s+begin\s+IsRepair := True;/);
    expect(decide).toMatch(
      /if IsVersion\(Installed\) and \(CompareVersions\(Installed, '\{#AppVersion\}'\) < 0\) then\s+begin\s+if FileExists\(InstalledApp \+ '\\setup\\update\.ts'\) then\s+begin\s+IsUpdate := True;[^]*?Exit;\s+end;[^]*?FmtMessage\(CustomMessage\('TooOld'\)[^]*?Result := False;\s+Exit;\s+end;/,
    );
    expect(decide).toMatch(
      /FmtMessage\(CustomMessage\('OtherVersion'\)[^]*?Result := False;\s+end;\s*(?:\{[^}]*\}\s*)?$/,
    );
    // Versions compare number by number, up to four.
    expect(routine(code, 'CompareVersions')).toMatch(/for I := 1 to 4 do/);
    const prepare = routine(code, 'PrepareToInstall');
    // An update: the installed version's update.ts prepare stops Rampart, backs up and keeps a
    // copy; its failure is Setup's answer, and nothing has changed.
    expect(prepare).toMatch(
      /if IsUpdate then\s+begin\s+if RunNode\('update\.ts', 'prepare --to \{#AppVersion\}' \+ DataDirArg \+ ' --app-dir ' \+ Quoted\(AppDir\), Lines, Plain\) then\s+UpdatePrepared := True\s+else\s+Result := Plain;\s+Exit;\s+end;/,
    );
    // Otherwise every service stops, dependents first, before any file is replaced and before
    // ports pick runs (so Rampart's own ports are free and kept).
    expect([...prepare.matchAll(/StopService\('(\w+)'\)/g)].map((match) => match[1])).toEqual([
      'RampartCaddy',
      'Rampart',
      'RampartPostgres',
    ]);
    expect(prepare.indexOf('WasRunning[')).toBeGreaterThan(-1);
    expect(prepare.indexOf('WasRunning[')).toBeLessThan(prepare.indexOf('StopService('));
    expect(prepare.indexOf('if IsUpdate then')).toBeLessThan(prepare.indexOf('WasRunning['));

    // On failure: a first install takes back the services it registered, the rule, the root and
    // the task; a Repair starts again what was running; an update only stops Rampart, for the
    // previous version's update.ts recover to put back once Setup ends (never Inno's own file
    // rollback, never a Repair's undo). The shop is told once, in the step's own plain words, then
    // Abort (Inno's silent exception) rolls Setup back with no second message, exit code 5. The
    // steps run once, however often Inno expands the key, which is always SOFTWARE\Rampart. An
    // update's finish is the last step.
    const setUp = routine(code, 'SetUpRampart');
    expect(setUp).toMatch(/^function SetUpRampart\(Param: String\): String;/);
    expect(setUp).toMatch(
      /if not StepsRan then\s+begin\s+StepsRan := True;\s+try\s+RunSteps;\s+CreateShortcuts;\s+if IsUpdate then\s+FinishUpdate;\s+except\s+Failure := GetExceptionMessage;[^]*?if IsUpdate then\s+StopForRecover\s+else if IsRepair then\s+RestartStopped\s+else\s+UndoFirstInstall;\s+SuppressibleMsgBox\(Failure, mbCriticalError, MB_OK, IDOK\);\s+Abort;\s+end;\s+end;\s+Result := RampartKey;/,
    );
    expect(routine(code, 'FinishUpdate')).toMatch(
      /RunStep\('update\.ts', 'finish' \+ DataDirArg \+ ' --app-dir ' \+ Quoted\(AppDir\)\);\s+UpdateFinished := True;/,
    );
    expect(
      [...routine(code, 'StopForRecover').matchAll(/StopService\('(\w+)'\)/g)].map((m) => m[1]),
    ).toEqual(['RampartCaddy', 'Rampart', 'RampartPostgres']);
    expect(routine(code, 'StopForRecover')).not.toMatch(/RestartStopped|UndoFirstInstall/);
    // Setup's end: an update prepared but never finished (a failed step, a cancel) is put back
    // by update.ts recover, from Rampart-previous beside the program folder once the update kept
    // it there whole, and in its plain words when that fails.
    expect(routine(code, 'DeinitializeSetup')).toMatch(
      /if UpdatePrepared and not UpdateFinished then\s+if not RecoverUpdate\(InstalledApp, Plain\) then\s+SuppressibleMsgBox\(Plain, mbCriticalError, MB_OK, IDOK\);/,
    );
    const recoverUpdate = routine(code, 'RecoverUpdate');
    expect(recoverUpdate).toContain('Folder := PreviousDirOf(App);');
    expect(recoverUpdate).toContain('Pos(\'"previousDir": null\', UpdateRecord) > 0');
    expect(recoverUpdate).toContain(
      "Result := RunNodeIn(Folder, 'update.ts', 'recover' + DataDirArg + ' --app-dir ' + Quoted(App), Lines, Plain);",
    );
    expect(routine(code, 'PreviousDirOf')).toContain(
      "Result := ExtractFileDir(RemoveBackslashUnlessRoot(App)) + '\\Rampart-previous';",
    );
    // A record that is there but can't be read counts as unfinished: recover then refuses it in
    // its own words, and Setup stops.
    const record = routine(code, 'UpdateRecord');
    expect(record).toContain("Path := DataDir('') + '\\update\\update.json';");
    expect(record).toMatch(
      /if LoadStringFromFile\(Path, Raw\) then\s+Result := String\(Raw\)\s+else\s+Result := '\?';/,
    );
    const unfinished = routine(code, 'UpdateUnfinished');
    expect(unfinished).toContain('Text := UpdateRecord;');
    expect(unfinished).toMatch(
      /Pos\('"state": "done"', Text\) = 0\) and \(Pos\('"state": "rolled-back"', Text\) = 0\)/,
    );
    const undo = routine(code, 'UndoFirstInstall');
    expect(undo).toContain('DeleteShortcuts;');
    expect(undo).toMatch(/if Registered\[I\] then\s+RemoveService\(ServiceId\(I\)\);/);
    expect(undo).toContain("RunStepQuietly('tasks.ts', 'unregister');");
    expect(undo).toContain("RunStepQuietly('firewall.ts', 'remove' + DataDirArg);");
    expect(undo).toContain("RunStepQuietly('https.ts', 'untrust' + DataDirArg);");
    expect(routine(code, 'RestartStopped')).toMatch(/if WasRunning\[I\]/);
    expect(routine(code, 'CurPageChanged')).toContain(
      "FmtMessage(CustomMessage('UpdateWelcome'), [InstalledVersion, '{#AppVersion}'])",
    );

    // Uninstall: the services go, then the task and its folder, then what Windows made for the
    // services' accounts, then the rule and the root, then the previous version an update kept.
    // The data folder and DataDir stay unless "Also delete my data" is ticked (unticked at first;
    // /DELETEDATA=yes when silent), and then exactly the recorded folder is deleted, then its
    // record. Backups in the backup place are never deleted.
    const uninstalling = routine(code, 'CurUninstallStepChanged');
    expect(uninstalling).toMatch(
      /for I := ServiceCount - 1 downto 0 do\s+RemoveService\(ServiceId\(I\)\);\s+UninstallStep\('tasks\.ts', 'unregister'\);\s+UninstallStep\('tasks\.ts', 'forget-accounts'\);\s+UninstallStep\('firewall\.ts', 'remove' \+ DataDirArg\);\s+UninstallStep\('https\.ts', 'untrust' \+ DataDirArg\);\s+RemovePreviousVersion;\s+if DeleteData then\s+DeleteDataFolder;\s+end;/,
    );
    // Every removal names its target exactly: a service by its id, a step's own fixed command,
    // and never a wildcard, a pattern or a folder of its own choosing.
    for (const name of [
      'CurUninstallStepChanged',
      'RemoveService',
      'RemovePreviousVersion',
      'DeleteDataFolder',
      'UninstallStep',
    ]) {
      expect(routine(code, name), name).not.toMatch(/[*?]|FindFirst|DelTree\((?!Previous,)/);
    }
    expect(routine(code, 'RemoveService')).toMatch(/RunTool\(ScExe, 'delete ' \+ Id\);/);
    expect(
      [...uninstalling.matchAll(/UninstallStep\('([\w-]+\.ts)', '([\w-]+)'/g)].map(
        (m) => `${m[1] ?? ''} ${m[2] ?? ''}`,
      ),
    ).toEqual([
      'tasks.ts unregister',
      'tasks.ts forget-accounts',
      'firewall.ts remove',
      'https.ts untrust',
    ]);
    expect(routine(code, 'RemovePreviousVersion')).toMatch(
      /Previous := PreviousDirOf\(AppDir\);[^]*DelTree\(Previous, True, True, True\)/,
    );
    expect(routine(code, 'DeleteDataFolder')).toMatch(
      /if RunNode\('data-folder\.ts', 'remove' \+ DataDirArg, Lines, Plain\) then\s+begin\s+if not RegDeleteValue\(HKLM64, RampartKey, 'DataDir'\) then[^]*?end\s+else\s+SuppressibleMsgBox\(Plain, mbError, MB_OK, IDOK\);/,
    );
    expect(routine(code, 'InitializeUninstall')).toMatch(
      /if UninstallSilent then\s+DeleteData := CompareText\(CommandLineValue\('DELETEDATA'\), 'yes'\) = 0\s+else\s+Result := AskDeleteData;/,
    );
    const ask = routine(code, 'AskDeleteData');
    expect(ask).toContain("Box.Caption := CustomMessage('DeleteData');");
    expect(ask).toContain('Box.Checked := False;');
    expect(ask).toMatch(/DeleteData := Result and Box\.Checked;/);
    const asked = messagesOf(text, 'CustomMessages');
    expect(asked.get('DeleteData')).toBe('Also delete my data');
    expect(asked.get('RemoveText')).toMatch(/backups .*never deletes? them/i);
    const recorded = entries(text, 'Registry').filter(
      (entry) => entry.get('valuename') === 'DataDir',
    );
    expect(recorded).toHaveLength(1);
    expect(recorded[0]?.get('root')).toBe('HKLM64');
    expect(recorded[0]?.get('subkey')).toBe('{code:SetUpRampart}');
    expect(recorded[0]?.get('valuedata')).toBe('{code:DataDir}');
    expect(flags(recorded[0]).filter((flag) => flag.startsWith('uninsdelete'))).toEqual([]);
    const dirs = entries(text, 'Dirs').filter((entry) =>
      entry.get('name')?.startsWith('{code:DataDir}'),
    );
    expect(dirs.map((entry) => entry.get('name'))).toContain('{code:DataDir}');
    for (const entry of dirs)
      expect(flags(entry), entry.get('name')).toContain('uninsneveruninstall');
    for (const entry of [...entries(text, 'UninstallDelete'), ...entries(text, 'InstallDelete')]) {
      expect(entry.get('name'), 'deletes nothing in the data folder').not.toMatch(/DataDir/i);
    }
    const dataDirCode = routine(code, 'DataDir');
    expect(
      dataDirCode.search(/RegQueryStringValue\(HKLM64,\s*RampartKey,\s*'DataDir'/),
    ).toBeGreaterThan(0);

    // The shortcuts and the finish page: "Open Rampart", at its address. The Start menu and
    // desktop shortcut "Rampart" is an Internet shortcut written once every step has passed,
    // taken back by a failed first install and removed by uninstall.
    const shortcutFiles = ['{autoprograms}\\Rampart.url', '{autodesktop}\\Rampart.url'];
    const create = routine(code, 'CreateShortcuts');
    for (const file of shortcutFiles) {
      expect(create).toContain(`SaveStringsToFile(ExpandConstant('${file}'), Lines, False)`);
      expect(routine(code, 'DeleteShortcuts')).toContain(`DeleteFile(ExpandConstant('${file}'))`);
    }
    expect(create).toContain("Lines[0] := '[InternetShortcut]';");
    expect(create).toContain("Lines[1] := 'URL=' + Address;");
    expect(
      entries(text, 'UninstallDelete')
        .filter((entry) => entry.get('name')?.endsWith('.url'))
        .map((entry) => [entry.get('type'), entry.get('name')]),
    ).toEqual(shortcutFiles.map((file) => ['files', file]));
    const run = entries(text, 'Run');
    expect(run).toHaveLength(1);
    expect(run[0]?.get('filename')).toBe('{code:RampartAddress}');
    expect(run[0]?.get('description')).toBe('{cm:OpenRampart}');
    expect(flags(run[0])).toEqual(
      expect.arrayContaining(['postinstall', 'shellexec', 'nowait', 'skipifsilent']),
    );
    const custom = messagesOf(text, 'CustomMessages');
    expect(custom.get('OpenRampart')).toBe('Open Rampart');
    expect(routine(code, 'CurPageChanged')).toContain(
      "FmtMessage(CustomMessage('FinishedText'), [Address])",
    );
    expect(custom.get('FinishedText')).toContain('%1');

    // The CI-only failure hook: only a build with /DTestFailAt has it, and it fails at its step.
    expect(outsideIfdef(text, 'TestFailAt')).toEqual([]);
    expect(routine(code, 'BeginStep')).toMatch(
      /#ifdef TestFailAt\s+if Name = '\{#TestFailAt\}' then\s+RaiseException\(/,
    );
    expect(text).toMatch(
      /#ifdef TestFailAt\r?\nOutputBaseFilename=Rampart-Setup-\{#AppVersion\}-fail-\{#TestFailAt\}\r?\n#else\r?\nOutputBaseFilename=Rampart-Setup-\{#AppVersion\}\r?\n#endif/,
    );

    // No word from PLAIN_WORDS_BANNED on Setup's pages. Everything it shows is one of its own
    // messages, each checked here, or a step's own plain words.
    const messages = new Map([...messagesOf(text, 'Messages'), ...custom]);
    for (const [name, value] of messages) expect(bannedWordsIn(value), name).toEqual([]);
    for (const name of [
      'WelcomeLabel1',
      'WelcomeLabel2',
      'FinishedHeadingLabel',
      'FinishedLabel',
      'FinishedLabelNoIcons',
      'SetupAborted',
    ]) {
      expect(messages.has(name), name).toBe(true);
    }
    for (const match of code.matchAll(/CustomMessage\('(\w+)'\)/g)) {
      expect(messages.has(match[1] ?? ''), match[1]).toBe(true);
    }
    for (const match of code.matchAll(
      /\b(?:RaiseException|SuppressibleMsgBox|MsgBox)\(\s*([^,;]+?)\s*[,)]/g,
    )) {
      expect(match[1], match[0]).toMatch(SHOWN);
    }
    for (const match of code.matchAll(/\.Caption\s*:=\s*([^;]+);/g)) {
      expect(match[1], match[0]).toMatch(/^(?:FmtMessage\()?CustomMessage\(|^''$/);
    }
    for (const match of prepare.matchAll(/Result\s*:=\s*([^;]+);/g)) {
      expect(match[1], match[0]).toMatch(/^(?:CustomMessage\(|''$|Plain$)/);
    }
  });

  it('Setup checks the computer before it changes anything', () => {
    // Sprint beta-on-my-pc, contract "Setup runs the check first".
    const text = readFileSync(scriptPath, 'utf8');
    const code = section(text, 'Code').join('\n');

    // node.exe and Setup's steps go in as entries that are never installed, under {tmp}: Inno
    // can't expand {app} that early, and a {tmp} destination is no change to the computer. They
    // are first in [Files], since taking a file out of a solid archive reads it from its start.
    const files = entries(text, 'Files');
    const kept = files.filter((entry) => flags(entry).includes('dontcopy'));
    expect(kept.map((entry) => [entry.get('source'), entry.get('destdir')])).toEqual([
      ['{#AppFolder}\\node\\node.exe', '{tmp}\\node'],
      ['..\\setup\\*.ts', '{tmp}\\setup'],
    ]);
    expect(files.slice(0, kept.length)).toEqual(kept);
    for (const entry of kept) expect(entry.has('destname'), entry.get('source')).toBe(false);
    // The same node.exe and steps the install itself puts in {app}.
    expect(files.map((entry) => entry.get('source'))).toEqual(
      expect.arrayContaining(['{#AppFolder}\\*', '..\\setup\\*.ts']),
    );
    // check.ts and every file it imports are among setup\*.ts.
    const checkSource = readFileSync(join(root, 'installer', 'setup', 'check.ts'), 'utf8');
    const imported = [...checkSource.matchAll(/^import\s[^;]*?from\s+'(\.\/[^']+)'/gm)].map(
      (match) => match[1] ?? '',
    );
    expect(imported).toEqual(['./run.ts']);
    for (const name of imported) {
      expect(existsSync(join(root, 'installer', 'setup', name)), name).toBe(true);
    }

    // Taken out by patterns that are those entries' own destinations (ExtractTemporaryFiles
    // matches DestDir\DestName unexpanded, and writes to {tmp} below its `{tmp}\`), then run
    // the way every step runs, from {tmp}: {tmp}\node\node.exe {tmp}\setup\check.ts run
    // --data-dir <the recorded data folder>, each line it prints going to Setup's log.
    const check = routine(code, 'CheckComputer');
    // Nothing before it: the check is the first thing it does, and its only way out early is
    // the check's own exit 0.
    const checkCode = withoutPascalComments(check);
    expect(checkCode).toMatch(
      /^function CheckComputer: Boolean;\s+var\s+Lines: TArrayOfString;\s+Plain: String;\s+begin\s+Result := False;\s+Plain := '';\s+try\s+ExtractTemporaryFiles\(/,
    );
    expect(checkCode.match(/\bExit\b/g)).toHaveLength(1);
    expect([...check.matchAll(/ExtractTemporaryFiles\('([^']+)'\)/g)].map((m) => m[1])).toEqual(
      kept.map((entry) => {
        const source = entry.get('source') ?? '';
        return `${entry.get('destdir') ?? ''}\\${source.slice(source.lastIndexOf('\\') + 1)}`;
      }),
    );
    expect(check).toContain(
      "Result := RunNodeIn(ExpandConstant('{tmp}'), 'check.ts', 'run' + DataDirArg, Lines, Plain);",
    );
    expect(routine(code, 'RunNodeIn')).toMatch(
      /for I := 0 to GetArrayLength\(Output\.StdOut\) - 1 do\s+Log\(' {2}' \+ Output\.StdOut\[I\]\);/,
    );
    // A check that can't be taken out or started is caught, never Inno's own error: Setup stops
    // as it does for a check that couldn't finish.
    expect(check).toMatch(
      /Result := False;\s+Plain := '';\s+try\s+ExtractTemporaryFiles\([^]*?Result := RunNodeIn\([^]*?except\s+Log\([^;]*;\s+end;/,
    );
    // Exit 0 goes on. Otherwise one box, with the check's own words (rampart-setup check.ts run:
    // <words>), or the check's cantCheck when it printed none, and Setup changes nothing.
    expect(check).toMatch(
      /end;\s+if Result then\s+Exit;\s+if \(Plain = ''\) or \(Plain = CustomMessage\('StepFailed'\)\) then\s+Plain := CustomMessage\('CheckFailed'\);\s+Log\('[^']*'\);\s+SuppressibleMsgBox\(Plain, mbCriticalError, MB_OK, IDOK\);\s+end;/,
    );
    expect(check.match(/SuppressibleMsgBox|MsgBox\(/g)).toHaveLength(1);
    expect(messagesOf(text, 'CustomMessages').get('CheckFailed')).toBe(CHECK_WORDS.cantCheck);

    // When: in InitializeSetup, after the unfinished-update recovery and the version decision, so
    // before the welcome page, on a first install, a Repair and an update alike. Its answer is
    // Setup's: False exits 1 before anything changed. A refusal before it never runs it.
    const init = routine(code, 'InitializeSetup');
    expect(init).toMatch(
      /if not DecideVersion then\s+begin\s+Result := False;\s+Exit;\s+end;\s+Result := CheckComputer;\s+end;/,
    );
    expect(init.indexOf('UpdateUnfinished')).toBeLessThan(init.indexOf('DecideVersion'));
    expect(init.indexOf('DecideVersion')).toBeLessThan(init.indexOf('CheckComputer'));
    // The version decision goes on (True) for none installed, a Repair and an update, and
    // refuses (False) only in its two plain words.
    const decide = withoutPascalComments(routine(code, 'DecideVersion'));
    expect(decide).toMatch(/^function DecideVersion: Boolean;[^]*?begin\s+Result := True;/);
    expect(decide).toMatch(/if not RegKeyExists\(HKLM64, UninstallKey\) then\s+Exit;/);
    expect(decide).toMatch(/IsRepair := True;\s+Log\([^;]*;\s+Exit;/);
    expect(decide).toMatch(/IsUpdate := True;\s+Log\([^;]*;\s+Exit;/);
    expect(decide.match(/Result := False;/g)).toHaveLength(2);
    // Only InitializeSetup runs it: never an uninstall, never a later page.
    expect(callersOf(code, 'CheckComputer')).toEqual(['InitializeSetup']);
    expect(callersOf(code, 'InitializeSetup')).toEqual([]);
    for (const name of ['InitializeUninstall', 'CurUninstallStepChanged']) {
      expect(reachable(code, name), name).not.toContain('CheckComputer');
    }
    // Nothing Setup runs up to and with the check uses {app} or the wizard's pages.
    const before = reachable(code, 'InitializeSetup');
    expect(before).toEqual(
      expect.arrayContaining([
        'CheckComputer',
        'DecideVersion',
        'RecoverUpdate',
        'RunNodeIn',
        'DataDirArg',
        'DataDir',
      ]),
    );
    for (const name of before) {
      expect(withoutPascalComments(routine(code, name)), name).not.toMatch(
        /\{app\}|\bAppDir\b|\bWizardForm\b|\bRunNode\b|\bRunStep\b/,
      );
    }
  });
});

// ---------------------------------------------------------------------------------------------
// The guard.

/**
 * The folder of Setup.exe files to install, or null to skip: only a CI windows runner may
 * install. RAMPART_SETUP_DIR set anywhere else is an error, not a skip.
 */
function setupDirFor(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string | null {
  const dir = env.RAMPART_SETUP_DIR ?? '';
  if (dir === '') return null;
  if (env.CI !== 'true' || env.RUNNER_OS !== 'Windows' || platform !== 'win32') {
    throw new Error(
      `RAMPART_SETUP_DIR is set, but this isn't a CI windows runner (CI=true and ` +
        `RUNNER_OS=Windows): ${REFUSAL}, since Setup.exe installs Windows services`,
    );
  }
  return dir;
}

describe('the install guard', () => {
  it('the install checks refuse to run outside CI', { timeout: 120_000 }, () => {
    const ci = { CI: 'true', RUNNER_OS: 'Windows' };
    expect(setupDirFor({}, 'win32')).toBeNull();
    expect(setupDirFor(ci, 'win32')).toBeNull();
    expect(setupDirFor({ ...ci, RAMPART_SETUP_DIR: 'C:\\s' }, 'win32')).toBe('C:\\s');
    for (const [env, platform] of [
      [{ RAMPART_SETUP_DIR: 'C:\\s' }, 'win32'],
      [{ RAMPART_SETUP_DIR: 'C:\\s', CI: 'true' }, 'win32'],
      [{ RAMPART_SETUP_DIR: 'C:\\s', RUNNER_OS: 'Windows' }, 'win32'],
      [{ RAMPART_SETUP_DIR: 'C:\\s', CI: '1', RUNNER_OS: 'Windows' }, 'win32'],
      [{ RAMPART_SETUP_DIR: 'C:\\s', CI: 'true', RUNNER_OS: 'Linux' }, 'win32'],
      [{ RAMPART_SETUP_DIR: 'C:\\s', ...ci }, 'linux'],
    ] as const) {
      expect(() => setupDirFor(env, platform), JSON.stringify(env)).toThrow(REFUSAL);
    }

    // And as vitest runs this file: with RAMPART_SETUP_DIR set and no CI, the install checks
    // fail before any of them runs. The folder holds no Setup.exe, so one that ran would fail
    // another way.
    const fake = mkdtempSync(join(tmpdir(), 'rampart-setup-guard-'));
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
          'tests/repo/installer-setup.test.ts',
          '-t',
          'Setup.exe on a CI runner',
        ],
        {
          cwd: root,
          env: { ...env, RAMPART_SETUP_DIR: fake, NO_COLOR: '1' },
          encoding: 'utf8',
          timeout: 110_000,
        },
      );
      const output = `${child.stdout}${child.stderr}`;
      expect(child.status, output).not.toBe(0);
      expect(output).toContain(REFUSAL);
      expect(output).not.toMatch(/ENOENT|Rampart-Setup-[12]\.exe/);
      expect(readdirSync(fake)).toEqual([]);
    } finally {
      rmSync(fake, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------------------------
// The install checks: Setup.exe for real, on a CI windows runner only, one after another on the
// same runner (each starts from the state the one before left).

const system32 = (tool: string) =>
  win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', tool);
const programDir = win32.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Rampart');
const programData = process.env.ProgramData ?? 'C:\\ProgramData';
const dataDir = win32.join(programData, 'Rampart');
const installFile = win32.join(dataDir, 'config', 'install.json');
const uninstallRoot = 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall';
const uninstallKey = `${uninstallRoot}\\{${APP_ID}}_is1`;
const rampartKey = 'HKLM\\SOFTWARE\\Rampart';
const RULE = 'Rampart HTTPS';
const PASSWORD_FILES = [
  ['key', 'database-password'],
  ['key', 'setup', 'database-admin-password'],
  ['key', 'setup', 'database-owner-password'],
].map((parts) => win32.join(dataDir, ...parts));
const shortcuts = [
  win32.join(programData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Rampart.url'),
  win32.join(process.env.PUBLIC ?? 'C:\\Users\\Public', 'Desktop', 'Rampart.url'),
];

function tool(file: string, args: string[], timeout = 60_000) {
  const result = spawnSync(file, args, { encoding: 'utf8', timeout, windowsHide: true });
  return { status: result.status, out: `${result.stdout}${result.stderr}`, error: result.error };
}

function powershell(script: string): string {
  const result = tool(
    system32('WindowsPowerShell\\v1.0\\powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', script],
    120_000,
  );
  expect(result.status, result.out).toBe(0);
  return result.out;
}

/** A registry value from the 64-bit view, or null. */
function regValue(key: string, name: string): string | null {
  const result = tool(system32('reg.exe'), ['query', key, '/v', name, '/reg:64']);
  if (result.status !== 0) return null;
  const line = result.out.split(/\r?\n/).find((each) => each.trim().startsWith(`${name} `));
  return /REG_\w+\s+(.*)$/.exec(line?.trim() ?? '')?.[1] ?? null;
}

/** Every uninstall entry named Rampart, in both registry views. */
function rampartUninstallEntries(): string[] {
  const found: string[] = [];
  for (const view of ['/reg:64', '/reg:32']) {
    const result = tool(system32('reg.exe'), [
      'query',
      uninstallRoot,
      '/s',
      '/v',
      'DisplayName',
      view,
    ]);
    let key = '';
    for (const line of result.out.split(/\r?\n/)) {
      if (line.startsWith('HKEY_')) key = line.trim();
      else if (/^\s+DisplayName\s+REG_SZ\s+Rampart\b/.test(line)) found.push(`${view} ${key}`);
    }
  }
  return found;
}

function expectOneUninstallEntry(version: string) {
  expect(rampartUninstallEntries()).toEqual([
    `/reg:64 ${uninstallKey.replace(/^HKLM/, 'HKEY_LOCAL_MACHINE')}`,
  ]);
  expect(regValue(uninstallKey, 'DisplayVersion')).toBe(version);
}

/** `missing`, `running`, `stopped`, or what sc said otherwise. */
function serviceState(id: string): string {
  const result = tool(system32('sc.exe'), ['query', id]);
  if (result.status === 1060) return 'missing';
  const state = /STATE\s*:\s*(\d+)/.exec(result.out)?.[1];
  return state === '4' ? 'running' : state === '1' ? 'stopped' : `state ${String(state)}`;
}

const allStates = () => SERVICE_IDS.map(serviceState);

/** The service's WinSW process id, or 0 when it isn't running. */
function servicePid(id: string): number {
  return Number(/PID\s*:\s*(\d+)/.exec(tool(system32('sc.exe'), ['queryex', id]).out)?.[1] ?? 0);
}

/** `sc qc`: how Windows starts the service, as whom, and after what. */
function serviceConfig(id: string) {
  const out = tool(system32('sc.exe'), ['qc', id]).out;
  const field = (name: string) => new RegExp(`${name}\\s*:\\s*(.*)`).exec(out)?.[1]?.trim() ?? '';
  return {
    start: field('START_TYPE'),
    account: field('SERVICE_START_NAME'),
    depends: field('DEPENDENCIES'),
  };
}

/** Each process's id and program, by PowerShell's CIM: the ones a parent started, or all. */
function processes(parent?: number): { pid: number; path: string }[] {
  const filter = parent === undefined ? '' : ` -Filter "ParentProcessId = ${String(parent)}"`;
  const out = powershell(
    `Get-CimInstance Win32_Process${filter} | ForEach-Object { '{0}|{1}' -f $_.ProcessId, $_.ExecutablePath }`,
  );
  return out
    .split(/\r?\n/)
    .map((line) => /^(\d+)\|(.*)$/.exec(line.trim()))
    .filter((match) => match !== null)
    .map((match) => ({ pid: Number(match[1]), path: match[2] ?? '' }));
}

interface Socket {
  protocol: 'TCP' | 'UDP';
  local: string;
  port: number;
  pid: number;
}

/**
 * Every listening socket, TCP and UDP, IPv4 and IPv6: its protocol, local address, port and
 * process. A UDP socket has no state: every bound one is listed, and every one can be reached.
 */
function sockets(): Socket[] {
  const found: Socket[] = [];
  for (const protocol of ['TCP', 'TCPv6', 'UDP', 'UDPv6']) {
    const out = tool(system32('NETSTAT.EXE'), ['-a', '-n', '-o', '-p', protocol]);
    expect(out.status, out.out).toBe(0);
    for (const line of out.out.split(/\r?\n/)) {
      const tcp = /^\s*TCP\s+(\S+):(\d+)\s+(?:0\.0\.0\.0:0|\[::\]:0)\s+\S+\s+(\d+)\s*$/i.exec(line);
      const udp = /^\s*UDP\s+(\S+):(\d+)\s+\*:\*\s+(\d+)\s*$/i.exec(line);
      const match = tcp ?? udp;
      if (match !== null) {
        found.push({
          protocol: tcp === null ? 'UDP' : 'TCP',
          local: match[1] ?? '',
          port: Number(match[2]),
          pid: Number(match[3]),
        });
      }
    }
  }
  return found;
}

/** What `Get-NetFirewallRule` and its filters read back for one rule, as text. */
interface FirewallReadback {
  name: string;
  displayName: string;
  enabled: string;
  direction: string;
  action: string;
  profile: string;
  protocol: string;
  localPort: string;
  remoteAddress: string;
  program: string;
}

/**
 * Every firewall rule that is Rampart's: the ones named `Rampart HTTPS`, and any rule at all for
 * `caddyExe`, each once. Read by PowerShell's NetSecurity module, not by netsh, which wrote them.
 */
function rampartFirewallRules(caddyExe: string): FirewallReadback[] {
  const quoted = (text: string) => `'${text.replace(/'/g, "''")}'`;
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$ProgressPreference = 'SilentlyContinue'",
    `$named = @(Get-NetFirewallRule -DisplayName ${quoted(RULE)} -ErrorAction SilentlyContinue)`,
    `$forCaddy = @(Get-NetFirewallApplicationFilter -All | Where-Object { $_.Program -ieq ${quoted(caddyExe)} } | Get-NetFirewallRule)`,
    '$rules = @(@($named) + @($forCaddy) | Sort-Object -Property Name -Unique)',
    '$out = @(foreach ($rule in $rules) {',
    '  $port = $rule | Get-NetFirewallPortFilter',
    '  $address = $rule | Get-NetFirewallAddressFilter',
    '  $app = $rule | Get-NetFirewallApplicationFilter',
    '  [pscustomobject]@{',
    '    name = [string]$rule.Name; displayName = [string]$rule.DisplayName;',
    '    enabled = [string]$rule.Enabled; direction = [string]$rule.Direction;',
    '    action = [string]$rule.Action; profile = [string]$rule.Profile;',
    "    protocol = [string]$port.Protocol; localPort = (@($port.LocalPort) -join ',');",
    "    remoteAddress = (@($address.RemoteAddress) -join ','); program = [string]$app.Program",
    '  }',
    '})',
    'ConvertTo-Json -InputObject $out -Compress',
  ].join('\n');
  const result = spawnSync(
    system32('WindowsPowerShell\\v1.0\\powershell.exe'),
    [
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      Buffer.from(script, 'utf16le').toString('base64'),
    ],
    { encoding: 'utf8', timeout: 120_000, windowsHide: true },
  );
  expect(result.status, `${result.stdout}${result.stderr}`).toBe(0);
  return JSON.parse(result.stdout.trim()) as FirewallReadback[];
}

/** An answer through Caddy: its status, every header as sent (name lowercased), and its body. */
interface CaddyAnswer {
  status: number;
  headers: [string, string][];
  body: string;
}

/** The GET `viaCaddy` runs in a fresh node: its status, raw headers and body, as JSON. */
const CADDY_GET = `
import { request } from 'node:https';
import { getCACertificates } from 'node:tls';
const { CADDY_HOST: host = '', CADDY_PORT: port = '', CADDY_PATH: path = '/' } = process.env;
const sent = request(
  { host, servername: host, port: Number(port), path, method: 'GET',
    ca: getCACertificates('system'), agent: false, timeout: 60000 },
  (response) => {
    const chunks = [];
    response.on('data', (chunk) => chunks.push(chunk));
    response.on('end', () => {
      process.stdout.write(JSON.stringify({ status: response.statusCode,
        raw: response.rawHeaders, body: Buffer.concat(chunks).toString('utf8') }));
    });
  },
);
sent.on('timeout', () => sent.destroy(new Error('no answer in 60 s')));
sent.on('error', (error) => { process.stderr.write(String(error)); process.exitCode = 1; });
sent.end();
`;

/**
 * GET `path` at Rampart's https address by its first server name, as another computer's browser
 * would: TLS checked against the system store alone, and every header kept as sent, so a header
 * sent twice is seen twice. In a fresh node, as `httpsHealth` is: node reads the system store
 * once per process, and this one read it before Setup trusted Rampart's root.
 */
function viaCaddy(path: string): CaddyAnswer {
  const record = installRecord();
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', CADDY_GET], {
    env: {
      ...process.env,
      CADDY_HOST: record.serverNames[0] ?? '',
      CADDY_PORT: String(record.ports.https),
      CADDY_PATH: path,
    },
    encoding: 'utf8',
    timeout: 120_000,
    windowsHide: true,
  });
  expect(result.status, `${result.stdout}${result.stderr}`).toBe(0);
  const answer = JSON.parse(result.stdout) as { status: number; raw: string[]; body: string };
  const headers: [string, string][] = [];
  for (let at = 0; at + 1 < answer.raw.length; at += 2) {
    headers.push([(answer.raw[at] ?? '').toLowerCase(), answer.raw[at + 1] ?? '']);
  }
  return { status: answer.status, headers, body: answer.body };
}

/**
 * A plain-http request to Rampart on loopback, on a connection of its own: a pooled one would
 * outlive the restarts the checks after it make. Its status and Location header.
 */
function plainHttp(url: string, method: 'GET' | 'HEAD') {
  return new Promise<{ status: number; location: string | undefined }>((done, fail) => {
    const sent = httpRequest(url, { method, agent: false, timeout: 60_000 }, (response) => {
      response.resume();
      response.on('end', () => {
        done({ status: response.statusCode ?? 0, location: response.headers.location });
      });
    });
    sent.on('timeout', () => sent.destroy(new Error(`no answer from ${url} in 60 s`)));
    sent.on('error', fail);
    sent.end();
  });
}

/** Each value `answer` sent for the header `name`. */
const headerValues = (answer: CaddyAnswer, name: string) =>
  answer.headers.filter(([each]) => each === name).map(([, value]) => value);

/** The headers that would name Caddy or offer a protocol it doesn't serve: never on any answer. */
const NEVER_SENT = ['server', 'via', 'alt-svc', 'x-powered-by'];

/**
 * `checkKeyFileLocked`'s tools as NT SERVICE\Rampart runs them: whoami answers as that account,
 * and icacls reads the file for real.
 */
const asRampart = {
  run: (file: string, args: readonly string[]) => {
    if (file.toLowerCase().endsWith('whoami.exe')) {
      return { status: 0, stdout: `"nt service\\rampart","${virtualAccountSid('Rampart')}"\r\n` };
    }
    const ran = spawnSync(file, [...args], { shell: false, windowsHide: true, timeout: 30_000 });
    return { status: ran.status, stdout: ran.stdout.toString('latin1'), error: ran.error };
  },
};

/**
 * What makes the master key file's DACL other than exactly the Rampart service's account and
 * Administrators, each with full control on the file alone, protected, with nothing inherited,
 * denied or granted to anyone else. Empty when it is.
 */
function keyAclProblems(file: string): string[] {
  const dacl = parseDacl(readSddl(file, runAclTool), currentSid(runAclTool));
  if (dacl === null) return [`${file} has no DACL icacls could read`];
  return aclProblems(dacl, [
    { sid: virtualAccountSid('Rampart'), rights: 'F', inherit: false },
    { sid: ADMINISTRATORS, rights: 'F', inherit: false },
  ]);
}

function firewallRule(): string | null {
  const result = tool(system32('netsh.exe'), [
    'advfirewall',
    'firewall',
    'show',
    'rule',
    `name=${RULE}`,
    'verbose',
  ]);
  return result.status === 0 ? result.out : null;
}

/** The restore task as Task Scheduler gives it (its XML), or null when it isn't there. */
function restoreTask(): string | null {
  const result = tool(system32('schtasks.exe'), ['/query', '/tn', TASK_NAME, '/xml']);
  return result.status === 0 ? result.out : null;
}

function inRootStore(sha1: string): boolean {
  return tool(system32('certutil.exe'), ['-store', 'Root', sha1]).status === 0;
}

function sha1Of(pemFile: string): string {
  return new X509Certificate(readFileSync(pemFile)).fingerprint.replace(/:/g, '').toLowerCase();
}

interface Installed {
  schema: number;
  dataDir: string;
  version: string;
  ports: { https: number; app: number; postgres: number };
  serverNames: string[];
  root?: { sha1: string; sha256: string };
  database: { name: string; owner: string; app: string; createdAt: string };
}

function installRecord(): Installed {
  return JSON.parse(readFileSync(installFile, 'utf8')) as Installed;
}

/**
 * A query as Postgres's superuser, with its own password, through the folder's psql to `host`
 * on Rampart's Postgres port: its exit code, its rows (unaligned) and what it printed.
 */
function psqlAt(host: string, sql: string) {
  const password = readFileSync(PASSWORD_FILES[1] ?? '', 'utf8').trim();
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !/^PG|^DATABASE_URL$/i.test(name)),
  );
  const result = spawnSync(
    win32.join(programDir, 'pgsql', 'bin', 'psql.exe'),
    ['-X', '-w', '-A', '-t', '-h', host, '-p', String(installRecord().ports.postgres)].concat([
      '-U',
      'postgres',
      '-d',
      'rampart',
      '-v',
      'ON_ERROR_STOP=1',
      '-c',
      sql,
    ]),
    { env: { ...env, PGPASSWORD: password }, encoding: 'utf8', timeout: 60_000, windowsHide: true },
  );
  return {
    status: result.status,
    rows: result.stdout.trim(),
    out: `${result.stdout}${result.stderr}`,
  };
}

/** A query as Postgres's superuser on loopback: its rows, unaligned. */
function psql(sql: string): string {
  const result = psqlAt('127.0.0.1', sql);
  expect(result.status, result.out).toBe(0);
  return result.rows;
}

/**
 * Rampart's health over HTTPS by its first server name, as Setup checks it: the installed
 * services.ts in a fresh node, trusting the system store alone. Its exit code and output.
 */
function httpsHealth(): { status: number | null; out: string } {
  const record = installRecord();
  const url = `https://${record.serverNames[0] ?? ''}:${String(record.ports.https)}/api/health`;
  const result = tool(
    win32.join(programDir, 'node', 'node.exe'),
    [win32.join(programDir, 'setup', 'services.ts'), 'wait-health', url],
    120_000,
  );
  return { status: result.status, out: result.out };
}

/** Waits for `check` to hold, up to `ms`; its last answer. */
async function waitFor<T>(check: () => T | Promise<T>, ok: (value: T) => boolean, ms: number) {
  const until = Date.now() + ms;
  let value = await check();
  while (!ok(value) && Date.now() < until) {
    await new Promise((done) => setTimeout(done, 1_000));
    value = await check();
  }
  return value;
}

/** The services' own logs, for a failure's message. */
function serviceLogs(): string {
  const lines: string[] = [];
  for (const id of SERVICE_IDS) {
    const dir = win32.join(dataDir, 'logs', id);
    if (!existsSync(dir)) {
      lines.push(`--- ${id}: no logs`);
      continue;
    }
    for (const name of readdirSync(dir)) {
      try {
        lines.push(`--- ${id}\\${name}`, readFileSync(win32.join(dir, name), 'utf8').slice(-3_000));
      } catch (error) {
        lines.push(`--- ${id}\\${name}: ${String(error)}`);
      }
    }
  }
  return lines.join('\n');
}

/** What an api call answered: its status, its text, and its JSON (null when it had none). */
interface Answered {
  status: number;
  text: string;
  json: unknown;
}

/**
 * A plain client for the installed Rampart's api on loopback, as a browser behind Caddy uses
 * it: it keeps the cookies the api sets, and sends the session's CSRF token on writes.
 */
function loopbackApi(port: number) {
  const base = `http://127.0.0.1:${String(port)}`;
  const cookies = new Map<string, string>();
  let csrf = '';
  return async (method: 'GET' | 'POST', path: string, body?: unknown): Promise<Answered> => {
    const headers: Record<string, string> = {};
    if (cookies.size > 0) {
      headers.cookie = [...cookies].map(([name, value]) => `${name}=${value}`).join('; ');
    }
    if (method !== 'GET' && csrf !== '') headers[CSRF_HEADER] = csrf;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const response = await fetch(`${base}${path}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(120_000),
    });
    for (const line of response.headers.getSetCookie()) {
      const pair = line.split(';')[0] ?? '';
      const at = pair.indexOf('=');
      if (at > 0) cookies.set(pair.slice(0, at).trim(), pair.slice(at + 1).trim());
    }
    const text = await response.text();
    let json: unknown;
    try {
      json = text === '' ? null : JSON.parse(text);
    } catch {
      json = null;
    }
    const token = sessionResponseSchema.safeParse(json);
    if (token.success && token.data.csrfToken !== null) csrf = token.data.csrfToken;
    return { status: response.status, text, json };
  };
}

describe('Setup.exe on a CI runner', () => {
  // Throws outside a CI windows runner when RAMPART_SETUP_DIR is set: the file fails here,
  // before any check below has run anything.
  const setupDir = setupDirFor(process.env, process.platform);
  if (setupDir === null) {
    it.skip('needs RAMPART_SETUP_DIR on a CI windows runner', () => undefined);
    return;
  }
  const logDir = mkdtempSync(join(tmpdir(), 'rampart-setup-logs-'));
  /** What listens on port 80 before any check installs anything: the runner's own, if any. */
  let portEightyBefore: string[] = [];
  beforeAll(() => {
    portEightyBefore = sockets()
      .filter(({ port }) => port === 80)
      .map((socket) => `${socket.protocol} ${socket.local}:80 pid ${String(socket.pid)}`)
      .sort();
  });
  // Version 2 is the one these checks install; version 1, an older one, is refused over it.
  const RELEASE = 'Rampart-Setup-2';
  const OLDER = 'Rampart-Setup-1';
  const failAt = (step: string) => `Rampart-Setup-2-fail-${step}`;
  const sentinelFile = win32.join(dataDir, 'files', 'n2-sentinel.txt');
  let runs = 0;
  /** The sentinel the Repair test writes, which the uninstall test finds again. */
  let sentinel = '';

  /** Runs a Setup.exe silently; its exit code and its log. */
  function runSetup(name: string) {
    runs += 1;
    const log = win32.join(logDir, `setup-${String(runs)}-${name}.log`);
    const result = tool(
      win32.join(setupDir ?? '', `${name}.exe`),
      ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', `/LOG=${log}`],
      900_000,
    );
    const text = existsSync(log) ? readFileSync(log, 'utf8') : '(no log)';
    return { status: result.status, error: result.error, log: text };
  }

  function expectSetupOk(result: ReturnType<typeof runSetup>) {
    expect(result.error).toBeUndefined();
    expect(result.status, `${result.log.slice(-8_000)}\n${serviceLogs()}`).toBe(0);
  }

  async function expectServing() {
    const states = await waitFor(
      allStates,
      (value) => value.every((state) => state === 'running'),
      120_000,
    );
    expect(states, serviceLogs()).toEqual(['running', 'running', 'running']);
    const health = httpsHealth();
    expect(health.status, `${health.out}\n${serviceLogs()}`).toBe(0);
  }

  async function uninstall() {
    runs += 1;
    const log = win32.join(logDir, `uninstall-${String(runs)}.log`);
    const result = tool(
      win32.join(programDir, 'unins000.exe'),
      ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', `/LOG=${log}`],
      900_000,
    );
    expect(result.status, result.out).toBe(0);
    // The uninstaller hands over to a copy of itself in the temp folder and may return first.
    await waitFor(
      () => existsSync(programDir) || regValue(uninstallKey, 'DisplayName') !== null,
      (left) => !left,
      300_000,
    );
    return existsSync(log) ? readFileSync(log, 'utf8') : '(no log)';
  }

  it('Setup.exe ships with its SHA-256', () => {
    const names = readdirSync(setupDir).sort();
    const builds = [failAt('acl'), failAt('health'), RELEASE, OLDER];
    expect(names).toEqual(builds.flatMap((name) => [`${name}.exe`, `${name}.exe.sha256`]).sort());
    for (const name of builds) {
      const exe = win32.join(setupDir, `${name}.exe`);
      const sum = createHash('sha256').update(readFileSync(exe)).digest('hex');
      // sha256sum's format, so `sha256sum -c` and Get-FileHash both check it.
      expect(readFileSync(`${exe}.sha256`, 'utf8')).toBe(`${sum}  ${name}.exe\n`);
    }
  });

  it('a failed Setup leaves Rampart as it found it', { timeout: 1_800_000 }, async () => {
    // A clean runner: nothing of Rampart's yet.
    expect(allStates()).toEqual(['missing', 'missing', 'missing']);
    expect(rampartUninstallEntries()).toEqual([]);
    expect(existsSync(dataDir)).toBe(false);
    expect(firewallRule()).toBeNull();
    expect(restoreTask()).toBeNull();

    // A first install that fails at its last step, after the rule and the root were added.
    const failed = runSetup(failAt('health'));
    expect(failed.status, failed.log.slice(-8_000)).not.toBe(0);
    expect(failed.log).toContain('Step: firewall');
    expect(failed.log).toContain('Test build: Setup stops at health');
    // Inno itself rolled the install back, and never saved it.
    expect(failed.log).toContain('Rolling back changes.');
    expect(failed.log).not.toContain('Installation process succeeded.');
    // No service, no rule, no root and no program folder; the data folder stays.
    expect(await waitFor(allStates, (s) => s.every((x) => x === 'missing'), 120_000)).toEqual([
      'missing',
      'missing',
      'missing',
    ]);
    expect(firewallRule()).toBeNull();
    expect(restoreTask(), 'the task the failed install registered').toBeNull();
    const caddyRoot = win32.join(dataDir, 'caddy', 'pki', 'authorities', 'local', 'root.crt');
    expect(existsSync(caddyRoot), 'Caddy made its root before the failure').toBe(true);
    expect(inRootStore(sha1Of(caddyRoot))).toBe(false);
    expect(installRecord().root).toBeUndefined();
    expect(existsSync(programDir), failed.log.slice(-4_000)).toBe(false);
    expect(rampartUninstallEntries()).toEqual([]);
    for (const path of shortcuts) expect(existsSync(path), path).toBe(false);
    expect(existsSync(win32.join(dataDir, 'data', 'PG_VERSION'))).toBe(true);

    // A retry succeeds, on the data the failed install left.
    expectSetupOk(runSetup(RELEASE));
    await expectServing();
    expectOneUninstallEntry('2');

    // A Repair that fails after it stopped every service starts each one again.
    const before = installRecord();
    const repair = runSetup(failAt('acl'));
    expect(repair.status, repair.log.slice(-8_000)).not.toBe(0);
    expect(repair.log).toContain('Test build: Setup stops at acl');
    expect(repair.log).toContain('Rolling back changes.');
    expect(repair.log).not.toContain('Installation process succeeded.');
    expect(repair.log.indexOf('Stopping RampartCaddy')).toBeGreaterThan(-1);
    expect(repair.log.indexOf('Stopping RampartCaddy')).toBeLessThan(
      repair.log.indexOf('Step: vcredist'),
    );
    await expectServing();
    expectOneUninstallEntry('2');
    expect(installRecord().ports).toEqual(before.ports);
  });

  it('install: three services, HTTPS, firewall, trust', { timeout: 600_000 }, async () => {
    await expectServing();
    // Three services that start with Windows, each as its own virtual account; Rampart after
    // its database.
    for (const id of SERVICE_IDS) {
      const config = serviceConfig(id);
      expect(config.start, id).toMatch(/^2\s+AUTO_START$/);
      expect(config.account.toLowerCase(), id).toBe(`nt service\\${id.toLowerCase()}`);
    }
    expect(serviceConfig('Rampart').depends).toBe('RampartPostgres');

    // install.json, as the contract has it.
    const record = installRecord();
    expect(Object.keys(record).sort()).toEqual([
      'dataDir',
      'database',
      'ports',
      'root',
      'schema',
      'serverNames',
      'version',
    ]);
    expect(record).toMatchObject({
      schema: 1,
      dataDir,
      version: '2',
      database: { name: 'rampart', owner: 'rampart_owner', app: 'rampart_app' },
    });
    expect(Number.isNaN(Date.parse(record.database.createdAt))).toBe(false);
    expect([443, 8443, 9443, 10443]).toContain(record.ports.https);
    expect(record.ports.app).toBeGreaterThanOrEqual(41080);
    expect(record.ports.app).toBeLessThanOrEqual(41099);
    expect(record.ports.postgres).toBeGreaterThanOrEqual(41180);
    expect(record.ports.postgres).toBeLessThanOrEqual(41199);
    expect(record.serverNames[0]?.toLowerCase()).toBe(hostname().toLowerCase());
    for (const name of record.serverNames) expect(isServerName(name), name).toBe(true);

    // The root: in LocalMachine's Root store, the same one Caddy serves and config\trust holds.
    const trusted = win32.join(dataDir, 'config', 'trust', 'root.crt');
    expect(sha1Of(trusted)).toBe(record.root?.sha1);
    expect(inRootStore(record.root?.sha1 ?? '')).toBe(true);

    // The firewall rule and what listens are read back by the checks after this one.

    // The data folder's ACLs are exactly the contract's, for the three real accounts.
    const me = /"(S-1-[\d-]+)"\s*$/.exec(
      tool(system32('whoami.exe'), ['/user', '/fo', 'csv', '/nh']).out.trim(),
    )?.[1];
    const accounts = {
      administrators: ADMINISTRATORS,
      rampart: virtualAccountSid('Rampart'),
      postgres: virtualAccountSid('RampartPostgres'),
      caddy: virtualAccountSid('RampartCaddy'),
    };
    for (const { path, grants } of folderAcls(accounts)) {
      const full = path === '.' ? dataDir : win32.join(dataDir, path);
      const dacl = parseDacl(readSddl(full, runAclTool), me ?? '');
      expect(dacl, path).not.toBeNull();
      if (dacl !== null) expect(aclProblems(dacl, grants), path).toEqual([]);
    }
    // The key and the database password are locked to Rampart's own account: what
    // checkKeyFileLocked says when that account asks (whoami is all it asks about the account).
    for (const file of [
      win32.join(dataDir, 'key', 'rampart-secret.key'),
      PASSWORD_FILES[0] ?? '',
    ]) {
      expect(checkKeyFileLocked(file, asRampart), file).toEqual({ ok: true });
    }

    // The restore task: SYSTEM runs it, only when started, by its one fixed command.
    const task = restoreTask() ?? '(no task)';
    expect(task).toContain('<UserId>S-1-5-18</UserId>');
    expect(task).not.toMatch(/<(?:Time|Boot|Logon|Calendar)Trigger>/);
    expect(task.toLowerCase()).toContain(
      win32.join(programDir, 'setup', 'restore.ts').toLowerCase(),
    );

    // The Start menu and desktop shortcuts open Rampart's address.
    const address = `https://${record.serverNames[0] ?? ''}${record.ports.https === 443 ? '' : `:${String(record.ports.https)}`}`;
    for (const path of shortcuts) {
      expect(existsSync(path), path).toBe(true);
      expect(readFileSync(path, 'utf8'), path).toMatch(
        new RegExp(`^URL=${address.replace(/[.]/g, '\\.')}/?\\r?$`, 'mi'),
      );
    }
  });

  // The network edge (sprint beta-safety): what listens, who Postgres lets in, the firewall rule
  // as Windows reads it back, and pages over HTTPS alone, on the install the checks above made.
  it("only Caddy's HTTPS port listens beyond this computer", { timeout: 300_000 }, async () => {
    await expectServing();
    const record = installRecord();
    const https = record.ports.https;
    const paths = new Map(processes().map(({ pid, path }) => [pid, path.toLowerCase()]));
    const programOf = (socket: Socket) => paths.get(socket.pid) ?? `(pid ${String(socket.pid)})`;
    const shown = (socket: Socket) =>
      `${socket.protocol} ${socket.local}:${String(socket.port)} ${programOf(socket) || `pid ${String(socket.pid)}`}`;
    const all = sockets();
    // Every socket of a process run from the program folder, TCP and UDP, IPv4 and IPv6.
    const ours = all.filter((socket) =>
      programOf(socket).startsWith(`${programDir.toLowerCase()}\\`),
    );
    const caddyExe = win32.join(programDir, 'caddy', 'caddy.exe').toLowerCase();
    const loopback = (local: string) => local === '127.0.0.1' || local === '[::1]';
    const caddyHttps = (socket: Socket) =>
      socket.protocol === 'TCP' && programOf(socket) === caddyExe && socket.port === https;

    // Beyond loopback, only Caddy's TCP on the HTTPS port, and it does listen there.
    const beyond = ours.filter((socket) => !loopback(socket.local));
    expect(beyond.filter((socket) => !caddyHttps(socket)).map(shown)).toEqual([]);
    expect(beyond.filter(caddyHttps).length, all.map(shown).join('\n')).toBeGreaterThan(0);
    // Caddy has nothing else open, on loopback either: no admin endpoint, and no UDP (HTTP/3 off).
    expect(
      ours.filter((socket) => programOf(socket) === caddyExe && !caddyHttps(socket)).map(shown),
    ).toEqual([]);
    // No process at all has UDP on the HTTPS port, and nothing listens on port 80.
    expect(
      all.filter((socket) => socket.protocol === 'UDP' && socket.port === https).map(shown),
    ).toEqual([]);
    // Port 80: nothing of Rampart's, and nothing that wasn't there before any install. (Windows
    // itself, pid 4, can hold it for http.sys on a runner, as it can on a shop's PC.)
    expect(ours.filter((socket) => socket.port === 80).map(shown)).toEqual([]);
    expect(
      all
        .filter(({ port }) => port === 80)
        .map((socket) => `${socket.protocol} ${socket.local}:80 pid ${String(socket.pid)}`)
        .sort(),
    ).toEqual(portEightyBefore);
    // Rampart and its database are there, on loopback.
    const listening = (program: string) =>
      ours
        .filter((socket) => socket.protocol === 'TCP' && programOf(socket).endsWith(program))
        .map(({ port }) => port);
    expect(listening('node\\node.exe')).toContain(record.ports.app);
    expect(listening('pgsql\\bin\\postgres.exe')).toContain(record.ports.postgres);
  });

  it('Postgres takes logins from this computer only', { timeout: 300_000 }, async () => {
    await expectServing();
    expect(psql('show listen_addresses')).toBe('127.0.0.1');
    // pg_hba.conf, as Setup wrote it and as Postgres loaded it: loopback, by password, alone.
    const hba = readFileSync(win32.join(dataDir, 'data', 'pg_hba.conf'), 'utf8')
      .split(/\r?\n/)
      .map((line) => line.trim().split(/\s+/).join(' '))
      .filter((line) => line !== '' && !line.startsWith('#'));
    expect(hba).toEqual([
      'host all all 127.0.0.1/32 scram-sha-256',
      'host all all ::1/128 scram-sha-256',
    ]);
    const loaded = psql(
      "select type, array_to_string(database, ','), array_to_string(user_name, ','), address, " +
        "netmask, auth_method, coalesce(error, '') from pg_hba_file_rules order by line_number",
    );
    expect(loaded.split(/\r?\n/)).toEqual([
      'host|all|all|127.0.0.1|255.255.255.255|scram-sha-256|',
      'host|all|all|::1|ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff|scram-sha-256|',
    ]);

    // The superuser, with its own password, from each of the runner's own addresses that aren't
    // loopback: refused before any password is asked, since nothing listens there.
    const own = Object.values(networkInterfaces())
      .flatMap((list) => list ?? [])
      .filter(({ internal, family, address }) => {
        return !internal && (family === 'IPv4' || !/^fe80:/i.test(address));
      })
      .map(({ address }) => address);
    expect(
      own.filter((address) => /^\d+\.\d+\.\d+\.\d+$/.test(address)),
      JSON.stringify(networkInterfaces()),
    ).not.toEqual([]);
    for (const address of own) {
      const tried = psqlAt(address, 'select 1');
      expect(tried.status, `${address}: ${tried.out}`).not.toBe(0);
      expect(tried.out, address).toMatch(/refused/i);
    }
    // The same login on loopback works: the refusals were the address alone.
    expect(psql('select 1')).toBe('1');
  });

  it(
    'the firewall rule is TCP on the HTTPS port for Caddy, private, local subnet only',
    { timeout: 300_000 },
    () => {
      const caddyExe = win32.join(programDir, 'caddy', 'caddy.exe');
      const rules = rampartFirewallRules(caddyExe);
      // One rule, by its name or for caddy.exe under any name, and it is exactly this.
      expect(
        rules.map((rule) => ({ ...rule, name: '', program: rule.program.toLowerCase() })),
      ).toEqual([
        {
          name: '',
          displayName: RULE,
          enabled: 'True',
          direction: 'Inbound',
          action: 'Allow',
          profile: 'Private',
          protocol: 'TCP',
          localPort: String(installRecord().ports.https),
          remoteAddress: 'LocalSubnet',
          program: caddyExe.toLowerCase(),
        },
      ]);
      // So no rule of Rampart's lets in a public network.
      expect(rules.filter(({ profile }) => /Public|Any/i.test(profile))).toEqual([]);
    },
  );

  it(
    'pages answer only over HTTPS, and the offline page carries the headers',
    { timeout: 600_000 },
    async () => {
      await expectServing();
      const record = installRecord();
      const https = record.ports.https;
      const address = `https://${record.serverNames[0] ?? ''}${https === 443 ? '' : `:${String(https)}`}`;
      const plain = `http://127.0.0.1:${String(record.ports.app)}`;

      // A page over plain http on the app port is sent to the https address, path and query kept.
      for (const method of ['GET', 'HEAD'] as const) {
        const answer = await plainHttp(`${plain}/status?from=plain`, method);
        expect(answer.status, method).toBe(308);
        expect(answer.location, method).toBe(`${address}/status?from=plain`);
      }
      // The api on loopback still answers over plain http, for Setup and the restore task.
      expect((await plainHttp(`${plain}/api/health`, 'GET')).status).toBe(200);

      // Through Caddy the page answers, each of the app's headers once, and nothing names Caddy.
      const page = viaCaddy('/status');
      expect(page.status, page.body).toBe(200);
      const appHeaders: Record<string, string> = {
        'content-security-policy':
          "default-src 'self'; base-uri 'none'; connect-src 'self'; font-src 'self'; " +
          "form-action 'self'; frame-ancestors 'none'; img-src 'self'; object-src 'none'; " +
          "script-src 'self'; script-src-attr 'none'; style-src 'self'; upgrade-insecure-requests",
        'strict-transport-security': 'max-age=31536000; includeSubDomains',
        'x-content-type-options': 'nosniff',
        'x-frame-options': 'DENY',
        'referrer-policy': 'no-referrer',
        'permissions-policy': PERMISSIONS_POLICY,
      };
      for (const [name, value] of Object.entries(appHeaders)) {
        expect(headerValues(page, name), name).toEqual([value]);
      }
      for (const name of NEVER_SENT) expect(headerValues(page, name), name).toEqual([]);

      // With Rampart stopped, Caddy answers with its own page, under its own headers: the CSP
      // lets in only the page's one style block, by the hash of the page as installed.
      const offline = readFileSync(
        win32.join(programDir, 'caddy', 'offline', 'index.html'),
        'utf8',
      );
      const styles = [...offline.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi)];
      expect(styles.length).toBe(1);
      const styleHash = createHash('sha256')
        .update(styles[0]?.[1] ?? '', 'utf8')
        .digest('base64');
      const stopped = tool(system32('sc.exe'), ['stop', 'Rampart']);
      try {
        expect(stopped.status, stopped.out).toBe(0);
        expect(
          await waitFor(
            () => serviceState('Rampart'),
            (state) => state === 'stopped',
            120_000,
          ),
        ).toBe('stopped');
        const down = viaCaddy('/status');
        expect(down.status, down.body.slice(0, 2_000)).toBe(502);
        expect(down.body).toBe(offline);
        const offlineHeaders: Record<string, string> = {
          'content-security-policy': `default-src 'none'; style-src 'sha256-${styleHash}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
          'strict-transport-security': 'max-age=31536000; includeSubDomains',
          'x-content-type-options': 'nosniff',
          'x-frame-options': 'DENY',
          'referrer-policy': 'no-referrer',
          'permissions-policy': PERMISSIONS_POLICY,
          'cache-control': 'no-store',
        };
        for (const [name, value] of Object.entries(offlineHeaders)) {
          expect(headerValues(down, name), name).toEqual([value]);
        }
        for (const name of NEVER_SENT) expect(headerValues(down, name), name).toEqual([]);
      } finally {
        // Started again whatever the checks found, for the checks after this one.
        tool(system32('sc.exe'), ['start', 'Rampart']);
      }
      await expectServing();
    },
  );

  it('the key file stays locked after install and Repair', { timeout: 1_800_000 }, async () => {
    await expectServing();
    const key = win32.join(dataDir, 'key', 'rampart-secret.key');
    const expectLocked = (when: string) => {
      expect(keyAclProblems(key), when).toEqual([]);
      expect(checkKeyFileLocked(key, asRampart), when).toEqual({ ok: true });
    };
    // Compared by hash: the key itself never reaches a message.
    const keyHash = () => createHash('sha256').update(readFileSync(key)).digest('hex');
    expectLocked('after install');
    const before = keyHash();

    expectSetupOk(runSetup(RELEASE));
    await expectServing();
    expectLocked('after a Repair');
    expect(keyHash()).toBe(before);
  });

  // The status page's PC checks, as a shop gets them: the installed Rampart runs the probe itself,
  // as NT SERVICE\Rampart in session 0, with no admin rights and a service account whose
  // PowerShell has never run before. Each part answers inside its own limit, honestly.
  it(
    'the status page checks this computer as the Rampart service',
    { timeout: 600_000 },
    async () => {
      await expectServing();
      expect(serviceConfig('Rampart').account.toLowerCase()).toBe('nt service\\rampart');
      const api = loopbackApi(installRecord().ports.app);

      // The first admin, with two-step sign-in, through the api.
      const setup = await api('POST', '/api/setup', {
        email: 'status-check@example.com',
        displayName: 'Status check',
        password: `Status-${randomBytes(12).toString('hex')}`,
      });
      expect(setup.status, setup.text).toBe(201);
      const enroll = await api('POST', '/api/session/mfa/enroll');
      expect(enroll.status, enroll.text).toBe(200);
      const { secret } = mfaEnrollmentResponseSchema.parse(enroll.json);
      const confirm = await api('POST', '/api/session/mfa/enroll/confirm', {
        code: totpAt(base32Decode(secret), new Date()),
      });
      expect(confirm.status, confirm.text).toBe(200);

      // The status page's own request: the probe runs now, in the service, for the first time.
      const started = Date.now();
      const answered = await api('GET', '/api/ops/status?fresh=true');
      const took = Date.now() - started;
      expect(answered.status, answered.text).toBe(200);
      const { checks } = statusResponseSchema.parse(answered.json);
      const shown = JSON.stringify(checks);
      // Both parts answered inside their own limit: none was stopped, failed or garbled.
      expect(took, shown).toBeLessThan(PART_TIMEOUT_MS);
      expect(shown).not.toMatch(/took longer|couldn.t run|can.t be read/i);
      const network = checks.find((check) => check.id === 'network');
      const disk = checks.find((check) => check.id === 'disk-encrypted');

      // What this runner's administrator reads, by the same probe, to hold the service's answer to.
      const drive = driveLetterOf(dataDir) ?? 'C';
      const own = probeChecks(await runProbeParts(drive, process.env, AbortSignal.timeout(60_000)));
      // The network is read the same way as the service: the runner's own GO or NO GO.
      expect(['go', 'nogo'], shown).toContain(network?.state);
      expect(network?.state, shown).toBe(own.network.state);
      // BitLocker: the service never says GO where the administrator reads the disk as not
      // encrypted, and its — names the value Windows gave, for the IT helper.
      if (own['disk-encrypted'].state !== 'go') expect(disk?.state, shown).not.toBe('go');
      if (disk?.state === 'na') {
        expect(disk.details.join('\n'), shown).toMatch(/BitLocker protection: /);
      }
    },
  );

  it('Rampart comes back after its database and after a crash', { timeout: 900_000 }, async () => {
    await expectServing();
    // Its database's service dies with every process in it; Windows starts it again.
    const database = servicePid('RampartPostgres');
    expect(database).toBeGreaterThan(0);
    // Postgres's own children may already be gone, or be closing, when taskkill reaches them, so
    // its exit code isn't the measure: the service's own process is.
    const killed = tool(system32('taskkill.exe'), ['/F', '/T', '/PID', String(database)]);
    expect(killed.out).toMatch(
      new RegExp(
        `SUCCESS: The process with PID ${String(database)} \\(child process of PID \\d+\\) has been terminated`,
      ),
    );
    const back = await waitFor(
      () => servicePid('RampartPostgres'),
      (pid) => pid > 0 && pid !== database,
      180_000,
    );
    expect(back, serviceLogs()).not.toBe(database);
    expect(
      (await waitFor(httpsHealth, (result) => result.status === 0, 300_000)).status,
      serviceLogs(),
    ).toBe(0);

    // Rampart's own node process is killed; WinSW exits with it, and Windows starts it again.
    const wrapper = servicePid('Rampart');
    const node = processes(wrapper).find(({ path }) => path.toLowerCase().endsWith('node.exe'));
    expect(node, `no node.exe under ${String(wrapper)}`).toBeDefined();
    const crashed = tool(system32('taskkill.exe'), ['/F', '/PID', String(node?.pid)]);
    expect(crashed.status, crashed.out).toBe(0);
    const again = await waitFor(
      () => servicePid('Rampart'),
      (pid) => pid > 0 && pid !== wrapper,
      180_000,
    );
    expect(again, serviceLogs()).not.toBe(wrapper);
    expect(
      (await waitFor(httpsHealth, (result) => result.status === 0, 300_000)).status,
      serviceLogs(),
    ).toBe(0);
  });

  it('Repair changes no data and restarts everything', { timeout: 1_800_000 }, async () => {
    await expectServing();
    // A row in Rampart's database and a file in its folder.
    sentinel = randomBytes(16).toString('hex');
    psql(
      `insert into ops_settings (key, value, updated_at) values ('n2-sentinel', '"${sentinel}"', '2026-01-01T00:00:00.000Z')`,
    );
    writeFileSync(sentinelFile, sentinel);
    const before = {
      record: installRecord(),
      passwords: PASSWORD_FILES.map((file) => readFileSync(file)),
      root: readFileSync(win32.join(dataDir, 'config', 'trust', 'root.crt')),
      pids: SERVICE_IDS.map(servicePid),
    };

    // A Repair over the running install: every service stopped first, dependents first, before
    // any step (so ports pick finds Rampart's own ports free), and every port kept.
    const repair = runSetup(RELEASE);
    expectSetupOk(repair);
    const at = (line: string) => repair.log.indexOf(line);
    expect(at('Stopping RampartCaddy')).toBeGreaterThan(-1);
    expect(at('Stopping RampartCaddy')).toBeLessThan(at('Stopping Rampart\r'));
    expect(at('Stopping RampartPostgres')).toBeGreaterThan(at('Stopping Rampart\r'));
    expect(at('Stopping RampartPostgres')).toBeLessThan(at('Step: ports'));
    await expectServing();
    const after = installRecord();
    expect(after.ports).toEqual(before.record.ports);
    expect(after).toEqual(before.record);
    expect(PASSWORD_FILES.map((file) => readFileSync(file))).toEqual(before.passwords);
    expect(readFileSync(win32.join(dataDir, 'config', 'trust', 'root.crt'))).toEqual(before.root);
    expect(inRootStore(after.root?.sha1 ?? '')).toBe(true);
    expect(psql("select value from ops_settings where key = 'n2-sentinel'")).toBe(`"${sentinel}"`);
    expect(readFileSync(sentinelFile, 'utf8')).toBe(sentinel);
    // Restarted: each service is a new process.
    const pids = SERVICE_IDS.map(servicePid);
    for (const [index, pid] of pids.entries())
      expect(pid, SERVICE_IDS[index]).not.toBe(before.pids[index]);
    expectOneUninstallEntry('2');

    // A deleted app password file is made again, locked, and Rampart starts on it.
    const appPassword = PASSWORD_FILES[0] ?? '';
    rmSync(appPassword);
    expectSetupOk(runSetup(RELEASE));
    expect(existsSync(appPassword)).toBe(true);
    expect(readFileSync(appPassword)).not.toEqual(before.passwords[0]);
    await expectServing();
    expect(PASSWORD_FILES.slice(1).map((file) => readFileSync(file))).toEqual(
      before.passwords.slice(1),
    );
    expect(psql("select value from ops_settings where key = 'n2-sentinel'")).toBe(`"${sentinel}"`);
    expect(installRecord().ports).toEqual(before.record.ports);
  });

  it('another version refuses and changes nothing', { timeout: 900_000 }, async () => {
    await expectServing();
    const before = {
      pids: SERVICE_IDS.map(servicePid),
      record: readFileSync(installFile),
      version: readFileSync(win32.join(programDir, 'VERSION')),
    };
    // An older Setup never goes back over a newer Rampart: it stops before anything changes.
    const result = runSetup(OLDER);
    expect(result.status, result.log.slice(-4_000)).not.toBe(0);
    expect(result.log).toContain('Rampart 2 is installed, and this Setup is 1: changing nothing');
    expect(result.log).not.toContain('update.ts');
    // Nothing was stopped, replaced or written; version 2 still serves.
    expect(SERVICE_IDS.map(servicePid)).toEqual(before.pids);
    expect(readFileSync(installFile)).toEqual(before.record);
    expect(readFileSync(win32.join(programDir, 'VERSION'))).toEqual(before.version);
    expectOneUninstallEntry('2');
    await expectServing();
  });

  it('uninstall keeps the data and a reinstall finds it', { timeout: 1_800_000 }, async () => {
    await expectServing();
    const record = installRecord();
    const sha1 = record.root?.sha1 ?? '';
    const passwords = PASSWORD_FILES.map((file) => readFileSync(file));
    expect(inRootStore(sha1)).toBe(true);

    const log = await uninstall();
    // The services, the rule, the root, the program folder and the shortcuts go.
    expect(await waitFor(allStates, (s) => s.every((x) => x === 'missing'), 120_000), log).toEqual([
      'missing',
      'missing',
      'missing',
    ]);
    expect(firewallRule(), log).toBeNull();
    expect(restoreTask(), log).toBeNull();
    expect(inRootStore(sha1), log).toBe(false);
    expect(existsSync(programDir), log).toBe(false);
    for (const path of shortcuts) expect(existsSync(path), path).toBe(false);
    expect(rampartUninstallEntries()).toEqual([]);
    // The data folder and its record stay.
    expect(regValue(rampartKey, 'DataDir')).toBe(dataDir);
    expect(PASSWORD_FILES.map((file) => readFileSync(file))).toEqual(passwords);
    expect(readFileSync(sentinelFile, 'utf8')).toBe(sentinel);
    expect(existsSync(win32.join(dataDir, 'data', 'PG_VERSION'))).toBe(true);
    expect(installRecord().database).toEqual(record.database);

    // A reinstall serves the same data, on the same ports, trusting the same root again.
    expectSetupOk(runSetup(RELEASE));
    await expectServing();
    expect(psql("select value from ops_settings where key = 'n2-sentinel'")).toBe(`"${sentinel}"`);
    const again = installRecord();
    expect(again.ports).toEqual(record.ports);
    expect(again.database).toEqual(record.database);
    expect(again.root?.sha1).toBe(sha1);
    expect(inRootStore(sha1)).toBe(true);
    expect(PASSWORD_FILES.map((file) => readFileSync(file))).toEqual(passwords);
  });
});
