import {
  BLOCKED_TEXT,
  NOT_CHECKED_TEXT,
  REFUSED_NEXT_STEPS,
  SCAN_STAMPS,
  THREAT_REFUSED_TEXT,
  UNCHECKED_REFUSED_TEXT,
  UPLOAD_STEPS,
  type FileScanView,
} from '@rampart/api/contract';
import styles from './UploadTracker.module.css';

/**
 * Where an upload stands (sprint scan, the tracker): nothing yet, out to the api, or its answer.
 * `blocked` is a save whose bytes were already found with a threat: stored, but no download.
 */
export type UploadTrackerState =
  | { kind: 'idle' }
  | { kind: 'sending' }
  | { kind: 'saved'; antivirus: string | null }
  | { kind: 'not_checked' }
  | { kind: 'blocked' }
  | { kind: 'threat'; fileName: string }
  | { kind: 'unchecked_refused' };

/** The tracker after a saved upload, from the saved version's scan (none reads not checked). */
export function trackerAfterSave(scan: FileScanView | undefined): UploadTrackerState {
  switch (scan?.state) {
    case 'clean':
      return { kind: 'saved', antivirus: scan.antivirus };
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

type StepFill = 'empty' | 'on' | 'bad' | 'skipped';
type Stamp = keyof typeof SCAN_STAMPS;

const STAMP_TONE: Record<Stamp, 'ink' | 'graphite' | 'red'> = {
  clean: 'ink',
  not_checked: 'graphite',
  threat: 'red',
  blocked: 'red',
};

/**
 * A scan's inspection stamp: SCANNED · CLEAN in Ink, NOT CHECKED on a dashed Graphite rule,
 * REFUSED or BLOCKED · THREAT FOUND in Red; always on its own Sheet face.
 */
export function ScanStamp({ stamp }: { stamp: Stamp }) {
  const word = SCAN_STAMPS[stamp];
  return (
    <span
      className={styles.stamp}
      role="img"
      aria-label={`Stamp: ${word}`}
      data-tone={STAMP_TONE[stamp]}
    >
      {word}
    </span>
  );
}

interface View {
  fills: readonly [StepFill, StepFill, StepFill];
  stamp?: Stamp;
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
        text: `Checked by ${state.antivirus ?? 'your antivirus'} just now.`,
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
            {view.stamp !== undefined && <ScanStamp stamp={view.stamp} />}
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
