import { loadCatalog, type Requirement } from '@rampart/catalog';
import {
  evaluateAssessment,
  type AssessmentInput,
  type ImplementationLevel,
  type ObjectiveStatus,
} from '@rampart/rules';
import {
  act,
  configure,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthedApp } from '../../App';
import { UNDONE_TEXT } from '../../look/instant';
import { clearMessages, useRecentMessages, type Message } from '../../look/messages';
import { SAVED_TEXT } from '../../look/SaveMark';

/*
 * Sprint responsive, I1: an objective's status and a requirement's level save the moment they
 * change. The score moves at once, "Saved ✓" follows by the control, and a failure puts the
 * change back in plain words, by the control and in Recent.
 */

configure({ asyncUtilTimeout: 5000 });
vi.setConfig({ testTimeout: 15_000 });

const catalog = loadCatalog();
const ADMIN = { id: 'u-1', email: 'ada@example.com', displayName: 'Ada Admin', role: 'admin' };
const AT = '2026-11-23T10:00:00.000Z';

/** Writes not answered yet: each test's leftovers are answered after it. */
const undelivered = new Set<Write>();

function json(status: number, body?: unknown) {
  return new Response(body === undefined ? null : JSON.stringify(body), { status });
}
const failure = (status: number, code: string, message: string) =>
  json(status, { error: { code, message, requestId: 'req-1' } });

const target = catalog.requirements.find((r) => r.id === 'AC.L2-3.1.1') as Requirement;
const mfa = catalog.requirements.find((r) => r.id === 'IA.L2-3.5.3') as Requirement;
const [first, second] = target.objectives;
if (!first || !second) throw new Error('catalog');

interface Write {
  method: string;
  path: string;
  body: Record<string, unknown>;
  /**
   * Sends the held answer: the server's, or `override`: a failed answer, or an Error for a
   * request that never reached the api. Either failure also undoes the write on the server.
   */
  deliver(override?: Response | Error): Promise<void>;
}

interface Server {
  statuses: Map<string, ObjectiveStatus>;
  notes: Map<string, string | null>;
  levels: Map<string, ImplementationLevel | null>;
}

function scoreOf(server: Server) {
  const evaluation = evaluateAssessment(catalog, inputOf(server));
  return evaluation.score.kind === 'scored' ? String(evaluation.score.score) : '—';
}

function inputOf(server: Server): AssessmentInput {
  return {
    objectiveResults: [...server.statuses].map(([objectiveId, status]) => ({
      objectiveId,
      status,
    })),
    implementationLevels: Object.fromEntries(
      [...server.levels].filter(([, level]) => level !== null),
    ) as Record<string, ImplementationLevel>,
  };
}

/** Everything Met unless `change` says otherwise. */
function server(change: (s: Server) => void = () => undefined): Server {
  const s: Server = { statuses: new Map(), notes: new Map(), levels: new Map() };
  for (const r of catalog.requirements) for (const o of r.objectives) s.statuses.set(o.id, 'met');
  change(s);
  return s;
}

/**
 * A fake api over `s`. A write is applied the moment it arrives (as the server would, in
 * order), and its answer is computed then, but held until the test delivers it, so answers can
 * arrive late or out of order. `load` answers the view's GET instead.
 */
