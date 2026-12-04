import {
  HELPER_COPY_NOTE,
  recoverySheetCreatedSchema,
  recoverySheetStateSchema,
  recoveryWordsWrongDetailsSchema,
  type RecoverySheetCreated,
  type RecoverySheetState,
} from '@rampart/api/contract';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, apiSend } from '../../api/client';
import { Alert, Button, TextField, WizardFrame, type WizardProgress } from '../../look';
import styles from './backups.module.css';

export const SHEET_TITLE = 'Your Recovery Sheet';
export const TYPE_BACK_TITLE = 'Type two words from your sheet';
export const PRINT_TWO =
  'Print two copies: one for your safe. You can give the second to the person who helps you.';

const MAKE_FAILED = "Couldn't make a Recovery Sheet.";
const CONFIRM_FAILED = "Couldn't check the words. Try again.";
const REPLACED =
  'This sheet is no longer the one being set up: a newer one was started. Make a new sheet and print it.';

/** "3 December 2026", in the shop's own way of writing dates. */
export function formatDate(at: string): string {
  const date = new Date(at);
  return Number.isNaN(date.getTime())
    ? at
    : date.toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
}

/** "3 December 2026, 14:05". */
export function formatWhen(at: string): string {
  const date = new Date(at);
  return Number.isNaN(date.getTime())
    ? at
    : date.toLocaleString(undefined, {
        day: 'numeric',
        month: 'long',
        year: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      });
}

/** The QR code of the sheet's words: the api's path of `size` modules, with a quiet zone. */
function QrCode({ path, size }: RecoverySheetCreated['qr']) {
  const quiet = 4;
  const box = size + quiet * 2;
  return (
    <svg
      className={styles.qr}
      role="img"
      aria-label="QR code of your six words"
      viewBox={`${String(-quiet)} ${String(-quiet)} ${String(box)} ${String(box)}`}
      shapeRendering="crispEdges"
    >
      <rect className={styles.qrPaper} x={-quiet} y={-quiet} width={box} height={box} />
      <path className={styles.qrInk} d={path} />
    </svg>
  );
}

export interface RecoverySheetProps {
  words: readonly string[];
  qr: RecoverySheetCreated['qr'];
}

/**
 * The printable Recovery Sheet: an ink band "KEEP THIS SAFE", the six numbered words in Space
 * Mono, the QR code and two plain sentences. When printed, the page shows only this.
 */
export function RecoverySheet({ words, qr }: RecoverySheetProps) {
  return (
    <article className={styles.sheet} aria-label="Recovery Sheet" data-print-sheet="true">
      <p className={styles.band}>KEEP THIS SAFE</p>
      <div className={styles.sheetBody}>
        <p className={styles.sheetName}>Rampart Recovery Sheet</p>
        <div className={styles.sheetGrid}>
          <ol className={styles.words} aria-label="Your six words" role="list">
            {words.map((word, i) => (
              <li key={i} className={styles.word}>
                <span className={styles.wordNumber}>{i + 1}</span>{' '}
                <span className={styles.wordText}>{word}</span>
              </li>
            ))}
          </ol>
          <QrCode {...qr} />
        </div>
        <p className={styles.sentence}>Anyone with these words can open your backups.</p>
        <p className={styles.sentence}>Keep it where you keep important papers.</p>
      </div>
    </article>
  );
}

type Field = string;
type Phase =
  | { phase: 'making' }
  | { phase: 'failed' }
  | { phase: 'sheet'; sheet: RecoverySheetCreated }
  | { phase: 'type'; sheet: RecoverySheetCreated }
  | { phase: 'replaced' };

export interface RecoverySheetFlowProps {
  /** Present inside the wizard: "STEP 5 OF 6". */
  progress?: WizardProgress | undefined;
  /** The sheet screen's question; "Your Recovery Sheet" by default. */
  title?: string | undefined;
  /** The type-back screen's button: Next in the wizard. */
  confirmLabel: string;
  /** Called with the sheet's state once its two words are typed back; a throw is shown. */
  onConfirmed: (state: RecoverySheetState) => void | Promise<void>;
}

/**
 * Makes a new Recovery Sheet as it opens (once: its words are never fetched again), shows it with
 * Print, then asks two of its words back. Only the right two words make it the shop's sheet.
 */
