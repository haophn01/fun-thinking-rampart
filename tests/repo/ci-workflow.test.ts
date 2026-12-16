import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { DEFAULT_OLLAMA_URL } from '../../apps/api/src/ai/ollama.ts';

interface Step {
  name?: string;
  uses?: string;
  run?: string;
  if?: string;
  shell?: string;
  with?: Record<string, unknown>;
  env?: Record<string, unknown>;
}
interface Job {
  name?: string;
  /** A job's condition, such as setup-release's by-hand-only rule. */
  if?: string;
  'runs-on'?: string;
  env?: Record<string, unknown>;
  permissions?: unknown;
  container?: string | { image?: string };
  services?: Record<string, { image?: string }>;
  /** A number, or an expression such as the ai-bench job's `${{ inputs.bench_models && 330 || 45 }}`. */
  'timeout-minutes'?: number | string;
  needs?: string | string[];
  strategy?: { 'fail-fast'?: boolean; matrix?: { os?: string[] } };
  steps?: Step[];
}
interface DispatchInput {
  description?: string;
  type?: string;
  default?: unknown;
  required?: boolean;
}
interface Workflow {
  on?: {
    pull_request?: unknown;
    push?: { branches?: string[] };
    workflow_dispatch?: { inputs?: Record<string, DispatchInput> };
  };
  permissions?: Record<string, string>;
  jobs?: Record<string, Job>;
}

const workflowPath = join(import.meta.dirname, '..', '..', '.github', 'workflows', 'pod-ci.yml');

function workflowText(): string {
  return readFileSync(workflowPath, 'utf8');
}

function loadWorkflow(): Workflow {
  return parse(workflowText()) as Workflow;
}

interface Compose {
  services?: Record<string, { image?: string }>;
}

const composePath = join(import.meta.dirname, '..', '..', 'docker-compose.yml');

/** Every image the dev compose file runs; CI starts its Postgres from it on ubuntu. */
function composeImages(): (string | undefined)[] {
  const compose = parse(readFileSync(composePath, 'utf8')) as Compose;
  return Object.values(compose.services ?? {}).map((service) => service.image);
}

/** What CI's Postgres steps and the compose file both use. */
const CI_DATABASE_URL = 'postgres://rampart:rampart@127.0.0.1:5432/rampart'; // gitleaks:allow

/** What the S3 tests get on ubuntu: the compose RustFS and its init's bucket. */
const CI_S3_UBUNTU = {
  TEST_S3_ENDPOINT: 'http://127.0.0.1:5446',
  TEST_S3_BUCKET: 'rampart',
  TEST_S3_ACCESS_KEY: 'rampart',
  TEST_S3_SECRET: 'rampart-dev-secret', // gitleaks:allow
  TEST_S3_REGION: 'us-east-1',
};

/**
 * A job env value as one matrix OS sees it. Only a plain value or the
 * `${{ matrix.os == '<os>' && '<a>' || '<b>' }}` form is understood; anything else fails, so an
 * expression that might evaluate differently can't slip past. With that form, `<a>` must not be
 * empty: `'' || '<b>'` would give `<b>` on the matching OS too.
 */
function envFor(os: string, value: unknown): string {
  const text = String(value);
  if (!text.includes('${{')) return text;
  const match =
    /^\$\{\{\s*matrix\.os\s*==\s*'([\w-]+)'\s*&&\s*'([^']+)'\s*\|\|\s*'([^']*)'\s*\}\}$/.exec(text);
  expect(match, text).not.toBeNull();
  const [, when, then, otherwise] = match ?? [];
  return os === when ? String(then) : String(otherwise);
}

/**
 * A pinned `uses:` line names an action by a full 40-hex commit SHA, followed by a
 * `# v<version>` comment saying which release that commit is. A tag or a branch can be moved to
 * other code after review; a commit SHA can't.
 */
const PINNED_USES = /^\s*(?:-\s+)?uses:\s*[\w.-]+\/[\w./-]+@[0-9a-f]{40}\s+#\s*v\d+(?:\.\d+)*\s*$/;

function isPinnedUsesLine(line: string): boolean {
  return PINNED_USES.test(line);
}

/** An image pinned by its content digest; a tag alone can be pushed over. */
const PINNED_IMAGE = /^[\w.-]+(?:\/[\w.-]+)*(?::[\w.-]+)?@sha256:[0-9a-f]{64}$/;

/** Every container image the workflow pulls: job containers, services and `docker://` steps. */
function images(workflow: Workflow): string[] {
  const found: string[] = [];
  for (const each of Object.values(workflow.jobs ?? {})) {
    const container = typeof each.container === 'string' ? each.container : each.container?.image;
    if (container !== undefined) found.push(container);
    for (const service of Object.values(each.services ?? {})) {
      if (service.image !== undefined) found.push(service.image);
    }
    for (const step of each.steps ?? []) {
      if (step.uses?.startsWith('docker://')) found.push(step.uses.slice('docker://'.length));
    }
  }
  return found;
}

/** A run command as words, with folded lines and `\` continuations joined. */
function words(command: string | undefined): string[] {
  return (command ?? '')
    .replace(/\\\r?\n/g, ' ')
    .trim()
    .split(/\s+/);
}

/** Every raw `uses:` line in the workflow (comments are lost once the YAML is parsed). */
function usesLines(text: string): string[] {
  return text.split(/\r?\n/).filter((line) => /^\s*(?:-\s+)?uses:/.test(line));
}

function job(name: string): Job {
  const found = loadWorkflow().jobs?.[name];
  expect(found, `job ${name}`).toBeDefined();
  return found ?? {};
}

/** Each step reduced to what it does: the action it uses or the command it runs. */
// The verify job's Windows step that undoes the runner image's Windows Security switch-off, so
// the real AMSI test can prove a threat is caught (plan installer-ux).
const WINDOWS_SECURITY_ON = [
  "Remove-MpPreference -ExclusionPath 'C:\\', 'D:\\' -ErrorAction SilentlyContinue",
  'Set-MpPreference -DisableRealtimeMonitoring $false -DisableScriptScanning $false -DisableIOAVProtection $false -DisableBehaviorMonitoring $false -DisableArchiveScanning $false',
  "$atp = 'HKLM:\\SOFTWARE\\Policies\\Microsoft\\Windows Advanced Threat Protection'",
  "if (Test-Path $atp) { Remove-ItemProperty -Path $atp -Name 'ForceDefenderPassiveMode' -ErrorAction SilentlyContinue }",
  'Get-MpComputerStatus | Format-List AMRunningMode, AMServiceEnabled, AntivirusEnabled, RealTimeProtectionEnabled',
].join('\n');

function actions(steps: Step[] | undefined): string[] {
  return (steps ?? []).map((step) => step.uses?.replace(/@.*$/, '') ?? step.run?.trim() ?? '');
}

/**
 * Evaluates the subset of a GitHub Actions expression the ai-bench env uses, as GitHub does:
 * `${{ … }}` around `inputs.<name>`, `'text'`, `||`, `&&` and parentheses; `''` and a missing
 * input are false, and `||` and `&&` answer one of their operands.
 */
function githubExpression(text: string, inputs: Record<string, string>): string {
  const body = /^\$\{\{(.*)\}\}$/s.exec(text.trim())?.[1];
  if (body === undefined) throw new Error(`not an expression: ${text}`);
  const tokens = body.match(/\|\||&&|\(|\)|'[^']*'|inputs\.[a-z_]+|\S/g) ?? [];
  let at = 0;
  const next = (): string => tokens[at++] ?? '';
  const peek = (): string => tokens[at] ?? '';
  const primary = (): string => {
    const token = next();
    if (token === '(') {
      const value = or();
      if (next() !== ')') throw new Error(`no ) in ${text}`);
      return value;
    }
    if (token.startsWith("'")) return token.slice(1, -1);
    if (token.startsWith('inputs.')) return inputs[token.slice('inputs.'.length)] ?? '';
    throw new Error(`can't read ${token} in ${text}`);
  };
  const and = (): string => {
    let value = primary();
    while (peek() === '&&') {
      next();
      const right = primary();
      value = value === '' ? value : right;
    }
    return value;
  };
  function or(): string {
    let value = and();
    while (peek() === '||') {
      next();
      const right = and();
      value = value === '' ? right : value;
    }
    return value;
  }
  const value = or();
  if (at !== tokens.length) throw new Error(`left over in ${text}`);
  return value;
}

