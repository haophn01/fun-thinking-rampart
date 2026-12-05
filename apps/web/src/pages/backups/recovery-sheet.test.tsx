import {
  HELPER_COPY_NOTE,
  recoverySheetCreatedSchema,
  recoverySheetStateSchema,
  type RecoverySheetState,
} from '@rampart/api/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BackupsRoutes } from './BackupsPage';

vi.setConfig({ testTimeout: 20_000 });

const OLD: RecoverySheetState = recoverySheetStateSchema.parse({
  state: 'active',
  activeSince: '2026-01-10T10:00:00.000Z',
  checkedAt: '2026-01-10T10:00:00.000Z',
  checkDue: true,
  checkPosition: 4,
  helperCopyAt: null,
});
const NEW_ID = '7a2b3c4d-5e6f-4a1b-8c9d-0e1f2a3b4c5d';
const NEW_WORDS = ['gadget', 'harbor', 'igloo', 'jigsaw', 'kettle', 'lantern'];
const CREATED = recoverySheetCreatedSchema.parse({
  sheetId: NEW_ID,
  words: NEW_WORDS,
  qr: { path: 'M0 0h7v7h-7z', size: 21 },
  confirm: [1, 6],
});
const NOW_ACTIVE = recoverySheetStateSchema.parse({
  ...OLD,
  activeSince: '2026-12-03T10:00:00.000Z',
  checkedAt: '2026-12-03T10:00:00.000Z',
  checkDue: false,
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

describe('the Recovery Sheet pages', () => {
  it('a new Recovery Sheet replaces the old one only after its words are typed back', async () => {
    const user = userEvent.setup();
    vi.stubGlobal('print', vi.fn());
    let wrong = true;
    let sheetNow: RecoverySheetState = OLD;
    const api = stubApi({
      'GET /api/ops/recovery-sheet': () => ({ body: sheetNow }),
      'POST /api/ops/recovery-sheet': () => ({ status: 201, body: CREATED }),
      'POST /api/ops/recovery-sheet/confirm': () => {
        if (wrong) return refusal('recovery_words_wrong', 400, { positions: [1, 6] });
        sheetNow = NOW_ACTIVE;
        return { body: NOW_ACTIVE };
      },
      'POST /api/ops/recovery-sheet/helper-copy': () => {
        sheetNow = { ...sheetNow, helperCopyAt: '2026-12-03T10:05:00.000Z' };
        return { body: sheetNow };
      },
    });

    // First a warning: the old sheet stops working once the new one's words are typed back.
    const first = renderAt('/backups/recovery-sheet');
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Make a new Recovery Sheet' }),
    ).toBeInTheDocument();
    expect(
      await screen.findByText(
        'Your old Recovery Sheet stops working once you type back two words from the new one. Then destroy every copy of the old sheet.',
      ),
    ).toBeInTheDocument();
    expect(api.sent('POST /api/ops/recovery-sheet')).toHaveLength(0);

    // Leaving after the new sheet is shown changes nothing: no words were typed back.
    await user.click(screen.getByRole('button', { name: 'Make a new sheet' }));
    expect(await screen.findByRole('list', { name: 'Your six words' })).toHaveTextContent('harbor');
    expect(screen.getByRole('button', { name: 'Print' })).toBeInTheDocument();
    first.unmount();
    expect(api.sent('POST /api/ops/recovery-sheet/confirm')).toHaveLength(0);

    // Again, through to the words: a wrong pair names both, and nothing changes.
    renderAt('/backups/recovery-sheet');
    await user.click(await screen.findByRole('button', { name: 'Make a new sheet' }));
    await screen.findByRole('list', { name: 'Your six words' });
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await user.type(await screen.findByLabelText('Word 1'), 'gadgte');
    await user.type(screen.getByLabelText('Word 6'), 'lantren');
    await user.click(screen.getByRole('button', { name: 'Use this sheet' }));
    expect(
      await screen.findByText("That isn't word 1 on your sheet. Look again."),
    ).toBeInTheDocument();
    expect(screen.getByText("That isn't word 6 on your sheet. Look again.")).toBeInTheDocument();
    expect(sheetNow).toBe(OLD);

    // The right two words make it the shop's sheet.
    wrong = false;
    await user.clear(screen.getByLabelText('Word 1'));
    await user.type(screen.getByLabelText('Word 1'), 'gadget');
    await user.clear(screen.getByLabelText('Word 6'));
    await user.type(screen.getByLabelText('Word 6'), 'lantern');
    await user.click(screen.getByRole('button', { name: 'Use this sheet' }));
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Your new Recovery Sheet is ready' }),
    ).toBeInTheDocument();
    expect(screen.getByText(/The old sheet no longer opens your backups/)).toBeInTheDocument();
    expect(api.sent('POST /api/ops/recovery-sheet/confirm').at(-1)?.body).toEqual({
      sheetId: NEW_ID,
      words: { '1': 'gadget', '6': 'lantern' },
    });

    // The helper's copy: recorded, then the note about the SSP.
    expect(screen.queryByText(HELPER_COPY_NOTE)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'I gave a copy to my helper' }));
    expect(await screen.findByText(HELPER_COPY_NOTE)).toBeInTheDocument();
    expect(api.sent('POST /api/ops/recovery-sheet/helper-copy')).toHaveLength(1);
    expect(screen.getByRole('link', { name: 'Back to Backups' })).toHaveAttribute(
      'href',
      '/backups',
    );
  });

  it('the yearly check asks for the word the api picks', async () => {
    const user = userEvent.setup();
    let right = false;
    const api = stubApi({
      'GET /api/ops/recovery-sheet': OLD,
      'POST /api/ops/recovery-sheet/check': () =>
        right ? { body: NOW_ACTIVE } : refusal('recovery_words_wrong', 400, { positions: [4] }),
    });
    renderAt('/backups/check');
    expect(
      await screen.findByText('Find your Recovery Sheet and type word 4.'),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { level: 1, name: 'Check your Recovery Sheet' }),
    ).toBeInTheDocument();

    // Nothing typed is caught first; a wrong word says so and offers a new sheet.
    await user.click(screen.getByRole('button', { name: 'Check' }));
    expect(await screen.findByText('Type word 4.')).toBeInTheDocument();
    expect(api.sent('POST /api/ops/recovery-sheet/check')).toHaveLength(0);
    await user.type(screen.getByLabelText('Word 4'), 'jigsow');
    await user.click(screen.getByRole('button', { name: 'Check' }));
    expect(
      await screen.findByText("That isn't word 4 on your sheet. Look again."),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Make a new Recovery Sheet' })).toHaveAttribute(
      'href',
      '/backups/recovery-sheet',
    );
    expect(api.sent('POST /api/ops/recovery-sheet/check')[0]?.body).toEqual({
      position: 4,
      word: 'jigsow',
    });

    // The right word: done for a year.
    right = true;
    await user.clear(screen.getByLabelText('Word 4'));
    await user.type(screen.getByLabelText('Word 4'), 'jigsaw');
    await user.click(screen.getByRole('button', { name: 'Check' }));
    const done = await screen.findByRole('status');
    await waitFor(() => {
      expect(done).toHaveTextContent('That’s right. Your Recovery Sheet works.');
    });
    expect(within(done).getByText(/Rampart will ask again in a year/)).toBeInTheDocument();
  });

  it('with no sheet yet, the check sends the shop to make one', async () => {
    stubApi({
      'GET /api/ops/recovery-sheet': {
        ...OLD,
        state: 'none',
        activeSince: null,
        checkPosition: null,
      },
    });
    renderAt('/backups/check');
    expect(
      await screen.findByText('You don’t have a Recovery Sheet to check yet.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Make a Recovery Sheet' })).toHaveAttribute(
      'href',
      '/backups/recovery-sheet',
    );
    expect(screen.queryByLabelText(/Word/)).not.toBeInTheDocument();
  });
});
