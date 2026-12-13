import { act, configure, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearMessages, useRecentMessages } from '../../look/messages';
import { PoliciesPage } from './PoliciesPage';

/*
 * Policies, responsive (sprint responsive, E1): the page waits with a placeholder, a new policy
 * enters through MotionRow inside a transition, and a failed create shows by the form and in
 * Recent. React's ViewTransition is a marker and startTransition counts, as in the Evidence test.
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

const AT = '2026-11-24T10:00:00.000Z';
const BY = { id: 'u-1', displayName: 'Ada Admin' };

function json(status: number, body?: unknown) {
  return new Response(body === undefined ? null : JSON.stringify(body), { status });
}

function policy(id: string, title: string) {
  return {
    id,
    title,
    description: null,
    requirementIds: [],
    versions: [],
    createdAt: AT,
    createdBy: BY,
    updatedAt: AT,
  };
}

type Handler = (method: string) => Response | Promise<Response>;

function fakeApi(handler: Handler) {
  vi.stubGlobal(
    'fetch',
    vi.fn((_input: string, init: RequestInit = {}) =>
      Promise.resolve(handler(init.method ?? 'GET')),
    ),
  );
}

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
      <PoliciesPage />
      <RecentProbe />
    </MemoryRouter>,
  );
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

describe('policies wait, ease in and say so', () => {
  it('waits with its words at once and outlines after 0.2 s; Retry waits again', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let answer: (response: Response) => void = () => undefined;
    fakeApi(
      () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    );
    const { container } = open();
    const status = screen.getByText('Loading policies…');
    expect(status.parentElement).toHaveAttribute('aria-busy', 'true');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(199);
    });
    expect(container.querySelectorAll('[data-outline]')).toHaveLength(0);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(container.querySelectorAll('[data-outline]')).toHaveLength(3);

    await act(async () => {
      answer(json(500, { error: { code: 'internal_error', message: 'x', requestId: 'r' } }));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByText("Can't load policies")).toBeVisible();
    await act(async () => {
      screen.getByRole('button', { name: 'Retry' }).click();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByText('Loading policies…').parentElement).toHaveAttribute(
      'aria-busy',
      'true',
    );
    expect(container.querySelectorAll('[data-outline]')).toHaveLength(0);
  });

  it('enters nothing on the first load; a new policy enters through MotionRow inside a transition', async () => {
    const user = userEvent.setup();
    let policies = [policy('p-1', 'Access control policy')];
    fakeApi((method) => {
      if (method === 'POST') {
        policies = [...policies, policy('p-2', 'Zeta policy')];
        return json(201, { item: policy('p-2', 'Zeta policy') });
      }
      return json(200, { items: policies });
    });
    open();
    const row = (await screen.findByText('Access control policy')).closest('li');
    expect(row?.parentElement).toHaveAttribute('data-enter', 'rp-row-in');
    expect(row?.parentElement).toHaveAttribute('data-exit', 'rp-row-out');
    expect(row?.parentElement?.parentElement?.parentElement).toHaveAttribute(
      'data-update',
      'rp-list',
    );
    expect(seen.transitions).toBe(0);

    await user.type(screen.getByLabelText('Title'), 'Zeta policy');
    await user.click(screen.getByRole('button', { name: 'Add policy' }));
    expect(await screen.findByText('Zeta policy')).toBeVisible();
    expect(seen.transitions).toBeGreaterThan(0);
  });

  it('a new version enters inside a transition, and its rows are MotionRows', async () => {
    const user = userEvent.setup();
    const v = (n: number) => ({
      version: n,
      fileName: `p-v${String(n)}.pdf`,
      size: 10,
      sha256: 'a'.repeat(64),
      createdAt: AT,
      createdBy: BY,
    });
    const before = { ...policy('p-1', 'Access control policy'), versions: [v(1)] };
    const after = { ...before, versions: [v(2), v(1)] };
    fakeApi((method) =>
      method === 'POST' ? json(201, { item: after }) : json(200, { items: [before] }),
    );
    open();
    const versions = await screen.findByRole('list', { name: 'Versions' });
    expect(within(versions).getByText('v1').closest('li')?.parentElement).toHaveAttribute(
      'data-enter',
      'rp-row-in',
    );
    expect(seen.transitions).toBe(0);
    await user.upload(screen.getByLabelText('Upload a new version'), new File(['x'], 'p-v2.pdf'));
    expect(await within(versions).findByText('v2')).toBeVisible();
    expect(seen.transitions).toBeGreaterThan(0);
  });

  it('a failed create shows by the form and in Recent', async () => {
    const user = userEvent.setup();
    fakeApi((method) =>
      method === 'POST'
        ? json(400, { error: { code: 'validation_failed', message: 'x', requestId: 'r' } })
        : json(200, { items: [] }),
    );
    open();
    const form = await screen.findByRole('form', { name: 'Add a policy' });
    await user.type(within(form).getByLabelText('Title'), 'Zeta policy');
    await user.click(within(form).getByRole('button', { name: 'Add policy' }));
    expect(await within(form).findByText('The change was not accepted.')).toBeVisible();
    await waitFor(() => {
      expect(
        within(screen.getByRole('list', { name: 'Recent probe' }))
          .getAllByRole('listitem')
          .map((li) => li.textContent),
      ).toEqual(['problem|Policies · New policy|The change was not accepted.']);
    });
  });
});
