import {
  backupPlaceResponseSchema,
  backupPlacesResponseSchema,
  backupPlaceUnusableDetailsSchema,
  type BackupDrive,
  type BackupPlace,
  type BackupPlaceKind,
  type BackupPlaceRefusal,
} from '@rampart/api/contract';
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ApiError, apiGet, apiSend } from '../../api/client';
import {
  Alert,
  Button,
  ChoiceList,
  TextField,
  WizardFrame,
  type Choice,
  type WizardProgress,
} from '../../look';
import styles from './backups.module.css';

export const PLACE_TITLE = 'Where should Rampart save backups?';

/** The folder Rampart makes on a USB drive it is given. */
export const USB_FOLDER = 'Rampart backups';

const SAVE_FAILED = "Couldn't save. Try again.";
const NO_USB = 'No USB drive found. Plug one in, then press Look again.';
const LOOK_FAILED = "Couldn't look for USB drives. Plug one in, then press Look again.";
const CHOOSE_ONE = 'Choose where backups go.';
const TYPE_FOLDER = 'Type the folder.';

/** Why a place can't be used, in words that say what to do next. */
export const REFUSAL_WORDS: Record<BackupPlaceRefusal, string> = {
  invalid:
    "Rampart can't use that as a folder. Type it like D:\\Rampart backups, or \\\\OFFICE-PC\\Backups for a folder on another computer.",
  too_long: "Rampart can't use a folder name that long. Use one of 200 letters or fewer.",
  inside_rampart:
    "Rampart can't keep backups inside its own folder. Choose a USB drive or another computer.",
  same_disk:
    "Rampart can't keep backups on the same drive as its own data: one broken drive would lose both. Choose a USB drive or another computer.",
  not_found:
    "Rampart can't find that place. Check that the drive is plugged in or the other computer is on, and that the folder's name is right.",
  not_writable:
    "Rampart can't save files in that place. If it is on another computer, that computer must let this one save there without a password.",
};

/** Bytes as the shop's PC shows them: KB, MB, GB or TB, from 1024. */
export function formatBytes(bytes: number): string {
  const units = ['bytes', 'KB', 'MB', 'GB', 'TB'] as const;
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const shown = unit === 0 || value >= 10 ? Math.round(value) : Math.round(value * 10) / 10;
  return `${String(shown)} ${units[unit] ?? 'bytes'}`;
}

/** `E:\` as the shop knows it: `E:`. */
function letterOf(drive: BackupDrive): string {
  return drive.root.slice(0, 2);
}

/** A USB drive's choice: its letter and name, where backups go on it, and its free space. */
function usbChoice(drive: BackupDrive, recommended: boolean): Choice {
  const name = drive.label.trim() === '' ? '' : ` (${drive.label.trim()})`;
  const free = drive.freeBytes === null ? '' : ` ${formatBytes(drive.freeBytes)} free.`;
  return {
    value: `usb:${drive.root}`,
    label: `USB drive ${letterOf(drive)}${name}`,
    description: `Backups go in ${drive.root}${USB_FOLDER}.${free}`,
    recommended,
  };
}

const TYPED_CHOICES: readonly Choice[] = [
  {
    value: 'network',
    label: 'A folder on another computer',
    description:
      'Like \\\\OFFICE-PC\\Backups. This computer must be able to save there without a password.',
  },
  {
    value: 'folder',
    label: 'Another place',
    description: 'A folder on another drive, like D:\\Rampart backups.',
  },
];

const FIELD_LABELS: Record<Exclude<BackupPlaceKind, 'usb'>, string> = {
  network: 'The folder on the other computer',
  folder: 'The folder',
};

type Drives = { phase: 'loading' } | { phase: 'failed' } | { phase: 'ready'; usb: BackupDrive[] };

/** The place a choice saves: a USB drive's own folder, or what was typed. */
function placeOf(
  choice: string,
  typed: Record<'network' | 'folder', string>,
): { kind: BackupPlaceKind; path: string } {
  if (choice.startsWith('usb:')) return { kind: 'usb', path: `${choice.slice(4)}${USB_FOLDER}` };
  const kind = choice === 'network' ? 'network' : 'folder';
  return { kind, path: typed[kind].trim() };
}

/** A refusal's words, or null when the error isn't a refusal of the place. */
function refusalOf(error: unknown): string | null {
  if (!(error instanceof ApiError) || error.code !== 'backup_place_unusable') return null;
  const details = backupPlaceUnusableDetailsSchema.safeParse(error.details);
  return details.success ? REFUSAL_WORDS[details.data.reason] : REFUSAL_WORDS.invalid;
}

