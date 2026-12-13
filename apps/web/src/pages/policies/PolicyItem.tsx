import {
  BLOCKED_TEXT,
  UPLOAD_EXTENSIONS,
  type Policy,
  type PolicyVersion,
} from '@rampart/api/contract';
import { useId, useState } from 'react';
import { ApiError } from '../../api/client';
import {
  Alert,
  FileField,
  InspectionStamp,
  trackerAfterRefusal,
  trackerAfterSave,
  type UploadTrackerState,
} from '../../look';
import styles from './policies.module.css';
import { MotionList, MotionRow } from '../../look/ListMotion';
import { RequirementLinks } from './RequirementLinks';
import { failureText, formatSize, latestVersion } from './usePolicies';

export interface PolicyItemProps {
  policy: Policy;
  uploadVersion: (policy: Policy, file: File) => Promise<Policy>;
  saveLinks: (policy: Policy, requirementIds: string[]) => Promise<void>;
}

function downloadPath(policy: Policy, version: number): string {
  return `/api/policies/${encodeURIComponent(policy.id)}/versions/${String(version)}/file`;
}

/** A version's download, or, for a file found with a threat, its BLOCKED mark instead. */
function VersionFile({ policy, version }: { policy: Policy; version: PolicyVersion }) {
  if (version.scan.state === 'threat') {
    return (
      <span className={styles.blocked}>
        <InspectionStamp scan="blocked" />
        <span className={styles.blockedText}>{BLOCKED_TEXT}</span>
      </span>
    );
  }
  return (
    <>
      {version.scan.state === 'not_checked' && <InspectionStamp scan="not_checked" />}
      <a
        className={styles.download}
        href={downloadPath(policy, version.version)}
        aria-label={`Download version ${String(version.version)}, ${version.fileName}`}
      >
        Download
      </a>
    </>
  );
}

/** One policy: its latest file, every version with a download link, an upload and its links. */
export function PolicyItem({ policy, uploadVersion, saveLinks }: PolicyItemProps) {
  const titleId = useId();
  const latest = latestVersion(policy);
  const [failure, setFailure] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [uploaded, setUploaded] = useState(0);
  const [tracker, setTracker] = useState<UploadTrackerState>({ kind: 'idle' });

  async function upload(file: File | null) {
    if (file === null || pending) return;
    setPending(true);
    setFailure(null);
    setTracker({ kind: 'sending' });
    try {
      const stored = await uploadVersion(policy, file);
      setUploaded((n) => n + 1);
      // The newest version is the one just sent, or the identical repeat it matched.
      setTracker(trackerAfterSave(latestVersion(stored)?.scan));
    } catch (caught) {
      // A virus-check refusal shows in the tracker; any other error is today's alert.
      const refused =
        caught instanceof ApiError ? trackerAfterRefusal(caught.code, file.name) : null;
      setTracker(refused ?? { kind: 'idle' });
      if (refused === null) setFailure(failureText(caught));
    } finally {
      setPending(false);
    }
  }

  return (
    <li className={styles.item} aria-labelledby={titleId}>
      <div className={styles.head}>
        <h3 id={titleId} className={styles.title}>
          {policy.title}
        </h3>
        {policy.description !== null && <p className={styles.description}>{policy.description}</p>}
      </div>

      {latest === undefined ? (
        <p className={styles.muted}>No file uploaded yet.</p>
      ) : (
        <dl className={styles.latest}>
          <dt>Latest file</dt>
          <dd className={styles.mono}>
            <span className={styles.fileName}>{latest.fileName}</span>
            <span> · </span>
            <span>{formatSize(latest.size)}</span>
          </dd>
          <dt>SHA-256</dt>
          <dd className={[styles.mono, styles.hash].join(' ')}>{latest.sha256}</dd>
        </dl>
      )}

      {policy.versions.length > 0 && (
        <MotionList>
          <ul className={styles.versions} aria-label="Versions">
            {policy.versions.map((v) => (
              <MotionRow key={v.version}>
                <li className={styles.version}>
                  <span className={styles.mono}>v{v.version}</span>
                  <span className={styles.muted}>
                    {v.createdAt.slice(0, 10)} by {v.createdBy.displayName}
                  </span>
                  <VersionFile policy={policy} version={v} />
                </li>
              </MotionRow>
            ))}
          </ul>
        </MotionList>
      )}

      <div className={styles.upload}>
        {failure !== null && <Alert tone="error">{failure}</Alert>}
        <FileField
          label="Upload a new version"
          accept={UPLOAD_EXTENSIONS.join(',')}
          disabled={pending}
          reset={uploaded}
          tracker={tracker}
          onFileChange={(file) => void upload(file)}
        />
      </div>

      <RequirementLinks
        where={`Policies · ${policy.title} · Links`}
        linked={policy.requirementIds}
        onSave={(ids) => saveLinks(policy, ids)}
      />
    </li>
  );
}
