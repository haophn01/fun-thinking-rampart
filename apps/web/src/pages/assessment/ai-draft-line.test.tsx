import { AI_CHECK_KEYS, type AiDraft } from '@rampart/api/contract';
import { loadCatalog } from '@rampart/catalog';
import { evaluateAssessment } from '@rampart/rules';
import { configure, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthedApp } from '../../App';

configure({ asyncUtilTimeout: 5000 });
vi.setConfig({ testTimeout: 15_000 });

const catalog = loadCatalog();
const REQUIREMENT = catalog.requirements[0];
if (REQUIREMENT === undefined) throw new Error('no requirement');
const ID = REQUIREMENT.id;
const ADMIN = { id: 'u-1', email: 'ada@example.com', displayName: 'Ada Admin', role: 'admin' };
const AT = '2026-12-12T10:00:00.000Z';
const MODEL = 'qwen3:4b-instruct';
const LIST = `/api/ssp/ai-drafts?requirement=${encodeURIComponent(ID)}`;
const POST = `/api/ssp/ai-drafts/requirements/${encodeURIComponent(ID)}`;

function json(status: number, body?: unknown) {
  return new Response(body === undefined ? null : JSON.stringify(body), { status });
}
const apiError = (status: number, code: string) =>
  json(status, { error: { code, message: code, requestId: 'r' } });

const SETTING = {
  available: true,
  on: true,
  quietHours: { startHour: 19, endHour: 6 },
  model: MODEL,
  changedAt: AT,
  ollama: { state: 'not_checked' },
};

function aDraft(over: Partial<AiDraft> & Pick<AiDraft, 'state'>): AiDraft {
  const drafted = over.state === 'drafted';
  return {
    id: '00000000-0000-4000-8000-000000000001',
    requirementId: ID,
    runNow: false,
    text: drafted ? 'The shop locks the door.' : null,
    model: drafted ? MODEL : null,
    promptVersion: drafted ? 'ssp-draft-2' : null,
    checks: drafted ? AI_CHECK_KEYS.map((key) => ({ key, ok: true, detail: '' })) : null,
    failure: null,
    queuedAt: AT,
    finishedAt: drafted ? AT : null,
    ...over,
  };
}

const view = () => {
  const evaluation = evaluateAssessment(catalog, {
    objectiveResults: [],
    implementationLevels: {},
  });
  return {
    assessment: {
      id: 'a-1',
      type: 'self',
      conditionalStatusDate: null,
      catalogVersion: catalog.version,
      updatedAt: AT,
    },
    objectiveResults: [],
    requirementStates: [],
    evaluation,
    closeout: null,
  };
};

interface Sent {
  method: string;
  path: string;
}
type Answer = () => Response | Promise<Response>;

function fakeApi(routes: Record<string, Answer>) {
  const sent: Sent[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string, init: RequestInit = {}) => {
      const method = init.method ?? 'GET';
      sent.push({ method, path: input });
      const route = routes[`${method} ${input}`];
      if (route !== undefined) return Promise.resolve(route());
      if (input === '/api/session')
        return Promise.resolve(json(200, { setupRequired: false, user: ADMIN, csrfToken: 'tok' }));
      if (input === '/api/assessment') return Promise.resolve(json(200, view()));
      if (input === '/api/users') return Promise.resolve(json(200, { users: [] }));
      if (input === '/api/health') return Promise.resolve(json(200, { status: 'ok', db: 'ok' }));
      if (input === '/api/ops/wizard')
        return Promise.resolve(json(200, { required: false, steps: [], finishedAt: null }));
      return Promise.resolve(apiError(404, 'not_found'));
    }),
  );
  return { sent: (key: string) => sent.filter((s) => `${s.method} ${s.path}` === key) };
}

