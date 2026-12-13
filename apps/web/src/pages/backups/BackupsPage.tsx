import {
  backupRunResponseSchema,
  backupsResponseSchema,
  recoverySheetStateSchema,
  type BackupKind,
  type BackupListEntry,
  type BackupPlaceKind,
  type BackupsResponse,
  type EngineCommand,
  type RecoverySheetState,
} from '@rampart/api/contract';
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Link, Route, Routes } from 'react-router';
import { ApiError, apiGet, apiSend, peekGet } from '../../api/client';
import { Alert, Button } from '../../look';
import { InlineMessage } from '../../look/InlineMessage';
import { useInlineMessage } from '../../look/messages';
import { Placeholder } from '../../look/Placeholder';
import { NotFound } from '../NotFound';
import { RestoreFlow, type RestoreTuning } from '../restore/RestoreFlow';
import { usePageTitle } from '../usePageTitle';
import { CheckPage } from './CheckPage';
import { PlaceChooser, formatBytes } from './PlaceChooser';
import { HelperCopy, formatDate, formatWhen } from './RecoverySheet';
import { RecoverySheetPage } from './RecoverySheetPage';
import restoreStyles from '../restore/restore.module.css';
import styles from './backups.module.css';
import { PageTitle } from '../../look/PageTitle';

const LOAD_FAILED = "Couldn't load your backups.";
const ADMINS_ONLY = 'Only an admin can see backups.';
const NOT_HERE =
  'Rampart makes backups only on the computer it is installed on. This copy makes none.';
const RUN_WORDS: Record<string, string> = {
  started: 'A backup is running now.',
  backup_busy: 'Rampart is already busy with a backup. Try again when it is done.',
  backups_not_ready: 'Choose where backups go and make a Recovery Sheet first.',
  failed: "Couldn't start a backup. Try again.",
};

/** What the engine is doing now, in words; null when it is idle. */
const RUNNING_WORDS: Record<EngineCommand, string> = {
  run: 'A backup is running now.',
  test: 'Rampart is opening a backup to check it.',
  relock: 'Rampart is switching your backups to your newest Recovery Sheet.',
  list: 'Rampart is reading the backups in this place.',
  'stage-restore': 'Rampart is getting a backup ready to put back.',
};

const PLACE_KIND_WORDS: Record<BackupPlaceKind, string> = {
  usb: 'A USB drive',
  network: 'A folder on another computer',
  folder: 'Another place',
};

const BACKUP_KIND_WORDS: Record<BackupKind, string> = {
  daily: 'Daily',
  manual: 'Made with Back up now',
  update: 'Before an update',
};

type Ready = Extract<BackupsResponse, { available: true }>;
type Load =
  | { phase: 'loading' }
  | { phase: 'failed' }
  | { phase: 'forbidden' }
  | { phase: 'ready'; backups: BackupsResponse; sheet: RecoverySheetState | null };

/** A titled part of the page: a region named by its heading. */
function Section({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section className={styles.section} aria-labelledby={id}>
      <h2 id={id} className={styles.sectionHead}>
        {title}
      </h2>
      {children}
    </section>
  );
}

/** One backup's state, in words. */
function entryState(entry: BackupListEntry): { words: string; bad: boolean } {
  if (entry.damaged) return { words: 'Damaged: it can’t be opened', bad: true };
  if (!entry.opensHere) return { words: 'From another Rampart', bad: false };
  if (!entry.sheetCurrent) {
    return { words: 'Waiting to switch to your newest Recovery Sheet', bad: false };
  }
  return { words: 'Opens with your Recovery Sheet', bad: false };
}

