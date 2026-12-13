// The scanner and the antivirus facts the test harness gives the app: no antivirus is ever asked.
// The fake answers threat "EICAR test file" for bytes that start with the EICAR test string and
// clean otherwise, unless a suite set its answer; the stub answers what a suite set, and until
// then that nothing was read.
import {
  unreadFacts,
  type AntivirusFacts,
  type AntivirusInfo,
  type ScanResult,
  type Scanner,
} from '../scan';
import { eicarBytes } from './eicar';

/** The fake's answer for EICAR bytes. */
export const EICAR_THREAT = 'EICAR test file';

export interface FakeScanner extends Scanner {
  /** Each scan, in order, with the bytes and name it was given. */
  calls: { bytes: Uint8Array; contentName: string }[];
  /** The next scan answers `result`, once; several queue in order and come before `always`. */
  next(result: ScanResult): void;
  /** Every scan answers `result` from now on; `null` goes back to the EICAR rule. */
  always(result: ScanResult | null): void;
  /**
   * Holds every scan from now on, unanswered, until the returned release runs: the held scans
   * then answer `result` if given, else as they would have.
   */
  hang(): (result?: ScanResult) => void;
}

function startsWith(bytes: Uint8Array, prefix: Uint8Array): boolean {
  if (bytes.length < prefix.length) return false;
  return prefix.every((byte, index) => bytes[index] === byte);
}

export function createFakeScanner(): FakeScanner {
  const eicar = eicarBytes();
  const queued: ScanResult[] = [];
  let fixed: ScanResult | null = null;
  let held: Promise<ScanResult | undefined> | null = null;

  const answerFor = (bytes: Uint8Array): ScanResult =>
    queued.shift() ??
    fixed ??
    (startsWith(bytes, eicar) ? { kind: 'threat', threat: EICAR_THREAT } : { kind: 'clean' });

  const fake: FakeScanner = {
    calls: [],
    async scan(bytes, contentName) {
      fake.calls.push({ bytes, contentName });
      const answer = answerFor(bytes);
      if (held === null) return answer;
      return (await held) ?? answer;
    },
    next(result) {
      queued.push(result);
    },
    always(result) {
      fixed = result;
    },
    hang() {
      let release!: (result?: ScanResult) => void;
      held = new Promise((resolve) => {
        release = resolve;
      });
      return (result) => {
        held = null;
        release(result);
      };
    },
  };
  return fake;
}

/** The harness's AntivirusInfo: what a suite `set`, else the facts of nothing read. */
export interface SettableAntivirus extends AntivirusInfo {
  set(facts: AntivirusFacts): void;
}

export function createSettableAntivirus(now: () => Date = () => new Date()): SettableAntivirus {
  let facts: AntivirusFacts | null = null;
  return {
    get: () => Promise.resolve(facts ?? unreadFacts(now())),
    set(next) {
      facts = next;
    },
  };
}
