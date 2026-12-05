// The move rehearsal (sprint beta-on-my-pc, M1; contract "The move rehearsal"): the move runbook's
// own blocks (docs/runbook-move-to-installer.md), pasted in order into one Windows PowerShell 5.1
// window, move a copy of a Docker install onto Rampart installed by Setup.exe, and every record
// comes across.
//
// The plan of which blocks run, and why each other one doesn't, is checked everywhere from the
// runbook's text. The rehearsal itself installs Rampart with Setup.exe (Windows services, a task,
// a firewall rule and a root) and grants a folder to Rampart's account, so it runs only on a CI
// windows runner (pod-ci.yml's move-rehearsal job): CI=true and RUNNER_OS=Windows, with
// RAMPART_SETUP_DIR set to the folder of Setup.exe files and RAMPART_PACKAGE_DIR to the app folder.
// With either set anywhere else the file fails before anything runs.
//
// The Docker install is a stand-in: a Windows runner can't run Linux containers. It has the same
// data in the same shape: Postgres 17 (UTF8, locale C) from the app folder's pgsql, signed in to as
// its superuser with SCRAM on port 5491, a key file, and a folder file store (STORAGE_PATH) where
// the Docker install has its bucket; the export reads both through the same FileStore. It is
// seeded through the built api in local mode, as the human's install was. Its env file has the
// runbook's shape, with its own prefix, rampart-rehearsal: never the human's.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { loadCatalog } from '@rampart/catalog';
import { checkPoamEligibility } from '@rampart/rules/poam';
import { base32Decode } from '../../apps/api/src/auth/mfa/base32.ts';
import { totpAt } from '../../apps/api/src/auth/mfa/totp.ts';
import { auditVerifyResponseSchema } from '../../apps/api/src/contract/audit.ts';
import { sessionResponseSchema } from '../../apps/api/src/contract/auth.ts';
import { CSRF_HEADER } from '../../apps/api/src/contract/common.ts';
import { evidenceItemResponseSchema } from '../../apps/api/src/contract/evidence.ts';
import { FILE_NAME_HEADER } from '../../apps/api/src/contract/files.ts';
import { mfaEnrollmentResponseSchema } from '../../apps/api/src/contract/mfa.ts';
import {
  RESTORE_STATES,
  restoreStateResponseSchema,
  setupRestoreResponseSchema,
} from '../../apps/api/src/contract/ops.ts';
import { policyResponseSchema } from '../../apps/api/src/contract/policies.ts';
import {
  PLACEHOLDERS,
  RUNBOOK,
  matchPlan,
  openWindow,
  powershellBlocks,
  saidOk,
  withPlaceholders,
  type Placeholder,
  type PlannedBlock,
  type PowerShellWindow,
  type Printed,
} from './helpers/runbook-blocks.ts';

const REFUSAL = 'refusing to run the move rehearsal outside CI';
const root = join(import.meta.dirname, '..', '..');

function readRunbook(): string {
  return readFileSync(join(root, RUNBOOK), 'utf8').replace(/\r\n/g, '\n');
}

// ---------------------------------------------------------------------------------------------
// The plan: every block of the runbook, run or skipped with its reason.

const DOCKER = "Docker: a Windows runner can't run the install's Linux containers";

/** The runbook's blocks, in its order: the ones the rehearsal runs, and why it skips the rest. */
const PLAN: readonly PlannedBlock[] = [
  { id: 'top', section: '', holds: "$Repo = '<" },
  { id: 'env', section: '', holds: 'Get-Content "$Install\\rampart.env"' },
  { id: 'move-folder', section: '1. Before', holds: 'must be empty' },
  { id: 'ports', section: '1. Before', holds: 'excludedportrange' },
  {
    id: 'room',
    section: '1. Before',
    holds: '--entrypoint du postgres',
    skip: `${DOCKER}: it measures the volumes with the install's Postgres image`,
  },
  {
    id: 'cold-copy',
    section: '2. Cold copy',
    holds: 'SHA256SUMS.csv',
    skip: `${DOCKER}: it stops them and copies their volumes with the install's Postgres image`,
  },
  {
    id: 'download',
    section: '3. Setup.exe',
    holds: 'gh run download',
    skip: "gh: it downloads main's CI artifact; the rehearsal checks the job's own Rampart-Setup-2.exe against its .sha256, as this block checks the download",
  },
  {
    id: 'run-setup',
    section: '3. Setup.exe',
    holds: 'Start-Process',
    skip: "Setup's pages need someone to click through them: the rehearsal runs the same Setup.exe silently",
  },
  { id: 'export', section: '4. Export', holds: 'backup.js' },
  { id: 'grant', section: '5. Access', holds: '/grant' },
  {
    id: 'notepad',
    section: '6. Restore',
    holds: 'notepad',
    skip: "Notepad needs someone to read it: the rehearsal reads the unlock file and types its six words through the Setup page's own api",
  },
  { id: 'after', section: '8. After', holds: 'Remove-Item' },
  {
    id: 'stop-docker',
    section: '8. After',
    holds: 'docker compose',
    skip: `${DOCKER}: it stops them`,
  },
  {
    id: 'back-docker',
    section: 'Going back',
    holds: 'up -d --wait',
    skip: `Going back: ${DOCKER}`,
  },
  {
    id: 'back-start',
    section: 'Going back',
    holds: 'corepack pnpm start',
    skip: 'Going back: it starts the Docker install, which the rehearsal never stopped for real',
  },
];

