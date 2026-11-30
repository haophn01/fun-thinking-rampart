import { trustResponseSchema, type TrustResponse } from '@rampart/api/contract';
import { TRUST_ROOT_URL, TRUST_WINDOWS_URL } from '@rampart/api/contract';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { apiGet } from '../../api/client';
import {
  Alert,
  Button,
  ChoiceList,
  ITDetails,
  StepsList,
  WizardFrame,
  type Choice,
  type WizardPrimary,
  type WizardProgress,
} from '../../look';
import { usePageTitle } from '../usePageTitle';
import {
  COMPUTER_DOWNLOADS,
  COMPUTER_KINDS,
  COMPUTER_LABELS,
  THIS_ONLY_NOTE,
  trustSteps,
  type ComputerKind,
} from './trust-steps';
import styles from './wizard.module.css';

export const TRUST_TITLE = 'Which other computers will use Rampart?';
const LOAD_FAILED = "Couldn't load the steps for other computers.";
const NOT_READY =
  "Rampart isn't ready to add other computers yet. Wait a minute, then check again.";
const NOT_INSTALLED = 'Rampart only works on this computer, so there is nothing to set up.';

const CHOICES: readonly Choice<ComputerKind>[] = COMPUTER_KINDS.map((kind) => ({
  value: kind,
  label: COMPUTER_LABELS[kind],
}));

type Load = { phase: 'loading' } | { phase: 'failed' } | { phase: 'ready'; trust: TrustResponse };

export interface TrustStepProps {
  /** Present inside the wizard; left out on `/trust`, which has no counter or scale. */
  progress?: WizardProgress | undefined;
  primary: WizardPrimary;
  onSubmit: () => void;
  /** A message from the screen's own save, shown above the choices. */
  notice?: ReactNode;
}

function Kind({
  kind,
  trust,
}: {
  kind: ComputerKind;
  trust: Extract<TrustResponse, { available: true }>;
}) {
  const label = COMPUTER_LABELS[kind];
  const download = COMPUTER_DOWNLOADS[kind];
  if (download === null) return <p className={styles.note}>{THIS_ONLY_NOTE}</p>;
  const steps = trustSteps(kind, trust);
  return (
    <div className={styles.kind}>
      <a
        className={styles.download}
        href={download === 'windows' ? TRUST_WINDOWS_URL : TRUST_ROOT_URL}
        download={download === 'windows' ? trust.windowsFile : trust.otherFile}
      >
        Download for {label}
      </a>
      <p className={styles.note}>
        Its address: <span className={styles.address}>{trust.address}</span>
      </p>
      <StepsList label={`Steps for ${label}`} steps={steps} />
    </div>
  );
}

/**
 * The step that gets other computers to trust Rampart: pick the kind of computer, then its
 * download and its written steps. The technical facts sit under "Details for your IT helper".
 * One component for the wizard's last step and for `/trust`.
 */
export function TrustStep({ progress, primary, onSubmit, notice }: TrustStepProps) {
  const [load, setLoad] = useState<Load>({ phase: 'loading' });
  const [kind, setKind] = useState<ComputerKind | undefined>(undefined);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const read = useCallback(async () => {
    try {
      const trust = await apiGet('/api/ops/trust', trustResponseSchema);
      if (mounted.current) setLoad({ phase: 'ready', trust });
    } catch {
      if (mounted.current) setLoad({ phase: 'failed' });
    }
  }, []);

  useEffect(() => {
    // The first read starts as the page opens: the loading state is already set.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void read();
  }, [read]);

  function again() {
    setLoad({ phase: 'loading' });
    void read();
  }

  let body: ReactNode;
  if (load.phase === 'loading') {
    body = <p role="status">Loading…</p>;
  } else if (load.phase === 'failed') {
    body = (
      <Alert tone="error">
        <p>{LOAD_FAILED}</p>
        <Button className={styles.inline} onClick={again}>
          Retry
        </Button>
      </Alert>
    );
  } else if (!load.trust.available) {
    body =
      load.trust.reason === 'not_installed' ? (
        <p className={styles.note}>{NOT_INSTALLED}</p>
      ) : (
        <>
          <p className={styles.note}>{NOT_READY}</p>
          <Button className={styles.inline} onClick={again}>
            Check again
          </Button>
        </>
      );
  } else {
    const trust = load.trust;
    body = (
      <>
        <ChoiceList
          legend={TRUST_TITLE}
          legendHidden
          choices={CHOICES}
          value={kind}
          onChange={setKind}
        />
        {kind === undefined ? null : <Kind kind={kind} trust={trust} />}
        <ITDetails>
          <div className={styles.details}>
            <p>Address: {trust.address}</p>
            <p>Names: {trust.names.join(', ')}</p>
            <p>
              Root SHA-256: <span>{trust.rootSha256}</span>
            </p>
          </div>
        </ITDetails>
      </>
    );
  }

  return (
    <WizardFrame progress={progress} title={TRUST_TITLE} primary={primary} onSubmit={onSubmit}>
      {notice}
      {body}
    </WizardFrame>
  );
}

/** `/trust`: the same step as the wizard's last, for adding a computer later. */
export function TrustPage() {
  usePageTitle('Add another computer');
  const navigate = useNavigate();
  return (
    <div className={styles.page}>
      <TrustStep
        primary={{ label: 'Done' }}
        onSubmit={() => {
          void navigate('/status');
        }}
      />
    </div>
  );
}
