import type { Catalog, FamilyCode, RequirementId } from '@rampart/catalog';
import type { Evaluation } from '@rampart/rules';
import { useLayoutEffect, useRef, ViewTransition } from 'react';
import { Link, NavigationType, useNavigationType } from 'react-router';
import { StatusChip } from '../../look';
import { Morph, morphName } from '../../look/Morph';
import styles from './assessment.module.css';
import { isDisplayed, isOutOfView } from './RequirementDetail';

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
 * the new one in, as one; rows have no list-motion boundary of their own, and a requirement
 * chosen in the same family keeps the list still. Each row's ID shares its morph name with the
 * detail's title, except the selected one's (the title has it then), so opening a requirement
 * glides its ID into the title and closing it glides it back.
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
  // Where the detail hid the list (phone width), closing it shows the list again at whatever
  // height the detail was scrolled to. Bring the closed row back into view in that commit, so
  // its place in the list is kept and the title's morph pairs with it.
  const navRef = useRef<HTMLElement>(null);
  const hiddenFor = useRef<RequirementId | null>(null);
  const navigationType = useNavigationType();
  useLayoutEffect(() => {
    const nav = navRef.current;
    if (selected !== null) {
      hiddenFor.current = isDisplayed(nav) ? null : selected;
      return;
    }
    const closed = hiddenFor.current;
    hiddenFor.current = null;
    if (closed === null || nav === null) return;
    const row = [...nav.querySelectorAll<HTMLElement>('[data-requirement]')].find(
      (el) => el.dataset.requirement === closed,
    );
    // A Back or Forward (POP) leaves the scroll to the shell's restore.
    if (navigationType === NavigationType.Pop) return;
    if (row !== undefined && isOutOfView(row)) row.scrollIntoView({ block: 'center' });
    // Only a change of selection moves the page; the navigation type is read with it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected]);
  return (
    <ViewTransition key={family} enter="rp-tab" exit="rp-tab" default="none">
      <nav ref={navRef} aria-label="Requirements" className={styles.requirements}>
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
                  <Morph name={id === selected ? null : morphName('req', id)}>
                    <span className={[styles.code, styles.rowId].join(' ')}>{id}</span>
                  </Morph>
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