/** The blocks the rehearsal runs, in order (contract "The move rehearsal" › Run). */
const RUN = ['top', 'env', 'move-folder', 'ports', 'export', 'grant', 'after'] as const;
type RunId = (typeof RUN)[number];

/** The rehearsal's own names, never the human's install's. */
const PREFIX = 'rampart-rehearsal';
const SOURCE_PG_PORT = 5491;
const SOURCE_WEB_PORT = 3231;
/** On the runner's D:, as the runbook asks for `$Move` (the data folder is on C:). */
const REHEARSAL = 'D:\\rampart-rehearsal';
const programDir = win32.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Rampart');

/** The four folders the rehearsal sets at the top of its window. */
function rehearsalFolders(move: string): Record<Placeholder, string> {
  return {
    $Repo: root,
    $Install: win32.join(REHEARSAL, 'install'),
    $Move: move,
    $App: programDir,
  };
}

/** The stand-in's own places: its Postgres's data, its file store and its key. */
const SOURCE = {
  pgData: win32.join(REHEARSAL, 'volumes', 'pgdata'),
  files: win32.join(REHEARSAL, 'volumes', 'files'),
  key: win32.join(REHEARSAL, 'install', 'key', 'rampart-secret.key'),
};

/** The stand-in's env file, in the runbook's shape: what its blocks read, with its own prefix. */
function envFileText(password: string): string {
  return [
    "# The move rehearsal's stand-in for a Docker install (tests/repo/installer-move.test.ts).",
    `DATABASE_URL=postgres://rampart:${password}@127.0.0.1:${String(SOURCE_PG_PORT)}/rampart`,
    `STORAGE_PATH=${SOURCE.files}`,
    `SECRET_KEY_PATH=${SOURCE.key}`,
    `WEB_PORT=${String(SOURCE_WEB_PORT)}`,
    `RAMPART_INSTALL_VOLUME_PREFIX=${PREFIX}`,
    '',
  ].join('\r\n');
}

/** Each run block's text as the rehearsal pastes it. */
function runScripts(move: string): Record<RunId, string> {
  const matched = matchPlan(powershellBlocks(readRunbook()), PLAN);
  const scripts: Partial<Record<RunId, string>> = {};
  for (const { block, planned } of matched) {
    if (planned.skip !== undefined) continue;
    scripts[planned.id as RunId] = withPlaceholders(block.code, rehearsalFolders(move));
  }
  return scripts as Record<RunId, string>;
}

describe('the rehearsal plan', () => {
  it("the rehearsal runs the runbook's own blocks", () => {
    const blocks = powershellBlocks(readRunbook());
    const matched = matchPlan(blocks, PLAN);

    // Every block of the runbook is planned exactly once, in its order.
    expect(matched.map(({ block }) => block.at)).toEqual(blocks.map((block) => block.at));
    expect(matched.map(({ planned }) => planned.id)).toEqual(PLAN.map((planned) => planned.id));
    // One the plan doesn't know of, or a planned one the runbook lost, stops the rehearsal.
    const extra = { at: `${RUNBOOK}:0`, section: '4. Export', code: "'a block of its own'" };
    expect(() => matchPlan([...blocks, extra], PLAN)).toThrow(/is named by 0 planned blocks/);
    expect(() => matchPlan(blocks.slice(1), PLAN)).toThrow(/top names 0 blocks/);

    // The run list is the contract's, and each block it skips says why.
    expect(PLAN.filter((planned) => planned.skip === undefined).map(({ id }) => id)).toEqual([
      ...RUN,
    ]);
    for (const planned of PLAN.filter((each) => each.skip !== undefined)) {
      expect(planned.skip?.length ?? 0, planned.id).toBeGreaterThan(20);
    }

    // What runs is the runbook's text: only the four placeholder lines differ, each set to its
    // folder, all in the top block.
    const move = win32.join(REHEARSAL, 'move');
    const folders = rehearsalFolders(move);
    const scripts = runScripts(move);
    for (const { block, planned } of matched) {
      if (planned.skip !== undefined) continue;
      const ran = scripts[planned.id as RunId].split('\n');
      const doc = block.code.split('\n');
      expect(ran, planned.id).toHaveLength(doc.length);
      const changed = doc.flatMap((line, i) => (ran[i] === line ? [] : [[line, ran[i]]]));
      if (planned.id !== 'top') {
        expect(changed, planned.id).toEqual([]);
        continue;
      }
      expect(changed.map(([, line]) => line)).toEqual(
        PLACEHOLDERS.map((name) => `${name} = '${folders[name]}'`),
      );
      for (const [line] of changed)
        expect(line).toMatch(/^\$(Repo|Install|Move|App) = '<[^'>]+>'$/);
    }
    // A folder a quote would break is refused, not pasted.
    expect(() => withPlaceholders(scripts.top, folders)).not.toThrow();
    const top = matched.find(({ planned }) => planned.id === 'top')?.block.code ?? '';
    expect(() => withPlaceholders(top, { ...folders, $Move: "D:\\it's" })).toThrow(/\$Move/);

    // Its folders: $Move on a drive other than C:, the app where Setup installs it.
    expect(folders.$Move.slice(0, 2).toUpperCase()).not.toBe('C:');
    expect(folders.$App).toBe(programDir);

    // The stand-in's env file: the runbook's shape, every line one the runbook's loader reads, its
    // own prefix and port, never the human's.
    const env = envFileText('0123abcd');
    const settings = env
      .split('\r\n')
      .filter((line) => /^[A-Z][A-Z0-9_]*=/.test(line))
      .map((line) => line.split('=', 1)[0]);
    expect(settings).toEqual([
      'DATABASE_URL',
      'STORAGE_PATH',
      'SECRET_KEY_PATH',
      'WEB_PORT',
      'RAMPART_INSTALL_VOLUME_PREFIX',
    ]);
    expect(env).toContain(`RAMPART_INSTALL_VOLUME_PREFIX=${PREFIX}\r\n`);
    expect(env).toContain(`@127.0.0.1:${String(SOURCE_PG_PORT)}/rampart`);
    expect(env).not.toMatch(/rampart-install|:5432\b|\b380\d\b/);
  });
});

