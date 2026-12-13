import type { Catalog, FamilyCode, RequirementId } from '@rampart/catalog';
import type { Evaluation } from '@rampart/rules';
import { ViewTransition } from 'react';
import { Link } from 'react-router';
import { StatusChip } from '../../look';
import styles from './assessment.module.css';

export interface RequirementListProps {
  catalog: Catalog;
  family: FamilyCode;
  evaluation: Evaluation;
  selected: RequirementId | null;
  ownerOf: (requirementId: RequirementId) => string | null;
  /** Requirements whose status differs under the what-if. */
  whatIfChanged: ReadonlySet<RequirementId>;
}

/**
 * A family's requirements in catalog order: ID, derived status and owner. The list sits in a
 * ViewTransition keyed by family, so a family change (a transition) fades the old list out and
 * the new one in, as one; rows have no boundary of their own, and a requirement chosen in the
 * same family keeps the list still.
 */
export function RequirementList({
  catalog,
  family,
  evaluation,
  selected,
  ownerOf,
  whatIfChanged,
}: RequirementListProps) {
  const statuses = new Map(evaluation.outcomes.map((o) => [o.requirementId, o.status]));
  const ids = catalog.families.find((f) => f.code === family)?.requirementIds ?? [];
  return (
    <ViewTransition key={family} enter="rp-tab" exit="rp-tab" default="none">
      <nav aria-label="Requirements" className={styles.requirements}>
        <ul className={styles.list}>
          {ids.map((id) => {
            const owner = ownerOf(id);
            return (
              <li key={id}>
                <Link
                  to={{ search: `?family=${family}&req=${encodeURIComponent(id)}` }}
                  className={styles.item}
                  aria-current={id === selected ? 'true' : undefined}
                  data-requirement={id}
                >
                  <span className={styles.code}>{id}</span>
                  <span className={styles.itemMeta}>
                    <StatusChip status={statuses.get(id) ?? 'not_assessed'} />
                    {whatIfChanged.has(id) && <span className={styles.tag}>what-if</span>}
                  </span>
                  <span className={styles.owner}>{owner ?? 'Unassigned'}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
    </ViewTransition>
  );
}
