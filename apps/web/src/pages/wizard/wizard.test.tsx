import {
  TRUST_ROOT_URL,
  TRUST_WINDOWS_URL,
  bannedWordsIn,
  trustResponseSchema,
  wizardResponseSchema,
  type TrustResponse,
  type WizardResponse,
  type WizardStep,
} from '@rampart/api/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthedApp } from '../../App';

vi.setConfig({ testTimeout: 20_000 });

const ADMIN = { id: 'u-1', email: 'ada@example.com', displayName: 'Ada', role: 'admin' };
const SESSION = {
  setupRequired: false,
  user: ADMIN,
  csrfToken: 'csrf-1',
  locked: false,
  mustChangePassword: false,
  signInNotice: null,
};
const SHA = 'a'.repeat(64);
const TRUST: TrustResponse = {
  available: true,
  address: 'https://SHOP-PC',
  names: ['SHOP-PC', 'shop-pc.local'],
  rootSha256: SHA,
  windowsFile: 'Trust-Rampart-SHOP-PC.cmd',
  otherFile: 'Rampart-SHOP-PC.crt',
};
const STATUS_OK = {
  answer: { kind: 'ok' },
  checks: [{ id: 'running', state: 'go', line: 'Rampart is running', details: [] }],
  details: ['Version 1.0.0'],
};

const ALL: WizardStep[] = ['account', 'two-step', 'helper', 'trust'];

/** A wizard answer with the given steps done. */
function wizard(done: WizardStep[], finished = false): WizardResponse {
  const answer = {
    required: !finished,
    steps: ALL.map((id) => ({ id, done: done.includes(id) })),
    finishedAt: finished ? '2026-11-30T10:00:00.000Z' : null,
  };
  expect(wizardResponseSchema.safeParse(answer).success).toBe(true);
  return answer;
}
const FRESH = wizard(['account', 'two-step']);
const HELPER_DONE = wizard(['account', 'two-step', 'helper']);
const FINISHED = wizard(ALL, true);

interface Call {
  method: string;
  path: string;
  body: unknown;
}
type Handler = (call: Call) => { status?: number; body: unknown };

function stubApi(routes: Record<string, Handler | object>) {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((path: string, init: RequestInit = {}) => {
      const call: Call = {
        method: init.method ?? 'GET',
        path,
        body: typeof init.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
      };
      calls.push(call);
      const route = routes[`${call.method} ${path}`];
      const answer =
        typeof route === 'function'
          ? (route as Handler)(call)
          : route === undefined
            ? {
                status: 404,
                body: { error: { code: 'not_found', message: 'x', requestId: 'r' } },
              }
            : { body: route };
      return Promise.resolve(
        new Response(JSON.stringify(answer.body), { status: answer.status ?? 200 }),
      );
    }),
  );
  return {
    calls,
    sent: (key: string) => calls.filter((c) => `${c.method} ${c.path}` === key),
  };
}

function renderApp(path = '/') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AuthedApp />
    </MemoryRouter>,
  );
}

function refusal(code: string, status: number, details?: unknown) {
  return {
    status,
    body: { error: { code, message: code, requestId: 'r', ...(details ? { details } : {}) } },
  };
}

