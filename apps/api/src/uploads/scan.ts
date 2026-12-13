// The upload scanner: it asks this PC's antivirus about a file's bytes, in memory, through
// Windows' antimalware scan interface (AMSI), so whichever antivirus is registered answers
// (Norton, Windows Security, others). Rampart only asks: it never starts, stops, configures or
// excludes anything in any antivirus, and has no engine of its own.
//
// koffi and amsi.dll load on the first scan on Windows (amsi.ts, the only file that imports
// koffi), never when this file is imported. Scans run one at a time, in arrival order, each with
// a 30 s limit; a call past its limit keeps the antivirus "busy" until it returns.
import { loadAmsi } from './amsi';

export type ScanResult =
  { kind: 'clean' } | { kind: 'threat'; threat: string } | { kind: 'unavailable'; reason: string };

export interface Scanner {
  /** Asks the antivirus about `bytes`, the file `contentName`. Never rejects. */
  scan(bytes: Uint8Array, contentName: string): Promise<ScanResult>;
}

/** How long one scan may take, from its start (its turn), before it answers unavailable. */
export const SCAN_TIMEOUT_MS = 30_000;
/** How long after a failed load (or AmsiInitialize) the next scan tries again. */
export const LOAD_RETRY_MS = 60_000;
/**
 * HRESULT_FROM_WIN32(ERROR_NOT_READY): no antivirus is ready to answer yet (its engine starting
 * or updating), the one failure worth asking again.
 */
export const NOT_READY_HRESULT = 0x80070015;
/** How many more times a not-ready scan is asked, each after this wait, inside its 30 s. */
export const NOT_READY_RETRIES = 2;
export const NOT_READY_RETRY_MS = 250;
/** What the antivirus sees as the content's name: this, then the file's name. */
export const CONTENT_NAME_PREFIX = 'Rampart upload: ';

/** AMSI_RESULT_BLOCKED_BY_ADMIN_START..END: the antivirus's policy blocks it. */
export const POLICY_THREAT = "Blocked by your antivirus's policy";
/** AMSI_RESULT_DETECTED and up. AMSI gives no threat name, so none is ever invented. */
export const MALWARE_THREAT = 'Malware found';

export const NOT_WINDOWS = 'not Windows';
export const TOO_SLOW = 'the antivirus took longer than 30 s';
export const STILL_BUSY = 'the antivirus is still busy with an earlier file';

const POLICY_START = 0x4000;
const POLICY_END = 0x4fff;
const DETECTED = 0x8000;

/**
 * What Windows says about this PC's antivirus (P1 reads it; A1 shows it). Declared here so the
 * seams type-check before P1's probe exists.
 */
export interface AntivirusFacts {
  /** root/SecurityCenter2 AntiVirusProduct. */
  products: { name: string; on: boolean | null }[];
  /** Why the products couldn't be read (no SecurityCenter2 on Windows Server, say), or null. */
  productsError: string | null;
  defender: { active: boolean | null; sampleConsent: 0 | 1 | 2 | 3 | null; error: string | null };
  /** ISO. */
  checkedAt: string;
}

export interface AntivirusInfo {
  /** Never rejects: each part that can't be read names why in its error field. */
  get(): Promise<AntivirusFacts>;
}

/** What AmsiScanBuffer answered: its HRESULT and, when that succeeded, the AMSI_RESULT. */
export interface AmsiAnswer {
  hr: number;
  result: number;
}

/** AMSI, initialized: amsi.ts gives the real one, tests a stand-in. */
export interface AmsiBinding {
  /** AmsiScanBuffer on `bytes` with this content name and no session. */
  scanBuffer(bytes: Uint8Array, contentName: string): Promise<AmsiAnswer>;
}

export interface ScannerOptions {
  /** Default: this process's. Only Windows has AMSI. */
  platform?: NodeJS.Platform;
  /** Loads AMSI and runs AmsiInitialize; rejects when it can't. Default: amsi.ts's koffi binding. */
  load?: () => Promise<AmsiBinding>;
  /** Milliseconds, for the load retry. Default `Date.now`. */
  now?: () => number;
}

/** An HRESULT as Windows writes it: `0x` and eight upper-case hex digits. */
export function hresultHex(hr: number): string {
  return `0x${(hr >>> 0).toString(16).toUpperCase().padStart(8, '0')}`;
}

/** Whether AmsiScanBuffer answered ERROR_NOT_READY (signed, as koffi gives it, or not). */
function isNotReady(hr: number): boolean {
  return hr >>> 0 === NOT_READY_HRESULT;
}

