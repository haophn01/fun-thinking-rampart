import {
  AI_CHECK_KEYS,
  type AiDraft,
  type Asset,
  type ResponsibilityRow,
} from '@rampart/api/contract';
import { loadCatalog } from '@rampart/catalog';
import { configure, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiError, json, renderSsp, stubApi, type Routes } from './kit/testing';
import { SSP_TABS } from './tabs';

/*
 * The SSP workspace's responsiveness (sprint responsive, S1): placeholders while a section
 * loads, rows that ease in and out inside a transition, the matrix filter that cross-fades as
 * one, and removals said by the table and in Recent. jsdom has no view transitions: React's
 * ViewTransition is swapped for a marker that records its props (and renders only its children,
 * so a table keeps valid nesting), and startTransition is counted.
 */

const seen = vi.hoisted(() => ({
  boundaries: [] as Record<string, unknown>[],
  /** The boundaries that mounted: a new key mounts a new one. */
  mounted: [] as Record<string, unknown>[],
  transitions: 0,
}));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  function MarkedViewTransition({ children, ...props }: { children?: ReactNode; enter?: string }) {
    seen.boundaries.push(props);
    actual.useEffect(() => {
      seen.mounted.push(props);
    }, []);
    return actual.createElement(actual.Fragment, null, children);
  }
  function startTransition(scope: () => void) {
    seen.transitions += 1;
    actual.startTransition(scope);
  }
  return { ...actual, ViewTransition: MarkedViewTransition, startTransition };
});

configure({ asyncUtilTimeout: 5000 });
vi.setConfig({ testTimeout: 20_000 });

const AT = '2026-12-12T10:00:00.000Z';
const CATALOG = loadCatalog();
const IDS = CATALOG.requirements.map((r) => r.id);

