import { CUI_ASSET_NOTE, CUI_CHECKLIST, bannedWordsIn } from '@rampart/api/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthedApp } from '../../App';

interface Call {
  method: string;
  path: string;
  body: unknown;
}
type Handler = (call: Call) => Response | Promise<Response>;

function json(status: number, body?: unknown) {
  return new Response(body === undefined ? null : JSON.stringify(body), { status });
}

const AT = '2026-12-04T10:00:00.000Z';
const ADMIN = { id: 'u-1', email: 'ada@example.com', displayName: 'Ada Admin', role: 'admin' };
const CONTRIBUTOR = {
  id: 'u-2',
  email: 'cy@example.com',
  displayName: 'Cy Contributor',
  role: 'contributor',
};

function fakeApi(user: unknown, routes: Record<string, Handler>) {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string, init: RequestInit = {}) => {
      const call: Call = {
        method: init.method ?? 'GET',
        path: input.split('?')[0] ?? '',
        body: typeof init.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
      };
      calls.push(call);
      const handler =
        routes[`${call.method} ${call.path}`] ??
        (call.path === '/api/session'
          ? () => json(200, { setupRequired: false, user, csrfToken: 'csrf-1', signInNotice: null })
          : call.path === '/api/health'
            ? () => json(200, { status: 'ok', db: 'ok' })
            : call.path === '/api/ops/wizard'
              ? () => json(200, { required: false, steps: [], finishedAt: null })
              : call.path === '/api/audit'
                ? () => json(200, { events: [], nextBefore: null })
                : call.path === '/api/users'
                  ? () => json(200, { users: [] })
                  : () =>
                      json(404, { error: { code: 'not_found', message: 'nf', requestId: 'r' } }));
      return Promise.resolve(handler(call));
    }),
  );
  return { sent: (key: string) => calls.filter((c) => `${c.method} ${c.path}` === key) };
}

async function renderSettings() {
  render(
    <MemoryRouter initialEntries={['/settings']}>
      <AuthedApp />
    </MemoryRouter>,
  );
  await screen.findByRole('heading', { level: 1, name: 'Settings' });
}

