import { wizardResponseSchema, type WizardResponse } from '@rampart/api/contract';
import { apiGet } from '../../api/client';
import type { WizardProgress } from '../../look';
import { RecoverySheetFlow } from '../backups/RecoverySheet';

export interface RecoverySheetStepProps {
  progress: WizardProgress;
  /** Called with the wizard's new state once the sheet is confirmed (its route marks the step). */
  onSaved: (wizard: WizardResponse) => void;
}

/**
 * The wizard's "Your Recovery Sheet" step: a new sheet each time it opens, printed, then two of
 * its words typed back.
 */
export function RecoverySheetStep({ progress, onSaved }: RecoverySheetStepProps) {
  return (
    <RecoverySheetFlow
      progress={progress}
      confirmLabel="Next"
      onConfirmed={async () => {
        // The sheet's answer doesn't carry the wizard: ask for its new state.
        onSaved(await apiGet('/api/ops/wizard', wizardResponseSchema));
      }}
    />
  );
}
