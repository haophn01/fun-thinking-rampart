import { recoverySheetStateSchema, type RecoverySheetState } from '@rampart/api/contract';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { apiGet } from '../../api/client';
import { WizardFrame } from '../../look';
import { usePageTitle } from '../usePageTitle';
import { HelperCopy, RecoverySheetFlow } from './RecoverySheet';
import styles from './backups.module.css';
import { PageTitle } from '../../look/PageTitle';

export const NEW_SHEET_TITLE = 'Make a new Recovery Sheet';
const REPLACES_OLD =
  'Your old Recovery Sheet stops working once you type back two words from the new one. Then destroy every copy of the old sheet.';
const FIRST_SHEET =
  'Rampart makes a sheet with six words. Print it, then type two of its words back.';

type Phase = { phase: 'intro' } | { phase: 'flow' } | { phase: 'done'; sheet: RecoverySheetState };

/**
 * `/backups/recovery-sheet`: warns that the old sheet will stop working, then makes, prints and
 * confirms a new one. Only the new sheet's two words, typed back, replace the old one.
 */
export function RecoverySheetPage() {
  usePageTitle('New Recovery Sheet');
  const [phase, setPhase] = useState<Phase>({ phase: 'intro' });
  // Unknown until read: the warning shows unless there is surely no sheet yet.
  const [hasSheet, setHasSheet] = useState(true);
  const holder = useRef<HTMLDivElement>(null);
  const shown = useRef(phase.phase);

  useEffect(() => {
    let live = true;
    apiGet('/api/ops/recovery-sheet', recoverySheetStateSchema).then(
      (sheet) => {
        if (live) setHasSheet(sheet.state !== 'none');
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, []);

  // Each new screen takes focus at its heading.
  useEffect(() => {
    if (shown.current === phase.phase) return;
    shown.current = phase.phase;
    const heading = holder.current?.querySelector('h1');
    heading?.setAttribute('tabindex', '-1');
    heading?.focus();
  }, [phase.phase]);

  let screen;
  if (phase.phase === 'intro') {
    screen = (
      <WizardFrame
        title={NEW_SHEET_TITLE}
        primary={{ label: 'Make a new sheet' }}
        onSubmit={() => {
          setPhase({ phase: 'flow' });
        }}
      >
        <p className={styles.note}>{hasSheet ? REPLACES_OLD : FIRST_SHEET}</p>
      </WizardFrame>
    );
  } else if (phase.phase === 'flow') {
    screen = (
      <RecoverySheetFlow
        title="Your new Recovery Sheet"
        confirmLabel="Use this sheet"
        onConfirmed={(sheet) => {
          setPhase({ phase: 'done', sheet });
        }}
      />
    );
  } else {
    screen = (
      <section className={styles.page}>
        <PageTitle>Your new Recovery Sheet is ready</PageTitle>
        <p className={styles.note}>
          The old sheet no longer opens your backups. Destroy every copy of it, and keep the new one
          where you keep important papers.
        </p>
        <HelperCopy
          helperCopyAt={phase.sheet.helperCopyAt}
          onRecorded={(sheet) => {
            setPhase({ phase: 'done', sheet });
          }}
        />
        <Link className={styles.link} to="/backups">
          Back to Backups
        </Link>
      </section>
    );
  }
  return <div ref={holder}>{screen}</div>;
}