function fakeApi(s: Server, options: { load?: () => Promise<Response> } = {}) {
  const writes: Write[] = [];
  const requirementState = (id: string) => ({
    requirementId: id,
    implementationLevel: s.levels.get(id) ?? null,
    implementationStatement: null,
    owner: null,
    updatedAt: AT,
  });
  const view = () => ({
    assessment: {
      id: 'a-1',
      type: 'self',
      conditionalStatusDate: null,
      catalogVersion: 'v',
      updatedAt: AT,
    },
    objectiveResults: [...s.statuses].map(([objectiveId, status]) => ({
      objectiveId,
      status,
      note: s.notes.get(objectiveId) ?? null,
      updatedAt: AT,
      updatedBy: { id: 'u-1', displayName: 'Ada Admin' },
    })),
    requirementStates: [...s.levels.keys()].map(requirementState),
    evaluation: evaluateAssessment(catalog, inputOf(s)),
    closeout: null,
  });

  function write(method: string, path: string, body: Record<string, unknown>): Promise<Response> {
    let answer: Response;
    let undo: () => void;
    const objective = /^\/api\/assessment\/objectives\/(.+)$/.exec(path);
    const requirement = /^\/api\/assessment\/requirements\/(.+)$/.exec(path);
    if (method === 'PUT' && objective) {
      const id = decodeURIComponent(objective[1] ?? '');
      const before = { status: s.statuses.get(id), note: s.notes.get(id) ?? null };
      s.statuses.set(id, body.status as ObjectiveStatus);
      s.notes.set(id, (body.note as string | null) ?? null);
      undo = () => {
        if (before.status) s.statuses.set(id, before.status);
        s.notes.set(id, before.note);
      };
      answer = json(200, {
        objectiveResult: {
          objectiveId: id,
          status: body.status,
          note: body.note ?? null,
          updatedAt: AT,
          updatedBy: { id: 'u-1', displayName: 'Ada Admin' },
        },
        evaluation: evaluateAssessment(catalog, inputOf(s)),
      });
    } else if (method === 'PATCH' && requirement) {
      const id = decodeURIComponent(requirement[1] ?? '');
      const before = s.levels.get(id);
      const had = s.levels.has(id);
      if ('implementationLevel' in body) {
        s.levels.set(id, body.implementationLevel as ImplementationLevel | null);
      } else if (!had) {
        s.levels.set(id, null);
      }
      undo = () => {
        if (had) s.levels.set(id, before ?? null);
        else s.levels.delete(id);
      };
      answer = json(200, {
        requirementState: { ...requirementState(id), ...body },
        evaluation: evaluateAssessment(catalog, inputOf(s)),
      });
    } else {
      return Promise.resolve(failure(404, 'not_found', 'x'));
    }
    let release: (r: Response) => void = () => undefined;
    let drop: (e: Error) => void = () => undefined;
    const held = new Promise<Response>((resolve, reject) => {
      release = resolve;
      drop = reject;
    });
    const entry: Write = {
      method,
      path,
      body,
      async deliver(override) {
        if (!undelivered.delete(entry)) return;
        if (override) undo();
        await act(async () => {
          if (override instanceof Error) drop(override);
          else release(override ?? answer);
          await new Promise((done) => setTimeout(done, 0));
        });
      },
    };
    writes.push(entry);
    undelivered.add(entry);
    return held;
  }

  vi.stubGlobal(
    'fetch',
    vi.fn((path: string, init: RequestInit = {}) => {
      const method = init.method ?? 'GET';
      if (path === '/api/session')
        return Promise.resolve(json(200, { setupRequired: false, user: ADMIN, csrfToken: 'tok' }));
      if (path === '/api/health') return Promise.resolve(json(200, { status: 'ok', db: 'ok' }));
      if (path === '/api/ops/wizard')
        return Promise.resolve(json(200, { required: false, steps: [], finishedAt: null }));
      if (path === '/api/users') return Promise.resolve(json(200, { users: [] }));
      if (path === '/api/assessment' && method === 'GET') {
        return options.load ? options.load() : Promise.resolve(json(200, view()));
      }
      if (method === 'GET') return Promise.resolve(failure(404, 'not_found', 'x'));
      const body =
        typeof init.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
      return write(method, path, body);
    }),
  );
  return { writes, view };
}

function mount(requirement: Requirement) {
  return render(
    <MemoryRouter
      initialEntries={[`/assessment?family=${requirement.family}&req=${requirement.id}`]}
    >
      <AuthedApp />
    </MemoryRouter>,
  );
}
async function ready(requirement: Requirement) {
  await screen.findByRole('heading', { level: 2, name: requirement.id });
  await waitFor(() => {
    expect(score()).not.toHaveTextContent('—');
  });
}
const row = (id: string) => screen.getByRole('listitem', { name: id });
const status = (id: string) => screen.getByRole('radiogroup', { name: `Status for ${id}` });
const radio = (id: string, name: string) => within(status(id)).getByRole('radio', { name });
const score = () => screen.getByTestId('score-value');
const requirementLink = (id: string) =>
  within(screen.getByRole('navigation', { name: 'Requirements' })).getByRole('link', {
    name: new RegExp(`^${id.replaceAll('.', '\\.')}(?!\\d)`),
  });
const level = () => screen.getByRole('combobox', { name: 'Implementation level' });
/** The level control with its SaveMark. */
const levelBox = () => level().closest('[data-instant]') as HTMLElement;

