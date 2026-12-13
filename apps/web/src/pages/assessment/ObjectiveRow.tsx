import type { Objective } from '@rampart/catalog';
import type { ObjectiveStatus } from '@rampart/rules';
import { useCallback, useLayoutEffect, useState } from 'react';
import { Button, RadioGroup, TextArea, type RadioOption } from '../../look';
import { useInstantSave } from '../../look/instant';
import { SaveMark } from '../../look/SaveMark';
import styles from './assessment.module.css';

const OPTIONS: readonly RadioOption<ObjectiveStatus>[] = [
  { value: 'met', label: 'Met', status: 'met' },
  { value: 'not_met', label: 'Not Met', status: 'not_met' },
  { value: 'na', label: 'N/A', status: 'na' },
  { value: 'not_assessed', label: 'Not Assessed', status: 'not_assessed' },
];

export interface ObjectiveRowProps {
  objective: Objective;
  /** The stored status. */
  status: ObjectiveStatus;
  /** The what-if status while what-if is on; null otherwise, when a click saves at once. */
  whatIfStatus: ObjectiveStatus | null;
  /** The stored note. */
  note: string | null;
  /** True while this objective's note is being saved: the status waits for it. */
  noteSaving: boolean;
  /** Saves a status with the stored note, resolving with the stored status. */
  send: (
    objectiveId: string,
    status: ObjectiveStatus,
    note: string | null,
  ) => Promise<ObjectiveStatus>;
  /** Tells the score what the control shows; `undefined` once the row leaves. */
  onShown: (objectiveId: string, status: ObjectiveStatus | undefined) => void;
  /** A what-if click: nothing is saved. */
  onWhatIf: (status: ObjectiveStatus) => void;
  onSaveNote: (note: string | null) => void;
}

/**
 * One objective: its ID and text, the status control and a note with Save. A status click shows
 * at once and saves behind the scenes ("Saved ✓", or the change undone in plain words); in
 * what-if it saves nothing. The note waits for the server, and the status and the note never go
 * out together, since one PUT carries both.
 */
export function ObjectiveRow({
  objective,
  status,
  whatIfStatus,
  note,
  noteSaving,
  send,
  onShown,
  onWhatIf,
  onSaveNote,
}: ObjectiveRowProps) {
  const id = objective.id;
  const sendStatus = useCallback((next: ObjectiveStatus) => send(id, next, note), [send, id, note]);
  const save = useInstantSave(status, sendStatus, `Assessment · ${id}`);
  const whatIf = whatIfStatus !== null;

  // The score counts what the control shows, in the same frame as the control.
  useLayoutEffect(() => {
    onShown(id, save.value);
  }, [onShown, id, save.value]);
  useLayoutEffect(
    () => () => {
      onShown(id, undefined);
    },
    [onShown, id],
  );

  const stored = note ?? '';
  const [draft, setDraft] = useState(stored);
  const [seen, setSeen] = useState(stored);
  if (seen !== stored) {
    setSeen(stored);
    setDraft(stored);
  }
  const unchanged = draft.trim() === stored.trim();
  const statusSaving = save.state === 'saving';

  return (
    <li className={styles.objective} aria-label={id}>
      <p className={styles.objectiveHead}>
        <span className={styles.code}>{id}</span>
        <span>{objective.text}</span>
      </p>
      <div className={styles.instant}>
        <RadioGroup<ObjectiveStatus>
          legend={`Status for ${id}`}
          options={OPTIONS}
          value={whatIf ? whatIfStatus : save.value}
          onChange={(next) => {
            if (whatIf) onWhatIf(next);
            else save.change(next);
          }}
          disabled={noteSaving}
        />
        {!whatIf && <SaveMark state={save.state} problem={save.problem} />}
      </div>
      <TextArea
        label={`Note for ${id}`}
        value={draft}
        maxLength={4000}
        rows={2}
        disabled={whatIf || noteSaving}
        onChange={(event) => {
          setDraft(event.target.value);
        }}
      />
      <div>
        <Button
          disabled={whatIf || noteSaving || statusSaving || unchanged}
          onClick={() => {
            onSaveNote(draft.trim() === '' ? null : draft);
          }}
        >
          Save note
        </Button>
      </div>
    </li>
  );
}
