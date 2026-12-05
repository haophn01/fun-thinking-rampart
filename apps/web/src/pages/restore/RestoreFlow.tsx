import {
  restoreStartedResponseSchema,
  restoreStateResponseSchema,
  setupRestoreResponseSchema,
  type BackupDrive,
  type BackupKind,
  type BackupListEntry,
  type EngineSecret,
} from '@rampart/api/contract';
import { useEffect, useRef, useState } from 'react';
import { ApiError, apiGet, apiSend } from '../../api/client';
import { Alert, Button, ChoiceList, ITDetails, TextField, WizardFrame } from '../../look';
import { USB_FOLDER, formatBytes } from '../backups/PlaceChooser';
import { formatWhen } from '../backups/RecoverySheet';
import { Restoring } from './Restoring';
import { WORD_COUNT, WordsInput, cleanWords } from './WordsInput';
import styles from './restore.module.css';

/** What a screen may tune: how often Restoring looks, and where Sign in goes. */
export interface RestoreTuning {
  pollMs?: number | undefined;
  onSignIn?: (() => void) | undefined;
}

const DEFAULT_POLL_MS = 3000;
const goToSignIn = () => {
  window.location.assign('/');
};

const KIND_WORDS: Record<BackupKind, string> = {
  daily: 'Daily',
  manual: 'Made with Back up now',
  update: 'Before an update',
};

export const RESTORE_WORDS = {
  tooFew: 'Type all six words.',
  unlockFailed:
    'One of the words isn’t right, or they belong to a different backup. Check each word against the sheet and try again.',
  newer:
    'This backup was made by a newer version of Rampart than this one. Update Rampart first, then restore it.',
  busy: 'Rampart is busy with a backup or a restore right now. Try again in a few minutes.',
  damaged: 'This backup is damaged and can’t be opened. Choose another one.',
  noPlace: 'Rampart can’t open that place. Check that the drive is plugged in, then try again.',
  notStarted: 'Rampart couldn’t start the restore. Nothing was changed.',
  tooMany: 'Too many tries. Wait a minute, then try again.',
  failed: 'Something went wrong. Nothing was changed. Try again.',
  network: 'Rampart didn’t answer. Check that it is running, then try again.',
} as const;

/** What went wrong, in words, for a refused restore. */
export function restoreProblem(error: unknown): string {
  if (!(error instanceof ApiError)) return RESTORE_WORDS.failed;
  switch (error.code) {
    case 'restore_unlock_failed':
      return RESTORE_WORDS.unlockFailed;
    case 'restore_newer_version':
      return RESTORE_WORDS.newer;
    case 'backup_busy':
      return RESTORE_WORDS.busy;
    case 'backup_not_found':
      return (error.details as { reason?: string } | undefined)?.reason === 'damaged'
        ? RESTORE_WORDS.damaged
        : RESTORE_WORDS.noPlace;
    case 'restore_task_failed':
      return RESTORE_WORDS.notStarted;
    case 'restore_unavailable':
      // Why this place or this computer can't restore here: the api's own plain sentence.
      return error.message === '' ? RESTORE_WORDS.failed : error.message;
    case 'too_many_attempts':
      return RESTORE_WORDS.tooMany;
    case 'network_error':
      return RESTORE_WORDS.network;
    default:
      return RESTORE_WORDS.failed;
  }
}

/** The result on file before this restore starts, so Restoring can tell the new one from it. */
async function readBaseline(): Promise<string | null> {
  try {
    return (await apiGet('/api/ops/restore/result', restoreStateResponseSchema)).at;
  } catch {
    return null;
  }
}

function backupLabel(entry: BackupListEntry): string {
  return entry.createdAt === null ? entry.fileName : formatWhen(entry.createdAt);
}

interface UnlockStepProps {
  /** `/api/ops/restore` or `/api/setup/restore`. */
  route: string;
  place: string;
  entry: BackupListEntry;
  /** This computer's own keys open the backup, so only a confirm is asked. */
  confirmOnly: boolean;
  tuning: RestoreTuning;
  onBack: () => void;
}

