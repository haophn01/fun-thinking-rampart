import { startTransition, useState } from 'react';
import { act, render, renderHook, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import { UNDONE_TEXT, undoneText, useInstantSave } from './instant';
import { clearMessages, useRecentMessages, type Message } from './messages';
import { SAVED_TEXT, SaveMark } from './SaveMark';

/*
 * Instant saves (sprint responsive, M1): a change shows at once, one request goes at a time
 * (the latest change wins), and a failure puts the last confirmed value back in plain words,
 * by the control and in Recent.
 */

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}

function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

/** A fake `send`: each call waits until the test answers it. */
function fakeSend<T>() {
  const calls: { next: T; answer: Deferred<T> }[] = [];
  const send = vi.fn((next: T) => {
    const answer = deferred<T>();
    calls.push({ next, answer });
    return answer.promise;
  });
  return { send, calls };
}

/** Answers one fake request, then lets every promise waiting on it run. */
async function answer<T>(call: { answer: Deferred<T> } | undefined, value: T) {
  await act(async () => {
    call?.answer.resolve(value);
    await new Promise((done) => setTimeout(done, 0));
  });
}

/** Fails one fake request, then lets every promise waiting on it run. */
async function refuse(call: { answer: Deferred<unknown> } | undefined, error: unknown) {
  await act(async () => {
    call?.answer.reject(error);
    await new Promise((done) => setTimeout(done, 0));
  });
}

function recent(): readonly Message[] {
  const { result, unmount } = renderHook(() => useRecentMessages());
  const list = result.current;
  unmount();
  return list;
}

/** A switch as a page would use it: the value, and the SaveMark beside it. */
function Switch({
  send,
  confirmed = false,
}: {
  send: (next: boolean) => Promise<boolean>;
  confirmed?: boolean;
}) {
  const save = useInstantSave(confirmed, send, 'Settings · Refuse files');
  return (
    <div>
      <button
        type="button"
        role="switch"
        aria-checked={save.value}
        onClick={() => {
          save.change(!save.value);
        }}
      >
        Refuse
      </button>
      <span data-testid="state">{save.state}</span>
      <SaveMark state={save.state} problem={save.problem} />
    </div>
  );
}

const LOCKED = new ApiError({
  status: 423,
  code: 'session_locked',
  message: 'Rampart locked after a quiet spell. Unlock it, then try again.',
});

afterEach(() => {
  act(() => {
    clearMessages();
  });
});

