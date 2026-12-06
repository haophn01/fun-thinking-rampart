import { SETUP_ON_THIS_COMPUTER, bannedWordsIn } from '@rampart/api/contract';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthedApp } from '../App';

vi.setConfig({ testTimeout: 20_000 });

const RESTORE_HERE_ONLY =
  'Restoring before the first admin works only on the computer Rampart is installed on.';
const LOCAL_DRIVES_ONLY =
  'Before the first admin exists, Rampart restores only from a drive in this computer or plugged into it.';

const SETUP_URL = '/api/setup/restore';
const STICK_PLACE = 'E:\\Rampart backups';
const SHARE = '\\\\OFFICE-PC\\Backups';
const FILE = 'Rampart-backup-20261201T020000Z.rampart';

interface Call {
  method: string;
  path: string;
  body: unknown;
}
type Answer = { status?: number; body: unknown };

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status });
}
function refusal(code: string, status: number, message: string): Answer {
  return { status, body: { error: { code, message, requestId: 'r' } } };
}

/** The api as a map of `METHOD path` to an answer, or a function of the call. */
function stubApi(routes: Record<string, Answer | ((call: Call) => Answer)>) {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((path: string, init: RequestInit = {}) => {
      const call: Call = {
        method: init.method ?? 'GET',
        path,
        body: typeof init.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
      };
      calls.push(call);
      const route = routes[`${call.method} ${path}`];
      const answer =
        route === undefined
          ? refusal('not_found', 404, 'Not found.')
          : typeof route === 'function'
            ? route(call)
            : route;
      return Promise.resolve(json(answer.status ?? 200, answer.body));
    }),
  );
  return calls;
}

const SETUP_SESSION = { setupRequired: true, user: null, csrfToken: null };