function recent(): readonly Message[] {
  const { result, unmount } = renderHook(() => useRecentMessages());
  const list = result.current;
  unmount();
  return list;
}

afterEach(async () => {
  vi.useRealTimers();
  for (const write of [...undelivered]) await write.deliver();
  vi.unstubAllGlobals();
  clearMessages();
});

describe('instant status', () => {
  it('the score moves at once', async () => {
    const s = server((x) => x.statuses.set(first.id, 'not_met'));
    const before = scoreOf(s);
    const after = scoreOf(server());
    expect(before).not.toBe(after);
    const api = fakeApi(s);
    mount(target);
    await ready(target);
    expect(score()).toHaveTextContent(before);

    await userEvent.click(radio(first.id, 'Met'));

    // Before the PUT answers: the tick and the score are already the new ones, with no mark yet.
    expect(api.writes).toHaveLength(1);
    expect(api.writes[0]?.body).toEqual({ status: 'met', note: null });
    expect(radio(first.id, 'Met')).toBeChecked();
    expect(score()).toHaveTextContent(after);
    expect(within(row(first.id)).queryByText(SAVED_TEXT)).not.toBeInTheDocument();
    // The control stays on, so the next change can be made at once.
    expect(status(first.id)).toBeEnabled();

    await api.writes[0]?.deliver();
    expect(await within(row(first.id)).findByText(SAVED_TEXT)).toBeInTheDocument();
    expect(within(row(second.id)).queryByText(SAVED_TEXT)).not.toBeInTheDocument();
    expect(score()).toHaveTextContent(after);
    expect(radio(first.id, 'Met')).toBeChecked();
  });

  it('a failed save undoes the tick in plain words', async () => {
    const s = server();
    const before = scoreOf(s);
    const api = fakeApi(s);
    mount(target);
    await ready(target);

    await userEvent.click(radio(first.id, 'Not Met'));
    expect(score()).not.toHaveTextContent(before);

    await api.writes[0]?.deliver(failure(500, 'internal_error', 'Could not save.'));
    const words = `${UNDONE_TEXT} Could not save.`;
    expect(await within(row(first.id)).findByText(words)).toBeInTheDocument();
    expect(radio(first.id, 'Met')).toBeChecked();
    expect(score()).toHaveTextContent(before);
    expect(within(row(second.id)).queryByText(words)).not.toBeInTheDocument();
    expect(recent()[0]).toMatchObject({
      tone: 'problem',
      text: words,
      where: `Assessment · ${first.id}`,
    });
    // The page-wide alert is gone: the words sit by the objective only.
    expect(screen.queryByText('That change was not saved')).not.toBeInTheDocument();
  });

  it('a locked session undoes the change', async () => {
    const s = server();
    const before = scoreOf(s);
    const api = fakeApi(s);
    mount(target);
    await ready(target);

    await userEvent.click(radio(first.id, 'N/A'));
    await api.writes[0]?.deliver(
      failure(423, 'session_locked', 'Your session is locked. Enter your password to unlock it.'),
    );
    // The lock screen covers the page, which stays as it was under it: the tick is undone, in
    // plain words, for when the session is unlocked.
    expect(await screen.findByRole('heading', { name: 'Session locked' })).toBeInTheDocument();
    const words = `${UNDONE_TEXT} Your session is locked. Enter your password to unlock it.`;
    const held = screen.getByRole('listitem', { name: first.id, hidden: true });
    expect(within(held).getByText(words)).toBeInTheDocument();
    expect(within(held).getByRole('radio', { name: 'Met', hidden: true })).toBeChecked();
    expect(screen.getByTestId('score-value')).toHaveTextContent(before);
    expect(recent()[0]).toMatchObject({
      tone: 'problem',
      text: words,
      where: `Assessment · ${first.id}`,
    });
  });

  it('a network error undoes the change with the plain words alone', async () => {
    const s = server();
    const api = fakeApi(s);
    mount(target);
    await ready(target);

    await userEvent.click(radio(first.id, 'Not Met'));
    await api.writes[0]?.deliver(new TypeError('Failed to fetch'));
    expect(await within(row(first.id)).findByText(UNDONE_TEXT)).toBeInTheDocument();
    expect(radio(first.id, 'Met')).toBeChecked();
    expect(recent()[0]).toMatchObject({ tone: 'problem', text: UNDONE_TEXT });
  });

  it('quick changes', async () => {
    const s = server();
    const api = fakeApi(s);
    mount(target);
    await ready(target);

    await userEvent.click(radio(first.id, 'Not Met'));
    await userEvent.click(radio(first.id, 'N/A'));
    await userEvent.click(radio(first.id, 'Not Assessed'));
    // One request at a time for this objective; the last value is the one shown.
    expect(api.writes.map((w) => w.body.status)).toEqual(['not_met']);
    expect(radio(first.id, 'Not Assessed')).toBeChecked();

    // Another objective has its own line: its click goes at once.
    await userEvent.click(radio(second.id, 'Not Met'));
    expect(api.writes.map((w) => [w.path, w.body.status])).toEqual([
      [`/api/assessment/objectives/${encodeURIComponent(first.id)}`, 'not_met'],
      [`/api/assessment/objectives/${encodeURIComponent(second.id)}`, 'not_met'],
    ]);

    await api.writes[0]?.deliver();
    // The waiting change (the last one) goes after the first answer; N/A is never sent.
    await waitFor(() => {
      expect(api.writes).toHaveLength(3);
    });
    expect(api.writes[2]).toMatchObject({
      path: `/api/assessment/objectives/${encodeURIComponent(first.id)}`,
      body: { status: 'not_assessed' },
    });
    expect(radio(first.id, 'Not Assessed')).toBeChecked();
    expect(within(row(first.id)).queryByText(SAVED_TEXT)).not.toBeInTheDocument();

    await api.writes[2]?.deliver();
    await api.writes[1]?.deliver();
    expect(await within(row(first.id)).findByText(SAVED_TEXT)).toBeInTheDocument();
    expect(await within(row(second.id)).findByText(SAVED_TEXT)).toBeInTheDocument();
    expect(radio(first.id, 'Not Assessed')).toBeChecked();
    expect(radio(second.id, 'Not Met')).toBeChecked();
    expect(score()).toHaveTextContent(scoreOf(s));
  });

  it('another requirement opens at once while a save is out, and the score keeps the tick', async () => {
    const s = server();
    const before = scoreOf(s);
    const api = fakeApi(s);
    mount(target);
    await ready(target);

    await userEvent.click(radio(first.id, 'Not Met'));
    const moved = scoreOf(s);
    expect(moved).not.toBe(before);
    const other = catalog.requirements.find((r) => r.id === 'AC.L2-3.1.2') as Requirement;
    await userEvent.click(requirementLink(other.id));
    // The save holds nothing: the other requirement opens before the server answers, and the
    // score still counts the tick whose row has left.
    expect(await screen.findByRole('heading', { level: 2, name: other.id })).toBeInTheDocument();
    expect(api.writes).toHaveLength(1);
    expect(score()).toHaveTextContent(moved);
    await api.writes[0]?.deliver();
    expect(score()).toHaveTextContent(moved);

    // Back on the first requirement, the tick is the stored status.
    await userEvent.click(requirementLink(target.id));
    expect(await screen.findByRole('heading', { level: 2, name: target.id })).toBeInTheDocument();
    expect(radio(first.id, 'Not Met')).toBeChecked();
    expect(score()).toHaveTextContent(moved);
  });

  it('a change still waiting when its requirement is left is sent, and the score keeps it', async () => {
    const s = server();
    const api = fakeApi(s);
    mount(target);
    await ready(target);

    await userEvent.click(radio(first.id, 'Not Met'));
    await userEvent.click(radio(first.id, 'N/A'));
    const other = catalog.requirements.find((r) => r.id === 'AC.L2-3.1.2') as Requirement;
    await userEvent.click(requirementLink(other.id));
    expect(await screen.findByRole('heading', { level: 2, name: other.id })).toBeInTheDocument();
    const na = scoreOf(server((x) => x.statuses.set(first.id, 'na')));
    expect(score()).toHaveTextContent(na);

    // The first answer lands; the waiting N/A goes next, and the score never drops it meanwhile.
    await api.writes[0]?.deliver();
    await waitFor(() => {
      expect(api.writes).toHaveLength(2);
    });
    expect(api.writes[1]?.body.status).toBe('na');
    expect(score()).toHaveTextContent(na);

    // Its failure puts the score back to the first answer, the last one confirmed.
    await api.writes[1]?.deliver(failure(423, 'session_locked', 'Rampart locked.'));
    await waitFor(() => {
      expect(score()).toHaveTextContent(scoreOf(s));
    });
    expect(scoreOf(s)).toBe(scoreOf(server((x) => x.statuses.set(first.id, 'not_met'))));
    expect(recent()[0]).toMatchObject({
      tone: 'problem',
      text: `${UNDONE_TEXT} Rampart locked.`,
      where: `Assessment · ${first.id}`,
    });
  });

  it('a level left with its save out stays in the score until it settles', async () => {
    const [objective] = mfa.objectives;
    if (!objective) throw new Error('catalog');
    const s = server((x) => {
      x.statuses.set(objective.id, 'not_met');
      x.levels.set(mfa.id, 'none');
    });
    const before = scoreOf(s);
    const api = fakeApi(s);
    mount(mfa);
    await ready(mfa);

    await userEvent.selectOptions(level(), 'partial');
    const partial = scoreOf(s);
    expect(partial).not.toBe(before);
    const other = 'IA.L2-3.5.1';
    await userEvent.click(requirementLink(other));
    expect(await screen.findByRole('heading', { level: 2, name: other })).toBeInTheDocument();
    expect(score()).toHaveTextContent(partial);

    // Back while the save is still out: the control shows it again, then the failure undoes it.
    await userEvent.click(requirementLink(mfa.id));
    expect(await screen.findByRole('heading', { level: 2, name: mfa.id })).toBeInTheDocument();
    expect(level()).toHaveValue('partial');
    await api.writes[0]?.deliver(failure(500, 'internal_error', 'Could not save.'));
    await waitFor(() => {
      expect(level()).toHaveValue('none');
    });
    expect(score()).toHaveTextContent(before);
  });

  it('a save that fails after another requirement opened puts the score back and says so in Recent', async () => {
    const s = server();
    const before = scoreOf(s);
    const api = fakeApi(s);
    mount(target);
    await ready(target);

    await userEvent.click(radio(first.id, 'Not Met'));
    const other = catalog.requirements.find((r) => r.id === 'AC.L2-3.1.2') as Requirement;
    await userEvent.click(requirementLink(other.id));
    expect(await screen.findByRole('heading', { level: 2, name: other.id })).toBeInTheDocument();
    expect(score()).not.toHaveTextContent(before);
    await api.writes[0]?.deliver(failure(500, 'internal_error', 'Could not save.'));
    await waitFor(() => {
      expect(score()).toHaveTextContent(before);
    });
    expect(recent()[0]).toMatchObject({
      tone: 'problem',
      text: `${UNDONE_TEXT} Could not save.`,
      where: `Assessment · ${first.id}`,
    });
  });

  it('answers that arrive out of order still leave the score of what was saved', async () => {
    const [objective] = mfa.objectives;
    if (!objective) throw new Error('catalog');
    const s = server((x) => {
      x.statuses.set(objective.id, 'not_met');
      x.levels.set(mfa.id, 'none');
    });
    const api = fakeApi(s);
    mount(mfa);
    await ready(mfa);

    // The server takes the level, then the tick; the level's answer (whose score knows only the
    // level) arrives last.
    await userEvent.selectOptions(level(), 'partial');
    await userEvent.click(radio(objective.id, 'Met'));
    expect(api.writes).toHaveLength(2);
    const both = scoreOf(s);
    const levelOnly = scoreOf(
      server((x) => {
        x.statuses.set(objective.id, 'not_met');
        x.levels.set(mfa.id, 'partial');
      }),
    );
    expect(levelOnly).not.toBe(both);
    await api.writes[1]?.deliver();
    await api.writes[0]?.deliver();
    expect(await within(levelBox()).findByText(SAVED_TEXT)).toBeInTheDocument();
    expect(within(row(objective.id)).getByText(SAVED_TEXT)).toBeInTheDocument();
    expect(score()).toHaveTextContent(both);
  });
});

