import { loadCatalog } from '@rampart/catalog';
import {
  AI_DEFAULT_MODEL,
  AI_FALLBACK_MODEL,
  AI_SENT_NOTE,
  AI_SESSION_NOTE,
  bannedWordsIn,
} from '@rampart/api/contract';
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
const failure = (status: number, code: string) =>
  json(status, { error: { code, message: 'x', requestId: 'r' } });

const AT = '2026-12-11T10:00:00.000Z';
const ADMIN = { id: 'u-1', email: 'ada@example.com', displayName: 'Ada Admin', role: 'admin' };
const CONTRIBUTOR = {
  id: 'u-2',
  email: 'cy@example.com',
  displayName: 'Cy Contributor',
  role: 'contributor',
};
const SETTING_URL = '/api/ops/ai';
const REQUIREMENT_ID = loadCatalog().requirements[0]?.id ?? '';

const offSetting: Record<string, unknown> = {
  available: true,
  on: false,
  quietHours: { startHour: 19, endHour: 6 },
  model: AI_DEFAULT_MODEL,
  changedAt: null,
  ollama: { state: 'not_checked' },
};
const onSetting: Record<string, unknown> = {
  ...offSetting,
  on: true,
  changedAt: AT,
  ollama: {
    state: 'running',
    version: '0.13.5',
    model: { present: true, sizeBytes: 2_500_000_000 },
  },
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
                  : call.path === '/api/ops/virus-check'
                    ? () => json(200, { refuseUnavailable: false, changedAt: null })
                    : () => failure(404, 'not_found'));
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

const panelOf = async () => within(await screen.findByRole('region', { name: /AI drafts/ }));

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('who sees AI drafts in Settings', () => {
  it('an admin sees the section, after Virus check and before the audit log', async () => {
    fakeApi(ADMIN, { [`GET ${SETTING_URL}`]: () => json(200, offSetting) });
    await renderSettings();
    const panel = await panelOf();
    await panel.findByText(/AI drafts are off/);
    const names = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
    const at = (needle: string) => names.findIndex((n) => n.includes(needle));
    expect(at('Virus check')).toBe(at('CUI files') + 1);
    expect(at('AI drafts')).toBe(at('Virus check') + 1);
    expect(at('Audit log')).toBe(at('AI drafts') + 1);
  });

  it('a contributor does not see it and nothing is asked', async () => {
    const api = fakeApi(CONTRIBUTOR, {});
    await renderSettings();
    expect(screen.queryByRole('region', { name: /AI drafts/ })).toBeNull();
    expect(api.sent(`GET ${SETTING_URL}`)).toHaveLength(0);
  });

  it('a Rampart that was not installed shows only the plain text', async () => {
    fakeApi(ADMIN, {
      [`GET ${SETTING_URL}`]: () => json(200, { ...offSetting, available: false }),
    });
    await renderSettings();
    const panel = await panelOf();
    expect(await panel.findByText(/work only on an installed Rampart/)).toBeVisible();
    expect(panel.queryByRole('button')).toBeNull();
    expect(panel.queryByRole('combobox')).toBeNull();
  });

  it('a failed load shows a Retry alert, and Retry loads it again', async () => {
    const user = userEvent.setup();
    let answer: Response = failure(500, 'internal');
    const api = fakeApi(ADMIN, { [`GET ${SETTING_URL}`]: () => answer.clone() });
    await renderSettings();
    const panel = await panelOf();
    expect(await panel.findByRole('alert')).toHaveTextContent(
      /Couldn't load the AI drafts setting/,
    );
    answer = json(200, onSetting);
    await user.click(panel.getByRole('button', { name: 'Retry' }));
    await panel.findByRole('button', { name: 'Turn off' });
    expect(api.sent(`GET ${SETTING_URL}`)).toHaveLength(2);
  }, 20_000);
});

