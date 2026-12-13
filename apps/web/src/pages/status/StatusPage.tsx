import {
  FILE_CHECK_URL,
  fileCheckStateSchema,
  statusResponseSchema,
  updateCheckResponseSchema,
  updateDismissResponseSchema,
  type FileCheckLastPass,
  type FileCheckState,
  type RestoreNotice,
  type StatusResponse,
  type UpdateCheckResponse,
} from '@rampart/api/contract';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { apiGet, apiSend, peekGet } from '../../api/client';
import { useSession } from '../../auth/session';
import { Alert, AnswerBlock, Button, GaugeGrid, GaugeTile, ITDetails, StepsList } from '../../look';
import { Placeholder } from '../../look/Placeholder';
import { usePageTitle } from '../usePageTitle';
import { CHECK_AGAIN_LABEL, DISMISS_LABEL, SHOW_ME_HOW } from './show-me-how';
import styles from './status.module.css';
import { PageTitle } from '../../look/PageTitle';

const LOAD_FAILED = "Couldn't load the status page.";
const RECHECK_FAILED = "Couldn't check just now. Try again in a minute.";

const UPDATE_FAILED = "Couldn't check for updates just now. Try again in a minute.";
const DISMISS_FAILED = "Couldn't do that just now. Try again in a minute.";

/** What Check for updates found, in plain words. */
const UPDATE_WORDS: Record<UpdateCheckResponse['state'], string> = {
  'up-to-date': 'Rampart is up to date.',
  available: 'A newer Rampart is ready.',
  offline:
    "Couldn't reach the place that shares updates. Check this computer's internet and try again.",
  unavailable: "Rampart can't check for updates yet. Ask the person who helps you.",
};

/** How often the page asks whether "Check all files now" has finished. */
const FILE_CHECK_POLL_MS = 1_000;
const FILE_CHECK_START_FAILED = "Couldn't start the check just now. Try again in a minute.";
const FILE_CHECK_LOST =
  "Couldn't tell whether the check finished. Open this page again in a minute to see.";
const FILE_CHECK_STOPPED = 'The check stopped before it finished. Try again.';

/** "1 stored file", "2 stored files". */
function storedFiles(count: number): string {
  return `${String(count)} stored file${count === 1 ? '' : 's'}`;
}

/** What a finished pass found, in plain words: only the counts that aren't 0. */
function passWords(pass: FileCheckLastPass): string {
  if (pass.checked === 0) return 'There were no stored files to check.';
  const parts = (
    [
      [pass.clean, 'clean'],
      [pass.threats, 'with a threat'],
      [pass.notChecked, 'not checked because no antivirus answered'],
      [pass.missing, 'missing'],
    ] as const
  )
    .filter(([count]) => count > 0)
    .map(([count, words]) => `${String(count)} ${words}`);
  return parts.length === 0
    ? `Checked ${storedFiles(pass.checked)}.`
    : `Checked ${storedFiles(pass.checked)}: ${parts.join(', ')}.`;
}

type FileCheckView =
  | { phase: 'idle' }
  | { phase: 'checking' }
  | { phase: 'done'; pass: FileCheckLastPass }
  | { phase: 'failed'; words: string };

/**
 * "Check all files now" (admins): posts once, shows Checking… while the pass runs (asking every
 * second), then the pass's counts. A pass that ends with no new last pass was stopped (the app
 * closed). `onDone` re-reads the tiles, so the stored-files tile shows the new pass.
 */
function FileCheck({ onDone }: { onDone: () => void }) {
  const [view, setView] = useState<FileCheckView>({ phase: 'idle' });
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (timer.current !== null) clearTimeout(timer.current);
    };
  }, []);

  /** The pass is over: `before` is when the last pass started as the press was answered. */
  function finish(state: FileCheckState, before: string | null) {
    const { lastPass } = state;
    if (lastPass === null || lastPass.startedAt === before) {
      setView({ phase: 'failed', words: FILE_CHECK_STOPPED });
    } else {
      setView({ phase: 'done', pass: lastPass });
    }
    onDone();
  }

  function ask(before: string | null) {
    timer.current = setTimeout(() => {
      timer.current = null;
      void (async () => {
        let state: FileCheckState;
        try {
          state = await apiGet(FILE_CHECK_URL, fileCheckStateSchema);
        } catch {
          if (mounted.current) setView({ phase: 'failed', words: FILE_CHECK_LOST });
          return;
        }
        if (!mounted.current) return;
        if (state.running) ask(before);
        else finish(state, before);
      })();
    }, FILE_CHECK_POLL_MS);
  }

  async function start() {
    setView({ phase: 'checking' });
    let state: FileCheckState;
    try {
      state = await apiSend('POST', FILE_CHECK_URL, undefined, fileCheckStateSchema);
    } catch {
      if (mounted.current) setView({ phase: 'failed', words: FILE_CHECK_START_FAILED });
      return;
    }
    if (!mounted.current) return;
    // Running: the last pass is the one before this press. Not running: it already finished.
    if (state.running) ask(state.lastPass?.startedAt ?? null);
    else finish(state, null);
  }

  return (
    <div className={styles.fileCheck} role="group" aria-label="Check all stored files">
      <Button disabled={view.phase === 'checking'} onClick={() => void start()}>
        Check all files now
      </Button>
      {view.phase === 'checking' ? <p role="status">Checking…</p> : null}
      {view.phase === 'failed' ? <Alert tone="error">{view.words}</Alert> : null}
      {view.phase === 'done' ? (
        <Alert tone={view.pass.threats > 0 ? 'error' : 'info'}>
          <p>{passWords(view.pass)}</p>
        </Alert>
      ) : null}
    </div>
  );
}