// Installed Rampart is only reached over https, which is the page the wizard check runs on.
beforeEach(() => {
  vi.stubGlobal('location', new URL('https://shop-pc/'));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('The first-run wizard', () => {
  it('the helper step saves or skips, one question on its screen', async () => {
    const user = userEvent.setup();
    let wizardNow = FRESH;
    const api = stubApi({
      'GET /api/session': SESSION,
      'GET /api/ops/wizard': () => ({ body: wizardNow }),
      'PUT /api/ops/helper': (call: Call) => {
        const body = call.body as { phone: string | null };
        if (body.phone === '12') {
          return refusal('validation_failed', 400, [
            { path: ['phone'], message: 'Too small: expected string to have >=3 characters' },
            { path: ['email'], message: 'Invalid string: must match pattern' },
          ]);
        }
        wizardNow = HELPER_DONE;
        return { body: { helper: call.body } };
      },
      'POST /api/ops/wizard/steps/helper': () => {
        wizardNow = HELPER_DONE;
        return { body: HELPER_DONE };
      },
      'GET /api/ops/trust': TRUST,
    });
    const first = renderApp();

    // Step 3 of 4: one question, one primary button, Someone helps us recommended.
    expect(
      await screen.findByRole('heading', {
        level: 1,
        name: 'Does someone help you with your computers?',
      }),
    ).toBeInTheDocument();
    expect(screen.getByText('STEP 3 OF 4')).toBeInTheDocument();
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '3');
    const choices = screen.getByRole('radiogroup');
    expect(within(choices).getAllByRole('radio')).toHaveLength(2);
    expect(screen.getByRole('radio', { name: /Someone helps us/ })).toBeChecked();
    expect(within(choices).getByText('Recommended')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /No one yet/ })).not.toBeChecked();
    const wizardForm = screen.getByRole('form');
    expect(within(wizardForm).getAllByRole('button')).toHaveLength(1);
    // The wizard replaces the app: no navigation, but Get help is there.
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Get help' })).toBeInTheDocument();

    // Nothing typed: plain words, and nothing is sent.
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('Type their name.')).toBeInTheDocument();
    expect(api.sent('PUT /api/ops/helper')).toHaveLength(0);
    // A name with no way to reach them.
    await user.type(screen.getByLabelText('Their name'), 'Sam Rivera');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('Add a phone number or an email address.')).toBeInTheDocument();
    expect(api.sent('PUT /api/ops/helper')).toHaveLength(0);
    // The api's field errors come back in plain words, each under its field.
    await user.type(screen.getByLabelText('Their phone number'), '12');
    await user.type(screen.getByLabelText('Their email address'), 'sam');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(
      await screen.findByText('Use a phone number with at least 3 digits, like 555 123 4567.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Use an email address like name@example.com.')).toBeInTheDocument();
    expect(screen.getByLabelText('Their phone number')).toHaveAttribute('aria-invalid', 'true');
    expect(api.sent('PUT /api/ops/helper')).toHaveLength(1);

    // Fixed: it saves through PUT, then the wizard moves to step 4.
    await user.clear(screen.getByLabelText('Their phone number'));
    await user.type(screen.getByLabelText('Their phone number'), '555 123 4567');
    await user.clear(screen.getByLabelText('Their email address'));
    await user.type(screen.getByLabelText('Their email address'), 'sam@example.com');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('STEP 4 OF 4')).toBeInTheDocument();
    expect(api.sent('PUT /api/ops/helper')[1]?.body).toEqual({
      name: 'Sam Rivera',
      phone: '555 123 4567',
      email: 'sam@example.com',
    });
    // Focus moves to the new step's heading.
    expect(screen.getByRole('heading', { level: 1 })).toHaveFocus();
    first.unmount();

    // "No one yet" marks the step done, and shows no fields.
    wizardNow = FRESH;
    const skip = renderApp();
    await screen.findByText('STEP 3 OF 4');
    await user.click(screen.getByRole('radio', { name: /No one yet/ }));
    expect(screen.queryByLabelText('Their name')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('STEP 4 OF 4')).toBeInTheDocument();
    expect(api.sent('POST /api/ops/wizard/steps/helper')).toHaveLength(1);
    expect(api.sent('PUT /api/ops/helper')).toHaveLength(2);
    skip.unmount();

    // A save that fails for another reason says so, and stays on the step.
    wizardNow = FRESH;
    stubApi({
      'GET /api/session': SESSION,
      'GET /api/ops/wizard': FRESH,
      'PUT /api/ops/helper': () => refusal('internal_error', 500),
    });
    renderApp();
    await screen.findByText('STEP 3 OF 4');
    await user.type(screen.getByLabelText('Their name'), 'Sam');
    await user.type(screen.getByLabelText('Their phone number'), '555 123 4567');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't save. Try again.");
    expect(screen.getByText('STEP 3 OF 4')).toBeInTheDocument();
  });

  it('the trust step gives each kind of computer its download and steps', async () => {
    const user = userEvent.setup();
    let trust: TrustResponse | { available: false; reason: 'not_ready' } = {
      available: false,
      reason: 'not_ready',
    };
    expect(trustResponseSchema.safeParse(TRUST).success).toBe(true);
    const api = stubApi({
      'GET /api/session': SESSION,
      'GET /api/ops/wizard': HELPER_DONE,
      'GET /api/ops/trust': () => ({ body: trust }),
      'GET /api/ops/status': STATUS_OK,
      'POST /api/ops/wizard/steps/trust': wizard(['account', 'two-step', 'helper', 'trust']),
      'POST /api/ops/wizard/finish': FINISHED,
    });
    renderApp();

    expect(await screen.findByText('STEP 4 OF 4')).toBeInTheDocument();
    // Not ready yet: plain words, and Check again asks again.
    expect(await screen.findByText(/isn't ready to add other computers yet/)).toBeInTheDocument();
    trust = TRUST;
    await user.click(screen.getByRole('button', { name: 'Check again' }));
    expect(await screen.findByRole('radiogroup')).toBeInTheDocument();
    expect(api.sent('GET /api/ops/trust')).toHaveLength(2);

    // One choice per kind of computer; nothing is shown until one is picked.
    const kinds = within(screen.getByRole('radiogroup')).getAllByRole('radio');
    expect(kinds.map((kind) => kind.getAttribute('value'))).toEqual([
      'windows',
      'mac',
      'ios',
      'android',
      'this-only',
    ]);
    expect(screen.queryByRole('link', { name: /Download/ })).not.toBeInTheDocument();

    await user.click(screen.getByRole('radio', { name: 'Windows' }));
    const windows = screen.getByRole('link', { name: 'Download for Windows' });
    expect(windows).toHaveAttribute('href', TRUST_WINDOWS_URL);
    expect(windows).toHaveAttribute('download', 'Trust-Rampart-SHOP-PC.cmd');
    expect(screen.getByRole('list', { name: 'Steps for Windows' })).toHaveTextContent(
      'Trust-Rampart-SHOP-PC.cmd',
    );
    expect(screen.getByText('https://SHOP-PC')).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Steps for Windows' })).toHaveTextContent(
      'choose Keep',
    );

    await user.click(screen.getByRole('radio', { name: 'Mac' }));
    const mac = screen.getByRole('link', { name: 'Download for Mac' });
    expect(mac).toHaveAttribute('href', TRUST_ROOT_URL);
    expect(mac).toHaveAttribute('download', 'Rampart-SHOP-PC.crt');
    expect(screen.queryByRole('link', { name: 'Download for Windows' })).not.toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Steps for Mac' })).toBeInTheDocument();

    await user.click(screen.getByRole('radio', { name: 'iPhone or iPad' }));
    expect(screen.getByRole('link', { name: 'Download for iPhone or iPad' })).toHaveAttribute(
      'href',
      TRUST_ROOT_URL,
    );
    expect(screen.getByRole('list', { name: 'Steps for iPhone or iPad' })).toBeInTheDocument();

    await user.click(screen.getByRole('radio', { name: 'Android' }));
    expect(screen.getByRole('link', { name: 'Download for Android' })).toHaveAttribute(
      'href',
      TRUST_ROOT_URL,
    );
    expect(screen.getByRole('list', { name: 'Steps for Android' })).toBeInTheDocument();

    // Only this computer: nothing to download or do.
    await user.click(screen.getByRole('radio', { name: 'Only this computer' }));
    expect(screen.queryByRole('link', { name: /Download/ })).not.toBeInTheDocument();
    expect(screen.getByText(/Nothing to set up/)).toBeInTheDocument();

    // The technical details stay under "Details for your IT helper".
    const details = screen.getByRole('button', { name: /Details for your IT helper/ });
    expect(screen.getByText(SHA)).not.toBeVisible();
    await user.click(details);
    expect(screen.getByText(SHA)).toBeVisible();

    // Finish marks trust done, finishes, and opens the status page.
    expect(screen.getByRole('button', { name: 'Finish' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Finish' }));
    expect(await screen.findByRole('region', { name: /ALL OK/ })).toBeInTheDocument();
    expect(api.sent('POST /api/ops/wizard/steps/trust')).toHaveLength(1);
    expect(api.sent('POST /api/ops/wizard/finish')).toHaveLength(1);
    expect(screen.getByRole('navigation', { name: 'Primary' })).toBeInTheDocument();
  });

  it('finish goes back to the step the api says is not done', async () => {
    const user = userEvent.setup();
    stubApi({
      'GET /api/session': SESSION,
      'GET /api/ops/wizard': wizard(['account', 'two-step', 'helper']),
      'GET /api/ops/trust': TRUST,
      'POST /api/ops/wizard/steps/trust': () => refusal('internal_error', 500),
    });
    renderApp();
    await screen.findByText('STEP 4 OF 4');
    await user.click(await screen.findByRole('button', { name: 'Finish' }));
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't finish. Try again.");
    expect(screen.getByText('STEP 4 OF 4')).toBeInTheDocument();
  });

  it('the wizard resumes at the first step not done', async () => {
    stubApi({
      'GET /api/session': SESSION,
      'GET /api/ops/wizard': FRESH,
      'GET /api/ops/trust': TRUST,
    });
    const first = renderApp();
    expect(await screen.findByText('STEP 3 OF 4')).toBeInTheDocument();
    first.unmount();

    // A reload with the helper done opens the trust step.
    stubApi({
      'GET /api/session': SESSION,
      'GET /api/ops/wizard': HELPER_DONE,
      'GET /api/ops/trust': TRUST,
    });
    const reloaded = renderApp('/settings');
    expect(await screen.findByText('STEP 4 OF 4')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Settings' })).not.toBeInTheDocument();
    reloaded.unmount();

    // Trust done but not finished: still the last step, to press Finish.
    stubApi({
      'GET /api/session': SESSION,
      'GET /api/ops/wizard': wizard(['account', 'two-step', 'helper', 'trust']),
      'GET /api/ops/trust': TRUST,
    });
    renderApp();
    expect(await screen.findByText('STEP 4 OF 4')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Finish' })).toBeInTheDocument();
  });

  it('/trust shows the same step without a counter', async () => {
    const user = userEvent.setup();
    stubApi({
      'GET /api/session': SESSION,
      'GET /api/ops/wizard': FINISHED,
      'GET /api/ops/trust': TRUST,
      'GET /api/ops/status': STATUS_OK,
    });
    renderApp('/trust');
    expect(
      await screen.findByRole('heading', {
        level: 1,
        name: 'Which other computers will use Rampart?',
      }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/STEP \d OF/)).not.toBeInTheDocument();
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Primary' })).toBeInTheDocument();
    await user.click(await screen.findByRole('radio', { name: 'Windows' }));
    expect(screen.getByRole('link', { name: 'Download for Windows' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(await screen.findByRole('region', { name: /ALL OK/ })).toBeInTheDocument();
  });

  it('a trust step that cannot load says so with Retry', async () => {
    const user = userEvent.setup();
    let fail = true;
    stubApi({
      'GET /api/session': SESSION,
      'GET /api/ops/wizard': HELPER_DONE,
      'GET /api/ops/trust': () => (fail ? refusal('internal_error', 500) : { body: TRUST }),
    });
    renderApp();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent("Couldn't load the steps for other computers.");
    fail = false;
    await user.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('radiogroup')).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
  });

  it('wizard screens use no technical words outside the IT details', async () => {
    const user = userEvent.setup();
    stubApi({
      'GET /api/session': SESSION,
      'GET /api/ops/wizard': FRESH,
      'GET /api/ops/trust': TRUST,
    });
    const helperScreen = renderApp();
    await screen.findByText('STEP 3 OF 4');
    expect(bannedWordsIn(mainText(helperScreen.container))).toEqual([]);
    helperScreen.unmount();

    stubApi({
      'GET /api/session': SESSION,
      'GET /api/ops/wizard': HELPER_DONE,
      'GET /api/ops/trust': TRUST,
    });
    const trustScreen = renderApp();
    await screen.findByRole('radiogroup');
    for (const name of ['Windows', 'Mac', 'iPhone or iPad', 'Android', 'Only this computer']) {
      await user.click(screen.getByRole('radio', { name }));
      const text = mainText(trustScreen.container);
      expect(bannedWordsIn(text), `${name}: ${text}`).toEqual([]);
    }
  });
});

/** A screen's text outside "Details for your IT helper" and outside addresses. */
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
