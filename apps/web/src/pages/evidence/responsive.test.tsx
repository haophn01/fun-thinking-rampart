import { act, configure, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearMessages, useRecentMessages } from '../../look/messages';
import { EvidencePage } from './EvidencePage';

/*
 * Evidence, responsive (sprint responsive, E1): the page waits with a placeholder, a created item
 * and a new version ease in through MotionRow inside a transition, and a failure or "Saved." stays
 * by its button and lands in Recent. jsdom has no view transitions, so React's ViewTransition is a
 * marker that writes its props on a span, and startTransition counts how often a change was set
 * inside one.
 */

const seen = vi.hoisted(() => ({ transitions: 0 }));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  function MarkedViewTransition({ children, ...props }: Record<string, unknown>) {
    const data: Record<string, unknown> = { 'data-testid': 'view-transition' };
    for (const prop of ['enter', 'exit', 'update', 'default'])
      if (typeof props[prop] === 'string') data[`data-${prop}`] = props[prop];
    return actual.createElement('span', data, children as ReactNode);
  }
  function startTransition(scope: () => void) {
    seen.transitions += 1;
    actual.startTransition(scope);
  }
  return { ...actual, ViewTransition: MarkedViewTransition, startTransition };
});

configure({ asyncUtilTimeout: 5000 });
vi.setConfig({ testTimeout: 15_000 });

const AT = '2026-11-23T10:00:00.000Z';
const HASH = '9f2c41d0b7e3a5c8f61e0d2b94a7c3e41a5b6c7d8e9f00112233445566778899';
const BY = { id: 'u-1', displayName: 'Ada Admin' };

function json(status: number, body?: unknown) {
  return new Response(body === undefined ? null : JSON.stringify(body), { status });
}

function item(id: string, title: string, over: Record<string, unknown> = {}) {
  return {
    id,
    title,
    description: null,
    containsCui: false,
    objectiveIds: [],
    versions: [],
    createdAt: AT,
    createdBy: BY,
    updatedAt: AT,
    ...over,
  };
}

function version(n: number) {
  return {
    kind: 'file',
    version: n,
    fileName: `fw-v${String(n)}.pdf`,
    size: 2048,
    sha256: HASH,
    createdAt: AT,
    createdBy: BY,
  };
}

type Handler = (method: string, path: string) => Response | Promise<Response>;

function fakeApi(handler: Handler) {
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string, init: RequestInit = {}) => {
      if (input === '/api/ops/cui-files')
        return Promise.resolve(json(200, { available: true, on: false, changedAt: null }));
      return Promise.resolve(handler(init.method ?? 'GET', input));
    }),
  );
}

/** Lists what Recent holds, so a test can see what a page said. */
function RecentProbe() {
  const messages = useRecentMessages();
  return (
    <ul aria-label="Recent probe">
      {messages.map((m) => (
        <li key={m.id}>{`${m.tone}|${m.where}|${m.text}`}</li>
      ))}
    </ul>
  );
}

function open() {
  return render(
    <MemoryRouter>
      <EvidencePage />
      <RecentProbe />
    </MemoryRouter>,
  );
}

function recent(): string[] {
  return within(screen.getByRole('list', { name: 'Recent probe' }))
    .queryAllByRole('listitem')
    .map((li) => li.textContent);
}

beforeEach(() => {
  seen.transitions = 0;
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  act(() => {
    clearMessages();
  });
});

describe('evidence waits with a placeholder', () => {
  it('shows its words at once, outlines after 0.2 s, and offers Retry on an error', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let answer: (response: Response) => void = () => undefined;
    let fail = true;
    fakeApi(() =>
      fail
        ? new Promise<Response>((resolve) => {
            answer = resolve;
          })
        : json(200, { items: [] }),
    );
    const { container } = open();

    const status = screen.getByText('Loading…');
    expect(status.parentElement).toHaveAttribute('aria-busy', 'true');
    expect(container.querySelectorAll('[data-outline]')).toHaveLength(0);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(199);
    });
    expect(container.querySelectorAll('[data-outline]')).toHaveLength(0);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(container.querySelectorAll('[data-outline]')).toHaveLength(3);

    // An error replaces the placeholder with today's error and Retry.
    await act(async () => {
      answer(json(500, { error: { code: 'internal_error', message: 'Boom', requestId: 'r-1' } }));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByRole('alert')).toHaveTextContent('Boom');
    expect(container.querySelector('[aria-busy]')).toBeNull();

    // A retry waits again, timed from the retry.
    fail = true;
    await act(async () => {
      screen.getByRole('button', { name: 'Retry' }).click();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByText('Loading…').parentElement).toHaveAttribute('aria-busy', 'true');
    expect(container.querySelectorAll('[data-outline]')).toHaveLength(0);
  });
});

