import { ViewTransition, type ReactNode } from 'react';
import './morph.css';

/*
 * Morphs (sprint morph). An item's mark in a list and the title of its open view share one
 * view-transition name, so a navigation between them (inside a transition) glides the one into
 * the other and back. Only one mounted element may carry a name at a time: the caller names the
 * row only while its item is not the one shown, and the title only while it is. React pairs the
 * boundary that leaves with the one that comes; `default="none"` keeps every other commit still,
 * so a named row that stays never gets a snapshot of its own. Styled in morph.css.
 */

/** The kinds of item that morph. Only a requirement has an open view today. */
export type MorphKind = 'req';

/**
 * The shared name for an item: `rp-morph-<kind>-<id>`, with each character of the id outside
 * [A-Za-z0-9-] written as `_` + its hex code + `_` (an `_` too), so the name is a valid CSS
 * identifier and two ids never meet on one name.
 */
export function morphName(kind: MorphKind, id: string): string {
  let out = `rp-morph-${kind}-`;
  for (const char of id) {
    out += /^[A-Za-z0-9-]$/.test(char) ? char : `_${(char.codePointAt(0) ?? 0).toString(16)}_`;
  }
  return out;
}

export interface MorphProps {
  /** The shared name from `morphName`, or null for no boundary (the item's other end has it). */
  name: string | null;
  /** One element: the row's mark or the title. */
  children: ReactNode;
}

/** A boundary that shares `name` under the class `rp-morph`; with no name, just the children. */
export function Morph({ name, children }: MorphProps) {
  if (name === null) return <>{children}</>;
  return (
    <ViewTransition name={name} share="rp-morph" default="none">
      {children}
    </ViewTransition>
  );
}
