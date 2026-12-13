import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthedApp } from '../App';

vi.setConfig({ testTimeout: 15_000 });

const ADMIN = { id: 'u-1', email: 'ada@example.com', displayName: 'Ada', role: 'admin' };
const HELPER = { name: 'Sam Rivera', phone: '+1 (555) 123-4567', email: 'sam@example.com' };

type Session = Record<string, unknown>;
const SIGNED_OUT: Session = { setupRequired: false, user: null, csrfToken: null };
const SETUP: Session = { setupRequired: true, user: null, csrfToken: null };
const SIGNED_IN: Session = {
  setupRequired: false,
  user: ADMIN,
  csrfToken: 'csrf-1',
  locked: false,
  mustChangePassword: false,
  signInNotice: null,
};
const WIZARD_OFF = { required: false, steps: [], finishedAt: null };

/** Answers each path with a body, or the api's 404 envelope; records the paths asked. */
function stubApi(answers: Record<string, unknown>, failing: string[] = []) {
  const asked: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((path: string) => {
      asked.push(path);
      if (failing.includes(path)) return Promise.reject(new TypeError('offline'));
      const body = answers[path];
      if (body === undefined) {
        return Promise.resolve(
          new Response(
            JSON.stringify({ error: { code: 'not_found', message: 'x', requestId: 'r' } }),
            {
              status: 404,
            },
          ),
        );
      }
      return Promise.resolve(new Response(JSON.stringify(body)));
    }),
  );
  return asked;
}

function renderApp(path = '/') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AuthedApp />
    </MemoryRouter>,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Get help', () => {
  it("Get help shows the shop's helper on every screen", async () => {
    // Signed out: on Sign in, with the helper's name and tel: and mailto: links.
    stubApi({
      '/api/session': SIGNED_OUT,
      '/api/ops/help': {
        helper: HELPER,
        links: [{ label: 'Rampart guides', url: 'https://example.org/help' }],
      },
    });
    const signedOut = renderApp();
    await screen.findByRole('heading', { level: 1, name: 'Sign in' });
    const button = screen.getByRole('button', { name: 'Get help' });
    expect(button).toHaveAttribute('aria-expanded', 'false');
    // The helper isn't asked for until Get help is opened.
    expect(screen.queryByText('Sam Rivera')).not.toBeInTheDocument();
    await userEvent.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    expect(await screen.findByText('Sam Rivera')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '+1 (555) 123-4567' })).toHaveAttribute(
      'href',
      'tel:+15551234567',
    );
    expect(screen.getByRole('link', { name: 'sam@example.com' })).toHaveAttribute(
      'href',
      'mailto:sam@example.com',
    );
    expect(screen.getByRole('link', { name: 'Rampart guides' })).toHaveAttribute(
      'href',
      'https://example.org/help',
    );
    // Escape closes it and gives focus back to the button.
    await userEvent.keyboard('{Escape}');
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(button).toHaveFocus();
    signedOut.unmount();

    // The first-run Setup screen has it too, with the no-helper line when none is set.
    stubApi({ '/api/session': SETUP, '/api/ops/help': { helper: null, links: [] } });
    const setup = renderApp();
    await screen.findByRole('heading', { level: 1, name: /Set up/ });
    await userEvent.click(screen.getByRole('button', { name: 'Get help' }));
    expect(
      await screen.findByText('No helper is set up yet. Ask the person who set up Rampart.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /@/ })).not.toBeInTheDocument();
    setup.unmount();

    // Signed in: held in the bottom right corner, out of the masthead (whose right holds the
    // user); a helper with only an email shows just that link.
    stubApi({
      '/api/session': SIGNED_IN,
      '/api/ops/wizard': WIZARD_OFF,
      '/api/ops/help': {
        helper: { name: 'Pat', phone: null, email: 'pat@example.com' },
        links: [],
      },
    });
    renderApp();
    await screen.findByRole('navigation', { name: 'Primary' });
    const masthead = screen.getByRole('banner');
    expect(within(masthead).queryByRole('button', { name: 'Get help' })).toBeNull();
    const toggle = screen.getByRole('button', { name: 'Get help' });
    const corner = toggle.parentElement as HTMLElement;
    expect(corner.className).toMatch(/corner/);
    await userEvent.click(toggle);
    expect(await within(corner).findByText('Pat')).toBeInTheDocument();
    expect(within(corner).getByRole('link', { name: 'pat@example.com' })).toHaveAttribute(
      'href',
      'mailto:pat@example.com',
    );
    expect(within(corner).queryByRole('link', { name: /tel:/ })).not.toBeInTheDocument();
  });

  it("says so in plain words when help can't be loaded", async () => {
    stubApi({ '/api/session': SIGNED_OUT }, ['/api/ops/help']);
    renderApp();
    await screen.findByRole('heading', { level: 1, name: 'Sign in' });
    await userEvent.click(screen.getByRole('button', { name: 'Get help' }));
    expect(
      await screen.findByText("Couldn't load help just now. Ask the person who set up Rampart."),
    ).toBeInTheDocument();
  });

  it("Get help still says who to ask when Rampart can't answer", async () => {
    // The session can't load, and neither can help: the line still names whom to ask.
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          new Response(
            JSON.stringify({ error: { code: 'db_unavailable', message: 'x', requestId: 'r' } }),
            { status: 503 },
          ),
        ),
      ),
    );
    renderApp();
    await userEvent.click(await screen.findByRole('button', { name: 'Get help' }));
    expect(
      await screen.findByText("Couldn't load help just now. Ask the person who set up Rampart."),
    ).toBeInTheDocument();
  });
});
