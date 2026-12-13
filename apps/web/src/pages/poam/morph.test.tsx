import { configure, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthedApp } from '../../App';
import { clearMessages } from '../../look/messages';

/*
 * POA&M cards ease open and shut (sprint morph, C1). These tests use React's real
 * <ViewTransition>. jsdom has no view transitions, so only the browser's side is stubbed:
 * `document.startViewTransition` records which elements React tagged when the old page was
 * snapshotted and again on the new page. React calls it only for a change set inside a
 * transition, so a capture is a transition, and its tags are what a browser would animate.
 */

configure({ asyncUtilTimeout: 5000 });
vi.setConfig({ testTimeout: 20_000 });

const AT = '2026-11-24T10:00:00.000Z';
const ADMIN = { id: 'u-1', email: 'ada@example.com', displayName: 'Ada Admin', role: 'admin' };

function json(status: number, body?: unknown) {
  return new Response(body === undefined ? null : JSON.stringify(body), { status });
}

function item(over: Record<string, unknown> = {}) {
  return {
    id: 'p-1',
    requirementId: 'AC.L2-3.1.7',
    status: 'open',
    plan: 'Replace the VPN module',
    due: '2026-12-01',
    milestones: [],
    owner: null,
    createdAt: AT,
    createdBy: { id: 'u-1', displayName: 'Ada Admin' },
    updatedAt: AT,
    closeout: null,
    requirementStatus: 'met',
    eligibility: { eligible: true },
    daysToDue: 7,
    overdue: false,
    dueAfterDeadline: false,
    readyToClose: true,
    ...over,
  };
}

const OTHER = item({ id: 'p-2', requirementId: 'AC.L2-3.1.1', plan: 'Second plan' });

function fakeApi(write: () => Response) {
  let plan = 'Replace the VPN module';
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string, init: RequestInit = {}) => {
      const method = init.method ?? 'GET';
      if (input === '/api/session')
        return Promise.resolve(json(200, { setupRequired: false, user: ADMIN, csrfToken: 'tok' }));
      if (input === '/api/health') return Promise.resolve(json(200, { status: 'ok', db: 'ok' }));
      if (input === '/api/ops/wizard')
        return Promise.resolve(json(200, { required: false, steps: [], finishedAt: null }));
      if (input === '/api/ops/status')
        return Promise.resolve(json(200, { answer: { kind: 'ok' }, checks: [], details: [] }));
      if (input === '/api/users') return Promise.resolve(json(200, { users: [] }));
      if (input === '/api/poam' && method === 'GET') {
        return Promise.resolve(
          json(200, {
            items: [item({ plan }), OTHER],
            candidates: [],
            closeout: null,
            confirmer: 'organization',
          }),
        );
      }
      const answer = write();
      if (answer.ok) plan = 'A better plan';
      return Promise.resolve(answer);
    }),
  );
}

function mount() {
  return render(
    <MemoryRouter initialEntries={['/poam']}>
      <AuthedApp />
    </MemoryRouter>,
  );
}

// ---- what a browser would be asked to animate ---------------------------------------------------

interface Tag {
  text: string;
  tagName: string;
  className: string;
  element: HTMLElement;
}
let captures: { old: Tag[]; new: Tag[] }[] = [];

function tagged(): Tag[] {
  return [...document.body.querySelectorAll<HTMLElement>('*')]
    .filter((el) => el.style.getPropertyValue('view-transition-name') !== '')
    .map((el) => ({
      text: el.textContent,
      tagName: el.tagName.toLowerCase(),
      className: el.style.getPropertyValue('view-transition-class'),
      element: el,
    }));
}
const only = (tags: Tag[], className: string) =>
  tags.filter((tag) => tag.className.split(/\s+/).includes(className));