describe('instant saves', () => {
  it('an instant change saves, or is undone with plain words', async () => {
    const user = userEvent.setup();
    const { send, calls } = fakeSend<boolean>();
    const { container } = render(<Switch send={send} />);
    const toggle = screen.getByRole('switch');
    const mark = container.querySelector('[aria-live="polite"]');
    expect(mark).not.toBeNull();
    expect(mark).toBeEmptyDOMElement();
    expect(screen.getByTestId('state')).toHaveTextContent('idle');

    // It shows before the answer; while saving the mark says nothing.
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    expect(calls.map((c) => c.next)).toEqual([true]);
    expect(screen.getByTestId('state')).toHaveTextContent('saving');
    expect(mark).toBeEmptyDOMElement();

    // Success: the server's answer is confirmed, and "Saved ✓" shows.
    await answer(calls[0], true);
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('state')).toHaveTextContent('saved');
    expect(mark).toHaveTextContent(SAVED_TEXT);
    expect(SAVED_TEXT).toBe('Saved ✓');

    // ...until the next change.
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(mark).toBeEmptyDOMElement();

    // Failure: back to the confirmed value, with UNDONE_TEXT and the api's words.
    await refuse(calls[1], LOCKED);
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('state')).toHaveTextContent('failed');
    const problem = `${UNDONE_TEXT} ${LOCKED.message}`;
    expect(mark).toHaveTextContent(problem);
    expect(recent()[0]).toMatchObject({
      tone: 'problem',
      text: problem,
      where: 'Settings · Refuse files',
    });

    // A network error is a failure too, and has no api words of its own to add.
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(mark).toBeEmptyDOMElement();
    await refuse(
      calls[2],
      new ApiError({
        status: 0,
        code: 'network_error',
        message: 'The request could not reach the API.',
      }),
    );
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    expect(mark).toHaveTextContent(UNDONE_TEXT);
    expect(mark?.textContent).toBe(UNDONE_TEXT);
    expect(recent()[0]?.text).toBe(UNDONE_TEXT);

    // Any other throw (not an ApiError) is the plain undo alone.
    await user.click(toggle);
    await refuse(calls[3], new TypeError('Failed to fetch'));
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    expect(mark?.textContent).toBe(UNDONE_TEXT);

    // An answer the client couldn't read has no api words either.
    expect(
      undoneText(new ApiError({ status: 200, code: 'invalid_response', message: 'Bad shape' })),
    ).toBe(UNDONE_TEXT);
  });

  it('the server answer is what is kept', async () => {
    // The page's data reloads: the hook follows the new confirmed value.
    const { send, calls } = fakeSend<number>();
    const { result, rerender } = renderHook(
      ({ confirmed }) => useInstantSave(confirmed, send, 'Assessment · level'),
      { initialProps: { confirmed: 1 } },
    );
    expect(result.current.value).toBe(1);
    rerender({ confirmed: 2 });
    expect(result.current.value).toBe(2);

    // The server may answer with something else than was sent: its answer is kept.
    act(() => {
      result.current.change(5);
    });
    expect(result.current.value).toBe(5);
    await answer(calls[0], 4);
    expect(result.current.value).toBe(4);
    expect(result.current.state).toBe('saved');
    expect(result.current.problem).toBeNull();

    // Undone after a failure goes back to that answer, not to the first value.
    act(() => {
      result.current.change(9);
    });
    await refuse(calls[1], new Error('boom'));
    expect(result.current.value).toBe(4);
    expect(result.current.problem).toBe(UNDONE_TEXT);

    // A new change clears the old problem.
    act(() => {
      result.current.change(7);
    });
    expect(result.current.problem).toBeNull();
    expect(result.current.state).toBe('saving');

    // Another control's save is its own: while this one waits, the other's failure moves its
    // value back at once, with its mark.
    const other = fakeSend<boolean>();
    const { result: second } = renderHook(() => useInstantSave(false, other.send, 'Other'));
    act(() => {
      second.current.change(true);
    });
    await refuse(other.calls[0], LOCKED);
    expect(second.current.value).toBe(false);
    expect(result.current.value).toBe(7);
    expect(second.current.state).toBe('failed');
    expect(second.current.problem).toBe(`${UNDONE_TEXT} ${LOCKED.message}`);
    await answer(calls[2], 7);
    expect(result.current.value).toBe(7);
    expect(second.current.value).toBe(false);
  });

  it('a save still out holds no other update made in a transition', async () => {
    // The router runs every navigation in a transition: one must open while a save is out.
    const { send, calls } = fakeSend<boolean>();
    function Page() {
      const [path, setPath] = useState('/assessment?req=1');
      const link = (to: string) => (
        <button
          type="button"
          onClick={() => {
            startTransition(() => {
              setPath(to);
            });
          }}
        >
          {to}
        </button>
      );
      return (
        <div>
          <span data-testid="path">{path}</span>
          {link('/assessment?req=2')}
          {link('/policies')}
          <Switch send={send} />
        </div>
      );
    }
    const user = userEvent.setup();
    render(<Page />);
    await user.click(screen.getByRole('switch'));
    expect(calls).toHaveLength(1);

    await user.click(screen.getByRole('button', { name: '/assessment?req=2' }));
    await act(async () => {
      await new Promise((done) => setTimeout(done, 0));
    });
    expect(screen.getByTestId('path')).toHaveTextContent('/assessment?req=2');
    // The switch still shows the change, and still waits for its answer.
    expect(screen.getByRole('switch')).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('state')).toHaveTextContent('saving');

    await answer(calls[0], true);
    expect(screen.getByTestId('state')).toHaveTextContent('saved');

    // A save that never answers holds nothing either.
    await user.click(screen.getByRole('switch'));
    await user.click(screen.getByRole('button', { name: '/policies' }));
    await act(async () => {
      await new Promise((done) => setTimeout(done, 0));
    });
    expect(screen.getByTestId('path')).toHaveTextContent('/policies');
    expect(screen.getByRole('switch')).toHaveAttribute('aria-checked', 'false');
    await refuse(calls[1], LOCKED);
    expect(screen.getByRole('switch')).toHaveAttribute('aria-checked', 'true');
  });

  it('a control that comes back while its save is out shows it and hears the answer', async () => {
    const { send, calls } = fakeSend<number>();
    const where = 'Assessment · AC.L2-3.1.1';
    const first = renderHook(() => useInstantSave(0, send, where));
    act(() => {
      first.result.current.change(1);
    });
    act(() => {
      first.result.current.change(2);
    });
    first.unmount();

    // Back before the answer: the change still out shows, and the new change waits its turn.
    const back = renderHook(() => useInstantSave(0, send, where));
    expect(back.result.current.value).toBe(2);
    expect(back.result.current.state).toBe('saving');
    act(() => {
      back.result.current.change(3);
    });
    expect(send).toHaveBeenCalledTimes(1);
    await answer(calls[0], 1);
    expect(calls.map((c) => c.next)).toEqual([1, 3]);
    expect(back.result.current.value).toBe(3);
    await answer(calls[1], 3);
    expect(back.result.current.value).toBe(3);
    expect(back.result.current.state).toBe('saved');

    // Another control is not held by it.
    const other = fakeSend<number>();
    const elsewhere = renderHook(() => useInstantSave(0, other.send, 'Assessment · other'));
    act(() => {
      back.result.current.change(4);
    });
    act(() => {
      elsewhere.result.current.change(5);
    });
    expect(other.send).toHaveBeenCalledTimes(1);
    back.unmount();
    await refuse(calls[2], LOCKED);
    await answer(other.calls[0], 5);

    // Back after the failure: the confirmed value, nothing out, and the failure in Recent.
    const later = renderHook(() => useInstantSave(3, send, where));
    expect(later.result.current.value).toBe(3);
    expect(later.result.current.state).toBe('idle');
    expect(recent()[0]).toMatchObject({ where, text: `${UNDONE_TEXT} ${LOCKED.message}` });
    act(() => {
      later.result.current.change(6);
    });
    expect(send).toHaveBeenCalledTimes(4);
    await answer(calls[3], 6);
    expect(later.result.current.state).toBe('saved');
  });

  it('a send that throws at once is a failure like any other', async () => {
    const send = vi.fn((): Promise<boolean> => {
      throw new Error('no request made');
    });
    const { result } = renderHook(() => useInstantSave(false, send, 'Settings · Refuse files'));
    act(() => {
      result.current.change(true);
    });
    await act(async () => {
      await new Promise((done) => setTimeout(done, 0));
    });
    expect(result.current.value).toBe(false);
    expect(result.current.state).toBe('failed');
    expect(result.current.problem).toBe(UNDONE_TEXT);

    // The hook is not stuck: the next change is sent.
    act(() => {
      result.current.change(true);
    });
    expect(send).toHaveBeenCalledTimes(2);
    await act(async () => {
      await new Promise((done) => setTimeout(done, 0));
    });
  });

  it('changes are sent one at a time, the latest wins', async () => {
    const { send, calls } = fakeSend<number>();
    const { result } = renderHook(() => useInstantSave(0, send, 'Assessment · AC.L2-3.1.1'));

    act(() => {
      result.current.change(1);
    });
    act(() => {
      result.current.change(2);
    });
    act(() => {
      result.current.change(3);
    });
    // One in flight; 2 was replaced by 3 while it waited.
    expect(send).toHaveBeenCalledTimes(1);
    expect(calls[0]?.next).toBe(1);
    expect(result.current.value).toBe(3);

    await answer(calls[0], 1);
    // After the first answers, only the last is sent.
    expect(send).toHaveBeenCalledTimes(2);
    expect(calls[1]?.next).toBe(3);
    expect(result.current.value).toBe(3);
    expect(result.current.state).toBe('saving');

    // Its failure returns to the last confirmed (the first answer), not to the start.
    await refuse(calls[1], LOCKED);
    expect(send).toHaveBeenCalledTimes(2);
    expect(result.current.value).toBe(1);
    expect(result.current.state).toBe('failed');

    // When the one in flight fails, the waiting change is dropped with it: everything since
    // the last confirmed value is undone, and nothing more is sent.
    act(() => {
      result.current.change(5);
    });
    act(() => {
      result.current.change(6);
    });
    expect(send).toHaveBeenCalledTimes(3);
    await refuse(calls[2], LOCKED);
    expect(send).toHaveBeenCalledTimes(3);
    expect(result.current.value).toBe(1);
    expect(result.current.state).toBe('failed');
    expect(recent()).toHaveLength(1);
    expect(recent()[0]?.count).toBe(2);

    // A later change starts afresh.
    act(() => {
      result.current.change(8);
    });
    expect(send).toHaveBeenCalledTimes(4);
    await answer(calls[3], 8);
    expect(result.current.value).toBe(8);
    expect(result.current.state).toBe('saved');
  });

  it('a failure after leaving the page still says so', async () => {
    const errors = vi.spyOn(console, 'error');
    const { send, calls } = fakeSend<boolean>();
    const { result, unmount } = renderHook(() =>
      useInstantSave(false, send, 'Settings · AI drafts'),
    );
    act(() => {
      result.current.change(true);
    });
    unmount();
    await refuse(calls[0], LOCKED);
    expect(recent()[0]).toMatchObject({
      tone: 'problem',
      text: `${UNDONE_TEXT} ${LOCKED.message}`,
      where: 'Settings · AI drafts',
    });
    expect(errors).not.toHaveBeenCalled();

    // A change still waiting when the page was left is the user's last word: it is sent after
    // the one in flight, and its failure reaches Recent too.
    act(() => {
      clearMessages();
    });
    const second = fakeSend<boolean>();
    const left = renderHook(() => useInstantSave(false, second.send, 'Settings · AI drafts'));
    act(() => {
      left.result.current.change(true);
    });
    act(() => {
      left.result.current.change(false);
    });
    left.unmount();
    await answer(second.calls[0], true);
    expect(second.send).toHaveBeenCalledTimes(2);
    expect(second.calls[1]?.next).toBe(false);
    expect(recent()).toHaveLength(0);
    await refuse(second.calls[1], new Error('boom'));
    expect(recent()[0]?.text).toBe(UNDONE_TEXT);
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });
});