describe('instant level', () => {
  it('the level changes at once and rolls back', async () => {
    const s = server((x) => {
      // 3.5.3 Not Met, so its level counts.
      for (const o of mfa.objectives) x.statuses.set(o.id, 'not_met');
      x.levels.set(mfa.id, null);
    });
    const none = scoreOf(s);
    const partial = scoreOf(
      server((x) => {
        for (const o of mfa.objectives) x.statuses.set(o.id, 'not_met');
        x.levels.set(mfa.id, 'partial');
      }),
    );
    expect(partial).not.toBe(none);
    const api = fakeApi(s);
    mount(mfa);
    await ready(mfa);
    expect(score()).toHaveTextContent(none);

    await userEvent.selectOptions(level(), 'partial');
    expect(score()).toHaveTextContent(partial);
    expect(level()).toHaveValue('partial');
    expect(level()).toBeEnabled();
    expect(api.writes[0]).toMatchObject({
      method: 'PATCH',
      path: `/api/assessment/requirements/${mfa.id}`,
      body: { implementationLevel: 'partial' },
    });
    expect(within(levelBox()).queryByText(SAVED_TEXT)).not.toBeInTheDocument();
    await api.writes[0]?.deliver();
    expect(await within(levelBox()).findByText(SAVED_TEXT)).toBeInTheDocument();

    await userEvent.selectOptions(level(), '');
    expect(score()).toHaveTextContent(none);
    expect(api.writes[1]?.body).toEqual({ implementationLevel: null });
    await api.writes[1]?.deliver(failure(500, 'internal_error', 'Could not save.'));
    const words = `${UNDONE_TEXT} Could not save.`;
    expect(await within(levelBox()).findByText(words)).toBeInTheDocument();
    expect(level()).toHaveValue('partial');
    expect(score()).toHaveTextContent(partial);
    expect(recent()[0]).toMatchObject({
      tone: 'problem',
      text: words,
      where: `Assessment · ${mfa.id}`,
    });
  });
});

