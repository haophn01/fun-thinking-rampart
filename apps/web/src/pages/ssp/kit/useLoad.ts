import { startTransition, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { apiGet, peekGet, type ResponseSchema } from '../../../api/client';
import { PanelVisit } from './panelVisit';

export interface Loaded<T> {
  /** `null` until the first load answers. */
  data: T | null;
  failed: boolean;
  reload: () => Promise<void>;
  /** Puts a value in place without a request, such as the answer to a save. */
  replace: (data: T) => void;
}

/**
 * Loads one GET on mount, and again each time the enclosing SSP panel is shown again
 * (`PanelVisit`). A failed reload keeps the data it had; only a first load shows the error.
 */
export function useLoad<T>(path: string, schema: ResponseSchema<T>): Loaded<T> {
  // An answer still in the read cache shows at once; the load below brings it up to date.
  const [data, setData] = useState<T | null>(() => peekGet(path, schema) ?? null);
  const [failed, setFailed] = useState(false);
  // Each load (and each replace) bumps this; an answer from an older load, or after unmount, is dropped.
  const latest = useRef(0);
  // True once any data is in place, by a load or a replace.
  // A first render from the read cache does not count: the load on arrival still lands plainly,
  // so a page change is never followed by a second, list-level animation.
  const shown = useRef(false);
  const reload = useCallback(async () => {
    latest.current += 1;
    const run = latest.current;
    const body = await apiGet(path, schema).then(
      (value) => value,
      () => null,
    );
    if (run !== latest.current) return;
    if (body !== null) {
      // The first answer arrives plainly, so a list's first rows fade in nothing. A reload after
      // that is set inside a transition, so an added row eases in and a removed one eases out.
      if (shown.current) {
        startTransition(() => {
          setData(body);
        });
      } else {
        setData(body);
      }
      shown.current = true;
    }
    setFailed(body === null);
  }, [path, schema]);
  const replace = useCallback((value: T) => {
    latest.current += 1;
    shown.current = true;
    setData(value);
    setFailed(false);
  }, []);
  useEffect(() => {
    // reload() sets state only after its request answers, never synchronously.
    void reload();
    return () => {
      latest.current += 1;
    };
  }, [reload]);
  // A panel shown again re-reads what may have changed while it was hidden. The first value
  // is the mount's own load above.
  const visit = useContext(PanelVisit);
  const seenVisit = useRef(visit);
  useEffect(() => {
    if (seenVisit.current === visit) return;
    seenVisit.current = visit;
    void reload();
  }, [visit, reload]);
  return { data, failed, reload, replace };
}
