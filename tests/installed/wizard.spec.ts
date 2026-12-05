// The installed Rampart in Chromium, as a shop first meets it (playwright.installed.config.ts).
//
// It runs only on a CI windows runner (CI=true, RUNNER_OS=Windows) with RAMPART_SETUP_DIR set to
// the folder of Setup.exe files the package job built, after tests/repo/installer-setup.test.ts.
// It installs Rampart again from nothing (uninstall, delete the data folder, run Setup.exe), so
// the browser meets a first run: Setup, two-step sign-in, the wizard's four steps (the helper,
// where backups go, the Recovery Sheet, other computers), then the status page. Backups go to
// BACKUP_PLACE, on the runner's D: (the data folder is on C:), and the Recovery Sheet's words are
// read from the page. With RAMPART_SETUP_DIR set anywhere else it fails before anything runs.
//
// The browser keeps its own certificate checks, so the first page loads only if Windows trusts
// the root Setup added. The trust step's two downloads are saved into RAMPART_TRUST_DOWNLOADS for
// tests/repo/installer-https.test.ts, with what Windows marked on each. Screenshots at 375 px and
// 1280 px go to test-results/installed/screens/.
//
// Then, signed in as the wizard left the shop, every nav page and the pages linked from elsewhere
// open through Caddy: each document carries the security headers once, nothing names Caddy, and
// the page's CSP is never broken (sprint beta-safety).
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join, win32 } from 'node:path';
import { expect, test, type BrowserContext, type Download, type Page } from '@playwright/test';
import {
  PRODUCT_NAME,
  STATUS_CHECKS,
  type StatusCheckId,
} from '../../apps/api/src/contract/index.ts';
import { CHECK_LINES } from '../../apps/api/src/ops/probes.ts';
import { manualKey, nextTotpCode } from '../../e2e/helpers/api.ts';

const REFUSAL = 'refusing to install outside CI';

/** Where the wizard saves backups on CI's windows runner: another drive than the data folder's. */
const BACKUP_PLACE = 'D:\\rampart-backups';

/**
 * The headers every installed page carries, each exactly once. Spelled out, so a change to the
 * api's constants fails here too.
 */
const PAGE_HEADERS: Readonly<Record<string, string>> = {
  'content-security-policy':
    "default-src 'self'; base-uri 'none'; connect-src 'self'; font-src 'self'; " +
    "form-action 'self'; frame-ancestors 'none'; img-src 'self'; object-src 'none'; " +
    "script-src 'self'; script-src-attr 'none'; style-src 'self'; upgrade-insecure-requests",
  'strict-transport-security': 'max-age=31536000; includeSubDomains',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'permissions-policy': 'camera=(), geolocation=(), microphone=(), payment=(), usb=()',
};

/**
 * Every nav page, by its path and its h1 (the nav label), read from the web app's route table,
 * so a page added to the nav is checked here too. The table is a .tsx file, which this config
 * doesn't compile, so it is read as text.
 */