function renderApp() {
  return render(
    <MemoryRouter>
      <AuthedApp />
    </MemoryRouter>,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('setup on the computer Rampart is installed on', () => {
  it('setup from another computer says where to go', async () => {
    const calls = stubApi({
      'GET /api/session': { body: { ...SETUP_SESSION, setupHere: false } },
    });
    const { container } = renderApp();

    expect(await screen.findByRole('heading', { level: 1, name: /Set up/ })).toBeInTheDocument();
    expect(screen.getByText(SETUP_ON_THIS_COMPUTER)).toBeInTheDocument();
    expect(screen.getByText(/Open Rampart on that computer/)).toBeInTheDocument();
    // No form, nothing to type, and no way into a restore from here.
    expect(screen.queryByRole('button', { name: 'Create admin' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Restore from a backup' })).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Password')).not.toBeInTheDocument();
    expect(container.querySelector('form')).toBeNull();
    // Plain words, and nothing sent but the session read.
    expect(bannedWordsIn(container.textContent)).toEqual([]);
    expect(calls.filter((call) => call.method !== 'GET')).toEqual([]);
  });

  it('setup at this computer is the form, with the restore link', async () => {
    stubApi({ 'GET /api/session': { body: SETUP_SESSION } });
    renderApp();
    expect(await screen.findByRole('button', { name: 'Create admin' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Restore from a backup' })).toBeInTheDocument();
    expect(screen.queryByText(SETUP_ON_THIS_COMPUTER)).not.toBeInTheDocument();
  });

  it("setup refused by the server shows the server's sentence", async () => {
    // The session read said nothing (an older answer), and the server refuses the form.
    const user = userEvent.setup();
    stubApi({
      'GET /api/session': { body: SETUP_SESSION },
      'POST /api/setup': refusal('forbidden', 403, SETUP_ON_THIS_COMPUTER),
    });
    renderApp();
    await user.type(await screen.findByLabelText('Email'), 'ada@example.com');
    await user.type(screen.getByLabelText('Display name'), 'Ada');
    await user.type(screen.getByLabelText('Password'), 'a long enough password');
    await user.type(screen.getByLabelText('Confirm password'), 'a long enough password');
    await user.click(screen.getByRole('button', { name: 'Create admin' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(SETUP_ON_THIS_COMPUTER);
  });

  it('the new-computer restore shows why a place was refused', async () => {
    const user = userEvent.setup();
    let pulled = false;
    const calls = stubApi({
      'GET /api/session': { body: SETUP_SESSION },
      [`GET ${SETUP_URL}`]: {
        body: {
          available: true,
          drives: [
            { root: 'E:\\', label: 'Backup stick', kind: 'usb', freeBytes: 1, totalBytes: 2 },
          ],
          backups: [],
        },
      },
      [`GET ${SETUP_URL}?place=${encodeURIComponent(SHARE)}`]: refusal(
        'restore_unavailable',
        404,
        LOCAL_DRIVES_ONLY,
      ),
      [`GET ${SETUP_URL}?place=${encodeURIComponent(STICK_PLACE)}`]: {
        body: {
          available: true,
          drives: [],
          backups: [
            {
              fileName: FILE,
              backupId: '11111111-1111-4111-8111-111111111111',
              installId: '33333333-3333-4333-8333-333333333333',
              createdAt: '2026-12-01T02:00:00.000Z',
              kind: 'daily',
              rampartVersion: '1.0.0',
              bytes: 52_428_800,
              sheetCurrent: true,
              opensHere: false,
              damaged: false,
            },
          ],
        },
      },
      'GET /api/ops/restore/result': { body: { state: 'idle', at: null, message: null } },
      // The stick was pulled out after the list: the server refuses the place.
      'POST /api/setup/restore': () => {
        pulled = true;
        return refusal('restore_unavailable', 404, LOCAL_DRIVES_ONLY);
      },
    });
    const { container } = renderApp();
    await user.click(await screen.findByRole('button', { name: 'Restore from a backup' }));

    // A folder can be typed, and the hint offers only a folder on this computer's drives.
    const typed = await screen.findByRole('radio', { name: 'Another folder on this computer' });
    expect(typed).toHaveAccessibleDescription('Type it like D:\\Rampart backups.');

    // A shared folder, typed: the server's sentence, on the same step, to choose again.
    await user.click(typed);
    await user.type(screen.getByLabelText('The folder'), SHARE);
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(LOCAL_DRIVES_ONLY);
    expect(screen.getByRole('heading', { name: 'Where are your backups?' })).toBeInTheDocument();
    expect(bannedWordsIn(container.textContent)).toEqual([]);

    // The stick, then a backup, then the words: the server refuses the place it no longer sees.
    await user.click(screen.getByRole('radio', { name: /Backup stick/ }));
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await user.click(await screen.findByRole('button', { name: 'Next' }));
    for (const [i, word] of [
      'abacus',
      'bonfire',
      'catapult',
      'dolphin',
      'ember',
      'fjord',
    ].entries()) {
      await user.type(await screen.findByLabelText(`Word ${String(i + 1)}`), word);
    }
    await user.click(screen.getByRole('button', { name: 'Restore this backup' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(LOCAL_DRIVES_ONLY);
    expect(pulled).toBe(true);
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(1);
    expect(bannedWordsIn(container.textContent)).toEqual([]);
  });

  it("another computer's restore refusal reads as the server words it", async () => {
    const user = userEvent.setup();
    stubApi({
      'GET /api/session': { body: SETUP_SESSION },
      [`GET ${SETUP_URL}`]: { body: { available: true, drives: [], backups: [] } },
      [`GET ${SETUP_URL}?place=${encodeURIComponent('D:\\Backups')}`]: refusal(
        'restore_unavailable',
        404,
        RESTORE_HERE_ONLY,
      ),
    });
    renderApp();
    await user.click(await screen.findByRole('button', { name: 'Restore from a backup' }));
    await user.click(await screen.findByRole('radio', { name: 'Another folder on this computer' }));
    await user.type(screen.getByLabelText('The folder'), 'D:\\Backups');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(RESTORE_HERE_ONLY);
  });
});
