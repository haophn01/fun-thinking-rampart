import { startTransition, useCallback, useEffect, useOptimistic, useRef, useState } from 'react';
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

/** One hook's requests: the one being sent (as the promise of the whole run) and the one waiting. */
interface Queue<T> {
  waiting: Job<T> | null;
  running: Promise<void> | null;
}

/** What a finished request tells the hook. Called only while the page is still there. */
interface Outcome<T> {
  saved(answer: T, more: boolean): void;
  failed(text: string): void;
}

function isWaiting<T>(queue: Queue<T>): boolean {
  return queue.waiting !== null;
}

/** Sends the waiting job, then the one that took its place meanwhile, until none waits. */
async function drain<T>(queue: Queue<T>, outcome: () => Outcome<T> | null): Promise<void> {
  try {
    while (queue.waiting !== null) {
      const job = queue.waiting;
      queue.waiting = null;
      try {
        // Always at least one tick, so a `send` that throws at once is a failure like any other.
        const answer = await (async () => job.send(job.next))();
        // Another change may have come in while this one was out.
        outcome()?.saved(answer, isWaiting(queue));
      } catch (error) {
        // Everything since the last confirmed value is undone, so a waiting change goes too.
        queue.waiting = null;
        const text = undoneText(error);
        // Said even when the page was left: Recent is where it is still seen.
        say({ tone: 'problem', text, where: job.where });
        outcome()?.failed(text);
      }
    }
  } finally {
    queue.running = null;
  }
}

/**
 * A value that saves the moment it changes. `confirmed` is the value as the server last gave it
 * (a primitive, or an object that keeps its identity until it really changes); `send` saves the
 * next value and resolves with the server's answer; `where` names the control for Recent, such as
 * "Assessment · AC.L2-3.1.1".
 *
 * `change` shows the value at once (`useOptimistic` inside `startTransition`). On success the
 * server's answer becomes the confirmed value and `state` is `saved` until the next change. On
 * failure (a 423 or a network error included) the value returns to the last confirmed one, and
 * `problem` holds `UNDONE_TEXT` and the api's plain message, also said to Recent.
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
  const [value, setOptimistic] = useOptimistic(kept);
  const [state, setState] = useState<SaveState>('idle');
  const [problem, setProblem] = useState<string | null>(null);
  const queue = useRef<Queue<T>>({ waiting: null, running: null });

  // Answers that land after the page was left change no state; a failure still reaches Recent.
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const change = useCallback(
    (next: T) => {
      const current = queue.current;
      current.waiting = { next, send, where };
      setState('saving');
      setProblem(null);
      startTransition(async () => {
        setOptimistic(next);
        // The transition, and so the shown value, lasts until every waiting change is answered.
        current.running ??= drain(current, () =>
          mounted.current
            ? {
                // Urgent, not in a transition: React holds every pending transition together,
                // so a mark set in one would wait for other controls' saves too.
                saved(answer, more) {
                  setKept(answer);
                  if (!more) setState('saved');
                },
                failed(text) {
                  setState('failed');
                  setProblem(text);
                },
              }
            : null,
        );
        await current.running;
      });
    },
    [send, where, setOptimistic],
  );

  return { value, state, problem, change };
}
