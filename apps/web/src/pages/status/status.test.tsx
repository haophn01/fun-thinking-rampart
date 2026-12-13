import {
  STATUS_CHECKS,
  STEPS_IDS,
  bannedWordsIn,
  statusResponseSchema,
  type RestoreNotice,
  type StatusCheckId,
  type StatusResponse,
  type StepsId,
} from '@rampart/api/contract';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthedApp } from '../../App';
import { SessionProvider } from '../../auth/session';
import { SHOW_ME_HOW } from './show-me-how';
import { StatusPage } from './StatusPage';

vi.setConfig({ testTimeout: 15_000 });

/** A status answer as an api or a fake sends it: `restoreNotice` may be left out. */
type StatusFake = Omit<StatusResponse, 'restoreNotice'> & {
  restoreNotice?: StatusResponse['restoreNotice'];
};

const DETAILS = ['Version 1.0.0', 'Mode: installed', 'Data folder: C:\\ProgramData\\Rampart'];

const LINES: Record<StatusCheckId, string> = {
  running: 'Rampart is running',
  backup: 'Backed up in the last two days',
  'backup-test': 'A backup was tested this week',
  'recovery-sheet': 'Your Recovery Sheet is in use',
  'stored-files': 'No stored file has a threat (checked 3 hours ago)',
  antivirus: 'Uploads are checked by Norton 360',
  network: 'Other computers can reach Rampart',
  'disk-encrypted': 'Disk is encrypted',
  updates: 'Rampart is up to date',
};

/** Every check in the contract's order, each GO unless `overrides` says otherwise. */
function checksWith(
  overrides: Partial<Record<StatusCheckId, { state: 'go' | 'nogo' | 'na'; line?: string }>> = {},
): StatusResponse['checks'] {
  return STATUS_CHECKS.map((id) => ({
    id,
    state: overrides[id]?.state ?? ('go' as const),
    line: overrides[id]?.line ?? LINES[id],
    details: id === 'running' ? ['Started 10:02'] : id === 'network' ? ['Profile: Private'] : [],
    warning: null,
  }));
}

const OK: StatusFake = {
  answer: { kind: 'ok' },
  checks: checksWith(),
  details: DETAILS,
};

/** The check each todo is about, and its title. */
const TODO_FOR: Record<StepsId, { check: StatusCheckId; title: string; text: string }> = {
  'network-private': {
    check: 'network',
    title: 'Make this network private',
    text: 'Other computers can only reach Rampart on a private network.',
  },
  'bitlocker-on': {
    check: 'disk-encrypted',
    title: 'Turn on disk encryption',
    text: 'Anyone who takes this computer could read your files.',
  },
  'backup-drive': {
    check: 'backup',
    title: 'Plug the backup drive back in',
    text: 'Rampart cannot reach the place your backups go.',
  },
  'update-install': {
    check: 'updates',
    title: 'Install the new version',
    text: 'A new version is waiting for you.',
  },
  'update-failed': {
    check: 'updates',
    title: 'The last update did not finish',
    text: 'Rampart went back to the version you had.',
  },
  'antivirus-on': {
    check: 'antivirus',
    title: 'Turn on your antivirus',
    text: 'No antivirus on this computer is checking the files people upload.',
  },
};

function todo(steps: StepsId): StatusFake {
  const { check, title, text } = TODO_FOR[steps];
  return {
    answer: {
      kind: 'todo',
      check,
      title,
      text,
      action: { kind: 'steps', steps, label: 'Show me how' },
    },
    checks: checksWith({ [check]: { state: 'nogo', line: `${LINES[check]} (not yet)` } }),
    details: DETAILS,
  };
}

function linkTodo(to: '/backups' | '/backups/recovery-sheet' | '/backups/check'): StatusFake {
  return {
    answer: {
      kind: 'todo',
      check: 'recovery-sheet',
      title: 'Make your Recovery Sheet',
      text: 'It is the way back in if the computer is lost.',
      action: { kind: 'link', to, label: 'Make it now' },
    },
    checks: checksWith({ 'recovery-sheet': { state: 'nogo', line: 'No Recovery Sheet yet' } }),
    details: DETAILS,
  };
}

const UP_TO_DATE = {
  state: 'up-to-date',
  installed: '1.2.0',
  latest: '1.2.0',
  url: null,
  checkedAt: '2026-12-03T10:00:00.000Z',
};