// ---------------------------------------------------------------------------------------------
// The guard.

interface Rehearsal {
  setupDir: string;
  packageDir: string;
}

/**
 * The Setup.exe files and the app folder, or null to skip: only a CI windows runner may install.
 * Either set anywhere else is an error, not a skip.
 */
function rehearsalFor(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): Rehearsal | null {
  const setupDir = env.RAMPART_SETUP_DIR ?? '';
  const packageDir = env.RAMPART_PACKAGE_DIR ?? '';
  if (setupDir === '' && packageDir === '') return null;
  if (env.CI !== 'true' || env.RUNNER_OS !== 'Windows' || platform !== 'win32') {
    throw new Error(
      `RAMPART_SETUP_DIR or RAMPART_PACKAGE_DIR is set, but this isn't a CI windows runner ` +
        `(CI=true and RUNNER_OS=Windows): ${REFUSAL}, since it installs Rampart with Setup.exe`,
    );
  }
  if (setupDir === '' || packageDir === '') {
    throw new Error('the move rehearsal needs both RAMPART_SETUP_DIR and RAMPART_PACKAGE_DIR');
  }
  return { setupDir, packageDir };
}

describe('the rehearsal guard', () => {
  it('the rehearsal runs only on a CI windows runner', { timeout: 120_000 }, () => {
    const ci = { CI: 'true', RUNNER_OS: 'Windows' };
    const both = { RAMPART_SETUP_DIR: 'C:\\s', RAMPART_PACKAGE_DIR: 'C:\\p' };
    expect(rehearsalFor({}, 'win32')).toBeNull();
    expect(rehearsalFor(ci, 'win32')).toBeNull();
    expect(rehearsalFor({ ...ci, ...both }, 'win32')).toEqual({
      setupDir: 'C:\\s',
      packageDir: 'C:\\p',
    });
    for (const [env, platform] of [
      [both, 'win32'],
      [{ RAMPART_SETUP_DIR: 'C:\\s' }, 'win32'],
      [{ RAMPART_PACKAGE_DIR: 'C:\\p' }, 'win32'],
      [{ ...both, CI: 'true' }, 'win32'],
      [{ ...both, RUNNER_OS: 'Windows' }, 'win32'],
      [{ ...both, CI: '1', RUNNER_OS: 'Windows' }, 'win32'],
      [{ ...both, CI: 'true', RUNNER_OS: 'Linux' }, 'win32'],
      [{ ...both, ...ci }, 'linux'],
    ] as const) {
      expect(() => rehearsalFor(env, platform), JSON.stringify(env)).toThrow(REFUSAL);
    }
    expect(() => rehearsalFor({ ...ci, RAMPART_SETUP_DIR: 'C:\\s' }, 'win32')).toThrow(
      /needs both/,
    );

    // And as vitest runs this file: with both set and no CI, the file fails before anything runs.
    // The folders hold no Setup.exe and no app, so a rehearsal that ran would fail another way.
    const fake = mkdtempSync(join(tmpdir(), 'rampart-move-guard-'));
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
          'tests/repo/installer-move.test.ts',
          '-t',
          'the move rehearsal on a CI runner',
        ],
        {
          cwd: root,
          env: { ...env, RAMPART_SETUP_DIR: fake, RAMPART_PACKAGE_DIR: fake, NO_COLOR: '1' },
          encoding: 'utf8',
          timeout: 110_000,
        },
      );
      const output = `${child.stdout}${child.stderr}`;
      expect(child.status, output).not.toBe(0);
      expect(output).toContain(REFUSAL);
      expect(output).not.toMatch(/ENOENT|Rampart-Setup-2\.exe|initdb|powershell/i);
      expect(readdirSync(fake)).toEqual([]);
    } finally {
      rmSync(fake, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------------------------
// The rehearsal, on a CI windows runner only.

const system32 = (tool: string) =>
  win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', tool);
const dataDir = win32.join(process.env.ProgramData ?? 'C:\\ProgramData', 'Rampart');
const installFile = win32.join(dataDir, 'config', 'install.json');
const SERVICE_IDS = ['RampartPostgres', 'Rampart', 'RampartCaddy'] as const;
const logDir = join(root, 'test-results', 'move-rehearsal');

/** Restore states that end a restore: every one but the three a restore passes through. */
const RESTORE_ENDED: readonly string[] = RESTORE_STATES.filter(
  (state) => !['idle', 'staging', 'applying'].includes(state),
);

function tool(file: string, args: string[], timeout = 60_000, env?: NodeJS.ProcessEnv) {
  const result = spawnSync(file, args, {
    encoding: 'utf8',
    timeout,
    windowsHide: true,
    ...(env === undefined ? {} : { env }),
  });
  return { status: result.status, stdout: result.stdout, out: `${result.stdout}${result.stderr}` };
}

async function waitFor<T>(check: () => T | Promise<T>, ok: (value: T) => boolean, ms: number) {
  const until = Date.now() + ms;
  let value = await check();
  while (!ok(value) && Date.now() < until) {
    await new Promise((done) => setTimeout(done, 2_000));
    value = await check();
  }
  return value;
}

/** Windows' own folders and nothing of the runner's PG, database or Rampart settings. */
function plainEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) =>
        !/^(PG|DATABASE_|S3_|RAMPART_|TEST_|VITEST|STORAGE_PATH$|SECRET_KEY_PATH$|WEB_PORT$|API_PORT$|NODE_OPTIONS$|NODE_ENV$)/i.test(
          name,
        ),
    ),
  );
}

