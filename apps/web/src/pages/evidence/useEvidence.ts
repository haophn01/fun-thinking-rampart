import {
  CUI_FILES_URL,
  cuiFilesResponseSchema,
  evidenceItemResponseSchema,
  evidenceListSchema,
  type AddReferenceRequest,
  type CreateEvidenceRequest,
  type EvidenceItem,
} from '@rampart/api/contract';
import { startTransition, useCallback, useEffect, useState } from 'react';
import { ApiError, apiGet, apiSend, apiUpload, peekGet } from '../../api/client';

/** What the page shows when a call fails: the message and the request ID to quote. */
export interface Problem {
  message: string;
  requestId?: string | undefined;
}

export function problemOf(error: unknown): Problem {
  if (error instanceof ApiError) return { message: error.message, requestId: error.requestId };
  return { message: 'Something went wrong.' };
}

type Load =
  | { status: 'loading' }
  | { status: 'error'; problem: Problem }
  | { status: 'ready'; items: readonly EvidenceItem[] };

/**
 * A write's outcome: the saved item, or the message to show with the api's error code (an empty
 * code when the failure isn't the api's), so an upload can tell a virus-check refusal apart.
 */
export type Outcome =
  { ok: true; item: EvidenceItem } | { ok: false; message: string; code: string };

export interface EvidenceState {
  load: Load;
  /** Whether CUI items take files. A failed or unanswered read of the setting means off. */
  cuiFiles: boolean;
  retry: () => void;
  create: (body: CreateEvidenceRequest) => Promise<Outcome>;
  upload: (id: string, file: File) => Promise<Outcome>;
  addReference: (id: string, body: AddReferenceRequest) => Promise<Outcome>;
  putObjectives: (id: string, objectiveIds: string[]) => Promise<Outcome>;
}

function byTitle(a: EvidenceItem, b: EvidenceItem): number {
  return (
    a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }) ||
    a.createdAt.localeCompare(b.createdAt) ||
    a.id.localeCompare(b.id)
  );
}

/** Loads the evidence list and applies each write's answer to it. */
export function useEvidence(): EvidenceState {
  // A list still in the read cache shows at once; the load below brings it up to date.
  const [load, setLoad] = useState<Load>(() => {
    const cached = peekGet('/api/evidence', evidenceListSchema);
    return cached === undefined ? { status: 'loading' } : { status: 'ready', items: cached.items };
  });
  const [attempt, setAttempt] = useState(0);
  const [cuiFiles, setCuiFiles] = useState(
    () => peekGet(CUI_FILES_URL, cuiFilesResponseSchema)?.on ?? false,
  );

  useEffect(() => {
    const live = { on: true };
    void (async () => {
      try {
        const setting = await apiGet(CUI_FILES_URL, cuiFilesResponseSchema);
        if (live.on) setCuiFiles(setting.on);
      } catch {
        if (live.on) setCuiFiles(false);
      }
    })();
    return () => {
      live.on = false;
    };
  }, []);

  useEffect(() => {
    const live = { on: true };
    void (async () => {
      try {
        const next = await apiGet('/api/evidence', evidenceListSchema);
        if (live.on) setLoad({ status: 'ready', items: next.items });
      } catch (error) {
        if (live.on) setLoad({ status: 'error', problem: problemOf(error) });
      }
    })();
    return () => {
      live.on = false;
    };
  }, [attempt]);

  const retry = useCallback(() => {
    setLoad({ status: 'loading' });
    setAttempt((n) => n + 1);
  }, []);

  /** Puts the answered item into the list (by id), keeping the list's sort order. */
  const adopt = useCallback((item: EvidenceItem, animate: boolean) => {
    const apply = () => {
      setLoad((current) => {
        if (current.status !== 'ready') return current;
        const rest = current.items.filter((i) => i.id !== item.id);
        return { status: 'ready', items: [...rest, item].sort(byTitle) };
      });
    };
    // A new item or a new version is meant to ease in, so it is set inside a transition; the
    // same change outside one simply swaps at once.
    if (animate) startTransition(apply);
    else apply();
  }, []);

  const run = useCallback(
    async (write: () => Promise<{ item: EvidenceItem }>, animate = false): Promise<Outcome> => {
      try {
        const { item } = await write();
        adopt(item, animate);
        return { ok: true, item };
      } catch (error) {
        return {
          ok: false,
          message: problemOf(error).message,
          code: error instanceof ApiError ? error.code : '',
        };
      }
    },
    [adopt],
  );

  return {
    load,
    cuiFiles,
    retry,
    create: (body) =>
      run(() => apiSend('POST', '/api/evidence', body, evidenceItemResponseSchema), true),
    upload: (id, file) =>
      run(
        () =>
          apiUpload(
            `/api/evidence/${encodeURIComponent(id)}/versions`,
            file,
            file.name,
            evidenceItemResponseSchema,
          ),
        true,
      ),
    addReference: (id, body) =>
      run(() =>
        apiSend(
          'POST',
          `/api/evidence/${encodeURIComponent(id)}/references`,
          body,
          evidenceItemResponseSchema,
        ),
      ),
    putObjectives: (id, objectiveIds) =>
      run(() =>
        apiSend(
          'PUT',
          `/api/evidence/${encodeURIComponent(id)}/objectives`,
          { objectiveIds },
          evidenceItemResponseSchema,
        ),
      ),
  };
}
