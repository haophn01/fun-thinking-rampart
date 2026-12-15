import {
  AUTHOR_CREDIT,
  LICENSE_NAME,
  LICENSE_SPDX,
  PRODUCT_NAME,
  bannedWordsIn,
} from '@rampart/api/contract';
import { HELP_BASELINE, helpSummary, loadHelp } from '@rampart/catalog';
import type { HelpSummary } from '@rampart/catalog';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthedApp } from '../../App';
import { AboutThisHelp } from './AboutPage';

vi.setConfig({ testTimeout: 15_000 });

const USER = { id: 'u-2', email: 'cy@example.com', displayName: 'Cy', role: 'contributor' };

/** What the shell asks on load; About itself asks nothing. */
const SHELL_LOAD = [
  '/api/session',
  '/api/ops/wizard',
  '/api/health',
  '/api/ops/status',
  '/api/ops/help',
];

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn((path: string) =>
      Promise.resolve(
        new Response(
          JSON.stringify(
            path === '/api/session'
              ? { setupRequired: false, user: USER, csrfToken: 'csrf-1' }
              : path === '/api/ops/wizard'
                ? { required: false, steps: [], finishedAt: null }
                : { status: 'ok', db: 'ok' },
          ),
        ),
      ),
    ),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** The signed-in app at `path`, once the shell is up. */
async function renderAt(path: string) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <AuthedApp />
    </MemoryRouter>,
  );
  await screen.findByRole('navigation', { name: 'Primary' });
}

describe('About', () => {
  it('About names the author, the licence and where the notices are', async () => {
    await renderAt('/about');
    const main = screen.getByRole('main');
    expect(
      within(main).getByRole('heading', { level: 1, name: `About ${PRODUCT_NAME}` }),
    ).toBeInTheDocument();
    expect(document.title).toBe(`About · ${PRODUCT_NAME}`);

    // The credit, as plain text, in full.
    expect(within(main).getByText(AUTHOR_CREDIT).textContent).toBe(AUTHOR_CREDIT);
    // Free software under the licence, by its full name and its id.
    const text = main.textContent.replace(/\s+/g, ' ');
    expect(text).toContain(`${PRODUCT_NAME} is free software under the ${LICENSE_NAME}`);
    expect(within(main).getByText(LICENSE_SPDX)).toBeInTheDocument();
    // Where the full licence and the notices are: the source's two files, an install's folder.
    expect(within(main).getByText('LICENSE')).toBeInTheDocument();
    expect(within(main).getByText('THIRD-PARTY-NOTICES.md')).toBeInTheDocument();
    expect(within(main).getByText('licenses')).toBeInTheDocument();
    expect(text).toContain(`In an installed ${PRODUCT_NAME}`);
    expect(text).toContain('In the source');
    // Plain words only.
    expect(bannedWordsIn(text)).toEqual([]);

    // Any signed-in user reaches it; it isn't a tab, and no tab is marked on it.
    const nav = screen.getByRole('navigation', { name: 'Primary' });
    for (const link of within(nav).getAllByRole('link')) {
      expect(link).not.toHaveAttribute('href', '/about');
      expect(link).not.toHaveAttribute('aria-current');
    }

    // It is static: every request is one the shell makes anyway.
    await new Promise((done) => setTimeout(done, 50));
    const asked = vi
      .mocked(fetch)
      .mock.calls.map(([input]) =>
        typeof input === 'string' ? input : input instanceof URL ? input.pathname : input.url,
      );
    expect(asked.filter((path) => !SHELL_LOAD.includes(path))).toEqual([]);
  });

  it('the footer opens About', async () => {
    const user = userEvent.setup();
    await renderAt('/');
    await user.click(within(screen.getByRole('contentinfo')).getByRole('link', { name: 'About' }));
    expect(
      await screen.findByRole('heading', { level: 1, name: `About ${PRODUCT_NAME}` }),
    ).toBeInTheDocument();
  });
});

/** The review sentence the section should show for a summary, as the page words it. */
function reviewSentence(summary: HelpSummary): string {
  if (summary.withHelp === 0) return 'No requirement has plain-words help yet.';
  const reviewed =
    summary.reviewed === summary.withHelp
      ? 'all of them are reviewed'
      : `${String(summary.reviewed)} of them are reviewed`;
  return `${String(summary.withHelp)} of ${String(summary.requirements)} requirements have plain-words help so far; ${reviewed}.`;
}

/** One family's line under the sentence. */
const familyLine = (f: HelpSummary['families'][number]) =>
  `${f.code} · ${String(f.reviewed)} of ${String(f.entries)} reviewed`;

