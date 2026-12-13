import { useCallback, useMemo, useState, useSyncExternalStore } from 'react';

/*
 * Messages (sprint responsive): an inline message stays by the action that caused it until the
 * next action, and every message also lands in Recent, the masthead's list of what just happened.
 * Recent lives in memory only: a reload empties it. Callers pass plain words only, never a
 * secret, a token or a file's bytes.
 */

export type MessageTone = 'done' | 'problem';

export interface Message {
  id: string;
  tone: MessageTone;
  text: string;
  where: string;
  at: Date;
  count: number;
}

/** Recent keeps at most this many messages; the oldest goes first. */
export const RECENT_LIMIT = 20;

let messages: readonly Message[] = [];
let lastId = 0;
const listeners = new Set<() => void>();

function publish(next: readonly Message[]): void {
  messages = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function snapshot(): readonly Message[] {
  return messages;
}

/**
 * Adds a message to Recent, newest first. The same tone, text and where as the newest adds 1 to
 * its count and takes the new time instead of a second line.
 */
export function say(m: { tone: MessageTone; text: string; where: string }): void {
  const at = new Date();
  const [newest, ...older] = messages;
  if (newest?.tone === m.tone && newest.text === m.text && newest.where === m.where) {
    publish([{ ...newest, at, count: newest.count + 1 }, ...older]);
    return;
  }
  lastId += 1;
  const added: Message = {
    id: `message-${String(lastId)}`,
    tone: m.tone,
    text: m.text,
    where: m.where,
    at,
    count: 1,
  };
  publish([added, ...messages].slice(0, RECENT_LIMIT));
}

/** Empties Recent. */
export function clearMessages(): void {
  if (messages.length > 0) publish([]);
}

/** Recent, newest first. */
export function useRecentMessages(): readonly Message[] {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

/**
 * The inline message for one place (`where`, such as "Evidence · New item"). `show` sets it and
 * says it to Recent; it stays, with no timer, until the next `show` or `clear`. `clear` empties
 * it inline only.
 */
export function useInlineMessage(where: string): {
  message: { tone: MessageTone; text: string } | null;
  show(tone: MessageTone, text: string): void;
  clear(): void;
} {
  const [message, setMessage] = useState<{ tone: MessageTone; text: string } | null>(null);
  const show = useCallback(
    (tone: MessageTone, text: string) => {
      setMessage({ tone, text });
      say({ tone, text, where });
    },
    [where],
  );
  const clear = useCallback(() => {
    setMessage(null);
  }, []);
  return useMemo(() => ({ message, show, clear }), [message, show, clear]);
}
