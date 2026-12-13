import {
  BLOCKED_TEXT,
  UPLOAD_EXTENSIONS,
  type EvidenceItem,
  type EvidenceVersion,
} from '@rampart/api/contract';
import { startTransition, useId, useRef, useState, type SyntheticEvent } from 'react';
import {
  Button,
  FileField,
  InspectionStamp,
  TextArea,
  TextField,
  trackerAfterRefusal,
  trackerAfterSave,
  type UploadTrackerState,
} from '../../look';
import { MotionList, MotionRow, OpenBox } from '../../look/ListMotion';
import { InlineMessage } from '../../look/InlineMessage';
import { useInlineMessage } from '../../look/messages';
import { ObjectiveLinks } from './ObjectiveLinks';
import styles from './evidence.module.css';
import type { EvidenceState } from './useEvidence';

const ACCEPT = UPLOAD_EXTENSIONS.join(',');

/** Bytes as B, KiB or MiB. */
export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

function downloadPath(itemId: string, version: number): string {
  return `/api/evidence/${encodeURIComponent(itemId)}/versions/${String(version)}/file`;
}

/** A version's file details, or where a CUI item's file lives. */
function VersionFacts({ version }: { version: EvidenceVersion }) {
  if (version.kind === 'reference') {
    return (
      <div className={styles.facts}>
        <span className={styles.muted}>Where it lives</span>
        <span className={styles.mono}>{version.location}</span>
        {version.note !== null && <span>{version.note}</span>}
      </div>
    );
  }
  return (
    <div className={styles.facts}>
      <span className={styles.mono}>{version.fileName}</span>
      <span className={styles.muted}>{formatSize(version.size)}</span>
      <span className={styles.hash}>
        <span className={styles.muted}>SHA-256</span>{' '}
        <code className={styles.mono}>{version.sha256}</code>
      </span>
    </div>
  );
}

function UploadPanel({
  item,
  state,
  label = 'Upload a file',
}: {
  item: EvidenceItem;
  state: EvidenceState;
  label?: string;
}) {
  const [error, setError] = useState<string | undefined>();
  const [pending, setPending] = useState(false);
  const [uploaded, setUploaded] = useState(0);
  const [tracker, setTracker] = useState<UploadTrackerState>({ kind: 'idle' });
  const sending = useRef(false);

  async function choose(file: File | null) {
    if (file === null || sending.current) return;
    sending.current = true;
    setPending(true);
    setError(undefined);
    setTracker({ kind: 'sending' });
    const outcome = await state.upload(item.id, file);
    sending.current = false;
    setPending(false);
    if (outcome.ok) {
      setUploaded((n) => n + 1);
      setTracker(uploadedTracker(outcome.item));
      return;
    }
    // A virus-check refusal shows in the tracker; any other error is today's message.
    const refused = trackerAfterRefusal(outcome.code, file.name);
    setTracker(refused ?? { kind: 'idle' });
    if (refused === null) setError(outcome.message);
  }

  return (
    <FileField
      label={label}
      accept={ACCEPT}
      error={error}
      disabled={pending}
      reset={uploaded}
      tracker={tracker}
      onFileChange={(file) => void choose(file)}
    />
  );
}

/** The tracker after a saved upload: the newest version is the one just sent (or its repeat). */
function uploadedTracker(item: EvidenceItem): UploadTrackerState {
  const latest = item.versions[0];
  return trackerAfterSave(latest?.kind === 'file' ? latest.scan : undefined);
}

/** A file version's download, or, for a file found with a threat, its BLOCKED mark instead. */
function VersionFile({ itemId, version }: { itemId: string; version: EvidenceVersion }) {
  if (version.kind !== 'file') return null;
  if (version.scan.state === 'threat') {
    return (
      <div className={styles.blocked}>
        <InspectionStamp scan="blocked" />
        <p className={styles.blockedText}>{BLOCKED_TEXT}</p>
      </div>
    );
  }
  return (
    <>
      {version.scan.state === 'not_checked' && <InspectionStamp scan="not_checked" />}
      <a
        className={styles.download}
        href={downloadPath(itemId, version.version)}
        aria-label={`Download version ${String(version.version)}`}
      >
        Download
      </a>
    </>
  );
}

