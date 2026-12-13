import { useEffectEvent, useId, useLayoutEffect, useRef, type ReactNode } from 'react';
import { Button } from './Button';
import styles from './ConfirmDialog.module.css';

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  children?: ReactNode;
  confirmLabel: string;
  /** Default "Cancel". */
  cancelLabel?: string;
  /** Disables both buttons and makes Esc do nothing. */
  pending?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/** Opens the box as a modal and puts focus on Cancel. */
function show(dialog: HTMLDialogElement) {
  dialog.showModal();
  dialog.querySelector<HTMLButtonElement>('[data-cancel]')?.focus();
}

/**
 * A yes/no question on a native modal `<dialog>`, rendered in place. Open moves focus to Cancel;
 * Esc and Cancel call `onCancel`; a backdrop click does nothing. Closing gives focus back to the
 * element that had it, if that element is still in the document.
 */
export function ConfirmDialog({
  open,
  title,
  children,
  confirmLabel,
  cancelLabel = 'Cancel',
  pending = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const titleId = useId();

  useLayoutEffect(() => {
    const dialog = ref.current;
    if (dialog === null) return;
    if (open && !dialog.open) {
      const active = document.activeElement;
      opener.current = active instanceof HTMLElement && active !== document.body ? active : null;
      show(dialog);
    } else if (!open && dialog.open) {
      dialog.close();
      const back = opener.current;
      opener.current = null;
      if (back?.isConnected) back.focus();
    }
  }, [open]);

  // Esc asks first (`cancel`): the parent decides, so the box never closes itself.
  const onEscape = useEffectEvent((event: Event) => {
    event.preventDefault();
    if (!pending) onCancel();
  });
  // A browser may close it anyway (Chrome, on a second Esc). Pending → open it again; otherwise
  // that close is a Cancel.
  const onClosed = useEffectEvent((dialog: HTMLDialogElement) => {
    if (!open || dialog.open || !dialog.isConnected) return;
    if (pending) show(dialog);
    else onCancel();
  });

  useLayoutEffect(() => {
    const dialog = ref.current;
    if (dialog === null) return;
    const cancel = (event: Event) => {
      onEscape(event);
    };
    const close = () => {
      onClosed(dialog);
    };
    dialog.addEventListener('cancel', cancel);
    dialog.addEventListener('close', close);
    return () => {
      dialog.removeEventListener('cancel', cancel);
      dialog.removeEventListener('close', close);
    };
  }, []);

  return (
    <dialog ref={ref} className={styles.dialog} aria-labelledby={titleId}>
      <h2 id={titleId} className={styles.title}>
        {title}
      </h2>
      {children === undefined ? null : <div className={styles.body}>{children}</div>}
      <div className={styles.actions}>
        <Button disabled={pending} onClick={onConfirm}>
          {confirmLabel}
        </Button>
        <Button
          data-cancel
          disabled={pending}
          onClick={() => {
            onCancel();
          }}
        >
          {cancelLabel}
        </Button>
      </div>
    </dialog>
  );
}
