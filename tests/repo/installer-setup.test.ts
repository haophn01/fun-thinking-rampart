// Setup.exe (installer/inno/Rampart.iss), its three services (installer/services/), Setup's
// services.ts step and build-setup.ts.
//
// Everything above "The install checks" runs everywhere (the service waits and files on Windows
// only). The install checks run Setup.exe for real: they register Windows services, add a
// firewall rule and trust a root, so they run only on a CI windows runner (CI=true,
// RUNNER_OS=Windows) with RAMPART_SETUP_DIR set to the folder build-setup.ts wrote the Setup.exe
// files into (pod-ci.yml's package job). With RAMPART_SETUP_DIR set anywhere else they fail
// before anything runs: nothing installs on a developer's machine.
import { createServer as createHttpServer, type Server } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { getCACertificates } from 'node:tls';
import { afterEach, describe, expect, it } from 'vitest';
import { bannedWordsIn } from '../../apps/api/src/contract/ops.ts';
import { loopbackInterceptor, selfSignedCertificate } from '../../e2e/helpers/tls.ts';
import type { ToolResult } from '../../installer/setup/run.ts';
import { runServices, SERVICE_IDS, type ServicesDeps } from '../../installer/setup/services.ts';

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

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