type Load = { phase: 'loading' } | { phase: 'failed' } | { phase: 'ready'; status: StatusResponse };

/**
 * How a cut-short restore's sentence is said: as an error when the restore task couldn't tell
 * what happened (`refused`) or couldn't put everything back (`not-put-back`); calmly otherwise.
 */
function restoreNoticeTone(outcome: RestoreNotice['outcome']): 'error' | 'info' {
  return outcome === 'refused' || outcome === 'not-put-back' ? 'error' : 'info';
}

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
  const isAdmin = useSession().user?.role === 'admin';
  // An answer still in the read cache shows at once; the load below brings it up to date.
  const [load, setLoad] = useState<Load>(() => {
    const status = peekGet('/api/ops/status', statusResponseSchema);
    return status === undefined ? { phase: 'loading' } : { phase: 'ready', status };
  });
  const [checking, setChecking] = useState(false);
  const [recheckFailed, setRecheckFailed] = useState(false);
  // The check whose steps are showing; an answer for any other check closes them.
  const [showing, setShowing] = useState<string | null>(null);
  const [update, setUpdate] = useState<UpdateCheckResponse | 'failed' | null>(null);
  const [updateChecking, setUpdateChecking] = useState(false);
  const [dismissFailed, setDismissFailed] = useState(false);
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

  async function checkForUpdates() {
    setUpdateChecking(true);
    try {
      const found = await apiSend(
        'POST',
        '/api/ops/updates/check',
        undefined,
        updateCheckResponseSchema,
      );
      if (mounted.current) setUpdate(found);
      // The Updates tile reads what this check stored.
      await read(true);
    } catch {
      if (mounted.current) setUpdate('failed');
    }
    if (mounted.current) setUpdateChecking(false);
  }

  async function dismissUpdateProblem() {
    setDismissFailed(false);
    try {
      await apiSend('POST', '/api/ops/updates/dismiss', undefined, updateDismissResponseSchema);
    } catch {
      if (mounted.current) setDismissFailed(true);
      return;
    }
    await read(true);
  }

  if (load.phase !== 'ready') {
    return (
      <section className={styles.page}>
        <PageTitle>Status</PageTitle>
        {load.phase === 'loading' ? (
          <Placeholder label="Loading…" />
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
      <PageTitle>Status</PageTitle>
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
              ? // The block allows one button, so a link action is that button, not an anchor.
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
      {answer.kind === 'todo' &&
      action?.kind === 'steps' &&
      action.steps === 'update-failed' &&
      stepsShown &&
      isAdmin ? (
        <div className={styles.dismiss}>
          <Button onClick={() => void dismissUpdateProblem()}>{DISMISS_LABEL}</Button>
          {dismissFailed ? <Alert tone="error">{DISMISS_FAILED}</Alert> : null}
        </div>
      ) : null}
      {status.restoreNotice !== null ? (
        // How a restore that was cut short ended, in the restore task's words: calm, unless it
        // couldn't tell what happened or couldn't put everything back.
        <Alert tone={restoreNoticeTone(status.restoreNotice.outcome)}>
          <p>{status.restoreNotice.message}</p>
        </Alert>
      ) : null}
      <GaugeGrid label="Checks">
        {status.checks.map((check) => {
          // "Check all files now" belongs to the stored-files check, so it sits in that tile.
          const fileCheckHere = isAdmin && check.id === 'stored-files';
          return (
            <GaugeTile key={check.id} state={check.state} line={check.line}>
              {check.warning !== null || fileCheckHere ? (
                <>
                  {check.warning !== null ? (
                    // The warning under its own tile's line, in Red on the Sheet.
                    <p className={styles.warning}>{check.warning}</p>
                  ) : null}
                  {fileCheckHere ? <FileCheck onDone={() => void read(false)} /> : null}
                </>
              ) : null}
            </GaugeTile>
          );
        })}
      </GaugeGrid>
      <p className={styles.more}>
        <span>Want to use Rampart on another computer?</span>
        <Link className={styles.link} to="/trust">
          Add another computer
        </Link>
      </p>
      {isAdmin ? (
        <div className={styles.updates}>
          <Button disabled={updateChecking} onClick={() => void checkForUpdates()}>
            Check for updates
          </Button>
          {update === 'failed' ? <Alert tone="error">{UPDATE_FAILED}</Alert> : null}
          {update !== null && update !== 'failed' ? (
            <Alert tone="info">
              <p>{UPDATE_WORDS[update.state]}</p>
              {update.state === 'available' && update.latest !== null && update.url !== null ? (
                <a className={styles.link} href={update.url} rel="noreferrer">
                  Version {update.latest}
                </a>
              ) : null}
            </Alert>
          ) : null}
        </div>
      ) : null}
      <Details status={status} />
    </section>
  );
}