beforeEach(() => {
  seen.boundaries.length = 0;
  seen.mounted.length = 0;
  seen.transitions = 0;
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const never = () => new Promise<Response>(() => undefined);

function asset(id: string, name: string): Asset {
  return {
    id,
    name,
    category: 'cui',
    assetType: null,
    owner: null,
    location: null,
    treatment: null,
    outOfScopeJustification: null,
    createdAt: AT,
    updatedAt: AT,
  };
}

// Rows are the rp-row-in boundaries with no update class (a MotionList enters too, as a list).
const rowsIn = () =>
  seen.boundaries.filter((b) => b.enter === 'rp-row-in' && b.update === undefined);
const lists = () => seen.boundaries.filter((b) => b.update === 'rp-list');

describe('SSP sections wait with placeholders', () => {
  const SETTING = {
    available: true,
    on: true,
    quietHours: { startHour: 19, endHour: 6 },
    model: 'qwen3:4b-instruct',
    changedAt: AT,
    ollama: { state: 'running', version: '0.13.5', model: { present: true, sizeBytes: 1 } },
  };
  const held: Routes = {
    'GET /api/system-profile': never,
    'GET /api/ssp/profile': never,
    'GET /api/ssp/roles': never,
    'GET /api/ssp/diagrams': never,
    'GET /api/evidence': never,
    'GET /api/ssp/assets': never,
    'GET /api/ssp/providers': never,
    'GET /api/ssp/responsibilities': never,
    'GET /api/ssp/document-control': never,
    'GET /api/assessment': never,
    'GET /api/ssp/ai-drafts': never,
    'GET /api/ops/ai': () => json(200, SETTING),
  };

  it.each([
    [
      'identification',
      ['Loading the system profile…', 'Loading the identification details…', 'Loading the roles…'],
    ],
    ['environment', ['Loading the SSP profile…', 'Loading the diagrams…']],
    ['assets', ['Loading assets…']],
    ['providers', ['Loading the service providers…', 'Loading the responsibility matrix…']],
    [
      'document-control',
      [
        'Loading the review status…',
        'Loading the review schedule…',
        'Loading the record of changes…',
        'Loading the approvals…',
      ],
    ],
    ['export', ['Loading the readiness…']],
    ['ai-drafts', ['Loading…']],
  ])('the %s tab', async (tab, words) => {
    stubApi(held);
    renderSsp(tab);
    const panel = within(
      await screen.findByRole('tabpanel', {
        name: SSP_TABS.find((t) => t.id === tab)?.label ?? tab,
      }),
    );
    for (const label of words) {
      const lines = await panel.findAllByText(label);
      for (const line of lines) {
        expect(line).toHaveAttribute('role', 'status');
        expect(line.parentElement).toHaveAttribute('aria-busy', 'true');
      }
    }
    // At once there is no outline; after 0.2 s every wait draws its own.
    expect(document.querySelector('[data-outline]')).toBeNull();
    await waitFor(() => {
      for (const label of words) {
        for (const line of panel.getAllByText(label)) {
          expect(line.parentElement?.querySelector('[data-outline]')).not.toBeNull();
        }
      }
    });
  });
});

describe('rows ease in and out', () => {
  it('a table sits in a MotionList and each row in a MotionRow; an added asset enters inside a transition', async () => {
    let assets = [asset('a-1', 'Laptop fleet'), asset('a-2', 'SIEM')];
    stubApi({
      'GET /api/ssp/assets': () => json(200, { assets }),
      'POST /api/ssp/assets': ({ body }) => {
        const made = asset('a-9', (body as { name: string }).name);
        assets = [...assets, made];
        return json(201, { asset: made });
      },
    });
    renderSsp('assets');
    const panel = await screen.findByRole('tabpanel', { name: 'Assets' });
    await within(panel).findByText('Laptop fleet');
    // The first load: rows are boundaries, but nothing was set inside a transition.
    expect(rowsIn()).toHaveLength(2);
    expect(lists().length).toBeGreaterThan(0);
    expect(seen.transitions).toBe(0);

    const user = userEvent.setup();
    const form = within(screen.getByRole('form', { name: 'Add an asset' }));
    await user.type(form.getByLabelText('Name'), 'Printer');
    await user.click(form.getByRole('button', { name: 'Add asset' }));
    expect(await within(panel).findByText('Printer')).toBeInTheDocument();
    // The reload that brought the new row in was set inside a transition.
    expect(seen.transitions).toBeGreaterThan(0);
    expect(rowsIn().length).toBeGreaterThan(2);
  });
});

describe('the matrix filter cross-fades as one', () => {
  it('a new family re-keys one FilteredList and the count covers the whole matrix', async () => {
    const rows: ResponsibilityRow[] = IDS.map((id) => ({
      requirementId: id,
      party: id === 'AC.L2-3.1.1' ? 'organization' : null,
      provider: null,
      note: null,
      updatedAt: null,
    }));
    stubApi({
      'GET /api/ssp/providers': () => json(200, { providers: [] }),
      'GET /api/ssp/responsibilities': () => json(200, { rows }),
    });
    renderSsp('providers');
    await screen.findByRole('combobox', { name: 'Party for AC.L2-3.1.1' });
    expect(screen.getByText('1 of 110 assigned')).toBeInTheDocument();

    // The filtered list is the boundary that animates a swap; its rows stay unnamed.
    const swaps = () => seen.mounted.filter((b) => b.enter === 'rp-swap-in');
    expect(swaps()).toHaveLength(1);
    const before = seen.transitions;

    const user = userEvent.setup();
    const family = CATALOG.families.find((f) => f.code === 'AC');
    expect(family).toBeDefined();
    await user.selectOptions(screen.getByLabelText('Family'), 'AC');
    await waitFor(() => {
      expect(screen.queryByRole('combobox', { name: 'Party for SC.L2-3.13.1' })).toBeNull();
    });
    expect(screen.getByRole('combobox', { name: 'Party for AC.L2-3.1.1' })).toBeInTheDocument();
    // The change was made inside a transition, and the count still reads the whole matrix.
    expect(seen.transitions).toBeGreaterThan(before);
    // One new boundary for the whole list: the swap is as one, not row by row.
    expect(swaps()).toHaveLength(2);
    expect(screen.getByText('1 of 110 assigned')).toBeInTheDocument();
    expect(screen.getAllByRole('table')).toHaveLength(1);
  });
});

describe('removals are said by the table and in Recent', () => {
  const LIST = 'GET /api/ssp/assets';

  async function removeLaptop() {
    const panel = await screen.findByRole('tabpanel', { name: 'Assets' });
    const row = within(await within(panel).findByRole('row', { name: /Laptop fleet/ }));
    const user = userEvent.setup();
    await user.click(row.getByRole('button', { name: 'Remove' }));
    await user.click(row.getByRole('button', { name: 'Confirm remove' }));
    return panel;
  }

  it('a confirmed remove says "Removed <name>." by its table and in Recent', async () => {
    let assets = [asset('a-1', 'Laptop fleet'), asset('a-2', 'SIEM')];
    stubApi({
      [LIST]: () => json(200, { assets }),
      'DELETE /api/ssp/assets/a-1': () => {
        assets = assets.filter((a) => a.id !== 'a-1');
        return json(204);
      },
    });
    renderSsp('assets');
    const panel = await removeLaptop();
    expect(await within(panel).findByText('Removed Laptop fleet.')).toBeInTheDocument();
    const recent = await screen.findByTestId('recent-newest');
    expect(recent).toHaveTextContent('Removed Laptop fleet.');
    await waitFor(() => {
      expect(within(panel).queryByRole('row', { name: /Laptop fleet/ })).toBeNull();
    });
  });

  it('a failed remove says why in both, and the row stays', async () => {
    stubApi({
      [LIST]: () => json(200, { assets: [asset('a-1', 'Laptop fleet')] }),
      'DELETE /api/ssp/assets/a-1': () => apiError(500, 'internal_error'),
    });
    renderSsp('assets');
    const panel = await removeLaptop();
    const text = "Couldn't remove the asset. Try again.";
    expect(await within(panel).findByText(text)).toBeInTheDocument();
    expect(await screen.findByTestId('recent-newest')).toHaveTextContent(text);
    expect(within(panel).getByRole('row', { name: /Laptop fleet/ })).toBeInTheDocument();
    expect(within(panel).queryByText(/^Removed /)).toBeNull();
  });
});

describe('AI drafts leave the list', () => {
  function draft(id: string, requirementId: string): AiDraft {
    return {
      id,
      requirementId,
      state: 'queued',
      runNow: false,
      text: null,
      model: null,
      promptVersion: null,
      checks: AI_CHECK_KEYS.map((key) => ({ key, ok: true, detail: '' })),
      failure: null,
      queuedAt: AT,
      finishedAt: null,
    };
  }

  it('discarding a draft takes its row out inside a transition', async () => {
    const first = draft('00000000-0000-4000-8000-000000000001', 'AC.L2-3.1.1');
    const second = draft('00000000-0000-4000-8000-000000000002', 'AC.L2-3.1.2');
    let rows = [first, second];
    stubApi({
      'GET /api/ops/ai': () =>
        json(200, {
          available: true,
          on: true,
          quietHours: { startHour: 19, endHour: 6 },
          model: 'qwen3:4b-instruct',
          changedAt: AT,
          ollama: { state: 'running', version: '0.13.5', model: { present: true, sizeBytes: 1 } },
        }),
      'GET /api/ssp/ai-drafts': () => json(200, { drafts: rows }),
      'GET /api/assessment': () => apiError(500, 'internal_error'),
      [`POST /api/ssp/ai-drafts/${first.id}/discard`]: () => {
        rows = rows.filter((r) => r.id !== first.id);
        return json(200, { draft: { ...first, state: 'discarded' } });
      },
    });
    renderSsp('ai-drafts');
    const panel = await screen.findByRole('tabpanel', { name: 'AI drafts' });
    await within(panel).findByText('AC.L2-3.1.1');
    expect(rowsIn()).toHaveLength(2);
    expect(seen.transitions).toBe(0);
    const user = userEvent.setup();
    await user.click(
      within(panel).getByRole('button', { name: 'Discard the draft for AC.L2-3.1.1' }),
    );
    await waitFor(() => {
      expect(within(panel).queryByText('AC.L2-3.1.1')).toBeNull();
    });
    expect(within(panel).getByText('AC.L2-3.1.2')).toBeInTheDocument();
    expect(seen.transitions).toBeGreaterThan(0);
  });
});
