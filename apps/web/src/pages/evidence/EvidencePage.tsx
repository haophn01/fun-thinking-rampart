import { Alert, Button } from '../../look';
import { MotionList, MotionRow } from '../../look/ListMotion';
import { Placeholder } from '../../look/Placeholder';
import { usePageTitle } from '../usePageTitle';
import { EvidenceForm } from './EvidenceForm';
import { EvidenceItemCard } from './EvidenceItem';
import styles from './evidence.module.css';
import { useEvidence } from './useEvidence';
import { PageTitle } from '../../look/PageTitle';

/** Shown on every state of the page while CUI files are off. */
const CUI_BANNER =
  "Don't upload CUI. Rampart V1 isn't approved to store CUI. Mark CUI evidence as Contains CUI and record where the file lives.";

/** Shown while CUI files are on: a CUI item can hold files, kept locked. */
const CUI_FILES_ON_BANNER =
  'CUI files are on. A CUI item can hold files, which Rampart keeps locked, or you can record where the file lives. Scan files before you add them.';

/** The Evidence page: items, file versions, CUI references and links to objectives. */
export function EvidencePage() {
  usePageTitle('Evidence');
  const state = useEvidence();
  const { load } = state;

  return (
    <section className={styles.page}>
      <PageTitle>Evidence</PageTitle>
      <Alert tone="info">{state.cuiFiles ? CUI_FILES_ON_BANNER : CUI_BANNER}</Alert>
      {load.status === 'loading' && <Placeholder label="Loading…" />}
      {load.status === 'error' && (
        <Alert tone="error" title="The evidence could not be loaded">
          <p>{load.problem.message}</p>
          {load.problem.requestId !== undefined && (
            <p className={styles.mono}>Request ID: {load.problem.requestId}</p>
          )}
          <div className={styles.retry}>
            <Button onClick={state.retry}>Retry</Button>
          </div>
        </Alert>
      )}
      {load.status === 'ready' && (
        <>
          <section className={styles.section} aria-labelledby="evidence-new">
            <h2 id="evidence-new" className={styles.sectionHead}>
              New evidence item
            </h2>
            <EvidenceForm onCreate={state.create} cuiFiles={state.cuiFiles} />
          </section>
          {load.items.length === 0 ? (
            <p className={styles.muted}>No evidence yet.</p>
          ) : (
            <MotionList>
              <ul className={styles.list}>
                {load.items.map((item) => (
                  <MotionRow key={item.id}>
                    <EvidenceItemCard item={item} state={state} />
                  </MotionRow>
                ))}
              </ul>
            </MotionList>
          )}
        </>
      )}
    </section>
  );
}