/** Each answer of Check for updates, and the words and link it shows. */
const UPDATES: { body: unknown; words: string; link?: string }[] = [
  { body: UP_TO_DATE, words: 'Rampart is up to date.' },
  {
    body: {
      state: 'available',
      installed: '1.2.0',
      latest: '1.3.0',
      url: 'https://example.com/rampart/releases/v1.3.0',
      checkedAt: '2026-12-03T10:00:00.000Z',
    },
    words: 'A newer Rampart is ready.',
    link: 'https://example.com/rampart/releases/v1.3.0',
  },
  {
    body: { ...UP_TO_DATE, state: 'offline', latest: null },
    words:
      "Couldn't reach the place that shares updates. Check this computer's internet and try again.",
  },
  {
    body: { ...UP_TO_DATE, state: 'unavailable', latest: null },
    words: "Rampart can't check for updates yet. Ask the person who helps you.",
  },
];

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status });
}

interface Extras {
  role?: 'admin' | 'contributor';
  /** What `POST /api/ops/updates/check` answers. */
  update?: unknown;
}

/**
 * Answers `/api/session`, `/api/ops/status` (from a queue; the last answer repeats), the update
 * check and the dismissal. Returns the status paths asked and the writes made.
 */
function stubStatus(...answers: (StatusFake | 'fail')[]) {
  return stubWith({}, ...answers);
}

