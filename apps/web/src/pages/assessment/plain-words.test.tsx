import { getHelp, loadCatalog, loadHelp, type RequirementHelp } from '@rampart/catalog';
import { evaluateAssessment } from '@rampart/rules';
import { configure, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthedApp } from '../../App';
import { morphName } from '../../look/Morph';
import { PlainWords } from './PlainWords';

// jsdom has no view transitions: React's ViewTransition becomes a marker span with its props.
vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  function MarkedViewTransition({ children, ...props }: Record<string, unknown>) {
    const data: Record<string, unknown> = {};
    for (const prop of ['name', 'share'])
      if (typeof props[prop] === 'string') data[`data-${prop}`] = props[prop];
    return actual.createElement('span', data, children as ReactNode);
  }
  return { ...actual, ViewTransition: MarkedViewTransition };
});

// No requirement's help is fixed as drafted or not: `NO_HELP` has none here, whatever is bundled.
vi.mock('@rampart/catalog', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@rampart/catalog')>();
  return {
    ...actual,
    getHelp: vi.fn((id: string) => (id === 'CM.L2-3.4.2' ? undefined : actual.getHelp(id))),
  };
});
const NO_HELP = 'CM.L2-3.4.2';

configure({ asyncUtilTimeout: 5000 });
vi.setConfig({ testTimeout: 15_000 });

const catalog = loadCatalog();
const notes = loadHelp().notes;
const ADMIN = { id: 'u-1', email: 'ada@example.com', displayName: 'Ada Admin', role: 'admin' };
const KEY = 'rampart.plainWords';
const DRAFT = 'DRAFT — NOT YET REVIEWED';

function json(status: number, body?: unknown) {
  return new Response(body === undefined ? null : JSON.stringify(body), { status });
}

function view() {
  return {
    assessment: {
      id: 'a-1',
      type: 'self',
      conditionalStatusDate: null,
      catalogVersion: catalog.version,
      updatedAt: '2026-11-23T10:00:00.000Z',
    },
    objectiveResults: [],
    requirementStates: [],
    evaluation: evaluateAssessment(catalog, { objectiveResults: [], implementationLevels: {} }),
    closeout: null,
  };
}

function fakeApi() {
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string) => {
      if (input === '/api/session')
        return Promise.resolve(json(200, { setupRequired: false, user: ADMIN, csrfToken: 'tok' }));
      if (input === '/api/assessment') return Promise.resolve(json(200, view()));
      if (input === '/api/users') return Promise.resolve(json(200, { users: [] }));
      if (input === '/api/health') return Promise.resolve(json(200, { status: 'ok', db: 'ok' }));
      if (input === '/api/ops/wizard')
        return Promise.resolve(json(200, { required: false, steps: [], finishedAt: null }));
      return Promise.resolve(json(404, { error: { code: 'not_found', message: 'x' } }));
    }),
  );
}

async function openDetail(id: string) {
  fakeApi();
  const family = id.slice(0, 2);
  const view = render(
    <MemoryRouter initialEntries={[`/assessment?family=${family}&req=${id}`]}>
      <AuthedApp />
    </MemoryRouter>,
  );
  await screen.findByRole('heading', { level: 2, name: id });
  return view;
}

const detail = () => within(screen.getByRole('region', { name: 'Requirement detail' }));
const foldButton = () => detail().queryByRole('button', { name: 'Plain words' });

