import {
  ANTIVIRUS_SAMPLE_WARNING,
  FILE_CHECK_URL,
  STATUS_CHECKS,
  bannedWordsIn,
  fileCheckStateSchema,
  statusResponseSchema,
  type FileCheckLastPass,
  type FileCheckState,
  type StatusCheckId,
  type StatusResponse,
} from '@rampart/api/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SessionProvider } from '../../auth/session';
import { StatusPage } from './StatusPage';

vi.setConfig({ testTimeout: 20_000 });

const LINES: Record<StatusCheckId, string> = {
  running: 'Rampart is running',
  backup: 'Backed up in the last two days',
  'backup-test': 'A backup was tested this week',
  'recovery-sheet': 'Your Recovery Sheet is in use',
  'stored-files': "Stored files haven't been re-checked yet",
  antivirus: 'Uploads are checked by Norton 360',
  network: 'Other computers can reach Rampart',
  'disk-encrypted': 'Disk is encrypted',
  updates: 'Rampart is up to date',
};

/** Every check GO with no warning, unless `warnings` gives one. */
function statusWith(
  warnings: Partial<Record<StatusCheckId, string>> = {},
  ids: readonly StatusCheckId[] = STATUS_CHECKS,
): StatusResponse {
  const status: StatusResponse = {
    answer: { kind: 'ok' },
    checks: ids.map((id) => ({
      id,
      state: 'go' as const,
      line: LINES[id],
      details: [],
      warning: warnings[id] ?? null,
    })),
    details: ['Version 1.0.0'],
    restoreNotice: null,
  };
  expect(statusResponseSchema.safeParse(status).success).toBe(true);
  return status;
}

const EARLIER: FileCheckLastPass = {
  startedAt: '2026-11-01T02:00:00.000Z',
  finishedAt: '2026-11-01T02:01:00.000Z',
  checked: 3,
  clean: 3,
  threats: 0,
  notChecked: 0,
  missing: 0,
  by: null,
};

function pass(counts: Partial<FileCheckLastPass>): FileCheckLastPass {
  return {
    startedAt: '2026-12-12T10:00:00.000Z',
    finishedAt: '2026-12-12T10:00:05.000Z',
    checked: 0,
    clean: 0,
    threats: 0,
    notChecked: 0,
    missing: 0,
    by: 'u-1',
    ...counts,
  };
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status });
}

const FAILED = json({ error: { code: 'internal_error', message: 'x', requestId: 'r' } }, 500);

interface Stub {
  role?: 'admin' | 'contributor';
  status?: StatusResponse;
  /** What the POST answers: a state (202) or a failure. */
  post?: FileCheckState | 'fail';
  /** What each GET of the file check answers, in turn; the last one repeats. */
  gets?: (FileCheckState | 'fail')[];
  /** Each GET of the file check waits for this before it answers. */
  hold?: Promise<void>;
}

/** Answers the session, the status and the file check; returns every call made, in order. */
function stub({ role = 'admin', status = statusWith(), post, gets = [], hold }: Stub) {
  for (const answer of [post, ...gets]) {
    if (answer !== undefined && answer !== 'fail') {
      expect(fileCheckStateSchema.safeParse(answer).success).toBe(true);
    }
  }
  const calls: string[] = [];
  let got = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn((path: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      if (path === '/api/session') {
        return Promise.resolve(
          json({
            setupRequired: false,
            user: { id: 'u-1', email: 'a@example.com', displayName: 'Ada', role },
            csrfToken: 'c',
          }),
        );
      }
      calls.push(`${method} ${path}`);
      if (path.startsWith('/api/ops/status')) return Promise.resolve(json(status));
      if (path === FILE_CHECK_URL && method === 'POST') {
        if (post === undefined || post === 'fail') return Promise.resolve(FAILED.clone());
        return Promise.resolve(json(post, 202));
      }
      if (path === FILE_CHECK_URL && method === 'GET') {
        if (hold !== undefined) {
          return hold.then(() => json({ running: true, lastPass: null }));
        }
        const answer = gets[Math.min(got, gets.length - 1)];
        got += 1;
        if (answer === undefined || answer === 'fail') return Promise.resolve(FAILED.clone());
        return Promise.resolve(json(answer));
      }
      return Promise.resolve(FAILED.clone());
    }),
  );
  return calls;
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

