import {
  backupsResponseSchema,
  bannedWordsIn,
  recoverySheetStateSchema,
  type BackupsResponse,
  type RecoverySheetState,
} from '@rampart/api/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BackupsRoutes } from './BackupsPage';
import { formatWhen } from './RecoverySheet';

vi.setConfig({ testTimeout: 20_000 });

const GOOD_AT = '2026-12-03T02:00:00.000Z';
const TEST_AT = '2026-12-01T03:00:00.000Z';
const ID_1 = '11111111-1111-4111-8111-111111111111';
const ID_2 = '22222222-2222-4222-8222-222222222222';
const INSTALL = '33333333-3333-4333-8333-333333333333';

const entry = (
  fileName: string,
  createdAt: string | null,
  kind: 'daily' | 'manual' | 'update' | null,
  more: Partial<Extract<BackupsResponse, { available: true }>['backups'][number]> = {},
) => ({
  fileName,
  backupId: createdAt === null ? null : ID_1,
  installId: createdAt === null ? null : INSTALL,
  createdAt,
  kind,
  rampartVersion: createdAt === null ? null : '1.0.0',
  bytes: 52_428_800,
  sheetCurrent: true,
  opensHere: true,
  damaged: false,
  ...more,
});

const BACKUPS = backupsResponseSchema.parse({
  available: true,
  place: { kind: 'usb', path: 'E:\\Rampart backups', savedAt: '2026-11-30T10:00:00.000Z' },
  placeReachable: true,
  running: null,
  lastBackup: {
    at: GOOD_AT,
    outcome: 'ok',
    kind: 'daily',
    file: 'Rampart-backup-20261203T020000Z.rampart',
    bytes: 52_428_800,
    code: null,
    message: null,
  },
  lastGood: { at: GOOD_AT, file: 'Rampart-backup-20261203T020000Z.rampart', backupId: ID_1 },
  lastTest: { at: TEST_AT, outcome: 'ok', backupId: ID_2, code: null, message: null },
  backups: [
    entry('Rampart-backup-20261203T020000Z.rampart', GOOD_AT, 'daily'),
    entry('Rampart-backup-20261202T150000Z.rampart', '2026-12-02T15:00:00.000Z', 'manual', {
      sheetCurrent: false,
    }),
    entry('Rampart-backup-20261201T020000Z.rampart', '2026-12-01T02:00:00.000Z', 'update', {
      opensHere: false,
    }),
    entry('Rampart-backup-20261130T020000Z.rampart', null, null, {
      damaged: true,
      sheetCurrent: false,
      opensHere: false,
    }),
  ],
});

