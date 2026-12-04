import {
  wizardIncompleteDetailsSchema,
  wizardResponseSchema,
  type WizardResponse,
  type WizardStep,
} from '@rampart/api/contract';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ComponentType,
  type ReactNode,
} from 'react';
import { useNavigate } from 'react-router';
import { ApiError, apiGet, apiSend } from '../../api/client';
import { useSession } from '../../auth/session';
import { Alert, Button } from '../../look';
import { usePageTitle } from '../usePageTitle';
import { BackupPlaceStep } from './BackupPlaceStep';
import { HelperStep } from './HelperStep';
import { RecoverySheetStep } from './RecoverySheetStep';
import { TrustStep } from './TrustStep';

const CHECK_FAILED = "Couldn't check whether Rampart still needs setting up.";
const FINISH_FAILED = "Couldn't finish. Try again.";
const ONE_MORE = 'One more step comes first.';

/**
 * The steps that have a screen here, found by id in the api's answer. The first two are done by
 * signing in and two-step setup.
 */
const SCREENS: readonly WizardStep[] = ['helper', 'backup-place', 'recovery-sheet', 'trust'];

export interface WizardGateProps {
  children: ReactNode;
  /** The frame the pre-sign-in pages sit in (brand strip, Get help); `wide` is for the wizard. */
  frame: ComponentType<{ children: ReactNode; wide?: boolean }>;
}

/**
 * The step to show: the first one not done that has a screen. With every screen done but the
 * wizard unfinished, the last screen stays up so its button can finish it.
 */
export function currentStep(wizard: WizardResponse): {
  id: WizardStep;
  number: number;
  of: number;
} {
  const screens = wizard.steps.filter((step) => SCREENS.includes(step.id));
  const first = screens.find((step) => !step.done) ?? screens[screens.length - 1];
  const id = first?.id ?? 'trust';
  const position = wizard.steps.findIndex((step) => step.id === id);
  return { id, number: position === -1 ? 1 : position + 1, of: Math.max(wizard.steps.length, 1) };
}

function Wizard({
  wizard,
  onChange,
  frame: Frame,
}: {
  wizard: WizardResponse;
  onChange: (wizard: WizardResponse) => void;
  frame: WizardGateProps['frame'];
}) {
  usePageTitle('Finish setting up');
  const navigate = useNavigate();
  const step = currentStep(wizard);
  const [notice, setNotice] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [finishing, setFinishing] = useState(false);
  const holder = useRef<HTMLDivElement>(null);
  const shown = useRef(step.id);

  // A new step takes focus, so a keyboard or screen reader user starts at its question.
  useEffect(() => {
    if (shown.current === step.id) return;
    shown.current = step.id;
    const heading = holder.current?.querySelector('h1');
    heading?.setAttribute('tabindex', '-1');
    heading?.focus();
  }, [step.id]);

  function saved(next: WizardResponse) {
    setNotice(null);
    setFailure(null);
    onChange(next);
  }

  async function finish() {
    setFailure(null);
    setFinishing(true);
    try {
      const trust = wizard.steps.find((entry) => entry.id === 'trust');
      if (trust !== undefined && !trust.done) {
        await apiSend('POST', '/api/ops/wizard/steps/trust', undefined, wizardResponseSchema);
      }
      const done = await apiSend('POST', '/api/ops/wizard/finish', undefined, wizardResponseSchema);
      onChange(done);
      void navigate('/status');
    } catch (caught) {
      const incomplete =
        caught instanceof ApiError && caught.code === 'wizard_incomplete'
          ? wizardIncompleteDetailsSchema.safeParse(caught.details)
          : null;
      if (incomplete?.success) {
        // Something earlier isn't done: go back to it.
        try {
          onChange(await apiGet('/api/ops/wizard', wizardResponseSchema));
          setNotice(ONE_MORE);
        } catch {
          setFailure(FINISH_FAILED);
        }
      } else {
        setFailure(FINISH_FAILED);
      }
    } finally {
      setFinishing(false);
    }
  }

  const progress = { step: step.number, of: step.of };
  return (
    <Frame wide>
      <div ref={holder}>
        {step.id === 'helper' ? (
          <HelperStep key="helper" progress={progress} onSaved={saved} />
        ) : step.id === 'backup-place' ? (
          <BackupPlaceStep key="backup-place" progress={progress} onSaved={saved} />
        ) : step.id === 'recovery-sheet' ? (
          <RecoverySheetStep key="recovery-sheet" progress={progress} onSaved={saved} />
        ) : (
          <TrustStep
            key="trust"
            progress={progress}
            primary={{ label: 'Finish', tone: 'finish', disabled: finishing }}
            onSubmit={() => void finish()}
            notice={
              <>
                {notice === null ? null : <Alert tone="info">{notice}</Alert>}
                {failure === null ? null : <Alert tone="error">{failure}</Alert>}
              </>
            }
          />
        )}
      </div>
    </Frame>
  );
}

/**
 * For an admin, asks whether the first-run wizard is still required. If it is, it replaces the
 * app (after sign-in and two-step) at the first step not done. Anyone else, and an admin whose
 * wizard isn't required, gets the app. A failed check shows plain words with Retry.
 */
export function WizardGate({ children, frame: Frame }: WizardGateProps) {
  const { user } = useSession();
  // Installed Rampart is reached only through its own https address, so a page on plain http is a
  // local run that has no wizard and needs no question asked.
  const applies = user?.role === 'admin' && window.location.protocol === 'https:';
  const [wizard, setWizard] = useState<WizardResponse | null | 'failed'>(null);

  const read = useCallback(async () => {
    try {
      setWizard(await apiGet('/api/ops/wizard', wizardResponseSchema));
    } catch {
      setWizard('failed');
    }
  }, []);

  useEffect(() => {
    // The first read starts as the page opens: the loading state is already set.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (applies) void read();
  }, [applies, read]);

  if (!applies) return children;
  if (wizard === null) {
    return (
      <Frame>
        <p role="status">Loading…</p>
      </Frame>
    );
  }
  if (wizard === 'failed') {
    return (
      <Frame>
        <Alert tone="error">
          <p>{CHECK_FAILED}</p>
          <Button
            onClick={() => {
              setWizard(null);
              void read();
            }}
          >
            Retry
          </Button>
        </Alert>
      </Frame>
    );
  }
  if (!wizard.required) return children;
  return <Wizard wizard={wizard} onChange={setWizard} frame={Frame} />;
}
