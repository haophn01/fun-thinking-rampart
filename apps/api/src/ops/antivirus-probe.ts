import { z } from 'zod';
import {
  PART_TIMEOUT_MS,
  PROBE_PART_ENV,
  ProbeRefused,
  plainDetail,
  powershellCommand,
  runProbeCommand,
  runProbePart,
  type PartAnswer,
  type ProbeCommand,
  type ProbeRunner,
} from './probes';

// Which antivirus this PC has, and Windows Security's sample setting (contract "The antivirus
// facts"): read for the Status page's antivirus check and for naming who checked an upload.
// Rampart supports the PC's antivirus and never changes it, so this probe only reads: one fixed
// PowerShell script, run by the PC probe's rules (probes.ts), whose only commands read
// Security Center's registered antivirus and Defender's state and preferences. Each of its two
// parts runs side by side with its own limit; a part that can't be read names why in its own
// error field, and `get` never rejects. Off Windows nothing runs.

/** The script's two parts: Security Center's registered antivirus, and Defender's own state. */
export type AntivirusPart = 'products' | 'defender';
export const ANTIVIRUS_PARTS: readonly AntivirusPart[] = ['products', 'defender'];

/** How long one answer serves every call, counted from the start of the run that gave it. */
export const ANTIVIRUS_CACHE_MS = 600_000;
/** How long one part may run before it is stopped and names its limit. */
export const ANTIVIRUS_PART_TIMEOUT_MS = PART_TIMEOUT_MS;

/**
 * The script, the same text on every PC and for both parts: the part comes through
 * `RAMPART_PROBE_PART`. It prints one JSON object:
 * - `products`: `products`, each `AntiVirusProduct` in `root/SecurityCenter2` as its
 *   `displayName` and `productState`, `[]` for none; `productsError`, why they couldn't be read
 *   (a computer with no Security Center, as on Windows Server, says so), else null
 * - `defender`: `amRunningMode` and `realTimeProtection` from Defender's computer status, and
 *   `statusError`; `sampleConsent`, its `SubmitSamplesConsent` preference, and `preferenceError`
 *
 * Like the PC probe it never lets PowerShell search the module path: auto-loading is off and each
 * module is imported from PowerShell's own folder by path. Defender's module is imported with its
 * two reading commands alone, so no other command of it exists in the script's session.
 *
 * Only single quotes, so no quoting rule between Node and PowerShell can change it.
 */
export const ANTIVIRUS_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "$PSModuleAutoLoadingPreference = 'None'",
  '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)',
  "Import-Module -Name ($PSHOME + '\\Modules\\Microsoft.PowerShell.Utility\\Microsoft.PowerShell.Utility.psd1')",
  `$part = $env:${PROBE_PART_ENV}`,
  // One statement: `if`, `elseif` and `else` must not be split by `;`.
  [
    "if ($part -ceq 'products') { $r = [ordered]@{ products = $null; productsError = $null };",
    "try { Import-Module -Name ($PSHOME + '\\Modules\\CimCmdlets\\CimCmdlets.psd1');",
    "$r.products = @(foreach ($p in @(Get-CimInstance -Namespace 'root/SecurityCenter2' -ClassName 'AntiVirusProduct')) {",
    '$s = $null; if ($null -ne $p.productState) { $s = [long]$p.productState };',
    '[ordered]@{ name = [string]$p.displayName; state = $s } }) }',
    "catch { if ($_.FullyQualifiedErrorId -like 'HRESULT 0x8004100e*') { $r.productsError = 'this computer has no Security Center (as on Windows Server)' }",
    'else { $r.productsError = $_.Exception.Message } } }',
    "elseif ($part -ceq 'defender') { $r = [ordered]@{ amRunningMode = $null; realTimeProtection = $null; statusError = $null; sampleConsent = $null; preferenceError = $null };",
    "$loaded = $false; try { Import-Module -Name ($PSHOME + '\\Modules\\Defender\\Defender.psd1') -Function 'Get-MpComputerStatus', 'Get-MpPreference'; $loaded = $true }",
    'catch { $r.statusError = $_.Exception.Message; $r.preferenceError = $_.Exception.Message };',
    'if ($loaded) {',
    'try { $c = Get-MpComputerStatus; if ($null -ne $c.AMRunningMode) { $r.amRunningMode = [string]$c.AMRunningMode };',
    'if ($null -ne $c.RealTimeProtectionEnabled) { $r.realTimeProtection = [bool]$c.RealTimeProtectionEnabled } }',
    'catch { $r.statusError = $_.Exception.Message };',
    'try { $v = (Get-MpPreference).SubmitSamplesConsent; if ($null -ne $v) { $r.sampleConsent = [int]$v } }',
    'catch { $r.preferenceError = $_.Exception.Message } } }',
    "else { [Console]::Error.Write('unknown part'); exit 2 }",
  ].join(' '),
  '[Console]::Out.Write((ConvertTo-Json -InputObject $r -Compress -Depth 4))',
].join('; ');

