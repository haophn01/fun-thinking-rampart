/// <reference lib="dom" />
// The Look, checked in the browser on every nav route at 1280 and 375 px, signed in, with data on
// every page: no visible text under 16 px; only the six palette tokens (or transparent) for text,
// background and drawn border colours; every text pair at 4.5:1, or 3:1 for large text; and no
// horizontal scroll at 375 px.
//
// Every page also loads under the production CSP with zero `securitypolicyviolation` events.
// The auth screens get the same checks: the sign-in notice and the form after it, the forced
// password change (and its refusal), the lock screen (and a wrong password), Change password,
// Settings with a notice on, Settings › Audit log's Verify result (intact from the look api,
// broken from a fulfilled answer; it fits its box and the hash is in Space Mono), the app
// shell's 429, and two-step sign-in's three screens
// (enrollment, its recovery codes and the challenge), with the manual key in Space Mono.
// The backup pages get them too: the Backups page (and its Change), a new Recovery Sheet (the
// sheet itself, then its two words), and the yearly check, from contract-shaped fixtures.
// The footer's credit and the About page it opens get them too.
//
// Playwright runs spec files in name order against one api and database, so this file runs before
// shell.spec.ts and smoke.spec.ts, which both need a fresh install. It therefore starts an api of
// its own (tsx, without pnpm) on a database of its own in the run folder, seeds it through that
// api, and routes the browser's `/api` calls to it. The pages, with their CSP, come from the
// config's server: the production build served by the api.
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  expect,
  test,
  type APIRequestContext,
  type Browser,
  type BrowserContext,
  type Page,
} from '@playwright/test';
import { loadCatalog } from '@rampart/catalog';
import { REGULATION } from '@rampart/rules/poam';
import {
  AUTHOR_CREDIT,
  PRODUCT_NAME,
  approvalResponseSchema,
  assessmentViewSchema,
  backupPlacesResponseSchema,
  backupsResponseSchema,
  assetResponseSchema,
  auditVerifyResponseSchema,
  diagramResponseSchema,
  evidenceItemResponseSchema,
  poamItemResponseSchema,
  policyResponseSchema,
  providerResponseSchema,
  recoverySheetCreatedSchema,
  recoverySheetStateSchema,
  requirementWriteResponseSchema,
  responsibilityRowResponseSchema,
  revisionResponseSchema,
  roleResponseSchema,
  sspProfileResponseSchema,
  statusResponseSchema,
  systemProfileResponseSchema,
  userResponseSchema,
} from '../apps/api/src/contract/index.ts';
import { BODY_TEXT_MIN, LARGE_TEXT_MIN, contrastRatio } from '../apps/web/src/look/contrast.ts';
import { COLORS, TEXT_SIZES_PX } from '../apps/web/src/look/tokens.ts';
import { shownTabs } from '../apps/web/src/pages/ssp/tabs.ts';
import { api, ensureOk, manualKey, nextTotpCode, setUp, signIn, type Api } from './helpers/api';
import { e2eDatabaseUrl } from './helpers/databases';
import { e2eBucket, serverS3Env } from './helpers/object-store';
import {
  firstObjectiveId,
  planHold,
  requirementById,
  requirementByNist,
  utcDatePlus,
} from './helpers/plan';

type StorageState = Awaited<ReturnType<APIRequestContext['storageState']>>;

const API_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../apps/api');
const HOST = '127.0.0.1';
const API_PORT = process.env.E2E_LOOK_API_PORT ?? '3293';
const API_ORIGIN = `http://${HOST}:${API_PORT}`;

const WIDTHS = [1280, 375] as const;
const PHONE = 375;
const MIN_TEXT_PX = TEXT_SIZES_PX.body;
/** WCAG large text: 24 px, or 18.66 px (14 pt) bold. */
const LARGE_PX = 24;
const LARGE_BOLD_PX = 18.66;

const catalog = loadCatalog();
const TOKEN_HEX = new Set(Object.values(COLORS).map((hex) => hex.toUpperCase()));

// ---------- the api ----------

let server: ChildProcess | null = null;
const serverOutput: string[] = [];

/** Starts an api (tsx, no watch, no web app), on a database in the run folder. */
async function startApi() {
  const runDir = join(process.env.E2E_RUN_DIR ?? '', 'look');
  mkdirSync(runDir, { recursive: true });
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
    cwd: API_DIR,
    env: {
      ...process.env,
      // The run's bucket, or the five S3_ keys blank: an S3_* in the shell never reaches it.
      ...serverS3Env(e2eBucket()),
      API_PORT,
      DATABASE_URL: e2eDatabaseUrl('look'),
      STORAGE_PATH: join(runDir, 'files'),
      // This run's own master key, never the checkout's apps/api/data key; a RAMPART_SECRET_KEY
      // inherited from the shell is blanked so it can't win.
      SECRET_KEY_PATH: join(runDir, 'rampart-secret.key'),
      RAMPART_SECRET_KEY: '',
      LOG_LEVEL: 'warn',
      // As the config's api: real limits, raised so the suite never trips them.
      RATE_LIMIT_MULTIPLIER: '100',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server = child;
  child.stdout.on('data', (chunk: Buffer) => serverOutput.push(chunk.toString()));
  child.stderr.on('data', (chunk: Buffer) => serverOutput.push(chunk.toString()));

  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null)
      throw new Error(`The api exited:
${serverOutput.join('')}`);
    try {
      if ((await fetch(`${API_ORIGIN}/api/health`)).ok) return;
    } catch {
      // Not listening yet.
    }
    await new Promise((done) => setTimeout(done, 250));
  }
  throw new Error(`The api did not answer:
${serverOutput.join('')}`);
}

async function stopApi() {
  const child = server;
  if (child === null || child.exitCode !== null) return;
  await new Promise<void>((done) => {
    child.once('exit', () => {
      done();
    });
    child.kill();
  });
}

// ---------- data ----------

/** What the seed made that the checks name by id. */
interface Seeded {
  /** The requirement whose matrix row names the provider as ESP. */
  espRequirementId: string;
  providerId: string;
}

/** How far the seeded next review date lies from today: in the past, so the review is overdue. */
const REVIEW_DUE_IN_DAYS = -5;
const APPROVED_ON = utcDatePlus(-400);
const PLANNED = 'Block remote reach to CUI from personal devices with the MDM policy in Q2.';
const NA_RATIONALE = 'No objective of this requirement is N/A.';
/** A statement in the future tense, so Lint & export shows a future-tense finding. */
const FUTURE_REQUIREMENT_ID = catalog.requirements[5]?.id ?? '';
const FUTURE_STATEMENT = `${FUTURE_REQUIREMENT_ID} will be enforced by the MDM policy; the date is TBD.`;

/** The sign-in notice the auth screens show: several sentences and a line break, as a real one. */
const NOTICE =
  'You are accessing an information system that processes Controlled Unclassified Information.\n' +
  'Use of this system is monitored, recorded and subject to audit. Unauthorised use is ' +
  'prohibited and may result in criminal and civil penalties. By continuing you consent to ' +
  'these terms.';
/** The seeded admin, and the seeded contributor, whose admin-set password is temporary. */
const LENA = { email: 'lena@example.test', password: 'look-check-pass-1' };
const COLE = { email: 'cole@example.test', password: 'contributor-pass-1' };
/** On the bundled blocklist, so the forced change refuses it. */
const TOO_COMMON = 'QwertyUiop12';
const SIGNED_OUT: StorageState = { cookies: [], origins: [] };

/**
 * A broken Verify answer for the look check, as a tampered log gives it: the stored action is any
 * string, so a long one with no spaces checks that the sentence wraps at 375 px.
 */
