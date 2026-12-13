import { loadCatalog } from '@rampart/catalog';
import type { FamilyCode, Requirement } from '@rampart/catalog';
import type { ImplementationLevel, ObjectiveStatus } from '@rampart/rules';
import { useMemo, type ReactNode } from 'react';
import { useSearchParams } from 'react-router';
import { Alert, Button } from '../../look';
import { Placeholder } from '../../look/Placeholder';
import { ScorePanel, useWhatIf } from '../../score';
import { usePageTitle } from '../usePageTitle';
import { FamilyList } from './FamilyList';
import { RequirementDetail } from './RequirementDetail';
import { RequirementList } from './RequirementList';
import styles from './assessment.module.css';
import { useAssessment, type Problem } from './useAssessment';
import { PageTitle } from '../../look/PageTitle';

const catalog = loadCatalog();
const NO_CHANGES: ReadonlySet<string> = new Set();

function ProblemAlert({
  title,
  problem,
  children,
}: {
  title: string;
  problem: Problem;
  children?: ReactNode;
}) {
  return (
    <Alert tone="error" title={title}>
      <p>{problem.message}</p>
      {problem.requestId !== undefined && (
        <p className={styles.requestId}>Request ID: {problem.requestId}</p>
      )}
      {children}
    </Alert>
  );
}

/** The assessment workspace: families, requirements, one requirement's detail, and the score. */
export function AssessmentPage() {
  usePageTitle('Assessment');
  const assessment = useAssessment();
  const whatIf = useWhatIf(assessment.input);
  const [params] = useSearchParams();

  const family: FamilyCode =
    catalog.families.find((f) => f.code === params.get('family'))?.code ??
    (catalog.families[0]?.code as FamilyCode);
  const requirement: Requirement | null =
    catalog.requirements.find((r) => r.id === params.get('req') && r.family === family) ?? null;

  const changed = useMemo(
    () => new Set(whatIf.diff.changed.map((c) => c.requirementId)),
    [whatIf.diff],
  );

  if (assessment.load.status === 'loading') {
    return (
      <section>
        <PageTitle>Assessment</PageTitle>
        <Placeholder label="Loading assessment…" rows={6} />
      </section>
    );
  }
  if (assessment.load.status === 'error' || assessment.evaluation === null) {
    const problem =
      assessment.load.status === 'error'
        ? assessment.load.problem
        : { message: 'The assessment did not load.' };
    return (
      <section>
        <PageTitle>Assessment</PageTitle>
        <ProblemAlert title="The assessment could not be loaded" problem={problem}>
          <div className={styles.retry}>
            <Button onClick={assessment.retry}>Retry</Button>
          </div>
        </ProblemAlert>
      </section>
    );
  }

  const { view } = assessment.load;
  const shown = whatIf.active ? whatIf.evaluation : assessment.evaluation;
  const stateOf = (id: string) =>
    view.requirementStates.find((s) => s.requirementId === id) ?? null;
  // What-if values sit on the saved input, which already has the changes not yet confirmed.
  const savedStatus = (objectiveId: string): ObjectiveStatus =>
    assessment.input.objectiveResults.find((r) => r.objectiveId === objectiveId)?.status ??
    'not_assessed';
  const whatIfStatus = (objectiveId: string): ObjectiveStatus =>
    whatIf.changes.objectiveStatuses?.[objectiveId] ?? savedStatus(objectiveId);
  const whatIfLevel = (id: string): ImplementationLevel | null => {
    const changes = whatIf.changes.implementationLevels;
    return changes && id in changes
      ? (changes[id] ?? null)
      : (assessment.input.implementationLevels[id] ?? null);
  };

  return (
    <section className={styles.page}>
      <PageTitle>Assessment</PageTitle>
      <div className={styles.top}>
        <ScorePanel
          saved={assessment.evaluation}
          {...(whatIf.active ? { whatIf: whatIf.evaluation, diff: whatIf.diff } : {})}
          catalog={catalog}
        />
        <div className={styles.whatIfControls}>
          {whatIf.active ? (
            <>
              <Button onClick={whatIf.reset}>Reset changes</Button>
              <Button onClick={whatIf.exit}>Exit what-if</Button>
            </>
          ) : (
            <Button onClick={whatIf.start}>Try changes</Button>
          )}
        </div>
      </div>

      <div className={styles.workspace} data-detail={requirement !== null || undefined}>
        <FamilyList catalog={catalog} evaluation={shown} selected={family} />
        <RequirementList
          catalog={catalog}
          family={family}
          evaluation={shown}
          selected={requirement?.id ?? null}
          ownerOf={(id) => stateOf(id)?.owner?.displayName ?? null}
          whatIfChanged={whatIf.active ? changed : NO_CHANGES}
        />
        {requirement && (
          <RequirementDetail
            key={requirement.id}
            requirement={requirement}
            state={stateOf(requirement.id)}
            users={assessment.users}
            whatIf={whatIf.active}
            statusOf={assessment.statusOf}
            whatIfStatusOf={whatIfStatus}
            noteOf={assessment.noteOf}
            isNoteSaving={assessment.isNoteSaving}
            whatIfLevel={whatIfLevel(requirement.id)}
            outcome={
              assessment.evaluation.outcomes.find((o) => o.requirementId === requirement.id) ?? null
            }
            patching={assessment.isPatching(requirement.id)}
            backTo={`?family=${family}`}
            sendStatus={assessment.sendStatus}
            sendLevel={assessment.sendLevel}
            onShownStatus={assessment.showStatus}
            onShownLevel={assessment.showLevel}
            onWhatIfStatus={whatIf.setObjective}
            onWhatIfLevel={(level) => {
              whatIf.setLevel(requirement.id, level);
            }}
            onSaveNote={assessment.saveNote}
            onStatement={(statement) =>
              assessment.patchRequirement(requirement.id, { implementationStatement: statement })
            }
            onPlanned={(text) =>
              assessment.patchRequirement(requirement.id, { plannedImplementation: text })
            }
            onNaRationale={(text) =>
              assessment.patchRequirement(requirement.id, { naRationale: text })
            }
            onOwner={(ownerId) => assessment.patchRequirement(requirement.id, { ownerId })}
          />
        )}
      </div>
    </section>
  );
}