/** The last question (a confirm, or the six words), the start, and then Restoring. */
function UnlockStep({ route, place, entry, confirmOnly, tuning, onBack }: UnlockStepProps) {
  const [words, setWords] = useState<string[]>(() => Array<string>(WORD_COUNT).fill(''));
  const [password, setPassword] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [baseline, setBaseline] = useState<string | null | undefined>(undefined);
  const inFlight = useRef(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  if (baseline !== undefined) {
    return (
      <Restoring
        baseline={baseline}
        pollMs={tuning.pollMs ?? DEFAULT_POLL_MS}
        onSignIn={tuning.onSignIn ?? goToSignIn}
      />
    );
  }

  async function start() {
    if (inFlight.current) return;
    let unlock: EngineSecret;
    if (confirmOnly) {
      unlock = { method: 'this-computer' };
    } else if (password !== '' && words.every((word) => word.trim() === '')) {
      unlock = { method: 'password', password };
    } else {
      const typed = cleanWords(words);
      if (typed.some((word) => word === '')) {
        setProblem(RESTORE_WORDS.tooFew);
        return;
      }
      unlock = { method: 'sheet', words: typed };
    }
    inFlight.current = true;
    setSending(true);
    setProblem(null);
    const before = await readBaseline();
    try {
      await apiSend(
        'POST',
        route,
        { place, file: entry.fileName, unlock },
        restoreStartedResponseSchema,
      );
      if (live.current) setBaseline(before);
    } catch (error) {
      if (!live.current) return;
      inFlight.current = false;
      setSending(false);
      setProblem(restoreProblem(error));
    }
  }

  const when = backupLabel(entry);
  return (
    <WizardFrame
      title={confirmOnly ? 'Restore this backup?' : 'Type the words from the Recovery Sheet'}
      primary={{ label: 'Restore this backup', disabled: sending }}
      onSubmit={() => void start()}
      headingLevel={2}
    >
      <div className={styles.body}>
        {confirmOnly ? (
          <>
            <p>
              Rampart will put back the backup made {when}. Anything added since then will be gone.
            </p>
            <p>
              Rampart will be busy for a few minutes, and everyone will need to sign in again.
              Rampart keeps what it has now until your next update or restore, in case something
              goes wrong.
            </p>
          </>
        ) : (
          <>
            <p>
              This backup, made {when}, came from another Rampart. Type the six words from the
              Recovery Sheet that goes with it.
            </p>
            <WordsInput values={words} onChange={setWords} disabled={sending} />
            <ITDetails>
              <TextField
                label="Backup password"
                type="password"
                autoComplete="off"
                value={password}
                disabled={sending}
                onChange={(event) => {
                  setPassword(event.target.value);
                }}
              />
              <p>
                If you have the backup password and not the sheet, leave the words empty and type it
                here.
              </p>
            </ITDetails>
          </>
        )}
        {problem === null ? null : <Alert tone="error">{problem}</Alert>}
        <Button className={styles.back} disabled={sending} onClick={onBack}>
          Cancel
        </Button>
      </div>
    </WizardFrame>
  );
}

export interface RestoreFlowProps {
  /** The backup to put back, from the Backups page's list. */
  entry: BackupListEntry;
  /** The place the list came from. */
  place: string;
  tuning?: RestoreTuning | undefined;
  onCancel: () => void;
}

/** Restore from the Backups page: a confirm for this computer's backup, the words for another's. */
export function RestoreFlow({ entry, place, tuning = {}, onCancel }: RestoreFlowProps) {
  return (
    <UnlockStep
      route="/api/ops/restore"
      place={place}
      entry={entry}
      confirmOnly={entry.opensHere && !entry.damaged}
      tuning={tuning}
      onBack={onCancel}
    />
  );
}

// ---------- on a new computer, before anyone signs in ----------

export const TYPED_CHOICE = 'typed';
const NEEDS_INSTALL =
  'Restore works only on a computer where Rampart is installed. Install Rampart with its Setup program, then come back here.';

type Where =
  | { phase: 'loading' }
  | { phase: 'unavailable' }
  | { phase: 'failed' }
  | {
      phase: 'place';
      drives: BackupDrive[];
      choice: string | undefined;
      typed: string;
      problem: string | null;
      checking: boolean;
    }
  | { phase: 'pick'; place: string; backups: BackupListEntry[]; pick: string | undefined }
  | { phase: 'unlock'; place: string; backups: BackupListEntry[]; entry: BackupListEntry };

export interface SetupRestoreProps extends RestoreTuning {
  /** Back to the Setup form. */
  onCancel: () => void;
}

/** "Restore from a backup" on the Setup page: a place, a backup, the words, then Restoring. */
export function SetupRestore({ pollMs, onSignIn, onCancel }: SetupRestoreProps) {
  const [step, setStep] = useState<Where>({ phase: 'loading' });
  const tuning: RestoreTuning = { pollMs, onSignIn };

  useEffect(() => {
    let live = true;
    apiGet('/api/setup/restore', setupRestoreResponseSchema).then(
      (answer) => {
        if (!live) return;
        if (!answer.available) {
          setStep({ phase: 'unavailable' });
          return;
        }
        const usb = answer.drives.filter((drive) => drive.kind === 'usb');
        setStep({
          phase: 'place',
          drives: usb,
          choice: usb[0] === undefined ? undefined : `usb:${usb[0].root}`,
          typed: '',
          problem: null,
          checking: false,
        });
      },
      (error: unknown) => {
        if (!live) return;
        const closed = error instanceof ApiError && error.code === 'restore_unavailable';
        setStep({ phase: closed ? 'unavailable' : 'failed' });
      },
    );
    return () => {
      live = false;
    };
  }, []);

  if (step.phase === 'loading') return <p role="status">Looking for backups…</p>;
  if (step.phase === 'unavailable' || step.phase === 'failed') {
    return (
      <div className={styles.step}>
        <h2 className={styles.title}>Restore from a backup</h2>
        {step.phase === 'unavailable' ? (
          <p>{NEEDS_INSTALL}</p>
        ) : (
          <Alert tone="error">{RESTORE_WORDS.network}</Alert>
        )}
        <Button onClick={onCancel}>Back</Button>
      </div>
    );
  }

  if (step.phase === 'unlock') {
    return (
      <UnlockStep
        route="/api/setup/restore"
        place={step.place}
        entry={step.entry}
        confirmOnly={false}
        tuning={tuning}
        onBack={() => {
          setStep({
            phase: 'pick',
            place: step.place,
            backups: step.backups,
            pick: step.entry.fileName,
          });
        }}
      />
    );
  }

  if (step.phase === 'pick') {
    const usable = step.backups.filter((entry) => !entry.damaged);
    const chosen = usable.find((entry) => entry.fileName === step.pick);
    return (
      <WizardFrame
        title="Which backup?"
        primary={{ label: 'Next' }}
        headingLevel={2}
        onSubmit={() => {
          if (chosen !== undefined)
            setStep({ phase: 'unlock', place: step.place, backups: step.backups, entry: chosen });
        }}
      >
        <div className={styles.body}>
          {usable.length === 0 ? (
            <Alert tone="error">
              <p>There are no backups Rampart can open in that place.</p>
            </Alert>
          ) : (
            <ChoiceList
              legend="Which backup?"
              legendHidden
              value={step.pick}
              onChange={(value) => {
                setStep({ ...step, pick: value });
              }}
              choices={usable.map((entry) => ({
                value: entry.fileName,
                label: backupLabel(entry),
                description: `${entry.kind === null ? '' : `${KIND_WORDS[entry.kind]}. `}${formatBytes(entry.bytes)}`,
              }))}
            />
          )}
          <Button onClick={onCancel}>Cancel</Button>
        </div>
      </WizardFrame>
    );
  }

  const placeStep = step;
  const choices = [
    ...placeStep.drives.map((drive) => ({
      value: `usb:${drive.root}`,
      label: `${drive.label === '' ? 'USB drive' : drive.label} (${drive.root.slice(0, 2)})`,
      description: `Backups in ${drive.root}${USB_FOLDER}.`,
    })),
    {
      value: TYPED_CHOICE,
      label: 'A folder on another computer, or another place',
      // Before the first admin, only a drive in this computer or plugged into it is read.
      description: 'Type it like D:\\Rampart backups.',
    },
  ];

  async function look() {
    const place =
      placeStep.choice === undefined
        ? ''
        : placeStep.choice.startsWith('usb:')
          ? `${placeStep.choice.slice(4)}${USB_FOLDER}`
          : placeStep.typed.trim();
    if (place === '') {
      setStep({ ...placeStep, problem: 'Choose where your backups are.' });
      return;
    }
    setStep({ ...placeStep, problem: null, checking: true });
    try {
      const answer = await apiGet(
        `/api/setup/restore?place=${encodeURIComponent(place)}`,
        setupRestoreResponseSchema,
      );
      setStep({
        phase: 'pick',
        place,
        backups: answer.backups,
        pick: answer.backups.find((b) => !b.damaged)?.fileName,
      });
    } catch (error) {
      // A refused place (`restore_unavailable`) keeps this step, with the api's sentence saying
      // why, so another place can be chosen.
      setStep({
        ...placeStep,
        checking: false,
        problem:
          error instanceof ApiError && error.code === 'backup_not_found'
            ? RESTORE_WORDS.noPlace
            : restoreProblem(error),
      });
    }
  }

  return (
    <WizardFrame
      title="Where are your backups?"
      primary={{ label: 'Next', disabled: placeStep.checking }}
      headingLevel={2}
      onSubmit={() => void look()}
    >
      <div className={styles.body}>
        <ChoiceList
          legend="Where are your backups?"
          legendHidden
          value={placeStep.choice}
          onChange={(value) => {
            setStep({ ...placeStep, choice: value, problem: null });
          }}
          choices={choices}
        />
        {placeStep.choice === TYPED_CHOICE ? (
          <TextField
            label="The folder"
            autoComplete="off"
            value={placeStep.typed}
            onChange={(event) => {
              setStep({ ...placeStep, typed: event.target.value });
            }}
          />
        ) : null}
        {placeStep.problem === null ? null : <Alert tone="error">{placeStep.problem}</Alert>}
        <Button disabled={placeStep.checking} onClick={onCancel}>
          Back
        </Button>
      </div>
    </WizardFrame>
  );
}