const BROKEN_VERIFY = auditVerifyResponseSchema.parse({
  ok: false,
  checked: 1233,
  total: 1234,
  headHash: createHash('sha256').update('look check head').digest('hex'),
  firstBroken: {
    id: 1234,
    at: '2026-11-27T09:30:00.000Z',
    action: `tampered.${'x'.repeat(80)}`,
    problem: 'hash_mismatch',
  },
  verifiedAt: '2026-11-27T09:31:00.000Z',
});

/** Opens Settings › Audit log's Verify and waits for the result to show. */
async function verifyAuditLog(page: Page, title: 'Audit log intact' | 'Audit log broken') {
  await expect(page.getByText(/^Loading/)).toHaveCount(0);
  const section = page.getByRole('region', { name: 'Audit log' });
  const answered = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/audit/verify');
  await section.getByRole('button', { name: 'Verify audit log' }).click();
  expect((await answered).status()).toBe(200);
  const role = title === 'Audit log intact' ? 'status' : 'alert';
  await expect(section.getByRole(role).filter({ hasText: title })).toBeVisible();
}

/**
 * The Verify result's own measures: it fits its box (scrollWidth ≤ clientWidth) and the newest
 * hash is in Space Mono. Each problem is one line, named by width and screen.
 */
async function verifyResultFacts(page: Page, width: number, name: string, hash: string) {
  const section = page.getByRole('region', { name: 'Audit log' });
  const found: string[] = [];
  const result = section.getByRole('status').or(section.getByRole('alert')).first();
  const box = await result.evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }));
  if (box.scroll > box.client) {
    found.push(`overflow: the result is ${String(box.scroll)}px in ${String(box.client)}px`);
  }
  const hashText = section.getByText(hash, { exact: true });
  if ((await hashText.count()) === 1) {
    const font = await hashText.evaluate((el) => getComputedStyle(el).fontFamily);
    if (!font.includes('Space Mono')) found.push(`the hash is in ${font}`);
  } else if (name.includes('intact')) {
    found.push('the newest hash is not shown');
  }
  return found.map((line) => `${String(width)}px ${name} ${line}`);
}
/** Lena's TOTP secret (base32), from enrollment at setup. */
let lenaSecret = '';

/** A value for every SSP profile field, so every group's form is filled. */
const SSP_PROFILE = {
  categorization: 'Moderate impact for confidentiality, low for integrity',
  securityOfficer: 'Sam Security',
  securityOfficerEmail: 'sam@example.test',
  organizationAddress: '1 Engineering Way, Springfield, VA 22150',
  organizationPhone: '+1 (703) 555-0142',
  cuiCategories: 'CTI (Controlled Technical Information); EXPT (Export Controlled)',
  cuiLocations: 'The enclave file server and the two engineering workstations.',
  cuiEntryExit: 'CUI arrives from the prime over DoD SAFE and leaves the same way.',
  topologyNarrative: 'One flat VLAN behind the boundary firewall, with no wireless inside it.',
  dataFlowNarrative: 'Drawings move from SAFE to the file server, then to the CAD workstations.',
  inventoryReference: 'https://inventory.example.test/enclave',
  maintenanceStatement: 'The IT lead maintains every asset; the MSP patches monthly.',
  reviewCadenceMonths: 12,
  nextReviewDate: utcDatePlus(REVIEW_DUE_IN_DAYS),
};

/**
 * Puts something on every page: blockers, an item, evidence, a policy, a profile, two users, and
 * the SSP workspace's profile, roles, assets, provider, matrix row, diagrams and document control.
 */
async function seed(request: APIRequestContext): Promise<Seeded> {
  // Setup, then enrollment through the api, so the seeded session is a full one.
  const lena = await setUp(request, { ...LENA, displayName: 'Lena Look' });
  lenaSecret = lena.totpSecret ?? '';
  const client = await api(request);

  const barred = requirementByNist(catalog, '3.1.20');
  const plan = planHold(catalog, { score: 72, uiRequirement: barred, poamCount: 3 });
  const notMet = new Set(
    [...plan.notMet, barred.id].map((id) => firstObjectiveId(requirementById(catalog, id))),
  );
  const objectives = catalog.requirements.flatMap((r) => r.objectives.map((o) => o.id));
  for (let i = 0; i < objectives.length; i += 8) {
    await Promise.all(
      objectives.slice(i, i + 8).map(async (id) => {
        await ensureOk(
          await client.send('PUT', `/api/assessment/objectives/${encodeURIComponent(id)}`, {
            status: notMet.has(id) ? 'not_met' : 'met',
            note: null,
          }),
          `PUT objective ${id}`,
        );
      }),
    );
  }
  await client.write(
    'PATCH',
    '/api/assessment',
    { conditionalStatusDate: utcDatePlus(-10) },
    assessmentViewSchema,
  );
  const [target] = plan.poamTargets;
  await client.write(
    'POST',
    '/api/poam',
    {
      requirementId: target,
      plan: 'Enable session lock after 15 minutes of inactivity on every workstation.',
      due: utcDatePlus(REGULATION.closeoutWindowDays.value - 30),
      milestones: [{ title: 'Pilot on two workstations', due: utcDatePlus(20), doneOn: null }],
    },
    poamItemResponseSchema,
  );
  for (const r of catalog.requirements.slice(0, 5)) {
    await client.send('PATCH', `/api/assessment/requirements/${r.id}`, {
      implementationStatement: `${r.id} is met by the documented access procedure.`,
    });
  }
  await client.write(
    'PATCH',
    `/api/assessment/requirements/${FUTURE_REQUIREMENT_ID}`,
    { implementationStatement: FUTURE_STATEMENT },
    requirementWriteResponseSchema,
  );

  const evidence = await client.write(
    'POST',
    '/api/evidence',
    {
      title: 'Firewall rule export',
      description: 'Exported monthly.',
      containsCui: false,
      objectiveIds: [firstObjectiveId(catalog.requirements[0] ?? barred)],
    },
    evidenceItemResponseSchema,
  );
  await ensureOk(
    await client.upload(
      `/api/evidence/${evidence.item.id}/versions`,
      'firewall-rules-with-a-long-file-name.txt',
      Buffer.from('deny ip any any\n'),
    ),
    'upload evidence',
  );
  const cui = await client.write(
    'POST',
    '/api/evidence',
    { title: 'Network diagram', description: null, containsCui: true, objectiveIds: [] },
    evidenceItemResponseSchema,
  );
  await ensureOk(
    await client.send('POST', `/api/evidence/${cui.item.id}/references`, {
      location: '\\\\enclave-fs01\\cui\\diagrams\\network-diagram-final-v3.vsdx',
      note: 'Kept on the enclave file server.',
    }),
    'POST evidence reference',
  );

  const policy = await client.write(
    'POST',
    '/api/policies',
    {
      title: 'Access control policy',
      description: 'Who may reach CUI, and how.',
      requirementIds: [catalog.requirements[0]?.id ?? barred.id],
    },
    policyResponseSchema,
  );
  await ensureOk(
    await client.upload(
      `/api/policies/${policy.item.id}/versions`,
      'access-control-policy.txt',
      Buffer.from('# Access\n'),
    ),
    'upload policy',
  );

  await client.write(
    'PATCH',
    '/api/system-profile',
    {
      systemName: 'Contoso Engineering Enclave',
      systemIdentifier: 'CEE-01',
      cageCode: '1ABC2',
      systemOwnerEmail: 'lena@example.test',
    },
    systemProfileResponseSchema,
  );
  await client.write(
    'POST',
    '/api/users',
    {
      ...COLE,
      displayName: 'Cole Contributor',
      role: 'contributor',
    },
    userResponseSchema,
  );
  await client.write(
    'PATCH',
    `/api/assessment/requirements/${barred.id}`,
    { plannedImplementation: PLANNED, naRationale: NA_RATIONALE },
    requirementWriteResponseSchema,
  );
  return seedSspWorkspace(client, barred.id, cui.item.id);
}