function BackupList({
  backups,
  onRestore,
}: {
  backups: BackupListEntry[];
  onRestore: (entry: BackupListEntry) => void;
}) {
  if (backups.length === 0) return <p className={styles.muted}>No backups in this place yet.</p>;
  return (
    <ul className={styles.list} aria-label="Backups in this place" role="list">
      {backups.map((entry) => {
        const state = entryState(entry);
        return (
          <li key={entry.fileName} className={styles.row}>
            <span className={styles.rowWhen}>
              {entry.createdAt === null ? entry.fileName : formatWhen(entry.createdAt)}
            </span>
            <span>{entry.kind === null ? '—' : BACKUP_KIND_WORDS[entry.kind]}</span>
            <span className={styles.rowSize}>{formatBytes(entry.bytes)}</span>
            <span className={styles.rowState} data-tone={state.bad ? 'bad' : undefined}>
              {state.words}
            </span>
            {entry.damaged || entry.createdAt === null ? null : (
              <Button
                className={restoreStyles.rowButton}
                aria-label={`Restore the backup from ${formatWhen(entry.createdAt)}`}
                onClick={() => {
                  onRestore(entry);
                }}
              >
                Restore
              </Button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** The last backup and the last check of one, in words. */
function LastOnes({ backups }: { backups: Ready }) {
  const { lastBackup, lastGood, lastTest } = backups;
  const lines: string[] = [];
  if (lastBackup === null && lastGood === null) {
    lines.push('No backup yet.');
  } else if (lastBackup?.outcome === 'ok') {
    lines.push(`The last backup was made ${formatWhen(lastBackup.at)}. It worked.`);
  } else {
    if (lastBackup !== null) {
      lines.push(
        `The last backup didn’t work. ${lastBackup.message ?? 'Rampart will try again within the hour.'}`,
      );
    }
    lines.push(
      lastGood === null
        ? 'There is no good backup yet.'
        : `The last good backup was made ${formatWhen(lastGood.at)}.`,
    );
  }
  if (lastTest === null) {
    lines.push('Rampart hasn’t opened a backup to check it yet. It checks one each week.');
  } else if (lastTest.outcome === 'ok') {
    lines.push(
      `Rampart last opened a backup to check it ${formatWhen(lastTest.at)}. Everything was in it.`,
    );
  } else {
    lines.push(
      `The last check of a backup didn’t work. ${lastTest.message ?? 'Rampart will try again.'}`,
    );
  }
  return (
    <div className={styles.facts}>
      {lines.map((line) => (
        <p key={line}>{line}</p>
      ))}
    </div>
  );
}

/** The Recovery Sheet's state, its two links, and the helper's copy. */
function SheetPart({
  sheet,
  onChange,
}: {
  sheet: RecoverySheetState | null;
  onChange: (sheet: RecoverySheetState) => void;
}) {
  if (sheet === null) {
    return <p>Couldn’t load your Recovery Sheet. Reload the page to try again.</p>;
  }
  if (sheet.state !== 'active') {
    return (
      <div className={styles.facts}>
        <p>
          You don’t have a Recovery Sheet yet. Without one, no one can open your backups if this
          computer is lost.
        </p>
        <Link className={styles.link} to="/backups/recovery-sheet">
          Make a Recovery Sheet
        </Link>
      </div>
    );
  }
  return (
    <div className={styles.facts}>
      <p>
        {sheet.activeSince === null ? null : `Made ${formatDate(sheet.activeSince)}. `}
        {sheet.checkedAt === null ? null : `Last checked ${formatDate(sheet.checkedAt)}.`}
      </p>
      {sheet.checkDue ? <p>It’s time to check your Recovery Sheet.</p> : null}
      <ul className={styles.links} role="list">
        <li>
          <Link className={styles.link} to="/backups/check">
            Check your Recovery Sheet
          </Link>
        </li>
        <li>
          <Link className={styles.link} to="/backups/recovery-sheet">
            Make a new Recovery Sheet
          </Link>
        </li>
      </ul>
      <HelperCopy helperCopyAt={sheet.helperCopyAt} onRecorded={onChange} />
    </div>
  );
}

/**
 * The Backups page (admins): where backups go and Change, the last backup and check in words,
 * Back up now, the Recovery Sheet, and the backups in the place.
 */
export function BackupsPage({ restore }: { restore?: RestoreTuning | undefined }) {
  usePageTitle('Backups');
  const [restoring, setRestoring] = useState<BackupListEntry | null>(null);
  // Answers still in the read cache show at once; the load below brings them up to date.
  const [load, setLoad] = useState<Load>(() => {
    const backups = peekGet('/api/ops/backups', backupsResponseSchema);
    if (backups === undefined) return { phase: 'loading' };
    const sheet = peekGet('/api/ops/recovery-sheet', recoverySheetStateSchema) ?? null;
    return { phase: 'ready', backups, sheet };
  });
  const [editing, setEditing] = useState(false);
  const runMessage = useInlineMessage('Backups · Back up now');
  const [starting, setStarting] = useState(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const read = useCallback(async () => {
    try {
      const [backups, sheet] = await Promise.all([
        apiGet('/api/ops/backups', backupsResponseSchema),
        apiGet('/api/ops/recovery-sheet', recoverySheetStateSchema).catch(() => null),
      ]);
      if (mounted.current) setLoad({ phase: 'ready', backups, sheet });
    } catch (caught) {
      if (!mounted.current) return;
      const forbidden = caught instanceof ApiError && caught.status === 403;
      setLoad({ phase: forbidden ? 'forbidden' : 'failed' });
    }
  }, []);

  useEffect(() => {
    // The first read starts as the page opens: the loading state is already set.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void read();
  }, [read]);

  async function backUpNow() {
    setStarting(true);
    runMessage.clear();
    try {
      await apiSend('POST', '/api/ops/backups/run', undefined, backupRunResponseSchema);
      if (!mounted.current) return;
      runMessage.show('done', RUN_WORDS.started ?? '');
      void read();
    } catch (caught) {
      if (!mounted.current) return;
      const code = caught instanceof ApiError ? caught.code : 'failed';
      runMessage.show('problem', RUN_WORDS[code] ?? RUN_WORDS.failed ?? '');
    } finally {
      if (mounted.current) setStarting(false);
    }
  }

  let body: ReactNode;
  if (load.phase === 'loading') {
    body = <Placeholder label="Loading…" />;
  } else if (load.phase === 'forbidden') {
    body = <p>{ADMINS_ONLY}</p>;
  } else if (load.phase === 'failed') {
    body = (
      <Alert tone="error">
        <p>{LOAD_FAILED}</p>
        <Button
          className={styles.retry}
          onClick={() => {
            setLoad({ phase: 'loading' });
            void read();
          }}
        >
          Retry
        </Button>
      </Alert>
    );
  } else if (!load.backups.available) {
    body = <p className={styles.note}>{NOT_HERE}</p>;
  } else if (restoring !== null && load.backups.place !== null) {
    body = (
      <RestoreFlow
        entry={restoring}
        place={load.backups.place.path}
        tuning={restore}
        onCancel={() => {
          setRestoring(null);
        }}
      />
    );
  } else {
    const { backups, sheet } = load;
    const running = backups.running === null ? null : RUNNING_WORDS[backups.running];
    // The engine's own words and the "started" message say the same thing: say it once.
    const status = running !== null && running !== runMessage.message?.text ? running : null;
    body = (
      <>
        <Section title="Where backups go">
          {editing ? (
            <PlaceChooser
              headingLevel={2}
              primaryLabel="Save"
              onSaved={async () => {
                setEditing(false);
                await read();
              }}
            >
              <Button
                className={styles.cancel}
                onClick={() => {
                  setEditing(false);
                }}
              >
                Cancel
              </Button>
            </PlaceChooser>
          ) : (
            <div className={styles.facts}>
              {backups.place === null ? (
                <p>Not chosen yet.</p>
              ) : (
                <>
                  <p className={styles.place}>{backups.place.path}</p>
                  <p>{PLACE_KIND_WORDS[backups.place.kind]}</p>
                  {backups.placeReachable === false ? (
                    <p>
                      Rampart can’t reach this place right now. If it is a USB drive, plug it in.
                    </p>
                  ) : null}
                </>
              )}
              <Button
                className={styles.inline}
                onClick={() => {
                  setEditing(true);
                }}
              >
                {backups.place === null ? 'Choose a place' : 'Change'}
              </Button>
            </div>
          )}
        </Section>
        <Section title="The last backup">
          <LastOnes backups={backups} />
          {status === null ? null : <p role="status">{status}</p>}
          <div className={styles.actions}>
            <Button
              variant="primary"
              disabled={starting || backups.running !== null}
              onClick={() => void backUpNow()}
            >
              Back up now
            </Button>
            <InlineMessage message={runMessage.message} />
          </div>
        </Section>
        <Section title="Your Recovery Sheet">
          <SheetPart
            sheet={sheet}
            onChange={(next) => {
              setLoad({ phase: 'ready', backups, sheet: next });
            }}
          />
        </Section>
        <Section title="Backups in this place">
          <BackupList
            backups={backups.backups}
            onRestore={(entry) => {
              setRestoring(entry);
            }}
          />
        </Section>
      </>
    );
  }

  return (
    <div className={styles.page}>
      <PageTitle>Backups</PageTitle>
      {body}
    </div>
  );
}

/** `/backups` and its two pages: a new Recovery Sheet, and the yearly check. */
export function BackupsRoutes({ restore }: { restore?: RestoreTuning | undefined } = {}) {
  return (
    <Routes>
      <Route index element={<BackupsPage restore={restore} />} />
      <Route path="recovery-sheet" element={<RecoverySheetPage />} />
      <Route path="check" element={<CheckPage />} />
      <Route path="*" element={<NotFound />} />
    </Routes>
  );
}
