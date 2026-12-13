import { DEFAULT_CATEGORIZATION, type SystemProfile } from '@rampart/api/contract';
import { act, configure, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { json, renderSsp, stubApi } from './kit/testing';

/*
 * Tab motion (sprint responsive, T1): a tab change is set inside React's startTransition, so
 * the selected tab's underline glides (the shared name `rp-ssp-tab`) and the panels cross-fade
 * as one (`rp-tab`). jsdom has no view transitions: React's ViewTransition is swapped for a
 * marker that records its props, startTransition is counted, and the page's search-param
 * setter records whether it was called inside a transition. Everything else is the real app.
 */

const seen = vi.hoisted(() => ({
  boundaries: [] as Record<string, unknown>[],
  inTransition: false,
  /** For each call of the page's `setParams`: was it inside startTransition? */
  paramSets: [] as boolean[],
}));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  function MarkedViewTransition({ children, ...props }: { children?: ReactNode; name?: string }) {
    seen.boundaries.push(props);
    return actual.createElement(
      'span',
      { 'data-testid': 'view-transition', 'data-name': props.name },
      children,
    );
  }
  function startTransition(scope: () => void) {
    actual.startTransition(() => {
      const outer = seen.inTransition;
      seen.inTransition = true;
      try {
        scope();
      } finally {
        seen.inTransition = outer;
      }
    });
  }
  return { ...actual, ViewTransition: MarkedViewTransition, startTransition };
});

vi.mock('react-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router')>();
  function useSearchParams(...args: Parameters<typeof actual.useSearchParams>) {
    const [params, setParams] = actual.useSearchParams(...args);
    const recorded: typeof setParams = (...set) => {
      seen.paramSets.push(seen.inTransition);
      setParams(...set);
    };
    return [params, recorded] as const;
  }
  return { ...actual, useSearchParams };
});

configure({ asyncUtilTimeout: 5000 });
vi.setConfig({ testTimeout: 15_000 });

const PROFILE: SystemProfile = {
  systemName: 'Acme Enclave',
  systemIdentifier: null,
  organizationName: null,
  cageCode: null,
  description: null,
  authorizationBoundary: null,
  environment: null,
  interconnections: null,
  informationTypes: null,
  systemOwner: null,
  systemOwnerEmail: null,
  securityContact: null,
  securityContactEmail: null,
  updatedAt: null,
  updatedBy: null,
};

function api() {
  return stubApi({
    'GET /api/system-profile': () => json(200, { profile: PROFILE }),
    'GET /api/ssp/profile': () =>
      json(200, {
        profile: {
          categorization: DEFAULT_CATEGORIZATION,
          reviewCadenceMonths: 12,
          nextReviewDate: null,
          updatedAt: null,
          updatedBy: null,
        },
      }),
    'GET /api/assessment': () => json(500, { error: { code: 'internal', message: 'x' } }),
    'GET /api/ssp/roles': () => json(200, { roles: [], totals: { users: 0, privilegedUsers: 0 } }),
    'GET /api/ssp/assets': () => json(200, { assets: [] }),
  });
}

const tab = (name: string) => screen.getByRole('tab', { name });
const selectedTab = () => screen.getByRole('tab', { selected: true });
const underlines = () => document.querySelectorAll('[data-name="rp-ssp-tab"]');
/** The defaults the boundaries were rendered with since `from`. */
const classesSince = (from: number) => seen.boundaries.slice(from).map((p) => p.default);

/** The one boundary every panel sits in: the nearest marker of each panel, all the same. */
function panelBoundary(): HTMLElement {
  const nearest = screen
    .getAllByRole('tabpanel', { hidden: true })
    .map((panel) => panel.parentElement?.closest('[data-testid="view-transition"]'));
  const [first] = nearest;
  if (!(first instanceof HTMLElement)) throw new Error('the panels sit in no boundary');
  for (const each of nearest) expect(each).toBe(first);
  return first;
}

/** The underline glides and sits under the selected tab only. */
function expectUnderlineUnder(name: string) {
  expect(underlines()).toHaveLength(1);
  expect(tab(name)).toContainElement(underlines()[0] as HTMLElement);
}