/** A 1×1 PNG, so the network diagram is an image the SSP can embed. */
const PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

/**
 * Fills every SSP tab: the profile in every group (a past next review date), two roles (one
 * privileged), one asset per category, a provider named as ESP on `espRequirementId`, a PNG
 * network diagram and the CUI item as the data flow, a manual revision and an approval.
 */
async function seedSspWorkspace(
  client: Api,
  espRequirementId: string,
  cuiEvidenceId: string,
): Promise<Seeded> {
  await client.write('PATCH', '/api/ssp/profile', SSP_PROFILE, sspProfileResponseSchema);

  const roles = [
    {
      title: 'System administrator',
      person: 'Ira IT',
      responsibilities: 'Accounts, patching and backups.',
      userCount: 2,
      privileged: true,
    },
    {
      title: 'Design engineer',
      person: null,
      responsibilities: 'CAD work on CUI drawings.',
      userCount: 12,
      privileged: false,
    },
  ];
  for (const role of roles) await client.write('POST', '/api/ssp/roles', role, roleResponseSchema);

  const assets = [
    { name: 'CAD workstation', category: 'cui', assetType: 'Workstation', location: 'Lab 2' },
    { name: 'Boundary firewall', category: 'spa', assetType: 'Firewall', location: 'Server room' },
    { name: 'Print server', category: 'crma', assetType: 'Server', location: 'Server room' },
    { name: 'CNC mill controller', category: 'specialized', assetType: 'OT', location: 'Shop' },
    {
      name: 'Guest Wi-Fi',
      category: 'out_of_scope',
      assetType: 'Network',
      location: 'Lobby',
      outOfScopeJustification: 'Physically separate network; no CUI.',
    },
  ];
  for (const asset of assets) {
    await client.write(
      'POST',
      '/api/ssp/assets',
      { owner: 'Ira IT', treatment: null, ...asset },
      assetResponseSchema,
    );
  }

  const { provider } = await client.write(
    'POST',
    '/api/ssp/providers',
    {
      name: 'Northwind Cloud',
      providerType: 'cloud',
      fedrampStatus: 'FedRAMP Moderate',
      services: 'Hosted email and file sync for the enclave.',
      agreementReference: 'MSA-2026-014',
    },
    providerResponseSchema,
  );
  await client.write(
    'PUT',
    `/api/ssp/responsibilities/${encodeURIComponent(espRequirementId)}`,
    { party: 'esp', providerId: provider.id, note: 'Northwind controls the external links.' },
    responsibilityRowResponseSchema,
  );

  const network = await client.write(
    'POST',
    '/api/evidence',
    {
      title: 'Enclave network diagram',
      description: 'Boundary, VLAN and workstations.',
      containsCui: false,
      objectiveIds: [],
    },
    evidenceItemResponseSchema,
  );
  await ensureOk(
    await client.upload(
      `/api/evidence/${network.item.id}/versions`,
      'enclave-network.png',
      PNG_BYTES,
    ),
    'upload network diagram',
  );
  await client.write(
    'POST',
    '/api/ssp/diagrams',
    {
      evidenceId: network.item.id,
      kind: 'network',
      caption: 'Enclave network, boundary to workstations',
      version: null,
    },
    diagramResponseSchema,
  );
  await client.write(
    'POST',
    '/api/ssp/diagrams',
    {
      evidenceId: cuiEvidenceId,
      kind: 'data_flow',
      caption: 'CUI path from SAFE to the CAD workstations',
      version: null,
    },
    diagramResponseSchema,
  );

  await client.write(
    'POST',
    '/api/ssp/revisions',
    { date: utcDatePlus(-3), description: 'Added the enclave diagrams and the asset inventory.' },
    revisionResponseSchema,
  );
  await client.write(
    'POST',
    '/api/ssp/approvals',
    { name: 'Avery Approver', title: 'Chief Executive Officer', approvedOn: APPROVED_ON },
    approvalResponseSchema,
  );
  return { espRequirementId, providerId: provider.id };
}

// ---------- checks ----------

declare global {
  interface Window {
    __cspViolations?: string[];
  }
}

/**
 * Records every `securitypolicyviolation` in each page, from before the app's first script runs.
 * Playwright injects init scripts outside the page's CSP, so the collector never trips it.
 */
async function collectCspViolations(context: BrowserContext) {
  await context.addInitScript(() => {
    window.__cspViolations = [];
    document.addEventListener('securitypolicyviolation', (event) => {
      window.__cspViolations?.push(
        `csp: ${event.effectiveDirective} blocked ${event.blockedURI || '(inline)'} at ${event.sourceFile || document.location.pathname}:${String(event.lineNumber)}`,
      );
    });
  });
}

/** The CSP violations the current page has recorded since it loaded. */
async function cspViolations(page: Page): Promise<string[]> {
  return page.evaluate(() => [...(window.__cspViolations ?? [])]);
}

interface Facts {
  scrollWidth: number;
  viewportWidth: number;
  texts: { el: string; fontSize: number; fontWeight: number; color: string; background: string }[];
  colors: { el: string; property: string; value: string }[];
}

/** Reads, in the page, every visible element's text size, colours and nearest opaque background. */
function collectFacts(): Facts {
  const describe = (el: Element) => {
    const text = el.textContent.trim().replace(/\s+/g, ' ').slice(0, 40);
    const cls = el.classList.item(0);
    return `<${el.tagName.toLowerCase()}${cls === null ? '' : `.${cls}`}> "${text}"`;
  };
  const alpha = (value: string) => {
    const match = /rgba?\(([^)]+)\)/.exec(value);
    const parts = match?.[1]?.split(/[ ,/]+/).filter(Boolean) ?? [];
    return parts[3] === undefined ? 1 : Number(parts[3]);
  };
  const background = (el: Element): string => {
    for (let node: Element | null = el; node !== null; node = node.parentElement) {
      const value = getComputedStyle(node).backgroundColor;
      if (alpha(value) === 1) return value;
    }
    return 'rgb(255, 255, 255)';
  };

  const facts: Facts = {
    scrollWidth: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
    viewportWidth: window.innerWidth,
    texts: [],
    colors: [],
  };
  // The page background lives on <html> and <body>, so they are checked with their descendants.
  const elements = [
    document.documentElement,
    document.body,
    ...document.body.querySelectorAll('*'),
  ];
  for (const el of elements) {
    if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
    const rect = el.getBoundingClientRect();
    // A visually hidden control (1 px, clipped) is never seen.
    if (rect.width <= 1 || rect.height <= 1) continue;
    const style = getComputedStyle(el);
    facts.colors.push({
      el: describe(el),
      property: 'background-color',
      value: style.backgroundColor,
    });
    for (const side of ['top', 'right', 'bottom', 'left']) {
      const width = parseFloat(style.getPropertyValue(`border-${side}-width`));
      const line = style.getPropertyValue(`border-${side}-style`);
      if (width > 0 && line !== 'none' && line !== 'hidden') {
        facts.colors.push({
          el: describe(el),
          property: `border-${side}-color`,
          value: style.getPropertyValue(`border-${side}-color`),
        });
      }
    }
    const ownText = [...el.childNodes].some(
      (n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? '').trim() !== '',
    );
    const field =
      el instanceof HTMLInputElement ||
      el instanceof HTMLTextAreaElement ||
      el instanceof HTMLSelectElement;
    const fieldText = field && (el.value !== '' || ('placeholder' in el && el.placeholder !== ''));
    if (ownText || fieldText) {
      facts.colors.push({ el: describe(el), property: 'color', value: style.color });
      facts.texts.push({
        el: describe(el),
        fontSize: parseFloat(style.fontSize),
        fontWeight: Number(style.fontWeight),
        color: style.color,
        background: background(el),
      });
    }
  }
  return facts;
}