describe('what-if', () => {
  it('what-if sends nothing', async () => {
    const s = server((x) => {
      for (const o of mfa.objectives) x.statuses.set(o.id, 'not_met');
    });
    const api = fakeApi(s);
    mount(mfa);
    await ready(mfa);
    const [objective] = mfa.objectives;
    if (!objective) throw new Error('catalog');

    // A save made before what-if shows its mark; what-if hides it, as nothing there is saved.
    const [, other] = mfa.objectives;
    if (!other) throw new Error('catalog');
    await userEvent.click(radio(other.id, 'Not Assessed'));
    await api.writes[0]?.deliver();
    expect(await within(row(other.id)).findByText(SAVED_TEXT)).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Try changes' }));
    expect(screen.queryByText(SAVED_TEXT)).not.toBeInTheDocument();
    await userEvent.click(radio(objective.id, 'Met'));
    await userEvent.selectOptions(level(), 'partial');
    expect(radio(objective.id, 'Met')).toBeChecked();
    expect(level()).toHaveValue('partial');
    expect(api.writes).toHaveLength(1);
    expect(screen.queryByText(SAVED_TEXT)).not.toBeInTheDocument();
    expect(screen.queryByText(UNDONE_TEXT, { exact: false })).not.toBeInTheDocument();

    // Leaving what-if shows the saved values again; still nothing was sent.
    await userEvent.click(screen.getByRole('button', { name: 'Exit what-if' }));
    expect(radio(objective.id, 'Not Met')).toBeChecked();
    expect(api.writes).toHaveLength(1);
  });
});

