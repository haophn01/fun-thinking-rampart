import {
  bannedWordsIn,
  statusResponseSchema,
  type StatusResponse,
  type StepsId,
} from '@rampart/api/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthedApp } from '../../App';
import { StatusPage } from './StatusPage';

vi.setConfig({ testTimeout: 15_000 });

const DETAILS = ['Version 1.0.0', 'Mode: installed', 'Data folder: C:\\ProgramData\\Rampart'];

const OK: StatusResponse = {
  answer: { kind: 'ok' },
  checks: [
    { id: 'running', state: 'go', line: 'Rampart is running', details: ['Started 10:02'] },
    {
      id: 'network',
      state: 'go',
      line: 'Other computers can reach Rampart',
      details: ['Profile: Private'],
    },
    { id: 'disk-encrypted', state: 'go', line: 'Disk is encrypted', details: ['BitLocker: on'] },
  ],
  details: DETAILS,
};

function todo(steps: StepsId): StatusResponse {
  const network = steps === 'network-private';
  return {
    answer: {
      kind: 'todo',
      check: network ? 'network' : 'disk-encrypted',
      title: network ? 'Make this network private' : 'Turn on disk encryption',
      text: network
        ? 'Other computers can only reach Rampart on a private network.'
        : 'Anyone who takes this computer could read your files.',
      action: { kind: 'steps', steps, label: 'Show me how' },
    },
    checks: OK.checks.map((check) =>
      check.id === (network ? 'network' : 'disk-encrypted')
        ? {
            ...check,
            state: 'nogo' as const,
            line: network ? 'Other computers can’t reach Rampart' : 'Disk isn’t encrypted',
          }
        : check,
    ),
    details: DETAILS,
  };
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status });
}

/** Answers `/api/ops/status` from a queue (the last answer repeats); records every path. */
function stubStatus(...answers: (StatusResponse | 'fail')[]) {
  for (const answer of answers) {
    if (answer !== 'fail') expect(statusResponseSchema.safeParse(answer).success).toBe(true);
  }
  const asked: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((path: string) => {
      asked.push(path);
      const answer = answers[Math.min(asked.length, answers.length) - 1];
      if (answer === undefined || answer === 'fail') {
        return Promise.resolve(
          json({ error: { code: 'internal_error', message: 'x', requestId: 'r' } }, 500),
        );
      }
      return Promise.resolve(json(answer));
    }),
  );
  return asked;
}

function renderStatus() {
  return render(
    <MemoryRouter initialEntries={['/status']}>
      <StatusPage />
    </MemoryRouter>,
  );
}

