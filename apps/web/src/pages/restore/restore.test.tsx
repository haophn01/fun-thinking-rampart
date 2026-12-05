import {
  backupsResponseSchema,
  bannedWordsIn,
  recoverySheetStateSchema,
  type BackupsResponse,
} from '@rampart/api/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SetupPage } from '../../auth/SetupPage';
import { BackupsRoutes } from '../backups/BackupsPage';
import { formatWhen } from '../backups/RecoverySheet';
import { SetupRestore } from './RestoreFlow';

vi.setConfig({ testTimeout: 20_000 });

const GOOD_AT = '2026-12-03T02:00:00.000Z';
const OTHER_AT = '2026-12-01T02:00:00.000Z';
const ID_1 = '11111111-1111-4111-8111-111111111111';
const INSTALL = '33333333-3333-4333-8333-333333333333';
const FILE_HERE = 'Rampart-backup-20261203T020000Z.rampart';
const FILE_OTHER = 'Rampart-backup-20261201T020000Z.rampart';
const FILE_DAMAGED = 'Rampart-backup-20261130T020000Z.rampart';
const WORDS = ['abacus', 'bonfire', 'catapult', 'dolphin', 'ember', 'fjord'];

const entry = (fileName: string, createdAt: string | null, more: Record<string, unknown> = {}) => ({
  fileName,
  backupId: createdAt === null ? null : ID_1,
  installId: createdAt === null ? null : INSTALL,
  createdAt,
  kind: createdAt === null ? null : 'daily',
  rampartVersion: createdAt === null ? null : '1.0.0',
  bytes: 52_428_800,
  sheetCurrent: true,
  opensHere: true,
  damaged: false,
  ...more,
});

const LIST = [
  entry(FILE_HERE, GOOD_AT),
  entry(FILE_OTHER, OTHER_AT, { opensHere: false }),
  entry(FILE_DAMAGED, null, { damaged: true, opensHere: false, sheetCurrent: false }),
];

const BACKUPS: BackupsResponse = backupsResponseSchema.parse({
  available: true,
  place: { kind: 'usb', path: 'E:\\Rampart backups', savedAt: '2026-11-30T10:00:00.000Z' },
  placeReachable: true,
  running: null,
  lastBackup: null,
  lastGood: { at: GOOD_AT, file: FILE_HERE, backupId: ID_1 },
  lastTest: null,
  backups: LIST,
});

const SHEET = recoverySheetStateSchema.parse({
  state: 'active',
  activeSince: '2026-11-30T10:00:00.000Z',
  checkedAt: '2026-11-30T10:00:00.000Z',
  checkDue: false,
  checkPosition: 3,
  helperCopyAt: null,
});

interface Call {
  method: string;
  path: string;
  body: unknown;
}
type Answer = { status?: number; body: unknown };
type Handler = (call: Call) => Answer;

function stubApi(routes: Record<string, Handler | object>) {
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
      const answer: Answer =
        typeof route === 'function'
          ? (route as Handler)(call)
          : route === undefined
            ? { status: 404, body: { error: { code: 'not_found', message: 'x', requestId: 'r' } } }
            : { body: route };
      if (answer.status === 0) return Promise.reject(new TypeError('fetch failed'));
      return Promise.resolve(
        new Response(JSON.stringify(answer.body), { status: answer.status ?? 200 }),
      );
    }),
  );
  return { calls, sent: (key: string) => calls.filter((c) => `${c.method} ${c.path}` === key) };
}

function refusal(code: string, status: number, details?: unknown): Answer {
  return {
    status,
    body: { error: { code, message: code, requestId: 'r', ...(details ? { details } : {}) } },
  };
}

const result = (state: string, message: string | null = null, at: string | null = null) => ({
  state,
  at,
  message,
});

const SETUP_URL = '/api/setup/restore';
const SETUP_WITH_PLACE = `/api/setup/restore?place=${encodeURIComponent('E:\\Rampart backups')}`;

afterEach(() => {
  vi.unstubAllGlobals();
});