describe('text fields wait', () => {
  it('a failed statement save says so by the detail and in Recent, and keeps the draft', async () => {
    const s = server();
    const api = fakeApi(s);
    mount(target);
    await ready(target);
    const detail = screen.getByRole('region', { name: 'Requirement detail' });
    await userEvent.type(
      within(detail).getByRole('textbox', { name: 'Implementation statement' }),
      'Doors locked',
    );
    await userEvent.click(within(detail).getByRole('button', { name: 'Save statement' }));
    // It waits for the server: off while the save is out.
    expect(within(detail).getByRole('button', { name: 'Save statement' })).toBeDisabled();
    await api.writes[0]?.deliver(failure(500, 'internal_error', 'Could not save.'));
    const words = 'That change was not saved. Could not save. (Request ID: req-1)';
    expect(await within(detail).findByText(words)).toBeInTheDocument();
    expect(within(detail).getByRole('textbox', { name: 'Implementation statement' })).toHaveValue(
      'Doors locked',
    );
    expect(recent()[0]).toMatchObject({
      tone: 'problem',
      text: words,
      where: `Assessment · ${target.id}`,
    });

    // The next save clears it.
    await userEvent.click(within(detail).getByRole('button', { name: 'Save statement' }));
    expect(within(detail).queryByText(words)).not.toBeInTheDocument();
  });

  it('the level and the text never go out together, since each answer replaces the row', async () => {
    const s = server((x) => {
      for (const o of mfa.objectives) x.statuses.set(o.id, 'not_met');
    });
    const api = fakeApi(s);
    mount(mfa);
    await ready(mfa);
    const owner = () => screen.getByRole('combobox', { name: 'Owner' });
    const statement = () => screen.getByRole('textbox', { name: 'Implementation statement' });

    await userEvent.selectOptions(level(), 'partial');
    expect(statement()).toBeDisabled();
    expect(owner()).toBeDisabled();
    await api.writes[0]?.deliver();
    expect(await within(levelBox()).findByText(SAVED_TEXT)).toBeInTheDocument();
    expect(statement()).toBeEnabled();
    expect(owner()).toBeEnabled();

    await userEvent.type(statement(), 'Codes by app');
    await userEvent.click(screen.getByRole('button', { name: 'Save statement' }));
    expect(level()).toBeDisabled();
    await api.writes[1]?.deliver();
    await waitFor(() => {
      expect(level()).toBeEnabled();
    });
  });

  it('a note waits for the server, and the status is held while it is out', async () => {
    const s = server();
    const api = fakeApi(s);
    mount(target);
    await ready(target);
    await userEvent.type(
      within(row(first.id)).getByRole('textbox', { name: `Note for ${first.id}` }),
      'Seen',
    );
    await userEvent.click(within(row(first.id)).getByRole('button', { name: 'Save note' }));
    expect(api.writes[0]?.body).toEqual({ status: 'met', note: 'Seen' });
    // The PUT carries the status too, so the status waits for the note.
    expect(status(first.id)).toBeDisabled();
    await api.writes[0]?.deliver();
    await waitFor(() => {
      expect(status(first.id)).toBeEnabled();
    });

    // And a status save holds the note, so neither write overwrites the other.
    await userEvent.type(
      within(row(first.id)).getByRole('textbox', { name: `Note for ${first.id}` }),
      ' twice',
    );
    expect(within(row(first.id)).getByRole('button', { name: 'Save note' })).toBeEnabled();
    await userEvent.click(radio(first.id, 'Not Met'));
    expect(within(row(first.id)).getByRole('button', { name: 'Save note' })).toBeDisabled();
    expect(api.writes[1]?.body).toEqual({ status: 'not_met', note: 'Seen' });
    await api.writes[1]?.deliver();
    expect(await within(row(first.id)).findByText(SAVED_TEXT)).toBeInTheDocument();
    expect(within(row(first.id)).getByRole('button', { name: 'Save note' })).toBeEnabled();
  });
});