async function open() {
  api();
  const page = renderSsp();
  await screen.findByRole('tablist', { name: 'SSP sections' });
  await screen.findByRole('form', { name: 'System profile' });
  return page;
}

beforeEach(() => {
  seen.boundaries.length = 0;
  seen.paramSets.length = 0;
  seen.inTransition = false;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('SSP tab motion', () => {
  it('the tab underline glides and the content cross-fades', async () => {
    const user = userEvent.setup();
    const page = await open();
    expectUnderlineUnder('Identification & roles');

    // A click changes the tab inside a transition.
    let from = seen.boundaries.length;
    await user.click(tab('Lint & export'));
    expect(seen.paramSets).toEqual([true]);
    expect(selectedTab()).toHaveTextContent('Lint & export');
    expect(page.location().search).toBe('?tab=export');
    expectUnderlineUnder('Lint & export');

    // Both panels sit in one boundary inside the page, and that commit cross-fades it.
    const boundary = panelBoundary();
    expect(boundary).not.toContainElement(screen.getByRole('heading', { level: 1, name: 'SSP' }));
    expect(classesSince(from)).toContain('rp-tab');
    // Then it settles, so a save inside a panel does not cross-fade it.
    await waitFor(() => {
      expect(seen.boundaries.at(-1)?.default).toBe('none');
    });

    // An arrow key changes the tab inside a transition too.
    from = seen.boundaries.length;
    act(() => {
      tab('Lint & export').focus();
    });
    await user.keyboard('{ArrowLeft}');
    expect(seen.paramSets).toEqual([true, true]);
    expect(selectedTab()).toHaveTextContent('Document control');
    expect(tab('Document control')).toHaveFocus();
    expectUnderlineUnder('Document control');
    expect(panelBoundary()).toBe(boundary);
    expect(classesSince(from)).toContain('rp-tab');

    // The underline's boundary shares its name, so it glides rather than fading on its own.
    const underline = seen.boundaries.find((p) => p.name === 'rp-ssp-tab');
    expect(underline).toMatchObject({ name: 'rp-ssp-tab', share: 'rp-ssp-tab', default: 'none' });
  });

  it('tab motion keeps drafts and ignores the selected tab', async () => {
    const user = userEvent.setup();
    await open();
    const name = screen.getByLabelText('System name');
    await user.type(name, ' draft');

    // Away and back, each inside a transition; the draft is still there.
    await user.click(tab('Assets'));
    expect(selectedTab()).toHaveTextContent('Assets');
    await user.click(tab('Identification & roles'));
    expect(seen.paramSets).toEqual([true, true]);
    expect(name).toBeVisible();
    expect(name).toHaveValue('Acme Enclave draft');
    expect(screen.getByRole('form', { name: 'System profile' })).toContainElement(name);

    // The selected tab, clicked: no navigation, no transition, no cross-fade.
    await waitFor(() => {
      expect(seen.boundaries.at(-1)?.default).toBe('none');
    });
    const from = seen.boundaries.length;
    await user.click(tab('Identification & roles'));
    expect(seen.paramSets).toEqual([true, true]);
    expect(classesSince(from)).not.toContain('rp-tab');
    expect(name).toHaveValue('Acme Enclave draft');
    expectUnderlineUnder('Identification & roles');
  });

  it('arrow keys pressed before the last change lands still step from the focused tab', async () => {
    await open();
    const first = tab('Identification & roles');
    // Two presses in one batch: the second steps from where focus went, not the stale selection.
    act(() => {
      first.focus();
      fireEvent.keyDown(first, { key: 'ArrowRight' });
      const focused = document.activeElement;
      if (!(focused instanceof HTMLElement)) throw new Error('focus went nowhere');
      fireEvent.keyDown(focused, { key: 'ArrowRight' });
    });
    await waitFor(() => {
      expect(selectedTab()).toHaveTextContent('Assets');
    });
    expect(tab('Assets')).toHaveFocus();
    expect(within(tab('Assets')).getByTestId('view-transition')).toBeInTheDocument();
  });
});
