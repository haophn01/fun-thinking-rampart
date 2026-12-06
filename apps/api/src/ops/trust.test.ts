import { createHash, X509Certificate } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  TRUST_ROOT_URL,
  TRUST_WINDOWS_URL,
  errorEnvelopeSchema,
  trustResponseSchema,
  type TrustResponse,
} from '../contract';
import { ADMIN, createHarness, type Client, type Harness } from '../testing/harness';
import { suiteTempDir } from '../testing/temp-dir';

const tempDir = suiteTempDir();

const TRUST = '/api/ops/trust';

/** A self-signed CA (P-256, CA TRUE), made once with `e2e/helpers/tls.ts`. Public part only. */
const ROOT = `-----BEGIN CERTIFICATE-----
MIIBTzCB9qADAgECAhB2BQBjPB48vy2pJrZ3JboFMAoGCCqGSM49BAMCMBcxFTAT
BgNVBAMMDDE5Mi4xNjguMS4yMDAeFw0yNjExMzAwMzQzMzNaFw0zNjExMjcwNDQz
MzNaMBcxFTATBgNVBAMMDDE5Mi4xNjguMS4yMDBZMBMGByqGSM49AgEGCCqGSM49
AwEHA0IABMo7nJcDDbmzuLL4OkhK24SiDDuEbXeYDPQEb/Na860Aq0+W7Nny1w8l
IDdyJ+y23pqFRAGgvXqq89vo/EUyLjujJDAiMA8GA1UdEwEB/wQFMAMBAf8wDwYD
VR0RBAgwBocEwKgBFDAKBggqhkjOPQQDAgNIADBFAiB9Lg3bhYvnmU/zQSwfVprZ
QC8ClMyNnU3NrNye7XbiqwIhAKStCvvsmFFEHlHT1Dcs4jXwGw6FIQaN3RaHucId
TpHx
-----END CERTIFICATE-----
`;

/** A certificate that is no CA (basicConstraints CA:FALSE), from M1's tests. */
const NOT_A_CA = `-----BEGIN CERTIFICATE-----
MIIBhDCCASqgAwIBAgIUCWri48ez33D3gLiSas5Nie366KgwCgYIKoZIzj0EAwIw
GzEZMBcGA1UEAwwQbm90LWEtY2EuZXhhbXBsZTAeFw0yNjExMzAwMzE0MTFaFw0z
NjExMjcwMzE0MTFaMBsxGTAXBgNVBAMMEG5vdC1hLWNhLmV4YW1wbGUwWTATBgcq
hkjOPQIBBggqhkjOPQMBBwNCAAQmpX1XQUVusAvMJOnz5+5UAjeN4ZgiqXu7GKpS
q5SfYMHWyuIpGvME6Z6515/oIB/xZsWAxxGk90Y+wB4AhNs6o0wwSjAMBgNVHRMB
Af8EAjAAMBsGA1UdEQQUMBKCEG5vdC1hLWNhLmV4YW1wbGUwHQYDVR0OBBYEFHHL
vulOGrnrfO+TWYY159Qr1OxzMAoGCCqGSM49BAMCA0gAMEUCIQDNCkatShxy6tW7
85KAwEuUPLpZOKqVhHf18D2tuftTfgIgKxZu6/R8pk2x0sb0A/X4ACtkBAQ4Ccv2
yPRhKG1rHLE=
-----END CERTIFICATE-----
`;

const CARL = {
  email: 'carl@example.com',
  displayName: 'Carl Contributor',
  role: 'contributor',
  password: 'contributor password',
} as const;

const SHOP_NAMES = ['SHOP-PC', 'shop-pc.local', '192.168.1.20'];

const harnesses: Harness[] = [];
let root = '';
let folders = 0;

