import { wizardResponseSchema, type WizardResponse } from '@rampart/api/contract';
import { apiGet } from '../../api/client';
import type { WizardProgress } from '../../look';
import { PlaceChooser } from '../backups/PlaceChooser';

export interface BackupPlaceStepProps {
  progress: WizardProgress;
  /** Called with the wizard's new state once the place is saved (its route marks the step). */
  onSaved: (wizard: WizardResponse) => void;
}

/** The wizard's "Where should Rampart save backups?" step. */
export function BackupPlaceStep({ progress, onSaved }: BackupPlaceStepProps) {
  return (
    <PlaceChooser
      progress={progress}
      primaryLabel="Next"
      onSaved={async () => {
        // The place's answer doesn't carry the wizard: ask for its new state.
        onSaved(await apiGet('/api/ops/wizard', wizardResponseSchema));
      }}
    />
  );
}
