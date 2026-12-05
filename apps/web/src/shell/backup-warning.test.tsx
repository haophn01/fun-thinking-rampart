import { STATUS_CHECKS, bannedWordsIn, type StatusCheckId } from '@rampart/api/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthedApp } from '../App';

vi.setConfig({ testTimeout: 15_000 });

const BACKUP_LINE = 'Your last backup is more than two days old';

type State = 'go' | 'nogo' | 'na';

function status(backup: State) {
  return {
    answer: { kind: 'ok' },
    checks: STATUS_CHECKS.map((id: StatusCheckId) => ({
      id,
      state: id === 'backup' ? backup : 'go',
      line: id === 'backup' ? BACKUP_LINE : `${id} line`,
      details: [],
    })),
    details: [],
  };
}

function json(body: unknown, code = 200) {
  return new Response(JSON.stringify(body), { status: code });
}

interface Options {
  role?: 'admin' | 'contributor';
  backup?: State | 'fail';
  helper?: { name: string | null; phone: string | null; email: string | null } | null;
}

/** Stubs the signed-in app's calls; returns every path asked. */
function stub({ role = 'contributor', backup = 'nogo', helper = null }: Options = {}) {
  const asked: string[] = [];
  const user = { id: 'u-1', email: 'a@example.com', displayName: 'Ada', role };
  vi.stubGlobal(
    'fetch',
    vi.fn((path: string) => {
      asked.push(path);
      if (path === '/api/session') {
        return Promise.resolve(json({ setupRequired: false, user, csrfToken: 'c' }));
      }
      if (path === '/api/ops/status') {
        return Promise.resolve(
          backup === 'fail'
            ? json({ error: { code: 'internal_error', message: 'x', requestId: 'r' } }, 500)
            : json(status(backup)),
        );
      }
      if (path === '/api/ops/help') return Promise.resolve(json({ helper, links: [] }));
      if (path === '/api/ops/trust') {
        return Promise.resolve(json({ available: false, reason: 'not_installed' }));
      }
      if (path === '/api/ops/wizard') {
        return Promise.resolve(json({ required: false, steps: [], finishedAt: null }));
      }
      return Promise.resolve(json({ status: 'ok', db: 'ok' }));
    }),
  );
  return asked;
}

async function renderApp(path = '/') {
  const view = render(
    <MemoryRouter initialEntries={[path]}>
      <AuthedApp />
    </MemoryRouter>,
  );
  await screen.findByRole('navigation', { name: 'Primary' });
  return view;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('The backup warning', () => {
  it('everyone sees when backups are behind', async () => {
    // A contributor, with a helper: the line and whom to tell.
    const asked = stub({
      role: 'contributor',
      helper: { name: 'Sam Rivera', phone: '555-0100', email: null },
    });
    const view = await renderApp('/');
    const strip = await screen.findByRole('region', { name: 'Backups are behind' });
    expect(strip).toHaveTextContent(BACKUP_LINE);
    expect(strip).toHaveTextContent('Tell Sam Rivera.');
    expect(bannedWordsIn(strip.textContent)).toEqual([]);
    // It stays on every page, and asks once per page load.
    await userEvent.click(screen.getByRole('link', { name: 'Status' }));
    expect(await screen.findByRole('heading', { name: 'Status' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Backups are behind' })).toBeInTheDocument();
    expect(asked.filter((path) => path === '/api/ops/status')).toHaveLength(2);
    // (the Status page asks for itself; the strip asked once)
    view.unmount();

    // An admin sees it too, with a way to the Backups page, and no helper still says whom.
    stub({ role: 'admin', helper: null });
    const admin = await renderApp('/');
    const adminStrip = await screen.findByRole('region', { name: 'Backups are behind' });
    expect(adminStrip).toHaveTextContent('Tell the person who set up Rampart.');
    expect(within(adminStrip).getByRole('link', { name: 'Open Backups' })).toHaveAttribute(
      'href',
      '/backups',
    );
    admin.unmount();
    stub({ role: 'contributor', helper: null });
    const other = await renderApp('/');
    const otherStrip = await screen.findByRole('region', { name: 'Backups are behind' });
    expect(within(otherStrip).queryByRole('link')).not.toBeInTheDocument();
    other.unmount();
  });

  it('stays hidden on GO or —, and when the fetch fails', async () => {
    for (const backup of ['go', 'na', 'fail'] as const) {
      const asked = stub({ backup });
      const view = await renderApp('/');
      await waitFor(() => {
        expect(asked).toContain('/api/ops/status');
      });
      // Let the answer land.
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(screen.queryByRole('region', { name: 'Backups are behind' }), backup).toBeNull();
      expect(asked.filter((path) => path === '/api/ops/status')).toHaveLength(1);
      view.unmount();
    }
  });
});