/** Every table's rows, as `countTables` counts them (`schema.table` outside public). */
const COUNT_TABLES =
  `select (case when n.nspname = 'public' then c.relname else n.nspname || '.' || c.relname end) || ' ' || (xpath('/row/n/text()', query_to_xml(format('select count(*) as n from %I.%I', n.nspname, c.relname), false, true, '')))[1]::text
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where c.relkind in ('r', 'p') and c.relpersistence <> 't'
  and n.nspname not in ('pg_catalog', 'information_schema')
  and n.nspname not like 'pg\\_toast%' and n.nspname not like 'pg\\_temp%'
  and not exists (select 1 from pg_depend d where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'e')
order by 1`.replace(/\s*\n\s*/g, ' ');

function countsOf(rows: string): Record<string, number> {
  return Object.fromEntries(
    rows
      .split(/\r?\n/)
      .filter((line) => line.trim() !== '')
      .map((line) => {
        const [name = '', count = ''] = line.trim().split(' ');
        return [name, Number(count)];
      }),
  );
}

/**
 * Each table the restore leaves with other rows than the source's, and why. None: the restore
 * checks every table's count against the backup's before it starts Rampart, and the counts here
 * are taken before anyone signs in.
 */
const NOT_THE_SOURCES: Record<string, string> = {};

/** `export`'s last line, as step 4's block keeps it in `$Install\move-export.json`. */
interface ExportAnswer {
  ok: boolean;
  command: string;
  message?: string;
  result?: {
    file: string;
    tables: Record<string, number>;
    files: number;
    audit: { checked: number; headHash: string | null };
  };
}

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

/** Every file under `dir`, at any depth, by SHA-256 of its bytes. */
function hashesUnder(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => sha256(readFileSync(join(entry.parentPath, entry.name))))
    .sort();
}