const SHEET: RecoverySheetState = recoverySheetStateSchema.parse({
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

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/backups/*" element={<BackupsRoutes />} />
      </Routes>
    </MemoryRouter>,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the Backups page', () => {
  it('the Backups page shows where backups go, the last ones, and Back up now', async () => {
    const user = userEvent.setup();
    let backups: BackupsResponse = BACKUPS;
    let run: Answer = { status: 202, body: { running: 'run' } };
    const api = stubApi({
      'GET /api/ops/backups': () => ({ body: backups }),
      'GET /api/ops/recovery-sheet': SHEET,
      'POST /api/ops/backups/run': () => run,
      'GET /api/ops/backups/places': { drives: [] },
      'PUT /api/ops/backups/place': (call: Call) => {
        const place = { ...(call.body as object), savedAt: '2026-12-03T12:00:00.000Z' };
        backups = backupsResponseSchema.parse({ ...BACKUPS, place });
        return { body: { place } };
      },
    });
    renderAt('/backups');
    expect(await screen.findByRole('heading', { level: 1, name: 'Backups' })).toBeInTheDocument();

    // Where backups go, with Change.
    const where = await screen.findByRole('region', { name: 'Where backups go' });
    expect(within(where).getByText('E:\\Rampart backups')).toBeInTheDocument();
    expect(within(where).getByText('A USB drive')).toBeInTheDocument();

    // The last backup and the last check, in words.
    const last = screen.getByRole('region', { name: 'The last backup' });
    expect(last).toHaveTextContent(`The last backup was made ${formatWhen(GOOD_AT)}. It worked.`);
    expect(last).toHaveTextContent(
      `Rampart last opened a backup to check it ${formatWhen(TEST_AT)}. Everything was in it.`,
    );

    // The list: when, why, how big, and anything to know about each.
    const list = screen.getByRole('list', { name: 'Backups in this place' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows).toHaveLength(4);
    expect(rows[0]).toHaveTextContent('Daily');
    expect(rows[0]).toHaveTextContent('50 MB');
    expect(rows[0]).toHaveTextContent('Opens with your Recovery Sheet');
    expect(rows[1]).toHaveTextContent('Made with Back up now');
    expect(rows[1]).toHaveTextContent('Waiting to switch to your newest Recovery Sheet');
    expect(rows[2]).toHaveTextContent('Before an update');
    expect(rows[2]).toHaveTextContent('From another Rampart');
    expect(rows[3]).toHaveTextContent('Rampart-backup-20261130T020000Z.rampart');
    expect(rows[3]).toHaveTextContent('Damaged: it can’t be opened');

    // The Recovery Sheet's links.
    expect(screen.getByRole('link', { name: 'Make a new Recovery Sheet' })).toHaveAttribute(
      'href',
      '/backups/recovery-sheet',
    );
    expect(screen.getByRole('link', { name: 'Check your Recovery Sheet' })).toHaveAttribute(
      'href',
      '/backups/check',
    );

    // Back up now starts one, says so, and reads the page again.
    await user.click(screen.getByRole('button', { name: 'Back up now' }));
    expect(await screen.findByText('A backup is running now.')).toBeInTheDocument();
    expect(api.sent('POST /api/ops/backups/run')).toHaveLength(1);
    await waitFor(() => {
      expect(api.sent('GET /api/ops/backups')).toHaveLength(2);
    });

    // Busy, and not ready, each in words.
    // The words stay by the button, one at a time.
    const lastBackup = screen.getByRole('region', { name: 'The last backup' });
    run = refusal('backup_busy', 409);
    await user.click(screen.getByRole('button', { name: 'Back up now' }));
    expect(
      await within(lastBackup).findByText(
        'Rampart is already busy with a backup. Try again when it is done.',
      ),
    ).toBeInTheDocument();
    run = refusal('backups_not_ready', 409);
    await user.click(screen.getByRole('button', { name: 'Back up now' }));
    expect(
      await within(lastBackup).findByText(
        'Choose where backups go and make a Recovery Sheet first.',
      ),
    ).toBeInTheDocument();
    run = refusal('internal_error', 500);
    await user.click(screen.getByRole('button', { name: 'Back up now' }));
    expect(
      await within(lastBackup).findByText("Couldn't start a backup. Try again."),
    ).toBeInTheDocument();

    // Change opens the same choices as the wizard; Save keeps the new place.
    await user.click(within(where).getByRole('button', { name: 'Change' }));
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Where should Rampart save backups?' }),
    ).toBeInTheDocument();
    await user.click(await screen.findByRole('radio', { name: /A folder on another computer/ }));
    await user.type(
      screen.getByLabelText('The folder on the other computer'),
      '\\\\OFFICE\\Backups',
    );
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const moved = await screen.findByRole('region', { name: 'Where backups go' });
    expect(await within(moved).findByText('\\\\OFFICE\\Backups')).toBeInTheDocument();
    expect(within(moved).getByText('A folder on another computer')).toBeInTheDocument();
    expect(api.sent('PUT /api/ops/backups/place')[0]?.body).toEqual({
      kind: 'network',
      path: '\\\\OFFICE\\Backups',
    });
  });

  it('the Backups page says what is missing, running or failed', async () => {
    // Nothing chosen and nothing made yet.
    stubApi({
      'GET /api/ops/backups': backupsResponseSchema.parse({
        ...BACKUPS,
        place: null,
        placeReachable: null,
        lastBackup: null,
        lastGood: null,
        lastTest: null,
        backups: [],
      }),
      'GET /api/ops/recovery-sheet': { ...SHEET, state: 'none', activeSince: null },
    });
    const empty = renderAt('/backups');
    const where = await screen.findByRole('region', { name: 'Where backups go' });
    expect(where).toHaveTextContent('Not chosen yet.');
    expect(within(where).getByRole('button', { name: 'Choose a place' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'The last backup' })).toHaveTextContent(
      'No backup yet.',
    );
    expect(screen.getByText('No backups in this place yet.')).toBeInTheDocument();
    expect(screen.getByText(/You don’t have a Recovery Sheet yet/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Make a Recovery Sheet' })).toHaveAttribute(
      'href',
      '/backups/recovery-sheet',
    );
    empty.unmount();

    // Running now, the place out of reach, and a failed backup's own words.
    stubApi({
      'GET /api/ops/backups': backupsResponseSchema.parse({
        ...BACKUPS,
        placeReachable: false,
        running: 'run',
        lastBackup: {
          at: '2026-12-03T14:00:00.000Z',
          outcome: 'failed',
          kind: 'daily',
          file: null,
          bytes: null,
          code: 'place_unreachable',
          message: 'Rampart couldn’t reach E:\\Rampart backups. Plug the USB drive in.',
        },
        lastTest: {
          at: TEST_AT,
          outcome: 'failed',
          backupId: null,
          code: 'backup_damaged',
          message: 'The newest backup is damaged.',
        },
      }),
      'GET /api/ops/recovery-sheet': { ...SHEET, checkDue: true },
    });
    const busy = renderAt('/backups');
    expect(await screen.findByText('A backup is running now.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Back up now' })).toBeDisabled();
    expect(screen.getByRole('region', { name: 'Where backups go' })).toHaveTextContent(
      'Rampart can’t reach this place right now. If it is a USB drive, plug it in.',
    );
    const last = screen.getByRole('region', { name: 'The last backup' });
    expect(last).toHaveTextContent(
      'The last backup didn’t work. Rampart couldn’t reach E:\\Rampart backups. Plug the USB drive in.',
    );
    expect(last).toHaveTextContent(`The last good backup was made ${formatWhen(GOOD_AT)}.`);
    expect(last).toHaveTextContent(
      'The last check of a backup didn’t work. The newest backup is damaged.',
    );
    expect(screen.getByText('It’s time to check your Recovery Sheet.')).toBeInTheDocument();
    busy.unmount();

    // Not an installed Rampart: no backups here, said plainly.
    stubApi({
      'GET /api/ops/backups': { available: false },
      'GET /api/ops/recovery-sheet': { ...SHEET, state: 'none', activeSince: null },
    });
    const local = renderAt('/backups');
    expect(
      await screen.findByText(
        'Rampart makes backups only on the computer it is installed on. This copy makes none.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Back up now' })).not.toBeInTheDocument();
    local.unmount();

    // A contributor is told who can see backups; a failed load has Retry.
    stubApi({
      'GET /api/ops/backups': () => refusal('forbidden', 403),
      'GET /api/ops/recovery-sheet': () => refusal('forbidden', 403),
    });
    const contributor = renderAt('/backups');
    expect(await screen.findByText('Only an admin can see backups.')).toBeInTheDocument();
    contributor.unmount();
    stubApi({ 'GET /api/ops/backups': () => refusal('internal_error', 500) });
    renderAt('/backups');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent("Couldn't load your backups.");
    expect(within(alert).getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  it('the backup screens use no technical words', async () => {
    const user = userEvent.setup();
    const failed = backupsResponseSchema.parse({
      ...BACKUPS,
      placeReachable: false,
      running: 'test',
    });
    const screens: [string, Record<string, object>, (() => Promise<void>)?][] = [
      [
        '/backups',
        { 'GET /api/ops/backups': BACKUPS, 'GET /api/ops/recovery-sheet': SHEET },
        async () => {
          await user.click(screen.getByRole('button', { name: 'Change' }));
          await screen.findByRole('radio', { name: /Another place/ });
        },
      ],
      ['/backups', { 'GET /api/ops/backups': failed, 'GET /api/ops/recovery-sheet': SHEET }],
      ['/backups', { 'GET /api/ops/backups': { available: false } }],
      ['/backups/recovery-sheet', { 'GET /api/ops/recovery-sheet': SHEET }],
      ['/backups/check', { 'GET /api/ops/recovery-sheet': SHEET }],
      [
        '/backups/check',
        { 'GET /api/ops/recovery-sheet': { ...SHEET, state: 'none', activeSince: null } },
      ],
    ];
    for (const [path, routes, more] of screens) {
      stubApi({ ...routes, 'GET /api/ops/backups/places': { drives: [] } });
      const shown = renderAt(path);
      await screen.findByRole('heading', { level: 1 });
      await waitFor(() => {
        expect(shown.container).not.toHaveTextContent('Loading');
      });
      expect(bannedWordsIn(shown.container.textContent), path).toEqual([]);
      if (more !== undefined) {
        await more();
        expect(bannedWordsIn(shown.container.textContent), `${path} (more)`).toEqual([]);
      }
      shown.unmount();
    }
  });
});
