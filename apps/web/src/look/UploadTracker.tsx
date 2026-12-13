import {
  BLOCKED_TEXT,
  NOT_CHECKED_TEXT,
  REFUSED_NEXT_STEPS,
  THREAT_REFUSED_TEXT,
  UNCHECKED_REFUSED_TEXT,
  UPLOAD_STEPS,
  type FileScanView,
} from '@rampart/api/contract';
import { InspectionStamp, type ScanStampKind } from './InspectionStamp';
import styles from './UploadTracker.module.css';

/**
 * Where an upload stands (sprint scan, the tracker): nothing yet, out to the api, or its answer.
 * `blocked` is a save whose bytes were already found with a threat: stored, but no download.
 */
export type UploadTrackerState =
  | { kind: 'idle' }
  | { kind: 'sending' }
  | { kind: 'saved'; antivirus: string | null; checkedAt?: string | null }
  | { kind: 'not_checked' }
  | { kind: 'blocked' }
  | { kind: 'threat'; fileName: string }
  | { kind: 'unchecked_refused' };

/** The tracker after a saved upload, from the saved version's scan (none reads not checked). */
export function trackerAfterSave(scan: FileScanView | undefined): UploadTrackerState {
  switch (scan?.state) {
    case 'clean':
      return { kind: 'saved', antivirus: scan.antivirus, checkedAt: scan.checkedAt };
    case 'threat':
      return { kind: 'blocked' };
    default:
      return { kind: 'not_checked' };
  }
}

/**
 * The tracker after a refused upload, from the api's error code; `null` for any other error,
 * which the field shows as today's message.
 */
export function trackerAfterRefusal(code: string, fileName: string): UploadTrackerState | null {
  if (code === 'upload_threat_found') return { kind: 'threat', fileName };
  if (code === 'upload_not_checked') return { kind: 'unchecked_refused' };
  return null;
}

/** How far a check's time may sit from this browser's clock and still be this upload's own. */
const JUST_NOW_MS = 2 * 60_000;

/**
 * "just now" for a check this upload's own answer made; "on <date and time>" for an older record
 * (bytes an earlier upload proved clean keep that record when no antivirus answers now); nothing
 * when the time is missing or unreadable, so the line claims no time it can't back.
 */
function whenChecked(checkedAt: string | null | undefined): string {
  if (checkedAt === null || checkedAt === undefined) return '';
  const at = new Date(checkedAt);
  if (Number.isNaN(at.getTime())) return '';
  if (Math.abs(Date.now() - at.getTime()) < JUST_NOW_MS) return ' just now';
  const words = at.toLocaleString(undefined, {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
  return ` on ${words}`;
}

type StepFill = 'empty' | 'on' | 'bad' | 'skipped';
interface View {
  fills: readonly [StepFill, StepFill, StepFill];
  stamp?: ScanStampKind;
  text?: string;
  nextSteps?: boolean;
}

function viewOf(state: Exclude<UploadTrackerState, { kind: 'idle' }>): View {
  switch (state.kind) {
    case 'sending':
      return { fills: ['on', 'empty', 'empty'] };
    case 'saved':
      return {
        fills: ['on', 'on', 'on'],
        stamp: 'clean',
        text: `Checked by ${state.antivirus ?? 'your antivirus'}${whenChecked(state.checkedAt)}.`,
      };
    case 'not_checked':
      return { fills: ['on', 'skipped', 'on'], stamp: 'not_checked', text: NOT_CHECKED_TEXT };
    case 'blocked':
      return { fills: ['on', 'bad', 'on'], stamp: 'blocked', text: BLOCKED_TEXT };
    case 'threat':
      return {
        fills: ['on', 'bad', 'empty'],
        stamp: 'threat',
        text: THREAT_REFUSED_TEXT(state.fileName),
        nextSteps: true,
      };
    case 'unchecked_refused':
      return { fills: ['on', 'bad', 'empty'], text: UNCHECKED_REFUSED_TEXT };
  }
}

const FILL_WORDS: Record<StepFill, string> = {
  empty: 'not done',
  on: 'done',
  bad: 'refused',
  skipped: 'not checked',
};

/**
 * Upload → Virus check → Saved. The steps take their fill at once; the CSS staggers each one
 * by the base motion time, so under reduced motion they fill together.
 */
export function UploadTracker({ state }: { state: UploadTrackerState }) {
  const view = state.kind === 'idle' ? null : viewOf(state);
  return (
    <div className={styles.tracker} data-kind={state.kind}>
      {view !== null && (
        <ol className={styles.steps} aria-label="Upload steps">
          {UPLOAD_STEPS.map((step, index) => {
            const fill = view.fills[index] ?? 'empty';
            const words =
              state.kind === 'sending' && index === 0 ? 'in progress' : FILL_WORDS[fill];
            return (
              <li key={step} className={styles.step} data-step={step} data-state={fill}>
                <span className={styles.bar} aria-hidden="true" />
                <span className={styles.name}>
                  {step}
                  <span className={styles.hidden}>{`: ${words}`}</span>
                </span>
              </li>
            );
          })}
        </ol>
      )}
      <div className={styles.live} aria-live="polite">
        {state.kind === 'sending' && (
          <p className={styles.status}>Uploading, then checking with your antivirus…</p>
        )}
        {view !== null && state.kind !== 'sending' && (
          <div className={styles.result}>
            {view.stamp !== undefined && <InspectionStamp scan={view.stamp} />}
            {view.text !== undefined && <p className={styles.text}>{view.text}</p>}
            {view.nextSteps === true && (
              <ul className={styles.next}>
                {REFUSED_NEXT_STEPS.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