/** The api over http, as a browser on this computer uses it: cookies and the CSRF token kept. */
function httpApi(base: string) {
  const cookies = new Map<string, string>();
  let csrf = '';
  return async (
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    path: string,
    body?: unknown,
    file?: { name: string; bytes: Buffer },
  ) => {
    const headers: Record<string, string> = {};
    if (cookies.size > 0) {
      headers.cookie = [...cookies].map(([name, value]) => `${name}=${value}`).join('; ');
    }
    if (method !== 'GET' && csrf !== '') headers[CSRF_HEADER] = csrf;
    let payload: string | Blob | undefined;
    if (file !== undefined) {
      headers['content-type'] = 'application/octet-stream';
      headers[FILE_NAME_HEADER] = encodeURIComponent(file.name);
      payload = new Blob([new Uint8Array(file.bytes)]);
    } else if (body !== undefined) {
      headers['content-type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const response = await fetch(`${base}${path}`, {
      method,
      headers,
      ...(payload === undefined ? {} : { body: payload }),
      signal: AbortSignal.timeout(300_000),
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
    const session = sessionResponseSchema.safeParse(json);
    if (session.success && session.data.csrfToken !== null) csrf = session.data.csrfToken;
    return { status: response.status, text, json };
  };
}

type Api = ReturnType<typeof httpApi>;

interface Admin {
  email: string;
  password: string;
  secret: Buffer;
  lastStep: number;
}

/** A two-step code from a time step none has used yet (a used one is refused). */
async function freshCode(admin: Admin): Promise<string> {
  while (Math.floor(Date.now() / 30_000) <= admin.lastStep) {
    await new Promise((done) => setTimeout(done, 1_000));
  }
  admin.lastStep = Math.floor(Date.now() / 30_000);
  return totpAt(admin.secret, new Date());
}

async function signIn(base: string, admin: Admin): Promise<Api> {
  const api = httpApi(base);
  const session = await api('POST', '/api/session', {
    email: admin.email,
    password: admin.password,
  });
  expect(session.status, session.text).toBe(200);
  const verified = await api('POST', '/api/session/mfa/verify', { code: await freshCode(admin) });
  expect(verified.status, verified.text).toBe(200);
  return api;
}

const utcDatePlus = (days: number) =>
  new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

/**
 * The stand-in's data, through its own api: an admin with two-step sign-in, a second user,
 * objective statuses, two evidence files, a policy file and a POA&M item. Signed out after.
 */
async function seed(base: string): Promise<Admin> {
  const api = httpApi(base);
  const admin: Admin = {
    email: 'move-rehearsal@example.com',
    password: `Move-${randomBytes(12).toString('hex')}`,
    secret: Buffer.alloc(0),
    lastStep: 0,
  };
  const ok = (answer: { status: number; text: string }, status: number, what: string) => {
    expect(answer.status, `${what}: ${answer.text}`).toBe(status);
  };
  ok(
    await api('POST', '/api/setup', {
      email: admin.email,
      displayName: 'Move rehearsal',
      password: admin.password,
    }),
    201,
    'setup',
  );
  const enroll = await api('POST', '/api/session/mfa/enroll');
  ok(enroll, 200, 'enroll');
  admin.secret = base32Decode(mfaEnrollmentResponseSchema.parse(enroll.json).secret);
  ok(
    await api('POST', '/api/session/mfa/enroll/confirm', { code: await freshCode(admin) }),
    200,
    'confirm',
  );
  ok(
    await api('POST', '/api/users', {
      email: 'second-user@example.com',
      displayName: 'Second user',
      role: 'contributor',
      password: `Second-${randomBytes(12).toString('hex')}`,
    }),
    201,
    'second user',
  );

  // A requirement a POA&M can hold once it is Not Met, and the first requirement Met.
  const catalog = loadCatalog();
  const target = catalog.requirements.find(
    (r) => checkPoamEligibility(catalog, { requirementId: r.id, status: 'not_met' }).eligible,
  );
  if (target === undefined) throw new Error('no requirement a POA&M can hold');
  const statuses: [string, 'met' | 'not_met'][] = [
    ...target.objectives.map((o, i): [string, 'met' | 'not_met'] => [
      o.id,
      i === 0 ? 'not_met' : 'met',
    ]),
    ...(catalog.requirements[0]?.id === target.id
      ? []
      : (catalog.requirements[0]?.objectives ?? [])
    ).map((o): [string, 'met' | 'not_met'] => [o.id, 'met']),
  ];
  for (const [id, status] of statuses) {
    ok(
      await api('PUT', `/api/assessment/objectives/${encodeURIComponent(id)}`, {
        status,
        note: null,
      }),
      200,
      `objective ${id}`,
    );
  }
  ok(
    await api('POST', '/api/poam', {
      requirementId: target.id,
      plan: 'Fix it on every workstation before the closeout.',
      due: utcDatePlus(30),
      milestones: [],
    }),
    201,
    'POA&M item',
  );

  for (const [title, name, text] of [
    ['Firewall rule export', 'firewall-rules.txt', 'deny ip any any\n'],
    ['Access review', 'access-review.txt', 'Reviewed every account in December.\n'],
  ] as const) {
    const item = await api('POST', '/api/evidence', {
      title,
      description: null,
      containsCui: false,
    });
    ok(item, 201, title);
    const { id } = evidenceItemResponseSchema.parse(item.json).item;
    ok(
      await api('POST', `/api/evidence/${id}/versions`, undefined, {
        name,
        bytes: Buffer.from(`${text}${randomBytes(8).toString('hex')}\n`),
      }),
      201,
      `${title} file`,
    );
  }
  const policy = await api('POST', '/api/policies', {
    title: 'Access control policy',
    description: null,
    requirementIds: [target.id],
  });
  ok(policy, 201, 'policy');
  ok(
    await api(
      'POST',
      `/api/policies/${policyResponseSchema.parse(policy.json).item.id}/versions`,
      undefined,
      { name: 'access-control-policy.txt', bytes: Buffer.from('Who may reach CUI, and how.\n') },
    ),
    201,
    'policy file',
  );
  ok(await api('DELETE', '/api/session'), 204, 'sign out');
  return admin;
}

describe('the move rehearsal on a CI runner', () => {
  // Throws outside a CI windows runner when either is set: the file fails here, before anything.
  const rehearsal = rehearsalFor(process.env, process.platform);
  if (rehearsal === null) {
    it.skip('needs RAMPART_SETUP_DIR and RAMPART_PACKAGE_DIR on a CI windows runner', () =>
      undefined);
    return;
  }
  const { setupDir, packageDir } = rehearsal;
  const pgBin = (name: string) => win32.join(packageDir, 'pgsql', 'bin', `${name}.exe`);
  let sourcePassword = '';
  let admin: Admin | null = null;
  const windows: PowerShellWindow[] = [];
  let pgStarted = false;

  afterAll(async () => {
    for (const window of windows) await window.close();
    if (pgStarted) {
      spawnSync(pgBin('pg_ctl'), ['-D', SOURCE.pgData, '-m', 'fast', '-w', 'stop'], {
        env: plainEnv(),
        stdio: 'ignore',
        timeout: 90_000,
      });
    }
  });

  /** A query on the stand-in's Postgres as its superuser: its rows, unaligned. */
  function sourcePsql(sql: string): string {
    const result = tool(
      pgBin('psql'),
      [
        '-X',
        '-w',
        '-A',
        '-t',
        '-h',
        '127.0.0.1',
        '-p',
        String(SOURCE_PG_PORT),
        '-U',
        'rampart',
      ].concat(['-d', 'rampart', '-v', 'ON_ERROR_STOP=1', '-c', sql]),
      60_000,
      { ...plainEnv(), PGPASSWORD: sourcePassword },
    );
    expect(result.status, result.out).toBe(0);
    return result.stdout.trim();
  }

  /** A query on the installed Rampart's database as Postgres's superuser. */
  function installedPsql(sql: string): string {
    const password = readFileSync(
      win32.join(dataDir, 'key', 'setup', 'database-admin-password'),
      'utf8',
    ).trim();
    const port = String(installRecord().ports.postgres);
    const result = tool(
      win32.join(programDir, 'pgsql', 'bin', 'psql.exe'),
      [
        '-X',
        '-w',
        '-A',
        '-t',
        '-h',
        '127.0.0.1',
        '-p',
        port,
        '-U',
        'postgres',
        '-d',
        'rampart',
      ].concat(['-v', 'ON_ERROR_STOP=1', '-c', sql]),
      60_000,
      { ...plainEnv(), PGPASSWORD: password },
    );
    expect(result.status, result.out).toBe(0);
    return result.stdout.trim();
  }

  const installRecord = () =>
    JSON.parse(readFileSync(installFile, 'utf8')) as { ports: { app: number; postgres: number } };
  const installedBase = () => `http://127.0.0.1:${String(installRecord().ports.app)}`;

  async function appHealth(): Promise<number> {
    try {
      const response = await fetch(`${installedBase()}/api/health`, {
        signal: AbortSignal.timeout(10_000),
      });
      return response.status;
    } catch {
      return 0;
    }
  }

  function serviceState(id: string): string {
    const result = tool(system32('sc.exe'), ['query', id]);
    if (result.status === 1060) return 'missing';
    const state = /STATE\s*:\s*(\d+)/.exec(result.out)?.[1];
    return state === '4' ? 'running' : state === '1' ? 'stopped' : `state ${String(state)}`;
  }

  async function expectServing(): Promise<void> {
    const states = await waitFor(
      () => SERVICE_IDS.map(serviceState),
      (value) => value.every((state) => state === 'running'),
      180_000,
    );
    expect(states).toEqual(['running', 'running', 'running']);
    expect(await waitFor(appHealth, (status) => status === 200, 180_000)).toBe(200);
  }

  /** The stand-in: its Postgres, its env file, and its data seeded through the built api. */
  async function makeSource(): Promise<void> {
    mkdirSync(logDir, { recursive: true });
    rmSync(REHEARSAL, { recursive: true, force: true });
    mkdirSync(win32.dirname(SOURCE.key), { recursive: true });
    mkdirSync(SOURCE.files, { recursive: true });
    sourcePassword = randomBytes(24).toString('hex');
    const pwfile = win32.join(REHEARSAL, 'pwfile');
    writeFileSync(pwfile, `${sourcePassword}\n`);
    const init = tool(
      pgBin('initdb'),
      ['-D', SOURCE.pgData, '-U', 'rampart', '--pwfile', pwfile, '-A', 'scram-sha-256'].concat([
        '-E',
        'UTF8',
        '--locale=C',
      ]),
      300_000,
      plainEnv(),
    );
    rmSync(pwfile);
    expect(init.status, init.out).toBe(0);
    const pgLog = join(logDir, 'source-postgres.log');
    const started = spawnSync(
      pgBin('pg_ctl'),
      ['-D', SOURCE.pgData, '-l', pgLog, '-o', `-p ${String(SOURCE_PG_PORT)} -h 127.0.0.1`].concat([
        '-w',
        '-t',
        '60',
        'start',
      ]),
      // pg_ctl leaves the server running: it gets no pipe of this process to hold open.
      { env: plainEnv(), stdio: 'ignore', timeout: 90_000 },
    );
    pgStarted = true;
    expect(started.status, existsSync(pgLog) ? readFileSync(pgLog, 'utf8') : '(no log)').toBe(0);
    const db = tool(
      pgBin('psql'),
      ['-X', '-w', '-h', '127.0.0.1', '-p', String(SOURCE_PG_PORT), '-U', 'rampart', '-d'].concat([
        'postgres',
        '-v',
        'ON_ERROR_STOP=1',
        '-c',
        "create database rampart template template0 encoding 'UTF8' locale 'C'",
      ]),
      60_000,
      { ...plainEnv(), PGPASSWORD: sourcePassword },
    );
    expect(db.status, db.out).toBe(0);
    writeFileSync(
      win32.join(rehearsalFolders('').$Install, 'rampart.env'),
      envFileText(sourcePassword),
      'utf8',
    );

    // Rampart on the stand-in, as `corepack pnpm start` serves it: the built api, local mode.
    const server: ChildProcess = spawn(
      process.execPath,
      [join(root, 'apps', 'api', 'dist', 'server.js')],
      {
        cwd: join(root, 'apps', 'api'),
        env: {
          ...plainEnv(),
          DATABASE_URL: `postgres://rampart:${sourcePassword}@127.0.0.1:${String(SOURCE_PG_PORT)}/rampart`,
          STORAGE_PATH: SOURCE.files,
          SECRET_KEY_PATH: SOURCE.key,
          API_PORT: String(SOURCE_WEB_PORT),
        },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      },
    );
    const serverLog = createWriteStream(join(logDir, 'source-server.log'));
    server.stdout?.pipe(serverLog);
    server.stderr?.pipe(serverLog);
    const ended = new Promise<void>((done) =>
      server.once('exit', () => {
        done();
      }),
    );
    try {
      const base = `http://127.0.0.1:${String(SOURCE_WEB_PORT)}`;
      const health = await waitFor(
        async () => {
          try {
            return (await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(5_000) }))
              .status;
          } catch {
            return 0;
          }
        },
        (status) => status === 200 || server.exitCode !== null,
        120_000,
      );
      expect(health, 'the stand-in Rampart started (source-server.log)').toBe(200);
      admin = await seed(base);
    } finally {
      // Rampart stops before the move, as in step 2.
      server.kill();
      await ended;
    }
  }

  /** A window, with the runbook's top lines and env file loaded, `$Move` set to `move`. */
  async function newWindow(name: string, move: string) {
    const scripts = runScripts(move);
    const window = openWindow({
      cwd: tmpdir(),
      env: plainEnv(),
      workDir: win32.join(REHEARSAL, 'blocks', name),
      log: join(logDir, `window-${name}.log`),
    });
    windows.push(window);
    const run = async (id: RunId, ms = 120_000): Promise<Printed> => {
      const printed = await window.run(id, scripts[id], ms);
      return printed;
    };
    const top = await run('top');
    expect(top.lines.join('\n'), 'the top lines print nothing').toBe('');
    expect(top.errors).toEqual([]);
    const env = await run('env');
    expect(saidOk(env), env.lines.join('\n')).toBe(true);
    expect(env.lines).toEqual([`OK: the install ${PREFIX} is loaded`]);
    expect(env.errors).toEqual([]);
    return run;
  }

  const expectOk = (id: string, printed: Printed) => {
    expect(saidOk(printed), `${id}\n${printed.lines.join('\n')}\n${printed.stderr}`).toBe(true);
    expect(printed.errors, id).toEqual([]);
  };

  /** icacls's view of `path`. */
  const aclOf = (path: string) => tool(system32('icacls.exe'), [path]).out;

  it(
    "the runbook moves a copy of a Docker install onto Setup's Rampart with every record",
    { timeout: 2_400_000 },
    async () => {
      // Nothing of Rampart's on this runner yet: the rehearsal installs it from nothing.
      expect(existsSync(programDir), 'a Rampart already on this runner').toBe(false);
      await makeSource();
      const signedIn = admin;
      if (signedIn === null) throw new Error('the stand-in has no admin');
      const sourceCounts = countsOf(sourcePsql(COUNT_TABLES));
      const sourceHead = sourcePsql('select hash from audit_event order by id desc limit 1');
      const sourceFiles = hashesUnder(SOURCE.files);
      expect(sourceFiles, 'two evidence files and a policy file').toHaveLength(3);

      // The window: the top lines and the env file, then step 1's checks.
      const move = win32.join(REHEARSAL, 'move');
      mkdirSync(move, { recursive: true });
      const run = await newWindow('move', move);
      for (const id of ['move-folder', 'ports'] as const) expectOk(id, await run(id));

      // Step 3: the job's own Setup.exe, checked as the download block checks it, run silently.
      const exe = win32.join(setupDir, 'Rampart-Setup-2.exe');
      const recorded = readFileSync(`${exe}.sha256`, 'utf8').trim().split(/\s+/)[0] ?? '';
      expect(sha256(readFileSync(exe))).toBe(recorded.toLowerCase());
      const setupLog = join(logDir, 'setup.log');
      const setup = tool(
        exe,
        ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', `/LOG=${setupLog}`],
        1_200_000,
      );
      expect(
        setup.status,
        existsSync(setupLog) ? readFileSync(setupLog, 'utf8').slice(-8_000) : '',
      ).toBe(0);
      await expectServing();

      // Step 4: the export, with the installed Rampart's node, engine and Postgres tools.
      const exported = await run('export', 1_200_000);
      expectOk('export', exported);
      const answerFile = win32.join(rehearsalFolders(move).$Install, 'move-export.json');
      const answer = JSON.parse(readFileSync(answerFile, 'ascii')) as ExportAnswer;
      expect(answer).toMatchObject({ ok: true, command: 'export' });
      if (answer.result === undefined)
        throw new Error(`the export refused: ${String(answer.message)}`);
      const { file } = answer.result;
      expect(exported.lines).toContain(
        `OK: exported ${file}: 3 files, ${String(answer.result.audit.checked)} audit events, the newest ${String(answer.result.audit.headHash)}`,
      );
      expect(readdirSync(move).sort()).toEqual([file, `${file}.unlock.txt`]);
      expect(answer.result.tables).toEqual(sourceCounts);
      expect(answer.result.audit.headHash).toBe(sourceHead);

      // Step 5: Rampart's account reads $Move and the backup, never the unlock file.
      expectOk('grant', await run('grant'));
      expect(aclOf(move)).toContain('NT SERVICE\\Rampart:(OI)(CI)(RX)');
      expect(aclOf(win32.join(move, file))).toContain('NT SERVICE\\Rampart:(I)(RX)');
      expect(aclOf(win32.join(move, `${file}.unlock.txt`))).not.toContain('NT SERVICE\\Rampart');

      // Step 6: the Setup page's restore, from loopback, with the place, the backup and the six
      // words the unlock file holds.
      const unlockText = readFileSync(win32.join(move, `${file}.unlock.txt`), 'utf8');
      const words = [...unlockText.matchAll(/^ {2}\d\. (\S+)\r?$/gm)].map((m) => m[1] ?? '');
      expect(words).toHaveLength(6);
      const page = httpApi(installedBase());
      const listed = await page('GET', `/api/setup/restore?place=${encodeURIComponent(move)}`);
      expect(listed.status, listed.text).toBe(200);
      const backups = setupRestoreResponseSchema.parse(listed.json).backups;
      expect(backups.map((each) => each.fileName)).toEqual([file]);
      const started = await page('POST', '/api/setup/restore', {
        place: move,
        file,
        unlock: { method: 'sheet', words },
      });
      expect(started.status, started.text).toBe(202);
      const state = await waitFor(
        async () => {
          try {
            const result = await httpApi(installedBase())('GET', '/api/ops/restore/result');
            return restoreStateResponseSchema.parse(result.json);
          } catch {
            return { state: 'unreachable', at: null, message: null };
          }
        },
        (value) => RESTORE_ENDED.includes(value.state),
        900_000,
      );
      const result = win32.join(dataDir, 'restore', 'result.json');
      expect(
        state.state,
        `${JSON.stringify(state)}\n${existsSync(result) ? readFileSync(result, 'utf8') : ''}`,
      ).toBe('restored');
      await expectServing();

      // Step 7, counted: every table's rows before anyone signs in, every file, the audit chain
      // and its head, and the source's admin with their password and two-step code.
      installedPsql('delete from poam_item'); // PROBE: a restore that loses a table's rows
      const installed = countsOf(installedPsql(COUNT_TABLES));
      const differ = Object.fromEntries(
        [...new Set([...Object.keys(sourceCounts), ...Object.keys(installed)])]
          .filter((table) => sourceCounts[table] !== installed[table])
          .map((table) => [table, `${String(sourceCounts[table])} -> ${String(installed[table])}`]),
      );
      expect(Object.keys(differ).sort(), JSON.stringify(differ)).toEqual(
        Object.keys(NOT_THE_SOURCES).sort(),
      );
      const installedFiles = hashesUnder(win32.join(dataDir, 'files'));
      for (const hash of sourceFiles) expect(installedFiles, hash).toContain(hash);
      expect(installedPsql(`select count(*) from audit_event where hash = '${sourceHead}'`)).toBe(
        '1',
      );
      const restored = await signIn(installedBase(), signedIn);
      const verify = await restored('GET', '/api/audit/verify');
      expect(verify.status, verify.text).toBe(200);
      const chain = auditVerifyResponseSchema.parse(verify.json);
      expect(chain.ok, verify.text).toBe(true);
      expect(chain.checked).toBeGreaterThanOrEqual(answer.result.audit.checked);

      // Step 8: the unlock file goes, the backup stays, and the grant is taken back.
      expectOk('after', await run('after'));
      expect(readdirSync(move)).toEqual([file]);
      expect(aclOf(move)).not.toContain('NT SERVICE\\Rampart');
      expect(aclOf(win32.join(move, file))).not.toContain('NT SERVICE\\Rampart');
    },
  );

  it(
    'an export that finds a missing file stops and writes nothing',
    { timeout: 1_200_000 },
    async () => {
      expect(
        existsSync(win32.join(programDir, 'node', 'node.exe')),
        'the rehearsal installed Rampart',
      ).toBe(true);
      // One stored file of the stand-in's own copy gone.
      const stored = readdirSync(SOURCE.files, { recursive: true, withFileTypes: true }).find(
        (entry) => entry.isFile(),
      );
      if (stored === undefined) throw new Error('the stand-in has no stored file');
      // PROBE: no file goes missing
    // rmSync(join(stored.parentPath, stored.name));

      // A new window, as the runbook starts every one, with a fresh, empty $Move.
      const move = win32.join(REHEARSAL, 'move-missing');
      mkdirSync(move, { recursive: true });
      const run = await newWindow('missing', move);
      expectOk('move-folder', await run('move-folder'));
      const exported = await run('export', 1_200_000);
      const said = exported.lines.join('\n');
      expect(
        exported.lines.some((line) => line.startsWith('OK:')),
        said,
      ).toBe(false);
      expect(
        exported.lines.filter((line) => line.startsWith('STOP:')),
        said,
      ).toEqual([
        expect.stringMatching(
          /^STOP: These saved files are missing or have changed, .* \(code not_found\); the Details lines above say more$/,
        ),
      ]);
      expect(said).toContain(stored.name);
      expect(exported.stderr).toContain(`Details: a stored file is missing: ${stored.name}`);
      expect(readdirSync(move)).toEqual([]);
    },
  );
});
