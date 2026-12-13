import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SessionProvider } from '../../auth/session';
import { StatusPage } from './StatusPage';

vi.setConfig({ testTimeout: 15_000 });

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status });
}

const FAILED = { error: { code: 'internal_error', message: 'x', requestId: 'r' } };
const OK = { answer: { kind: 'ok' }, checks: [], details: [] };

/** `/api/ops/status` answers from `status`; every call waits for `gate` first. */
function stubStatus(status: () => Response, gate: Promise<void> = Promise.resolve()) {
  vi.stubGlobal(
    'fetch',
    vi.fn((path: string) => {
      if (path === '/api/session') {
        return Promise.resolve(
          json({
            setupRequired: false,
            user: { id: 'u-1', email: 'a@example.com', displayName: 'Ada', role: 'admin' },
            csrfToken: 'c',
          }),
        );
      }
      return gate.then(status);
    }),
  );
}

function renderStatus() {
  return render(
    <SessionProvider>
      <MemoryRouter initialEntries={['/status']}>
        <StatusPage />
      </MemoryRouter>
    </SessionProvider>,
  );
}

const outlines = (root: HTMLElement) => root.querySelectorAll('[data-outline]');

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Status waits with a placeholder', () => {
  it('says Loading… busy at once, draws outlines only after 0.2 s, and the answer replaces them', async () => {
    let open: () => void = () => undefined;
    stubStatus(
      () => json(OK),
      new Promise<void>((resolve) => {
        open = resolve;
      }),
    );
    const { container } = renderStatus();
    const status = await screen.findByRole('status');
    expect(status).toHaveTextContent('Loading…');
    expect(status.parentElement).toHaveAttribute('aria-busy', 'true');
    expect(outlines(container)).toHaveLength(0);
    await waitFor(() => {
      expect(outlines(container).length).toBeGreaterThan(0);
    });
    open();
    expect(await screen.findByRole('region', { name: /ALL OK/ })).toBeInTheDocument();
    expect(container.querySelector('[aria-busy="true"]')).toBeNull();
    expect(outlines(container)).toHaveLength(0);
  });

  it('a failed first load still shows its words and Retry, and Retry waits again', async () => {
    let fail = true;
    stubStatus(() => (fail ? json(FAILED, 500) : json(OK)));
    const { container } = renderStatus();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent("Couldn't load the status page.");
    expect(container.querySelector('[aria-busy="true"]')).toBeNull();
    fail = false;
    await userEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('region', { name: /ALL OK/ })).toBeInTheDocument();
  });
});