beforeAll(() => {
  root = tempDir('trust');
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

afterEach(async () => {
  for (const made of harnesses.splice(0)) await made.close();
});

interface Folder {
  dir: string;
  /** Writes install.json: Setup's keys, with `record` over them; `null` writes no file. */
  install(record?: Record<string, unknown> | null): void;
  /** Writes `config\trust\root.crt` as given; `null` removes it. */
  root(text: string | null): void;
}

function dataFolder(): Folder {
  folders += 1;
  const dir = join(root, `data-${String(folders)}`);
  mkdirSync(join(dir, 'config', 'trust'), { recursive: true });
  const installPath = join(dir, 'config', 'install.json');
  const rootPath = join(dir, 'config', 'trust', 'root.crt');
  const folder: Folder = {
    dir,
    install(record = {}) {
      if (record === null) {
        rmSync(installPath, { force: true });
        return;
      }
      writeFileSync(
        installPath,
        JSON.stringify({
          schema: 1,
          dataDir: dir,
          version: '1.0.0',
          ports: { https: 443, app: 41080, postgres: 41180 },
          serverNames: SHOP_NAMES,
          root: { sha1: sha1Of(ROOT), sha256: sha256Of(ROOT) },
          ...record,
        }),
      );
    },
    root(text) {
      if (text === null) rmSync(rootPath, { force: true });
      else writeFileSync(rootPath, text);
    },
  };
  folder.install();
  folder.root(ROOT);
  return folder;
}

const sha256Of = (pem: string) =>
  createHash('sha256').update(new X509Certificate(pem).raw).digest('hex');
const sha1Of = (pem: string) =>
  createHash('sha1').update(new X509Certificate(pem).raw).digest('hex');

/** When ROOT is valid, from its own dates: the tests run inside them unless they say otherwise. */
const ROOT_FROM = new X509Certificate(ROOT).validFromDate;
const ROOT_TO = new X509Certificate(ROOT).validToDate;
const IN_ROOT_DATES = new Date(ROOT_FROM.getTime() + 30 * 86_400_000);

async function world(env: Record<string, string> = {}): Promise<{ h: Harness; admin: Client }> {
  const h = await createHarness({ env, start: IN_ROOT_DATES });
  harnesses.push(h);
  const admin = await h.setupAdmin();
  return { h, admin };
}

const installed = (folder: Folder) => ({ INSTALLED: 'true', RAMPART_DATA_DIR: folder.dir });

function trustOf(response: LightMyRequestResponse): TrustResponse {
  expect(response.statusCode, response.body).toBe(200);
  return trustResponseSchema.parse(response.json());
}

function expectUnavailable(response: LightMyRequestResponse): void {
  expect(response.statusCode, response.body).toBe(404);
  expect(errorEnvelopeSchema.parse(response.json()).error.code).toBe('trust_unavailable');
}

/** The PEM the `.cmd` writes: every `echo` line inside its block, joined as the file has them. */
function echoedPem(cmd: string): string {
  const lines = cmd.split('\r\n');
  const start = lines.findIndex((line) => line === 'echo -----BEGIN CERTIFICATE-----');
  const end = lines.findIndex((line) => line === 'echo -----END CERTIFICATE-----');
  expect(start).toBeGreaterThanOrEqual(0);
  expect(end).toBeGreaterThan(start);
  return `${lines
    .slice(start, end + 1)
    .map((line) => line.replace(/^echo /, ''))
    .join('\n')}\n`;
}

describe('the trust files', () => {
  it('the trust files exist only for a ready installed Rampart', async () => {
    // Not installed: nothing to trust, and the downloads are 404.
    const local = await world();
    expect(trustOf(await local.admin.get(TRUST))).toEqual({
      available: false,
      reason: 'not_installed',
    });
    expectUnavailable(await local.admin.get(TRUST_WINDOWS_URL));
    expectUnavailable(await local.admin.get(TRUST_ROOT_URL));

    // Installed and ready: the address leaves out :443, and the root is the file's.
    const folder = dataFolder();
    const { h, admin } = await world(installed(folder));
    const ready = trustOf(await admin.get(TRUST));
    expect(ready).toEqual({
      available: true,
      address: 'https://SHOP-PC',
      names: SHOP_NAMES,
      rootSha256: sha256Of(ROOT),
      windowsFile: 'Trust-Rampart-SHOP-PC.cmd',
      otherFile: 'Rampart-SHOP-PC.crt',
    });
    // Any signed-in user may fetch them: each PC's own user downloads its file.
    await admin.post('/api/users', CARL);
    const carl = await h.signIn(CARL.email, CARL.password);
    expect(trustOf(await carl.get(TRUST)).available).toBe(true);
    expect((await carl.get(TRUST_WINDOWS_URL)).statusCode).toBe(200);
    expect((await carl.get(TRUST_ROOT_URL)).statusCode).toBe(200);

    // Another port is in the address.
    folder.install({ ports: { https: 8443, app: 41080, postgres: 41180 } });
    expect(trustOf(await admin.get(TRUST))).toMatchObject({ address: 'https://SHOP-PC:8443' });

    // The names are checked again: one that isn't a plain name or address is left out.
    folder.install({
      serverNames: [
        'bad_name',
        'shop pc',
        'a&b',
        'café',
        '127.0.0.1',
        '169.254.3.4',
        'shop-pc.local',
      ],
    });
    expect(trustOf(await admin.get(TRUST))).toMatchObject({
      address: 'https://shop-pc.local',
      names: ['shop-pc.local'],
      windowsFile: 'Trust-Rampart-shop-pc.local.cmd',
      otherFile: 'Rampart-shop-pc.local.crt',
    });

    // Not ready: each of these is `not_ready`, logged, and the downloads are 404.
    const notReady: [string, () => void][] = [
      [
        'no root file',
        () => {
          folder.root(null);
        },
      ],
      [
        'a garbled root',
        () => {
          folder.root('-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n');
        },
      ],
      [
        'not a certificate',
        () => {
          folder.root('hello');
        },
      ],
      [
        'a certificate that is no CA',
        () => {
          folder.root(NOT_A_CA);
        },
      ],
      [
        'two certificates',
        () => {
          folder.root(`${ROOT}${ROOT}`);
        },
      ],
      [
        'no install.json',
        () => {
          folder.install(null);
        },
      ],
      [
        'install.json not JSON',
        () => {
          writeFileSync(join(folder.dir, 'config', 'install.json'), '{');
        },
      ],
      [
        'no names',
        () => {
          folder.install({ serverNames: [] });
        },
      ],
      [
        'no valid name',
        () => {
          folder.install({ serverNames: ['bad_name'] });
        },
      ],
      [
        'no ports',
        () => {
          folder.install({ ports: undefined });
        },
      ],
      [
        'a bad port',
        () => {
          folder.install({ ports: { https: 70000, app: 1, postgres: 2 } });
        },
      ],
    ];
    for (const [name, breakIt] of notReady) {
      folder.install();
      folder.root(ROOT);
      breakIt();
      const before = h.logs.length;
      expect(trustOf(await admin.get(TRUST)), name).toEqual({
        available: false,
        reason: 'not_ready',
      });
      expectUnavailable(await admin.get(TRUST_WINDOWS_URL));
      expectUnavailable(await admin.get(TRUST_ROOT_URL));
      const logged = h.logs.slice(before).filter((line) => line.msg === 'trust files not ready');
      expect(logged.length, name).toBeGreaterThan(0);
      expect(JSON.stringify(logged), name).not.toContain('MIIB');
    }

    // A root outside its dates is not ready either: a second before it starts, or after it ends.
    // Each date gets a new sign-in, as no session lasts across years.
    folder.install();
    folder.root(ROOT);
    const SECOND = 1000;
    const dates: [string, Date, boolean][] = [
      ['a second before it starts', new Date(ROOT_FROM.getTime() - SECOND), false],
      ['the second it starts', ROOT_FROM, true],
      ['the second it ends', ROOT_TO, true],
      ['a second after it ends', new Date(ROOT_TO.getTime() + SECOND), false],
    ];
    for (const [name, at, ready] of dates) {
      h.clock.set(at);
      const signedIn = await h.signIn(ADMIN.email, ADMIN.password);
      const before = h.logs.length;
      const answer = trustOf(await signedIn.get(TRUST));
      if (ready) {
        expect(answer.available, name).toBe(true);
        expect((await signedIn.get(TRUST_ROOT_URL)).statusCode, name).toBe(200);
        continue;
      }
      expect(answer, name).toEqual({ available: false, reason: 'not_ready' });
      expectUnavailable(await signedIn.get(TRUST_WINDOWS_URL));
      expectUnavailable(await signedIn.get(TRUST_ROOT_URL));
      const logged = h.logs.slice(before).filter((line) => line.msg === 'trust files not ready');
      expect(JSON.stringify(logged), name).toContain('validity dates');
    }
  });

  it('the Windows file adds exactly the served root for this user', async () => {
    const folder = dataFolder();
    folder.install({ ports: { https: 8443, app: 41080, postgres: 41180 } });
    const { admin } = await world(installed(folder));
    const response = await admin.get(TRUST_WINDOWS_URL);
    expect(response.statusCode, response.body).toBe(200);
    expect(response.headers['content-disposition']).toContain(
      'attachment; filename="Trust-Rampart-SHOP-PC.cmd"',
    );
    expect(response.headers['cache-control']).toBe('no-store');
    const cmd = response.rawPayload.toString('latin1');

    // ASCII, every line ending in CRLF.
    expect(/^[\x20-\x7e\r\n]*$/.test(cmd)).toBe(true);
    expect(cmd.endsWith('\r\n')).toBe(true);
    expect(cmd.replaceAll('\r\n', '')).not.toMatch(/[\r\n]/);
    const lines = cmd.split('\r\n').slice(0, -1);

    // One block of echoes writes the temp file, and each of them echoes only a PEM line: its
    // markers, or base64.
    const open = lines.indexOf('(');
    const close = lines.indexOf(') > "%RAMPART_ROOT%"');
    expect(open).toBeGreaterThan(0);
    expect(close).toBeGreaterThan(open + 2);
    const block = lines.slice(open + 1, close);
    for (const line of block) {
      expect(line).toMatch(/^echo (?:-----(?:BEGIN|END) CERTIFICATE-----|[A-Za-z0-9+/=]{1,76})$/);
    }
    expect(lines.filter((line) => line.includes('>') && !line.includes('>nul'))).toEqual([
      ') > "%RAMPART_ROOT%"',
    ]);
    const temp = /^set "RAMPART_ROOT=%TEMP%\\rampart-root-([0-9a-f]{16})\.crt"$/m.exec(cmd);
    expect(temp, cmd).not.toBeNull();
    const echoes = lines.filter((line) => /^echo[\s.]/i.test(line) && !block.includes(line));

    // It adds the file for this user, with System32's certutil, then deletes it.
    const run = lines.filter((line) => /certutil/i.test(line));
    expect(run).toEqual([
      '"%SystemRoot%\\System32\\certutil.exe" -user -addstore Root "%RAMPART_ROOT%" >nul 2>&1',
    ]);
    const runAt = lines.indexOf(run[0] ?? '');
    const deleteAt = lines.findIndex(
      (line) => line.startsWith('del ') && line.includes('"%RAMPART_ROOT%"'),
    );
    expect(deleteAt).toBeGreaterThan(runAt);
    // Nothing else in it runs a program, asks for admin rights, or touches the machine store.
    expect(cmd).not.toMatch(/-enterprise|-addstore -f|LocalMachine|runas|powershell|start /i);

    // It speaks plain words, and names the address to open.
    const said = echoes.join('\n');
    expect(said).toContain('https://SHOP-PC:8443');
    expect(said).not.toMatch(/certificate/i);

    // It carries the same root as root.crt and the data folder's copy.
    const crt = await admin.get(TRUST_ROOT_URL);
    expect(echoedPem(cmd)).toBe(crt.body);
    expect(new X509Certificate(echoedPem(cmd)).raw.equals(new X509Certificate(ROOT).raw)).toBe(
      true,
    );

    // A new temp name on every download.
    const again = (await admin.get(TRUST_WINDOWS_URL)).body;
    const second = /rampart-root-([0-9a-f]{16})\.crt/.exec(again);
    expect(second?.[1]).not.toBe(temp?.[1]);

    // A name that could reach the batch file's syntax never does: it is dropped first.
    folder.install({ serverNames: ['%TEMP%', 'a^b', 'x"y', 'SHOP-PC'] });
    const checked = await admin.get(TRUST_WINDOWS_URL);
    expect(checked.headers['content-disposition']).toContain(
      'filename="Trust-Rampart-SHOP-PC.cmd"',
    );
    expect(checked.body).not.toMatch(/a\^b|x"y|echo .*%TEMP%/);
  });

  it('the root downloads as a certificate file for Macs and phones', async () => {
    const folder = dataFolder();
    // The data folder's copy may have CRLF line ends; the download is the PEM as Rampart reads it.
    folder.root(ROOT.replaceAll('\n', '\r\n'));
    const { admin } = await world(installed(folder));
    const response = await admin.get(TRUST_ROOT_URL);
    expect(response.statusCode, response.body).toBe(200);
    expect(response.headers['content-type']).toBe('application/x-x509-ca-cert');
    expect(response.headers['content-disposition']).toContain(
      'attachment; filename="Rampart-SHOP-PC.crt"',
    );
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body).toBe(ROOT);
    const served = new X509Certificate(response.body);
    expect(served.ca).toBe(true);
    // The SHA-256 the trust answer shows is this file's.
    expect(trustOf(await admin.get(TRUST))).toMatchObject({
      rootSha256: createHash('sha256').update(served.raw).digest('hex'),
    });
  });
});
