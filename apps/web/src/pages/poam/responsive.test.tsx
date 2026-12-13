import { configure, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthedApp } from '../../App';
import { clearMessages } from '../../look/messages';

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
    requirementStatus: 'not_met',
    eligibility: { eligible: true },
    daysToDue: 7,
    overdue: false,
    dueAfterDeadline: false,
    readyToClose: false,
    ...over,
  };
}

const CLOSED = item({
  id: 'p-1',
  status: 'closed',
  requirementStatus: 'met',
  closeout: {
    closedOn: '2026-11-24',
    confirmedBy: 'organization',
    c3paoName: null,
    note: null,
    recordedBy: { id: 'u-1', displayName: 'Ada Admin' },
    late: false,
  },
});

interface Api {
  /** What `GET /api/poam` answers: items and candidate requirement IDs. */
  view: () => { items: unknown[]; candidates: string[] };
  /** What a write answers. */
  write: () => Response;
  /** Holds `GET /api/poam` until it resolves. */
  hold?: Promise<void>;
}

function fakeApi(api: Api) {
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
        const { items, candidates } = api.view();
        const body = {
          items,
          candidates: candidates.map((requirementId) => ({
            requirementId,
            eligibility: { eligible: true },
          })),
          closeout: null,
          confirmer: 'organization',
        };
        return (api.hold ?? Promise.resolve()).then(() => json(200, body));
      }
      return Promise.resolve(api.write());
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
}
let captures: { old: Tag[]; new: Tag[] }[] = [];