/**
 * One part of the script: Windows PowerShell from System32 by the PC probe's rules
 * (`powershellCommand`). Refuses (ProbeRefused) a part the script doesn't have or a `SystemRoot`
 * that isn't a plain absolute folder.
 */
export function antivirusCommand(part: AntivirusPart, env: NodeJS.ProcessEnv): ProbeCommand {
  if (!ANTIVIRUS_PARTS.includes(part)) {
    throw new ProbeRefused(`the antivirus probe has no part ${JSON.stringify(part)}`);
  }
  return powershellCommand(ANTIVIRUS_SCRIPT, { [PROBE_PART_ENV]: part }, env);
}

/** What each part prints, exactly: a part that prints anything else couldn't be read. */
const productsSchema = z.strictObject({
  products: z.array(z.strictObject({ name: z.string(), state: z.number().nullable() })).nullable(),
  productsError: z.string().nullable(),
});
const defenderSchema = z.strictObject({
  amRunningMode: z.string().nullable(),
  realTimeProtection: z.boolean().nullable(),
  statusError: z.string().nullable(),
  sampleConsent: z.number().nullable(),
  preferenceError: z.string().nullable(),
});

export interface AntivirusFacts {
  /** Security Center's registered antivirus; `on` is null when its state can't be told. */
  products: { name: string; on: boolean | null }[];
  /** Why the products couldn't be read, e.g. no Security Center (Windows Server), else null. */
  productsError: string | null;
  /** Defender: active, and its `SubmitSamplesConsent`; `error` names each part not read. */
  defender: { active: boolean | null; sampleConsent: 0 | 1 | 2 | 3 | null; error: string | null };
  /** When the run that read these started (ISO). */
  checkedAt: string;
}

/** The antivirus facts, cached; `get` never rejects. */
export interface AntivirusInfo {
  get(): Promise<AntivirusFacts>;
}

/** `productState`'s fourth hex digit from the right: 1 is on, 0 is off, anything else unknown. */
function productOn(state: number | null): boolean | null {
  if (state === null || !Number.isInteger(state) || state < 0 || state > 0xffffffff) return null;
  const digit = Math.floor(state / 0x1000) % 0x10;
  if (digit === 1) return true;
  if (digit === 0) return false;
  return null;
}

function readProducts(
  answer: PartAnswer<z.infer<typeof productsSchema>>,
): Pick<AntivirusFacts, 'products' | 'productsError'> {
  if (!answer.ok) return { products: [], productsError: answer.why };
  const { products, productsError } = answer.data;
  if (productsError !== null || products === null) {
    return { products: [], productsError: plainDetail(productsError ?? 'none reported') };
  }
  return {
    products: products.map((one) => ({ name: plainDetail(one.name), on: productOn(one.state) })),
    productsError: null,
  };
}

const CONSENTS = [0, 1, 2, 3] as const;

function readDefender(
  answer: PartAnswer<z.infer<typeof defenderSchema>>,
): AntivirusFacts['defender'] {
  if (!answer.ok) return { active: null, sampleConsent: null, error: answer.why };
  const data = answer.data;
  const errors: string[] = [];

  let active: boolean | null = null;
  if (data.statusError !== null) {
    errors.push(`Defender's state couldn't be read: ${plainDetail(data.statusError)}`);
  } else if (data.amRunningMode === null) {
    errors.push('Defender reported no running mode');
  } else if (data.amRunningMode !== 'Normal') {
    active = false;
  } else if (data.realTimeProtection === null) {
    errors.push('Defender reported no real-time protection state');
  } else {
    active = data.realTimeProtection;
  }

  const sampleConsent = CONSENTS.find((one) => one === data.sampleConsent) ?? null;
  if (data.preferenceError !== null) {
    errors.push(`the sample setting couldn't be read: ${plainDetail(data.preferenceError)}`);
  } else if (data.sampleConsent === null) {
    errors.push('the sample setting wasn’t reported');
  } else if (sampleConsent === null) {
    errors.push(`the sample setting ${String(data.sampleConsent)} isn't one Rampart knows`);
  }

  return { active, sampleConsent, error: errors.length === 0 ? null : errors.join('; ') };
}