function navPages(): { path: string; heading: string }[] {
  const table = readFileSync(
    join(import.meta.dirname, '..', '..', 'apps', 'web', 'src', 'shell', 'routes.tsx'),
    'utf8',
  );
  const body = /APP_ROUTES: readonly AppRoute\[\] = \[([^]*?)\];/.exec(table)?.[1] ?? '';
  return [...body.matchAll(/\{ path: '([^']+)', label: '([^']+)'/g)].map((match) => ({
    path: match[1] ?? '',
    heading: match[2] ?? '',
  }));
}

/** Headers that would name Caddy or the app's server, or offer HTTP/3: on no answer at all. */
const NEVER_SENT = ['server', 'via', 'alt-svc', 'x-powered-by'];

/** The word each tile's plug shows, before its line, in its accessible name. */
const PLUG = { go: 'GO', nogo: 'NO GO', na: '—' } as const;

/**
 * The folder of Setup.exe files, or null to skip: only a CI windows runner may install. Set
 * anywhere else, it is an error, not a skip.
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

const setupDir = setupDirFor(process.env, process.platform);
const downloadsDir = process.env.RAMPART_TRUST_DOWNLOADS ?? '';

const system32 = (tool: string) =>
  win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', tool);
const programDir = win32.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Rampart');
const dataDir = win32.join(process.env.ProgramData ?? 'C:\\ProgramData', 'Rampart');
const uninstallKey =
  'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\{0EF8D47F-2113-40E7-B2A4-0D0F1CD968CF}_is1';
const screensDir = join(import.meta.dirname, '..', '..', 'test-results', 'installed', 'screens');

function tool(file: string, args: string[], timeout = 900_000) {
  const result = spawnSync(file, args, { encoding: 'utf8', timeout, windowsHide: true });
  return { status: result.status, out: `${result.stdout}${result.stderr}`, error: result.error };
}

function logOf(path: string): string {
  return existsSync(path) ? readFileSync(path, 'utf8').slice(-8_000) : '(no log)';
}

async function until(check: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) return false;
    await new Promise((done) => setTimeout(done, 1_000));
  }
  return true;
}

/** Rampart as a shop first gets it: nothing of an earlier install left, then Setup.exe. */
async function freshInstall(dir: string): Promise<void> {
  const logs = join(dir, '..', 'installed-logs');
  mkdirSync(logs, { recursive: true });
  if (existsSync(win32.join(programDir, 'unins000.exe'))) {
    const log = join(logs, 'uninstall.log');
    const ran = tool(win32.join(programDir, 'unins000.exe'), [
      '/VERYSILENT',
      '/SUPPRESSMSGBOXES',
      '/NORESTART',
      `/LOG=${log}`,
    ]);
    expect(ran.status, ran.out).toBe(0);
    // The uninstaller hands over to a copy of itself and may return first.
    const gone = await until(
      () =>
        !existsSync(programDir) &&
        tool(system32('reg.exe'), ['query', uninstallKey, '/reg:64']).status !== 0,
      300_000,
    );
    expect(gone, logOf(log)).toBe(true);
  }
  // Uninstall keeps the data on purpose; a first run needs none.
  rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 1_000 });
  expect(existsSync(dataDir)).toBe(false);
  tool(system32('reg.exe'), ['delete', 'HKLM\\SOFTWARE\\Rampart', '/f', '/reg:64']);

  const log = join(logs, 'setup.log');
  const setup = tool(win32.join(dir, 'Rampart-Setup-1.exe'), [
    '/VERYSILENT',
    '/SUPPRESSMSGBOXES',
    '/NORESTART',
    `/LOG=${log}`,
  ]);
  expect(setup.error).toBeUndefined();
  expect(setup.status, logOf(log)).toBe(0);
}

interface InstallFile {
  ports: { https: number };
  serverNames: string[];
}

/** The address Setup gives the shop: `https://<first name>`, with the port unless it is 443. */
function address(): string {
  const record = JSON.parse(
    readFileSync(win32.join(dataDir, 'config', 'install.json'), 'utf8'),
  ) as InstallFile;
  const port = record.ports.https === 443 ? '' : `:${String(record.ports.https)}`;
  return `https://${record.serverNames[0] ?? ''}${port}`;
}

/** The screen at a phone's width and a desktop's, then back to the desktop. */
async function screens(page: Page, name: string): Promise<void> {
  for (const [width, height] of [
    [375, 812],
    [1280, 800],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.screenshot({
      path: join(screensDir, `${name}-${String(width)}.png`),
      fullPage: true,
    });
  }
}

/** What Windows marked on a file (its Zone.Identifier stream), or null for no mark. */
function zoneOf(path: string): string | null {
  try {
    return readFileSync(`${path}:Zone.Identifier`, 'utf8');
  } catch {
    return null;
  }
}

declare global {
  interface Window {
    __cspViolations?: string[];
  }
}

/**
 * Records every `securitypolicyviolation` in each document the page opens, from before its first
 * script runs. Playwright injects init scripts outside the page's CSP, so the collector never
 * trips it itself.
 */
async function collectCspViolations(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.__cspViolations = [];
    document.addEventListener('securitypolicyviolation', (event) => {
      window.__cspViolations?.push(
        `${event.effectiveDirective} blocked ${event.blockedURI || '(inline)'} at ${event.sourceFile || document.location.pathname}:${String(event.lineNumber)}`,
      );
    });
  });
}