function tagged(): Tag[] {
  return [...document.body.querySelectorAll<HTMLElement>('*')]
    .filter((el) => el.style.getPropertyValue('view-transition-name') !== '')
    .map((el) => ({
      text: el.textContent,
      tagName: el.tagName.toLowerCase(),
      className: el.style.getPropertyValue('view-transition-class'),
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

describe('POA&M waits with a placeholder', () => {
  it('says Loading… busy at once, then draws outlines after 0.2 s', async () => {
    fakeApi({
      view: () => ({ items: [], candidates: [] }),
      write: () => json(200, {}),
      hold: new Promise<void>(() => undefined),
    });
    const { container } = mount();
    await screen.findByRole('heading', { level: 1, name: 'POA&M' });
    const status = screen.getByText('Loading…');
    expect(status).toHaveAttribute('role', 'status');
    expect(status.parentElement).toHaveAttribute('aria-busy', 'true');
    expect(container.querySelectorAll('[data-outline]')).toHaveLength(0);
    await waitFor(() => {
      expect(container.querySelectorAll('[data-outline]').length).toBeGreaterThan(0);
    });
  });
});

describe('items ease in and out', () => {
  it('a new item enters the open list inside a transition, and the page does not fade', async () => {
    const user = userEvent.setup();
    let saved = false;
    fakeApi({
      view: () => ({
        items: saved
          ? [item(), item({ id: 'p-2', requirementId: 'AC.L2-3.1.1', plan: 'Second plan' })]
          : [item()],
        candidates: saved ? [] : ['AC.L2-3.1.1'],
      }),
      write: () => {
        saved = true;
        return json(200, { item: item({ id: 'p-2' }) });
      },
    });
    mount();
    const list = await screen.findByRole('list', { name: 'POA&M items' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(1);
    expect(captures).toEqual([]);

    const candidates = screen.getByRole('list', { name: 'Candidates' });
    await user.click(within(candidates).getByRole('button', { name: 'Add to POA&M' }));
    const form = await screen.findByRole('form', { name: 'New POA&M item' });
    await user.type(within(form).getByLabelText('Plan'), 'Second plan');
    await user.type(within(form).getByLabelText('Due date'), '2026-12-15');
    await user.click(within(form).getByRole('button', { name: 'Save item' }));

    await waitFor(() => {
      expect(
        within(screen.getByRole('list', { name: 'POA&M items' })).getAllByRole('listitem'),
      ).toHaveLength(2);
    });
    const entered = captures.flatMap((c) => only(c.new, 'rp-row-in'));
    expect(entered.map((t) => t.tagName)).toEqual(['li']);
    expect(entered[0]?.text).toContain('Second plan');
    // The row that stayed has no name of its own.
    expect(
      captures
        .flatMap((c) => [...c.old, ...c.new])
        .some((t) => t.tagName === 'li' && t.text.includes('Replace the VPN')),
    ).toBe(false);
  });

  const ALREADY_CLOSED = {
    ...CLOSED,
    id: 'p-0',
    requirementId: 'AC.L2-3.1.2',
  };
  const STAYS = item({ id: 'p-2', requirementId: 'AC.L2-3.1.1', plan: 'Stays open' });

  async function closeFirst(items: (closed: boolean) => unknown[]) {
    const user = userEvent.setup();
    let closed = false;
    fakeApi({
      view: () => ({ items: items(closed), candidates: [] }),
      write: () => {
        closed = true;
        return json(200, { item: CLOSED });
      },
    });
    mount();
    const list = await screen.findByRole('list', { name: 'POA&M items' });
    await user.click(within(list).getAllByRole('button', { name: 'Close out' })[0] as HTMLElement);
    const form = await screen.findByRole('form', { name: 'Close out AC.L2-3.1.7' });
    await user.type(within(form).getByLabelText('Closed on'), '2026-11-24');
    await user.click(within(form).getByRole('button', { name: 'Record closeout' }));
    await waitFor(() => {
      expect(screen.queryByRole('form', { name: 'Close out AC.L2-3.1.7' })).toBeNull();
    });
  }

  it('a closed item leaves the open list and enters the closed one, inside a transition', async () => {
    const READY = item({ requirementStatus: 'met', readyToClose: true });
    await closeFirst((closed) =>
      closed ? [STAYS, CLOSED, ALREADY_CLOSED] : [READY, STAYS, ALREADY_CLOSED],
    );

    const left = captures.flatMap((c) => only(c.old, 'rp-row-out'));
    const entered = captures.flatMap((c) => only(c.new, 'rp-row-in'));
    expect(left.map((t) => t.tagName)).toEqual(['li']);
    // The open list's box eases too, so the gap closes.
    expect(captures.flatMap((c) => only(c.old, 'rp-list')).map((t) => t.tagName)).toContain('ul');
    expect(left[0]?.text).toContain('AC.L2-3.1.7');
    expect(entered.map((t) => t.tagName)).toEqual(['li']);
    expect(entered[0]?.text).toContain('Closed on 2026-11-24');
    const open = screen.getByRole('list', { name: 'POA&M items' });
    expect(within(open).getAllByRole('listitem')).toHaveLength(1);
    expect(
      within(screen.getByRole('list', { name: 'Closed POA&M items' })).getAllByRole('listitem'),
    ).toHaveLength(2);
  });
});

describe('a list that comes or goes fades', () => {
  const READY = item({ requirementStatus: 'met', readyToClose: true });

  it('closing the last open item fades the open list out and the first closed list in', async () => {
    const user = userEvent.setup();
    let closed = false;
    fakeApi({
      view: () => ({ items: [closed ? CLOSED : READY], candidates: [] }),
      write: () => {
        closed = true;
        return json(200, { item: CLOSED });
      },
    });
    mount();
    const list = await screen.findByRole('list', { name: 'POA&M items' });
    // The first load animates nothing.
    expect(captures).toEqual([]);
    expect(screen.queryByRole('list', { name: 'Closed POA&M items' })).toBeNull();

    await user.click(within(list).getByRole('button', { name: 'Close out' }));
    const form = await screen.findByRole('form', { name: 'Close out AC.L2-3.1.7' });
    await user.type(within(form).getByLabelText('Closed on'), '2026-11-24');
    const before = captures.length;
    await user.click(within(form).getByRole('button', { name: 'Record closeout' }));

    expect(await screen.findByText('No open POA&M items.')).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'POA&M items' })).toBeNull();
    const closedList = screen.getByRole('list', { name: 'Closed POA&M items' });
    expect(within(closedList).getAllByRole('listitem')).toHaveLength(1);

    // Both lists moved inside a transition, each as one: no row moved on its own.
    const after = captures.slice(before);
    await waitFor(() => {
      expect(after.flatMap((c) => only(c.new, 'rp-row-in'))).toHaveLength(1);
    });
    const left = after.flatMap((c) => only(c.old, 'rp-row-out'));
    const entered = after.flatMap((c) => only(c.new, 'rp-row-in'));
    expect(left.map((t) => t.tagName)).toEqual(['ul']);
    expect(left[0]?.text).toContain('Replace the VPN module');
    expect(left[0]?.text).toContain('AC.L2-3.1.7');
    expect(entered.map((t) => t.tagName)).toEqual(['ul']);
    expect(entered[0]?.text).toContain('Closed on 2026-11-24');
    expect(after.flatMap((c) => [...c.old, ...c.new]).some((t) => t.tagName === 'li')).toBe(false);
  });

  it('a list that is there on the first load does not fade in', async () => {
    fakeApi({ view: () => ({ items: [READY, CLOSED], candidates: [] }), write: () => json(200) });
    mount();
    await screen.findByRole('list', { name: 'Closed POA&M items' });
    expect(screen.getByRole('list', { name: 'POA&M items' })).toBeInTheDocument();
    expect(captures).toEqual([]);
  });
});

describe('POA&M says so by the form and in Recent', () => {
  const FAILED = {
    error: { code: 'internal_error', message: 'The database is down', requestId: 'r-9' },
  };

  it('a failed save shows by the form and in Recent', async () => {
    const user = userEvent.setup();
    fakeApi({
      view: () => ({ items: [], candidates: ['AC.L2-3.1.1'] }),
      write: () => json(500, FAILED),
    });
    mount();
    const candidates = await screen.findByRole('list', { name: 'Candidates' });
    await user.click(within(candidates).getByRole('button', { name: 'Add to POA&M' }));
    const form = await screen.findByRole('form', { name: 'New POA&M item' });
    await user.type(within(form).getByLabelText('Plan'), 'A plan');
    await user.type(within(form).getByLabelText('Due date'), '2026-12-15');
    await user.click(within(form).getByRole('button', { name: 'Save item' }));
    expect(await within(form).findByText('The database is down')).toBeInTheDocument();
    expect(await screen.findByTestId('recent-newest')).toHaveTextContent('The database is down');
    expect(screen.getByTestId('recent-newest')).toHaveTextContent('POA&M');
  });

  it('a failed closeout shows by the form and in Recent, and a new try clears it', async () => {
    const user = userEvent.setup();
    let again = false;
    fakeApi({
      view: () => ({
        items: [item({ requirementStatus: 'met', readyToClose: true })],
        candidates: [],
      }),
      write: () =>
        again ? (new Promise<Response>(() => undefined) as unknown as Response) : json(500, FAILED),
    });
    mount();
    const list = await screen.findByRole('list', { name: 'POA&M items' });
    await user.click(within(list).getByRole('button', { name: 'Close out' }));
    const form = await screen.findByRole('form', { name: 'Close out AC.L2-3.1.7' });
    await user.type(within(form).getByLabelText('Closed on'), '2026-11-24');
    await user.click(within(form).getByRole('button', { name: 'Record closeout' }));
    expect(await within(form).findByText('The database is down')).toBeInTheDocument();
    expect(await screen.findByTestId('recent-newest')).toHaveTextContent('The database is down');
    // A new try clears the old words by the form until it answers.
    again = true;
    await user.click(within(form).getByRole('button', { name: 'Record closeout' }));
    await waitFor(() => {
      expect(within(form).queryByText('The database is down')).toBeNull();
    });
  });
});
