import { configure, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearMessages } from '../../look/messages';
import { EvidencePage } from './EvidencePage';

/*
 * Evidence cards ease open and shut (sprint morph, C1). These tests use React's real
 * <ViewTransition>. jsdom has no view transitions, so only the browser's side is stubbed:
 * `document.startViewTransition` records which elements React tagged when the old page was
 * snapshotted and again on the new page. React calls it only for a change set inside a
 * transition, so a capture is a transition, and its tags are what a browser would animate.
 */

configure({ asyncUtilTimeout: 5000 });
vi.setConfig({ testTimeout: 15_000 });

const AT = '2026-11-23T10:00:00.000Z';
const HASH = '9f2c41d0b7e3a5c8f61e0d2b94a7c3e41a5b6c7d8e9f00112233445566778899';
const BY = { id: 'u-1', displayName: 'Ada Admin' };

function json(status: number, body?: unknown) {
  return new Response(body === undefined ? null : JSON.stringify(body), { status });
}

function item(id: string, title: string, over: Record<string, unknown> = {}) {
  return {
    id,
    title,
    description: null,
    containsCui: false,
    objectiveIds: [],
    versions: [],
    createdAt: AT,
    createdBy: BY,
    updatedAt: AT,
    ...over,
  };
}

const VERSION = {
  kind: 'file',
  version: 1,
  fileName: 'fw-v1.pdf',
  size: 2048,
  sha256: HASH,
  createdAt: AT,
  createdBy: BY,
};

function fakeApi() {
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string) => {
      if (input === '/api/ops/cui-files')
        return Promise.resolve(json(200, { available: true, on: false, changedAt: null }));
      return Promise.resolve(
        json(200, {
          items: [
            item('e-1', 'Firewall config', { versions: [VERSION] }),
            item('e-2', 'Badge log'),
          ],
        }),
      );
    }),
  );
}

// ---- what a browser would be asked to animate ---------------------------------------------------

interface Tag {
  text: string;
  className: string;
  element: HTMLElement;
}
let captures: { old: Tag[]; new: Tag[] }[] = [];

function tagged(): Tag[] {
  return [...document.body.querySelectorAll<HTMLElement>('*')]
    .filter((el) => el.style.getPropertyValue('view-transition-name') !== '')
    .map((el) => ({
      text: el.textContent,
      className: el.style.getPropertyValue('view-transition-class'),
      element: el,
    }));
}
const only = (tags: Tag[], className: string) =>
  tags.filter((tag) => tag.className.split(/\s+/).includes(className));

beforeEach(() => {
  captures = [];
  clearMessages();
  vi.stubGlobal('CSS', { escape: (value: string) => value });
  Object.assign(document, {
    fonts: { status: 'loaded', ready: Promise.resolve() },
    startViewTransition: ({ update }: { update: () => void }) => {
      const capture = { old: tagged(), new: [] as Tag[] };
      captures.push(capture);
      const done = Promise.resolve().then(() => {
        update();
        capture.new = tagged();
      });
      return {
        ready: done,
        finished: done,
        updateCallbackDone: done,
        types: new Set<string>(),
        skipTransition: () => undefined,
      };
    },
  });
  Object.assign(document.documentElement, { getAnimations: () => [] });
  Object.assign(Element.prototype, {
    animate: () => ({ finished: Promise.resolve(), cancel: () => undefined }),
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  for (const key of ['fonts', 'startViewTransition'] as const)
    Reflect.deleteProperty(document, key);
  Reflect.deleteProperty(document.documentElement, 'getAnimations');
  Reflect.deleteProperty(Element.prototype, 'animate');
});

function card(title: string): HTMLElement {
  const li = screen.getByRole('heading', { name: title }).closest('li');
  if (!li) throw new Error(`no card for ${title}`);
  return li;
}

/** The newest view transition eased one box under rp-open: the whole inside of `title`'s card. */
async function easedOnly(before: number, title: string) {
  await waitFor(() => {
    expect(captures).toHaveLength(before + 1);
  });
  const capture = captures[before];
  if (!capture) throw new Error('no view transition');
  await waitFor(() => {
    expect(only(capture.new, 'rp-open')).toHaveLength(1);
  });
  const [box] = only(capture.new, 'rp-open');
  const li = card(title);
  expect(box?.element.parentElement).toBe(li);
  expect(li.children).toHaveLength(1);
  expect(box?.text).toBe(li.textContent);
  expect(only(capture.old, 'rp-open').some((t) => t.text.includes(title))).toBe(true);
}

describe('an evidence card opens and shuts in a transition', () => {
  it('Details and Hide details toggle inside a transition, and only that card eases', async () => {
    const user = userEvent.setup();
    fakeApi();
    render(
      <MemoryRouter>
        <EvidencePage />
      </MemoryRouter>,
    );
    await screen.findByRole('heading', { name: 'Firewall config' });
    // The first load animates nothing.
    expect(captures).toEqual([]);

    const details = within(card('Firewall config')).getByRole('button', {
      name: 'Details for Firewall config',
    });
    expect(details).toHaveAttribute('aria-expanded', 'false');
    await user.click(details);
    expect(details).toHaveAttribute('aria-expanded', 'true');
    expect(details).toHaveTextContent('Hide details');
    expect(
      within(card('Firewall config')).getByRole('region', { name: 'Details for Firewall config' }),
    ).toBeInTheDocument();
    await easedOnly(0, 'Firewall config');
    // The other card is still.
    expect(captures[0]?.new.some((t) => t.text.includes('Badge log'))).toBe(false);
    expect(card('Badge log').querySelector('[aria-expanded="true"]')).toBeNull();

    await user.click(details);
    expect(details).toHaveAttribute('aria-expanded', 'false');
    expect(details).toHaveTextContent('Details');
    expect(screen.queryByRole('region', { name: 'Details for Firewall config' })).toBeNull();
    await easedOnly(1, 'Firewall config');
    expect(captures[1]?.new.some((t) => t.text.includes('Badge log'))).toBe(false);
  });

  it('a card with no versions opens the same way', async () => {
    const user = userEvent.setup();
    fakeApi();
    render(
      <MemoryRouter>
        <EvidencePage />
      </MemoryRouter>,
    );
    await screen.findByRole('heading', { name: 'Badge log' });
    await user.click(screen.getByRole('button', { name: 'Details for Badge log' }));
    expect(within(card('Badge log')).getByText('Nothing recorded yet.')).toBeInTheDocument();
    await easedOnly(0, 'Badge log');
  });
});