/** RED PROBE (one CI round only): `check` must fail; its failure is printed for the log. */
async function redOnce(label: string, check: () => void | Promise<void>): Promise<void> {
  let red = '';
  try {
    await check();
  } catch (error) {
    red = error instanceof Error ? error.message : String(error);
  }
  console.log(`RED PROBE ${label}: ${red || '(stayed green)'}`);
  expect(red, `${label} stayed green`).not.toBe('');
}

async function cspViolations(page: Page): Promise<string[]> {
  return page.evaluate(() => [...(window.__cspViolations ?? [])]);
}

/** Saves a download into RAMPART_TRUST_DOWNLOADS; what the browser itself left on its file. */
async function keep(download: Download): Promise<{ file: string; zone: string | null }> {
  const original = await download.path();
  const file = download.suggestedFilename();
  await download.saveAs(join(downloadsDir, file));
  return { file, zone: zoneOf(original) };
}

test.describe('the installed Rampart in a browser', () => {
  test.skip(setupDir === null, 'needs RAMPART_SETUP_DIR on a CI windows runner');
  // The page check signs in as the wizard left the shop: it runs only after the wizard passed.
  test.describe.configure({ mode: 'serial' });
  let signedIn: Awaited<ReturnType<BrowserContext['storageState']>> | null = null;

  test.beforeAll(async () => {
    test.setTimeout(900_000);
    expect(downloadsDir, 'RAMPART_TRUST_DOWNLOADS').not.toBe('');
    rmSync(downloadsDir, { recursive: true, force: true });
    mkdirSync(downloadsDir, { recursive: true });
    mkdirSync(screensDir, { recursive: true });
    await freshInstall(setupDir ?? '');
  });

  test('the wizard runs in a browser with no certificate warning', async ({ page }) => {
    const admin = {
      email: 'owner@example.com',
      displayName: 'Shop owner',
      password: `Shop-${randomBytes(12).toString('hex')}`,
    };
    await page.setViewportSize({ width: 1280, height: 800 });
    await collectCspViolations(page);

    // The address Setup's shortcut opens: a certificate error would make goto throw here.
    const at = address();
    const opened = await page.goto(`${at}/`);
    expect(opened?.ok()).toBe(true);
    const security = await opened?.securityDetails();
    // Caddy's own certificate (its subject is empty: the names are in the certificate's SANs).
    expect(security?.issuer ?? '').toMatch(/Caddy Local Authority/);
    expect(security?.protocol ?? '').toMatch(/^TLS 1\.[23]$/);

    // First run: the admin.
    await expect(
      page.getByRole('heading', { level: 1, name: `Set up ${PRODUCT_NAME}` }),
    ).toBeVisible();
    await screens(page, '1-setup');
    await page.getByLabel('Email').fill(admin.email);
    await page.getByLabel('Display name').fill(admin.displayName);
    await page.getByLabel('Password', { exact: true }).fill(admin.password);
    await page.getByLabel('Confirm password').fill(admin.password);
    await page.getByRole('button', { name: 'Create admin' }).click();

    // Two-step sign-in, from the key shown on the page.
    await expect(
      page.getByRole('heading', { level: 1, name: 'Set up two-step sign-in' }),
    ).toBeVisible();
    const secret = manualKey(await page.getByTestId('mfa-manual-key').innerText());
    await screens(page, '2-two-step');
    await page.getByLabel('6-digit code').fill(await nextTotpCode(secret));
    await page.getByRole('button', { name: 'Confirm' }).click();
    await expect(
      page.getByRole('heading', { level: 1, name: 'Save your recovery codes' }),
    ).toBeVisible();
    await page.getByText('I saved my recovery codes', { exact: true }).click();
    await page.getByRole('button', { name: 'Continue' }).click();

    // The wizard, step 3: who helps the shop.
    await expect(page.getByText('STEP 3 OF 6', { exact: true })).toBeVisible();
    await expect(
      page.getByRole('heading', { level: 1, name: 'Does someone help you with your computers?' }),
    ).toBeVisible();
    await page.getByLabel('Their name').fill('Pat Helper');
    await page.getByLabel('Their phone number').fill('555 123 4567');
    await page.getByLabel('Their email address').fill('pat@example.com');
    await screens(page, '3-helper');
    await page.getByRole('button', { name: 'Next' }).click();

    // Step 4: where backups go. The runner has no USB drive, so another place, typed.
    await expect(page.getByText('STEP 4 OF 6', { exact: true })).toBeVisible();
    await expect(
      page.getByRole('heading', { level: 1, name: 'Where should Rampart save backups?' }),
    ).toBeVisible();
    // The drive list has come back: none, a drive, or (a slow probe) couldn't look; any of them
    // leaves the typed choices.
    await expect(
      page.getByText(/No USB drive found|Couldn't look for USB drives|USB drive [A-Z]:/).first(),
    ).toBeVisible();
    await page.getByText('Another place', { exact: true }).click();
    await page.getByLabel('The folder', { exact: true }).fill(BACKUP_PLACE);
    await screens(page, '4-backup-place');
    await page.getByRole('button', { name: 'Next' }).click();

    // Step 5: the Recovery Sheet. Its six words are read from the page, as the shop reads them.
    await expect(page.getByText('STEP 5 OF 6', { exact: true })).toBeVisible();
    await expect(
      page.getByRole('heading', { level: 1, name: 'Your Recovery Sheet' }),
    ).toBeVisible();
    const sheet = page.getByRole('list', { name: 'Your six words' }).getByRole('listitem');
    await expect(sheet).toHaveCount(6);
    const words = (await sheet.allInnerTexts()).map((item) => {
      const [, number, word] = /^(\d)\s+([a-z-]+)$/.exec(item.trim()) ?? [];
      return { number: Number(number), word: word ?? '' };
    });
    expect(words.map((one) => one.number)).toEqual([1, 2, 3, 4, 5, 6]);
    await expect(page.getByText('KEEP THIS SAFE', { exact: true })).toBeVisible();
    await expect(page.getByRole('img', { name: /QR code/ })).toBeVisible();
    await screens(page, '5-recovery-sheet');
    await page.getByRole('button', { name: 'Next' }).click();
    // Then the two words it asks for, by their positions on the sheet.
    await expect(
      page.getByRole('heading', { level: 1, name: 'Type two words from your sheet' }),
    ).toBeVisible();
    const asked = page.getByLabel(/^Word [1-6]$/);
    await expect(asked).toHaveCount(2);
    for (const field of await asked.all()) {
      const label =
        (await field.evaluate((el) => (el as HTMLInputElement).labels?.[0]?.textContent)) ?? '';
      const position = Number(/^Word ([1-6])$/.exec(label)?.[1]);
      await field.fill(words[position - 1]?.word ?? '');
    }
    await page.getByRole('button', { name: 'Next' }).click();

    // Step 6: other computers. Both downloads, as a shop with a Mac and a Windows PC would.
    await expect(page.getByText('STEP 6 OF 6', { exact: true })).toBeVisible();
    await expect(
      page.getByRole('heading', { level: 1, name: 'Which other computers will use Rampart?' }),
    ).toBeVisible();
    await page.getByText('Mac', { exact: true }).click();
    const [mac] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('link', { name: 'Download for Mac' }).click(),
    ]);
    const other = await keep(mac);
    await page.getByText('Windows', { exact: true }).click();
    await screens(page, '6-trust-windows');
    const [windows] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('link', { name: 'Download for Windows' }).click(),
    ]);
    const cmd = await keep(windows);
    expect(cmd.file).toMatch(/^Trust-Rampart-[\w.-]+\.cmd$/);
    expect(other.file).toMatch(/^Rampart-[\w.-]+\.crt$/);
    writeFileSync(
      join(downloadsDir, 'downloads.json'),
      JSON.stringify({ windows: cmd, other, address: at }, null, 2),
    );
    await page.getByRole('button', { name: 'Finish' }).click();

    // The status page, its checks run by the Rampart service itself.
    await expect(page).toHaveURL(`${at}/status`);
    await expect(page.getByRole('heading', { level: 1, name: 'Status' })).toBeVisible();
    const tiles = page.getByRole('list', { name: 'Checks' }).getByRole('listitem');
    // One tile per check, in the contract's order.
    const tile = (id: StatusCheckId) => tiles.nth(STATUS_CHECKS.indexOf(id));
    await expect(tiles).toHaveCount(STATUS_CHECKS.length);
    // The backup checks on a fresh install, just after the wizard (A4's lines). Confirming the
    // sheet starts the first backup: on its way (—) or made within the hour (GO); never NO GO.
    // No backup test yet (—), unless the schedule already ran one (GO). The Recovery Sheet was
    // just confirmed, which sets its last check (GO). Updates were never checked (—).
    const recent = '(just now|less than an hour ago)';
    const expected: Record<'backup' | 'backup-test' | 'recovery-sheet' | 'updates', RegExp[]> = {
      backup: [
        /^— The first backup is on its way$/,
        new RegExp(`^GO The last backup was ${recent}$`),
      ],
      'backup-test': [
        /^— No backup test yet$/,
        new RegExp(`^GO The last backup test worked ${recent}$`),
      ],
      'recovery-sheet': [new RegExp(`^GO Your Recovery Sheet was checked ${recent}$`)],
      updates: [/^— Not checked for updates yet$/],
    };
    for (const [id, allowed] of Object.entries(expected) as [keyof typeof expected, RegExp[]][]) {
      const name = await tile(id).evaluate((item) => {
        const ids = (item.getAttribute('aria-labelledby') ?? '').split(' ');
        return ids.map((one) => document.getElementById(one)?.textContent ?? '').join(' ');
      });
      expect(
        allowed.some((line) => line.test(name)),
        `${id} reads "${name}"`,
      ).toBe(true);
      const state = (await tile(id).getAttribute('data-state')) ?? '';
      expect(name.startsWith(`${PLUG[state as keyof typeof PLUG]} `), `${id} is ${state}`).toBe(
        true,
      );
    }
    await expect(tile('running')).toHaveAccessibleName('GO Rampart is running');
    // The network is read from this PC: GO or NO GO, never — ("couldn't check").
    const network = (await tile('network').getAttribute('data-state')) ?? '';
    expect(['go', 'nogo']).toContain(network);
    await expect(tile('network')).toHaveAccessibleName(
      network === 'go' ? `GO ${CHECK_LINES.network.go}` : `NO GO ${CHECK_LINES.network.nogo}`,
    );
    // The disk: never a GO this runner can't back (it has no BitLocker), and a — says why.
    const disk = (await tile('disk-encrypted').getAttribute('data-state')) ?? '';
    expect(['nogo', 'na']).toContain(disk);
    const states = await tiles.evaluateAll((items) =>
      items.map((item) => item.getAttribute('data-state')),
    );
    // One answer: the one thing to do for the first NO GO, else ALL OK.
    await expect(
      page.getByText(states.includes('nogo') ? '1 THING TO DO' : 'ALL OK'),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Details for your IT helper' }).click();
    if (disk === 'na') await expect(page.getByText(/^BitLocker protection: /)).toBeVisible();
    await screens(page, '7-status');
    // The first run, from Setup to here, in one document: its CSP was never broken.
    expect(await cspViolations(page)).toEqual([]);

    // A reload keeps the shop on the status page: the wizard is finished, the session kept.
    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: 'Status' })).toBeVisible();
    signedIn = await page.context().storageState();
  });

  test('every page carries the headers with no CSP errors', async ({ browser }) => {
    expect(signedIn, 'the wizard signs in first').not.toBeNull();
    const context = await browser.newContext({
      ...(signedIn === null ? {} : { storageState: signedIn }),
      viewport: { width: 1280, height: 800 },
    });
    try {
      const page = await context.newPage();
      await collectCspViolations(page);
      // Every answer the browser gets through Caddy, assets and api calls included.
      const answers: Promise<{ url: string; names: string[] }>[] = [];
      page.on('response', (response) => {
        answers.push(
          response.headersArray().then((headers) => ({
            url: response.url(),
            names: headers.map(({ name }) => name.toLowerCase()),
          })),
        );
      });

      const at = address();
      expect(navPages().map(({ path }) => path)).toEqual(
        expect.arrayContaining(['/', '/status', '/backups', '/settings']),
      );
      const pages = [
        ...navPages(),
        { path: '/about', heading: `About ${PRODUCT_NAME}` },
        { path: '/trust', heading: 'Which other computers will use Rampart?' },
        { path: '/backups/recovery-sheet', heading: 'Make a new Recovery Sheet' },
      ];
      for (const { path, heading } of pages) {
        const opened = await page.goto(`${at}${path}`);
        expect(opened?.status(), path).toBe(200);
        const headers = (await opened?.headersArray()) ?? [];
        const values = (name: string) =>
          headers.filter((header) => header.name.toLowerCase() === name).map(({ value }) => value);
        for (const [name, value] of Object.entries(PAGE_HEADERS)) {
          expect(values(name), `${path} ${name}`).toEqual([value]);
        }
        for (const name of NEVER_SENT) expect(values(name), `${path} ${name}`).toEqual([]);
        if (path === '/') {
          await redOnce('the local CSP', () => {
            expect(values('content-security-policy')).toEqual([
              (PAGE_HEADERS['content-security-policy'] ?? '').replace(
                '; upgrade-insecure-requests',
                '',
              ),
            ]);
          });
          await redOnce('no HSTS', () => {
            expect(values('strict-transport-security')).toEqual([]);
          });
        }
        // The page itself, signed in, not the sign-in screen or Not found.
        await expect(
          page.getByRole('heading', { level: 1, name: heading, exact: true }),
          path,
        ).toBeVisible();
        await page.waitForLoadState('networkidle');
        expect(await cspViolations(page), path).toEqual([]);
      }
      const named = (await Promise.all(answers)).flatMap(({ url, names }) =>
        names.filter((name) => NEVER_SENT.includes(name)).map((name) => `${url} sent ${name}`),
      );
      expect(answers.length).toBeGreaterThan(pages.length);
      expect(named).toEqual([]);
      await redOnce('content-type counted as never sent', async () => {
        const typed = (await Promise.all(answers)).filter(({ names }) =>
          names.includes('content-type'),
        );
        expect(typed.map(({ url }) => url)).toEqual([]);
      });
      await redOnce('a heading no page has', async () => {
        await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible({
          timeout: 2_000,
        });
      });

      // The collector sees a violation when there is one: a data: image the CSP blocks.
      await page.evaluate(() => {
        const img = document.createElement('img');
        img.src = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=';
        document.body.append(img);
      });
      await expect
        .poll(() => cspViolations(page), { timeout: 15_000 })
        .toEqual([expect.stringMatching(/^img-src blocked data/)]);
    } finally {
      await context.close();
    }
  });
});