/** `#RRGGBB` and alpha of a computed `rgb()`/`rgba()` value; `null` for anything else. */
function parseColor(value: string): { hex: string; alpha: number } | null {
  const match = /^rgba?\(\s*(\d+)[ ,]+(\d+)[ ,]+(\d+)(?:[ ,/]+([\d.]+))?\s*\)$/.exec(value);
  if (match === null) return null;
  const [, r, g, b, a] = match;
  const hex =
    `#${[r, g, b].map((part) => Number(part).toString(16).padStart(2, '0')).join('')}`.toUpperCase();
  return { hex, alpha: a === undefined ? 1 : Number(a) };
}

/** Every Look rule the page breaks, one line each. */
function violations(facts: Facts, width: number): string[] {
  const found: string[] = [];
  for (const { el, property, value } of facts.colors) {
    const color = parseColor(value);
    const ok =
      color !== null && (color.alpha === 0 || (color.alpha === 1 && TOKEN_HEX.has(color.hex)));
    if (!ok) found.push(`palette: ${property} ${value} on ${el}`);
  }
  for (const text of facts.texts) {
    if (text.fontSize < MIN_TEXT_PX) found.push(`size: ${String(text.fontSize)}px text ${text.el}`);
    const fg = parseColor(text.color);
    const bg = parseColor(text.background);
    if (fg === null || bg === null || fg.alpha === 0) continue;
    const large =
      text.fontSize >= LARGE_PX || (text.fontSize >= LARGE_BOLD_PX && text.fontWeight >= 700);
    const ratio = contrastRatio(fg.hex, bg.hex);
    const min = large ? LARGE_TEXT_MIN : BODY_TEXT_MIN;
    if (ratio < min) {
      found.push(
        `contrast: ${ratio.toFixed(2)}:1 (needs ${String(min)}) ${fg.hex} on ${bg.hex} ${text.el}`,
      );
    }
  }
  if (width === PHONE && facts.scrollWidth > width) {
    found.push(`scroll: page is ${String(facts.scrollWidth)}px wide at ${String(width)}px`);
  }
  return found;
}

/** Opens a view and waits until its data is on screen and the fonts are in. */
async function open(page: Page, path: string) {
  await page.goto(path);
  await page.waitForLoadState('networkidle');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.getByText(/^Loading/)).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
}

/** Every Look rule and CSP violation the current page shows, each line named by width and view. */
async function measure(page: Page, width: number, name: string): Promise<string[]> {
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const facts = await page.evaluate(collectFacts);
  const lines = [...violations(facts, width), ...(await cspViolations(page))];
  return lines.map((line) => `${String(width)}px ${name} ${line}`);
}

// ---------- the status page's answers ----------

// A2's /api/ops/status isn't on every branch this file runs on, so the browser's calls to it are
// fulfilled from contract-shaped fixtures: one thing to do, then (after "Check again") all OK.
const STATUS_TODO = statusResponseSchema.parse({
  answer: {
    kind: 'todo',
    check: 'network',
    title: 'Make this network private',
    text: 'Other computers can only reach Rampart on a private network.',
    action: { kind: 'steps', steps: 'network-private', label: 'Show me how' },
  },
  checks: [
    { id: 'running', state: 'go', line: 'Rampart is running', details: ['Started 10:02'] },
    {
      id: 'stored-files',
      state: 'na',
      line: 'Stored files haven’t been re-checked yet',
      details: ['Last re-check: never'],
    },
    {
      id: 'antivirus',
      state: 'go',
      line: 'Uploads are checked by Norton 360',
      details: ['Norton 360: on', 'Status check scan: answered clean'],
    },
    {
      id: 'network',
      state: 'nogo',
      line: 'Other computers can’t reach Rampart',
      details: ['Profile: Public'],
    },
    { id: 'disk-encrypted', state: 'na', line: 'Couldn’t check the disk', details: [] },
  ],
  details: ['Version 1.0.0', 'Mode: installed', 'Data folder: C:\\ProgramData\\Rampart'],
});
const STATUS_OK = statusResponseSchema.parse({
  answer: { kind: 'ok' },
  checks: STATUS_TODO.checks.map((check) => ({
    ...check,
    state: 'go' as const,
    line: check.id === 'network' ? 'Other computers can reach Rampart' : check.line,
  })),
  details: STATUS_TODO.details,
});

// ---------- the backup pages' answers ----------

// The backup routes answer only on an installed Rampart (and A3's aren't on every branch this file
// runs on), so the browser's calls to them are fulfilled from contract-shaped fixtures.
const BACKUP_AT = '2026-12-03T02:00:00.000Z';
const BACKUPS_SHOWN = backupsResponseSchema.parse({
  available: true,
  place: { kind: 'usb', path: 'E:\\Rampart backups', savedAt: '2026-11-30T10:00:00.000Z' },
  placeReachable: true,
  running: null,
  lastBackup: {
    at: BACKUP_AT,
    outcome: 'failed',
    kind: 'daily',
    file: null,
    bytes: null,
    code: 'place_unreachable',
    message: 'Rampart couldn’t reach E:\\Rampart backups. Plug the USB drive in.',
  },
  lastGood: {
    at: '2026-12-02T02:00:00.000Z',
    file: 'Rampart-backup-20261202T020000Z.rampart',
    backupId: '11111111-1111-4111-8111-111111111111',
  },
  lastTest: {
    at: '2026-12-01T03:00:00.000Z',
    outcome: 'ok',
    backupId: '11111111-1111-4111-8111-111111111111',
    code: null,
    message: null,
  },
  backups: ['20261202T020000Z', '20261201T020000Z', '20261130T150000Z'].map((stamp, i) => ({
    fileName: `Rampart-backup-${stamp}.rampart`,
    backupId: i === 2 ? null : '11111111-1111-4111-8111-111111111111',
    installId: i === 2 ? null : '22222222-2222-4222-8222-222222222222',
    createdAt:
      i === 2
        ? null
        : `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}T02:00:00.000Z`,
    kind: i === 2 ? null : i === 0 ? 'daily' : 'manual',
    rampartVersion: i === 2 ? null : '1.0.0',
    bytes: 52_428_800 + i,
    sheetCurrent: i === 0,
    opensHere: i !== 2,
    damaged: i === 2,
  })),
});
const SHEET_SHOWN = recoverySheetStateSchema.parse({
  state: 'active',
  activeSince: '2026-11-30T10:00:00.000Z',
  checkedAt: '2026-11-30T10:00:00.000Z',
  checkDue: true,
  checkPosition: 3,
  helperCopyAt: null,
});
const PLACES_SHOWN = backupPlacesResponseSchema.parse({
  drives: [
    { root: 'E:\\', label: 'BACKUP', kind: 'usb', freeBytes: 58e9, totalBytes: 64e9 },
    { root: 'F:\\', label: '', kind: 'usb', freeBytes: null, totalBytes: null },
  ],
});

