import { statusResponseSchema, type StatusResponse } from '@rampart/api/contract';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { apiGet } from '../../api/client';
import { Alert, AnswerBlock, Button, GaugeGrid, GaugeTile, ITDetails, StepsList } from '../../look';
import { usePageTitle } from '../usePageTitle';
import { CHECK_AGAIN_LABEL, SHOW_ME_HOW } from './show-me-how';
import styles from './status.module.css';

const LOAD_FAILED = "Couldn't load the status page.";
const RECHECK_FAILED = "Couldn't check just now. Try again in a minute.";

type Load = { phase: 'loading' } | { phase: 'failed' } | { phase: 'ready'; status: StatusResponse };

/** "Make this network private" becomes "How to make this network private". */
function howTo(title: string): string {
  return `How to ${title.charAt(0).toLowerCase()}${title.slice(1)}`;
}

function Details({ status }: { status: StatusResponse }) {
  return (
    <ITDetails>
      <div className={styles.details}>
        {status.details.map((line, i) => (
          <p key={i}>{line}</p>
        ))}
        {status.checks
          .filter((check) => check.details.length > 0)
          .map((check) => (
            <div key={check.id} className={styles.detailGroup}>
              <p className={styles.detailTitle}>{check.line}</p>
              {check.details.map((line, i) => (
                <p key={i}>{line}</p>
              ))}
            </div>
          ))}
      </div>
    </ITDetails>
  );
}

/**
 * The status page: one answer on top (all OK, or the one thing to do), then every check as a GO,
 * NO GO or — tile, then "Details for your IT helper". "Show me how" opens the steps; "I did it.
 * Check again" asks the api for a fresh run.
 */
export function StatusPage() {
  usePageTitle('Status');
  const navigate = useNavigate();
  const [load, setLoad] = useState<Load>({ phase: 'loading' });
  const [checking, setChecking] = useState(false);
  const [recheckFailed, setRecheckFailed] = useState(false);
  // The check whose steps are showing; an answer for any other check closes them.
  const [showing, setShowing] = useState<string | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const read = useCallback(async (fresh: boolean) => {
    const path = fresh ? '/api/ops/status?fresh=true' : '/api/ops/status';
    try {
      const status = await apiGet(path, statusResponseSchema);
      if (!mounted.current) return;
      setLoad({ phase: 'ready', status });
      setRecheckFailed(false);
    } catch {
      if (!mounted.current) return;
      // A failed recheck keeps the answer on screen; only a first load has nothing to keep.
      if (fresh) setRecheckFailed(true);
      else setLoad({ phase: 'failed' });
    }
  }, []);

  useEffect(() => {
    // The first read starts as the page opens: the loading state is already set.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void read(false);
  }, [read]);

  async function recheck() {
    setChecking(true);
    setRecheckFailed(false);
    await read(true);
    if (mounted.current) setChecking(false);
  }

  if (load.phase !== 'ready') {
    return (
      <section className={styles.page}>
        <h1>Status</h1>
        {load.phase === 'loading' ? (
          <p role="status">Loading…</p>
        ) : (
          <Alert tone="error">
            <p>{LOAD_FAILED}</p>
            <Button
              className={styles.retry}
              onClick={() => {
                setLoad({ phase: 'loading' });
                void read(false);
              }}
            >
              Retry
            </Button>
          </Alert>
        )}
      </section>
    );
  }

  const { status } = load;
  const { answer } = status;
  const action = answer.kind === 'todo' ? answer.action : null;
  const stepsShown = answer.kind === 'todo' && showing === answer.check;

  return (
    <section className={styles.page}>
      <h1>Status</h1>
      {answer.kind === 'ok' ? (
        <AnswerBlock
          kind="ok"
          title="Rampart is running"
          text={
            status.checks.some((check) => check.state === 'na')
              ? 'Nothing needs your attention. A check below couldn’t run; its reason is in that tile.'
              : 'Nothing needs your attention.'
          }
        />
      ) : (
        <AnswerBlock
          kind="todo"
          title={answer.title}
          text={answer.text}
          action={
            action?.kind === 'link'
              ? // stand-in for U3: a link action's one button opens its page; no new design.
                { label: action.label, onClick: () => void navigate(action.to) }
              : {
                  label: stepsShown ? CHECK_AGAIN_LABEL : answer.action.label,
                  disabled: checking,
                  onClick: () => {
                    if (stepsShown) void recheck();
                    else setShowing(answer.check);
                  },
                }
          }
        />
      )}
      {checking ? <p role="status">Checking…</p> : null}
      {recheckFailed ? <Alert tone="error">{RECHECK_FAILED}</Alert> : null}
      {answer.kind === 'todo' && action?.kind === 'steps' && stepsShown ? (
        <StepsList label={howTo(answer.title)} steps={SHOW_ME_HOW[action.steps]} />
      ) : null}
      <GaugeGrid label="Checks">
        {status.checks.map((check) => (
          <GaugeTile key={check.id} state={check.state} line={check.line} />
        ))}
      </GaugeGrid>
      <p className={styles.more}>
        <span>Want to use Rampart on another computer?</span>
        <Link className={styles.link} to="/trust">
          Add another computer
        </Link>
      </p>
      <Details status={status} />
    </section>
  );
}
