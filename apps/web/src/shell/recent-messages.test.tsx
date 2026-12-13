import { act, render, renderHook, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthedApp } from '../App';
import { clearMessages, say, useRecentMessages } from '../look/messages';
import { RecentMessages } from './RecentMessages';

/*
 * The Recent area (sprint responsive, M1): under the masthead, inside it, only while Recent
 * holds a message. It never speaks (the inline message already did) and empties when the
 * signed-in user changes or signs out.
 */

// The Dashboard is stubbed: this file tests the masthead, not the dashboard's api calls.
vi.mock('../pages/dashboard/DashboardPage', () => ({
  DashboardPage: () => <h1>Dashboard</h1>,
}));

function recentCount(): number {
  const { result, unmount } = renderHook(() => useRecentMessages());
  const count = result.current.length;
  unmount();
  return count;
}

afterEach(() => {
  act(() => {
    clearMessages();
  });
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('recent messages', () => {
  it('the Recent area', async () => {
    const user = userEvent.setup();
    const { container } = render(<RecentMessages userId="u-1" />);
    // No messages: no area at all.
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByText('RECENT')).not.toBeInTheDocument();

    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 13, 8, 4));
    act(() => {
      say({ tone: 'done', text: 'Saved.', where: 'Evidence · Access policy' });
    });
    vi.setSystemTime(new Date(2026, 11, 13, 14, 7));
    act(() => {
      say({ tone: 'problem', text: 'Couldn’t remove the laptop.', where: 'SSP · Assets' });
      say({ tone: 'problem', text: 'Couldn’t remove the laptop.', where: 'SSP · Assets' });
    });
    vi.useRealTimers();

    const area = screen.getByRole('region', { name: 'Recent' });
    expect(within(area).getByText('RECENT')).toBeInTheDocument();
    // The newest, with its local time (HH:MM), where and how many times.
    const newest = within(area).getByTestId('recent-newest');
    expect(newest).toHaveTextContent('Couldn’t remove the laptop.');
    expect(newest).toHaveTextContent('14:07');
    expect(newest).toHaveTextContent('SSP · Assets');
    expect(newest).toHaveTextContent('2 times');
    expect(within(newest).getByText('14:07').tagName).toBe('TIME');

    // Show all (N) is a native details with every message, newest first.
    const summary = within(area).getByText('Show all (2)');
    expect(summary.tagName).toBe('SUMMARY');
    const details = summary.closest('details');
    expect(details).not.toBeNull();
    expect(details).not.toHaveAttribute('open');
    await user.click(summary);
    expect(details).toHaveAttribute('open');
    const items = within(details as HTMLElement).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent('Couldn’t remove the laptop.');
    expect(items[0]).toHaveTextContent('14:07');
    expect(items[1]).toHaveTextContent('Saved.');
    expect(items[1]).toHaveTextContent('08:04');
    expect(items[1]).toHaveTextContent('Evidence · Access policy');
    expect(items[1]).not.toHaveTextContent('times');

    // No live region: the inline message already spoke.
    expect(area.closest('[aria-live]')).toBeNull();
    expect(area.querySelector('[aria-live], [role="status"], [role="alert"], [role="log"]')).toBe(
      null,
    );

    // Clear empties it, and the area goes.
    await user.click(within(area).getByRole('button', { name: 'Clear' }));
    expect(container).toBeEmptyDOMElement();
    expect(recentCount()).toBe(0);
  });

  it('the area sits inside the masthead', async () => {
    fakeApi({ 'GET /api/session': () => json(200, signedIn(ADA)) });
    renderApp();
    // The signed-in masthead (the loading frame has a banner of its own).
    await screen.findByRole('button', { name: 'Sign out' });
    const banner = screen.getByRole('banner');
    expect(within(banner).queryByRole('region', { name: 'Recent' })).not.toBeInTheDocument();
    act(() => {
      say({ tone: 'done', text: 'Saved.', where: 'Evidence' });
    });
    expect(within(banner).getByRole('region', { name: 'Recent' })).toHaveTextContent('Saved.');
  });

  it('Recent is cleared when the user changes', async () => {
    // Another user in the same mounted masthead (a held session that changes hands).
    act(() => {
      say({ tone: 'done', text: 'Saved.', where: 'Evidence' });
    });
    const { rerender, unmount } = render(<RecentMessages userId="u-1" />);
    expect(screen.getByRole('region', { name: 'Recent' })).toBeInTheDocument();
    rerender(<RecentMessages userId="u-1" />);
    expect(recentCount()).toBe(1);
    rerender(<RecentMessages userId="u-2" />);
    expect(screen.queryByRole('region', { name: 'Recent' })).not.toBeInTheDocument();
    expect(recentCount()).toBe(0);
    act(() => {
      say({ tone: 'done', text: 'Saved.', where: 'Policies' });
    });
    rerender(<RecentMessages userId={null} />);
    expect(recentCount()).toBe(0);
    act(() => {
      say({ tone: 'done', text: 'Saved.', where: 'Policies' });
    });
    // The masthead leaving (the session ended) empties it too.
    unmount();
    expect(recentCount()).toBe(0);

    // The real path: sign out, then another user signs in.
    const user = userEvent.setup();
    let session: unknown = signedIn(ADA);
    fakeApi({
      'GET /api/session': () => json(200, session),
      'DELETE /api/session': () => {
        session = SIGNED_OUT;
        return json(204);
      },
      'POST /api/session': () => {
        session = signedIn(BEA);
        return json(200, session);
      },
    });
    renderApp();
    await screen.findByText('Ada Admin');
    const banner = screen.getByRole('banner');
    act(() => {
      say({ tone: 'problem', text: 'Couldn’t save.', where: 'Assessment · AC.L2-3.1.1' });
    });
    expect(within(banner).getByRole('region', { name: 'Recent' })).toBeInTheDocument();

    await user.click(within(banner).getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Sign in' })).toBeInTheDocument();
    expect(recentCount()).toBe(0);

    await user.type(screen.getByLabelText('Email'), 'bea@example.com');
    await user.type(screen.getByLabelText('Password'), 'twelve chars');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    await screen.findByText('Bea Contributor');
    const next = screen.getByRole('banner');
    expect(within(next).queryByRole('region', { name: 'Recent' })).not.toBeInTheDocument();
    expect(recentCount()).toBe(0);
  });
});

