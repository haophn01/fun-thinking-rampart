import { useState } from 'react';
import { Button } from '../../../look';
import { ConfirmDialog } from '../../../look/ConfirmDialog';
import styles from './kit.module.css';

export interface RemoveButtonProps {
  /** What is removed, as the question names it: "Remove <name>?". */
  name: string;
  /** Called only after "Confirm remove". */
  onConfirm: () => void | Promise<void>;
}

/**
 * "Remove", then the confirm box "Remove <name>?" with "Confirm remove" and "Cancel". The box
 * stays, both buttons disabled, until `onConfirm` settles, then closes either way: the caller
 * shows its own failure.
 */
export function RemoveButton({ name, onConfirm }: RemoveButtonProps) {
  const [asking, setAsking] = useState(false);
  const [pending, setPending] = useState(false);

  return (
    <span className={styles.removeWrap}>
      <Button
        onClick={() => {
          setAsking(true);
        }}
      >
        Remove
      </Button>
      <ConfirmDialog
        open={asking}
        title={`Remove ${name}?`}
        confirmLabel="Confirm remove"
        pending={pending}
        onConfirm={() => {
          setPending(true);
          void Promise.resolve()
            .then(onConfirm)
            .catch(() => undefined)
            .finally(() => {
              setPending(false);
              setAsking(false);
            });
        }}
        onCancel={() => {
          setAsking(false);
        }}
      />
    </span>
  );
}