/** The section's own region, by its heading. */
function helpSection() {
  return screen.getByRole('region', { name: 'About this help' });
}

describe('About this help', () => {
  it('about this help says what it is and is not', async () => {
    await renderAt('/about');
    const section = helpSection();
    expect(
      within(section).getByRole('heading', { level: 2, name: 'About this help' }),
    ).toBeVisible();
    const { notes, oftenFailed } = loadHelp();
    expect(notes.about).toHaveLength(5);
    const paragraphs = within(section)
      .getAllByText(() => true, { selector: 'p' })
      .map((p) => p.textContent);
    for (const paragraph of notes.about) expect(paragraphs).toContain(paragraph);
    expect(paragraphs).toContain(`Baseline: ${HELP_BASELINE}.`);
    // The About page speaks of the whole list; the one-requirement line stays on the detail.
    expect(paragraphs).toContain(oftenFailed.listSource);
    expect(paragraphs).not.toContain(oftenFailed.source);
    expect(section.textContent).not.toMatch(/One of the 10/);
    expect(section.textContent).toContain('not legal advice');
    expect(bannedWordsIn(section.textContent)).toEqual([]);
    // It sits below the licence sheet.
    const main = screen.getByRole('main');
    expect(
      main.textContent.indexOf('THIRD-PARTY-NOTICES.md') <
        main.textContent.indexOf('About this help'),
    ).toBe(true);
  });

  it('review state from the data', async () => {
    await renderAt('/about');
    const section = helpSection();
    const text = section.textContent.replace(/\s+/g, ' ');
    // Whatever is drafted or approved: the sentence and the lines follow the bundled data.
    const summary = helpSummary();
    expect(summary.requirements).toBe(110);
    expect(summary.withHelp).toBe(loadHelp().families.reduce((n, f) => n + f.entries.length, 0));
    expect(text).toContain(reviewSentence(summary));
    const lines = within(section)
      .queryAllByRole('listitem')
      .map((li) => li.textContent);
    expect(lines).toEqual(summary.families.map(familyLine));
    expect(lines).toHaveLength(loadHelp().families.filter((f) => f.entries.length > 0).length);
  });

  it('review state edges', () => {
    const summaryOf = (families: HelpSummary['families']): HelpSummary => ({
      baseline: HELP_BASELINE,
      requirements: 110,
      withHelp: families.reduce((n, f) => n + f.entries, 0),
      reviewed: families.reduce((n, f) => n + f.reviewed, 0),
      families,
    });
    const shown = (summary: HelpSummary) => {
      const { unmount } = render(<AboutThisHelp summary={summary} />);
      const text = helpSection().textContent.replace(/\s+/g, ' ');
      const lines = within(helpSection())
        .queryAllByRole('listitem')
        .map((li) => li.textContent);
      unmount();
      return { text, lines };
    };

    // None drafted.
    let state = shown(summaryOf([]));
    expect(state.text).toContain('No requirement has plain-words help yet.');
    expect(state.text).not.toContain('of them are reviewed');
    expect(state.lines).toEqual([]);

    // Some reviewed: AT 1 of 3.
    state = shown(summaryOf([{ code: 'AT', entries: 3, reviewed: 1 }]));
    expect(state.text).toContain(
      '3 of 110 requirements have plain-words help so far; 1 of them are reviewed.',
    );
    expect(state.lines).toEqual(['AT · 1 of 3 reviewed']);

    // All reviewed: AT 3 of 3 and AU 9 of 9.
    state = shown(
      summaryOf([
        { code: 'AT', entries: 3, reviewed: 3 },
        { code: 'AU', entries: 9, reviewed: 9 },
      ]),
    );
    expect(state.text).toContain(
      '12 of 110 requirements have plain-words help so far; all of them are reviewed.',
    );
    expect(state.text).not.toContain('12 of them');
    expect(state.lines).toEqual(['AT · 3 of 3 reviewed', 'AU · 9 of 9 reviewed']);
  });

  it('credit stays', async () => {
    await renderAt('/about');
    const main = screen.getByRole('main');
    expect(within(main).getByText(AUTHOR_CREDIT).textContent).toBe(AUTHOR_CREDIT);
    const text = main.textContent.replace(/\s+/g, ' ');
    expect(text).toContain(
      `${PRODUCT_NAME} is free software under the ${LICENSE_NAME} (${LICENSE_SPDX}).`,
    );
    expect(text).toContain('the LICENSE and THIRD-PARTY-NOTICES.md files');
    expect(text).toContain('the licenses folder');
  });
});
