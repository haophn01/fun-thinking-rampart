import {
  AI_DEFAULT_MODEL,
  REFUSED_UPLOADS_URL,
  BLOCKED_FILES_URL,
  refusedUploadReviewedUrl,
} from '@rampart/api/contract';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthedApp } from '../../App';
import { clearMessages } from '../../look/messages';
import { UNDONE_TEXT } from '../../look/instant';

/*
 * Settings and the Virus check page (sprint responsive, slice U1): instant switches, placeholders
 * while data loads, list motion and messages. The api is faked at the network boundary. Lists use
 * React's real <ViewTransition>; only the browser's `startViewTransition` is stubbed, recording
 * which elements React tagged, so a test sees what a browser would be asked to animate.
 */

vi.setConfig({ testTimeout: 20_000 });

interface Call {
  method: string;
  path: string;
  body: unknown;
}
type Handler = (call: Call) => Response | Promise<Response>;

const json = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status });
const failure = (status: number, code: string, message = 'x') =>
  json(status, { error: { code, message, requestId: 'r' } });

/** A response the test answers by hand, whenever it likes. */
function later() {
  let resolve: (response: Response) => void = () => undefined;
  const promise = new Promise<Response>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const AT = '2026-12-11T10:00:00.000Z';
const ADMIN = { id: 'u-1', email: 'ada@example.com', displayName: 'Ada Admin', role: 'admin' };
const KIM = {
  id: 'u-2',
  email: 'kim@example.com',
  displayName: 'Kim',
  role: 'contributor',
  active: true,
  createdAt: AT,
  mfaEnrolled: false,
};
const ADA_ROW = { ...ADMIN, active: true, createdAt: AT, mfaEnrolled: false };
const VIRUS_URL = '/api/ops/virus-check';
const AI_URL = '/api/ops/ai';
const CUI_URL = '/api/ops/cui-files';

const aiOff = {
  available: true,
  on: false,
  quietHours: { startHour: 19, endHour: 6 },
  model: AI_DEFAULT_MODEL,
  changedAt: null,
  ollama: { state: 'not_checked' },
};
const aiOn = { ...aiOff, on: true, changedAt: AT };

function fakeApi(routes: Record<string, Handler>, user: unknown = ADMIN) {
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
                  ? () => json(200, { users: [ADA_ROW] })
                  : call.path === VIRUS_URL
                    ? () => json(200, { refuseUnavailable: false, changedAt: null })
                    : call.path === CUI_URL
                      ? () => json(200, { available: true, on: false, changedAt: null })
                      : call.path === AI_URL
                        ? () => json(200, aiOff)
                        : () => failure(404, 'not_found'));
      return Promise.resolve(handler(call));
    }),
  );
  return { sent: (key: string) => calls.filter((c) => `${c.method} ${c.path}` === key) };
}

async function renderAt(path: string) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <AuthedApp />
    </MemoryRouter>,
  );
  await screen.findByRole('navigation', { name: 'Primary' });
}
const section = (name: RegExp) => within(screen.getByRole('region', { name }));
const recent = () => screen.getByRole('region', { name: 'Recent' });