function renderBackups() {
  return render(
    <MemoryRouter initialEntries={['/backups']}>
      <Routes>
        <Route path="/backups/*" element={<BackupsRoutes />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('restoring on this computer', () => {
  it('restoring on this computer asks only what it needs', async () => {
    const user = userEvent.setup();
    let posts = 0;
    let polls = 0;
    let healthLooks = 0;
    const api = stubApi({
      'GET /api/ops/backups': BACKUPS,
      'GET /api/ops/recovery-sheet': SHEET,
      'GET /api/ops/restore/result': () => {
        polls += 1;
        // The first read is the baseline before the restore starts.
        if (posts === 0) return { body: result('idle') };
        if (polls === 2) return { body: result('staging') };
        if (polls === 3) return { body: result('applying') };
        return {
          body: result('restored', 'Rampart put your backup back.', '2026-12-04T10:00:00.000Z'),
        };
      },
      'GET /api/health': () => {
        // Down for two looks while Rampart restarts.
        healthLooks += 1;
        if (healthLooks === 3 || healthLooks === 4) {
          return { status: 502, body: { error: { code: 'x', message: 'x', requestId: 'r' } } };
        }
        return { body: { status: 'ok', db: 'ok' } };
      },
      'POST /api/ops/restore': () => {
        posts += 1;
        return { status: 202, body: { state: 'staging' } };
      },
    });
    const onSignIn = vi.fn();
    render(
      <MemoryRouter initialEntries={['/backups']}>
        <Routes>
          <Route path="/backups/*" element={<BackupsRoutes restore={{ pollMs: 5, onSignIn }} />} />
        </Routes>
      </MemoryRouter>,
    );

    // Each openable backup has Restore; the damaged one does not.
    const list = await screen.findByRole('list', { name: 'Backups in this place' });
    expect(within(list).getAllByRole('button', { name: /^Restore/ })).toHaveLength(2);

    // This computer's backup: a confirm only, with no words asked.
    await user.click(
      within(list).getByRole('button', { name: `Restore the backup from ${formatWhen(GOOD_AT)}` }),
    );
    expect(
      await screen.findByRole('heading', { name: 'Restore this backup?' }),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText('Word 1')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Restore this backup' }));

    // Restoring waits through the restart, then shows the result and Sign in.
    expect(await screen.findByRole('heading', { name: /Restoring/ })).toBeInTheDocument();
    expect(screen.getByText(/back in a few minutes/)).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Sign in' }, { timeout: 5000 }));
    expect(onSignIn).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Rampart put your backup back.')).toBeInTheDocument();
    expect(api.sent('POST /api/ops/restore')[0]?.body).toEqual({
      place: 'E:\\Rampart backups',
      file: FILE_HERE,
      unlock: { method: 'this-computer' },
    });
    expect(api.sent('GET /api/health').length).toBeGreaterThan(1);
  });

  it('another Rampart’s backup asks for the six words, and says what went wrong', async () => {
    const user = userEvent.setup();
    let answer: Answer = refusal('restore_unlock_failed', 400);
    const api = stubApi({
      'GET /api/ops/backups': BACKUPS,
      'GET /api/ops/recovery-sheet': SHEET,
      'GET /api/ops/restore/result': result('idle'),
      'POST /api/ops/restore': () => answer,
    });
    renderBackups();
    const list = await screen.findByRole('list', { name: 'Backups in this place' });
    await user.click(
      within(list).getByRole('button', { name: `Restore the backup from ${formatWhen(OTHER_AT)}` }),
    );
    expect(
      await screen.findByRole('heading', { name: 'Type the words from the Recovery Sheet' }),
    ).toBeInTheDocument();

    // Six words are needed before anything is sent.
    await user.click(screen.getByRole('button', { name: 'Restore this backup' }));
    expect(screen.getByText('Type all six words.')).toBeInTheDocument();
    expect(api.sent('POST /api/ops/restore')).toHaveLength(0);

    // Pasting the six words into the first box fills all of them.
    const first = screen.getByLabelText('Word 1');
    await user.click(first);
    await user.paste(WORDS.join(' '));
    expect(screen.getByLabelText('Word 6')).toHaveValue('fjord');

    // Words typed in one run, with spaces, spread over the boxes too.
    await user.clear(first);
    await user.type(first, 'abacus bonfire');
    expect(screen.getByLabelText('Word 2')).toHaveValue('bonfire');

    // A wrong word.
    await user.click(screen.getByRole('button', { name: 'Restore this backup' }));
    expect(
      await screen.findByText(/One of the words isn’t right|One of the words isn't right/),
    ).toBeInTheDocument();
    expect(api.sent('POST /api/ops/restore')[0]?.body).toEqual({
      place: 'E:\\Rampart backups',
      file: FILE_OTHER,
      unlock: { method: 'sheet', words: WORDS },
    });

    // A backup from a newer Rampart.
    answer = refusal('restore_newer_version', 409);
    await user.click(screen.getByRole('button', { name: 'Restore this backup' }));
    expect(await screen.findByText(/newer version of Rampart/)).toBeInTheDocument();

    // The backup password sits under the details for the IT helper.
    expect(screen.getByLabelText('Backup password')).not.toBeVisible();
    await user.click(screen.getByRole('button', { name: /Details for your IT helper/ }));
    await user.clear(screen.getByLabelText('Word 1'));
    for (let i = 2; i <= 6; i += 1) await user.clear(screen.getByLabelText(`Word ${String(i)}`));
    await user.type(screen.getByLabelText('Backup password'), 'hunter2 hunter2');
    answer = { status: 202, body: { state: 'staging' } };
    await user.click(screen.getByRole('button', { name: 'Restore this backup' }));
    await waitFor(() => {
      expect(api.sent('POST /api/ops/restore')[2]?.body).toEqual({
        place: 'E:\\Rampart backups',
        file: FILE_OTHER,
        unlock: { method: 'password', password: 'hunter2 hunter2' },
      });
    });
  });

  it('a restore that could not finish says so and offers no sign in', async () => {
    const user = userEvent.setup();
    let started = false;
    stubApi({
      'GET /api/ops/backups': BACKUPS,
      'GET /api/ops/recovery-sheet': SHEET,
      'GET /api/ops/restore/result': () => ({
        body: started
          ? result(
              'rolled-back',
              'The restore did not finish. Rampart went back to what it had.',
              GOOD_AT,
            )
          : result('idle'),
      }),
      'GET /api/health': { status: 'ok', db: 'ok' },
      'POST /api/ops/restore': () => {
        started = true;
        return { status: 202, body: { state: 'staging' } };
      },
    });
    render(
      <MemoryRouter initialEntries={['/backups']}>
        <Routes>
          <Route
            path="/backups/*"
            element={<BackupsRoutes restore={{ pollMs: 5, onSignIn: vi.fn() }} />}
          />
        </Routes>
      </MemoryRouter>,
    );
    const list = await screen.findByRole('list', { name: 'Backups in this place' });
    await user.click(
      within(list).getByRole('button', { name: `Restore the backup from ${formatWhen(GOOD_AT)}` }),
    );
    await user.click(await screen.findByRole('button', { name: 'Restore this backup' }));
    expect(
      await screen.findByText('The restore did not finish. Rampart went back to what it had.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sign in' })).not.toBeInTheDocument();
  });

  it('a restore that could not put everything back says so as an error', async () => {
    const user = userEvent.setup();
    const notPutBack =
      "Rampart couldn't restore this backup, and couldn't put everything back as it was. Ask your IT helper before using Rampart.";
    let started = false;
    stubApi({
      'GET /api/ops/backups': BACKUPS,
      'GET /api/ops/recovery-sheet': SHEET,
      'GET /api/ops/restore/result': () => ({
        body: started ? result('not-put-back', notPutBack, GOOD_AT) : result('idle'),
      }),
      'GET /api/health': { status: 'ok', db: 'ok' },
      'POST /api/ops/restore': () => {
        started = true;
        return { status: 202, body: { state: 'staging' } };
      },
    });
    render(
      <MemoryRouter initialEntries={['/backups']}>
        <Routes>
          <Route
            path="/backups/*"
            element={<BackupsRoutes restore={{ pollMs: 5, onSignIn: vi.fn() }} />}
          />
        </Routes>
      </MemoryRouter>,
    );
    const list = await screen.findByRole('list', { name: 'Backups in this place' });
    await user.click(
      within(list).getByRole('button', { name: `Restore the backup from ${formatWhen(GOOD_AT)}` }),
    );
    await user.click(await screen.findByRole('button', { name: 'Restore this backup' }));
    // The task's own sentence, in the error look (red, and read out at once), with no Sign in.
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(notPutBack);
    expect(alert).toHaveAttribute('data-tone', 'error');
    expect(screen.getByRole('heading', { name: 'The restore did not finish' })).toHaveFocus();
    expect(screen.queryByRole('button', { name: 'Sign in' })).not.toBeInTheDocument();
  });

  it('an old result from an earlier restore is not taken for this one', async () => {
    const user = userEvent.setup();
    let started = false;
    let reads = 0;
    stubApi({
      'GET /api/ops/backups': BACKUPS,
      'GET /api/ops/recovery-sheet': SHEET,
      'GET /api/ops/restore/result': () => {
        reads += 1;
        // The same old result until a few reads after the start, then a newer one.
        return {
          body:
            started && reads > 4
              ? result('restored', 'New result.', '2026-12-05T10:00:00.000Z')
              : result('restored', 'Old result.', '2026-11-01T10:00:00.000Z'),
        };
      },
      'GET /api/health': { status: 'ok', db: 'ok' },
      'POST /api/ops/restore': () => {
        started = true;
        return { status: 202, body: { state: 'staging' } };
      },
    });
    render(
      <MemoryRouter initialEntries={['/backups']}>
        <Routes>
          <Route
            path="/backups/*"
            element={<BackupsRoutes restore={{ pollMs: 5, onSignIn: vi.fn() }} />}
          />
        </Routes>
      </MemoryRouter>,
    );
    const list = await screen.findByRole('list', { name: 'Backups in this place' });
    await user.click(
      within(list).getByRole('button', { name: `Restore the backup from ${formatWhen(GOOD_AT)}` }),
    );
    await user.click(await screen.findByRole('button', { name: 'Restore this backup' }));
    expect(await screen.findByText('New result.')).toBeInTheDocument();
    expect(screen.queryByText('Old result.')).not.toBeInTheDocument();
  });

  it('a busy Rampart and a task that would not start read in plain words', async () => {
    const user = userEvent.setup();
    let answer: Answer = refusal('backup_busy', 409);
    stubApi({
      'GET /api/ops/backups': BACKUPS,
      'GET /api/ops/recovery-sheet': SHEET,
      'GET /api/ops/restore/result': result('idle'),
      'POST /api/ops/restore': () => answer,
    });
    renderBackups();
    const list = await screen.findByRole('list', { name: 'Backups in this place' });
    await user.click(
      within(list).getByRole('button', { name: `Restore the backup from ${formatWhen(GOOD_AT)}` }),
    );
    await user.click(await screen.findByRole('button', { name: 'Restore this backup' }));
    expect(await screen.findByText(/busy with a backup or a restore/)).toBeInTheDocument();
    answer = refusal('restore_task_failed', 500);
    await user.click(screen.getByRole('button', { name: 'Restore this backup' }));
    expect(await screen.findByText(/Nothing was changed/)).toBeInTheDocument();
  });
});

describe('restoring on a new computer', () => {
  it('a new computer can restore before anyone signs in', async () => {
    const user = userEvent.setup();
    let posted = false;
    const api = stubApi({
      [`GET ${SETUP_URL}`]: {
        available: true,
        drives: [
          { root: 'C:\\', label: 'Windows', kind: 'disk', freeBytes: 1, totalBytes: 2 },
          { root: 'E:\\', label: 'Backup stick', kind: 'usb', freeBytes: 1, totalBytes: 2 },
        ],
        backups: [],
      },
      [`GET ${SETUP_WITH_PLACE}`]: {
        available: true,
        drives: [],
        backups: LIST,
      },
      'POST /api/setup/restore': () => {
        posted = true;
        return { status: 202, body: { state: 'staging' } };
      },
      'GET /api/ops/restore/result': () => ({
        body: posted
          ? result('restored', 'Rampart put your backup back.', '2026-12-04T10:00:00.000Z')
          : result('idle'),
      }),
      'GET /api/health': { status: 'ok', db: 'ok' },
    });
    const onSignIn = vi.fn();
    // The Setup page's own request count is unchanged: it asks nothing before the button.
    render(<SetupPage restore={{ pollMs: 5, onSignIn }} />);
    expect(api.calls).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Restore from a backup' }));

    // A drive or a folder, the USB stick first.
    expect(
      await screen.findByRole('heading', { name: 'Where are your backups?' }),
    ).toBeInTheDocument();
    await user.click(await screen.findByRole('radio', { name: /Backup stick/ }));
    await user.click(screen.getByRole('button', { name: 'Next' }));

    // Then a backup: the damaged one isn't offered.
    expect(await screen.findByRole('heading', { name: 'Which backup?' })).toBeInTheDocument();
    expect(screen.getAllByRole('radio')).toHaveLength(2);
    await user.click(screen.getByRole('radio', { name: new RegExp(formatWhen(OTHER_AT)) }));
    await user.click(screen.getByRole('button', { name: 'Next' }));

    // Then the words, always, on a new computer.
    expect(
      await screen.findByRole('heading', { name: 'Type the words from the Recovery Sheet' }),
    ).toBeInTheDocument();
    for (const [i, word] of WORDS.entries()) {
      await user.type(screen.getByLabelText(`Word ${String(i + 1)}`), word);
    }
    await user.click(screen.getByRole('button', { name: 'Restore this backup' }));

    // Restoring, then Sign in.
    await user.click(await screen.findByRole('button', { name: 'Sign in' }, { timeout: 5000 }));
    expect(onSignIn).toHaveBeenCalledTimes(1);
    expect(api.sent('POST /api/setup/restore')[0]?.body).toEqual({
      place: 'E:\\Rampart backups',
      file: FILE_OTHER,
      unlock: { method: 'sheet', words: WORDS },
    });
  });

  it('a folder can be typed, and an unreachable one says so', async () => {
    const user = userEvent.setup();
    stubApi({
      [`GET ${SETUP_URL}`]: { available: true, drives: [], backups: [] },
      [`GET ${SETUP_URL}?place=${encodeURIComponent('E:\\Backups')}`]: () =>
        refusal('backup_not_found', 404),
    });
    render(<SetupRestore pollMs={5} onSignIn={vi.fn()} onCancel={vi.fn()} />);
    // Before the first admin, only this computer's own drives are read: no choice offers another
    // computer's folder.
    await screen.findAllByRole('radio');
    expect(screen.queryByRole('radio', { name: /another computer|another place/i })).toBeNull();
    expect(
      screen.getByRole('radio', { name: 'Another folder on this computer' }),
    ).toHaveAccessibleDescription('Type it like D:\\Rampart backups.');
    await user.click(screen.getByRole('radio', { name: 'Another folder on this computer' }));
    await user.type(screen.getByLabelText('The folder'), 'E:\\Backups');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText(/can’t open that place/)).toBeInTheDocument();
  });

  it('a place with no backups says so', async () => {
    const user = userEvent.setup();
    stubApi({
      [`GET ${SETUP_URL}`]: {
        available: true,
        drives: [{ root: 'E:\\', label: '', kind: 'usb', freeBytes: null, totalBytes: null }],
        backups: [],
      },
      [`GET ${SETUP_WITH_PLACE}`]: { available: true, drives: [], backups: [] },
    });
    render(<SetupRestore pollMs={5} onSignIn={vi.fn()} onCancel={vi.fn()} />);
    await user.click(await screen.findByRole('radio', { name: /E:/ }));
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText(/no backups/i)).toBeInTheDocument();
  });

  it('available: false says restore needs an installed Rampart', async () => {
    const user = userEvent.setup();
    stubApi({ [`GET ${SETUP_URL}`]: { available: false, drives: [], backups: [] } });
    render(<SetupPage restore={{ pollMs: 5, onSignIn: vi.fn() }} />);
    await user.click(screen.getByRole('button', { name: 'Restore from a backup' }));
    expect(
      await screen.findByText(/only on a computer where Rampart is installed/),
    ).toBeInTheDocument();
    // Back to the Setup form.
    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByRole('button', { name: 'Create admin' })).toBeInTheDocument();
  });

  it('a closed window says restore is over', async () => {
    const user = userEvent.setup();
    stubApi({ [`GET ${SETUP_URL}`]: () => refusal('restore_unavailable', 404) });
    render(<SetupPage restore={{ pollMs: 5, onSignIn: vi.fn() }} />);
    await user.click(screen.getByRole('button', { name: 'Restore from a backup' }));
    expect(
      await screen.findByText(/only on a computer where Rampart is installed/),
    ).toBeInTheDocument();
  });
});

describe('the restore screens', () => {
  it('the restore screens use no technical words', async () => {
    const user = userEvent.setup();
    stubApi({
      'GET /api/ops/backups': BACKUPS,
      'GET /api/ops/recovery-sheet': SHEET,
      'GET /api/ops/restore/result': result('idle'),
      'POST /api/ops/restore': () => refusal('restore_unlock_failed', 400),
    });
    const { container } = renderBackups();
    const list = await screen.findByRole('list', { name: 'Backups in this place' });
    const seen: string[] = [];
    const scan = (label: string) => {
      // Everything outside the IT details panel.
      const clone = container.cloneNode(true) as HTMLElement;
      clone.querySelectorAll('[hidden]').forEach((node) => {
        node.remove();
      });
      seen.push(...bannedWordsIn(clone.textContent).map((w) => `${label}: ${w}`));
    };
    await user.click(
      within(list).getByRole('button', { name: `Restore the backup from ${formatWhen(GOOD_AT)}` }),
    );
    await screen.findByRole('heading', { name: 'Restore this backup?' });
    scan('confirm');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await user.click(
      await within(await screen.findByRole('list', { name: 'Backups in this place' })).findByRole(
        'button',
        { name: `Restore the backup from ${formatWhen(OTHER_AT)}` },
      ),
    );
    await screen.findByRole('heading', { name: 'Type the words from the Recovery Sheet' });
    scan('words');
    await user.click(screen.getByRole('button', { name: 'Restore this backup' }));
    scan('words, too few');
    expect(seen).toEqual([]);
  });
});

/** The Setup page reads the session; a stub with only what it uses. */
vi.mock('../../auth/session', () => ({
  useSession: () => ({ setup: vi.fn(), refresh: vi.fn() }),
}));