function stubWith(extras: Extras, ...answers: (StatusFake | 'fail')[]) {
  for (const answer of answers) {
    if (answer !== 'fail') expect(statusResponseSchema.safeParse(answer).success).toBe(true);
  }
  const asked: string[] = [];
  const posted: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((path: string, init?: RequestInit) => {
      if (path === '/api/session') {
        return Promise.resolve(
          json({
            setupRequired: false,
            user: {
              id: 'u-1',
              email: 'a@example.com',
              displayName: 'Ada',
              role: extras.role ?? 'admin',
            },
            csrfToken: 'c',
          }),
        );
      }
      if (init?.method === 'POST') {
        posted.push(path);
        if (path === '/api/ops/updates/check' && extras.update !== undefined) {
          return Promise.resolve(json(extras.update));
        }
        if (path === '/api/ops/updates/dismiss') {
          return Promise.resolve(
            json({ at: '2026-12-03T10:00:00.000Z', resultAt: '2026-12-03T09:00:00.000Z' }),
          );
        }
        return Promise.resolve(
          json({ error: { code: 'internal_error', message: 'x', requestId: 'r' } }, 500),
        );
      }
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
  Object.defineProperty(asked, 'posted', { value: posted });
  return asked as string[] & { posted: string[] };
}

function Where() {
  return <p data-testid="where">{useLocation().pathname}</p>;
}

function renderStatus() {
  return render(
    <SessionProvider>
      <MemoryRouter initialEntries={['/status']}>
        <StatusPage />
        <Where />
      </MemoryRouter>
    </SessionProvider>,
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
    // The tiles follow the contract's order, one GO plug and one plain line each; an admin's
    // stored-files tile also holds "Check all files now".
    expect(tiles.map((tile) => tile.textContent)).toEqual(
      STATUS_CHECKS.map((id) =>
        id === 'stored-files' ? `GO${LINES[id]}Check all files now` : `GO${LINES[id]}`,
      ),
    );
    tiles.forEach((tile, i) => {
      expect(tile).toHaveAccessibleName(`GO ${LINES[STATUS_CHECKS[i] ?? 'running']}`);
    });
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
    expect(redTiles[STATUS_CHECKS.indexOf('network')]).toHaveTextContent('NO GO');
    expect(redTiles).toHaveLength(STATUS_CHECKS.length);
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

    // A link todo: one button, and it opens its page.
    stubStatus(linkTodo('/backups/recovery-sheet'));
    renderStatus();
    const linkBlock = (await screen.findAllByRole('region', { name: /1 THING TO DO/ })).at(-1);
    expect(linkBlock).toBeDefined();
    const linkButtons = within(linkBlock as HTMLElement).getAllByRole('button');
    expect(linkButtons).toHaveLength(1);
    expect(linkButtons[0]).toHaveTextContent('Make it now');
    await userEvent.click(linkButtons[0] as HTMLElement);
    expect(screen.getAllByTestId('where').at(-1)).toHaveTextContent('/backups/recovery-sheet');

    // The new steps are numbered, and each is more than a pointer to the helper.
    for (const id of ['backup-drive', 'update-install', 'update-failed'] as const) {
      cleanup();
      stubStatus(todo(id));
      renderStatus();
      const block = await screen.findByRole('region', { name: /1 THING TO DO/ });
      await userEvent.click(within(block).getByRole('button', { name: 'Show me how' }));
      const list = screen.getByRole('list', { name: /^How to / });
      const items = within(list).getAllByRole('listitem');
      expect(items.length, id).toBeGreaterThanOrEqual(3);
      expect(items.map((item) => item.textContent.charAt(0))).toEqual(
        items.map((_, i) => String(i + 1)),
      );
    }
  });

  it('every steps id has its words', async () => {
    // Each id the api can name has numbered steps here, more than a pointer to the helper, and
    // none of them holds a technical word.
    for (const id of STEPS_IDS) {
      const steps = SHOW_ME_HOW[id] as readonly string[] | undefined;
      expect(steps, id).toBeDefined();
      expect(steps?.length, id).toBeGreaterThanOrEqual(3);
      for (const step of steps ?? []) expect(bannedWordsIn(step), `${id}: ${step}`).toEqual([]);
    }
    // The antivirus steps show from its todo, numbered, and end by checking again.
    stubStatus(todo('antivirus-on'));
    renderStatus();
    const block = await screen.findByRole('region', { name: /1 THING TO DO/ });
    await userEvent.click(within(block).getByRole('button', { name: 'Show me how' }));
    const list = screen.getByRole('list', { name: 'How to turn on your antivirus' });
    const items = within(list).getAllByRole('listitem');
    expect(items.length).toBeGreaterThanOrEqual(3);
    expect(items.at(-1)).toHaveTextContent('I did it. Check again');
    expect(list).toHaveTextContent(/Windows Security/);
    expect(list).toHaveTextContent(/Norton/);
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
    const unknown: StatusFake = {
      ...OK,
      checks: checksWith({
        'disk-encrypted': { state: 'na', line: 'Couldn’t check the disk' },
      }),
    };
    stubStatus('fail', unknown);
    renderStatus();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent("Couldn't load the status page.");
    await userEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    const tiles = await screen.findByRole('list', { name: 'Checks' });
    const unsure = within(tiles).getAllByRole('listitem')[STATUS_CHECKS.indexOf('disk-encrypted')];
    expect(unsure).toHaveAccessibleName(/—.*Couldn’t check the disk/);
    const okBlock = screen.getByRole('region', { name: /ALL OK/ });
    // The title stays true when a check couldn't run, and the tile keeps its reason visible.
    expect(within(okBlock).getByRole('heading', { level: 2 })).toHaveTextContent(
      'Rampart is running',
    );
    expect(okBlock).toHaveTextContent('A check below couldn’t run');
    expect(unsure).toHaveTextContent('Couldn’t check the disk');
  });

  it('Check for updates says what it found', async () => {
    for (const update of UPDATES) {
      stubWith({ update: update.body }, OK);
      const view = renderStatus();
      await screen.findByRole('list', { name: 'Checks' });
      await userEvent.click(await screen.findByRole('button', { name: 'Check for updates' }));
      const found = await screen.findByText(update.words);
      if (update.link !== undefined) {
        const link = within(found.closest('div') as HTMLElement).getByRole('link');
        expect(link).toHaveAttribute('href', update.link);
        expect(link).toHaveTextContent('Version 1.3.0');
      } else {
        expect(within(found.closest('div') as HTMLElement).queryByRole('link')).toBeNull();
      }
      view.unmount();
    }
    // A contributor does not get the button.
    stubWith({ role: 'contributor' }, OK);
    renderStatus();
    await screen.findByRole('list', { name: 'Checks' });
    await screen.findByText('Want to use Rampart on another computer?');
    expect(screen.queryByRole('button', { name: 'Check for updates' })).not.toBeInTheDocument();
    // A failed check says so, and keeps the page.
    cleanup();
    stubWith({ update: { error: 'x' } }, OK);
    renderStatus();
    await userEvent.click(await screen.findByRole('button', { name: 'Check for updates' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "Couldn't check for updates just now. Try again in a minute.",
    );
    expect(screen.getByRole('list', { name: 'Checks' })).toBeInTheDocument();
  });

  it('a failed update can be dismissed', async () => {
    const asked = stubWith({}, todo('update-failed'), OK);
    renderStatus();
    const red = await screen.findByRole('region', { name: /1 THING TO DO/ });
    // The dismissal waits for the steps: the helper's story comes first.
    expect(screen.queryByRole('button', { name: 'OK, got it' })).not.toBeInTheDocument();
    await userEvent.click(within(red).getByRole('button', { name: 'Show me how' }));
    await userEvent.click(screen.getByRole('button', { name: 'OK, got it' }));
    expect(await screen.findByRole('region', { name: /ALL OK/ })).toBeInTheDocument();
    expect(asked.posted).toEqual(['/api/ops/updates/dismiss']);
    expect(asked.at(-1)).toBe('/api/ops/status?fresh=true');
    expect(screen.queryByRole('button', { name: 'OK, got it' })).not.toBeInTheDocument();
    // Other todos have no such button.
    cleanup();
    stubWith({}, todo('update-install'));
    renderStatus();
    await userEvent.click(await screen.findByRole('button', { name: 'Show me how' }));
    expect(screen.queryByRole('button', { name: 'OK, got it' })).not.toBeInTheDocument();
  });

  it('the status page says how a cut-short restore ended', async () => {
    // The restore task's sentences (contract "The restore journal"), with the outcome each has.
    const notices: { outcome: RestoreNotice['outcome']; message: string }[] = [
      {
        outcome: 'rolled-back',
        message:
          'A restore was cut short before it finished, so Rampart put your data back as it was before the restore.',
      },
      {
        outcome: 'rolled-back',
        message: 'A restore was cut short before it changed anything, so your data is as it was.',
      },
      {
        outcome: 'restored',
        message:
          "A restore was cut short after the backup's data was in place, so Rampart finished it: you're using the backup made 2026-12-01.",
      },
      {
        outcome: 'refused',
        message:
          "A restore was cut short, and Rampart couldn't tell how far it got, so it changed nothing more. Ask your IT helper before using Rampart.",
      },
      {
        outcome: 'not-put-back',
        message:
          "Rampart couldn't restore this backup, and couldn't put everything back as it was. Ask your IT helper before using Rampart.",
      },
    ];
    // Said as an error (red, and read out at once) when the task couldn't tell what happened, or
    // couldn't put everything back; calmly otherwise.
    const isError = (outcome: RestoreNotice['outcome']) =>
      outcome === 'refused' || outcome === 'not-put-back';
    for (const base of [OK, todo('network-private')]) {
      for (const { outcome, message } of notices) {
        const label = `${base.answer.kind} ${outcome}: ${message}`;
        stubStatus({
          ...base,
          restoreNotice: { outcome, at: '2026-12-04T10:00:00.000Z', message },
        });
        const view = renderStatus();
        const sentence = await screen.findByText(message);
        // One sentence, in a look control that says it calmly, or as an error.
        const box = sentence.closest('[role]');
        expect(box, label).not.toBeNull();
        expect(box?.getAttribute('role'), label).toBe(isError(outcome) ? 'alert' : 'status');
        expect(box?.getAttribute('data-tone'), label).toBe(isError(outcome) ? 'error' : 'info');
        expect(box?.textContent, label).toBe(message);
        // Under the answer, above the tiles.
        const answer = screen.getByRole('region', { name: /ALL OK|1 THING TO DO/ });
        const tiles = screen.getByRole('list', { name: 'Checks' });
        expect(
          answer.compareDocumentPosition(sentence) & Node.DOCUMENT_POSITION_FOLLOWING,
          label,
        ).toBeTruthy();
        expect(
          sentence.compareDocumentPosition(tiles) & Node.DOCUMENT_POSITION_FOLLOWING,
          label,
        ).toBeTruthy();
        expect(bannedWordsIn(mainText(view.container)), label).toEqual([]);
        view.unmount();
      }
    }

    // Nothing to say (null), or an answer without the field: no sentence, and no box for one.
    for (const answer of [{ ...OK, restoreNotice: null }, OK]) {
      stubStatus(answer);
      const view = renderStatus();
      await screen.findByRole('list', { name: 'Checks' });
      expect(screen.queryByText(/cut short/)).not.toBeInTheDocument();
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      view.unmount();
    }
  });

  it('no technical words on the main screens', async () => {
    const answers = [
      OK,
      todo('network-private'),
      todo('bitlocker-on'),
      todo('backup-drive'),
      todo('update-install'),
      todo('update-failed'),
      todo('antivirus-on'),
      linkTodo('/backups'),
    ];
    for (const answer of answers) {
      stubWith({ update: UP_TO_DATE }, answer);
      const view = renderStatus();
      await screen.findByRole('list', { name: 'Checks' });
      if (answer.answer.kind === 'todo' && answer.answer.action.kind === 'steps') {
        await userEvent.click(screen.getByRole('button', { name: 'Show me how' }));
      }
      // Every state of Check for updates is words too.
      for (const update of UPDATES) {
        stubWith({ update: update.body }, answer);
        await userEvent.click(await screen.findByRole('button', { name: 'Check for updates' }));
        await screen.findByText(update.words);
        expect(bannedWordsIn(mainText(view.container)), update.words).toEqual([]);
      }
      const text = mainText(view.container);
      expect(text.length).toBeGreaterThan(50);
      expect(bannedWordsIn(text), text).toEqual([]);
      view.unmount();
    }

    // And the wizard's own screens: the helper question, and each kind of computer.
    const wizard = (done: boolean) => ({
      required: true,
      steps: [
        { id: 'account', done: true },
        { id: 'two-step', done: true },
        { id: 'helper', done },
        { id: 'backup-place', done },
        { id: 'recovery-sheet', done },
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
      await screen.findByText(helperDone ? 'STEP 6 OF 6' : 'STEP 3 OF 6');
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