describe('loading', () => {
  it('the assessment waits with a placeholder', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const s = server();
    fakeApi(s, { load: () => new Promise<Response>(() => undefined) });
    mount(target);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    const words = screen.getByText('Loading assessment…');
    const box = words.closest('[aria-busy="true"]');
    expect(box).not.toBeNull();
    expect(box?.querySelectorAll('[data-outline]')).toHaveLength(0);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(199);
    });
    expect(box?.querySelectorAll('[data-outline]')).toHaveLength(0);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(box?.querySelectorAll('[data-outline]')).toHaveLength(6);
  });

  it('an error still offers Retry, and the retry waits with the placeholder again', async () => {
    const s = server();
    let answer: (r: Response) => void = () => undefined;
    let calls = 0;
    const api = fakeApi(s, {
      load: () => {
        calls += 1;
        if (calls === 1) return Promise.resolve(failure(500, 'internal_error', 'Boom.'));
        return new Promise<Response>((resolve) => (answer = resolve));
      },
    });
    mount(target);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Boom.');
    await userEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(screen.getByText('Loading assessment…').closest('[aria-busy="true"]')).not.toBeNull();
    await act(async () => {
      answer(json(200, api.view()));
      await new Promise((done) => setTimeout(done, 0));
    });
    await ready(target);
    expect(screen.queryByText('Loading assessment…')).not.toBeInTheDocument();
  });
});