export function RecoverySheetFlow({
  progress,
  title = SHEET_TITLE,
  confirmLabel,
  onConfirmed,
}: RecoverySheetFlowProps) {
  const [state, setState] = useState<Phase>({ phase: 'making' });
  const [typed, setTyped] = useState<Record<string, Field>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const mounted = useRef(true);
  const started = useRef(false);
  const holder = useRef<HTMLDivElement>(null);
  const shown = useRef(state.phase);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const make = useCallback(async () => {
    try {
      const sheet = await apiSend(
        'POST',
        '/api/ops/recovery-sheet',
        undefined,
        recoverySheetCreatedSchema,
      );
      if (!mounted.current) return;
      setTyped({});
      setErrors({});
      setFailure(null);
      setState({ phase: 'sheet', sheet });
    } catch {
      if (mounted.current) setState({ phase: 'failed' });
    }
  }, []);

  useEffect(() => {
    // One new sheet per visit: a second make would replace the one on screen.
    if (started.current) return;
    started.current = true;
    void make();
  }, [make]);

  // Each new screen of the flow takes focus at its question.
  useEffect(() => {
    if (shown.current === state.phase) return;
    shown.current = state.phase;
    const heading = holder.current?.querySelector('h1, h2');
    heading?.setAttribute('tabindex', '-1');
    if (heading instanceof HTMLElement) heading.focus();
  }, [state.phase]);

  function again() {
    setState({ phase: 'making' });
    void make();
  }

  async function confirm(sheet: RecoverySheetCreated) {
    setFailure(null);
    const found: Record<string, string> = {};
    for (const position of sheet.confirm) {
      const key = String(position);
      if ((typed[key] ?? '').trim() === '') found[key] = `Type word ${key}.`;
    }
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    setPending(true);
    try {
      const words = Object.fromEntries(
        sheet.confirm.map((position) => [String(position), typed[String(position)] ?? '']),
      );
      const confirmed = await apiSend(
        'POST',
        '/api/ops/recovery-sheet/confirm',
        { sheetId: sheet.sheetId, words },
        recoverySheetStateSchema,
      );
      await onConfirmed(confirmed);
    } catch (caught) {
      if (!mounted.current) return;
      const wrong =
        caught instanceof ApiError && caught.code === 'recovery_words_wrong'
          ? recoveryWordsWrongDetailsSchema.safeParse(caught.details)
          : null;
      if (wrong?.success) {
        setErrors(
          Object.fromEntries(
            wrong.data.positions.map((position) => [
              String(position),
              `That isn't word ${String(position)} on your sheet. Look again.`,
            ]),
          ),
        );
      } else if (caught instanceof ApiError && caught.code === 'recovery_sheet_not_pending') {
        setState({ phase: 'replaced' });
      } else {
        setFailure(CONFIRM_FAILED);
      }
    } finally {
      if (mounted.current) setPending(false);
    }
  }

  let screen;
  if (state.phase === 'making' || state.phase === 'failed') {
    screen = (
      <WizardFrame
        progress={progress}
        title={title}
        primary={{ label: 'Next', disabled: true }}
        onSubmit={() => undefined}
      >
        {state.phase === 'making' ? (
          <p role="status">Making your sheet…</p>
        ) : (
          <Alert tone="error">
            <p>{MAKE_FAILED}</p>
            <Button className={styles.inline} onClick={again}>
              Retry
            </Button>
          </Alert>
        )}
      </WizardFrame>
    );
  } else if (state.phase === 'replaced') {
    screen = (
      <WizardFrame
        progress={progress}
        title={title}
        primary={{ label: 'Make a new sheet' }}
        onSubmit={again}
      >
        <Alert tone="error">{REPLACED}</Alert>
      </WizardFrame>
    );
  } else if (state.phase === 'sheet') {
    const { sheet } = state;
    screen = (
      <WizardFrame
        progress={progress}
        title={title}
        primary={{ label: 'Next' }}
        onSubmit={() => {
          setState({ phase: 'type', sheet });
        }}
      >
        <RecoverySheet words={sheet.words} qr={sheet.qr} />
        <p className={styles.note}>{PRINT_TWO}</p>
        <Button
          className={styles.print}
          onClick={() => {
            window.print();
          }}
        >
          Print
        </Button>
      </WizardFrame>
    );
  } else {
    const { sheet } = state;
    screen = (
      <WizardFrame
        progress={progress}
        title={TYPE_BACK_TITLE}
        primary={{ label: confirmLabel, disabled: pending }}
        onSubmit={() => void confirm(sheet)}
      >
        {failure === null ? null : <Alert tone="error">{failure}</Alert>}
        <p className={styles.note}>
          Look at your printed sheet and type words {sheet.confirm[0]} and {sheet.confirm[1]}. This
          shows the sheet is right before Rampart uses it.
        </p>
        <div className={styles.fields}>
          {sheet.confirm.map((position) => {
            const key = String(position);
            return (
              <TextField
                key={key}
                label={`Word ${key}`}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                value={typed[key] ?? ''}
                error={errors[key]}
                onChange={(event) => {
                  const value = event.target.value;
                  setTyped((now) => ({ ...now, [key]: value }));
                }}
              />
            );
          })}
        </div>
        <Button
          className={styles.inline}
          onClick={() => {
            setErrors({});
            setFailure(null);
            setState({ phase: 'sheet', sheet });
          }}
        >
          Show the sheet again
        </Button>
      </WizardFrame>
    );
  }

  return <div ref={holder}>{screen}</div>;
}

export interface HelperCopyProps {
  /** When the helper's copy was recorded, or null. */
  helperCopyAt: string | null;
  /** Called with the sheet's state once the copy is recorded. */
  onRecorded: (state: RecoverySheetState) => void;
}

/**
 * The helper's copy: once recorded, the helper can open the backups, so the SSP names them
 * (`HELPER_COPY_NOTE`).
 */
export function HelperCopy({ helperCopyAt, onRecorded }: HelperCopyProps) {
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState(false);

  async function record() {
    setPending(true);
    setFailure(false);
    try {
      onRecorded(
        await apiSend(
          'POST',
          '/api/ops/recovery-sheet/helper-copy',
          undefined,
          recoverySheetStateSchema,
        ),
      );
    } catch {
      setFailure(true);
    } finally {
      setPending(false);
    }
  }

  if (helperCopyAt !== null) {
    return (
      <Alert tone="info" title={`Helper's copy given ${formatDate(helperCopyAt)}`}>
        <p>{HELPER_COPY_NOTE}</p>
      </Alert>
    );
  }
  return (
    <div className={styles.helperCopy}>
      <p>Gave the second copy to the person who helps you? Tell Rampart, so your records say so.</p>
      {failure ? <Alert tone="error">Couldn&apos;t save that. Try again.</Alert> : null}
      <Button disabled={pending} onClick={() => void record()}>
        I gave a copy to my helper
      </Button>
    </div>
  );
}
