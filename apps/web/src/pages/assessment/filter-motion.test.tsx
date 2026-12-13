import { loadCatalog, type Requirement } from '@rampart/catalog';
import { evaluateAssessment } from '@rampart/rules';
import { configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthedApp } from '../../App';

/*
 * Family filter motion (sprint responsive, T1): choosing a family changes the requirement list
 * inside React's startTransition, and the list sits in a ViewTransition keyed by family with
 * `rp-tab`, so the old list fades out and the new one in, as one. The selected family's marker
 * carries the shared name `rp-family`, so it glides. jsdom has no view transitions: React's
 * ViewTransition is swapped for a marker that writes its props on a span, startTransition and
 * the router's navigate record whether a navigation ran inside a transition.
 */

const seen = vi.hoisted(() => ({ inTransition: false, navigations: [] as boolean[] }));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  function MarkedViewTransition({ children, ...props }: Record<string, unknown>) {
    const data: Record<string, unknown> = { 'data-testid': 'view-transition' };
    for (const prop of ['name', 'share', 'enter', 'exit', 'update', 'default'])
      if (typeof props[prop] === 'string') data[`data-${prop}`] = props[prop];
    return actual.createElement('span', data, children as ReactNode);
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
  function useNavigate() {
    const navigate = actual.useNavigate();
    return ((...args: Parameters<typeof navigate>) => {
      seen.navigations.push(seen.inTransition);
      return navigate(...args);
    }) as typeof navigate;
  }
  return { ...actual, useNavigate };
});

configure({ asyncUtilTimeout: 5000 });
vi.setConfig({ testTimeout: 15_000 });

const catalog = loadCatalog();
const ADMIN = { id: 'u-1', email: 'ada@example.com', displayName: 'Ada Admin', role: 'admin' };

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

beforeEach(() => {
  seen.inTransition = false;
  seen.navigations.length = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string) => {
      const answers: Record<string, unknown> = {
        '/api/session': { setupRequired: false, user: ADMIN, csrfToken: 'tok' },
        '/api/assessment': view(),
        '/api/users': { users: [] },
        '/api/health': { status: 'ok', db: 'ok' },
        '/api/ops/wizard': { required: false, steps: [], finishedAt: null },
      };
      const body = answers[input];
      return Promise.resolve(
        body === undefined
          ? json(404, { error: { code: 'not_found', message: 'x' } })
          : json(200, body),
      );
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function renderAt(path: string) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <AuthedApp />
    </MemoryRouter>,
  );
  await screen.findByRole('navigation', { name: 'Families' });
}

const familiesNav = () => screen.getByRole('navigation', { name: 'Families' });
const requirementsNav = () => screen.getByRole('navigation', { name: 'Requirements' });
const familyLink = (code: string) =>
  within(familiesNav())
    .getAllByRole('link')
    .find((l) => l.getAttribute('data-family') === code) as HTMLElement;
/** The requirement list's own boundary: the nearest marker around its nav. */
const listBoundary = () => requirementsNav().closest('[data-testid="view-transition"]');
const markers = () => document.querySelectorAll('[data-name="rp-family"]');
const ids = (family: string) =>
  catalog.requirements.filter((r) => r.family === family).map((r) => r.id);

describe('Assessment family motion', () => {
  it('the family filter cross-fades the list as one', async () => {
    const user = userEvent.setup();
    await renderAt('/assessment');
    const before = listBoundary();
    expect(before).toHaveAttribute('data-enter', 'rp-tab');
    expect(before).toHaveAttribute('data-exit', 'rp-tab');
    expect(before).toHaveAttribute('data-default', 'none');
    expect(markers()).toHaveLength(1);
    expect(familyLink('AC')).toContainElement(markers()[0] as HTMLElement);

    // A family chosen: the navigation runs inside a transition.
    await user.click(familyLink('SC'));
    await waitFor(() => {
      expect(familyLink('SC')).toHaveAttribute('aria-current', 'true');
    });
    expect(seen.navigations).toEqual([true]);
    expect(
      within(requirementsNav())
        .getAllByRole('link')
        .map((l) => l.getAttribute('data-requirement')),
    ).toEqual(ids('SC'));

    // Keyed by family: the old list's boundary left and a new one came, so they cross-fade.
    const after = listBoundary();
    expect(after).not.toBe(before);
    expect(before?.isConnected).toBe(false);
    expect(after).toHaveAttribute('data-enter', 'rp-tab');
    expect(after).toHaveAttribute('data-exit', 'rp-tab');

    // One marker, on the chosen family, sharing its name so it glides.
    expect(markers()).toHaveLength(1);
    expect(familyLink('SC')).toContainElement(markers()[0] as HTMLElement);
    expect(markers()[0]).toHaveAttribute('data-share', 'rp-family');
    expect(markers()[0]).toHaveAttribute('data-default', 'none');

    // No requirement row has a list-motion boundary of its own: a row's only boundary is its
    // ID's morph (sprint morph), which shares a name and never enters, exits or updates.
    const rowBoundaries = within(requirementsNav()).queryAllByTestId('view-transition');
    expect(rowBoundaries).toHaveLength(ids('SC').length);
    for (const boundary of rowBoundaries) {
      expect(boundary).toHaveAttribute('data-share', 'rp-morph');
      expect(boundary).toHaveAttribute('data-default', 'none');
      for (const prop of ['data-enter', 'data-exit', 'data-update'])
        expect(boundary).not.toHaveAttribute(prop);
    }
  });

  it('a requirement or the same family chosen keeps the list, so nothing cross-fades', async () => {
    const user = userEvent.setup();
    const target = catalog.requirements.find((r) => r.family === 'SC') as Requirement;
    await renderAt(`/assessment?family=SC`);
    const boundary = listBoundary();

    await user.click(
      within(requirementsNav())
        .getAllByRole('link')
        .find((l) => l.getAttribute('data-requirement') === target.id) as HTMLElement,
    );
    expect(await screen.findByRole('heading', { level: 2, name: target.id })).toBeInTheDocument();
    expect(listBoundary()).toBe(boundary);

    // The open family, chosen again, closes the requirement inside a transition; same list.
    await user.click(familyLink('SC'));
    await waitFor(() => {
      expect(screen.queryByRole('heading', { level: 2 })).not.toBeInTheDocument();
    });
    expect(seen.navigations).toEqual([true]);
    expect(listBoundary()).toBe(boundary);
    expect(markers()).toHaveLength(1);
  });

  it('a modified click is left to the browser, as any link', async () => {
    await renderAt('/assessment');
    for (const modifier of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }]) {
      fireEvent.click(familyLink('SC'), modifier);
    }
    fireEvent.click(familyLink('SC'), { button: 1 });
    expect(seen.navigations).toEqual([]);
    expect(familyLink('AC')).toHaveAttribute('aria-current', 'true');
    expect(familyLink('SC')).toHaveAttribute('href', '/assessment?family=SC');
  });
});
