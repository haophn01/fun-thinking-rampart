import { useCallback, useEffect, useState } from 'react';
import { ApiError } from '../api/client';
import { say } from './messages';

/*
 * Instant saves (sprint responsive): a status or a switch shows the change at once and saves it
 * behind the scenes. One request goes at a time; a change made while one is out replaces any
 * change still waiting, and goes when the first answers (the latest wins). A failure puts the
 * last confirmed value back and says so in plain words, by the control and in Recent.
 */

export type SaveState = 'idle' | 'saving' | 'saved' | 'failed';

/** What a failed instant save says first; the api's own plain words follow when it has some. */
export const UNDONE_TEXT = "Couldn't save, so your change was undone. Try again.";

/** Codes the api client makes up itself: they carry no words from the api. */
const CLIENT_CODES = new Set(['network_error', 'invalid_response']);

/** `UNDONE_TEXT`, then the api's message when the api answered with one. */
export function undoneText(error: unknown): string {
  if (
    error instanceof ApiError &&
    error.status !== 0 &&
    !CLIENT_CODES.has(error.code) &&
    error.message.trim() !== ''
  ) {
    return `${UNDONE_TEXT} ${error.message}`;
  }
  return UNDONE_TEXT;
}

interface Job<T> {
  next: T;
  send: (next: T) => Promise<T>;
  where: string;
}

/**
 * One control's requests: the one being sent (as the promise of the whole run), the one waiting,
 * the latest change not answered yet, and the control on screen to tell (none once it left).
 */
interface Queue<T> {
  waiting: Job<T> | null;
  running: Promise<void> | null;
  latest: { value: T } | null;
  outcome: Outcome<T> | null;
}

/** What a finished request tells the control on screen. */
interface Outcome<T> {
  saved(answer: T, more: boolean): void;
  failed(text: string): void;
}

/**
 * The requests of each control by its `where`, while any is out or waiting. A control can leave
 * the screen with its save out (another page opens at once) and come back before it is answered:
 * it then shows the change still out, and its next change waits its turn behind it.
 */
const queues = new Map<string, Queue<unknown>>();

function queueFor<T>(where: string): Queue<T> {
  let queue = queues.get(where) as Queue<T> | undefined;
  if (!queue) {
    queue = { waiting: null, running: null, latest: null, outcome: null };
    queues.set(where, queue as Queue<unknown>);
  }
  return queue;
}

function isWaiting<T>(queue: Queue<T>): boolean {
  return queue.waiting !== null;
}

/** Sends the waiting job, then the one that took its place meanwhile, until none waits. */
async function drain<T>(where: string, queue: Queue<T>): Promise<void> {
  try {
    while (queue.waiting !== null) {
      const job = queue.waiting;
      queue.waiting = null;
      try {
        // Always at least one tick, so a `send` that throws at once is a failure like any other.
        const answer = await (async () => job.send(job.next))();
        // Another change may have come in while this one was out.
        const more = isWaiting(queue);
        if (!more) queue.latest = null;
        queue.outcome?.saved(answer, more);
      } catch (error) {
        // Everything since the last confirmed value is undone, so a waiting change goes too.
        queue.waiting = null;
        queue.latest = null;
        const text = undoneText(error);
        // Said even when the page was left: Recent is where it is still seen.
        say({ tone: 'problem', text, where: job.where });
        queue.outcome?.failed(text);
      }
    }
  } finally {
    queue.running = null;
    if (queues.get(where) === queue) queues.delete(where);
  }
}

/**
 * A value that saves the moment it changes. `confirmed` is the value as the server last gave it
 * (a primitive, or an object that keeps its identity until it really changes); `send` saves the
 * next value and resolves with the server's answer; `where` names the control for Recent, such as
 * "Assessment · AC.L2-3.1.1", and is the control's own: one request at a time goes per `where`.
 *
 * `change` shows the value at once: an urgent update of plain state, the change not yet answered
 * on top of the confirmed value. The request goes outside any transition, so nothing else waits
 * for it: React holds every transition while an async one is open, and the router moves to
 * another page in a transition, so a save kept open in one would hold every move until the
 * server answered. On success the server's answer becomes the confirmed value and `state` is
 * `saved` until the next change. On failure (a 423 or a network error included) the value
 * returns to the last confirmed one, and `problem` holds `UNDONE_TEXT` and the api's plain
 * message, also said to Recent. A control that comes back while its save is still out shows the
 * change and hears the answer.
 */
export function useInstantSave<T>(
  confirmed: T,
  send: (next: T) => Promise<T>,
  where: string,
): { value: T; state: SaveState; problem: string | null; change(next: T): void } {
  // The page's value, taken again whenever the page gives a new one (a reload); between those,
  // the server's answers.
  const [given, setGiven] = useState(confirmed);
  const [kept, setKept] = useState(confirmed);
  if (!Object.is(given, confirmed)) {
    setGiven(confirmed);
    setKept(confirmed);
  }
  // The latest change not answered yet (boxed, so any value of T, null included, can be one).
  const [pending, setPending] = useState<{ value: T } | null>(
    () => (queues.get(where) as Queue<T> | undefined)?.latest ?? null,
  );
  const [state, setState] = useState<SaveState>(() => (pending === null ? 'idle' : 'saving'));
  const [problem, setProblem] = useState<string | null>(null);

  // What this control hears of its requests while it is on screen (the setters never change).
  const [outcome] = useState<Outcome<T>>(() => ({
    saved(answer, more) {
      setKept(answer);
      // A change still waiting stays shown until it is answered too.
      if (more) return;
      setPending(null);
      setState('saved');
    },
    failed(text) {
      setPending(null);
      setState('failed');
      setProblem(text);
    },
  }));

  // Answers that land after the control left change no state; a failure still reaches Recent.
  useEffect(() => {
    const queue = queues.get(where) as Queue<T> | undefined;
    if (queue) {
      queue.outcome = outcome;
    } else {
      // A save that was out when this control was drawn has been answered since: the page's
      // value has its answer. Rare (only between drawing and this effect), so a second render
      // is fine.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setPending(null);
      setState((current) => (current === 'saving' ? 'idle' : current));
    }
    return () => {
      const left = queues.get(where);
      if (left?.outcome === outcome) left.outcome = null;
    };
  }, [where, outcome]);

  const change = useCallback(
    (next: T) => {
      const queue = queueFor<T>(where);
      queue.outcome = outcome;
      queue.waiting = { next, send, where };
      queue.latest = { value: next };
      setPending({ value: next });
      setState('saving');
      setProblem(null);
      queue.running ??= drain(where, queue);
    },
    [send, where, outcome],
  );

  return { value: pending === null ? kept : pending.value, state, problem, change };
}