// ---------- the api at the network boundary ----------

type Handler = () => Response | Promise<Response>;

function json(status: number, body?: unknown) {
  return new Response(body === undefined ? null : JSON.stringify(body), { status });
}

function fakeApi(routes: Record<string, Handler>) {
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string, init: RequestInit = {}) => {
      const key = `${init.method ?? 'GET'} ${input}`;
      const handler =
        routes[key] ??
        (input === '/api/ops/wizard'
          ? () => json(200, { required: false, steps: [], finishedAt: null })
          : input === '/api/health'
            ? () => json(200, { status: 'ok', db: 'ok' })
            : () =>
                json(404, { error: { code: 'not_found', message: 'not_found', requestId: 'r' } }));
      return Promise.resolve(handler());
    }),
  );
}

const ADA = { id: 'u-1', email: 'ada@example.com', displayName: 'Ada Admin', role: 'admin' };
const BEA = {
  id: 'u-2',
  email: 'bea@example.com',
  displayName: 'Bea Contributor',
  role: 'contributor',
};
const SIGNED_OUT = { setupRequired: false, user: null, csrfToken: null };

function signedIn(user: typeof ADA) {
  return { setupRequired: false, user, csrfToken: 'csrf-1' };
}

function renderApp() {
  return render(
    <MemoryRouter initialEntries={['/']}>
      <AuthedApp />
    </MemoryRouter>,
  );
}