async function openDetail() {
  render(
    <MemoryRouter initialEntries={[`/assessment?family=${REQUIREMENT?.family ?? ''}&req=${ID}`]}>
      <AuthedApp />
    </MemoryRouter>,
  );
  return within(await screen.findByRole('region', { name: 'Requirement detail' }));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the AI draft line on a requirement', () => {
  it('says AI draft waiting for a drafted row, and links to the tab', async () => {
    const api = fakeApi({
      'GET /api/ops/ai': () => json(200, SETTING),
      [`GET ${LIST}`]: () => json(200, { drafts: [aDraft({ state: 'drafted' })] }),
    });
    const detail = await openDetail();
    const link = await detail.findByRole('link', { name: 'AI draft waiting' });
    expect(link).toHaveAttribute('href', '/ssp?tab=ai-drafts');
    expect(detail.queryByRole('button', { name: 'Draft this one' })).toBeNull();
    expect(api.sent(`GET ${LIST}`)).toHaveLength(1);
  });

  it('offers Draft this one while on with none open, and posts it', async () => {
    const user = userEvent.setup();
    let drafts: AiDraft[] = [];
    const api = fakeApi({
      'GET /api/ops/ai': () => json(200, SETTING),
      [`GET ${LIST}`]: () => json(200, { drafts }),
      [`POST ${POST}`]: () => {
        drafts = [aDraft({ state: 'queued', runNow: true })];
        return json(200, { draft: drafts[0] });
      },
    });
    const detail = await openDetail();
    await user.click(await detail.findByRole('button', { name: 'Draft this one' }));
    expect(api.sent(`POST ${POST}`)).toHaveLength(1);
    // Now a draft is on its way: no second button, and nothing says it is waiting for review.
    expect(await detail.findByText(/A draft is on its way/)).toBeInTheDocument();
    expect(detail.queryByRole('button', { name: 'Draft this one' })).toBeNull();
    expect(detail.queryByRole('link', { name: 'AI draft waiting' })).toBeNull();
  });

  it.each(['queued', 'running'] as const)('shows no button while a draft is %s', async (state) => {
    fakeApi({
      'GET /api/ops/ai': () => json(200, SETTING),
      [`GET ${LIST}`]: () => json(200, { drafts: [aDraft({ state })] }),
    });
    const detail = await openDetail();
    expect(await detail.findByText(/A draft is on its way/)).toBeInTheDocument();
    expect(detail.queryByRole('button', { name: 'Draft this one' })).toBeNull();
  });

  it('lets a failed draft be tried again, and says why it failed in plain words', async () => {
    fakeApi({
      'GET /api/ops/ai': () => json(200, SETTING),
      [`GET ${LIST}`]: () =>
        json(200, {
          drafts: [
            aDraft({
              state: 'failed',
              failure: `The model ${MODEL} isn't in Ollama on this computer; pull it first`,
            }),
          ],
        }),
    });
    const detail = await openDetail();
    expect(await detail.findByRole('button', { name: 'Draft this one' })).toBeEnabled();
    expect(detail.getByText(/The last draft didn't work/)).toBeInTheDocument();
    expect(detail.getByText(/The model isn't in Ollama on this computer yet/)).toBeInTheDocument();
    expect(document.body.textContent).not.toContain(MODEL);
  });

  it('sends one request while one is on its way', async () => {
    const user = userEvent.setup();
    let answer: (r: Response) => void = () => undefined;
    const api = fakeApi({
      'GET /api/ops/ai': () => json(200, SETTING),
      [`GET ${LIST}`]: () => json(200, { drafts: [] }),
      [`POST ${POST}`]: () => new Promise<Response>((resolve) => (answer = resolve)),
    });
    const detail = await openDetail();
    const button = await detail.findByRole('button', { name: 'Draft this one' });
    await user.click(button);
    await waitFor(() => {
      expect(button).toBeDisabled();
    });
    await user.click(button);
    answer(json(200, { draft: aDraft({ state: 'queued', runNow: true }) }));
    await detail.findByText(/A draft is on its way/);
    expect(api.sent(`POST ${POST}`)).toHaveLength(1);
  });

  it.each([
    ['ai_nothing_to_say', /nothing to draft from yet/i],
    ['ai_off', /AI drafts are off/],
    ['internal', /Couldn't start the draft/],
  ])('answers %s in words, and keeps the button', async (code, words) => {
    const user = userEvent.setup();
    fakeApi({
      'GET /api/ops/ai': () => json(200, SETTING),
      [`GET ${LIST}`]: () => json(200, { drafts: [] }),
      [`POST ${POST}`]: () => apiError(code === 'internal' ? 500 : 409, code),
    });
    const detail = await openDetail();
    await user.click(await detail.findByRole('button', { name: 'Draft this one' }));
    expect(await detail.findByText(words)).toBeInTheDocument();
    expect(detail.getByRole('button', { name: 'Draft this one' })).toBeEnabled();
  });

  it('reads the list again when a draft is already waiting', async () => {
    const user = userEvent.setup();
    let drafts: AiDraft[] = [];
    const api = fakeApi({
      'GET /api/ops/ai': () => json(200, SETTING),
      [`GET ${LIST}`]: () => json(200, { drafts }),
      [`POST ${POST}`]: () => {
        drafts = [aDraft({ state: 'drafted' })];
        return apiError(409, 'ai_draft_waiting');
      },
    });
    const detail = await openDetail();
    await user.click(await detail.findByRole('button', { name: 'Draft this one' }));
    expect(await detail.findByRole('link', { name: 'AI draft waiting' })).toBeInTheDocument();
    expect(api.sent(`GET ${LIST}`)).toHaveLength(2);
  });

  it.each([
    ['AI is off', () => json(200, { ...SETTING, on: false })],
    ['the answer fails', () => apiError(500, 'internal')],
    ['there is no answer', () => apiError(404, 'not_found')],
  ])('shows nothing when %s', async (_name, answer) => {
    const api = fakeApi({
      'GET /api/ops/ai': answer,
      [`GET ${LIST}`]: () => json(200, { drafts: [aDraft({ state: 'drafted' })] }),
    });
    const detail = await openDetail();
    await detail.findByRole('heading', { name: ID });
    await waitFor(() => {
      expect(api.sent('GET /api/ops/ai')).toHaveLength(1);
    });
    expect(detail.queryByRole('button', { name: 'Draft this one' })).toBeNull();
    expect(detail.queryByRole('link', { name: 'AI draft waiting' })).toBeNull();
    expect(
      detail.queryByText(/AI draft|A draft is on its way|last draft|Draft this one/i),
    ).toBeNull();
    // With AI off, the drafts are not even asked for.
    expect(api.sent(`GET ${LIST}`)).toHaveLength(0);
  });

  it('shows nothing when the drafts cannot be read', async () => {
    fakeApi({
      'GET /api/ops/ai': () => json(200, SETTING),
      [`GET ${LIST}`]: () => apiError(500, 'internal'),
    });
    const detail = await openDetail();
    await detail.findByRole('heading', { name: ID });
    await waitFor(() => {
      expect(screen.queryByText('Loading…')).toBeNull();
    });
    expect(detail.queryByRole('button', { name: 'Draft this one' })).toBeNull();
  });
});