export interface PlaceChooserProps {
  /** Present inside the wizard: "STEP 4 OF 6" and its scale. */
  progress?: WizardProgress | undefined;
  /** 1 in the wizard; 2 on the Backups page, under its own heading. */
  headingLevel?: 1 | 2 | undefined;
  /** The one primary button: Next in the wizard, Save on the Backups page. */
  primaryLabel: string;
  /** Called with the place once it is saved; a throw shows "Couldn't save". */
  onSaved: (place: BackupPlace) => void | Promise<void>;
  /** Shown under the choices, such as a Cancel button. */
  children?: ReactNode;
}

/**
 * Where backups go: each USB drive this PC sees (the first recommended), a folder on another
 * computer, or another place, typed. Saving checks the place; a refusal says what to do.
 */
export function PlaceChooser({
  progress,
  headingLevel = 1,
  primaryLabel,
  onSaved,
  children,
}: PlaceChooserProps) {
  const [drives, setDrives] = useState<Drives>({ phase: 'loading' });
  const [choice, setChoice] = useState<string | undefined>(undefined);
  const [typed, setTyped] = useState({ network: '', folder: '' });
  const [fieldError, setFieldError] = useState<string | undefined>(undefined);
  const [problem, setProblem] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const mounted = useRef(true);
  const fieldId = useId();

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const look = useCallback(async () => {
    try {
      const found = await apiGet('/api/ops/backups/places', backupPlacesResponseSchema);
      if (!mounted.current) return;
      const usb = found.drives.filter((drive) => drive.kind === 'usb');
      setDrives({ phase: 'ready', usb });
      // The first USB drive is the recommended choice, unless one is already made.
      const firstUsb = usb[0];
      if (firstUsb !== undefined) setChoice((now) => now ?? `usb:${firstUsb.root}`);
    } catch {
      if (mounted.current) setDrives({ phase: 'failed' });
    }
  }, []);

  useEffect(() => {
    // The first look starts as the screen opens: the loading state is already set.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void look();
  }, [look]);

  function lookAgain() {
    setDrives({ phase: 'loading' });
    void look();
  }

  function choose(value: string) {
    setChoice(value);
    setFieldError(undefined);
    setProblem(null);
  }

  async function save() {
    setProblem(null);
    setFieldError(undefined);
    if (choice === undefined) {
      setProblem(CHOOSE_ONE);
      return;
    }
    const place = placeOf(choice, typed);
    if (place.path === '') {
      setFieldError(TYPE_FOLDER);
      return;
    }
    setPending(true);
    try {
      const saved = await apiSend(
        'PUT',
        '/api/ops/backups/place',
        place,
        backupPlaceResponseSchema,
      );
      await onSaved(saved.place);
    } catch (caught) {
      if (mounted.current) setProblem(refusalOf(caught) ?? SAVE_FAILED);
    } finally {
      if (mounted.current) setPending(false);
    }
  }

  const usb = drives.phase === 'ready' ? drives.usb : [];
  const choices: Choice[] = [...usb.map((drive, i) => usbChoice(drive, i === 0)), ...TYPED_CHOICES];
  const typedKind = choice === 'network' || choice === 'folder' ? choice : null;

  return (
    <WizardFrame
      progress={progress}
      title={PLACE_TITLE}
      headingLevel={headingLevel}
      primary={{ label: primaryLabel, disabled: pending || drives.phase === 'loading' }}
      onSubmit={() => void save()}
    >
      {problem === null ? null : <Alert tone="error">{problem}</Alert>}
      {drives.phase === 'loading' ? (
        <p role="status">Looking for USB drives…</p>
      ) : (
        <>
          {usb.length > 0 ? null : (
            <div className={styles.lookAgain}>
              <p>{drives.phase === 'failed' ? LOOK_FAILED : NO_USB}</p>
              <Button onClick={lookAgain}>Look again</Button>
            </div>
          )}
          <ChoiceList
            legend={PLACE_TITLE}
            legendHidden
            choices={choices}
            value={choice}
            onChange={choose}
            disabled={pending}
          />
          {typedKind === null ? null : (
            <TextField
              key={typedKind}
              id={`${fieldId}-${typedKind}`}
              label={FIELD_LABELS[typedKind]}
              autoComplete="off"
              spellCheck={false}
              value={typed[typedKind]}
              error={fieldError}
              onChange={(event) => {
                const value = event.target.value;
                setTyped((now) => ({ ...now, [typedKind]: value }));
              }}
            />
          )}
        </>
      )}
      {children}
    </WizardFrame>
  );
}
