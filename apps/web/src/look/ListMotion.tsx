import { ViewTransition, type ReactNode } from 'react';
import './list-motion.css';

/*
 * List motion (sprint responsive). Each wrapper is a React <ViewTransition> whose class only
 * acts when the change is made inside a transition (`startTransition`); the same change outside
 * one swaps at once, and so does a browser without view transitions. `default="none"` keeps
 * every other commit still, so a row that stays never gets a name of its own. The classes are
 * styled in list-motion.css on the motion tokens.
 */

export interface MotionListProps {
  /** The list's own element (a `<ul>`, `<ol>` or `<table>`): its box eases when a row comes or goes. */
  children: ReactNode;
}

/**
 * A list whose box eases to its new size when a row is added or removed, so a gap closes. A whole
 * list that comes or goes (the first item of its kind, or the last one leaving) fades in and rises
 * 4 px, or fades out, as a row does. A list that mounts with its page animates nothing of its own:
 * React animates only the outermost boundary that enters, here the page's.
 */
export function MotionList({ children }: MotionListProps) {
  return (
    <ViewTransition update="rp-list" enter="rp-row-in" exit="rp-row-out" default="none">
      {children}
    </ViewTransition>
  );
}

export interface MotionRowProps {
  /** The row's own element (a `<li>` or `<tr>`), keyed by the caller. */
  children: ReactNode;
}

/** A row that fades in and rises 4 px when added, and fades out when removed. */
export function MotionRow({ children }: MotionRowProps) {
  return (
    <ViewTransition enter="rp-row-in" exit="rp-row-out" default="none">
      {children}
    </ViewTransition>
  );
}

export interface FilteredListProps {
  /** What the list is filtered by: a new key swaps the whole list as one. */
  filterKey: string;
  children: ReactNode;
}

/**
 * A filtered list. A new `filterKey` remounts the boundary, so the old list fades out and the
 * new one fades in as one; React animates only the outermost boundary that enters or leaves, so
 * no row inside it moves on its own.
 */
export function FilteredList({ filterKey, children }: FilteredListProps) {
  return (
    <ViewTransition key={filterKey} enter="rp-swap-in" exit="rp-swap-out" default="none">
      {children}
    </ViewTransition>
  );
}

export interface OpenBoxProps {
  /** The card's inner box (one element): it eases to its new size when the card opens or shuts. */
  children: ReactNode;
}

/**
 * A card's inner box that eases open and shut (sprint morph). Its class acts only when the open
 * state is set inside a transition; any other commit leaves it still.
 */
export function OpenBox({ children }: OpenBoxProps) {
  return (
    <ViewTransition update="rp-open" default="none">
      {children}
    </ViewTransition>
  );
}
