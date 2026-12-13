import { backupsResponseSchema, recoverySheetStateSchema } from '@rampart/api/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearMessages, useRecentMessages } from '../../look/messages';
import { BackupsRoutes } from './BackupsPage';

vi.setConfig({ testTimeout: 20_000 });

const BACKUPS = backupsResponseSchema.parse({
  available: true,
  place: { kind: 'usb', path: 'E:\\Rampart backups', savedAt: '2026-11-30T10:00:00.000Z' },
  placeReachable: true,
  running: null,
  lastBackup: null,
  lastGood: null,
  lastTest: null,
  backups: [],
});

const SHEET = recoverySheetStateSchema.parse({
  state: 'active',
  activeSince: '2026-11-30T10:00:00.000Z',
  checkedAt: '2026-11-30T10:00:00.000Z',
  checkDue: false,
  checkPosition: 3,
  helperCopyAt: null,
});

interface Answer {
  status?: number;
  body: unknown;
}

const refusal = (code: string, status: number): Answer => ({
  status,
  body: { error: { code, message: code, requestId: 'r' } },
});

/** Every call waits for `gate`, then is answered by its route; a missing route is a 404. */
function stubApi(
  routes: Record<string, () => Answer | 'hang'>,
  gate: Promise<void> = Promise.resolve(),
) {
  vi.stubGlobal(
    'fetch',
    vi.fn((path: string, init: RequestInit = {}) =>
      gate.then(() => {
        const route = routes[`${init.method ?? 'GET'} ${path}`];
        const answer = route?.() ?? refusal('not_found', 404);
        if (answer === 'hang') return new Promise<Response>(() => undefined);
        return new Response(JSON.stringify(answer.body), { status: answer.status ?? 200 });
      }),
    ),
  );
}

function Recent() {
  const messages = useRecentMessages();
  return (
    <ol aria-label="Recent test list">
      {messages.map((m) => (
        <li key={m.id}>{`${m.tone}: ${m.text} (${m.where})`}</li>
      ))}
    </ol>
  );
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/backups/*" element={<BackupsRoutes />} />
      </Routes>
      <Recent />
    </MemoryRouter>,
  );
}

const outlines = (root: HTMLElement) => root.querySelectorAll('[data-outline]');

beforeEach(() => {
  clearMessages();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('backups wait and say so', () => {
  it.each(['/backups', '/backups/check'])(
    '%s waits busy with its words, outlines after 0.2 s',
    async (path) => {
      stubApi(
        {
          'GET /api/ops/backups': () => ({ body: BACKUPS }),
          'GET /api/ops/recovery-sheet': () => ({ body: SHEET }),
        },
        new Promise<void>(() => undefined),
      );
      const { container } = renderAt(path);
      const status = await screen.findByRole('status');
      expect(status).toHaveTextContent('Loading…');
      expect(status.parentElement).toHaveAttribute('aria-busy', 'true');
      expect(outlines(container)).toHaveLength(0);
      await waitFor(() => {
        expect(outlines(container).length).toBeGreaterThan(0);
      });
    },
  );

  it('Back up now done shows by the button and in Recent', async () => {
    const user = userEvent.setup();
    stubApi({
      'GET /api/ops/backups': () => ({ body: BACKUPS }),
      'GET /api/ops/recovery-sheet': () => ({ body: SHEET }),
      'POST /api/ops/backups/run': () => ({ status: 202, body: { running: 'run' } }),
    });
    renderAt('/backups');
    const last = await screen.findByRole('region', { name: 'The last backup' });
    await user.click(within(last).getByRole('button', { name: 'Back up now' }));
    expect(await within(last).findByText('A backup is running now.')).toBeInTheDocument();
    const recent = screen.getByRole('list', { name: 'Recent test list' });
    expect(recent).toHaveTextContent('done: A backup is running now.');
    expect(recent).toHaveTextContent('Backups');
  });

  it('Back up now failed shows by the button and in Recent, and the next try clears it', async () => {
    const user = userEvent.setup();
    let run: Answer | 'hang' = refusal('backup_busy', 409);
    stubApi({
      'GET /api/ops/backups': () => ({ body: BACKUPS }),
      'GET /api/ops/recovery-sheet': () => ({ body: SHEET }),
      'POST /api/ops/backups/run': () => run,
    });
    renderAt('/backups');
    const last = await screen.findByRole('region', { name: 'The last backup' });
    await user.click(within(last).getByRole('button', { name: 'Back up now' }));
    const busy = 'Rampart is already busy with a backup. Try again when it is done.';
    expect(await within(last).findByText(busy)).toBeInTheDocument();
    const recent = screen.getByRole('list', { name: 'Recent test list' });
    expect(recent).toHaveTextContent(`problem: ${busy}`);

    // A new try clears the old words by the button until it answers.
    run = 'hang';
    await user.click(within(last).getByRole('button', { name: 'Back up now' }));
    await waitFor(() => {
      expect(within(last).queryByText(busy)).toBeNull();
    });
    // Recent keeps the first failure.
    expect(within(recent).getAllByRole('listitem')).toHaveLength(1);
  });
});
