import { wizardResponseSchema, type WizardResponse } from '@rampart/api/contract';
import { useState } from 'react';
import { ApiError, apiGet, apiSend } from '../../api/client';
import {
  Alert,
  ChoiceList,
  TextField,
  WizardFrame,
  type Choice,
  type WizardProgress,
} from '../../look';
import styles from './wizard.module.css';

export const HELPER_TITLE = 'Does someone help you with your computers?';
const SAVE_FAILED = "Couldn't save. Try again.";

type Who = 'someone' | 'none';
type Field = 'name' | 'phone' | 'email';
type Errors = Partial<Record<Field, string>>;

const CHOICES: readonly Choice<Who>[] = [
  {
    value: 'someone',
    label: 'Someone helps us',
    description: 'Their name and number show under Get help, so anyone here can reach them.',
    recommended: true,
  },
  {
    value: 'none',
    label: 'No one yet',
    description: 'You can add someone later.',
  },
];

const NEEDS_NAME = 'Type their name.';
const NEEDS_CONTACT = 'Add a phone number or an email address.';

/** Each field's words when the api refuses it. Its own technical wording never reaches the screen. */
const FIELD_WORDS: Record<Field, string> = {
  name: 'Use a name of 1 to 100 letters, with no odd symbols.',
  phone: 'Use a phone number with at least 3 digits, like 555 123 4567.',
  email: 'Use an email address like name@example.com.',
};

/** The field each of a 400's issues names, in plain words (the first issue per field wins). */
function fieldErrorsOf(error: unknown): Errors {
  const found: Errors = {};
  if (!(error instanceof ApiError) || error.code !== 'validation_failed') return found;
  if (!Array.isArray(error.details)) return found;
  for (const issue of error.details as unknown[]) {
    if (typeof issue !== 'object' || issue === null) continue;
    const { path, message } = issue as { path?: unknown; message?: unknown };
    const key: unknown = Array.isArray(path) ? path[0] : undefined;
    if (key !== 'name' && key !== 'phone' && key !== 'email') continue;
    // A name with no way to reach them comes back on the phone field.
    const contact = typeof message === 'string' && /phone number or an email/i.test(message);
    found[key] ??= contact ? NEEDS_CONTACT : FIELD_WORDS[key];
  }
  return found;
}

export interface HelperStepProps {
  progress: WizardProgress;
  /** Called with the wizard's new state once the step is saved. */
  onSaved: (wizard: WizardResponse) => void;
}

/** The wizard's "Who helps you?" step: a helper's contact, or "No one yet". */
export function HelperStep({ progress, onSaved }: HelperStepProps) {
  const [who, setWho] = useState<Who>('someone');
  const [draft, setDraft] = useState<Record<Field, string>>({ name: '', phone: '', email: '' });
  const [errors, setErrors] = useState<Errors>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  function change(field: Field, value: string) {
    setDraft((now) => ({ ...now, [field]: value }));
  }

  async function save() {
    setFailure(null);
    if (who === 'someone') {
      const found: Errors = {};
      if (draft.name.trim() === '') found.name = NEEDS_NAME;
      else if (draft.phone.trim() === '' && draft.email.trim() === '') found.phone = NEEDS_CONTACT;
      setErrors(found);
      if (Object.keys(found).length > 0) return;
    } else {
      setErrors({});
    }
    setPending(true);
    try {
      if (who === 'someone') {
        await apiSend('PUT', '/api/ops/helper', {
          name: draft.name,
          phone: draft.phone,
          email: draft.email,
        });
        // The helper's answer doesn't carry the wizard: ask for its new state.
        onSaved(await apiGet('/api/ops/wizard', wizardResponseSchema));
      } else {
        onSaved(
          await apiSend('POST', '/api/ops/wizard/steps/helper', undefined, wizardResponseSchema),
        );
      }
    } catch (caught) {
      const byField = fieldErrorsOf(caught);
      if (Object.keys(byField).length > 0) setErrors(byField);
      else setFailure(SAVE_FAILED);
    } finally {
      setPending(false);
    }
  }

  return (
    <WizardFrame
      progress={progress}
      title={HELPER_TITLE}
      primary={{ label: 'Next', disabled: pending }}
      onSubmit={() => void save()}
    >
      {failure === null ? null : <Alert tone="error">{failure}</Alert>}
      <ChoiceList
        legend={HELPER_TITLE}
        legendHidden
        choices={CHOICES}
        value={who}
        onChange={setWho}
        disabled={pending}
      />
      {who === 'someone' ? (
        <div className={styles.fields}>
          <TextField
            label="Their name"
            autoComplete="off"
            value={draft.name}
            error={errors.name}
            onChange={(event) => {
              change('name', event.target.value);
            }}
          />
          <TextField
            label="Their phone number"
            type="tel"
            autoComplete="off"
            value={draft.phone}
            error={errors.phone}
            onChange={(event) => {
              change('phone', event.target.value);
            }}
          />
          <TextField
            label="Their email address"
            type="email"
            autoComplete="off"
            value={draft.email}
            error={errors.email}
            onChange={(event) => {
              change('email', event.target.value);
            }}
          />
        </div>
      ) : null}
    </WizardFrame>
  );
}