/** The "Check all files now" area, once the page has loaded. */
async function fileCheckArea() {
  return screen.findByRole('group', { name: 'Check all stored files' });
}

const posts = (calls: string[]) => calls.filter((call) => call === `POST ${FILE_CHECK_URL}`);
const polls = (calls: string[]) => calls.filter((call) => call === `GET ${FILE_CHECK_URL}`);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Status page: virus check', () => {
  it('a tile shows its warning', async () => {
    stub({ role: 'contributor', status: statusWith({ antivirus: ANTIVIRUS_SAMPLE_WARNING }) });
    const view = renderStatus();
    const tile = await screen.findByRole('listitem', { name: `GO ${LINES.antivirus}` });
    // The warning sits inside its own tile, under the tile's line; the tile's name stays the same.
    const warning = within(tile).getByText(ANTIVIRUS_SAMPLE_WARNING);
    const line = within(tile).getByText(LINES.antivirus);
    expect(line.compareDocumentPosition(warning) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(tile.textContent).toBe(`GO${LINES.antivirus}${ANTIVIRUS_SAMPLE_WARNING}`);
    // Only that tile has it, and there is no separate list of warnings under the tiles.
    expect(screen.getAllByText(ANTIVIRUS_SAMPLE_WARNING)).toHaveLength(1);
    expect(screen.queryByRole('list', { name: 'Warnings' })).not.toBeInTheDocument();
    const others = within(screen.getByRole('list', { name: 'Checks' }))
      .getAllByRole('listitem')
      .filter((other) => other !== tile);
    for (const other of others) expect(other.children).toHaveLength(2);
    // It sits on the main page, not inside "Details for your IT helper".
    expect(warning.closest('details')).toBeNull();
    view.unmount();

    // Two warnings: each in its own tile, the longest one whole.
    const longest = `${ANTIVIRUS_SAMPLE_WARNING} `.repeat(6).trim();
    stub({
      role: 'contributor',
      status: statusWith({ 'stored-files': 'First warning', antivirus: longest }),
    });
    const two = renderStatus();
    const stored = await screen.findByRole('listitem', { name: `GO ${LINES['stored-files']}` });
    expect(stored.textContent).toBe(`GO${LINES['stored-files']}First warning`);
    const antivirus = screen.getByRole('listitem', { name: `GO ${LINES.antivirus}` });
    expect(antivirus.textContent).toBe(`GO${LINES.antivirus}${longest}`);
    two.unmount();

    // Null warnings show nothing at all: every tile is its plug and its line.
    stub({ role: 'contributor' });
    renderStatus();
    const checks = await screen.findByRole('list', { name: 'Checks' });
    for (const each of within(checks).getAllByRole('listitem')) {
      expect(each.children).toHaveLength(2);
    }
    expect(screen.queryByRole('list', { name: 'Warnings' })).not.toBeInTheDocument();
    expect(screen.queryByText(ANTIVIRUS_SAMPLE_WARNING)).not.toBeInTheDocument();
  });

  it('an admin sees the stored-files warning above "Check all files now", both in that tile', async () => {
    stub({ status: statusWith({ 'stored-files': 'One file has a threat.' }) });
    renderStatus();
    const tile = await screen.findByRole('listitem', { name: `GO ${LINES['stored-files']}` });
    const warning = within(tile).getByText('One file has a threat.');
    const area = within(tile).getByRole('group', { name: 'Check all stored files' });
    expect(warning.compareDocumentPosition(area) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(tile).toHaveAccessibleName(`GO ${LINES['stored-files']}`);
  });

  it('check all files now', async () => {
    const done = pass({ checked: 12, clean: 9, threats: 1, notChecked: 1, missing: 1 });
    const calls = stub({
      post: { running: true, lastPass: EARLIER },
      gets: [
        { running: true, lastPass: EARLIER },
        { running: false, lastPass: done },
      ],
    });
    renderStatus();
    const area = await fileCheckArea();
    // It sits inside the stored-files tile, under its line, and is in no other tile.
    const tile = screen.getByRole('listitem', { name: `GO ${LINES['stored-files']}` });
    expect(tile).toContainElement(area);
    expect(
      within(tile).getByText(LINES['stored-files']).compareDocumentPosition(area) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Check all files now' })).toHaveLength(1);
    const button = within(area).getByRole('button', { name: 'Check all files now' });
    expect(within(area).queryByText('Checking…')).not.toBeInTheDocument();
    const statusReads = calls.filter((call) => call.startsWith('GET /api/ops/status')).length;

    // Two quick presses post once; the button waits while the pass runs.
    await userEvent.dblClick(button);
    expect(await within(area).findByText('Checking…')).toBeInTheDocument();
    expect(button).toBeDisabled();
    expect(posts(calls)).toHaveLength(1);

    // It asks until the pass is done, then says the counts in plain words.
    const words = await within(area).findByText(
      'Checked 12 stored files: 9 clean, 1 with a threat, 1 not checked because no antivirus answered, 1 missing.',
      {},
      { timeout: 8_000 },
    );
    expect(polls(calls)).toHaveLength(2);
    expect(within(area).queryByText('Checking…')).not.toBeInTheDocument();
    expect(button).toBeEnabled();
    expect(bannedWordsIn(words.textContent)).toEqual([]);
    expect(posts(calls)).toHaveLength(1);
    // The tiles are read again, so the stored-files tile shows the new pass.
    await waitFor(() => {
      expect(calls.filter((call) => call.startsWith('GET /api/ops/status')).length).toBe(
        statusReads + 1,
      );
    });
    // The page stops asking once the pass is done.
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(polls(calls)).toHaveLength(2);
  });

  it('a contributor sees no button', async () => {
    const calls = stub({ role: 'contributor' });
    renderStatus();
    await screen.findByRole('list', { name: 'Checks' });
    await screen.findByText('Want to use Rampart on another computer?');
    expect(screen.queryByRole('button', { name: 'Check all files now' })).not.toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Check all stored files' })).not.toBeInTheDocument();
    expect(calls.some((call) => call.includes(FILE_CHECK_URL))).toBe(false);
  });

  it('no button without a stored-files tile', async () => {
    stub({ status: statusWith({}, ['running', 'antivirus']) });
    renderStatus();
    await screen.findByRole('list', { name: 'Checks' });
    await screen.findByText('Want to use Rampart on another computer?');
    expect(screen.queryByRole('button', { name: 'Check all files now' })).not.toBeInTheDocument();
  });

  it('a failed post shows plain words and the button comes back', async () => {
    const calls = stub({ post: 'fail' });
    renderStatus();
    const area = await fileCheckArea();
    const button = within(area).getByRole('button', { name: 'Check all files now' });
    await userEvent.click(button);
    const alert = await within(area).findByRole('alert');
    expect(alert).toHaveTextContent("Couldn't start the check just now. Try again in a minute.");
    // The failure shows in the stored-files tile, with the button.
    expect(screen.getByRole('listitem', { name: `GO ${LINES['stored-files']}` })).toContainElement(
      alert,
    );
    expect(button).toBeEnabled();
    expect(within(area).queryByText('Checking…')).not.toBeInTheDocument();
    expect(polls(calls)).toHaveLength(0);
    expect(screen.getByRole('list', { name: 'Checks' })).toBeInTheDocument();
  });

  it('a failed poll stops asking and says so', async () => {
    const calls = stub({ post: { running: true, lastPass: null }, gets: ['fail'] });
    renderStatus();
    const area = await fileCheckArea();
    await userEvent.click(within(area).getByRole('button', { name: 'Check all files now' }));
    const alert = await within(area).findByRole('alert', {}, { timeout: 5_000 });
    expect(alert).toHaveTextContent(
      "Couldn't tell whether the check finished. Open this page again in a minute to see.",
    );
    expect(within(area).getByRole('button', { name: 'Check all files now' })).toBeEnabled();
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(polls(calls)).toHaveLength(1);
  });

  it('a pass that stopped before it finished says so', async () => {
    // The pass ends with the earlier pass still the last one: it recorded nothing.
    for (const lastPass of [EARLIER, null]) {
      stub({
        post: { running: true, lastPass },
        gets: [{ running: false, lastPass }],
      });
      const view = renderStatus();
      const area = await fileCheckArea();
      await userEvent.click(within(area).getByRole('button', { name: 'Check all files now' }));
      expect(await within(area).findByRole('alert', {}, { timeout: 5_000 })).toHaveTextContent(
        'The check stopped before it finished. Try again.',
      );
      view.unmount();
    }
  });

  it('a pass already done when the post answers shows its counts without asking', async () => {
    const calls = stub({ post: { running: false, lastPass: pass({ checked: 1, clean: 1 }) } });
    renderStatus();
    const area = await fileCheckArea();
    await userEvent.click(within(area).getByRole('button', { name: 'Check all files now' }));
    expect(await within(area).findByText('Checked 1 stored file: 1 clean.')).toBeInTheDocument();
    expect(polls(calls)).toHaveLength(0);
  });

  it('the counts read in plain words for every mix', async () => {
    const cases: [Partial<FileCheckLastPass>, string][] = [
      [{ checked: 0 }, 'There were no stored files to check.'],
      [{ checked: 2, clean: 2 }, 'Checked 2 stored files: 2 clean.'],
      [{ checked: 1, threats: 1 }, 'Checked 1 stored file: 1 with a threat.'],
      [
        { checked: 2, notChecked: 2 },
        'Checked 2 stored files: 2 not checked because no antivirus answered.',
      ],
      [{ checked: 1, missing: 1 }, 'Checked 1 stored file: 1 missing.'],
    ];
    for (const [counts, words] of cases) {
      stub({ post: { running: false, lastPass: pass(counts) } });
      const view = renderStatus();
      const area = await fileCheckArea();
      await userEvent.click(within(area).getByRole('button', { name: 'Check all files now' }));
      const found = await within(area).findByText(words);
      expect(bannedWordsIn(found.textContent)).toEqual([]);
      // A threat is said as an error; every other end calmly.
      expect(found.closest('[role]')).toHaveAttribute(
        'role',
        (counts.threats ?? 0) > 0 ? 'alert' : 'status',
      );
      view.unmount();
    }
  });

  it('leaving the page stops the asking', async () => {
    const calls = stub({
      post: { running: true, lastPass: null },
      gets: [{ running: true, lastPass: null }],
    });
    const view = renderStatus();
    const area = await fileCheckArea();
    await userEvent.click(within(area).getByRole('button', { name: 'Check all files now' }));
    await within(area).findByText('Checking…');
    view.unmount();
    const asked = polls(calls).length;
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    expect(polls(calls)).toHaveLength(asked);
  });

  it('leaving the page while it asks stops the asking once the answer comes', async () => {
    let release = () => {};
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const calls = stub({ post: { running: true, lastPass: null }, hold });
    const view = renderStatus();
    const area = await fileCheckArea();
    await userEvent.click(within(area).getByRole('button', { name: 'Check all files now' }));
    await waitFor(
      () => {
        expect(polls(calls)).toHaveLength(1);
      },
      { timeout: 3_000 },
    );
    // The answer to that ask ("still running") arrives after the page is gone.
    view.unmount();
    release();
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    expect(polls(calls)).toHaveLength(1);
  });
});