function ReferenceForm({ item, state }: { item: EvidenceItem; state: EvidenceState }) {
  const inline = useInlineMessage(`Evidence · ${item.title} · Where it lives`);
  const [location, setLocation] = useState('');
  const [note, setNote] = useState('');
  const [locationError, setLocationError] = useState<string | undefined>();
  const [pending, setPending] = useState(false);
  const sending = useRef(false);

  async function onSubmit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending.current) return;
    if (location.trim() === '') {
      setLocationError('Enter where the file lives.');
      return;
    }
    setLocationError(undefined);
    inline.clear();
    sending.current = true;
    setPending(true);
    const outcome = await state.addReference(item.id, {
      location: location.trim(),
      note: note.trim(),
    });
    sending.current = false;
    setPending(false);
    if (outcome.ok) {
      setLocation('');
      setNote('');
    } else {
      inline.show('problem', outcome.message);
    }
  }

  return (
    <form className={styles.form} noValidate onSubmit={(event) => void onSubmit(event)}>
      <p className={styles.muted}>
        {state.cuiFiles
          ? 'This item contains CUI. Add a file above, or record where the file lives.'
          : 'This item contains CUI, and CUI files are off, so it takes no new file. Record where the file lives instead, or an admin can turn CUI files on.'}
      </p>
      <TextField
        label="Where the file lives"
        autoComplete="off"
        maxLength={1000}
        value={location}
        error={locationError}
        onChange={(event) => {
          setLocation(event.target.value);
        }}
      />
      <TextArea
        label="Note"
        maxLength={4000}
        value={note}
        onChange={(event) => {
          setNote(event.target.value);
        }}
      />
      <div>
        <Button type="submit" disabled={pending}>
          {pending ? 'Recording…' : 'Record where it lives'}
        </Button>
        <InlineMessage message={inline.message} />
      </div>
    </form>
  );
}

/** One evidence item: a summary card, and on request its versions, upload and objective links. */
export function EvidenceItemCard({ item, state }: { item: EvidenceItem; state: EvidenceState }) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const latest = item.versions[0];
  const count = item.objectiveIds.length;

  return (
    <li className={styles.cardRow}>
      <OpenBox>
        <div className={styles.card}>
          <div className={styles.top}>
            <h2 className={styles.title}>{item.title}</h2>
            {item.containsCui && <span className={styles.cuiTag}>Contains CUI</span>}
          </div>
          {item.description !== null && <p>{item.description}</p>}
          {latest ? (
            <VersionFacts version={latest} />
          ) : (
            <p className={styles.muted}>No versions yet</p>
          )}
          <div className={styles.top}>
            <span className={styles.muted}>
              {`${String(count)} ${count === 1 ? 'objective' : 'objectives'} linked`}
            </span>
            <Button
              aria-expanded={open}
              aria-controls={panelId}
              aria-label={`Details for ${item.title}`}
              onClick={() => {
                // The card eases open and shut: the toggle is set inside a transition (its OpenBox).
                startTransition(() => {
                  setOpen((value) => !value);
                });
              }}
            >
              {open ? 'Hide details' : 'Details'}
            </Button>
          </div>
          {open && (
            <section
              id={panelId}
              className={styles.detail}
              aria-label={`Details for ${item.title}`}
            >
              <h3 className={styles.sectionHead}>Versions</h3>
              {item.versions.length === 0 ? (
                <p className={styles.muted}>Nothing recorded yet.</p>
              ) : (
                <MotionList>
                  <ol className={styles.versions} aria-label="Versions">
                    {item.versions.map((version) => (
                      <MotionRow key={version.version}>
                        <li className={styles.version}>
                          <span
                            className={styles.versionNo}
                          >{`Version ${String(version.version)}`}</span>
                          <VersionFacts version={version} />
                          <VersionFile itemId={item.id} version={version} />
                        </li>
                      </MotionRow>
                    ))}
                  </ol>
                </MotionList>
              )}
              {item.containsCui ? (
                <>
                  {state.cuiFiles && <UploadPanel item={item} state={state} label="Add file" />}
                  <ReferenceForm item={item} state={state} />
                </>
              ) : (
                <UploadPanel item={item} state={state} />
              )}
              <ObjectiveLinks
                where={`Evidence · ${item.title} · Links`}
                saved={item.objectiveIds}
                onSave={(ids) => state.putObjectives(item.id, ids)}
              />
            </section>
          )}
        </div>
      </OpenBox>
    </li>
  );
}