describe('turning AI drafts on and choosing the hours', () => {
  it('Turn on sends { on: true } and the panel then says on and shows the notes', async () => {
    const user = userEvent.setup();
    const api = fakeApi(ADMIN, {
      [`GET ${SETTING_URL}`]: () => json(200, offSetting),
      [`PUT ${SETTING_URL}`]: () => json(200, onSetting),
    });
    await renderSettings();
    const panel = await panelOf();
    expect(await panel.findByText(AI_SENT_NOTE)).toBeVisible();
    expect(panel.getByText(AI_SESSION_NOTE)).toBeVisible();
    await user.click(panel.getByRole('button', { name: 'Turn on' }));
    await panel.findByText(/AI drafts are on/);
    expect(api.sent(`PUT ${SETTING_URL}`)).toHaveLength(1);
    expect(api.sent(`PUT ${SETTING_URL}`)[0]?.body).toEqual({ on: true });
    expect(panel.getByText(/Ollama is running/)).toBeVisible();
    expect(panel.getByRole('button', { name: 'Turn off' })).toBeEnabled();
  }, 20_000);

  it.each([
    ['ai_ollama_not_running', /Ollama isn't running on this computer/],
    ['ai_model_missing', /Ollama doesn't have the model/],
    ['ai_unavailable', /work only on an installed Rampart/],
    [
      'ai_setting_changed',
      /The AI drafts setting changed while Rampart was checking Ollama\. Look at it again, then retry\./,
    ],
    ['forbidden', /Only admins can change this setting/],
  ])(
    'a refused Turn on (%s) says why in plain words',
    async (code, sentence) => {
      const user = userEvent.setup();
      fakeApi(ADMIN, {
        [`GET ${SETTING_URL}`]: () => json(200, offSetting),
        [`PUT ${SETTING_URL}`]: () => failure(409, code),
      });
      await renderSettings();
      const panel = await panelOf();
      await user.click(await panel.findByRole('button', { name: 'Turn on' }));
      const alert = await panel.findByText(sentence);
      expect(alert).toHaveTextContent(/Couldn't save, so your change was undone/);
      expect(bannedWordsIn(alert.textContent)).toEqual([]);
      // The switch is undone: the setting stays as it was.
      expect(panel.getByText(/AI drafts are off/)).toBeVisible();
      expect(panel.getByRole('button', { name: 'Turn on' })).toBeVisible();
      // Only the changed-by-someone-else error is not "Ollama isn't running".
      if (code === 'ai_setting_changed') expect(alert).not.toHaveTextContent(/isn't running/);
    },
    20_000,
  );

  it('after "changed while checking" the setting is read again', async () => {
    const user = userEvent.setup();
    let stored = offSetting;
    const api = fakeApi(ADMIN, {
      [`GET ${SETTING_URL}`]: () => json(200, stored),
      [`PUT ${SETTING_URL}`]: () => {
        stored = onSetting; // another admin turned it on
        return failure(409, 'ai_setting_changed');
      },
    });
    await renderSettings();
    const panel = await panelOf();
    await user.click(await panel.findByRole('button', { name: 'Turn on' }));
    await panel.findByRole('button', { name: 'Turn off' });
    expect(api.sent(`GET ${SETTING_URL}`)).toHaveLength(2);
    expect(panel.getByText(/changed while Rampart was checking/)).toBeVisible();
  }, 20_000);

  it('says in plain words when Ollama is not running, or the model is not there', async () => {
    fakeApi(ADMIN, {
      [`GET ${SETTING_URL}`]: () => json(200, { ...onSetting, ollama: { state: 'not_running' } }),
    });
    await renderSettings();
    const panel = await panelOf();
    expect(await panel.findByText(/Ollama isn't running on this computer/)).toBeVisible();
  });

  it('says so when the model is not there yet', async () => {
    fakeApi(ADMIN, {
      [`GET ${SETTING_URL}`]: () =>
        json(200, {
          ...onSetting,
          ollama: {
            state: 'running',
            version: '0.13.5',
            model: { present: false, sizeBytes: null },
          },
        }),
    });
    await renderSettings();
    const panel = await panelOf();
    expect(await panel.findByText(/Ollama doesn't have the model/)).toBeVisible();
  });

  it('says so when something other than Ollama answers', async () => {
    fakeApi(ADMIN, {
      [`GET ${SETTING_URL}`]: () => json(200, { ...onSetting, ollama: { state: 'unexpected' } }),
    });
    await renderSettings();
    const panel = await panelOf();
    expect(await panel.findByText(/Something other than Ollama answered/)).toBeVisible();
  });

  it('changing an hour sends quietHours, with the other hour as it was', async () => {
    const user = userEvent.setup();
    const api = fakeApi(ADMIN, {
      [`GET ${SETTING_URL}`]: () => json(200, onSetting),
      [`PUT ${SETTING_URL}`]: (call) =>
        json(200, { ...onSetting, quietHours: (call.body as { quietHours: unknown }).quietHours }),
    });
    await renderSettings();
    const panel = await panelOf();
    const start = await panel.findByRole('combobox', { name: 'Drafts start at' });
    const end = panel.getByRole('combobox', { name: 'Drafts stop at' });
    expect(start).toHaveValue('19');
    expect(end).toHaveValue('6');
    expect(within(start).getAllByRole('option')).toHaveLength(24);
    expect(within(start).getByRole('option', { name: '12 am' })).toHaveValue('0');
    expect(within(start).getByRole('option', { name: '12 pm' })).toHaveValue('12');

    await user.selectOptions(start, '22');
    await waitFor(() => {
      expect(api.sent(`PUT ${SETTING_URL}`)).toHaveLength(1);
    });
    expect(api.sent(`PUT ${SETTING_URL}`)[0]?.body).toEqual({
      quietHours: { startHour: 22, endHour: 6 },
    });
    await waitFor(() => {
      expect(panel.getByRole('combobox', { name: 'Drafts start at' })).toHaveValue('22');
    });

    await user.selectOptions(panel.getByRole('combobox', { name: 'Drafts stop at' }), '5');
    await waitFor(() => {
      expect(api.sent(`PUT ${SETTING_URL}`)).toHaveLength(2);
    });
    expect(api.sent(`PUT ${SETTING_URL}`)[1]?.body).toEqual({
      quietHours: { startHour: 22, endHour: 5 },
    });
  }, 20_000);

  it('an end hour equal to the start is not sent, and says why', async () => {
    const user = userEvent.setup();
    const api = fakeApi(ADMIN, { [`GET ${SETTING_URL}`]: () => json(200, onSetting) });
    await renderSettings();
    const panel = await panelOf();
    await user.selectOptions(await panel.findByRole('combobox', { name: 'Drafts stop at' }), '19');
    expect(await panel.findByText(/start and an end that differ/)).toBeVisible();
    expect(api.sent(`PUT ${SETTING_URL}`)).toHaveLength(0);
    expect(panel.getByRole('combobox', { name: 'Drafts stop at' })).toHaveValue('6');
  }, 20_000);

  it('a refused hour change keeps the old hours', async () => {
    const user = userEvent.setup();
    fakeApi(ADMIN, {
      [`GET ${SETTING_URL}`]: () => json(200, onSetting),
      [`PUT ${SETTING_URL}`]: () => failure(400, 'validation_failed'),
    });
    await renderSettings();
    const panel = await panelOf();
    await user.selectOptions(await panel.findByRole('combobox', { name: 'Drafts start at' }), '20');
    expect(await panel.findByText(/Couldn't change the setting/)).toBeVisible();
    expect(panel.getByRole('combobox', { name: 'Drafts start at' })).toHaveValue('19');
  }, 20_000);
});

describe('choosing the model', () => {
  const MODEL_LABEL = 'Model';

  it('offers the recommended and the fallback, with the stored one selected', async () => {
    fakeApi(ADMIN, { [`GET ${SETTING_URL}`]: () => json(200, onSetting) });
    await renderSettings();
    const panel = await panelOf();
    await userEvent.click(await panel.findByRole('button', { name: /Details for your IT helper/ }));
    const select = panel.getByRole('combobox', { name: MODEL_LABEL });
    expect(select).toHaveValue(AI_DEFAULT_MODEL);
    expect(
      within(select)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual([
      `${AI_DEFAULT_MODEL} (recommended)`,
      `${AI_FALLBACK_MODEL} (if the recommended one is too slow)`,
    ]);
  }, 20_000);

  it('shows a stored model that is neither as a third option, selected', async () => {
    fakeApi(ADMIN, {
      [`GET ${SETTING_URL}`]: () => json(200, { ...onSetting, model: 'llama3.2:3b' }),
    });
    await renderSettings();
    const panel = await panelOf();
    await userEvent.click(await panel.findByRole('button', { name: /Details for your IT helper/ }));
    const select = panel.getByRole('combobox', { name: MODEL_LABEL });
    expect(select).toHaveValue('llama3.2:3b');
    expect(within(select).getAllByRole('option')).toHaveLength(3);
  }, 20_000);

  it('choosing the fallback sends { model } and the panel then shows it', async () => {
    const user = userEvent.setup();
    const api = fakeApi(ADMIN, {
      [`GET ${SETTING_URL}`]: () => json(200, onSetting),
      [`PUT ${SETTING_URL}`]: (call) =>
        json(200, { ...onSetting, model: (call.body as { model: string }).model }),
    });
    await renderSettings();
    const panel = await panelOf();
    await user.click(await panel.findByRole('button', { name: /Details for your IT helper/ }));
    await user.selectOptions(panel.getByRole('combobox', { name: MODEL_LABEL }), AI_FALLBACK_MODEL);
    await waitFor(() => {
      expect(panel.getByRole('combobox', { name: MODEL_LABEL })).toHaveValue(AI_FALLBACK_MODEL);
    });
    expect(api.sent(`PUT ${SETTING_URL}`)).toHaveLength(1);
    expect(api.sent(`PUT ${SETTING_URL}`)[0]?.body).toEqual({ model: AI_FALLBACK_MODEL });
  }, 20_000);

  it.each([
    ['ai_model_missing', /Ollama doesn't have the model/],
    ['ai_ollama_not_running', /Ollama isn't running on this computer/],
    ['ai_setting_changed', /changed while Rampart was checking Ollama/],
  ])(
    'a refusal (%s) says why and the select returns to the stored model',
    async (code, sentence) => {
      const user = userEvent.setup();
      fakeApi(ADMIN, {
        [`GET ${SETTING_URL}`]: () => json(200, onSetting),
        [`PUT ${SETTING_URL}`]: () => failure(409, code),
      });
      await renderSettings();
      const panel = await panelOf();
      await user.click(await panel.findByRole('button', { name: /Details for your IT helper/ }));
      await user.selectOptions(
        panel.getByRole('combobox', { name: MODEL_LABEL }),
        AI_FALLBACK_MODEL,
      );
      const alert = await panel.findByText(sentence);
      expect(bannedWordsIn(alert.textContent)).toEqual([]);
      expect(panel.getByRole('combobox', { name: MODEL_LABEL })).toHaveValue(AI_DEFAULT_MODEL);
    },
    20_000,
  );

  it('is disabled while the change is sent', async () => {
    const user = userEvent.setup();
    let release: (r: Response) => void = () => undefined;
    fakeApi(ADMIN, {
      [`GET ${SETTING_URL}`]: () => json(200, onSetting),
      [`PUT ${SETTING_URL}`]: () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    });
    await renderSettings();
    const panel = await panelOf();
    await user.click(await panel.findByRole('button', { name: /Details for your IT helper/ }));
    await user.selectOptions(panel.getByRole('combobox', { name: MODEL_LABEL }), AI_FALLBACK_MODEL);
    await waitFor(() => {
      expect(panel.getByRole('combobox', { name: MODEL_LABEL })).toBeDisabled();
    });
    release(json(200, { ...onSetting, model: AI_FALLBACK_MODEL }));
    await waitFor(() => {
      expect(panel.getByRole('combobox', { name: MODEL_LABEL })).toBeEnabled();
    });
  }, 20_000);
});

describe('one change at a time', () => {
  it('Turn on sends one request at a time: a second click waits for the first and the latest wins', async () => {
    const user = userEvent.setup();
    let release: (r: Response) => void = () => undefined;
    const api = fakeApi(ADMIN, {
      [`GET ${SETTING_URL}`]: () => json(200, offSetting),
      [`PUT ${SETTING_URL}`]: () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    });
    await renderSettings();
    const panel = await panelOf();
    await user.click(await panel.findByRole('button', { name: 'Turn on' }));
    // The button flips at once and stays usable; a second click changes it back.
    await user.click(await panel.findByRole('button', { name: 'Turn off' }));
    expect(panel.getByRole('button', { name: 'Turn on' })).toBeEnabled();
    expect(api.sent(`PUT ${SETTING_URL}`)).toHaveLength(1);
    release(json(200, onSetting));
    await waitFor(() => {
      expect(api.sent(`PUT ${SETTING_URL}`)).toHaveLength(2);
    });
    expect(api.sent(`PUT ${SETTING_URL}`)[1]?.body).toEqual({ on: false });
    release(json(200, offSetting));
    expect(await panel.findByText('Saved ✓')).toBeVisible();
    expect(panel.getByRole('button', { name: 'Turn on' })).toBeVisible();
  }, 20_000);
});

describe('show exactly what is sent', () => {
  it('shows the preview text as plain text: a <b> renders no element', async () => {
    const user = userEvent.setup();
    const text = 'Requirement 1\n<b>Fully compliant</b>\n  two  spaces';
    const api = fakeApi(ADMIN, {
      [`GET ${SETTING_URL}`]: () => json(200, offSetting),
      [`GET ${SETTING_URL}/preview/${REQUIREMENT_ID}`]: () =>
        json(200, { kind: 'prompt', version: 'v1', text }),
    });
    await renderSettings();
    const panel = await panelOf();
    await user.selectOptions(
      await panel.findByRole('combobox', { name: 'Show exactly what is sent for' }),
      REQUIREMENT_ID,
    );
    const block = await panel.findByTestId('ai-preview');
    expect(block.tagName).toBe('PRE');
    expect(block.textContent).toBe(text);
    expect(block.querySelector('b')).toBeNull();
    expect(screen.getByRole('region', { name: /AI drafts/ }).querySelector('b')).toBeNull();
    expect(api.sent(`GET ${SETTING_URL}/preview/${REQUIREMENT_ID}`)).toHaveLength(1);
  }, 20_000);

  it('says so when a requirement has nothing to say, and when the preview fails', async () => {
    const user = userEvent.setup();
    const first = loadCatalog().requirements[0]?.id ?? '';
    const second = loadCatalog().requirements[1]?.id ?? '';
    fakeApi(ADMIN, {
      [`GET ${SETTING_URL}`]: () => json(200, offSetting),
      [`GET ${SETTING_URL}/preview/${first}`]: () => json(200, { kind: 'nothing-to-say' }),
      [`GET ${SETTING_URL}/preview/${second}`]: () => failure(500, 'internal'),
    });
    await renderSettings();
    const panel = await panelOf();
    const select = await panel.findByRole('combobox', { name: 'Show exactly what is sent for' });
    await user.selectOptions(select, first);
    expect(await panel.findByText(/Nothing would be sent/)).toBeVisible();
    expect(panel.queryByTestId('ai-preview')).toBeNull();
    await user.selectOptions(select, second);
    expect(await panel.findByText(/Couldn't load what would be sent/)).toBeVisible();
    expect(panel.queryByText(/Nothing would be sent/)).toBeNull();
  }, 20_000);

  it('clearing the choice hides the preview, and a late answer for an earlier choice is ignored', async () => {
    const user = userEvent.setup();
    const first = loadCatalog().requirements[0]?.id ?? '';
    const second = loadCatalog().requirements[1]?.id ?? '';
    let release: (r: Response) => void = () => undefined;
    const api = fakeApi(ADMIN, {
      [`GET ${SETTING_URL}`]: () => json(200, offSetting),
      [`GET ${SETTING_URL}/preview/${first}`]: () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
      [`GET ${SETTING_URL}/preview/${second}`]: () =>
        json(200, { kind: 'prompt', version: 'v1', text: 'second text' }),
    });
    await renderSettings();
    const panel = await panelOf();
    const select = await panel.findByRole('combobox', { name: 'Show exactly what is sent for' });
    await user.selectOptions(select, first);
    await user.selectOptions(select, second);
    expect((await panel.findByTestId('ai-preview')).textContent).toBe('second text');
    release(json(200, { kind: 'prompt', version: 'v1', text: 'first text' }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(panel.getByTestId('ai-preview').textContent).toBe('second text');
    await user.selectOptions(select, '');
    expect(panel.queryByTestId('ai-preview')).toBeNull();
    expect(panel.queryByRole('alert')).toBeNull();
    expect(api.sent(`GET ${SETTING_URL}/preview/`)).toHaveLength(0);
  }, 20_000);

  it('keeps the model, version, size and pull lines under the IT details', async () => {
    const user = userEvent.setup();
    fakeApi(ADMIN, { [`GET ${SETTING_URL}`]: () => json(200, onSetting) });
    await renderSettings();
    const panel = await panelOf();
    const toggle = await panel.findByRole('button', { name: /Details for your IT helper/ });
    await user.click(toggle);
    const details = document.getElementById(toggle.getAttribute('aria-controls') ?? '');
    expect(details?.textContent).toContain(AI_DEFAULT_MODEL);
    expect(details?.textContent).toContain('0.13.5');
    expect(details?.textContent).toContain('2.5 GB');
    expect(details?.textContent).toContain(`ollama pull ${AI_DEFAULT_MODEL}`);
    expect(details?.textContent).toContain(`ollama pull ${AI_FALLBACK_MODEL}`);
  }, 20_000);
});

describe('the AI drafts section is in plain words', () => {
  function plainText(): string {
    const region = screen.getByRole('region', { name: /AI drafts/ }).cloneNode(true) as HTMLElement;
    const toggle = [...region.querySelectorAll('button')].find((b) =>
      b.textContent.includes('Details for your IT helper'),
    );
    toggle?.parentElement?.remove();
    return region.textContent;
  }

  it('holds no banned word outside the IT details, in each state', async () => {
    const user = userEvent.setup();
    const setting: unknown = offSetting;
    fakeApi(ADMIN, {
      [`GET ${SETTING_URL}`]: () => json(200, setting),
      [`PUT ${SETTING_URL}`]: () => json(200, onSetting),
      [`GET ${SETTING_URL}/preview/${REQUIREMENT_ID}`]: () => json(200, { kind: 'nothing-to-say' }),
    });
    await renderSettings();
    const panel = await panelOf();
    await panel.findByText(/AI drafts are off/);
    expect(bannedWordsIn(plainText())).toEqual([]);
    await user.click(panel.getByRole('button', { name: 'Turn on' }));
    await panel.findByText(/AI drafts are on/);
    expect(bannedWordsIn(plainText())).toEqual([]);
    await user.selectOptions(
      panel.getByRole('combobox', { name: 'Show exactly what is sent for' }),
      REQUIREMENT_ID,
    );
    await panel.findByText(/Nothing would be sent/);
    expect(bannedWordsIn(plainText())).toEqual([]);
    // The technical lines are real, and sit only under the IT details.
    expect(plainText()).not.toContain('ollama pull');
    expect(plainText()).not.toContain(AI_DEFAULT_MODEL);
  }, 20_000);

  it.each([
    ['not_running', { state: 'not_running' }],
    ['unexpected', { state: 'unexpected' }],
    [
      'model missing',
      { state: 'running', version: '0.13.5', model: { present: false, sizeBytes: null } },
    ],
  ])('holds no banned word when Ollama is %s', async (_name, ollama) => {
    fakeApi(ADMIN, { [`GET ${SETTING_URL}`]: () => json(200, { ...onSetting, ollama }) });
    await renderSettings();
    const panel = await panelOf();
    await panel.findByText(/AI drafts are on/);
    expect(bannedWordsIn(plainText())).toEqual([]);
  });

  it('holds no banned word when not installed', async () => {
    fakeApi(ADMIN, {
      [`GET ${SETTING_URL}`]: () => json(200, { ...offSetting, available: false }),
    });
    await renderSettings();
    const panel = await panelOf();
    await panel.findByText(/work only on an installed Rampart/);
    expect(bannedWordsIn(plainText())).toEqual([]);
  });
});