/** The page's text outside "Details for your IT helper" and outside addresses. */
function mainText(root: HTMLElement): string {
  const clone = root.cloneNode(true) as HTMLElement;
  clone.querySelectorAll('[hidden]').forEach((node) => {
    node.remove();
  });
  const ask = [...clone.querySelectorAll('button')].find((button) =>
    button.textContent.startsWith('Details for your IT helper'),
  );
  ask?.closest('div')?.remove();
  return clone.textContent.replace(/https?:\/\/\S+/g, '');
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Status page', () => {
  it('the status page shows one answer, then every check in words', async () => {
    const asked = stubStatus(OK);
    const ok = renderStatus();
    // All OK: the blue block, no button in it; every tile says GO in words.
    const block = await screen.findByRole('region', { name: /ALL OK/ });
    expect(within(block).getByText('ALL OK')).toBeInTheDocument();
    expect(within(block).queryByRole('button')).not.toBeInTheDocument();
    const tiles = within(screen.getByRole('list', { name: 'Checks' })).getAllByRole('listitem');
    expect(tiles.map((tile) => tile.textContent)).toEqual([
      'GORampart is running',
      'GOOther computers can reach Rampart',
      'GODisk is encrypted',
    ]);
    // IT details stay hidden until asked for, then hold the details and each check's own.
    const itToggle = screen.getByRole('button', { name: /Details for your IT helper/ });
    expect(itToggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByText('Version 1.0.0')).not.toBeVisible();
    await userEvent.click(itToggle);
    expect(screen.getByText('Version 1.0.0')).toBeVisible();
    expect(screen.getByText('Started 10:02')).toBeVisible();
    expect(asked).toEqual(['/api/ops/status']);
    ok.unmount();

    // A todo: the red block with exactly one button, "Show me how".
    const todoAsked = stubStatus(todo('network-private'), OK);
    renderStatus();
    const red = await screen.findByRole('region', { name: /1 THING TO DO/ });
    expect(within(red).getByRole('heading', { level: 2 })).toHaveTextContent(
      'Make this network private',
    );
    expect(within(red).getAllByRole('button')).toHaveLength(1);
    const redTiles = within(screen.getByRole('list', { name: 'Checks' })).getAllByRole('listitem');
    expect(redTiles[1]).toHaveTextContent('NO GO');
    expect(screen.queryByRole('list', { name: /How to/ })).not.toBeInTheDocument();
    await userEvent.click(within(red).getByRole('button', { name: 'Show me how' }));
    // The steps show, and the block's one button now rechecks.
    const steps = screen.getByRole('list', { name: 'How to make this network private' });
    expect(within(steps).getAllByRole('listitem')).toHaveLength(5);
    expect(within(red).getAllByRole('button')).toHaveLength(1);
    await userEvent.click(within(red).getByRole('button', { name: 'I did it. Check again' }));
    // It asks for a fresh run, and the answer changes to All OK.
    expect(await screen.findByRole('region', { name: /ALL OK/ })).toBeInTheDocument();
    expect(todoAsked).toEqual(['/api/ops/status', '/api/ops/status?fresh=true']);
    expect(screen.queryByRole('list', { name: /How to/ })).not.toBeInTheDocument();
  });

  it('keeps the steps open when the check still fails, and keeps the page when a check cannot run', async () => {
    const asked = stubStatus(todo('bitlocker-on'), todo('bitlocker-on'), 'fail');
    renderStatus();
    const red = await screen.findByRole('region', { name: /1 THING TO DO/ });
    await userEvent.click(within(red).getByRole('button', { name: 'Show me how' }));
    expect(
      screen.getByRole('list', { name: 'How to turn on disk encryption' }),
    ).toBeInTheDocument();
    await userEvent.click(within(red).getByRole('button', { name: 'I did it. Check again' }));
    await waitFor(() => {
      expect(asked).toHaveLength(2);
    });
    // Still a todo, steps still showing.
    expect(await screen.findByRole('region', { name: /1 THING TO DO/ })).toBeInTheDocument();
    expect(
      screen.getByRole('list', { name: 'How to turn on disk encryption' }),
    ).toBeInTheDocument();
    // A failed recheck keeps what was on screen and says it in plain words.
    await userEvent.click(
      within(screen.getByRole('region', { name: /1 THING TO DO/ })).getByRole('button', {
        name: 'I did it. Check again',
      }),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "Couldn't check just now. Try again in a minute.",
    );
    expect(screen.getByRole('region', { name: /1 THING TO DO/ })).toBeInTheDocument();
  });

  it('shows — in words for a check that could not run, and a plain failure with Retry', async () => {
    const unknown: StatusResponse = {
      ...OK,
      checks: OK.checks.map((check) =>
        check.id === 'disk-encrypted'
          ? { ...check, state: 'na' as const, line: 'Couldn’t check the disk' }
          : check,
      ),
    };
    stubStatus('fail', unknown);
    renderStatus();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent("Couldn't load the status page.");
    await userEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    const tiles = await screen.findByRole('list', { name: 'Checks' });
    const unsure = within(tiles).getAllByRole('listitem')[2];
    expect(unsure).toHaveAccessibleName(/—.*Couldn’t check the disk/);
    const okBlock = screen.getByRole('region', { name: /ALL OK/ });
    // The title stays true when a check couldn't run, and the tile keeps its reason visible.
    expect(within(okBlock).getByRole('heading', { level: 2 })).toHaveTextContent(
      'Rampart is running',
    );
    expect(okBlock).toHaveTextContent('A check below couldn’t run');
    expect(unsure).toHaveTextContent('Couldn’t check the disk');
  });

  it('no technical words on the main screens', async () => {
    for (const answer of [OK, todo('network-private'), todo('bitlocker-on')]) {
      stubStatus(answer);
      const view = renderStatus();
      await screen.findByRole('list', { name: 'Checks' });
      if (answer.answer.kind === 'todo') {
        await userEvent.click(screen.getByRole('button', { name: 'Show me how' }));
      }
      const text = mainText(view.container);
      expect(text.length).toBeGreaterThan(50);
      expect(bannedWordsIn(text), text).toEqual([]);
      view.unmount();
    }

    // And the wizard's own screens: the helper question, and each kind of computer.
    vi.stubGlobal('location', new URL('https://shop-pc/'));
    const wizard = (done: boolean) => ({
      required: true,
      steps: [
        { id: 'account', done: true },
        { id: 'two-step', done: true },
        { id: 'helper', done },
        { id: 'trust', done: false },
      ],
      finishedAt: null,
    });
    const trust = {
      available: true,
      address: 'https://SHOP-PC',
      names: ['SHOP-PC'],
      rootSha256: 'a'.repeat(64),
      windowsFile: 'Trust-Rampart-SHOP-PC.cmd',
      otherFile: 'Rampart-SHOP-PC.crt',
    };
    for (const helperDone of [false, true]) {
      const answers: Record<string, unknown> = {
        '/api/session': {
          setupRequired: false,
          user: { id: 'u-1', email: 'a@example.com', displayName: 'Ada', role: 'admin' },
          csrfToken: 'c',
        },
        '/api/ops/wizard': wizard(helperDone),
        '/api/ops/trust': trust,
      };
      vi.stubGlobal(
        'fetch',
        vi.fn((path: string) => Promise.resolve(json(answers[path] ?? {}))),
      );
      const screenView = render(
        <MemoryRouter>
          <AuthedApp />
        </MemoryRouter>,
      );
      await screen.findByText(helperDone ? 'STEP 4 OF 4' : 'STEP 3 OF 4');
      const kinds = helperDone
        ? ['Windows', 'Mac', 'iPhone or iPad', 'Android', 'Only this computer']
        : [];
      for (const name of kinds) {
        await userEvent.click(await screen.findByRole('radio', { name }));
        const text = mainText(screenView.container);
        expect(bannedWordsIn(text), text).toEqual([]);
      }
      const text = mainText(screenView.container);
      expect(text).toMatch(/STEP/);
      expect(bannedWordsIn(text), text).toEqual([]);
      screenView.unmount();
    }
  });
});