const panelOf = async () => within(await screen.findByRole('region', { name: /CUI files/ }));

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the CUI files panel', () => {
  it('an admin turns CUI files on only after reading what it means', async () => {
    const user = userEvent.setup();
    let on = false;
    const api = fakeApi(ADMIN, {
      'GET /api/ops/cui-files': () => json(200, { available: true, on, changedAt: on ? AT : null }),
      'PUT /api/ops/cui-files': (call) => {
        on = (call.body as { on: boolean }).on;
        return json(200, { available: true, on, changedAt: AT });
      },
    });
    await renderSettings();
    let panel = await panelOf();

    // Off: it says so and offers Turn on. Nothing is asked yet.
    await panel.findByText(/CUI files are off/);
    expect(panel.queryByText(CUI_ASSET_NOTE)).toBeNull();
    await user.click(panel.getByRole('button', { name: 'Turn on' }));

    // The note, then the checklist, then the tick, then the button.
    const note = panel.getByText(CUI_ASSET_NOTE);
    const items = CUI_CHECKLIST.map((text) => panel.getByText(text));
    const tick = panel.getByRole('checkbox', { name: 'I understand' });
    const confirm = panel.getByRole('button', { name: 'Turn on CUI files' });
    const before = (a: Element, b: Element) =>
      Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(before(note, items[0] as Element)).toBe(true);
    expect(before(items[items.length - 1] as Element, tick)).toBe(true);
    expect(before(tick, confirm)).toBe(true);

    // Without the tick the button does nothing.
    expect(confirm).toBeDisabled();
    await user.click(confirm);
    expect(api.sent('PUT /api/ops/cui-files')).toHaveLength(0);

    await user.click(tick);
    await user.click(confirm);
    await waitFor(() => {
      expect(api.sent('PUT /api/ops/cui-files')).toHaveLength(1);
    });
    expect(api.sent('PUT /api/ops/cui-files')[0]?.body).toEqual({ on: true, understood: true });

    // On: the checklist stays, with Turn off and what it does to files already kept.
    panel = await panelOf();
    await panel.findByRole('button', { name: 'Turn off' });
    for (const text of CUI_CHECKLIST) expect(panel.getByText(text)).toBeVisible();
    expect(panel.getByText(/files already kept stay readable/i)).toBeVisible();
    expect(panel.queryByRole('checkbox')).toBeNull();

    await user.click(panel.getByRole('button', { name: 'Turn off' }));
    await waitFor(() => {
      expect(api.sent('PUT /api/ops/cui-files')).toHaveLength(2);
    });
    expect(api.sent('PUT /api/ops/cui-files')[1]?.body).toEqual({ on: false });
    await panel.findByText(/CUI files are off/);
  }, 20_000);

  it('cancelling the question leaves the setting off and sends nothing', async () => {
    const user = userEvent.setup();
    const api = fakeApi(ADMIN, {
      'GET /api/ops/cui-files': () => json(200, { available: true, on: false, changedAt: null }),
    });
    await renderSettings();
    const panel = await panelOf();
    await user.click(await panel.findByRole('button', { name: 'Turn on' }));
    await user.click(panel.getByRole('checkbox', { name: 'I understand' }));
    await user.click(panel.getByRole('button', { name: 'Cancel' }));
    await panel.findByText(/CUI files are off/);
    // Asking again starts with the tick cleared.
    await user.click(panel.getByRole('button', { name: 'Turn on' }));
    expect(panel.getByRole('checkbox', { name: 'I understand' })).not.toBeChecked();
    expect(api.sent('PUT /api/ops/cui-files')).toHaveLength(0);
  }, 20_000);

  it('an admin whose change is refused sees why and the setting stays as it was', async () => {
    const user = userEvent.setup();
    fakeApi(ADMIN, {
      'GET /api/ops/cui-files': () => json(200, { available: true, on: false, changedAt: null }),
      'PUT /api/ops/cui-files': () =>
        json(403, { error: { code: 'forbidden', message: 'no', requestId: 'r' } }),
    });
    await renderSettings();
    const panel = await panelOf();
    await user.click(await panel.findByRole('button', { name: 'Turn on' }));
    await user.click(panel.getByRole('checkbox', { name: 'I understand' }));
    await user.click(panel.getByRole('button', { name: 'Turn on CUI files' }));
    expect(await panel.findByText('Only admins can change this setting.')).toBeVisible();
    expect(panel.getByRole('button', { name: 'Turn on CUI files' })).toBeEnabled();
  }, 20_000);

  it('says it works only on an installed Rampart when it is not available', async () => {
    fakeApi(ADMIN, {
      'GET /api/ops/cui-files': () => json(200, { available: false, on: false, changedAt: null }),
    });
    await renderSettings();
    const panel = await panelOf();
    expect(await panel.findByText(/work only on an installed Rampart/)).toBeVisible();
    expect(panel.queryByRole('button', { name: 'Turn on' })).toBeNull();
  });

  it('says what to do when the setting cannot be loaded, and Retry loads it again', async () => {
    const user = userEvent.setup();
    let answer: Response = json(500, { error: { code: 'internal', message: 'x', requestId: 'r' } });
    const api = fakeApi(ADMIN, { 'GET /api/ops/cui-files': () => answer.clone() });
    await renderSettings();
    const panel = await panelOf();
    expect(await panel.findByText(/Couldn't load the CUI files setting/)).toBeVisible();
    answer = json(200, { available: true, on: true, changedAt: AT });
    await user.click(panel.getByRole('button', { name: 'Retry' }));
    await panel.findByRole('button', { name: 'Turn off' });
    expect(api.sent('GET /api/ops/cui-files')).toHaveLength(2);
  }, 20_000);

  it('a contributor sees no panel and nothing is asked', async () => {
    const api = fakeApi(CONTRIBUTOR, {});
    await renderSettings();
    expect(screen.queryByRole('region', { name: /CUI files/ })).toBeNull();
    expect(api.sent('GET /api/ops/cui-files')).toHaveLength(0);
  });

  it('the CUI files panel uses plain words', async () => {
    const user = userEvent.setup();
    const setting = { available: true, on: false, changedAt: null };
    fakeApi(ADMIN, {
      'GET /api/ops/cui-files': () => json(200, setting),
      'PUT /api/ops/cui-files': () => json(200, { available: true, on: true, changedAt: AT }),
    });
    await renderSettings();
    const panel = await panelOf();
    const words = () => {
      const region = screen.getByRole('region', { name: /CUI files/ });
      return bannedWordsIn(region.textContent);
    };
    await panel.findByText(/CUI files are off/);
    expect(words()).toEqual([]);
    await user.click(panel.getByRole('button', { name: 'Turn on' }));
    expect(words()).toEqual([]);
    await user.click(panel.getByRole('checkbox', { name: 'I understand' }));
    expect(words()).toEqual([]);
    await user.click(panel.getByRole('button', { name: 'Turn on CUI files' }));
    await panel.findByRole('button', { name: 'Turn off' });
    expect(words()).toEqual([]);
  }, 20_000);

  it('the CUI files panel uses plain words when unavailable or failed', async () => {
    fakeApi(ADMIN, {
      'GET /api/ops/cui-files': () => json(200, { available: false, on: false, changedAt: null }),
    });
    await renderSettings();
    const panel = await panelOf();
    await panel.findByText(/work only on an installed Rampart/);
    expect(bannedWordsIn(screen.getByRole('region', { name: /CUI files/ }).textContent)).toEqual(
      [],
    );
  });
});
