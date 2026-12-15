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
    expect(paragraphs).toContain(oftenFailed.source);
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
    expect(text).toContain(
      '34 of 110 requirements have plain-words help so far; 0 of them are reviewed.',
    );
    const lines = within(section)
      .getAllByRole('listitem')
      .map((li) => li.textContent);
    expect(lines).toEqual([
      'AC · 0 of 22 reviewed',
      'AT · 0 of 3 reviewed',
      'AU · 0 of 9 reviewed',
    ]);
    expect(helpSummary().withHelp).toBe(34);
  });

  it('review state edges', () => {
    const base = helpSummary();
    const none: HelpSummary = { ...base, withHelp: 0, reviewed: 0, families: [] };
    const { unmount } = render(<AboutThisHelp summary={none} />);
    let text = helpSection().textContent.replace(/\s+/g, ' ');
    expect(text).toContain('No requirement has plain-words help yet.');
    expect(text).not.toContain('of them are reviewed');
    expect(within(helpSection()).queryAllByRole('listitem')).toHaveLength(0);
    unmount();

    const all: HelpSummary = {
      ...base,
      reviewed: base.withHelp,
      families: base.families.map((f) => ({ ...f, reviewed: f.entries })),
    };
    render(<AboutThisHelp summary={all} />);
    text = helpSection().textContent.replace(/\s+/g, ' ');
    expect(text).toContain(
      '34 of 110 requirements have plain-words help so far; all of them are reviewed.',
    );
    expect(text).not.toContain('0 of them');
    expect(within(helpSection()).getAllByRole('listitem')[0]?.textContent).toBe(
      'AC · 22 of 22 reviewed',
    );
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