/** A QR-like grid of `size` modules: the three finder squares and a scatter, as one SVG path. */
function qrPath(size: number): string {
  const parts: string[] = [];
  for (const [x, y] of [
    [0, 0],
    [size - 7, 0],
    [0, size - 7],
  ] as const) {
    parts.push(`M${String(x)} ${String(y)}h7v7h-7z`, `M${String(x + 2)} ${String(y + 2)}h3v3h-3z`);
  }
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const finder = (x < 8 && y < 8) || (x >= size - 8 && y < 8) || (x < 8 && y >= size - 8);
      if (!finder && (x * 7 + y * 13 + x * y) % 3 === 0) {
        parts.push(`M${String(x)} ${String(y)}h1v1h-1z`);
      }
    }
  }
  return parts.join(' ');
}
const SHEET_MADE = recoverySheetCreatedSchema.parse({
  sheetId: '33333333-3333-4333-8333-333333333333',
  words: ['catapult', 'harmonica', 'overpass', 'unwritten', 'blizzard', 'dandelion'],
  qr: { path: qrPath(29), size: 29 },
  confirm: [2, 5],
});

/** Fulfils the backup routes in `context` from the fixtures above (the newest route wins). */
async function routeBackups(context: BrowserContext) {
  await context.route(
    (url) =>
      url.pathname.startsWith('/api/ops/backups') ||
      url.pathname.startsWith('/api/ops/recovery-sheet'),
    async (route) => {
      const { pathname } = new URL(route.request().url());
      const method = route.request().method();
      if (pathname === '/api/ops/backups') await route.fulfill({ json: BACKUPS_SHOWN });
      else if (pathname === '/api/ops/backups/places') await route.fulfill({ json: PLACES_SHOWN });
      else if (pathname === '/api/ops/recovery-sheet' && method === 'POST') {
        await route.fulfill({ status: 201, json: SHEET_MADE });
      } else if (pathname === '/api/ops/recovery-sheet') await route.fulfill({ json: SHEET_SHOWN });
      else await route.fulfill({ status: 404, json: { error: { code: 'not_found' } } });
    },
  );
}

// ---------- the test ----------

/** A browser context signed in as the seeded admin, its `/api` calls routed to the look api. */
async function lookContext(
  browser: Browser,
  baseURL: string | undefined,
  storageState: StorageState,
): Promise<BrowserContext> {
  const context = await browser.newContext({
    ...(baseURL === undefined ? {} : { baseURL }),
    storageState,
    // The look checks read settled colours; with motion on, a fade caught halfway is a blend
    // of two palette colours. Reduced motion zeroes every --rp-dur-* token, so what's read is final.
    reducedMotion: 'reduce',
  });
  await collectCspViolations(context);
  // Pages come from the config's server; their api calls go to the look api.
  // Only the api's own paths: module URLs such as /@fs/…/apps/api/src/contract also hold "/api/".
  await context.route(
    (url) => url.pathname.startsWith('/api/'),
    async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === '/api/ops/status') {
        // The fixtures above, a fresh run being the all-OK one.
        await route.fulfill({
          json: url.searchParams.get('fresh') === 'true' ? STATUS_OK : STATUS_TODO,
        });
        return;
      }
      const response = await route.fetch({ url: `${API_ORIGIN}${url.pathname}${url.search}` });
      await route.fulfill({ response });
    },
  );
  return context;
}

/**
 * `/ssp?tab=<id>` for each SSP tab shown, in tab order. AI drafts are off here (no Ollama), so the
 * AI drafts tab isn't one of them: `?tab=ai-drafts` falls back to the first tab, as it should.
 */
const SSP_TAB_VIEWS = shownTabs(false).map((tab) => ({
  name: `/ssp?tab=${tab.id}`,
  path: `/ssp?tab=${tab.id}`,
  label: tab.label,
}));