beforeEach(() => {
  clearMessages();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('switches move at once and undo on failure', () => {
  it('the refuse switch moves at once, then "Saved ✓" follows the answer', async () => {
    const user = userEvent.setup();
    const answer = later();
    const api = fakeApi({ [`PUT ${VIRUS_URL}`]: () => answer.promise });
    await renderAt('/settings');
    const panel = section(/Virus check/);
    const tick = await panel.findByRole('checkbox', { name: /Refuse files no antivirus/ });
    expect(tick).not.toBeChecked();

    await user.click(tick);
    // The PUT has not answered, and the tick is already on.
    expect(api.sent(`PUT ${VIRUS_URL}`)).toHaveLength(1);
    expect(tick).toBeChecked();
    expect(panel.queryByText('Saved ✓')).toBeNull();

    answer.resolve(json(200, { refuseUnavailable: true, changedAt: AT }));
    expect(await panel.findByText('Saved ✓')).toBeVisible();
    expect(tick).toBeChecked();
  });

  it('a failed PUT undoes the switch, with the words by it and in Recent', async () => {
    const user = userEvent.setup();
    fakeApi({
      [`PUT ${VIRUS_URL}`]: () => failure(409, 'conflict', 'Someone else changed it.'),
    });
    await renderAt('/settings');
    const panel = section(/Virus check/);
    const tick = await panel.findByRole('checkbox', { name: /Refuse files no antivirus/ });

    await user.click(tick);
    const words = await panel.findByText(new RegExp(UNDONE_TEXT));
    expect(words).toHaveTextContent('Someone else changed it.');
    expect(tick).not.toBeChecked();
    expect(panel.queryByText('Saved ✓')).toBeNull();
    // Said to Recent too, naming the place.
    expect(within(recent()).getByTestId('recent-newest')).toHaveTextContent(UNDONE_TEXT);
    expect(recent()).toHaveTextContent('Settings · Virus check');
  });
});

describe('AI drafts turn on at once and undo on refusal', () => {
  it('Turn on flips at once and "Saved ✓" follows', async () => {
    const user = userEvent.setup();
    const answer = later();
    fakeApi({ [`GET ${AI_URL}`]: () => json(200, aiOff), [`PUT ${AI_URL}`]: () => answer.promise });
    await renderAt('/settings');
    const panel = section(/AI drafts/);
    await user.click(await panel.findByRole('button', { name: 'Turn on' }));
    // Still waiting for the server: the button and the words already say on.
    expect(panel.getByRole('button', { name: 'Turn off' })).toBeVisible();
    expect(panel.getByText(/AI drafts are on/)).toBeVisible();
    answer.resolve(json(200, aiOn));
    expect(await panel.findByText('Saved ✓')).toBeVisible();
    expect(panel.getByRole('button', { name: 'Turn off' })).toBeVisible();
  });

  it('a 409 ai_model_missing undoes it and says why, by it and in Recent', async () => {
    const user = userEvent.setup();
    fakeApi({ [`PUT ${AI_URL}`]: () => failure(409, 'ai_model_missing') });
    await renderAt('/settings');
    const panel = section(/AI drafts/);
    await user.click(await panel.findByRole('button', { name: 'Turn on' }));
    const words = await panel.findByText(new RegExp(UNDONE_TEXT));
    expect(words).toHaveTextContent(/Ollama doesn't have the model/);
    expect(panel.getByRole('button', { name: 'Turn on' })).toBeVisible();
    expect(panel.getByText(/AI drafts are off/)).toBeVisible();
    expect(recent()).toHaveTextContent(/Ollama doesn't have the model/);
    expect(recent()).toHaveTextContent('Settings · AI drafts');
  });

  it('ai_setting_changed undoes it and reads the setting again', async () => {
    const user = userEvent.setup();
    let reads = 0;
    fakeApi({
      [`GET ${AI_URL}`]: () => {
        reads += 1;
        // Someone else turned it on meanwhile: the second read shows that.
        return json(200, reads === 1 ? aiOff : aiOn);
      },
      [`PUT ${AI_URL}`]: () => failure(409, 'ai_setting_changed'),
    });
    await renderAt('/settings');
    const panel = section(/AI drafts/);
    await user.click(await panel.findByRole('button', { name: 'Turn on' }));
    expect(await panel.findByText(/changed while Rampart was checking Ollama/)).toBeVisible();
    await waitFor(() => {
      expect(reads).toBe(2);
    });
    // The setting as it is now.
    expect(await panel.findByRole('button', { name: 'Turn off' })).toBeVisible();
    expect(panel.getByText(/AI drafts are on/)).toBeVisible();
  });
});

describe('CUI files still waits for the checklist', () => {
  it('turns on only after the checklist, the tick and the server', async () => {
    const user = userEvent.setup();
    const answer = later();
    const api = fakeApi({
      [`GET ${CUI_URL}`]: () => json(200, { available: true, on: false, changedAt: null }),
      [`PUT ${CUI_URL}`]: () => answer.promise,
    });
    await renderAt('/settings');
    const panel = section(/CUI files/);
    await user.click(await panel.findByRole('button', { name: 'Turn on' }));
    // The checklist comes first: nothing was sent, and the button waits for the tick.
    expect(api.sent(`PUT ${CUI_URL}`)).toHaveLength(0);
    expect(panel.getByRole('button', { name: 'Turn on CUI files' })).toBeDisabled();
    await user.click(panel.getByRole('checkbox', { name: 'I understand' }));
    await user.click(panel.getByRole('button', { name: 'Turn on CUI files' }));
    // Sent, and the panel still says off: it waits for the server.
    expect(api.sent(`PUT ${CUI_URL}`)[0]?.body).toEqual({ on: true, understood: true });
    expect(panel.queryByRole('button', { name: 'Turn off' })).toBeNull();
    expect(panel.getByRole('button', { name: 'Turn on CUI files' })).toBeDisabled();
    answer.resolve(json(200, { available: true, on: true, changedAt: AT }));
    expect(await panel.findByRole('button', { name: 'Turn off' })).toBeVisible();
    expect(panel.queryByText('Saved ✓')).toBeNull();
  });
});

describe('settings wait with placeholders', () => {
  it.each([
    ['Assessment', 'GET /api/assessment', /Loading the assessment settings/],
    ['Users', 'GET /api/users', /Loading users/],
    ['CUI files', `GET ${CUI_URL}`, /Loading…/],
    ['Virus check', `GET ${VIRUS_URL}`, /Loading…/],
    ['AI drafts', `GET ${AI_URL}`, /Loading…/],
    ['Audit log', 'GET /api/audit', /Loading the audit log/],
  ])('%s waits busy with its words, and draws outlines after 0.2 s', async (name, route, words) => {
    fakeApi({ [route]: () => new Promise<Response>(() => undefined) });
    await renderAt('/settings');
    const region = screen.getByRole('region', { name: new RegExp(name) });
    const busy = await waitFor(() => {
      const found = region.querySelector('[aria-busy="true"]');
      if (found === null) throw new Error('not busy yet');
      return found;
    });
    expect(within(busy as HTMLElement).getByRole('status')).toHaveTextContent(words);
    // Early on, no outline is drawn.
    expect(busy.querySelectorAll('[data-outline]')).toHaveLength(0);
    await waitFor(() => {
      expect(busy.querySelectorAll('[data-outline]').length).toBeGreaterThan(0);
    });
  });

  it('the Virus check page waits busy with its words, then draws outlines', async () => {
    const never = () => new Promise<Response>(() => undefined);
    fakeApi({ [`GET ${REFUSED_UPLOADS_URL}`]: never, [`GET ${BLOCKED_FILES_URL}`]: never });
    await renderAt('/settings/virus-check');
    const busy = await waitFor(() => {
      const found = document.querySelector('[aria-busy="true"]');
      if (found === null) throw new Error('not busy yet');
      return found;
    });
    expect(within(busy as HTMLElement).getByRole('status')).toHaveTextContent('Loading…');
    expect(busy.querySelectorAll('[data-outline]')).toHaveLength(0);
    await waitFor(() => {
      expect(busy.querySelectorAll('[data-outline]').length).toBeGreaterThan(0);
    });
  });
});

describe('settings lists', () => {
  interface Tag {
    text: string;
    tagName: string;
    className: string;
  }
  interface Capture {
    old: Tag[];
    new: Tag[];
  }
  let captures: Capture[] = [];
  const tagged = (): Tag[] =>
    [...document.body.querySelectorAll<HTMLElement>('*')]
      .filter((el) => el.style.getPropertyValue('view-transition-name') !== '')
      .map((el) => ({
        text: el.textContent,
        tagName: el.tagName.toLowerCase(),
        className: el.style.getPropertyValue('view-transition-class'),
      }));
  const only = (tags: Tag[], className: string) =>
    tags.filter((tag) => tag.className.split(/\s+/).includes(className));

  beforeEach(() => {
    captures = [];
    vi.stubGlobal('CSS', { escape: (value: string) => value });
    Object.assign(document, {
      fonts: { status: 'loaded', ready: Promise.resolve() },
      startViewTransition: ({ update }: { update: () => void }) => {
        const capture: Capture = { old: tagged(), new: [] };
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
    for (const key of ['fonts', 'startViewTransition'] as const)
      Reflect.deleteProperty(document, key);
    Reflect.deleteProperty(document.documentElement, 'getAnimations');
    Reflect.deleteProperty(Element.prototype, 'animate');
  });

  const settle = () =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

  it('a new user enters through MotionRow, and the first list animates nothing', async () => {
    const user = userEvent.setup();
    let users = [ADA_ROW];
    fakeApi({
      'GET /api/users': () => json(200, { users }),
      'POST /api/users': () => {
        users = [ADA_ROW, KIM];
        return json(201, { user: KIM });
      },
    });
    await renderAt('/settings');
    const panel = section(/Users/);
    await panel.findByRole('listitem', { name: 'Ada Admin' });
    await settle();
    // The first list arrives with a plain setState: nothing was captured.
    expect(captures).toEqual([]);

    await user.type(panel.getByLabelText('Email'), 'kim@example.com');
    await user.type(panel.getByLabelText('Display name'), 'Kim');
    await user.type(panel.getByLabelText('Temporary password'), 'a long password');
    await user.click(panel.getByRole('button', { name: 'Add user' }));
    await panel.findByRole('listitem', { name: 'Kim' });
    await settle();

    const entered = captures.flatMap((capture) => only(capture.new, 'rp-row-in'));
    expect(entered.map((tag) => tag.tagName)).toEqual(['li']);
    expect(entered[0]?.text).toContain('Kim');
    // The row that stayed has no name of its own.
    const rows = captures.flatMap((c) => [...c.old, ...c.new]).filter((t) => t.tagName === 'li');
    expect(rows.every((t) => !t.text.includes('Ada Admin'))).toBe(true);
  });

  const EVENT = (id: number, entityType = 'user') => ({
    id,
    at: AT,
    actor: { id: 'u-1', displayName: 'Ada Admin' },
    action: 'user.created',
    requestId: null,
    entityType,
    entityId: `e-${String(id)}`,
    before: null,
    after: null,
  });

  it('the entity filter re-keys one FilteredList, and Load more rows enter through MotionRow', async () => {
    const user = userEvent.setup();
    // Answers depend on the query, so read it from the url the fake received.
    vi.stubGlobal(
      'fetch',
      vi.fn((input: string) => {
        const path = input.split('?')[0] ?? '';
        const query = new URLSearchParams(input.split('?')[1] ?? '');
        if (path === '/api/audit') {
          if (query.get('entityType') === 'user')
            return Promise.resolve(json(200, { events: [EVENT(9)], nextBefore: null }));
          if (query.get('before') === '2')
            return Promise.resolve(json(200, { events: [EVENT(1)], nextBefore: null }));
          return Promise.resolve(json(200, { events: [EVENT(3), EVENT(2)], nextBefore: 2 }));
        }
        if (path === '/api/session')
          return Promise.resolve(
            json(200, { setupRequired: false, user: ADMIN, csrfToken: 'c', signInNotice: null }),
          );
        if (path === '/api/health') return Promise.resolve(json(200, { status: 'ok', db: 'ok' }));
        if (path === '/api/ops/wizard')
          return Promise.resolve(json(200, { required: false, steps: [], finishedAt: null }));
        if (path === '/api/users') return Promise.resolve(json(200, { users: [ADA_ROW] }));
        return Promise.resolve(failure(404, 'not_found'));
      }),
    );
    await renderAt('/settings');
    const panel = section(/Audit log/);
    await panel.findByRole('listitem', { name: /Audit event 3/ });
    await settle();
    expect(captures).toEqual([]);

    // Load more: the new row enters, the rows that stay are not named.
    await user.click(panel.getByRole('button', { name: 'Load more' }));
    await panel.findByRole('listitem', { name: /Audit event 1/ });
    await settle();
    const more = captures.flatMap((capture) => only(capture.new, 'rp-row-in'));
    expect(more.map((tag) => tag.tagName)).toEqual(['li']);
    expect(more[0]?.text).toContain('e-1');
    const before = captures.length;

    // The filter: the whole list swaps as one, no row enters on its own.
    await user.selectOptions(panel.getByLabelText('Entity type'), 'user');
    await waitFor(() => {
      expect(panel.queryByRole('listitem', { name: /Audit event 3/ })).toBeNull();
    });
    await settle();
    const swap = captures.slice(before);
    expect(swap.length).toBeGreaterThan(0);
    const swapIn = swap.flatMap((capture) => only(capture.new, 'rp-swap-in'));
    const swapOut = swap.flatMap((capture) => only(capture.old, 'rp-swap-out'));
    expect(swapIn.map((tag) => tag.tagName)).toEqual(['ul']);
    expect(swapOut.map((tag) => tag.tagName)).toEqual(['ul']);
    expect(swap.flatMap((capture) => only(capture.new, 'rp-row-in'))).toEqual([]);
    expect(panel.getByRole('listitem', { name: /Audit event 9/ })).toBeVisible();
  });
});

describe('reviewing says so in Recent', () => {
  it('a failed Mark reviewed shows by its row and in Recent, and the row stays unreviewed', async () => {
    const user = userEvent.setup();
    const upload = {
      id: '00000000-0000-4000-8000-000000000001',
      fileName: 'export.xlsx',
      sha256: 'a1'.repeat(32),
      size: 10,
      threat: 'Malware found',
      antivirus: 'Norton 360',
      place: 'evidence',
      itemId: 'ev-1',
      itemTitle: 'Boundary export',
      uploadedBy: { id: 'u-2', displayName: 'Kim' },
      uploadedAt: AT,
      reviewedAt: null,
      reviewedBy: null,
    };
    fakeApi({
      [`GET ${REFUSED_UPLOADS_URL}`]: () => json(200, { uploads: [upload] }),
      [`GET ${BLOCKED_FILES_URL}`]: () => json(200, { files: [] }),
      [`POST ${refusedUploadReviewedUrl(upload.id)}`]: () => failure(500, 'internal'),
    });
    await renderAt('/settings/virus-check');
    const row = within(await screen.findByRole('article', { name: 'export.xlsx' }));
    await user.click(row.getByRole('button', { name: 'Mark reviewed' }));
    expect(await row.findByText("Couldn't mark it reviewed. Try again.")).toBeVisible();
    // Still waiting for a review, and the button is back.
    expect(row.getByRole('button', { name: 'Mark reviewed' })).toBeEnabled();
    expect(row.queryByText(/Reviewed by/)).toBeNull();
    expect(recent()).toHaveTextContent("Couldn't mark it reviewed. Try again.");
    expect(recent()).toHaveTextContent('Virus check · export.xlsx');
  });
});