describe('pod-ci workflow', () => {
  it('every action is pinned to a commit SHA', () => {
    // The check itself: a tag, a branch, a short SHA, a local path or a missing or non-version
    // comment fails.
    for (const bad of [
      'uses: actions/checkout@v5',
      'uses: actions/checkout@main',
      'uses: actions/checkout@v5.1.0 # v5.1.0',
      'uses: actions/checkout@fbc6f39 # v5.1.0',
      'uses: actions/checkout@fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09',
      'uses: actions/checkout@fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09 # main',
      'uses: ./local-action',
    ]) {
      expect(isPinnedUsesLine(bad), bad).toBe(false);
    }
    expect(
      isPinnedUsesLine(
        '      - uses: actions/checkout@fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09 # v5.1.0',
      ),
    ).toBe(true);

    const lines = usesLines(workflowText());
    // Every step with `uses` is its own `uses:` line, so none escapes the line check.
    const parsedUses = Object.values(loadWorkflow().jobs ?? {}).flatMap((found) =>
      (found.steps ?? []).filter((step) => step.uses !== undefined),
    );
    expect(lines.length).toBeGreaterThan(0);
    expect(lines).toHaveLength(parsedUses.length);
    for (const line of lines) {
      expect(isPinnedUsesLine(line), line.trim()).toBe(true);
    }
  });

  it('container images are pinned by digest', () => {
    for (const bad of [
      'semgrep/semgrep',
      'semgrep/semgrep:latest',
      'semgrep/semgrep:1.186.0',
      'semgrep/semgrep@sha256:6e1b0434',
      'semgrep/semgrep@sha512:' + 'a'.repeat(64),
    ]) {
      expect(PINNED_IMAGE.test(bad), bad).toBe(false);
    }
    expect(PINNED_IMAGE.test(`semgrep/semgrep:1.186.0@sha256:${'0'.repeat(64)}`)).toBe(true);

    const found = images(loadWorkflow());
    // At least semgrep's own image; none may escape the pin.
    expect(found.some((image) => image.startsWith('semgrep/semgrep'))).toBe(true);
    for (const image of found) {
      expect(PINNED_IMAGE.test(image), image).toBe(true);
    }

    // The dev compose file too: CI runs it on ubuntu.
    const fromCompose = composeImages();
    expect(fromCompose.length).toBeGreaterThan(0);
    for (const image of fromCompose) {
      expect(image !== undefined && PINNED_IMAGE.test(image), String(image)).toBe(true);
    }
  });

  it('jobs and permissions', () => {
    const workflow = loadWorkflow();
    expect(Object.keys(workflow.jobs ?? {})).toEqual([
      'verify',
      'secrets',
      'e2e',
      'audit',
      'semgrep',
      'package',
      'setup-release',
      'backup-update',
      'clean-windows',
      'beta-pc',
      'move-rehearsal',
      'ai-bench',
    ]);
    expect(workflow.permissions).toEqual({ contents: 'read', 'pull-requests': 'read' });
    // No job widens the top-level permissions; the Windows install jobs and the bench narrow them
    // to reading the code.
    for (const [name, each] of Object.entries(workflow.jobs ?? {})) {
      if (
        [
          'package',
          'setup-release',
          'backup-update',
          'clean-windows',
          'beta-pc',
          'move-rehearsal',
          'ai-bench',
        ].includes(name)
      ) {
        expect(each.permissions, name).toEqual({ contents: 'read' });
      } else {
        expect(each.permissions, name).toBeUndefined();
      }
    }
  });

  it('audit job gates the repo and proves itself on the fixture', () => {
    const audit = job('audit');
    expect(audit['runs-on']).toBe('ubuntu-latest');
    expect(actions(audit.steps)).toEqual([
      'actions/checkout',
      'actions/setup-node',
      'corepack enable',
      'node scripts/audit-gate.ts',
      'node scripts/audit-gate.ts --expect-findings --dir tests/fixtures/supply-chain/vulnerable',
    ]);
    const setupNode = audit.steps?.find((step) => step.uses?.startsWith('actions/setup-node@'));
    expect(String(setupNode?.with?.['node-version'])).toBe('24');
    // Same trap as verify: setup-node v5 would call pnpm before corepack enable.
    expect(setupNode?.with?.['package-manager-cache']).toBe(false);
  });

  it('semgrep job fails on high-severity findings', () => {
    const semgrep = job('semgrep');
    expect(semgrep['runs-on']).toBe('ubuntu-latest');
    const image =
      typeof semgrep.container === 'string' ? semgrep.container : semgrep.container?.image;
    expect(image).toMatch(/^semgrep\/semgrep(?::[\w.-]+)?@sha256:[0-9a-f]{64}$/);
    const steps = semgrep.steps ?? [];
    expect(steps).toHaveLength(2);
    expect(steps[0]?.uses).toMatch(/^actions\/checkout@/);
    const scan = words(steps[1]?.run);
    expect(scan.slice(0, 2)).toEqual(['semgrep', 'scan']);
    const configs = scan.flatMap((word, index) => (word === '--config' ? [scan[index + 1]] : []));
    expect(configs).toEqual(['p/default', 'p/typescript', 'p/react']);
    // ERROR only, and a finding fails the job (semgrep exits 0 on findings without --error).
    expect(scan[scan.indexOf('--severity') + 1]).toBe('ERROR');
    expect(scan.filter((word) => word === '--severity')).toHaveLength(1);
    expect(scan).toContain('--error');
    expect(scan[scan.indexOf('--metrics') + 1]).toBe('off');
    // Only --exclude-rule <id> may be added; nothing that drops whole files or turns off --error.
    const known = new Set(['--config', '--severity', '--metrics', '--exclude-rule']);
    for (const [index, word] of scan.entries()) {
      if (index < 2 || !word.startsWith('--') || word === '--error') continue;
      expect(known.has(word), word).toBe(true);
    }

    const ignore = readFileSync(join(import.meta.dirname, '..', '..', '.semgrepignore'), 'utf8')
      .split(/\r?\n/)
      .map((line) => line.trim());
    for (const path of ['node_modules/', 'tests/fixtures/', 'templates/', 'dist/']) {
      expect(ignore, path).toContain(path);
    }
  });

  it('triggers on pull_request and push to main', () => {
    const workflow = loadWorkflow();
    expect(workflow.on).toHaveProperty('pull_request');
    expect(workflow.on?.push?.branches).toEqual(['main']);
    expect(workflow.permissions).toEqual({ contents: 'read', 'pull-requests': 'read' });
    // And by hand from the Actions tab, with three inputs: the models and the prompt arms the
    // ai-bench job runs, empty on every other event (the job falls back to its pipeline model and
    // every arm), and the version of a Setup to build as a download (empty: none). Nothing else is
    // an input.
    expect(Object.keys(workflow.on ?? {}).sort()).toEqual([
      'pull_request',
      'push',
      'workflow_dispatch',
    ]);
    const inputs = workflow.on?.workflow_dispatch?.inputs ?? {};
    expect(Object.keys(inputs)).toEqual(['bench_models', 'bench_prompts', 'setup_version']);
    for (const name of ['bench_models', 'bench_prompts', 'setup_version'] as const) {
      expect(inputs[name]?.type, name).toBe('string');
      expect(inputs[name]?.default, name).toBe('');
      expect(inputs[name]?.required, name).not.toBe(true);
    }
  });

  it('setup-release builds one Setup by hand, from the version in the environment only', () => {
    const job = loadWorkflow().jobs?.['setup-release'];
    expect(job?.if).toBe("github.event_name == 'workflow_dispatch' && inputs.setup_version != ''");
    expect(job?.env?.SETUP_VERSION).toBe('${{ inputs.setup_version }}');
    const runs = (job?.steps ?? []).flatMap((step) => (step.run === undefined ? [] : [step.run]));
    // The input never lands in a script as text: only $env:SETUP_VERSION reaches it.
    for (const run of runs) expect(run, run).not.toContain('${{');
    expect(runs).toContain('node installer/build-setup.ts --version $env:SETUP_VERSION');
    // Built, never installed: no test, service or install step in this job.
    expect(runs.join('\n')).not.toMatch(/vitest|playwright|Setup\.exe|\/VERYSILENT|sc\.exe/i);
    const upload = (job?.steps ?? []).find((step) =>
      step.uses?.startsWith('actions/upload-artifact@'),
    );
    expect(upload?.with?.name).toBe('rampart-setup-release');
  });

  it('the Windows Security step only turns protection on, on the throwaway runner', () => {
    const step = (job('verify').steps ?? []).find((s) => s.run?.includes('Set-MpPreference'));
    expect(step?.if).toBe("matrix.os == 'windows-latest'");
    // The package job (windows-only, no matrix) has the same step, word for word, with no
    // condition: `matrix.os` would be empty there and skip it.
    const pkgStep = (job('package').steps ?? []).find((s) => s.run?.includes('Set-MpPreference'));
    expect(job('package')['runs-on']).toBe('windows-latest');
    expect(pkgStep?.if).toBeUndefined();
    expect(pkgStep?.name).toBe(step?.name);
    expect(pkgStep?.run).toBe(step?.run);
    for (const one of [step, pkgStep]) {
      expect(one?.shell).toBe('pwsh');
      // Cloud reporting and sample sending stay as the image left them (off): no file leaves CI.
      expect(one?.run).not.toMatch(/MAPSReporting|SubmitSamplesConsent|Add-MpPreference/);
      // Every Set-MpPreference switch here turns a protection back on.
      const flags = [...(one?.run ?? '').matchAll(/-(Disable\w+) (\$\w+)/g)];
      expect(flags.length).toBeGreaterThan(0);
      expect(flags.every(([, , value]) => value === '$false')).toBe(true);
    }
  });

  it('verify job runs frozen install and pnpm verify on both OSes', () => {
    const verify = job('verify');
    expect(verify.strategy?.matrix?.os).toEqual(['ubuntu-latest', 'windows-latest']);
    expect(verify.strategy?.['fail-fast']).toBe(false);
    expect(verify['runs-on']).toBe('${{ matrix.os }}');
    expect(actions(verify.steps)).toEqual([
      'actions/checkout',
      'actions/setup-node',
      'docker compose up -d --wait postgres rustfs',
      'docker compose run --rm rustfs-init',
      'ikalnytskyi/action-setup-postgres',
      'corepack enable',
      'pnpm install --frozen-lockfile',
      'pnpm verify',
      // Windows Security on only after verify, then the real AMSI test alone (sprint scan).
      WINDOWS_SECURITY_ON,
      'pnpm exec vitest run apps/api/src/uploads/amsi.test.ts',
    ]);
    const steps = verify.steps ?? [];
    const setupNode = steps.find((step) => step.uses?.startsWith('actions/setup-node@'));
    expect(String(setupNode?.with?.['node-version'])).toBe('24');

    // Postgres and RustFS come from compose on ubuntu; Postgres is native on windows, where a
    // runner can't run Linux containers. Every other step runs on both.
    expect(steps.map((step) => step.if)).toEqual([
      undefined,
      undefined,
      "matrix.os == 'ubuntu-latest'",
      "matrix.os == 'ubuntu-latest'",
      "matrix.os == 'windows-latest'",
      undefined,
      undefined,
      undefined,
      "matrix.os == 'windows-latest'",
      "matrix.os == 'windows-latest'",
    ]);
    // The real AMSI test runs only with its switch, which `pnpm verify` never sets.
    expect(steps.at(-1)?.env?.RAMPART_REAL_AMSI).toBe('1');
    const setupPostgres = steps[4];
    const inputs = Object.fromEntries(
      Object.entries(setupPostgres?.with ?? {}).map(([key, value]) => [key, String(value)]),
    );
    expect(inputs).toEqual({
      'postgres-version': '17',
      username: 'rampart',
      password: 'rampart',
      database: 'rampart',
      port: '5432',
    });
  });

  it('verify gets Postgres on both OSes and RustFS on ubuntu', () => {
    // The check itself: only the one matrix form resolves, and a non-empty first branch.
    expect(envFor('windows-latest', "${{ matrix.os == 'ubuntu-latest' && 'a' || '' }}")).toBe('');
    expect(envFor('ubuntu-latest', "${{ matrix.os == 'ubuntu-latest' && 'a' || '' }}")).toBe('a');
    expect(() =>
      envFor('ubuntu-latest', "${{ github.event_name == 'push' && 'a' || '' }}"),
    ).toThrow();
    expect(() =>
      envFor('ubuntu-latest', "${{ matrix.os == 'ubuntu-latest' && '' || 'b' }}"),
    ).toThrow();

    const verify = job('verify');
    const resolved = (os: string) =>
      Object.fromEntries(
        Object.entries(verify.env ?? {}).map(([name, value]) => [name, envFor(os, value)]),
      );
    // TEST_DATABASE_URL makes the Postgres tests run rather than skip (and CI fails without it).
    // The S3 tests must run on ubuntu (TEST_S3_REQUIRED fails them if a variable is missing) and
    // skip on windows, which has no RustFS.
    expect(resolved('ubuntu-latest')).toEqual({
      TEST_DATABASE_URL: CI_DATABASE_URL,
      ...CI_S3_UBUNTU,
      TEST_S3_REQUIRED: 'true',
    });
    expect(resolved('windows-latest')).toEqual({
      TEST_DATABASE_URL: CI_DATABASE_URL,
      ...Object.fromEntries(Object.keys(CI_S3_UBUNTU).map((name) => [name, ''])),
      TEST_S3_REQUIRED: 'false',
    });
    expect(verify.services).toBeUndefined();
  });

  it('pnpm is available before setup-node caches', () => {
    // setup-node v5 caches by packageManager by default and runs pnpm to find
    // the store, before `corepack enable` has put pnpm on PATH. Either corepack
    // runs first, or setup-node's package-manager cache is off.
    const steps = job('verify').steps ?? [];
    const setupNodeIndex = steps.findIndex((step) => step.uses?.startsWith('actions/setup-node@'));
    const corepackIndex = steps.findIndex((step) => step.run?.trim() === 'corepack enable');
    expect(setupNodeIndex, 'setup-node step').toBeGreaterThanOrEqual(0);
    expect(corepackIndex, 'corepack enable step').toBeGreaterThanOrEqual(0);
    const setupNode = steps[setupNodeIndex];
    const cacheOff =
      setupNode?.with?.['package-manager-cache'] === false && setupNode.with.cache === undefined;
    const corepackFirst = corepackIndex < setupNodeIndex;
    expect(
      cacheOff || corepackFirst,
      'corepack before setup-node, or package-manager-cache: false',
    ).toBe(true);
  });

  it('e2e job installs chromium and runs pnpm e2e on both OSes', () => {
    const e2e = job('e2e');
    expect(e2e.strategy?.matrix?.os).toEqual(['ubuntu-latest', 'windows-latest']);
    expect(e2e.strategy?.['fail-fast']).toBe(false);
    expect(e2e['runs-on']).toBe('${{ matrix.os }}');
    expect(e2e['timeout-minutes']).toBe(20);
    expect(actions(e2e.steps)).toEqual([
      'actions/checkout',
      'actions/setup-node',
      'docker compose up -d --wait rustfs',
      'docker compose run --rm rustfs-init',
      'ikalnytskyi/action-setup-postgres',
      'corepack enable',
      'pnpm install --frozen-lockfile',
      'pnpm exec playwright install --with-deps chromium',
      'pnpm e2e',
      'actions/upload-artifact',
    ]);
    const steps = e2e.steps ?? [];
    // RustFS and its bucket come from compose on ubuntu only, since windows runners can't run
    // Linux containers. Every other step runs on both, and the upload only after a failure.
    expect(steps.map((step) => step.if)).toEqual([
      undefined,
      undefined,
      "matrix.os == 'ubuntu-latest'",
      "matrix.os == 'ubuntu-latest'",
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      'failure()',
    ]);
    // Postgres with TLS, for the hosted server's sslmode=require.
    expect(String(steps[4]?.with?.ssl)).toBe('true');
    const setupNode = steps.find((step) => step.uses?.startsWith('actions/setup-node@'));
    expect(String(setupNode?.with?.['node-version'])).toBe('24');
    // Same trap as verify: setup-node v5 would call pnpm before corepack enable.
    expect(setupNode?.with?.['package-manager-cache']).toBe(false);
    expect(setupNode?.with?.cache).toBeUndefined();
    const upload = steps.at(-1);
    expect(upload?.if).toBe('failure()');
    expect(upload?.with?.path).toEqual(expect.stringContaining('playwright-report'));
  });

  it('e2e job gets a TLS Postgres on both OSes', () => {
    const e2e = job('e2e');
    const steps = e2e.steps ?? [];
    // One native Postgres 17 with TLS on both OSes: the action's own `ssl` input makes a
    // self-signed certificate and turns ssl on. The e2e global setup's probe needs it, since the
    // hosted server connects with sslmode=require.
    const setupPostgres = steps.filter((step) =>
      step.uses?.startsWith('ikalnytskyi/action-setup-postgres@'),
    );
    expect(setupPostgres).toHaveLength(1);
    const [step] = setupPostgres;
    expect(step?.if, 'runs on both OSes').toBeUndefined();
    const inputs = Object.fromEntries(
      Object.entries(step?.with ?? {}).map(([key, value]) => [key, String(value)]),
    );
    expect(inputs).toEqual({
      'postgres-version': '17',
      username: 'rampart',
      password: 'rampart',
      database: 'rampart',
      port: '5432',
      ssl: 'true',
    });
    // The same pinned commit verify uses.
    const verifyPin = job('verify').steps?.find((each) =>
      each.uses?.startsWith('ikalnytskyi/action-setup-postgres@'),
    )?.uses;
    expect(step?.uses).toBe(verifyPin);
    // Postgres is up before the run that needs it.
    const order = actions(steps);
    expect(order.indexOf('ikalnytskyi/action-setup-postgres')).toBeLessThan(
      order.indexOf('pnpm e2e'),
    );

    // Both OSes get the same URL, and say the server speaks TLS (the bucket settings beside them
    // are the next test's).
    for (const os of ['ubuntu-latest', 'windows-latest']) {
      const resolved = Object.fromEntries(
        Object.entries(e2e.env ?? {}).map(([name, value]) => [name, envFor(os, value)]),
      );
      expect(
        {
          TEST_DATABASE_URL: resolved.TEST_DATABASE_URL,
          TEST_DATABASE_TLS: resolved.TEST_DATABASE_TLS,
        },
        os,
      ).toEqual({
        TEST_DATABASE_URL: CI_DATABASE_URL,
        TEST_DATABASE_TLS: 'true',
      });
    }
    expect(e2e.services).toBeUndefined();
    // No step of its own carries a database or TLS setting the job env doesn't.
    for (const each of steps) expect(each.env, actions([each])[0]).toBeUndefined();
  });

  it('e2e job gets RustFS on ubuntu only', () => {
    const e2e = job('e2e');
    const verify = job('verify');
    const resolved = (os: string) =>
      Object.fromEntries(
        Object.entries(e2e.env ?? {}).map(([name, value]) => [name, envFor(os, value)]),
      );
    // ubuntu: the compose RustFS's bucket, with TEST_S3_REQUIRED=true, so a run without it fails
    // rather than skipping the hosted checks. windows, which can't run it: blanks, and they skip.
    expect(resolved('ubuntu-latest')).toEqual({
      TEST_DATABASE_URL: CI_DATABASE_URL,
      TEST_DATABASE_TLS: 'true',
      ...CI_S3_UBUNTU,
      TEST_S3_REQUIRED: 'true',
    });
    expect(resolved('windows-latest')).toEqual({
      TEST_DATABASE_URL: CI_DATABASE_URL,
      TEST_DATABASE_TLS: 'true',
      ...Object.fromEntries(Object.keys(CI_S3_UBUNTU).map((name) => [name, ''])),
      TEST_S3_REQUIRED: 'false',
    });
    // Entry for entry the ones verify gets, in the same matrix form.
    for (const name of [...Object.keys(CI_S3_UBUNTU), 'TEST_S3_REQUIRED']) {
      expect(e2e.env?.[name], name).toBe(verify.env?.[name]);
    }

    // RustFS and its private bucket from compose, on ubuntu only, before Postgres and the run;
    // the bucket is made by the same init step verify runs.
    const steps = e2e.steps ?? [];
    const compose = steps.filter((step) => step.run?.trim().startsWith('docker compose'));
    expect(compose.map((step) => [step.run?.trim(), step.if])).toEqual([
      ['docker compose up -d --wait rustfs', "matrix.os == 'ubuntu-latest'"],
      ['docker compose run --rm rustfs-init', "matrix.os == 'ubuntu-latest'"],
    ]);
    const order = actions(steps);
    expect(order.indexOf('docker compose run --rm rustfs-init')).toBeLessThan(
      order.indexOf('ikalnytskyi/action-setup-postgres'),
    );
    expect(actions(verify.steps)).toContain('docker compose run --rm rustfs-init');
    // No step carries env of its own: the job env is the whole story.
    for (const each of steps) expect(each.env, actions([each])[0]).toBeUndefined();
    expect(e2e.services).toBeUndefined();
  });

  it('package job builds, smoke-tests and trial-installs Setup.exe on windows', () => {
    const pkg = job('package');
    // One windows runner, never a matrix: the install tests register services, add a firewall
    // rule and trust a root, which is safe only on a throwaway Windows machine.
    expect(pkg['runs-on']).toBe('windows-latest');
    expect(pkg.strategy).toBeUndefined();
    expect(pkg['timeout-minutes']).toBe(60);
    expect(pkg.permissions).toEqual({ contents: 'read' });
    expect(actions(pkg.steps)).toEqual([
      'actions/checkout',
      'actions/setup-node',
      'corepack enable',
      'pnpm install --frozen-lockfile',
      'pnpm build',
      'actions/cache',
      'node installer/fetch.ts',
      'node installer/assemble.ts',
      'pnpm exec vitest run --project repo tests/repo/installer-folder.test.ts tests/repo/setup-',
      'node installer/build-setup.ts --install-inno',
      // Version 1 is only ever refused over version 2 here (and is the browser run's fresh
      // install); the fail-at builds are version 2's first install failing at its last step and
      // its Repair failing after it stopped Rampart.
      'node installer/build-setup.ts --version 1',
      'node installer/build-setup.ts --version 2',
      'node installer/build-setup.ts --version 2 --test-fail-at health',
      'node installer/build-setup.ts --version 2 --test-fail-at acl',
      'pnpm exec vitest run --project repo tests/repo/installer-setup.test.ts',
      // Windows Security back on (the verify job's step), so the browser run's antivirus tile is
      // read with an antivirus answering (sprint scan).
      WINDOWS_SECURITY_ON,
      // Then the shop's first run in a browser on a fresh install, and the trust downloads it
      // saved, checked on a fresh trust store.
      'pnpm exec playwright install chromium',
      'pnpm exec playwright test --config playwright.installed.config.ts',
      'pnpm exec vitest run --project repo tests/repo/installer-https.test.ts',
      'actions/upload-artifact',
      'actions/upload-artifact',
    ]);
    const steps = pkg.steps ?? [];
    // Every step runs, in order; none is skipped on a condition but the screenshots' upload,
    // which runs after a failure too.
    expect(steps.map((step) => step.if)).toEqual(
      steps.map((_, index) => (index === steps.length - 1 ? 'always()' : undefined)),
    );

    const setupNode = steps[1];
    expect(String(setupNode?.with?.['node-version'])).toBe('24');
    // Same trap as verify: setup-node v5 would call pnpm before corepack enable.
    expect(setupNode?.with?.['package-manager-cache']).toBe(false);
    expect(setupNode?.with?.cache).toBeUndefined();

    // The downloads are cached by the pins alone: a changed components.json is a new cache.
    const cache = steps[5];
    expect(cache?.with?.path).toBe('installer/.cache');
    expect(String(cache?.with?.key)).toMatch(
      /\$\{\{\s*hashFiles\('installer\/components\.json'\)\s*\}\}$/,
    );
    expect(cache?.with?.['restore-keys']).toBeUndefined();

    // The folder-test step runs the folder's tests and every `tests/repo/setup-*.test.ts` (Setup's
    // step files, on the folder's own tools). vitest's filters match by substring, never as a glob,
    // so the step names the shared prefix; what it selects is checked here the same way.
    const filters = words(steps[8]?.run).slice(6);
    const repoTests = readdirSync(join(import.meta.dirname)).map((name) => `tests/repo/${name}`);
    const selected = repoTests.filter((path) => filters.some((filter) => path.includes(filter)));
    const setupTests = repoTests.filter((path) =>
      /^tests\/repo\/setup-[\w-]+\.test\.ts$/.test(path),
    );
    expect(setupTests).toContain('tests/repo/setup-data.test.ts');
    expect(selected.sort()).toEqual(['tests/repo/installer-folder.test.ts', ...setupTests].sort());

    // The folder tests and the install tests each get the folder they check, and nothing else:
    // no database URL and no S3 settings reach a package step.
    const env = (index: number) => Object.keys(steps[index]?.env ?? {});
    expect(env(8)).toEqual(['RAMPART_PACKAGE_DIR']);
    expect(String(steps[8]?.env?.RAMPART_PACKAGE_DIR)).toMatch(/installer\\out\\Rampart$/);
    expect(env(14)).toEqual(['RAMPART_SETUP_DIR']);
    expect(String(steps[14]?.env?.RAMPART_SETUP_DIR)).toMatch(/installer\\out\\setup$/);
    for (const [index, step] of steps.entries()) {
      if (![8, 14, 17, 18].includes(index)) expect(step.env, actions([step])[0]).toBeUndefined();
    }
    // The browser run installs again from the same Setup.exe files, and hands the trust test the
    // downloads it saved, in the runner's own temp folder.
    expect(env(17)).toEqual(['RAMPART_SETUP_DIR', 'RAMPART_TRUST_DOWNLOADS']);
    expect(steps[17]?.env?.RAMPART_SETUP_DIR).toBe(steps[14]?.env?.RAMPART_SETUP_DIR);
    expect(String(steps[17]?.env?.RAMPART_TRUST_DOWNLOADS)).toMatch(
      /^\$\{\{\s*runner\.temp\s*\}\}\\rampart-trust$/,
    );
    expect(env(18)).toEqual(['RAMPART_TRUST_DOWNLOADS']);
    expect(steps[18]?.env?.RAMPART_TRUST_DOWNLOADS).toBe(steps[17]?.env?.RAMPART_TRUST_DOWNLOADS);
    expect(pkg.env).toBeUndefined();
    expect(pkg.services).toBeUndefined();

    // The browser's screenshots, after a failure too, kept 7 days.
    const screens = steps.at(-1);
    expect(screens?.with?.name).toBe('installed-screens');
    expect(String(screens?.with?.path).trim()).toBe('test-results/installed/');
    expect(screens?.with?.['retention-days']).toBe(7);

    // The release Setup.exe files and their SHA-256 files, never a test build's, kept 7 days; a
    // run that made none fails.
    const upload = steps.at(-2);
    expect(upload?.if).toBeUndefined();
    expect(String(upload?.with?.path).trim().split(/\r?\n/)).toEqual([
      'installer/out/setup/*.exe',
      'installer/out/setup/*.sha256',
      '!installer/out/setup/*-fail-*',
    ]);
    expect(upload?.with?.['retention-days']).toBe(7);
    expect(upload?.with?.['if-no-files-found']).toBe('error');

    // The same pinned commits the other jobs use, and the cache pinned like every action.
    const pinOf = (name: string, jobName: string) =>
      job(jobName).steps?.find((step) => step.uses?.startsWith(`${name}@`))?.uses;
    expect(pinOf('actions/checkout', 'package')).toBe(pinOf('actions/checkout', 'verify'));
    expect(pinOf('actions/setup-node', 'package')).toBe(pinOf('actions/setup-node', 'verify'));
    expect(pinOf('actions/upload-artifact', 'package')).toBe(
      pinOf('actions/upload-artifact', 'e2e'),
    );
    const cacheLine = usesLines(workflowText()).find((line) => line.includes('actions/cache@'));
    expect(cacheLine !== undefined && isPinnedUsesLine(cacheLine), String(cacheLine)).toBe(true);
  });

  it('backup-update job updates, backs up and restores an installed Rampart', () => {
    const backups = job('backup-update');
    // Its own throwaway windows runner, beside the package job: updates install and remove
    // Rampart over and over, and a job of its own keeps each under its time limit.
    expect(backups['runs-on']).toBe('windows-latest');
    expect(backups.strategy).toBeUndefined();
    expect(backups.needs).toBeUndefined();
    // Its time limit: 'the backup-update job has time for the restore cuts'.
    expect(backups.permissions).toEqual({ contents: 'read' });
    expect(backups.env).toBeUndefined();
    expect(backups.services).toBeUndefined();
    const steps = backups.steps ?? [];
    const order = actions(steps);
    // The app folder and the compiler, exactly as the package job makes them.
    const pkg = job('package').steps ?? [];
    expect(steps.slice(0, 8)).toEqual(pkg.slice(0, 8));
    expect(steps[8]).toEqual(pkg[9]);
    expect(order.slice(8)).toEqual([
      'node installer/build-setup.ts --install-inno',
      // Version 1, the version 2 it updates to, and version 2 failing after migrate.
      'node installer/build-setup.ts --version 1',
      'node installer/build-setup.ts --version 2',
      'node installer/build-setup.ts --version 2 --test-fail-at rampart',
      'pnpm exec vitest run --project repo tests/repo/installer-update.test.ts',
      'pnpm exec vitest run --project repo tests/repo/installer-backup.test.ts',
      'actions/upload-artifact',
    ]);
    // The tests run one after the other on the same runner, each on the same Setup.exe files.
    for (const index of [12, 13]) {
      expect(Object.keys(steps[index]?.env ?? {}), order[index]).toEqual(['RAMPART_SETUP_DIR']);
      expect(String(steps[index]?.env?.RAMPART_SETUP_DIR)).toMatch(/installer\\out\\setup$/);
    }
    for (const [index, step] of steps.entries()) {
      if (![12, 13].includes(index)) expect(step.env, order[index]).toBeUndefined();
    }
    // Every step runs in order; the logs are kept after a failure too, for 7 days.
    expect(steps.map((step) => step.if)).toEqual(
      steps.map((_, index) => (index === steps.length - 1 ? 'always()' : undefined)),
    );
    const logs = steps.at(-1);
    expect(logs?.uses).toBe(
      job('package').steps?.find((step) => step.uses?.startsWith('actions/upload-artifact@'))?.uses,
    );
    expect(logs?.with?.name).toBe('backup-update-logs');
    expect(String(logs?.with?.path).trim()).toBe('test-results/backup-update/');
    expect(logs?.with?.['retention-days']).toBe(7);
  });

  it('the backup-update job has time for the restore cuts', () => {
    const backups = job('backup-update');
    // Updates and backups, then a restore cut short at each of the restore journal's eight steps:
    // each a restore, the three services restarted as a PC boots, and the restore task's
    // recovery. With the cuts the job took about 18 minutes (each cut about 30 s; their timings
    // land in the job's logs as restore-cut-seconds.json), so 60 minutes leaves over three times
    // that, as the package job has.
    expect(backups['timeout-minutes']).toBe(60);
    // The cuts run inside the backup tests' own step, on its Setup.exe files: restore-cut.ts is a
    // helper those tests start, not a test file vitest picks up.
    const order = actions(backups.steps);
    const backupTests = 'pnpm exec vitest run --project repo tests/repo/installer-backup.test.ts';
    expect(order.filter((action) => action.includes('vitest'))).toEqual([
      'pnpm exec vitest run --project repo tests/repo/installer-update.test.ts',
      backupTests,
    ]);
    const step = backups.steps?.[order.indexOf(backupTests)];
    expect(Object.keys(step?.env ?? {})).toEqual(['RAMPART_SETUP_DIR']);
    expect(String(step?.env?.RAMPART_SETUP_DIR)).toMatch(/installer\\out\\setup$/);
    const helpers = readdirSync(join(import.meta.dirname, 'helpers'));
    expect(helpers).toContain('restore-cut.ts');
    expect(helpers.filter((name) => name.endsWith('.test.ts'))).toEqual([]);
  });

  it('clean-windows job proves the runtime step', () => {
    const clean = job('clean-windows');
    // One windows runner, its own job, never a matrix; it only reads the code.
    expect(clean['runs-on']).toBe('windows-latest');
    expect(clean.strategy).toBeUndefined();
    expect(clean['timeout-minutes']).toBe(45);
    expect(clean.permissions).toEqual({ contents: 'read' });
    expect(clean.env).toBeUndefined();
    expect(clean.services).toBeUndefined();
    expect(clean.container).toBeUndefined();
    const steps = clean.steps ?? [];
    const order = actions(steps);
    // The app folder, built exactly as the package job builds it.
    expect(order.slice(0, 8)).toEqual(actions(job('package').steps).slice(0, 8));
    expect(steps.slice(0, 8)).toEqual((job('package').steps ?? []).slice(0, 8));
    expect(order.slice(8)).toEqual([
      'Start-Service docker',
      expect.stringMatching(/^docker pull /),
      'pnpm exec vitest run --project repo tests/repo/installer-clean.test.ts',
    ]);
    expect(steps.map((step) => step.if)).toEqual(steps.map(() => undefined));
    expect(steps[8]?.shell).toBe('pwsh');

    // One image, pinned by digest: Windows Server Core for Windows Server 2025, the build
    // windows-latest runs, so it can run with process isolation. The test gets the same image.
    const pulled = words(steps[9]?.run);
    expect(pulled).toHaveLength(3);
    const image = pulled[2] ?? '';
    expect(image).toMatch(
      /^mcr\.microsoft\.com\/windows\/servercore:ltsc2025@sha256:[0-9a-f]{64}$/,
    );
    expect(PINNED_IMAGE.test(image)).toBe(true);
    expect(steps[10]?.env).toEqual({
      RAMPART_PACKAGE_DIR: '${{ github.workspace }}\\installer\\out\\Rampart',
      RAMPART_CLEAN_IMAGE: image,
    });
    for (const [index, step] of steps.entries()) {
      if (index !== 10) expect(step.env, order[index]).toBeUndefined();
    }
  });

  it('the beta-pc job runs the beta install checks after a baseline', () => {
    const beta = job('beta-pc');
    // Its own throwaway windows runner: the checks install and uninstall Rampart for real.
    expect(beta.name).toBe('beta-pc (windows)');
    expect(beta['runs-on']).toBe('windows-latest');
    expect(beta.strategy).toBeUndefined();
    expect(beta.needs).toBeUndefined();
    expect(beta['timeout-minutes']).toBe(60);
    expect(beta.permissions).toEqual({ contents: 'read' });
    expect(beta.env).toBeUndefined();
    expect(beta.services).toBeUndefined();
    expect(beta.container).toBeUndefined();
    const steps = beta.steps ?? [];
    const order = actions(steps);
    // The app folder and the compiler exactly as the package job makes them, then version 2.
    const pkg = job('package').steps ?? [];
    expect(steps.slice(0, 8)).toEqual(pkg.slice(0, 8));
    expect(steps[8]).toEqual(pkg[9]);
    expect(steps[9]).toEqual(
      pkg.find((step) => step.run === 'node installer/build-setup.ts --version 2'),
    );
    expect(order.slice(8)).toEqual([
      'node installer/build-setup.ts --install-inno',
      'node installer/build-setup.ts --version 2',
      'node tests/repo/helpers/machine-snapshot.ts --out "$env:RUNNER_TEMP\\rampart-baseline.json"',
      'pnpm exec vitest run --project repo --no-file-parallelism tests/repo/installer-beta-',
      'actions/upload-artifact',
    ]);

    // The baseline: the scan, before anything installs, into the runner's temp folder (the
    // default shell on windows is PowerShell, so $env:RUNNER_TEMP is runner.temp).
    expect(steps[10]?.shell).toBeUndefined();
    expect(words(steps[10]?.run)).toEqual([
      'node',
      'tests/repo/helpers/machine-snapshot.ts',
      '--out',
      '"$env:RUNNER_TEMP\\rampart-baseline.json"',
    ]);
    // The checks: every installer-beta-* file and only those (vitest matches the prefix as a
    // substring), one file at a time, each given the Setup.exe files, the app folder and the
    // baseline the step before wrote.
    const checks = steps[11];
    const run = words(checks?.run);
    expect(run).toContain('--no-file-parallelism');
    const filters = run.filter((word) => word.startsWith('tests/'));
    expect(filters).toEqual(['tests/repo/installer-beta-']);
    const repoTests = readdirSync(join(import.meta.dirname)).map((name) => `tests/repo/${name}`);
    const selected = repoTests.filter((path) => filters.some((filter) => path.includes(filter)));
    expect(selected).toContain('tests/repo/installer-beta-uninstall.test.ts');
    for (const path of selected)
      expect(path).toMatch(/^tests\/repo\/installer-beta-[\w-]+\.test\.ts$/);
    expect(Object.keys(checks?.env ?? {})).toEqual([
      'RAMPART_SETUP_DIR',
      'RAMPART_PACKAGE_DIR',
      'RAMPART_BASELINE',
    ]);
    expect(checks?.env?.RAMPART_SETUP_DIR).toBe('${{ github.workspace }}\\installer\\out\\setup');
    expect(checks?.env?.RAMPART_PACKAGE_DIR).toBe(
      '${{ github.workspace }}\\installer\\out\\Rampart',
    );
    expect(checks?.env?.RAMPART_BASELINE).toBe('${{ runner.temp }}\\rampart-baseline.json');
    for (const [index, step] of steps.entries()) {
      if (index !== 11) expect(step.env, order[index]).toBeUndefined();
    }
    // Every step runs in order; the logs are kept after a failure too, for 7 days.
    expect(steps.map((step) => step.if)).toEqual(
      steps.map((_, index) => (index === steps.length - 1 ? 'always()' : undefined)),
    );
    const logs = steps.at(-1);
    expect(logs?.uses).toBe(
      job('package').steps?.find((step) => step.uses?.startsWith('actions/upload-artifact@'))?.uses,
    );
    expect(logs?.with?.name).toBe('beta-pc-logs');
    expect(String(logs?.with?.path).trim()).toBe('test-results/beta-pc/');
    expect(logs?.with?.['retention-days']).toBe(7);
    // The scan it runs first is a helper, not a test file vitest picks up.
    expect(readdirSync(join(import.meta.dirname, 'helpers'))).toContain('machine-snapshot.ts');
  });

  it('the move-rehearsal job runs the runbook on a copy', () => {
    const move = job('move-rehearsal');
    // Its own throwaway windows runner: the rehearsal installs Rampart with Setup.exe for real.
    expect(move.name).toBe('move-rehearsal (windows)');
    expect(move['runs-on']).toBe('windows-latest');
    expect(move.strategy).toBeUndefined();
    expect(move.needs).toBeUndefined();
    expect(move['timeout-minutes']).toBe(45);
    expect(move.permissions).toEqual({ contents: 'read' });
    expect(move.env).toBeUndefined();
    expect(move.services).toBeUndefined();
    expect(move.container).toBeUndefined();
    const steps = move.steps ?? [];
    const order = actions(steps);
    // The app folder, the compiler and version 2, exactly as the beta-pc job builds them.
    const beta = job('beta-pc').steps ?? [];
    expect(steps.slice(0, 10)).toEqual(beta.slice(0, 10));
    expect(order.slice(8)).toEqual([
      'node installer/build-setup.ts --install-inno',
      'node installer/build-setup.ts --version 2',
      'pnpm exec vitest run --project repo tests/repo/installer-move.test.ts',
      'actions/upload-artifact',
    ]);
    // The rehearsal: the one file, given the Setup.exe files and the app folder whose Postgres
    // the stand-in Docker install runs on.
    const rehearsal = steps[10];
    expect(words(rehearsal?.run)).toEqual([
      'pnpm',
      'exec',
      'vitest',
      'run',
      '--project',
      'repo',
      'tests/repo/installer-move.test.ts',
    ]);
    expect(rehearsal?.env).toEqual({
      RAMPART_SETUP_DIR: '${{ github.workspace }}\\installer\\out\\setup',
      RAMPART_PACKAGE_DIR: '${{ github.workspace }}\\installer\\out\\Rampart',
    });
    for (const [index, step] of steps.entries()) {
      if (index !== 10) expect(step.env, order[index]).toBeUndefined();
    }
    // Every step runs in order; the logs are kept after a failure too, for 7 days.
    expect(steps.map((step) => step.if)).toEqual(
      steps.map((_, index) => (index === steps.length - 1 ? 'always()' : undefined)),
    );
    const logs = steps.at(-1);
    expect(logs?.uses).toBe(
      job('package').steps?.find((step) => step.uses?.startsWith('actions/upload-artifact@'))?.uses,
    );
    expect(logs?.with?.name).toBe('move-rehearsal-logs');
    expect(String(logs?.with?.path).trim()).toBe('test-results/move-rehearsal/');
    expect(logs?.with?.['retention-days']).toBe(7);
    // The blocks' parser and the window it pastes them into are a helper, not a test file.
    expect(readdirSync(join(import.meta.dirname, 'helpers'))).toContain('runbook-blocks.ts');
  });

  it('the ai-bench job proves the pipeline on a real Ollama', () => {
    const bench = job('ai-bench');
    // Its own throwaway windows runner, the last job: a real Ollama (the pinned zip, never the
    // installer) serves the pipeline model, and the bench drafts against it. It only reads code.
    expect(bench.name).toBe('ai-bench (windows)');
    expect(bench['runs-on']).toBe('windows-latest');
    expect(bench.strategy).toBeUndefined();
    expect(bench.needs).toBeUndefined();
    expect(bench.permissions).toEqual({ contents: 'read' });
    expect(bench.services).toBeUndefined();
    expect(bench.container).toBeUndefined();
    // 45 minutes for the pull request and push runs (qwen3:0.6b alone); the hand-started full
    // bench, with `bench_models` set, gets 330. `inputs` is empty on every other event.
    expect(bench['timeout-minutes']).toBe('${{ inputs.bench_models && 330 || 45 }}');
    // The models come from the dispatch input, else the one pipeline model: every step reads
    // this one variable, so a run never mixes the two. The prompt arms likewise: the input, else
    // `live` for a hand run that named models (today's run) and `all` otherwise.
    expect(bench.env).toEqual({
      AI_BENCH_MODELS: "${{ inputs.bench_models || 'qwen3:0.6b' }}",
      AI_BENCH_PROMPTS: "${{ inputs.bench_prompts || (inputs.bench_models && 'live' || 'all') }}",
    });
  });

  it("the ai-bench job's steps", () => {
    const bench = job('ai-bench');
    const steps = bench.steps ?? [];
    const order = actions(steps);
    const pin = JSON.parse(
      readFileSync(
        join(import.meta.dirname, '..', '..', 'apps', 'api', 'ai-bench', 'ollama-pin.json'),
        'utf8',
      ),
    ) as { url: string };
    const zip = new URL(pin.url).pathname.split('/').at(-1) ?? '';
    expect(zip).toBe('ollama-windows-amd64.zip');
    const pinHash = "${{ hashFiles('apps/api/ai-bench/ollama-pin.json') }}";

    // The repo built exactly as the package job builds it (dist/ai-bench.js is what the pull and
    // run call), then the two caches, the fetch, then ONE pwsh step for the server's whole life
    // (Ollama up, the pull, the run, the server stopped: the runner ends a step's background
    // processes with the step, so a server started in one step is gone in the next), the report.
    const pkg = job('package').steps ?? [];
    expect(steps.slice(0, 5)).toEqual(pkg.slice(0, 5));
    expect(order).toEqual([
      'actions/checkout',
      'actions/setup-node',
      'corepack enable',
      'pnpm install --frozen-lockfile',
      'pnpm build',
      'actions/cache',
      'actions/cache',
      'node apps/api/ai-bench/fetch-ollama.ts --dest "$env:RUNNER_TEMP\\ollama"',
      expect.stringContaining('ollama.exe'),
      'actions/upload-artifact',
    ]);
    // The default shell on windows is PowerShell; the one script says so.
    expect(steps.map((step) => step.shell)).toEqual([
      ...Array<undefined>(8).fill(undefined),
      'pwsh',
      undefined,
    ]);
    // Every step runs in order, but the models cache (the pipeline model only: the full bench's
    // 12.5 GB won't fit) and the report upload, which runs after a failure too.
    expect(steps.map((step) => step.if)).toEqual([
      ...Array<undefined>(6).fill(undefined),
      "env.AI_BENCH_MODELS == 'qwen3:0.6b'",
      ...Array<undefined>(2).fill(undefined),
      'always()',
    ]);
    // The job env is the whole story: no step carries env of its own.
    for (const [index, step] of steps.entries()) expect(step.env, order[index]).toBeUndefined();

    // The zip, keyed on the pin alone: a bumped pin is a new cache, and the fetch step still
    // checks its SHA-256 every run. Its path is the file the fetch step writes.
    const zipCache = steps[5];
    expect(zipCache?.with?.path).toBe(`\${{ runner.temp }}\\ollama\\${zip}`);
    expect(zipCache?.with?.key).toBe(`ollama-${pinHash}`);
    expect(zipCache?.with?.['restore-keys']).toBeUndefined();
    // The pulled model, under the workspace, keyed on the pin and the one model it holds.
    const modelsCache = steps[6];
    expect(modelsCache?.with?.path).toBe('${{ github.workspace }}\\.ollama-models');
    expect(modelsCache?.with?.key).toBe(`ollama-models-${pinHash}-qwen3-0.6b`);
    expect(modelsCache?.with?.['restore-keys']).toBeUndefined();

    // Ollama up: the zip expanded into bin under the same temp folder, served in the background
    // with its models under the cached workspace folder, and answering /api/version within 60 s.
    const serve = steps[8]?.run ?? '';
    expect(serve).toContain(`$env:RUNNER_TEMP`);
    expect(serve).toContain(zip);
    expect(serve).toContain('Expand-Archive');
    expect(serve).toContain("$bin = Join-Path $ollama 'bin'");
    expect(serve).toContain('Start-Process');
    expect(serve).toContain('ollama.exe');
    expect(serve).toContain(
      "$env:OLLAMA_MODELS = Join-Path $env:GITHUB_WORKSPACE '.ollama-models'",
    );
    expect(serve).toContain(
      `Invoke-RestMethod -Uri '${new URL('/api/version', DEFAULT_OLLAMA_URL).href}'`,
    );
    expect(serve).toContain('AddSeconds(60)');
    expect(serve).not.toContain('OllamaSetup');
    // The server's process is kept, so the same step can stop it after the run; a heartbeat right
    // before the pull proves it is still up (the Windows CLI, with no server to talk to, tries to
    // launch the desktop app the zip doesn't have: "could not locate ollama app").
    expect(serve).toContain('-PassThru');
    expect(serve).toContain('still up before the pull');
    expect(serve).toContain('Stop-Process -Id $server.Id');
    // The pull, in the same step: each tag the command names (one per line on stdout), pulled
    // through the same ollama.exe, and a failed pull fails the step.
    expect(serve).toContain('node apps/api/dist/ai-bench.js models --models $env:AI_BENCH_MODELS');
    expect(serve).toContain(' pull ');
    expect(serve).toContain('$LASTEXITCODE');
    // The run, in the same step, verbatim as one line of it: it writes under test-results,
    // labelled with where it ran; its exit code (0 ok, 3 a draft failed) is the step's, after the
    // server is stopped.
    const lines = serve.split('\n').map((line) => line.trim());
    const runLine = lines.find((line) => line.startsWith('node apps/api/dist/ai-bench.js run'));
    expect(runLine).toBeDefined();
    expect(lines.at(-1) === '' ? lines.at(-2) : lines.at(-1)).toBe('exit $code');
    // The three phases in that order: expand, serve, heartbeat, pull, run, stop.
    const at = (text: string): number => {
      const index = serve.indexOf(text);
      expect(index, text).toBeGreaterThanOrEqual(0);
      return index;
    };
    expect(at('Expand-Archive')).toBeLessThan(at('Start-Process'));
    expect(at('Start-Process')).toBeLessThan(at('still up before the pull'));
    expect(at('still up before the pull')).toBeLessThan(at(' pull '));
    expect(at(' pull ')).toBeLessThan(at('node apps/api/dist/ai-bench.js run'));
    expect(at('node apps/api/dist/ai-bench.js run')).toBeLessThan(at('$code = $LASTEXITCODE'));
    // After the run: the server stopped (the stop is a script block, defined with the server and
    // shared with the pull's failure path), the logs only on a failure, then the bench's code.
    const afterRun = serve.slice(at('$code = $LASTEXITCODE'));
    expect(afterRun).toContain('& $stopServer');
    expect(afterRun).toContain('if ($code -ne 0) { & $showLogs }');
    expect(afterRun.indexOf('& $stopServer')).toBeLessThan(afterRun.indexOf('exit $code'));
    expect(serve).toContain('Get-Content -Path $log -Tail 40');
    expect(serve).toContain('Get-Content -Path $errors -Tail 40');
    expect(words(runLine)).toEqual([
      'node',
      'apps/api/dist/ai-bench.js',
      'run',
      '--out',
      'test-results/ai-bench',
      '--models',
      '$env:AI_BENCH_MODELS',
      '--prompts',
      '$env:AI_BENCH_PROMPTS',
      '--label',
      '"GitHub',
      'windows-latest',
      'runner',
      '(CPU',
      'only)"',
    ]);
    // The prompt arms reach only the run: the models listing and the pull don't take them.
    expect(serve.match(/AI_BENCH_PROMPTS/g)).toHaveLength(1);
    // The env rule, evaluated as GitHub does (`''` is false; `||` and `&&` answer an operand):
    // pull request and push runs (no inputs) prove all three arms on the pipeline model; a hand
    // run naming models and no prompts is today's live run; a named prompt wins either way.
    const rule = (expression: unknown) => (inputs: Record<string, string>) =>
      githubExpression(String(expression), inputs);
    const prompts = rule(bench.env?.AI_BENCH_PROMPTS);
    const models = rule(bench.env?.AI_BENCH_MODELS);
    expect(prompts({})).toBe('all');
    expect(models({})).toBe('qwen3:0.6b');
    expect(prompts({ bench_models: '', bench_prompts: '' })).toBe('all');
    expect(prompts({ bench_models: 'qwen3:4b-instruct,phi4-mini:3.8b', bench_prompts: '' })).toBe(
      'live',
    );
    expect(
      prompts({ bench_models: 'qwen3:4b-instruct,phi4-mini:3.8b', bench_prompts: 'all' }),
    ).toBe('all');
    expect(prompts({ bench_models: '', bench_prompts: 'ssp-draft-3-asks' })).toBe(
      'ssp-draft-3-asks',
    );

    // The report, after a failure too (exit 3 writes it with the failure in it), kept 14 days.
    const report = steps.at(-1);
    expect(report?.if).toBe('always()');
    expect(report?.with?.name).toBe('ai-bench-report');
    expect(String(report?.with?.path).trim()).toBe('test-results/ai-bench/');
    expect(report?.with?.['retention-days']).toBe(14);

    // The same pinned commits the package job uses, cache included.
    const pinOf = (name: string, jobName: string) =>
      job(jobName).steps?.find((step) => step.uses?.startsWith(`${name}@`))?.uses;
    for (const action of [
      'actions/checkout',
      'actions/setup-node',
      'actions/cache',
      'actions/upload-artifact',
    ]) {
      expect(pinOf(action, 'ai-bench'), action).toBe(pinOf(action, 'package'));
    }
    expect(steps[5]?.uses).toBe(steps[6]?.uses);
  });

  it('secrets job runs gitleaks with fetch-depth 0', () => {
    const secrets = job('secrets');
    expect(secrets['runs-on']).toBe('ubuntu-latest');
    expect(actions(secrets.steps)).toEqual(['actions/checkout', 'gitleaks/gitleaks-action']);
    const [checkout, gitleaks] = secrets.steps ?? [];
    expect(checkout?.with?.['fetch-depth']).toBe(0);
    // Still v2, now pinned by the commit of a v2 release.
    const gitleaksLine = usesLines(workflowText()).find((line) =>
      line.includes('gitleaks/gitleaks-action@'),
    );
    expect(gitleaksLine).toMatch(/gitleaks\/gitleaks-action@[0-9a-f]{40}\s+#\s*v2\./);
    expect(gitleaks?.env?.GITHUB_TOKEN).toBe('${{ secrets.GITHUB_TOKEN }}');
  });
});
