import {
  BLOCKED_FILES_URL,
  REFUSED_NEXT_STEPS,
  REFUSED_UPLOADS_URL,
  SCAN_STAMPS,
  blockedFilesResponseSchema,
  refusedUploadReviewedUrl,
  refusedUploadResponseSchema,
  refusedUploadsResponseSchema,
  type BlockedFile,
  type RefusedPlace,
  type RefusedUpload,
} from '@rampart/api/contract';
import { useCallback, useEffect, useId, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { ApiError, apiGet, apiSend, peekGet } from '../../api/client';
import { useSession } from '../../auth/session';
import { Alert, Button, SectionLabel } from '../../look';
import { InlineMessage } from '../../look/InlineMessage';
import { useInlineMessage } from '../../look/messages';
import { Placeholder } from '../../look/Placeholder';
import { usePageTitle } from '../usePageTitle';
import styles from './VirusCheckPage.module.css';
import { PageTitle } from '../../look/PageTitle';

const ADMINS_ONLY = 'Only an admin can see the virus check.';
const LOAD_FAILED =
  "Couldn't load the refused uploads and blocked files. Check your connection, then try again.";
const MARK_FAILED = "Couldn't mark it reviewed. Try again.";
/** Said for an item that was deleted (or no longer matches): never a blank. */
const ITEM_GONE = '(item no longer exists)';
/** Said when Windows named no antivirus for the answer. */
const SOME_ANTIVIRUS = 'Your antivirus';

const PLACE_WORD: Record<RefusedPlace, string> = { evidence: 'Evidence', policy: 'Policy' };

type Load =
  | { phase: 'loading' }
  | { phase: 'failed' }
  | { phase: 'forbidden' }
  | { phase: 'ready'; uploads: RefusedUpload[]; files: BlockedFile[] };

/** "Evidence: <title>", or the plain words for an item that is gone. */
function itemWords(place: RefusedPlace, itemTitle: string): string {
  return `${PLACE_WORD[place]}: ${itemTitle === '' ? ITEM_GONE : itemTitle}`;
}

function when(iso: string): string {
  return new Date(iso).toLocaleString();
}

function Facts({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className={styles.facts}>
      {rows.map(([label, value]) => (
        <div key={label} className={styles.fact}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Fingerprint({ sha256 }: { sha256: string }) {
  return <code className={styles.fingerprint}>{sha256}</code>;
}

function Stamp({ children }: { children: string }) {
  return <span className={styles.stamp}>{children}</span>;
}

/** One refused upload: what it was, who sent it, what to do next, and its review. */
function RefusedRow({
  upload,
  onReviewed,
}: {
  upload: RefusedUpload;
  onReviewed: (upload: RefusedUpload) => void;
}) {
  const headingId = useId();
  const [pending, setPending] = useState(false);
  const inline = useInlineMessage(`Virus check · ${upload.fileName}`);

  async function markReviewed() {
    setPending(true);
    inline.clear();
    try {
      const answer = await apiSend(
        'POST',
        refusedUploadReviewedUrl(upload.id),
        undefined,
        refusedUploadResponseSchema,
      );
      onReviewed(answer.upload);
    } catch {
      inline.show('problem', MARK_FAILED);
    } finally {
      setPending(false);
    }
  }

  return (
    <article className={styles.row} aria-labelledby={headingId}>
      <header className={styles.rowHead}>
        <h3 id={headingId} className={styles.name}>
          {upload.fileName}
        </h3>
        <Stamp>{SCAN_STAMPS.threat}</Stamp>
      </header>
      <Facts
        rows={[
          ['Fingerprint', <Fingerprint key="f" sha256={upload.sha256} />],
          ['Threat', upload.threat],
          ['Found by', upload.antivirus ?? SOME_ANTIVIRUS],
          ['Uploaded by', upload.uploadedBy.displayName],
          ['When', when(upload.uploadedAt)],
          ['For', itemWords(upload.place, upload.itemTitle)],
        ]}
      />
      <div className={styles.next}>
        <p className={styles.label}>What to do next</p>
        <ul className={styles.steps}>
          {REFUSED_NEXT_STEPS.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ul>
      </div>
      <div className={styles.review}>
        {upload.reviewedAt !== null && upload.reviewedBy !== null ? (
          <p className={styles.reviewed}>
            {`Reviewed by ${upload.reviewedBy.displayName}, ${when(upload.reviewedAt)}`}
          </p>
        ) : (
          <>
            <InlineMessage message={inline.message} />
            <Button
              disabled={pending}
              onClick={() => {
                void markReviewed();
              }}
            >
              Mark reviewed
            </Button>
          </>
        )}
      </div>
    </article>
  );
}

/** One stored file that can't be downloaded, with every version that uses it. */
function BlockedRow({ file }: { file: BlockedFile }) {
  const headingId = useId();
  return (
    <article className={styles.row} aria-labelledby={headingId}>
      <header className={styles.rowHead}>
        <h3 id={headingId} className={styles.name}>
          {file.uses[0]?.fileName ?? 'A stored file'}
        </h3>
        <Stamp>{SCAN_STAMPS.blocked}</Stamp>
      </header>
      <Facts
        rows={[
          ['Fingerprint', <Fingerprint key="f" sha256={file.sha256} />],
          ['Threat', file.threat],
          ['Found by', file.antivirus ?? SOME_ANTIVIRUS],
          ['Found on', when(file.checkedAt)],
        ]}
      />
      {file.uses.length === 0 ? (
        <p className={styles.muted}>No item uses this file now.</p>
      ) : (
        <div className={styles.next}>
          <p className={styles.label}>Where it is used</p>
          <ul className={styles.steps} aria-label="Where it is used">
            {file.uses.map((use) => (
              <li key={`${use.place}-${use.itemId}-${String(use.version)}`}>
                {`${itemWords(use.place, use.itemTitle)} · version ${String(use.version)} · ${use.fileName}`}
              </li>
            ))}
          </ul>
        </div>
      )}
    </article>
  );
}

function Part({
  number,
  title,
  intro,
  children,
}: {
  number: number;
  title: string;
  intro: string;
  children: ReactNode;
}) {
  const headingId = useId();
  return (
    <section className={styles.part} aria-labelledby={headingId}>
      <h2 id={headingId} className={styles.partHead}>
        <SectionLabel number={number}>{title}</SectionLabel>
      </h2>
      <p className={styles.intro}>{intro}</p>
      {children}
    </section>
  );
}

/** The two lists, read once on open; Retry reads them again. */
function Review() {
  // Answers still in the read cache show at once; the load below brings them up to date.
  const [load, setLoad] = useState<Load>(() => {
    const refused = peekGet(REFUSED_UPLOADS_URL, refusedUploadsResponseSchema);
    const blocked = peekGet(BLOCKED_FILES_URL, blockedFilesResponseSchema);
    return refused === undefined || blocked === undefined
      ? { phase: 'loading' }
      : { phase: 'ready', uploads: refused.uploads, files: blocked.files };
  });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const live = { on: true };
    void (async () => {
      try {
        const [refused, blocked] = await Promise.all([
          apiGet(REFUSED_UPLOADS_URL, refusedUploadsResponseSchema),
          apiGet(BLOCKED_FILES_URL, blockedFilesResponseSchema),
        ]);
        if (live.on) setLoad({ phase: 'ready', uploads: refused.uploads, files: blocked.files });
      } catch (caught) {
        if (!live.on) return;
        const forbidden = caught instanceof ApiError && caught.status === 403;
        setLoad({ phase: forbidden ? 'forbidden' : 'failed' });
      }
    })();
    return () => {
      live.on = false;
    };
  }, [attempt]);

  const retry = useCallback(() => {
    setLoad({ phase: 'loading' });
    setAttempt((n) => n + 1);
  }, []);

  const reviewed = useCallback((upload: RefusedUpload) => {
    setLoad((was) =>
      was.phase === 'ready'
        ? { ...was, uploads: was.uploads.map((u) => (u.id === upload.id ? upload : u)) }
        : was,
    );
  }, []);

  if (load.phase === 'loading') return <Placeholder label="Loading…" rows={4} />;
  if (load.phase === 'forbidden') return <p>{ADMINS_ONLY}</p>;
  if (load.phase === 'failed') {
    return (
      <Alert tone="error">
        <p>{LOAD_FAILED}</p>
        <div className={styles.retry}>
          <Button onClick={retry}>Retry</Button>
        </div>
      </Alert>
    );
  }

  return (
    <>
      <Part
        number={1}
        title="Refused uploads"
        intro="Files someone tried to upload that your antivirus found a threat in. Rampart didn't save any of them."
      >
        {load.uploads.length === 0 ? (
          <p className={styles.muted}>No upload has been refused.</p>
        ) : (
          <div className={styles.list}>
            {load.uploads.map((upload) => (
              <RefusedRow key={upload.id} upload={upload} onReviewed={reviewed} />
            ))}
          </div>
        )}
      </Part>
      <Part
        number={2}
        title="Blocked stored files"
        intro="Files Rampart already kept that your antivirus later found a threat in. Nobody can download them. Upload a clean file to each item that uses one."
      >
        {load.files.length === 0 ? (
          <p className={styles.muted}>No stored file is blocked.</p>
        ) : (
          <div className={styles.list}>
            {load.files.map((file) => (
              <BlockedRow key={file.sha256} file={file} />
            ))}
          </div>
        )}
      </Part>
    </>
  );
}

/**
 * Settings › Virus check › the review screen (admins): refused uploads, newest first, each with
 * what to do next and Mark reviewed; then the stored files nobody can download, with their uses.
 * Anyone else is told it is for admins, and nothing is asked of the api.
 */
export function VirusCheckPage() {
  usePageTitle('Virus check');
  const isAdmin = useSession().user?.role === 'admin';
  return (
    <section className={styles.page}>
      <p>
        <Link className={styles.back} to="/settings">
          ← Back to Settings
        </Link>
      </p>
      <PageTitle>Virus check</PageTitle>
      {isAdmin ? <Review /> : <p>{ADMINS_ONLY}</p>}
    </section>
  );
}
