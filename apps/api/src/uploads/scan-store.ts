// The virus check store's lists (migration 0005): the states a scan record holds and the places
// a refused upload was going. The store's functions come with their tests.

/** A stored file's last answer from the PC's antivirus. A file with no record is `not_checked`. */
export const SCAN_STATES = ['clean', 'not_checked', 'threat'] as const;
export type ScanState = (typeof SCAN_STATES)[number];

/** Where a refused upload was going, and where a stored file is used. */
export const REFUSED_PLACES = ['evidence', 'policy'] as const;
export type RefusedPlace = (typeof REFUSED_PLACES)[number];