/** Every part's answer as "couldn't be read", with `why`. */
function unread(why: string, checkedAt: string): AntivirusFacts {
  return {
    products: [],
    productsError: why,
    defender: { active: null, sampleConsent: null, error: why },
    checkedAt,
  };
}

export interface AntivirusInfoOptions {
  /** The OS: only Windows is read. */
  platform: NodeJS.Platform;
  /** How a part is run: `runProbeCommand` unless a test says otherwise. */
  run?: ProbeRunner;
  /** The app clock, in ms. */
  now: () => number;
  /** How long one run's answer serves every call. */
  cacheMs?: number;
  /** Each part's own limit. */
  partTimeoutMs?: number;
  /** The environment PowerShell's is taken from: this process's unless a test says otherwise. */
  env?: NodeJS.ProcessEnv;
}

/**
 * The antivirus facts for this PC. One run serves every call for `cacheMs` from its start, and
 * calls while a run is out share it. Off Windows nothing runs and every part says "not Windows".
 */
export function createAntivirusInfo({
  platform,
  run = runProbeCommand,
  now,
  cacheMs = ANTIVIRUS_CACHE_MS,
  partTimeoutMs = ANTIVIRUS_PART_TIMEOUT_MS,
  env = process.env,
}: AntivirusInfoOptions): AntivirusInfo {
  let last: { startedAt: number; facts: Promise<AntivirusFacts> } | null = null;

  function clock(): number {
    try {
      return now();
    } catch {
      return Date.now();
    }
  }

  async function probe(startedAt: number): Promise<AntivirusFacts> {
    const checkedAt = new Date(startedAt).toISOString();
    if (platform !== 'win32') return unread('not Windows', checkedAt);
    try {
      // Both commands first, so a refusal runs nothing.
      const products = antivirusCommand('products', env);
      const defender = antivirusCommand('defender', env);
      const never = new AbortController().signal;
      const [productsAnswer, defenderAnswer] = await Promise.all([
        runProbePart(run, products, productsSchema, never, partTimeoutMs),
        runProbePart(run, defender, defenderSchema, never, partTimeoutMs),
      ]);
      return {
        ...readProducts(productsAnswer),
        defender: readDefender(defenderAnswer),
        checkedAt,
      };
    } catch (error) {
      return unread(plainDetail(error instanceof Error ? error.message : String(error)), checkedAt);
    }
  }

  return {
    get(): Promise<AntivirusFacts> {
      const at = clock();
      if (last !== null && at >= last.startedAt && at - last.startedAt < cacheMs) {
        return last.facts;
      }
      const startedAt = Number.isFinite(at) ? at : Date.now();
      last = { startedAt, facts: probe(startedAt) };
      return last.facts;
    },
  };
}

/** The usable names of `products`, each once, in order. */
function namesOf(products: AntivirusFacts['products']): string[] {
  return [...new Set(products.map((one) => one.name.trim()).filter((name) => name !== ''))];
}

/**
 * Who checks uploads, in words: the names of the products that are on, joined ", ". If none is on
 * but some are listed, all their names; else "Windows Security" while Defender is active; else
 * null.
 */
export function antivirusName(facts: AntivirusFacts): string | null {
  const on = namesOf(facts.products.filter((one) => one.on === true));
  if (on.length > 0) return on.join(', ');
  const listed = namesOf(facts.products);
  if (listed.length > 0) return listed.join(', ');
  return facts.defender.active === true ? 'Windows Security' : null;
}

/**
 * True only when Windows says, for certain, that no antivirus is on: the products were read and
 * each is off, and Defender was read as not active. Anything unknown is never "none on".
 */
export function noneOn(facts: AntivirusFacts): boolean {
  return (
    facts.productsError === null &&
    facts.products.every((one) => one.on === false) &&
    facts.defender.active === false
  );
}
