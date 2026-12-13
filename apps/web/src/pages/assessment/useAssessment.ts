import {
  assessmentViewSchema,
  objectiveWriteResponseSchema,
  requirementWriteResponseSchema,
  usersResponseSchema,
  type AssessmentView,
  type PatchRequirementRequest,
  type User,
} from '@rampart/api/contract';
import { loadCatalog } from '@rampart/catalog';
import {
  applyWhatIf,
  evaluateAssessment,
  type AssessmentInput,
  type Evaluation,
  type ImplementationLevel,
  type ObjectiveStatus,
} from '@rampart/rules';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, apiGet, apiSend, peekGet } from '../../api/client';
import { toAssessmentInput } from '../../score';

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
  | { status: 'ready'; view: AssessmentView };

const EMPTY_INPUT: AssessmentInput = { objectiveResults: [], implementationLevels: {} };

/**
 * Values shown on screen that the server has not confirmed yet, by objective and by requirement.
 * `undefined` removes an entry.
 */
export interface Unconfirmed {
  statuses: Readonly<Record<string, ObjectiveStatus>>;
  levels: Readonly<Record<string, ImplementationLevel | null>>;
}
const NOTHING: Unconfirmed = { statuses: {}, levels: {} };

type Kind = keyof Unconfirmed;
type ValueOf<K extends Kind> = K extends 'statuses' ? ObjectiveStatus : ImplementationLevel | null;

function setEntry<K extends Kind>(
  current: Unconfirmed,
  kind: K,
  id: string,
  value: ValueOf<K> | undefined,
): Unconfirmed {
  const record = current[kind] as Readonly<Record<string, ValueOf<K>>>;
  if (value === undefined) {
    if (!(id in record)) return current;
    const rest = Object.fromEntries(Object.entries(record).filter(([key]) => key !== id));
    return { ...current, [kind]: rest };
  }
  if (id in record && record[id] === value) return current;
  return { ...current, [kind]: { ...record, [id]: value } };
}

/**
 * What the score counts on top of the saved input: what the controls on screen show, and what a
 * control that left the screen with its save still out showed last. Values equal to the saved
 * ones are dropped, so an empty result means "as saved".
 */
function unconfirmedChanges(saved: AssessmentInput, shown: Unconfirmed) {
  const savedStatus = new Map(saved.objectiveResults.map((r) => [r.objectiveId, r.status]));
  const statuses: Record<string, ObjectiveStatus> = {};
  for (const [id, status] of Object.entries(shown.statuses)) {
    if ((savedStatus.get(id) ?? 'not_assessed') !== status) statuses[id] = status;
  }
  const levels: Record<string, ImplementationLevel | null> = {};
  for (const [id, level] of Object.entries(shown.levels)) {
    if ((saved.implementationLevels[id] ?? null) !== level) levels[id] = level;
  }
  return { statuses, levels };
}

export interface AssessmentState {
  load: Load;
  /** Re-reads the view and the users. */
  retry: () => void;
  users: readonly User[];
  /** The saved input, with the values not yet confirmed applied. */
  input: AssessmentInput;
  /** The saved evaluation: the server's, or the local one while a change is unconfirmed. */
  evaluation: Evaluation | null;
  /** The stored status of an objective. */
  statusOf: (objectiveId: string) => ObjectiveStatus;
  noteOf: (objectiveId: string) => string | null;
  /** True while a note write for this objective is out. */
  isNoteSaving: (objectiveId: string) => boolean;
  /** True while a text or owner write for this requirement is out. */
  isPatching: (requirementId: string) => boolean;
  /** Saves a status (with `note`, the stored note) and resolves with the stored status. */
  sendStatus: (
    objectiveId: string,
    status: ObjectiveStatus,
    note: string | null,
  ) => Promise<ObjectiveStatus>;
  /** Saves a level and resolves with the stored level. */
  sendLevel: (
    requirementId: string,
    level: ImplementationLevel | null,
  ) => Promise<ImplementationLevel | null>;
  /** Saves a note with the stored status; rejects when it was not saved. */
  saveNote: (objectiveId: string, note: string | null) => Promise<void>;
  /** Saves text or the owner; rejects when it was not saved. */
  patchRequirement: (requirementId: string, body: PatchRequirementRequest) => Promise<void>;
  /** A control on screen tells the score what it shows (`undefined` when it leaves). */
  showStatus: (objectiveId: string, status: ObjectiveStatus | undefined) => void;
  showLevel: (requirementId: string, level: ImplementationLevel | null | undefined) => void;
}