/** What one AmsiScanBuffer answer means. */
export function resultOf({ hr, result }: AmsiAnswer): ScanResult {
  // A negative HRESULT (as a signed 32-bit number) is a failure; S_OK and S_FALSE succeed.
  if ((hr | 0) < 0)
    return { kind: 'unavailable', reason: `the antivirus answered ${hresultHex(hr)}` };
  if (result === 0 || result === 1) return { kind: 'clean' };
  if (result >= POLICY_START && result <= POLICY_END)
    return { kind: 'threat', threat: POLICY_THREAT };
  if (result >= DETECTED) return { kind: 'threat', threat: MALWARE_THREAT };
  // Outside every range AMSI names: not shown to be clean, so not checked.
  return {
    kind: 'unavailable',
    reason: `the antivirus gave an answer Rampart doesn't know (${String(result)})`,
  };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The scanner on this PC: AMSI on Windows, `not Windows` elsewhere. */
export function createScanner(options: ScannerOptions = {}): Scanner {
  const platform = options.platform ?? process.platform;
  const load = options.load ?? (() => loadAmsi());
  const now = options.now ?? Date.now;

  let binding: AmsiBinding | null = null;
  let failed: { at: number; reason: string } | null = null;
  /** A call (a load or a scan) is still out past its limit: nothing else reaches AMSI. */
  let busy = false;
  /** The last scan in line; each scan waits for the one before it. */
  let tail: Promise<unknown> = Promise.resolve();

  async function bindingOrReason(): Promise<AmsiBinding | ScanResult> {
    if (binding !== null) return binding;
    if (failed !== null && now() - failed.at < LOAD_RETRY_MS) {
      return { kind: 'unavailable', reason: failed.reason };
    }
    try {
      binding = await load();
      return binding;
    } catch (error) {
      failed = { at: now(), reason: `the antivirus couldn't be reached: ${messageOf(error)}` };
      return { kind: 'unavailable', reason: failed.reason };
    }
  }

  /**
   * The load (if needed) and the scan: the part the limit covers. A not-ready answer is asked
   * again, up to NOT_READY_RETRIES times, unless the scan is past its limit (`isLate`).
   */
  async function ask(
    bytes: Uint8Array,
    contentName: string,
    isLate: () => boolean,
  ): Promise<ScanResult> {
    const ready = await bindingOrReason();
    if (!('scanBuffer' in ready)) return ready;
    for (let retries = 0; ; retries += 1) {
      let answer: AmsiAnswer;
      try {
        answer = await ready.scanBuffer(bytes, `${CONTENT_NAME_PREFIX}${contentName}`);
      } catch (error) {
        return {
          kind: 'unavailable',
          reason: `the antivirus could not be asked: ${messageOf(error)}`,
        };
      }
      if (!isNotReady(answer.hr) || retries === NOT_READY_RETRIES) return resultOf(answer);
      await new Promise((resolve) => setTimeout(resolve, NOT_READY_RETRY_MS));
      // Past its limit, its answer is dropped anyway: asking again only keeps the antivirus busy.
      if (isLate()) return resultOf(answer);
    }
  }

  /** One scan, on its turn. */
  function run(bytes: Uint8Array, contentName: string): Promise<ScanResult> {
    if (busy) return Promise.resolve({ kind: 'unavailable', reason: STILL_BUSY });
    return new Promise<ScanResult>((resolve) => {
      let late = false;
      const timer = setTimeout(() => {
        late = true;
        busy = true;
        resolve({ kind: 'unavailable', reason: TOO_SLOW });
      }, SCAN_TIMEOUT_MS);
      void ask(bytes, contentName, () => late).then((result) => {
        clearTimeout(timer);
        // A late answer is dropped; its return frees the antivirus for the next scan.
        if (late) busy = false;
        else resolve(result);
      });
    });
  }

  return {
    scan(bytes, contentName) {
      if (platform !== 'win32') {
        return Promise.resolve({ kind: 'unavailable', reason: NOT_WINDOWS });
      }
      const turn = tail.then(() => run(bytes, contentName));
      tail = turn;
      return turn;
    },
  };
}

/**
 * Until A1 wires P1's probe: an AntivirusInfo that read nothing (no products, every part
 * `not read`), checked at the app clock's now.
 */
export function unreadAntivirus(now: () => Date = () => new Date()): AntivirusInfo {
  return { get: () => Promise.resolve(unreadFacts(now())) };
}

/** The facts of nothing read (no products, every part `not read`), at `at`. */
export function unreadFacts(at: Date): AntivirusFacts {
  return {
    products: [],
    productsError: 'not read',
    defender: { active: null, sampleConsent: null, error: 'not read' },
    checkedAt: at.toISOString(),
  };
}