beforeEach(() => {
  window.localStorage.clear();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the Plain words fold', () => {
  it('the fold sits under the NIST text, closed', async () => {
    await openDetail('AC.L2-3.1.1');
    const help = getHelp('AC.L2-3.1.1') as RequirementHelp;
    const requirement = catalog.requirements.find((r) => r.id === 'AC.L2-3.1.1');
    const button = foldButton() as HTMLElement;
    expect(button).toHaveAttribute('aria-expanded', 'false');
    const body = document.getElementById(button.getAttribute('aria-controls') ?? '') as HTMLElement;
    expect(body).toHaveAttribute('hidden');

    // Order: NIST text, then the fold, then the objectives.
    const nist = detail().getByText(requirement?.text ?? '');
    const objectives = detail().getByRole('list', { name: 'Objectives' });
    expect(nist.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(
      button.compareDocumentPosition(objectives) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    await userEvent.setup().click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    expect(body).not.toHaveAttribute('hidden');
    const heads = within(body)
      .getAllByRole('heading', { level: 4 })
      .map((h) => h.textContent.replace(/\s+/g, ' ').trim());
    expect(heads).toEqual([
      '01 WHAT IT ASKS',
      '02 EXAMPLE TO ADAPT',
      '03 USUAL EVIDENCE',
      '04 COMMON MISTAKES',
    ]);
    expect(within(body).getByText(help.asks)).toBeInTheDocument();
    for (const item of help.usualEvidence) expect(within(body).getByText(item)).toBeInTheDocument();
    for (const item of help.commonMistakes)
      expect(within(body).getByText(item)).toBeInTheDocument();
    expect(within(body).getByText(notes.fold)).toBeInTheDocument();
    expect(within(body).getByText('Written for NIST SP 800-171 Rev 2.')).toBeInTheDocument();
    // Each mistake carries a hidden Red cross.
    const crosses = [...body.querySelectorAll('[aria-hidden="true"]')].filter(
      (n) => n.textContent === '✕',
    );
    expect(crosses).toHaveLength(help.commonMistakes.length);
  });

  it('draft label and review date', () => {
    // Unreviewed by spread, whatever the bundled entry's stamp.
    const help: RequirementHelp = {
      ...(getHelp('AC.L2-3.1.1') as RequirementHelp),
      reviewedBy: null,
      reviewedOn: null,
    };
    const { unmount } = render(<PlainWords help={help} />);
    expect(screen.getByText(DRAFT)).toBeInTheDocument();
    expect(screen.queryByText(/^Reviewed /)).toBeNull();
    unmount();

    render(<PlainWords help={{ ...help, reviewedBy: 'Ada', reviewedOn: '2026-12-20' }} />);
    expect(screen.getByText('Reviewed 2026-12-20')).toBeInTheDocument();
    expect(screen.queryByText(DRAFT)).toBeNull();
  });

  it('blanks are marked', () => {
    const help = getHelp('AC.L2-3.1.1') as RequirementHelp;
    const example = { ...help, exampleStatement: 'Only [3 staff] use [the PC] daily.' };
    window.localStorage.setItem(KEY, 'open');
    render(<PlainWords help={example} />);
    const blanks = [...document.querySelectorAll('[data-blank]')];
    expect(blanks.map((b) => b.textContent)).toEqual(['[3 staff]', '[the PC]']);
    const paragraph = blanks[0]?.parentElement as HTMLElement;
    expect(paragraph.textContent).toBe('Only [3 staff] use [the PC] daily.');
    // The text between blanks stays plain: no span around it.
    expect(paragraph.querySelectorAll('span')).toHaveLength(2);
  });

  it('no help, no fold', async () => {
    await openDetail(NO_HELP);
    expect(getHelp).toHaveBeenCalledWith(NO_HELP);
    expect(getHelp(NO_HELP)).toBeUndefined();
    expect(foldButton()).toBeNull();
    expect(detail().queryByText(DRAFT)).toBeNull();
  });

  it('often failed, and only those', async () => {
    const view = await openDetail('AU.L2-3.3.3');
    const source = loadHelp().oftenFailed.source;
    expect(detail().getByRole('img', { name: 'Stamp: OFTEN FAILED' })).toBeInTheDocument();
    expect(detail().getByText(source)).toBeInTheDocument();
    view.unmount();

    await openDetail('AC.L2-3.1.2');
    expect(detail().queryByRole('img', { name: 'Stamp: OFTEN FAILED' })).toBeNull();
    expect(detail().queryByText(source)).toBeNull();
  });

  it('all ten often-failed requirements carry the stamp and source line', async () => {
    for (const id of loadHelp().oftenFailed.ids) {
      const view = await openDetail(id);
      expect(detail().getByRole('img', { name: 'Stamp: OFTEN FAILED' }), id).toBeInTheDocument();
      expect(detail().getByText(loadHelp().oftenFailed.source), id).toBeInTheDocument();
      view.unmount();
    }
  });

  it('open state is remembered', async () => {
    const user = userEvent.setup();
    const view = await openDetail('AC.L2-3.1.1');
    await user.click(foldButton() as HTMLElement);
    expect(window.localStorage.getItem(KEY)).toBe('open');

    // The next requirement, by its row.
    const row = screen
      .getAllByRole('link')
      .find((l) => l.getAttribute('data-requirement') === 'AC.L2-3.1.2') as HTMLElement;
    await user.click(row);
    await screen.findByRole('heading', { level: 2, name: 'AC.L2-3.1.2' });
    expect(foldButton()).toHaveAttribute('aria-expanded', 'true');

    // A remount.
    view.unmount();
    await openDetail('AC.L2-3.1.3');
    expect(foldButton()).toHaveAttribute('aria-expanded', 'true');
  });

  it('morph stays on the title', async () => {
    await openDetail('AU.L2-3.3.3');
    const title = screen.getByRole('heading', { level: 2, name: 'AU.L2-3.3.3' });
    expect(title.textContent).toBe('AU.L2-3.3.3');
    const stamp = detail().getByRole('img', { name: 'Stamp: OFTEN FAILED' });
    expect(title.contains(stamp)).toBe(false);
    // The shared-name boundary wraps the <h2> and nothing else.
    const boundary = title.parentElement as HTMLElement;
    expect(boundary.getAttribute('data-share')).toBe('rp-morph');
    expect(boundary.getAttribute('data-name')).toBe(morphName('req', 'AU.L2-3.3.3'));
    expect(boundary.contains(stamp)).toBe(false);
    expect(stamp.closest('h2')).toBeNull();
  });
});
