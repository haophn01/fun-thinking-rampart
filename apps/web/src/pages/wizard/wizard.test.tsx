import {
  BACKUP_PLACE_REFUSALS,
  TRUST_ROOT_URL,
  TRUST_WINDOWS_URL,
  WIZARD_STEPS,
  backupPlacesResponseSchema,
  bannedWordsIn,
  recoverySheetCreatedSchema,
  recoverySheetStateSchema,
  trustResponseSchema,
  wizardResponseSchema,
  type BackupPlacesResponse,
  type RecoverySheetCreated,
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

const ALL: WizardStep[] = [...WIZARD_STEPS];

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
const PLACE_DONE = wizard(['account', 'two-step', 'helper', 'backup-place']);
/** Every step but trust: the wizard's last screen is next. */
const SHEET_DONE = wizard(['account', 'two-step', 'helper', 'backup-place', 'recovery-sheet']);
const FINISHED = wizard(ALL, true);

/** The drives this PC sees: a disk, two USB drives and a mapped folder on another computer. */
const DRIVES: BackupPlacesResponse = backupPlacesResponseSchema.parse({
  drives: [
    { root: 'C:\\', label: 'Windows', kind: 'disk', freeBytes: 2e11, totalBytes: 5e11 },
    { root: 'E:\\', label: 'BACKUP', kind: 'usb', freeBytes: 58e9, totalBytes: 64e9 },
    { root: 'F:\\', label: '', kind: 'usb', freeBytes: null, totalBytes: null },
    { root: 'Z:\\', label: 'Office', kind: 'network', freeBytes: 1e12, totalBytes: 2e12 },
  ],
});

const WORDS = ['acorn', 'blanket', 'cactus', 'dolphin', 'ember', 'fiddle'];
const SHEET_ID = '6f1f7d1e-2c3b-4f5a-9e8d-1a2b3c4d5e6f';
/** A new sheet's answer: six words, its QR code, and words 2 and 5 to type back. */
function sheet(words = WORDS, sheetId = SHEET_ID): RecoverySheetCreated {
  return recoverySheetCreatedSchema.parse({
    sheetId,
    words,
    qr: { path: 'M0 0h7v7h-7z M14 0h7v7h-7z M0 14h7v7h-7z', size: 21 },
    confirm: [2, 5],
  });
}
const ACTIVE_SHEET = recoverySheetStateSchema.parse({
  state: 'active',
  activeSince: '2026-12-03T10:00:00.000Z',
  checkedAt: '2026-12-03T10:00:00.000Z',
  checkDue: false,
  checkPosition: 4,
  helperCopyAt: null,
});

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
      'GET /api/ops/backups/places': DRIVES,
    });
    const first = renderApp();

    // Step 3 of 6: one question, one primary button, Someone helps us recommended.
    expect(
      await screen.findByRole('heading', {
        level: 1,
        name: 'Does someone help you with your computers?',
      }),
    ).toBeInTheDocument();
    expect(screen.getByText('STEP 3 OF 6')).toBeInTheDocument();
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

    // Fixed: it saves through PUT, then the wizard moves to step 4, where backups go.
    await user.clear(screen.getByLabelText('Their phone number'));
    await user.type(screen.getByLabelText('Their phone number'), '555 123 4567');
    await user.clear(screen.getByLabelText('Their email address'));
    await user.type(screen.getByLabelText('Their email address'), 'sam@example.com');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('STEP 4 OF 6')).toBeInTheDocument();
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
    await screen.findByText('STEP 3 OF 6');
    await user.click(screen.getByRole('radio', { name: /No one yet/ }));
    expect(screen.queryByLabelText('Their name')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('STEP 4 OF 6')).toBeInTheDocument();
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
    await screen.findByText('STEP 3 OF 6');
    await user.type(screen.getByLabelText('Their name'), 'Sam');
    await user.type(screen.getByLabelText('Their phone number'), '555 123 4567');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't save. Try again.");
    expect(screen.getByText('STEP 3 OF 6')).toBeInTheDocument();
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
      'GET /api/ops/wizard': SHEET_DONE,
      'GET /api/ops/trust': () => ({ body: trust }),
      'GET /api/ops/status': STATUS_OK,
      'POST /api/ops/wizard/steps/trust': wizard(ALL),
      'POST /api/ops/wizard/finish': FINISHED,
    });
    renderApp();

    expect(await screen.findByText('STEP 6 OF 6')).toBeInTheDocument();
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
    const windowsSteps = screen.getByRole('list', { name: 'Steps for Windows' });
    expect(windowsSteps).toHaveTextContent('choose Keep');
    // Windows' own boxes, in order, each with its answer; SmartScreen only if it appears.
    expect(windowsSteps).toHaveTextContent(/“Open File - Security Warning”.*Choose “Run”/s);
    expect(windowsSteps).toHaveTextContent(/Choose “Run”.*Security Warning.*Choose “Yes”/s);
    expect(windowsSteps).toHaveTextContent(
      /If Windows says it protected your PC, choose “More info”, then “Run anyway”/,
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
      'GET /api/ops/wizard': SHEET_DONE,
      'GET /api/ops/trust': TRUST,
      'POST /api/ops/wizard/steps/trust': () => refusal('internal_error', 500),
    });
    renderApp();
    await screen.findByText('STEP 6 OF 6');
    await user.click(await screen.findByRole('button', { name: 'Finish' }));
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't finish. Try again.");
    expect(screen.getByText('STEP 6 OF 6')).toBeInTheDocument();
  });

  it('finishing early goes back to the step not done', async () => {
    const user = userEvent.setup();
    let answer = SHEET_DONE;
    stubApi({
      'GET /api/session': SESSION,
      'GET /api/ops/wizard': () => ({ body: answer }),
      'GET /api/ops/trust': TRUST,
      'POST /api/ops/wizard/steps/trust': wizard(ALL.filter((id) => id !== 'recovery-sheet')),
      'POST /api/ops/wizard/finish': () => {
        answer = wizard(['account', 'two-step', 'helper', 'backup-place', 'trust']);
        return refusal('wizard_incomplete', 409, { steps: ['recovery-sheet'] });
      },
      'POST /api/ops/recovery-sheet': () => ({ status: 201, body: sheet() }),
    });
    renderApp();
    await screen.findByText('STEP 6 OF 6');
    await user.click(await screen.findByRole('button', { name: 'Finish' }));
    // The step not done comes back, with a word about it, not a dead end.
    expect(await screen.findByText('STEP 5 OF 6')).toBeInTheDocument();
    expect(screen.getByText('One more step comes first.')).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Primary' })).not.toBeInTheDocument();
  });

  it('the wizard resumes at the first step not done', async () => {
    // Each reload opens the first step not done, counted out of all six.
    const cases: [WizardResponse, string, string][] = [
      [FRESH, 'STEP 3 OF 6', 'Does someone help you with your computers?'],
      [HELPER_DONE, 'STEP 4 OF 6', 'Where should Rampart save backups?'],
      [PLACE_DONE, 'STEP 5 OF 6', 'Your Recovery Sheet'],
      // The sheet confirmed but the place not saved: the place comes first.
      [
        wizard(['account', 'two-step', 'helper', 'recovery-sheet']),
        'STEP 4 OF 6',
        'Where should Rampart save backups?',
      ],
      [SHEET_DONE, 'STEP 6 OF 6', 'Which other computers will use Rampart?'],
    ];
    for (const [answer, counter, title] of cases) {
      stubApi({
        'GET /api/session': SESSION,
        'GET /api/ops/wizard': answer,
        'GET /api/ops/trust': TRUST,
        'GET /api/ops/backups/places': DRIVES,
        'POST /api/ops/recovery-sheet': () => ({ status: 201, body: sheet() }),
      });
      const shown = renderApp('/settings');
      expect(await screen.findByText(counter), counter).toBeInTheDocument();
      expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuemax', '6');
      expect(screen.getByRole('heading', { level: 1, name: title })).toBeInTheDocument();
      expect(screen.queryByRole('heading', { name: 'Settings' })).not.toBeInTheDocument();
      shown.unmount();
    }

    // Trust done but not finished: still the last step, to press Finish.
    stubApi({
      'GET /api/session': SESSION,
      'GET /api/ops/wizard': wizard(ALL),
      'GET /api/ops/trust': TRUST,
    });
    renderApp();
    expect(await screen.findByText('STEP 6 OF 6')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Finish' })).toBeInTheDocument();
  });

  it('the backup place step offers the USB drive first and explains a refusal', async () => {
    const user = userEvent.setup();
    let refuse: string | null = 'not_writable';
    let wizardNow = HELPER_DONE;
    let drives: BackupPlacesResponse = { drives: [] };
    const api = stubApi({
      'GET /api/session': SESSION,
      'GET /api/ops/wizard': () => ({ body: wizardNow }),
      'GET /api/ops/backups/places': () => ({ body: drives }),
      'PUT /api/ops/backups/place': (call: Call) => {
        if (refuse !== null) return refusal('backup_place_unusable', 400, { reason: refuse });
        wizardNow = PLACE_DONE;
        return {
          body: { place: { ...(call.body as object), savedAt: '2026-12-03T10:00:00.000Z' } },
        };
      },
      'POST /api/ops/recovery-sheet': () => ({ status: 201, body: sheet() }),
    });
    renderApp();

    // No USB drive plugged in: it says so, and the typed choices are there.
    expect(await screen.findByText('STEP 4 OF 6')).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { level: 1, name: 'Where should Rampart save backups?' }),
    ).toBeInTheDocument();
    expect(await screen.findByText(/No USB drive found/)).toBeInTheDocument();
    const values = () =>
      within(screen.getByRole('radiogroup'))
        .getAllByRole('radio')
        .map((radio) => radio.getAttribute('value'));
    expect(values()).toEqual(['network', 'folder']);

    // Plugged in, Look again: each USB drive first, the first one recommended and chosen.
    drives = DRIVES;
    await user.click(screen.getByRole('button', { name: 'Look again' }));
    await waitFor(() => {
      expect(values()).toEqual(['usb:E:\\', 'usb:F:\\', 'network', 'folder']);
    });
    expect(screen.getByRole('radio', { name: /USB drive E: \(BACKUP\)/ })).toBeChecked();
    expect(screen.getByRole('radio', { name: /USB drive F:/ })).not.toBeChecked();
    expect(within(screen.getByRole('radiogroup')).getAllByText('Recommended')).toHaveLength(1);
    expect(
      within(screen.getByRole('radiogroup'))
        .getAllByRole('radio')[0]
        ?.closest('[data-recommended]'),
    ).not.toBeNull();
    expect(screen.getByRole('radio', { name: /A folder on another computer/ })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Another place/ })).toBeInTheDocument();
    // The PC's own disk and its mapped folder aren't offered as drives.
    expect(screen.queryByRole('radio', { name: /C:|Z:/ })).not.toBeInTheDocument();

    // Next saves the USB drive's folder. A refusal reads in plain words, and the step stays.
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "Rampart can't save files in that place.",
    );
    expect(api.sent('PUT /api/ops/backups/place')[0]?.body).toEqual({
      kind: 'usb',
      path: 'E:\\Rampart backups',
    });
    expect(screen.getByText('STEP 4 OF 6')).toBeInTheDocument();

    // A typed place: nothing typed is caught before sending.
    await user.click(screen.getByRole('radio', { name: /Another place/ }));
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('Type the folder.')).toBeInTheDocument();
    expect(api.sent('PUT /api/ops/backups/place')).toHaveLength(1);

    // Every reason has its own plain words, never the code and never a technical word.
    await user.type(screen.getByLabelText('The folder'), 'D:\\Rampart backups');
    const said = new Set<string>();
    for (const reason of BACKUP_PLACE_REFUSALS) {
      refuse = reason;
      const before = api.sent('PUT /api/ops/backups/place').length;
      await user.click(screen.getByRole('button', { name: 'Next' }));
      await waitFor(() => {
        expect(api.sent('PUT /api/ops/backups/place')).toHaveLength(before + 1);
      });
      expect(api.sent('PUT /api/ops/backups/place').at(-1)?.body).toEqual({
        kind: 'folder',
        path: 'D:\\Rampart backups',
      });
      const alert = await screen.findByRole('alert');
      await waitFor(() => {
        expect(said.has(alert.textContent)).toBe(false);
      });
      const text = alert.textContent;
      expect(text, reason).not.toContain(reason);
      expect(text, reason).toMatch(/^Rampart can/);
      expect(bannedWordsIn(text), `${reason}: ${text}`).toEqual([]);
      said.add(text);
    }
    expect(said.size).toBe(BACKUP_PLACE_REFUSALS.length);

    // A folder on another computer has its own field, then Next saves and moves on.
    refuse = null;
    await user.click(screen.getByRole('radio', { name: /A folder on another computer/ }));
    await user.type(
      screen.getByLabelText('The folder on the other computer'),
      '\\\\OFFICE\\Backups',
    );
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('STEP 5 OF 6')).toBeInTheDocument();
    expect(api.sent('PUT /api/ops/backups/place').at(-1)?.body).toEqual({
      kind: 'network',
      path: '\\\\OFFICE\\Backups',
    });
  });

  it('the Recovery Sheet step prints, then asks two words back', async () => {
    const user = userEvent.setup();
    const print = vi.fn();
    vi.stubGlobal('print', print);
    let wrong: number[] | null = [5];
    let wizardNow = PLACE_DONE;
    let made = 0;
    const NEXT_WORDS = ['gadget', 'harbor', 'igloo', 'jigsaw', 'kettle', 'lantern'];
    const NEXT_ID = '7a2b3c4d-5e6f-4a1b-8c9d-0e1f2a3b4c5d';
    const api = stubApi({
      'GET /api/session': SESSION,
      'GET /api/ops/wizard': () => ({ body: wizardNow }),
      'POST /api/ops/recovery-sheet': () => {
        made += 1;
        return { status: 201, body: made === 1 ? sheet() : sheet(NEXT_WORDS, NEXT_ID) };
      },
      'POST /api/ops/recovery-sheet/confirm': () => {
        if (wrong !== null) return refusal('recovery_words_wrong', 400, { positions: wrong });
        wizardNow = SHEET_DONE;
        return { body: ACTIVE_SHEET };
      },
      'GET /api/ops/trust': TRUST,
    });
    const first = renderApp();

    // The sheet: the ink band, the six numbered words, the QR code and the two sentences.
    expect(await screen.findByText('STEP 5 OF 6')).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { level: 1, name: 'Your Recovery Sheet' }),
    ).toBeInTheDocument();
    const words = await screen.findByRole('list', { name: 'Your six words' });
    expect(
      within(words)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(WORDS.map((word, i) => `${String(i + 1)} ${word}`));
    expect(screen.getByText('KEEP THIS SAFE')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: /QR code/ })).toBeInTheDocument();
    expect(screen.getByText('Anyone with these words can open your backups.')).toBeInTheDocument();
    expect(screen.getByText('Keep it where you keep important papers.')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Print two copies: one for your safe. You can give the second to the person who helps you.',
      ),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Print' }));
    expect(print).toHaveBeenCalledTimes(1);

    // Next asks for words 2 and 5. Nothing typed is caught before sending.
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Type two words from your sheet' }),
    ).toBeInTheDocument();
    expect(screen.getByText('STEP 5 OF 6')).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Your six words' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('Type word 2.')).toBeInTheDocument();
    expect(api.sent('POST /api/ops/recovery-sheet/confirm')).toHaveLength(0);

    // A wrong word says which one.
    await user.type(screen.getByLabelText('Word 2'), 'blanket');
    await user.type(screen.getByLabelText('Word 5'), 'emblem');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(
      await screen.findByText("That isn't word 5 on your sheet. Look again."),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Word 5')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('Word 2')).not.toHaveAttribute('aria-invalid', 'true');
    expect(api.sent('POST /api/ops/recovery-sheet/confirm')[0]?.body).toEqual({
      sheetId: SHEET_ID,
      words: { '2': 'blanket', '5': 'emblem' },
    });

    // The sheet can be shown again without making a new one.
    await user.click(screen.getByRole('button', { name: 'Show the sheet again' }));
    expect(await screen.findByRole('list', { name: 'Your six words' })).toHaveTextContent('ember');
    expect(made).toBe(1);
    first.unmount();

    // A reload makes a new sheet: the words are never fetched again.
    const reloaded = renderApp();
    const fresh = await screen.findByRole('list', { name: 'Your six words' });
    expect(fresh).toHaveTextContent('harbor');
    expect(fresh).not.toHaveTextContent('blanket');
    expect(made).toBe(2);
    expect(
      api.calls.filter((call) => call.method === 'GET' && call.path.includes('recovery-sheet')),
    ).toEqual([]);

    // The right two words confirm the new sheet, and the wizard moves on.
    wrong = null;
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await user.type(await screen.findByLabelText('Word 2'), 'harbor');
    await user.type(screen.getByLabelText('Word 5'), 'kettle');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('STEP 6 OF 6')).toBeInTheDocument();
    expect(api.sent('POST /api/ops/recovery-sheet/confirm').at(-1)?.body).toEqual({
      sheetId: NEXT_ID,
      words: { '2': 'harbor', '5': 'kettle' },
    });
    reloaded.unmount();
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
      'GET /api/ops/wizard': SHEET_DONE,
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
    await screen.findByText('STEP 3 OF 6');
    expect(bannedWordsIn(mainText(helperScreen.container))).toEqual([]);
    helperScreen.unmount();

    // Where backups go, with each choice's field open.
    stubApi({
      'GET /api/session': SESSION,
      'GET /api/ops/wizard': HELPER_DONE,
      'GET /api/ops/backups/places': DRIVES,
    });
    const placeScreen = renderApp();
    await screen.findByRole('radio', { name: /USB drive E:/ });
    for (const name of [/USB drive E:/, /A folder on another computer/, /Another place/]) {
      await user.click(screen.getByRole('radio', { name }));
      const text = mainText(placeScreen.container);
      expect(bannedWordsIn(text), text).toEqual([]);
    }
    placeScreen.unmount();

    // The Recovery Sheet, then its two words.
    stubApi({
      'GET /api/session': SESSION,
      'GET /api/ops/wizard': PLACE_DONE,
      'POST /api/ops/recovery-sheet': () => ({ status: 201, body: sheet() }),
    });
    const sheetScreen = renderApp();
    await screen.findByRole('list', { name: 'Your six words' });
    expect(bannedWordsIn(mainText(sheetScreen.container))).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await screen.findByLabelText('Word 2');
    expect(bannedWordsIn(mainText(sheetScreen.container))).toEqual([]);
    sheetScreen.unmount();

    stubApi({
      'GET /api/session': SESSION,
      'GET /api/ops/wizard': SHEET_DONE,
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