test.describe('look', () => {
  let storageState: StorageState;
  let seeded: Seeded;

  test.beforeAll(async ({ playwright }) => {
    test.setTimeout(180_000);
    await startApi();
    // Seed through the look api once; both tests sign in with its session cookie.
    const request = await playwright.request.newContext({ baseURL: API_ORIGIN });
    seeded = await seed(request);
    storageState = await request.storageState();
    await request.dispose();
  });
  test.afterAll(async () => {
    await stopApi();
  });

  test('look holds on every route', async ({ browser }, testInfo) => {
    test.setTimeout(240_000);
    const context = await lookContext(browser, testInfo.project.use.baseURL, storageState);
    const page = await context.newPage();

    // Every route the Primary nav offers, as the signed-in user sees it.
    await page.setViewportSize({ width: WIDTHS[0], height: 900 });
    await open(page, '/');
    const routes = await page
      .getByRole('navigation', { name: 'Primary' })
      .getByRole('link')
      .evaluateAll((links) => links.map((link) => link.getAttribute('href') ?? ''));
    expect(routes).toContain('/');
    expect(routes).toContain('/ssp');

    const barred = requirementByNist(catalog, '3.1.20');
    const views: { name: string; path: string; label?: string }[] = [
      ...routes.map((path) => ({ name: path, path })),
      // The requirement detail: the objective radios, notes, statement and the two SSP fields.
      {
        name: '/assessment (detail)',
        path: `/assessment?family=${barred.family}&req=${encodeURIComponent(barred.id)}`,
      },
      // Every SSP tab, each with its seeded data.
      ...SSP_TAB_VIEWS,
    ];

    const found: string[] = [];
    let checked = 0;
    let cspChecked = 0;
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 900 });
      for (const view of views) {
        await open(page, view.path);
        if (view.label !== undefined) {
          await expect(page.getByRole('tab', { selected: true })).toHaveText(view.label);
        }
        if (view.path === '/ssp?tab=export') {
          // Measure the pre-export check with its findings on screen, not while it runs.
          await expect(page.locator('[data-tone] [data-message]').first()).toBeVisible();
        }
        const facts = await page.evaluate(collectFacts);
        checked += facts.texts.length;
        cspChecked += 1;
        const lines = [...violations(facts, width), ...(await cspViolations(page))];
        for (const line of lines) found.push(`${String(width)}px ${view.name} ${line}`);
      }
      if (width === PHONE) {
        // The phone nav is behind Menu.
        await open(page, '/');
        await page.getByRole('button', { name: 'Menu' }).click();
        await expect(page.getByRole('navigation', { name: 'Primary' })).toBeVisible();
        const facts = await page.evaluate(collectFacts);
        const lines = [...violations(facts, width), ...(await cspViolations(page))];
        for (const line of lines) found.push(`${String(width)}px / (menu open) ${line}`);
      }
    }
    // The pages were served under the strict CSP, so zero violations means something.
    const served = await context.request.get('/');
    await context.close();

    expect(served.headers()['content-security-policy']).toMatch(/^default-src 'self'; /);
    expect(checked, 'text elements checked').toBeGreaterThan(100);
    expect(cspChecked, 'pages checked for CSP violations').toBe(views.length * WIDTHS.length);
    expect([...new Set(found)], [...new Set(found)].join('\n')).toEqual([]);
  });

  test('the footer and About hold the look', async ({ browser }, testInfo) => {
    test.setTimeout(120_000);
    const context = await lookContext(browser, testInfo.project.use.baseURL, storageState);
    const page = await context.newPage();
    const found: string[] = [];
    let checked = 0;
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 900 });
      // The footer: the credit as visible text, then About, which opens the page.
      await open(page, '/');
      const footer = page.getByRole('contentinfo');
      await expect(footer.getByText(AUTHOR_CREDIT, { exact: true })).toBeVisible();
      found.push(...(await measure(page, width, '/ (footer)')));
      await footer.getByRole('link', { name: 'About' }).click();
      await expect(page).toHaveURL(/\/about$/);
      await expect(
        page.getByRole('heading', { level: 1, name: `About ${PRODUCT_NAME}` }),
      ).toBeVisible();
      await expect(page.getByRole('main').getByText(AUTHOR_CREDIT, { exact: true })).toBeVisible();
      found.push(...(await measure(page, width, '/about')));
      checked += (await page.evaluate(collectFacts)).texts.length;
    }
    await context.close();
    expect(checked, 'text elements checked').toBeGreaterThan(10);
    expect([...new Set(found)], [...new Set(found)].join('\n')).toEqual([]);
  });

  test('the status page holds the look', async ({ browser }, testInfo) => {
    test.setTimeout(120_000);
    const context = await lookContext(browser, testInfo.project.use.baseURL, storageState);
    const page = await context.newPage();
    const found: string[] = [];
    let checked = 0;
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 900 });
      await open(page, '/status');
      // One thing to do, the red block, with its one button.
      const block = page.getByRole('region', { name: /1 THING TO DO/ });
      await expect(block).toBeVisible();
      await expect(block.getByRole('button')).toHaveCount(1);
      found.push(...(await measure(page, width, '/status (one thing to do)')));
      // "Show me how" opens the numbered steps and the button now says "Check again".
      await block.getByRole('button', { name: 'Show me how' }).click();
      await expect(page.getByRole('list', { name: /^How to / })).toBeVisible();
      found.push(...(await measure(page, width, '/status (steps)')));
      // The IT details, in Space Mono.
      await page.getByRole('button', { name: /Details for your IT helper/ }).click();
      await expect(page.getByText('Version 1.0.0')).toBeVisible();
      found.push(...(await measure(page, width, '/status (IT details)')));
      // "I did it. Check again" asks for a fresh run: the blue block with no button.
      await block.getByRole('button', { name: 'I did it. Check again' }).click();
      const ok = page.getByRole('region', { name: /ALL OK/ });
      await expect(ok).toBeVisible();
      await expect(ok.getByRole('button')).toHaveCount(0);
      found.push(...(await measure(page, width, '/status (all OK)')));
      checked += (await page.evaluate(collectFacts)).texts.length;
    }
    await context.close();
    expect(checked, 'text elements checked').toBeGreaterThan(20);
    expect([...new Set(found)], [...new Set(found)].join('\n')).toEqual([]);
  });

  test('the backup pages hold the look', async ({ browser }, testInfo) => {
    test.setTimeout(120_000);
    const context = await lookContext(browser, testInfo.project.use.baseURL, storageState);
    await routeBackups(context);
    const page = await context.newPage();
    const found: string[] = [];
    let checked = 0;
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 900 });

      // The Backups page: the place, the last ones in words, Back up now, the sheet, the list.
      await open(page, '/backups');
      await expect(page.getByRole('list', { name: 'Backups in this place' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Back up now' })).toBeVisible();
      found.push(...(await measure(page, width, '/backups')));
      checked += (await page.evaluate(collectFacts)).texts.length;
      // Change: the wizard's choices, the USB drive first and recommended.
      await page.getByRole('button', { name: 'Change' }).click();
      await expect(page.getByText('Recommended')).toBeVisible();
      await page.getByText('Another place', { exact: true }).click();
      await expect(page.getByLabel('The folder', { exact: true })).toBeVisible();
      found.push(...(await measure(page, width, '/backups (change)')));

      // A new Recovery Sheet: the warning, the sheet, then its two words.
      await open(page, '/backups/recovery-sheet');
      found.push(...(await measure(page, width, '/backups/recovery-sheet')));
      await page.getByRole('button', { name: 'Make a new sheet' }).click();
      const sheet = page.getByRole('article', { name: 'Recovery Sheet' });
      await expect(sheet.getByText('KEEP THIS SAFE')).toBeVisible();
      await expect(sheet.getByRole('listitem')).toHaveCount(6);
      await expect(sheet.getByRole('img', { name: /QR code/ })).toBeVisible();
      // The words are in Space Mono.
      const wordFont = await sheet
        .getByText('catapult', { exact: true })
        .evaluate((el) => getComputedStyle(el).fontFamily);
      expect(wordFont).toMatch(/Space Mono/);
      found.push(...(await measure(page, width, '/backups/recovery-sheet (sheet)')));
      await page.getByRole('button', { name: 'Next' }).click();
      await expect(page.getByLabel('Word 2')).toBeVisible();
      found.push(...(await measure(page, width, '/backups/recovery-sheet (words)')));

      // The yearly check.
      await open(page, '/backups/check');
      await expect(page.getByLabel('Word 3')).toBeVisible();
      found.push(...(await measure(page, width, '/backups/check')));
    }
    await context.close();
    expect(checked, 'text elements checked').toBeGreaterThan(20);
    expect([...new Set(found)], [...new Set(found)].join('\n')).toEqual([]);
  });

  test('the restore screens hold the look', async ({ browser }, testInfo) => {
    test.setTimeout(120_000);
    const baseURL = testInfo.project.use.baseURL;
    const found: string[] = [];
    let checked = 0;

    // This computer and another Rampart's backups: the confirm, the words, and Restoring.
    const admin = await lookContext(browser, baseURL, storageState);
    await routeBackups(admin);
    const shown = BACKUPS_SHOWN as Extract<typeof BACKUPS_SHOWN, { available: true }>;
    const withOther = {
      ...shown,
      backups: shown.backups.map((b, i) => (i === 1 ? { ...b, opensHere: false } : b)),
    };
    // Newest route wins: the list with one backup from another Rampart, and a restore that stays
    // in progress so Restoring can be seen.
    await admin.route(
      (url) => url.pathname === '/api/ops/backups',
      (route) => route.fulfill({ json: withOther }),
    );
    await admin.route(
      (url) => url.pathname === '/api/ops/restore/result',
      (route) => route.fulfill({ json: { state: 'idle', at: null, message: null } }),
    );
    await admin.route(
      (url) => url.pathname === '/api/ops/restore',
      (route) => route.fulfill({ status: 202, json: { state: 'staging' } }),
    );
    const adminPage = await admin.newPage();

    // The Setup page on a new computer: a drive or folder, a backup, the words.
    const fresh = await lookContext(browser, baseURL, SIGNED_OUT);
    await fresh.route(
      (url) => url.pathname === '/api/session',
      (route) => route.fulfill({ json: { setupRequired: true, user: null, csrfToken: null } }),
    );
    await fresh.route(
      (url) => url.pathname === '/api/setup/restore',
      (route) => {
        const place = new URL(route.request().url()).searchParams.get('place');
        return route.fulfill({
          json: {
            available: true,
            drives: PLACES_SHOWN.drives,
            backups: place === null ? [] : withOther.backups,
          },
        });
      },
    );
    const freshPage = await fresh.newPage();

    for (const width of WIDTHS) {
      await adminPage.setViewportSize({ width, height: 900 });
      await open(adminPage, '/backups');
      await adminPage
        .getByRole('button', { name: /^Restore the backup from .*2026/ })
        .first()
        .click();
      await expect(adminPage.getByRole('heading', { name: 'Restore this backup?' })).toBeVisible();
      found.push(...(await measure(adminPage, width, '/backups (restore here)')));
      checked += (await adminPage.evaluate(collectFacts)).texts.length;
      await adminPage.getByRole('button', { name: 'Restore this backup' }).click();
      await expect(adminPage.getByRole('heading', { name: /Restoring/ })).toBeVisible();
      found.push(...(await measure(adminPage, width, '/backups (restoring)')));

      await open(adminPage, '/backups');
      await adminPage
        .getByRole('button', { name: /^Restore the backup from .*2026/ })
        .nth(1)
        .click();
      await expect(adminPage.getByLabel('Word 6')).toBeVisible();
      found.push(...(await measure(adminPage, width, '/backups (restore another)')));
      await adminPage.getByRole('button', { name: /Details for your IT helper/ }).click();
      await expect(adminPage.getByLabel('Backup password')).toBeVisible();
      found.push(...(await measure(adminPage, width, '/backups (restore another, details)')));

      await freshPage.setViewportSize({ width, height: 900 });
      await open(freshPage, '/');
      await expect(freshPage.getByRole('button', { name: 'Restore from a backup' })).toBeVisible();
      found.push(...(await measure(freshPage, width, 'setup page')));
      await freshPage.getByRole('button', { name: 'Restore from a backup' }).click();
      await expect(
        freshPage.getByRole('heading', { name: 'Where are your backups?' }),
      ).toBeVisible();
      found.push(...(await measure(freshPage, width, 'setup restore (place)')));
      await freshPage.getByRole('radio').first().check({ force: true });
      await freshPage.getByRole('button', { name: 'Next' }).click();
      await expect(freshPage.getByRole('heading', { name: 'Which backup?' })).toBeVisible();
      found.push(...(await measure(freshPage, width, 'setup restore (backup)')));
      await freshPage.getByRole('button', { name: 'Next' }).click();
      await expect(freshPage.getByLabel('Word 1')).toBeVisible();
      found.push(...(await measure(freshPage, width, 'setup restore (words)')));
    }
    await admin.close();
    await fresh.close();
    expect(checked, 'text elements checked').toBeGreaterThan(5);
    expect([...new Set(found)], [...new Set(found)].join('\n')).toEqual([]);
  });

  test('seeded workspace shows its data', async ({ browser }, testInfo) => {
    test.setTimeout(120_000);
    const context = await lookContext(browser, testInfo.project.use.baseURL, storageState);
    const page = await context.newPage();
    await page.setViewportSize({ width: WIDTHS[0], height: 900 });

    // Identification & roles: the profile, the roles table and its totals.
    await open(page, '/ssp?tab=identification');
    await expect(page.getByLabel('System security officer', { exact: true })).toHaveValue(
      SSP_PROFILE.securityOfficer,
    );
    const roles = page.getByRole('table', { name: 'System roles' });
    await expect(roles.getByRole('row', { name: /System administrator/ })).toContainText('Yes');
    await expect(roles.getByRole('row', { name: /Design engineer/ })).toContainText('No');
    await expect(page.getByText('14 users · 2 privileged')).toBeVisible();

    // Environment: a narrative and both diagrams, one embedded and one CUI reference.
    await open(page, '/ssp?tab=environment');
    await expect(page.getByLabel('Network topology')).toHaveValue(SSP_PROFILE.topologyNarrative);
    await expect(page.getByRole('row', { name: /Enclave network/ })).toContainText(
      'Embedded image',
    );
    await expect(page.getByRole('row', { name: /CUI path/ })).toContainText(
      'Referenced — contains CUI',
    );

    // Assets: one per category, the out-of-scope one with its justification.
    await open(page, '/ssp?tab=assets');
    await expect(page.getByText('5 assets')).toBeVisible();
    const outOfScope = page.getByRole('table', { name: /Out-of-Scope Assets · 1/ });
    await expect(outOfScope.getByRole('row', { name: /Guest Wi-Fi/ })).toContainText(
      'Physically separate network; no CUI.',
    );

    // Service providers & matrix: the provider, and the ESP row that names it.
    await open(page, '/ssp?tab=providers');
    const providers = page.getByRole('table', { name: 'Service providers · 1' });
    await expect(providers.getByRole('row', { name: /Northwind Cloud/ })).toContainText(
      'FedRAMP Moderate',
    );
    await expect(page.getByLabel(`Party for ${seeded.espRequirementId}`)).toHaveValue('esp');
    await expect(page.getByLabel(`Provider for ${seeded.espRequirementId}`)).toHaveValue(
      seeded.providerId,
    );
    await expect(page.getByText('1 of 110 assigned')).toBeVisible();

    // Document control: the overdue review, a manual revision and an approval.
    await open(page, '/ssp?tab=document-control');
    await expect(page.getByText('Review overdue', { exact: true })).toBeVisible();
    await expect(page.getByRole('row', { name: /Added the enclave diagrams/ })).toContainText(
      'Manual',
    );
    await expect(page.getByRole('row', { name: /Avery Approver/ })).toContainText(APPROVED_ON);

    // Lint & export: the future-tense statement's finding, linked to its requirement.
    await open(page, '/ssp?tab=export');
    const future = page
      .locator('[data-tone]')
      .filter({ has: page.getByText('Future-tense statements · 1', { exact: true }) });
    await expect(future).toHaveAttribute('data-tone', 'info');
    await expect(future.locator('[data-message]')).toHaveText([
      `${FUTURE_REQUIREMENT_ID} says "will", "TBD" (future tense).`,
    ]);
    const family = requirementById(catalog, FUTURE_REQUIREMENT_ID).family;
    await expect(
      future.getByRole('link', { name: `Open ${FUTURE_REQUIREMENT_ID}`, exact: true }),
    ).toHaveAttribute('href', `/assessment?family=${family}&req=${FUTURE_REQUIREMENT_ID}`);

    // Dashboard: the overdue review in Needs attention, linking to document control.
    await open(page, '/');
    const overdue = page.getByRole('link', { name: /^SSP review overdue: due / });
    await expect(overdue).toHaveText(
      `SSP review overdue: due ${SSP_PROFILE.nextReviewDate} · ${String(-REVIEW_DUE_IN_DAYS)} days overdue`,
    );
    await expect(overdue).toHaveAttribute('href', '/ssp?tab=document-control');

    // The assessment detail shows both new fields on 3.1.20.
    const barred = requirementByNist(catalog, '3.1.20');
    await open(page, `/assessment?family=${barred.family}&req=${encodeURIComponent(barred.id)}`);
    await expect(page.getByLabel('Planned implementation')).toHaveValue(PLANNED);
    await expect(page.getByLabel('N/A rationale')).toHaveValue(NA_RATIONALE);
    await context.close();
  });

  test('auth screens hold the look', async ({ browser, playwright }, testInfo) => {
    test.setTimeout(180_000);
    const baseURL = testInfo.project.use.baseURL;
    const requests: APIRequestContext[] = [];
    const lookApi = async (state?: StorageState) => {
      const request = await playwright.request.newContext({
        baseURL: API_ORIGIN,
        ...(state === undefined ? {} : { storageState: state }),
      });
      requests.push(request);
      return request;
    };

    // The admin turns the notice on, through the look api.
    const admin = await api(await lookApi(storageState));
    await ensureOk(
      await admin.send('PUT', '/api/settings/sign-in-notice', { text: NOTICE }),
      'PUT notice',
    );
    // Cole's password is temporary, so his session lands on the forced change.
    const cole = await lookApi();
    expect((await signIn(cole, COLE.email, COLE.password)).mustChangePassword).toBe(true);
    // A second session for Lena, locked, so the seeded one stays open.
    const locked = await lookApi();
    await signIn(locked, LENA.email, LENA.password, { totpSecret: lenaSecret });
    expect((await (await api(locked)).send('POST', '/api/session/lock')).status()).toBe(204);

    const contexts = {
      signedOut: await lookContext(browser, baseURL, SIGNED_OUT),
      cole: await lookContext(browser, baseURL, await cole.storageState()),
      locked: await lookContext(browser, baseURL, await locked.storageState()),
      admin: await lookContext(browser, baseURL, storageState),
      tooMany: await lookContext(browser, baseURL, SIGNED_OUT),
      broken: await lookContext(browser, baseURL, storageState),
    };
    // A broken chain, answered here: the look api's own log is intact. A later route wins.
    await contexts.broken.route(
      (url) => url.pathname === '/api/audit/verify',
      (route) => route.fulfill({ status: 200, json: BROKEN_VERIFY }),
    );
    // The look api's own answer, so the intact screen's hash is known.
    const intact = await admin.read('/api/audit/verify', auditVerifyResponseSchema);
    expect(intact.ok, 'the look api log verifies').toBe(true);
    expect(intact.headHash).not.toBeNull();
    // The shell's 429: the session read is refused with a wait. A later route wins.
    await contexts.tooMany.route(
      (url) => url.pathname === '/api/session',
      (route) =>
        route.fulfill({
          status: 429,
          json: {
            error: {
              code: 'too_many_attempts',
              message: 'Too many requests. Try again later.',
              requestId: 'look-check',
              details: { retryAfterSeconds: 42 },
            },
          },
        }),
    );

    const lockHeading = (page: Page) =>
      page.getByRole('heading', { level: 1, name: 'Session locked' });
    const screens: {
      name: string;
      context: BrowserContext;
      path: string;
      ready: (page: Page) => Promise<void>;
      /** Extra measures for this screen, after the shared ones. */
      facts?: (page: Page, width: number) => Promise<string[]>;
    }[] = [
      {
        name: 'sign-in notice',
        context: contexts.signedOut,
        path: '/',
        ready: async (page) => {
          await expect(page.getByRole('region', { name: 'System use notice' })).toBeVisible();
        },
      },
      {
        name: 'sign-in form after the notice',
        context: contexts.signedOut,
        path: '/',
        ready: async (page) => {
          await page.getByRole('button', { name: 'Acknowledge and continue' }).click();
          await expect(page.getByLabel('Password', { exact: true })).toBeVisible();
        },
      },
      {
        name: 'forced change password',
        context: contexts.cole,
        path: '/',
        ready: async (page) => {
          await expect(page.getByTestId('change-password-forced')).toBeVisible();
        },
      },
      {
        name: 'forced change password (refused)',
        context: contexts.cole,
        path: '/',
        ready: async (page) => {
          await page.getByLabel('Current password').fill(COLE.password);
          await page.getByLabel('New password', { exact: true }).fill(TOO_COMMON);
          await page.getByLabel('Confirm new password').fill(TOO_COMMON);
          await page.getByRole('button', { name: 'Change password' }).click();
          await expect(
            page.getByText('This password is too common. Choose another.', { exact: true }),
          ).toBeVisible();
        },
      },
      {
        name: 'lock screen',
        context: contexts.locked,
        path: '/',
        ready: async (page) => {
          await expect(lockHeading(page)).toBeVisible();
        },
      },
      {
        name: 'lock screen (wrong password)',
        context: contexts.locked,
        path: '/',
        ready: async (page) => {
          await expect(lockHeading(page)).toBeVisible();
          await page.getByLabel('Password', { exact: true }).fill('not-the-password-at-all');
          await page.getByRole('button', { name: 'Unlock' }).click();
          await expect(page.getByText('Password is incorrect.', { exact: true })).toBeVisible();
        },
      },
      {
        name: '/account/password',
        context: contexts.admin,
        path: '/account/password',
        ready: async (page) => {
          await expect(
            page.getByRole('heading', { level: 1, name: 'Change password' }),
          ).toBeVisible();
        },
      },
      {
        name: '/settings (notice on)',
        context: contexts.admin,
        path: '/settings',
        ready: async (page) => {
          await expect(page.getByLabel('Notice text')).toHaveValue(NOTICE);
          await expect(page.getByText(/^Loading/)).toHaveCount(0);
        },
      },
      {
        name: 'too many requests',
        context: contexts.tooMany,
        path: '/',
        ready: async (page) => {
          await expect(
            page.getByText('Too many requests. Try again in 42 seconds.', { exact: true }),
          ).toBeVisible();
          await expect(page.getByRole('button', { name: 'Retry' })).toBeVisible();
        },
      },
      {
        name: '/settings (audit log intact)',
        context: contexts.admin,
        path: '/settings',
        ready: (page) => verifyAuditLog(page, 'Audit log intact'),
        facts: (page, width) =>
          verifyResultFacts(page, width, 'audit log intact', intact.headHash ?? ''),
      },
      {
        name: '/settings (audit log broken)',
        context: contexts.broken,
        path: '/settings',
        ready: (page) => verifyAuditLog(page, 'Audit log broken'),
        facts: (page, width) =>
          verifyResultFacts(page, width, 'audit log broken', BROKEN_VERIFY.headHash ?? ''),
      },
    ];

    const found: string[] = [];
    let cspChecked = 0;
    for (const width of WIDTHS) {
      for (const screen of screens) {
        const page = await screen.context.newPage();
        await page.setViewportSize({ width, height: 900 });
        await page.goto(screen.path);
        await screen.ready(page);
        found.push(...(await measure(page, width, screen.name)));
        if (screen.facts !== undefined) found.push(...(await screen.facts(page, width)));
        cspChecked += 1;
        await page.close();
      }
    }
    for (const context of Object.values(contexts)) await context.close();

    // Two-step sign-in's screens, for a new user per width (each width enrolls once): enrollment,
    // the recovery codes it shows, then the challenge at the user's next sign-in.
    let mfaChecked = 0;
    for (const width of WIDTHS) {
      const mia = { email: `mia-${String(width)}@example.test`, password: 'mia-look-pass-1' };
      await admin.write(
        'POST',
        '/api/users',
        { ...mia, displayName: `Mia ${String(width)}`, role: 'contributor' },
        userResponseSchema,
      );
      const opened = async (name: string) => {
        const request = await lookApi();
        await signIn(request, mia.email, mia.password, { mfa: 'password_only' });
        const context = await lookContext(browser, baseURL, await request.storageState());
        const page = await context.newPage();
        await page.setViewportSize({ width, height: 900 });
        await page.goto('/');
        await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
        return { context, page };
      };

      const enroll = await opened('Set up two-step sign-in');
      await expect(
        enroll.page.getByRole('img', { name: 'QR code for your authenticator app' }),
      ).toBeVisible();
      const key = enroll.page.getByTestId('mfa-manual-key');
      found.push(...(await measure(enroll.page, width, 'two-step enrollment')));
      const keyFont = await key.evaluate((el) => getComputedStyle(el).fontFamily);
      if (!keyFont.includes('Space Mono')) {
        found.push(`${String(width)}px two-step enrollment: the key is in ${keyFont}`);
      }
      mfaChecked += 1;

      await enroll.page
        .getByLabel('6-digit code')
        .fill(await nextTotpCode(manualKey(await key.innerText())));
      await enroll.page.getByRole('button', { name: 'Confirm' }).click();
      await expect(
        enroll.page.getByRole('heading', { level: 1, name: 'Save your recovery codes' }),
      ).toBeVisible();
      await expect(enroll.page.getByTestId('recovery-codes').getByRole('listitem')).toHaveCount(10);
      found.push(...(await measure(enroll.page, width, 'recovery codes')));
      mfaChecked += 1;
      await enroll.context.close();

      const challenge = await opened('Enter your code');
      await expect(challenge.page.getByLabel('6-digit code')).toBeVisible();
      found.push(...(await measure(challenge.page, width, 'two-step challenge')));
      mfaChecked += 1;
      await challenge.context.close();
    }

    // Turn the notice off again.
    await ensureOk(
      await admin.send('PUT', '/api/settings/sign-in-notice', { text: null }),
      'clear notice',
    );
    for (const request of requests) await request.dispose();

    expect(cspChecked, 'screens checked for CSP violations').toBe(screens.length * WIDTHS.length);
    expect(mfaChecked, 'two-step screens checked').toBe(3 * WIDTHS.length);
    expect([...new Set(found)], [...new Set(found)].join('\n')).toEqual([]);
  });
});