/** Loads the assessment view and users, and writes objective and requirement changes. */
export function useAssessment(): AssessmentState {
  // A view still in the read cache shows at once; the load below brings it up to date.
  const [load, setLoad] = useState<Load>(() => {
    const cached = peekGet('/api/assessment', assessmentViewSchema);
    return cached === undefined ? { status: 'loading' } : { status: 'ready', view: cached };
  });
  const [users, setUsers] = useState<readonly User[]>(
    () => peekGet('/api/users', usersResponseSchema)?.users ?? [],
  );
  const [attempt, setAttempt] = useState(0);
  // What the instant controls on screen show.
  const [shown, setShown] = useState<Unconfirmed>(NOTHING);
  const [noteSaving, setNoteSaving] = useState<ReadonlySet<string>>(new Set());
  const [patching, setPatching] = useState<ReadonlySet<string>>(new Set());
  /*
   * Writes that overlap may answer out of order, so the last answer's evaluation can miss a write
   * the server took after it. While writes overlap, the score is worked out here from the stored
   * rows instead (the same rules as the api's).
   */
  const writes = useRef({ out: 0, overlapped: false });
  /*
   * Instant saves still out, by control (`statuses:<id>` or `levels:<id>`). Another requirement
   * opens while a save is out, so its control can leave first: the score keeps the value it
   * showed until every save of that control has settled.
   */
  const instant = useRef(new Map<string, { out: number; left: boolean }>());
  const view = load.status === 'ready' ? load.view : null;

  useEffect(() => {
    const live = { on: true };
    void (async () => {
      try {
        const next = await apiGet('/api/assessment', assessmentViewSchema);
        if (live.on) setLoad({ status: 'ready', view: next });
      } catch (error) {
        if (live.on) setLoad({ status: 'error', problem: problemOf(error) });
      }
      try {
        const list = await apiGet('/api/users', usersResponseSchema);
        if (live.on) setUsers(list.users);
      } catch {
        // Without the list, the owner Select offers Unassigned and the current owner only.
      }
    })();
    return () => {
      live.on = false;
    };
  }, [attempt]);

  const saved = useMemo(() => (view ? toAssessmentInput(view) : EMPTY_INPUT), [view]);
  const changes = useMemo(() => unconfirmedChanges(saved, shown), [saved, shown]);
  const unchanged =
    Object.keys(changes.statuses).length === 0 && Object.keys(changes.levels).length === 0;

  const input = useMemo(
    () =>
      unchanged
        ? saved
        : applyWhatIf(loadCatalog(), saved, {
            objectiveStatuses: changes.statuses,
            implementationLevels: changes.levels,
          }),
    [saved, changes, unchanged],
  );

  const evaluation = useMemo(() => {
    if (!view) return null;
    return unchanged ? view.evaluation : evaluateAssessment(loadCatalog(), input);
  }, [view, unchanged, input]);

  const statusOf = useCallback(
    (objectiveId: string): ObjectiveStatus =>
      view?.objectiveResults.find((r) => r.objectiveId === objectiveId)?.status ?? 'not_assessed',
    [view],
  );
  const noteOf = useCallback(
    (objectiveId: string) =>
      view?.objectiveResults.find((r) => r.objectiveId === objectiveId)?.note ?? null,
    [view],
  );

  /** Runs one write, counting the writes that are out at the same time. */
  const tracked = useCallback(async <R>(run: (trusted: () => boolean) => Promise<R>) => {
    const count = writes.current;
    if (count.out > 0) count.overlapped = true;
    count.out += 1;
    try {
      return await run(() => !count.overlapped);
    } finally {
      count.out -= 1;
      if (count.out === 0) count.overlapped = false;
    }
  }, []);

  /** Puts an answer's row into the view, with the server's evaluation when it can be trusted. */
  const adopt = useCallback(
    (merge: (view: AssessmentView) => AssessmentView, evaluation: Evaluation, trusted: boolean) => {
      setLoad((current) => {
        if (current.status !== 'ready') return current;
        const merged = merge(current.view);
        return {
          status: 'ready',
          view: {
            ...merged,
            evaluation: trusted
              ? evaluation
              : evaluateAssessment(loadCatalog(), toAssessmentInput(merged)),
          },
        };
      });
    },
    [],
  );

  const putObjective = useCallback(
    (objectiveId: string, status: ObjectiveStatus, note: string | null) =>
      tracked(async (trusted) => {
        const response = await apiSend(
          'PUT',
          `/api/assessment/objectives/${encodeURIComponent(objectiveId)}`,
          { status, note },
          objectiveWriteResponseSchema,
        );
        adopt(
          (current) => {
            const rows = current.objectiveResults;
            const exists = rows.some((r) => r.objectiveId === objectiveId);
            return {
              ...current,
              objectiveResults: exists
                ? rows.map((r) => (r.objectiveId === objectiveId ? response.objectiveResult : r))
                : [...rows, response.objectiveResult],
            };
          },
          response.evaluation,
          trusted(),
        );
        return response.objectiveResult;
      }),
    [tracked, adopt],
  );

  const patch = useCallback(
    (requirementId: string, body: PatchRequirementRequest) =>
      tracked(async (trusted) => {
        const response = await apiSend(
          'PATCH',
          `/api/assessment/requirements/${encodeURIComponent(requirementId)}`,
          body,
          requirementWriteResponseSchema,
        );
        adopt(
          (current) => {
            const rows = current.requirementStates;
            const exists = rows.some((r) => r.requirementId === requirementId);
            return {
              ...current,
              requirementStates: exists
                ? rows.map((r) =>
                    r.requirementId === requirementId ? response.requirementState : r,
                  )
                : [...rows, response.requirementState],
            };
          },
          response.evaluation,
          trusted(),
        );
        return response.requirementState;
      }),
    [tracked, adopt],
  );

  /** Runs one instant save of a control, counting it as out until it settles. */
  const instantly = useCallback(async <R>(kind: Kind, id: string, run: () => Promise<R>) => {
    const key = `${kind}:${id}`;
    const controls = instant.current;
    const entry = controls.get(key) ?? { out: 0, left: false };
    controls.set(key, entry);
    entry.out += 1;
    try {
      return await run();
    } finally {
      entry.out -= 1;
      // A change waiting in the control is sent in the same run of promise jobs that takes this
      // answer, so the check waits for the next task, when that send is counted.
      setTimeout(() => {
        if (entry.out > 0 || controls.get(key) !== entry) return;
        controls.delete(key);
        if (entry.left) setShown((current) => setEntry(current, kind, id, undefined));
      }, 0);
    }
  }, []);

  const sendStatus = useCallback(
    (objectiveId: string, status: ObjectiveStatus, note: string | null) =>
      instantly(
        'statuses',
        objectiveId,
        async () => (await putObjective(objectiveId, status, note)).status,
      ),
    [instantly, putObjective],
  );

  const sendLevel = useCallback(
    (requirementId: string, level: ImplementationLevel | null) =>
      instantly(
        'levels',
        requirementId,
        async () =>
          (await patch(requirementId, { implementationLevel: level })).implementationLevel,
      ),
    [instantly, patch],
  );

  const saveNote = useCallback(
    async (objectiveId: string, note: string | null) => {
      setNoteSaving((current) => new Set(current).add(objectiveId));
      try {
        await putObjective(objectiveId, statusOf(objectiveId), note);
      } finally {
        setNoteSaving((current) => {
          const rest = new Set(current);
          rest.delete(objectiveId);
          return rest;
        });
      }
    },
    [putObjective, statusOf],
  );

  const patchRequirement = useCallback(
    async (requirementId: string, body: PatchRequirementRequest) => {
      setPatching((current) => new Set(current).add(requirementId));
      try {
        await patch(requirementId, body);
      } finally {
        setPatching((current) => {
          const rest = new Set(current);
          rest.delete(requirementId);
          return rest;
        });
      }
    },
    [patch],
  );

  /** A control shows a value, or leaves (`undefined`): its value stays while a save is out. */
  const show = useCallback(<K extends Kind>(kind: K, id: string, value: ValueOf<K> | undefined) => {
    const entry = instant.current.get(`${kind}:${id}`);
    if (entry) entry.left = value === undefined;
    if (value === undefined && entry) return;
    setShown((current) => setEntry(current, kind, id, value));
  }, []);
  const showStatus = useCallback(
    (objectiveId: string, status: ObjectiveStatus | undefined) => {
      show('statuses', objectiveId, status);
    },
    [show],
  );
  const showLevel = useCallback(
    (requirementId: string, level: ImplementationLevel | null | undefined) => {
      show('levels', requirementId, level);
    },
    [show],
  );

  return {
    load,
    retry: useCallback(() => {
      setLoad({ status: 'loading' });
      setAttempt((n) => n + 1);
    }, []),
    users,
    input,
    evaluation,
    statusOf,
    noteOf,
    isNoteSaving: (objectiveId) => noteSaving.has(objectiveId),
    isPatching: (requirementId) => patching.has(requirementId),
    sendStatus,
    sendLevel,
    saveNote,
    patchRequirement,
    showStatus,
    showLevel,
  };
}