describe('new rows ease in', () => {
  it('enters nothing on the first load, then a created item enters inside a transition', async () => {
    const user = userEvent.setup();
    fakeApi((method) =>
      method === 'POST'
        ? json(201, { item: item('e-2', 'Zeta log') })
        : json(200, { items: [item('e-1', 'Alpha config')] }),
    );
    open();
    expect(await screen.findByText('Alpha config')).toBeVisible();
    // The list sits in one MotionList; each row in a MotionRow that animates only on enter and exit.
    const row = screen.getByText('Alpha config').closest('li');
    expect(row?.parentElement).toHaveAttribute('data-enter', 'rp-row-in');
    expect(row?.parentElement).toHaveAttribute('data-exit', 'rp-row-out');
    expect(row?.parentElement).toHaveAttribute('data-default', 'none');
    expect(row?.parentElement?.parentElement?.parentElement).toHaveAttribute(
      'data-update',
      'rp-list',
    );
    expect(seen.transitions).toBe(0);

    await user.type(screen.getByLabelText('Title'), 'Zeta log');
    await user.click(screen.getByRole('button', { name: 'Create evidence item' }));
    expect(await screen.findByText('Zeta log')).toBeVisible();
    expect(seen.transitions).toBeGreaterThan(0);
  });

  it('a new version enters inside a transition, and its rows are MotionRows', async () => {
    const user = userEvent.setup();
    const one = item('e-1', 'Firewall config', { versions: [version(1)] });
    fakeApi((method, path) =>
      path === '/api/evidence/e-1/versions' && method === 'POST'
        ? json(201, {
            item: item('e-1', 'Firewall config', { versions: [version(2), version(1)] }),
          })
        : json(200, { items: [one] }),
    );
    open();
    await user.click(await screen.findByRole('button', { name: 'Details for Firewall config' }));
    const versions = screen.getByRole('list', { name: 'Versions' });
    expect(within(versions).getByText('Version 1').closest('li')?.parentElement).toHaveAttribute(
      'data-enter',
      'rp-row-in',
    );
    // Opening Details is one transition (the card eases open).
    expect(seen.transitions).toBe(1);

    await user.upload(screen.getByLabelText('Upload a file'), new File(['hello'], 'fw-v2.pdf'));
    expect(await within(versions).findByText('Version 2')).toBeVisible();
    expect(seen.transitions).toBeGreaterThan(1);
  });
});

describe('messages stay by the action and in Recent', () => {
  it('a failed create shows by its form and in Recent, until the next action', async () => {
    const user = userEvent.setup();
    let fail = true;
    fakeApi((method) => {
      if (method !== 'POST') return json(200, { items: [] });
      return fail
        ? json(400, { error: { code: 'validation_failed', message: 'No good', requestId: 'r' } })
        : json(201, { item: item('e-1', 'Alpha config') });
    });
    open();
    const form = await screen.findByRole('form', { name: 'New evidence item' });
    await user.type(within(form).getByLabelText('Title'), 'Alpha config');
    await user.click(within(form).getByRole('button', { name: 'Create evidence item' }));
    expect(await within(form).findByText('No good')).toBeVisible();
    expect(recent()).toEqual(['problem|Evidence · New item|No good']);

    // The next try clears it.
    fail = false;
    await user.click(within(form).getByRole('button', { name: 'Create evidence item' }));
    await waitFor(() => {
      expect(within(form).queryByText('No good')).toBeNull();
    });
  });

  it('a failed link save shows by its picker and in Recent; a saved set shows "Saved." and stays', async () => {
    const user = userEvent.setup();
    let fail = true;
    fakeApi((method) => {
      if (method !== 'PUT') return json(200, { items: [item('e-1', 'Firewall config')] });
      return fail
        ? json(400, {
            error: { code: 'validation_failed', message: 'Unknown objective', requestId: 'r' },
          })
        : json(200, { item: item('e-1', 'Firewall config', { objectiveIds: ['3.1.1[a]'] }) });
    });
    open();
    await user.click(await screen.findByRole('button', { name: 'Details for Firewall config' }));
    const editor = screen.getByRole('group', { name: 'Linked objectives' });
    await user.click(within(editor).getAllByRole('checkbox')[0] as HTMLElement);
    await user.click(within(editor).getByRole('button', { name: 'Save links' }));
    expect(await within(editor).findByText('Unknown objective')).toBeVisible();
    expect(recent()).toEqual(['problem|Evidence · Firewall config · Links|Unknown objective']);

    fail = false;
    await user.click(within(editor).getByRole('button', { name: 'Save links' }));
    expect(await within(editor).findByText('Saved.')).toBeVisible();
    expect(within(editor).queryByText('Unknown objective')).toBeNull();
    expect(recent()[0]).toBe('done|Evidence · Firewall config · Links|Saved.');
    // It stays: nothing times it out.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(within(editor).getByText('Saved.')).toBeVisible();
  });
});