beforeEach(() => {
  captures = [];
  clearMessages();
  vi.stubGlobal('CSS', { escape: (value: string) => value });
  Object.assign(document, {
    fonts: { status: 'loaded', ready: Promise.resolve() },
    startViewTransition: ({ update }: { update: () => void }) => {
      const capture = { old: tagged(), new: [] as Tag[] };
      captures.push(capture);
      const done = Promise.resolve().then(() => {
        update();
        capture.new = tagged();
      });
      return {
        ready: done,
        finished: done,
        updateCallbackDone: done,
        types: new Set<string>(),
        skipTransition: () => undefined,
      };
    },
  });
  Object.assign(document.documentElement, { getAnimations: () => [] });
  Object.assign(Element.prototype, {
    animate: () => ({ finished: Promise.resolve(), cancel: () => undefined }),
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  for (const key of ['fonts', 'startViewTransition'] as const)
    Reflect.deleteProperty(document, key);
  Reflect.deleteProperty(document.documentElement, 'getAnimations');
  Reflect.deleteProperty(Element.prototype, 'animate');
});

/** The card (its `<li>`) of a requirement in the open list. */
function card(requirementId: string): HTMLElement {
  const list = screen.getByRole('list', { name: 'POA&M items' });
  const row = within(list)
    .getAllByRole('listitem')
    .find((li) => li.textContent.includes(requirementId));
  if (!row) throw new Error(`no card for ${requirementId}`);
  return row;
}

/**
 * Waits for the next view transition to finish, then checks it eased exactly one box under
 * `rp-open` on the new page: the whole inner content of `requirementId`'s card.
 */
async function easedOnly(before: number, requirementId: string) {
  await waitFor(() => {
    expect(captures.length).toBeGreaterThan(before);
  });
  const capture = captures[captures.length - 1];
  if (!capture) throw new Error('no view transition');
  await waitFor(() => {
    expect(only(capture.new, 'rp-open')).toHaveLength(1);
  });
  const [box] = only(capture.new, 'rp-open');
  const li = card(requirementId);
  // The box is the card's one inner element, holding everything the card shows.
  expect(box?.element.parentElement).toBe(li);
  expect(li.children).toHaveLength(1);
  expect(box?.text).toBe(li.textContent);
  expect(only(capture.old, 'rp-open').some((t) => t.text.includes(requirementId))).toBe(true);
  // The other card is still.
  expect(capture.new.some((t) => t.text.includes('Second plan'))).toBe(false);
}

describe('a POA&M card opens and shuts in a transition', () => {
  it('Edit, Close out, Cancel and a save each change the card inside a transition', async () => {
    const user = userEvent.setup();
    fakeApi(() => json(200, { item: item({ plan: 'A better plan' }) }));
    mount();
    await screen.findByRole('list', { name: 'POA&M items' });
    // The first load animates nothing.
    expect(captures).toEqual([]);

    // Opening Edit.
    let before = captures.length;
    await user.click(within(card('AC.L2-3.1.7')).getByRole('button', { name: 'Edit' }));
    expect(await screen.findByRole('form', { name: 'Edit POA&M item' })).toBeInTheDocument();
    await easedOnly(before, 'AC.L2-3.1.7');

    // Cancel shuts it.
    before = captures.length;
    await user.click(within(card('AC.L2-3.1.7')).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(screen.queryByRole('form', { name: 'Edit POA&M item' })).toBeNull();
    });
    await easedOnly(before, 'AC.L2-3.1.7');

    // Opening Close out.
    before = captures.length;
    await user.click(within(card('AC.L2-3.1.7')).getByRole('button', { name: 'Close out' }));
    expect(await screen.findByRole('form', { name: 'Close out AC.L2-3.1.7' })).toBeInTheDocument();
    await easedOnly(before, 'AC.L2-3.1.7');

    // Cancel shuts that too.
    before = captures.length;
    await user.click(within(card('AC.L2-3.1.7')).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(screen.queryByRole('form', { name: 'Close out AC.L2-3.1.7' })).toBeNull();
    });
    await easedOnly(before, 'AC.L2-3.1.7');

    // A saved edit shuts the panel inside a transition, after the server answered.
    await user.click(within(card('AC.L2-3.1.7')).getByRole('button', { name: 'Edit' }));
    const form = await screen.findByRole('form', { name: 'Edit POA&M item' });
    const plan = within(form).getByLabelText('Plan');
    await user.clear(plan);
    await user.type(plan, 'A better plan');
    before = captures.length;
    await user.click(within(form).getByRole('button', { name: 'Save item' }));
    await waitFor(() => {
      expect(screen.queryByRole('form', { name: 'Edit POA&M item' })).toBeNull();
    });
    expect(card('AC.L2-3.1.7')).toHaveTextContent('A better plan');
    await easedOnly(before, 'AC.L2-3.1.7');
  });

  it('opening another card shuts the first in the same transition', async () => {
    const user = userEvent.setup();
    fakeApi(() => json(200, {}));
    mount();
    await screen.findByRole('list', { name: 'POA&M items' });
    await user.click(within(card('AC.L2-3.1.7')).getByRole('button', { name: 'Edit' }));
    await screen.findByRole('form', { name: 'Edit POA&M item' });
    const before = captures.length;
    await user.click(within(card('AC.L2-3.1.1')).getByRole('button', { name: 'Edit' }));
    await waitFor(() => {
      expect(within(card('AC.L2-3.1.1')).getByRole('form')).toBeInTheDocument();
    });
    expect(within(card('AC.L2-3.1.7')).queryByRole('form')).toBeNull();
    // One panel is open at a time, and the swap was one transition that eased both boxes.
    expect(screen.getAllByRole('form', { name: 'Edit POA&M item' })).toHaveLength(1);
    await waitFor(() => {
      expect(captures.length).toBe(before + 1);
    });
    const capture = captures[before];
    await waitFor(() => {
      expect(only(capture?.new ?? [], 'rp-open')).toHaveLength(2);
    });
  });
});

describe('a failed save keeps the panel open', () => {
  it('shows the message by the form, with no open/shut transition', async () => {
    const user = userEvent.setup();
    fakeApi(() =>
      json(500, {
        error: { code: 'internal_error', message: 'The database is down', requestId: 'r-9' },
      }),
    );
    mount();
    await screen.findByRole('list', { name: 'POA&M items' });
    await user.click(within(card('AC.L2-3.1.7')).getByRole('button', { name: 'Edit' }));
    const form = await screen.findByRole('form', { name: 'Edit POA&M item' });
    await waitFor(() => {
      expect(captures).toHaveLength(1);
    });
    const plan = within(form).getByLabelText('Plan');
    await user.clear(plan);
    await user.type(plan, 'A better plan');
    await user.click(within(form).getByRole('button', { name: 'Save item' }));

    expect(await within(form).findByText('The database is down')).toBeInTheDocument();
    expect(screen.getByRole('form', { name: 'Edit POA&M item' })).toBe(form);
    expect(within(form).getByLabelText('Plan')).toHaveValue('A better plan');
    // Nothing after the Edit click was set inside a transition.
    expect(captures).toHaveLength(1);
  });
});
