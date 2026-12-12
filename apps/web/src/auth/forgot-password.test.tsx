import { USER_GUIDE_URL, bannedWordsIn } from '@rampart/api/contract';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthedApp } from '../App';
import { FORGOT_PASSWORD_GUIDE_SECTION, ForgotPassword } from './ForgotPassword';

vi.setConfig({ testTimeout: 20_000 });

interface Call {
  method: string;
  path: string;
}

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status });
}

const SIGNED_OUT = { setupRequired: false, user: null, csrfToken: null };

/** The signed-out api; sign-in answers `signIn`'s status and error code. */
function stubApi(signIn: { status: number; code: string }) {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((path: string, init: RequestInit = {}) => {
      const call = { method: init.method ?? 'GET', path };
      calls.push(call);
      if (path === '/api/session' && call.method === 'GET')
        return Promise.resolve(json(200, SIGNED_OUT));
      if (path === '/api/health') return Promise.resolve(json(200, { status: 'ok', db: 'ok' }));
      if (path === '/api/session' && call.method === 'POST') {
        return Promise.resolve(
          json(signIn.status, {
            error: { code: signIn.code, message: signIn.code, requestId: 'r' },
          }),
        );
      }
      return Promise.resolve(
        json(404, { error: { code: 'not_found', message: 'Not found.', requestId: 'r' } }),
      );
    }),
  );
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

async function signInPage() {
  render(
    <MemoryRouter initialEntries={['/']}>
      <AuthedApp />
    </MemoryRouter>,
  );
  await screen.findByRole('heading', { level: 1, name: 'Sign in' });
  return screen.getByRole('region', { name: 'Forgot your password?' });
}

describe('Forgot your password? on the sign-in page', () => {
  it('says how to get back in, in plain words, below the form', async () => {
    stubApi({ status: 401, code: 'invalid_credentials' });
    const forgot = await signInPage();
    expect(forgot).toHaveTextContent(
      'Ask an admin to reset it in Settings › Users. You must choose a new password when you next sign in.',
    );
    expect(forgot).toHaveTextContent(
      "If you're the only admin, it is reset on the computer Rampart runs on, with one command.",
    );
    expect(forgot).toHaveTextContent(
      `The steps are in Rampart's user guide, under "${FORGOT_PASSWORD_GUIDE_SECTION}".`,
    );
    expect(FORGOT_PASSWORD_GUIDE_SECTION).toBe('Forgot your password');
    expect(bannedWordsIn(forgot.textContent)).toEqual([]);
    // It comes after the form's Sign in button, so the form stays first.
    const button = screen.getByRole('button', { name: 'Sign in' });
    expect(button.compareDocumentPosition(forgot) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('is the same whatever the email: nothing is asked of the api, and a failed sign-in changes nothing', async () => {
    const user = userEvent.setup();
    const calls = stubApi({ status: 401, code: 'invalid_credentials' });
    const forgot = await signInPage();
    const before = forgot.textContent;
    const asked = calls.length;
    await user.type(screen.getByLabelText('Email'), 'nobody@example.com');
    expect(calls.length).toBe(asked);
    await user.type(screen.getByLabelText('Password'), 'a wrong password');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('Email or password is incorrect.')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Forgot your password?' }).textContent).toBe(before);
    // Only the sign-in itself went out: no lookup of the account.
    expect(calls.slice(asked).map((call) => `${call.method} ${call.path}`)).toEqual([
      'POST /api/session',
    ]);
  });

  it('the same for a locked account', async () => {
    const user = userEvent.setup();
    stubApi({ status: 429, code: 'too_many_attempts' });
    const forgot = await signInPage();
    const before = forgot.textContent;
    await user.type(screen.getByLabelText('Email'), 'ada@example.com');
    await user.type(screen.getByLabelText('Password'), 'a wrong password');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText(/Too many attempts/)).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Forgot your password?' }).textContent).toBe(before);
  });
});

describe('the link to the guide', () => {
  it('links the section when the guide has an address', () => {
    render(<ForgotPassword guideUrl="https://example.org/rampart/USER-GUIDE.md" />);
    const link = screen.getByRole('link', { name: `"${FORGOT_PASSWORD_GUIDE_SECTION}"` });
    expect(link).toHaveAttribute(
      'href',
      'https://example.org/rampart/USER-GUIDE.md#forgot-your-password',
    );
    expect(link).toHaveAttribute('rel', 'noreferrer');
  });

  it('names the section in words while the guide has no address', () => {
    render(<ForgotPassword guideUrl={null} />);
    const forgot = screen.getByRole('region', { name: 'Forgot your password?' });
    expect(within(forgot).queryByRole('link')).toBeNull();
    expect(forgot).toHaveTextContent(`"${FORGOT_PASSWORD_GUIDE_SECTION}"`);
  });

  it('the sign-in page uses the guide address the app ships with', async () => {
    stubApi({ status: 401, code: 'invalid_credentials' });
    const forgot = await signInPage();
    const link = within(forgot).queryByRole('link');
    if (USER_GUIDE_URL === null) expect(link).toBeNull();
    else expect(link).toHaveAttribute('href', `${USER_GUIDE_URL}#forgot-your-password`);
  });
});
