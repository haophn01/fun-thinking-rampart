import {
  AI_CHECK_KEYS,
  AI_CHECK_LABELS,
  AI_DRAFT_CHIP,
  AI_DRAFT_GAUGE,
  bannedWordsIn,
  type AiDraft,
  type AiDraftCheck,
} from '@rampart/api/contract';
import { loadCatalog } from '@rampart/catalog';
import { cleanup, configure, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiError, json, renderSsp, stubApi, type Handler } from '../kit/testing';
import { plainFailure } from '../tabs';

configure({ asyncUtilTimeout: 5000 });
vi.setConfig({ testTimeout: 20_000 });

const AT = '2026-12-12T10:00:00.000Z';
// Ids that are not the banned word "CA" in disguise (`CA.L2-3.12.4` reads as that word).
const IDS = loadCatalog()
  .requirements.map((r) => r.id)
  .filter((id) => !id.startsWith('CA.'));
const [REQ_A = '', REQ_B = '', REQ_C = '', REQ_D = '', REQ_E = '', REQ_F = ''] = IDS;
const MODEL = 'qwen3:4b-instruct';
const LIST = '/api/ssp/ai-drafts';

const SETTING = {
  available: true,
  on: true,
  quietHours: { startHour: 19, endHour: 6 },
  model: MODEL,
  changedAt: AT,
  ollama: {
    state: 'running',
    version: '0.13.5',
    model: { present: true, sizeBytes: 2_500_000_000 },
  },
};

function checks(failed: Partial<Record<(typeof AI_CHECK_KEYS)[number], string>> = {}) {
  return AI_CHECK_KEYS.map((key): AiDraftCheck => ({
    key,
    ok: !(key in failed),
    detail: failed[key] ?? '',
  }));
}

let counter = 0;
function draft(over: Partial<AiDraft> & Pick<AiDraft, 'requirementId' | 'state'>): AiDraft {
  counter += 1;
  const id = `00000000-0000-4000-8000-${String(counter).padStart(12, '0')}`;
  const drafted = over.state === 'drafted' || over.state === 'accepted';
  return {
    id,
    runNow: false,
    text: drafted ? 'The shop locks the door.' : null,
    model: drafted ? MODEL : null,
    promptVersion: drafted ? 'ssp-draft-2' : null,
    checks: drafted ? checks() : null,
    failure: null,
    queuedAt: AT,
    finishedAt: drafted ? AT : null,
    ...over,
  };
}

const DRAFTED = draft({
  requirementId: REQ_A,
  state: 'drafted',
  text: 'The shop issues badges to staff.\nVisitors are escorted.',
  checks: checks({
    present_tense: '"will"',
    no_markup: '"<b>"',
  }),
});
const CLEAN = draft({ requirementId: REQ_B, state: 'drafted', text: 'Staff sign in each day.' });
const QUEUED = draft({ requirementId: REQ_C, state: 'queued' });
const RUNNING = draft({ requirementId: REQ_D, state: 'running' });
const FAILED = draft({
  requirementId: REQ_E,
  state: 'failed',
  failure: `The model ${MODEL} isn't in Ollama on this computer; pull it first`,
});

/** The list as the api holds it: accept and discard take a draft out of it. */
function drafts(
  initial: AiDraft[],
  extra: Record<string, Handler> = {},
  setting: unknown = SETTING,
) {
  let rows = initial;
  const api = stubApi({
    'GET /api/ops/ai': () => json(200, setting),
    [`GET ${LIST}`]: () => json(200, { drafts: rows }),
    ...Object.fromEntries(
      initial.flatMap((row) => [
        [
          `POST ${LIST}/${row.id}/accept`,
          () => {
            rows = rows.filter((r) => r.id !== row.id);
            return json(200, { draft: { ...row, state: 'accepted' } });
          },
        ],
        [
          `POST ${LIST}/${row.id}/discard`,
          () => {
            rows = rows.filter((r) => r.id !== row.id);
            return json(200, { draft: { ...row, state: 'discarded' } });
          },
        ],
      ]),
    ),
    ...extra,
  });
  return api;
}

async function openTab() {
  renderSsp('ai-drafts');
  const panel = await screen.findByRole('tabpanel', { name: 'AI drafts' });
  return panel;
}

/** The row of a requirement, by the id in its first cell. */
function rowOf(panel: HTMLElement, id: string) {
  const row = within(panel)
    .getAllByRole('row')
    .find((r) => within(r).queryByText(id) !== null);
  if (row === undefined) throw new Error(`no row for ${id}`);
  return within(row);
}

/** The panel's text with every "Details for your IT helper" block taken out. */
function plainText(panel: HTMLElement): string {
  const copy = panel.cloneNode(true) as HTMLElement;
  for (const toggle of copy.querySelectorAll('button')) {
    if (toggle.textContent.includes('Details for your IT helper')) toggle.parentElement?.remove();
  }
  return copy.textContent;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('what each draft shows', () => {
  it('shows the chip, each failed check, a failure and the state of the rest', async () => {
    const user = userEvent.setup();
    drafts([DRAFTED, CLEAN, QUEUED, RUNNING, FAILED]);
    const panel = await openTab();
    await within(panel).findByText(REQ_A);

    // A drafted row: the id, the first line only, the chip with its DRAFT block, and the failed checks.
    const a = rowOf(panel, REQ_A);
    expect(a.getByText('The shop issues badges to staff.')).toBeInTheDocument();
    expect(a.queryByText(/Visitors are escorted/)).toBeNull();
    expect(a.getByText(AI_DRAFT_GAUGE)).toBeInTheDocument();
    expect(a.getByText(AI_DRAFT_CHIP)).toBeInTheDocument();
    const failed = a.getByRole('list', { name: 'What to look at' });
    expect(
      within(failed)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual([`${AI_CHECK_LABELS.present_tense}: "will"`, `${AI_CHECK_LABELS.no_markup}: "<b>"`]);

    // Checks that passed are not listed, and a draft that passed all six lists none. Still a draft.
    const b = rowOf(panel, REQ_B);
    expect(b.getByText(AI_DRAFT_CHIP)).toBeInTheDocument();
    expect(b.queryByRole('list', { name: 'What to look at' })).toBeNull();

    // Waiting and running rows say so, and carry no chip.
    expect(rowOf(panel, REQ_C).getByText('Waiting for its turn')).toBeInTheDocument();
    expect(rowOf(panel, REQ_C).queryByText(AI_DRAFT_CHIP)).toBeNull();
    expect(rowOf(panel, REQ_D).getByText('Being drafted now')).toBeInTheDocument();

    // A failure shows in plain words with no model tag; the tag sits under the IT details.
    const f = rowOf(panel, REQ_E);
    expect(
      f.getByText(
        "The model isn't in Ollama on this computer yet. Your IT helper can add it: the details are below.",
      ),
    ).toBeInTheDocument();
    expect(plainText(panel)).not.toContain(MODEL);
    await user.click(f.getByRole('button', { name: /Details for your IT helper/ }));
    const toggle = f.getByRole('button', { name: /Details for your IT helper/ });
    const details = document.getElementById(toggle.getAttribute('aria-controls') ?? '');
    expect(details?.textContent).toContain(MODEL);
  });

  it('says Ollama is not running, and only when it says so', async () => {
    drafts([], {}, { ...SETTING, ollama: { state: 'not_running' } });
    const panel = await openTab();
    expect(
      await within(panel).findByText(/Ollama isn't running on this computer/),
    ).toBeInTheDocument();
  });

  it('says nothing about Ollama while it is running', async () => {
    drafts([DRAFTED]);
    const panel = await openTab();
    await within(panel).findByText(REQ_A);
    expect(within(panel).queryByText(/isn't running/)).toBeNull();
    expect(within(panel).queryByText(/Something other than Ollama/)).toBeNull();
  });

  it('says so when the model is missing or something else answers', async () => {
    drafts([], {}, { ...SETTING, ollama: { state: 'unexpected' } });
    const panel = await openTab();
    expect(
      await within(panel).findByText(/Something other than Ollama answered/),
    ).toBeInTheDocument();
  });

  it('shows an empty list in words, and a failed load with Retry', async () => {
    const user = userEvent.setup();
    let fail = true;
    drafts([], {
      [`GET ${LIST}`]: () => (fail ? apiError(500, 'internal') : json(200, { drafts: [] })),
    });
    const panel = await openTab();
    expect(await within(panel).findByText(/couldn't load the drafts/i)).toBeInTheDocument();
    fail = false;
    await user.click(within(panel).getByRole('button', { name: 'Retry' }));
    expect(await within(panel).findByText('No drafts are waiting.')).toBeInTheDocument();
  });
});

describe('accept, discard and queue', () => {
  it('Accept sends the edited text and refreshes the list', async () => {
    const user = userEvent.setup();
    const api = drafts([DRAFTED, CLEAN]);
    const panel = await openTab();
    await user.click(
      (
        await within(panel).findAllByRole('button', { name: `Review the draft for ${REQ_A}` })
      )[0] as HTMLElement,
    );
    const sheet = within(within(panel).getByRole('region', { name: `Draft for ${REQ_A}` }));
    const text = sheet.getByRole('textbox', { name: /Implementation statement/ });
    // The full text, both lines, with the failed checks beside it.
    expect(text).toHaveValue('The shop issues badges to staff.\nVisitors are escorted.');
    expect(sheet.getByText(`${AI_CHECK_LABELS.present_tense}: "will"`)).toBeInTheDocument();
    await user.clear(text);
    await user.type(text, '  Badges are issued to staff.  ');
    await user.click(sheet.getByRole('button', { name: 'Accept' }));

    const [sent] = await api.waitForCall(`POST ${LIST}/${DRAFTED.id}/accept`);
    expect(sent?.body).toEqual({ text: 'Badges are issued to staff.' });
    expect(sent?.headers.get('x-csrf-token')).toBe('csrf-1');
    // The list was read again, the accepted draft is gone, and the panel closed.
    await waitFor(() => {
      expect(within(panel).queryByText(REQ_A)).toBeNull();
    });
    expect(api.sent(`GET ${LIST}`).length).toBeGreaterThanOrEqual(2);
    expect(within(panel).queryByRole('region', { name: `Draft for ${REQ_A}` })).toBeNull();
    expect(within(panel).getByText(REQ_B)).toBeInTheDocument();
  });

  it('will not Accept a blank statement', async () => {
    const user = userEvent.setup();
    const api = drafts([DRAFTED]);
    const panel = await openTab();
    await user.click(
      await within(panel).findByRole('button', { name: `Review the draft for ${REQ_A}` }),
    );
    const sheet = within(within(panel).getByRole('region', { name: `Draft for ${REQ_A}` }));
    await user.clear(sheet.getByRole('textbox', { name: /Implementation statement/ }));
    expect(sheet.getByRole('button', { name: 'Accept' })).toBeDisabled();
    expect(api.sent(`POST ${LIST}/${DRAFTED.id}/accept`)).toHaveLength(0);
    // The text box holds at most what the api takes.
    expect(sheet.getByRole('textbox', { name: /Implementation statement/ })).toHaveAttribute(
      'maxlength',
      '20000',
    );
  });

  it('Discard sends discard and refreshes the list', async () => {
    const user = userEvent.setup();
    const api = drafts([DRAFTED, CLEAN]);
    const panel = await openTab();
    await user.click(
      await within(panel).findByRole('button', { name: `Review the draft for ${REQ_A}` }),
    );
    const sheet = within(within(panel).getByRole('region', { name: `Draft for ${REQ_A}` }));
    await user.click(sheet.getByRole('button', { name: 'Discard' }));
    const [sent] = await api.waitForCall(`POST ${LIST}/${DRAFTED.id}/discard`);
    expect(sent?.body).toBeUndefined();
    await waitFor(() => {
      expect(within(panel).queryByText(REQ_A)).toBeNull();
    });
    expect(api.sent(`POST ${LIST}/${DRAFTED.id}/accept`)).toHaveLength(0);
    expect(within(panel).getByText(REQ_B)).toBeInTheDocument();
  });

  it('discards a waiting or failed draft from its row', async () => {
    const user = userEvent.setup();
    const api = drafts([QUEUED, FAILED]);
    const panel = await openTab();
    await user.click(
      await within(panel).findByRole('button', { name: `Discard the draft for ${REQ_C}` }),
    );
    await api.waitForCall(`POST ${LIST}/${QUEUED.id}/discard`);
    await user.click(within(panel).getByRole('button', { name: `Discard the draft for ${REQ_E}` }));
    await api.waitForCall(`POST ${LIST}/${FAILED.id}/discard`);
    expect(await within(panel).findByText('No drafts are waiting.')).toBeInTheDocument();
  });

  it('says a draft changed, and reloads, when it moved on', async () => {
    const user = userEvent.setup();
    const api = drafts([DRAFTED], {
      [`POST ${LIST}/${DRAFTED.id}/accept`]: () => apiError(409, 'ai_draft_not_waiting'),
    });
    const panel = await openTab();
    await user.click(
      await within(panel).findByRole('button', { name: `Review the draft for ${REQ_A}` }),
    );
    const sheet = within(within(panel).getByRole('region', { name: `Draft for ${REQ_A}` }));
    await user.click(sheet.getByRole('button', { name: 'Accept' }));
    expect(await within(panel).findByText('This draft changed — look again.')).toBeInTheDocument();
    expect(api.sent(`GET ${LIST}`).length).toBeGreaterThanOrEqual(2);
    // Nothing is left half-done: the panel closed, and the draft is still listed.
    expect(within(panel).queryByRole('region', { name: `Draft for ${REQ_A}` })).toBeNull();
  });

  it('keeps the panel and its edit when a save fails for another reason', async () => {
    const user = userEvent.setup();
    drafts([DRAFTED], {
      [`POST ${LIST}/${DRAFTED.id}/accept`]: () => apiError(500, 'internal'),
    });
    const panel = await openTab();
    await user.click(
      await within(panel).findByRole('button', { name: `Review the draft for ${REQ_A}` }),
    );
    const sheet = within(within(panel).getByRole('region', { name: `Draft for ${REQ_A}` }));
    await user.type(sheet.getByRole('textbox', { name: /Implementation statement/ }), ' More.');
    await user.click(sheet.getByRole('button', { name: 'Accept' }));
    expect(await within(panel).findByText(/Couldn't accept the draft/)).toBeInTheDocument();
    expect(sheet.getByRole('textbox', { name: /Implementation statement/ })).toHaveValue(
      'The shop issues badges to staff.\nVisitors are escorted. More.',
    );
  });

  it('Draft the missing statements shows the count and the estimate', async () => {
    const user = userEvent.setup();
    const api = drafts([], {
      [`POST ${LIST}/draft-missing`]: () =>
        json(200, { queued: 3, alreadyOpen: 2, estimate: { low: 1, high: 3 } }),
    });
    const panel = await openTab();
    await user.click(
      await within(panel).findByRole('button', { name: 'Draft the missing statements' }),
    );
    const [sent] = await api.waitForCall(`POST ${LIST}/draft-missing`);
    expect(sent?.body).toBeUndefined();
    expect(await within(panel).findByText(/Queued 3 requirements/)).toBeInTheDocument();
    expect(within(panel).getByText(/about 1 to 3 minutes/)).toBeInTheDocument();
    expect(within(panel).getByText(/2 already have a draft/)).toBeInTheDocument();
    // The list is read again, so the queued rows show.
    await waitFor(() => {
      expect(api.sent(`GET ${LIST}`).length).toBeGreaterThanOrEqual(2);
    });
  });

  it('words one requirement, one minute and nothing to queue', async () => {
    const user = userEvent.setup();
    let answer = { queued: 1, alreadyOpen: 0, estimate: { low: 1, high: 1 } };
    drafts([], { [`POST ${LIST}/draft-missing`]: () => json(200, answer) });
    const panel = await openTab();
    const button = await within(panel).findByRole('button', {
      name: 'Draft the missing statements',
    });
    await user.click(button);
    expect(await within(panel).findByText(/Queued 1 requirement\./)).toBeInTheDocument();
    expect(within(panel).getByText(/about 1 minute\b/)).toBeInTheDocument();
    answer = { queued: 0, alreadyOpen: 4, estimate: { low: 0, high: 0 } };
    await user.click(button);
    expect(await within(panel).findByText(/Nothing to queue/)).toBeInTheDocument();
    expect(within(panel).queryByText(/Queued 1 requirement/)).toBeNull();
  });

  it('sends one request while one is on its way', async () => {
    const user = userEvent.setup();
    const api = drafts([]);
    const held = api.defer(`POST ${LIST}/draft-missing`);
    const panel = await openTab();
    const button = await within(panel).findByRole('button', {
      name: 'Draft the missing statements',
    });
    await user.click(button);
    await held.requested;
    expect(button).toBeDisabled();
    await user.click(button);
    held.answer(json(200, { queued: 0, alreadyOpen: 0, estimate: { low: 0, high: 0 } }));
    await within(panel).findByText(/Nothing to queue/);
    expect(api.sent(`POST ${LIST}/draft-missing`)).toHaveLength(1);
  });

  it('says AI drafts are off when the api says so', async () => {
    const user = userEvent.setup();
    drafts([], { [`POST ${LIST}/draft-missing`]: () => apiError(409, 'ai_off') });
    const panel = await openTab();
    await user.click(
      await within(panel).findByRole('button', { name: 'Draft the missing statements' }),
    );
    expect(await within(panel).findByText(/AI drafts are off/)).toBeInTheDocument();
  });

  it('Run now posts, and is offered only while a draft waits', async () => {
    const user = userEvent.setup();
    const api = drafts([QUEUED], {
      [`POST ${LIST}/run-now`]: () => json(200, { queued: 1 }),
    });
    const panel = await openTab();
    await user.click(await within(panel).findByRole('button', { name: 'Run now' }));
    const [sent] = await api.waitForCall(`POST ${LIST}/run-now`);
    expect(sent?.body).toBeUndefined();
    expect(await within(panel).findByText(/1 draft will run now/)).toBeInTheDocument();
  });

  it('disables Run now when nothing waits', async () => {
    drafts([DRAFTED]);
    const panel = await openTab();
    await within(panel).findByText(REQ_A);
    expect(within(panel).getByRole('button', { name: 'Run now' })).toBeDisabled();
  });
});

/** `GET /api/assessment` with a state row, and its statement, for each requirement named. */
function view(statements: Record<string, string | null>) {
  return {
    assessment: {
      id: 'a-1',
      type: 'self',
      conditionalStatusDate: null,
      catalogVersion: 'v1',
      updatedAt: AT,
    },
    objectiveResults: [],
    requirementStates: Object.entries(statements).map(([requirementId, statement]) => ({
      requirementId,
      implementationLevel: null,
      implementationStatement: statement,
      owner: null,
      plannedImplementation: null,
      naRationale: null,
      updatedAt: AT,
    })),
    openPoamRequirementIds: [],
    evaluation: {
      outcomes: [],
      score: {
        kind: 'incomplete',
        reason: 'prerequisite_not_met',
        prerequisites: [],
        max: 110,
        floor: -203,
        notAssessed: [],
      },
      conditional: { status: 'incomplete', blockers: [] },
    },
    closeout: null,
  };
}

const REPLACES = 'Accepting replaces this statement.';
const UNKNOWN = "Couldn't check the statement now. Accepting replaces any statement it has.";

/** Opens the draft for `id` and answers its panel. */
async function review(panel: HTMLElement, id: string) {
  const user = userEvent.setup();
  await user.click(
    await within(panel).findByRole('button', { name: `Review the draft for ${id}` }),
  );
  return within(within(panel).getByRole('region', { name: `Draft for ${id}` }));
}

describe('the statement a draft would replace', () => {
  it('shows the statement now, as plain text, and that Accepting replaces it', async () => {
    const typed = 'Badges are typed by hand.\n<b>Second line</b> stays as written.';
    drafts([DRAFTED, CLEAN], {
      'GET /api/assessment': () => json(200, view({ [REQ_A]: typed, [REQ_B]: null })),
    });
    const panel = await openTab();
    const sheet = await review(panel, REQ_A);
    const now = await sheet.findByRole('group', { name: 'The statement now' });
    // All of it, line breaks and markup as characters, and nothing to type into.
    expect(
      within(now).getByText((_, el) => el?.textContent === typed && el.tagName === 'P'),
    ).toBeInTheDocument();
    expect(now.querySelector('b')).toBeNull();
    expect(within(now).queryByRole('textbox')).toBeNull();
    expect(sheet.getByText(REPLACES)).toBeInTheDocument();
    // Above the draft's own text box.
    const box = sheet.getByRole('textbox', { name: /Implementation statement/ });
    expect(now.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(bannedWordsIn(plainText(panel))).toEqual([]);
  });

  it('shows nothing when the statement is empty, blank or not there yet', async () => {
    for (const statements of [{}, { [REQ_A]: null }, { [REQ_A]: '  \n ' }]) {
      drafts([DRAFTED, CLEAN], {
        'GET /api/assessment': () => json(200, view({ ...statements, [REQ_B]: 'Not this one.' })),
      });
      renderSsp('ai-drafts');
      const panel = await screen.findByRole('tabpanel', { name: 'AI drafts' });
      const sheet = await review(panel, REQ_A);
      // The answer is in: the other requirement's statement never shows here.
      await waitFor(() => {
        expect(sheet.queryByText(UNKNOWN)).toBeNull();
      });
      expect(sheet.queryByRole('group', { name: 'The statement now' })).toBeNull();
      expect(sheet.queryByText(REPLACES)).toBeNull();
      expect(sheet.queryByText('Not this one.')).toBeNull();
      cleanup();
      vi.unstubAllGlobals();
    }
  });

  it('shows the longest statement whole', async () => {
    const longest = `${'s'.repeat(19_999)}.`;
    drafts([DRAFTED], { 'GET /api/assessment': () => json(200, view({ [REQ_A]: longest })) });
    const panel = await openTab();
    const sheet = await review(panel, REQ_A);
    const now = await sheet.findByRole('group', { name: 'The statement now' });
    expect(now.textContent).toContain(longest);
  });

  it('reads the statement again when a draft is opened', async () => {
    let statement: string | null = null;
    const api = drafts([DRAFTED], {
      'GET /api/assessment': () => json(200, view({ [REQ_A]: statement })),
    });
    const panel = await openTab();
    await within(panel).findByText(REQ_A);
    await waitFor(() => {
      expect(api.sent('GET /api/assessment').length).toBeGreaterThanOrEqual(1);
    });
    // Someone types a statement after the tab loaded; opening the draft shows it.
    statement = 'Typed in Assessment a moment ago.';
    const sheet = await review(panel, REQ_A);
    const now = await sheet.findByRole('group', { name: 'The statement now' });
    expect(within(now).getByText(statement)).toBeInTheDocument();
    expect(sheet.getByText(REPLACES)).toBeInTheDocument();
  });

  it("says it couldn't check when the statement can't be read", async () => {
    drafts([DRAFTED], { 'GET /api/assessment': () => apiError(500, 'internal') });
    const panel = await openTab();
    const sheet = await review(panel, REQ_A);
    expect(await sheet.findByText(UNKNOWN)).toBeInTheDocument();
    expect(sheet.queryByRole('group', { name: 'The statement now' })).toBeNull();
    // Accept still works: the check is a warning, never a block.
    expect(sheet.getByRole('button', { name: 'Accept' })).toBeEnabled();
    expect(bannedWordsIn(plainText(panel))).toEqual([]);
  });

  it("says it couldn't check when the re-read fails after a good one, not the old statement", async () => {
    let fail = false;
    const old = 'Read when the tab opened.';
    const api = drafts([DRAFTED], {
      'GET /api/assessment': () =>
        fail ? apiError(500, 'internal') : json(200, view({ [REQ_A]: old })),
    });
    const panel = await openTab();
    await within(panel).findByText(REQ_A);
    await waitFor(() => {
      expect(api.sent('GET /api/assessment').length).toBeGreaterThanOrEqual(1);
    });
    // The statement may have changed since that read: a failed re-read is unknown, never stale.
    fail = true;
    const sheet = await review(panel, REQ_A);
    expect(await sheet.findByText(UNKNOWN)).toBeInTheDocument();
    expect(sheet.queryByText(old)).toBeNull();
    expect(sheet.queryByRole('group', { name: 'The statement now' })).toBeNull();
  });
});

describe('a draft is shown as plain text', () => {
  it('shows <b>Fully compliant</b> as characters, in the row and in the panel', async () => {
    const user = userEvent.setup();
    const markup = draft({
      requirementId: REQ_A,
      state: 'drafted',
      text: '<b>Fully compliant</b>\n<script>x</script> and *stars*',
      checks: checks({ no_markup: '"<b>"' }),
    });
    drafts([markup]);
    const panel = await openTab();
    await within(panel).findByText(REQ_A);
    const row = rowOf(panel, REQ_A);
    expect(await row.findByText('<b>Fully compliant</b>')).toBeInTheDocument();
    expect(panel.querySelector('b')).toBeNull();
    expect(panel.querySelector('script')).toBeNull();
    await user.click(row.getByRole('button', { name: `Review the draft for ${REQ_A}` }));
    const sheet = within(within(panel).getByRole('region', { name: `Draft for ${REQ_A}` }));
    expect(sheet.getByRole('textbox', { name: /Implementation statement/ })).toHaveValue(
      '<b>Fully compliant</b>\n<script>x</script> and *stars*',
    );
    expect(panel.querySelector('b')).toBeNull();
  });
});

const NOTE = 'Guided by the reviewed plain-words help';

describe('the help note', () => {
  it('says the draft was guided by the reviewed help for an ssp-draft-3 draft only', async () => {
    const user = userEvent.setup();
    const asks = draft({
      requirementId: REQ_A,
      state: 'drafted',
      promptVersion: 'ssp-draft-3-asks',
    });
    const mistakes = draft({
      requirementId: REQ_B,
      state: 'drafted',
      promptVersion: 'ssp-draft-3-asks-mistakes',
    });
    const old = draft({ requirementId: REQ_C, state: 'drafted', promptVersion: 'ssp-draft-2' });
    drafts([asks, mistakes, old]);
    const panel = await openTab();
    await within(panel).findByText(REQ_A);
    expect(rowOf(panel, REQ_A).getByText(NOTE)).toBeTruthy();
    expect(rowOf(panel, REQ_B).getByText(NOTE)).toBeTruthy();
    expect(rowOf(panel, REQ_C).queryByText(NOTE)).toBeNull();
    // Open: the panel has it too (and the row keeps its own).
    await user.click(within(panel).getByRole('button', { name: `Review the draft for ${REQ_A}` }));
    const sheet = within(within(panel).getByRole('region', { name: `Draft for ${REQ_A}` }));
    expect(sheet.getByText(NOTE)).toBeTruthy();
    await user.click(sheet.getByRole('button', { name: 'Close' }));
    await user.click(within(panel).getByRole('button', { name: `Review the draft for ${REQ_C}` }));
    const oldSheet = within(within(panel).getByRole('region', { name: `Draft for ${REQ_C}` }));
    expect(oldSheet.queryByText(NOTE)).toBeNull();
  });
});

describe('the help note: edges', () => {
  it('shows nothing for a bare ssp-draft-3, ssp-draft-30-x, or a draft not yet drafted', async () => {
    const user = userEvent.setup();
    // A drafted draft with no version is refused by the api's own shape, so it can't reach the tab.
    const v = (id: string, promptVersion: string) =>
      draft({ requirementId: id, state: 'drafted', promptVersion });
    const list = [
      v(REQ_A, 'ssp-draft-3'),
      v(REQ_B, 'ssp-draft-30-x'),
      v(REQ_C, 'ssp-draft-3asks'),
      draft({ requirementId: REQ_D, state: 'queued', promptVersion: 'ssp-draft-3-asks' }),
      draft({ requirementId: REQ_E, state: 'running', promptVersion: 'ssp-draft-3-asks' }),
      draft({
        requirementId: REQ_F,
        state: 'failed',
        failure: 'It stopped',
        promptVersion: 'ssp-draft-3-asks',
      }),
    ];
    drafts(list);
    const panel = await openTab();
    await within(panel).findByText(REQ_A);
    expect(within(panel).queryByText(NOTE)).toBeNull();
    await user.click(within(panel).getByRole('button', { name: `Review the draft for ${REQ_B}` }));
    expect(within(panel).queryByText(NOTE)).toBeNull();
  });
});

describe('the tab is in plain words', () => {
  it('holds no banned word outside the IT details, in each state', async () => {
    const user = userEvent.setup();
    const guided = draft({
      requirementId: REQ_F,
      state: 'drafted',
      promptVersion: 'ssp-draft-3-asks',
    });
    drafts([DRAFTED, CLEAN, QUEUED, RUNNING, FAILED, guided], {
      [`POST ${LIST}/draft-missing`]: () =>
        json(200, { queued: 2, alreadyOpen: 1, estimate: { low: 1, high: 2 } }),
      [`POST ${LIST}/run-now`]: () => json(200, { queued: 1 }),
    });
    const panel = await openTab();
    await within(panel).findByText(REQ_A);
    expect(bannedWordsIn(plainText(panel))).toEqual([]);
    await user.click(within(panel).getByRole('button', { name: 'Draft the missing statements' }));
    await within(panel).findByText(/Queued 2 requirements/);
    expect(bannedWordsIn(plainText(panel))).toEqual([]);
    await user.click(within(panel).getByRole('button', { name: 'Run now' }));
    await within(panel).findByText(/will run now/);
    await user.click(within(panel).getByRole('button', { name: `Review the draft for ${REQ_A}` }));
    expect(bannedWordsIn(plainText(panel))).toEqual([]);
    // No model tag, version or pull line outside the IT details.
    expect(plainText(panel)).not.toContain(MODEL);
    expect(plainText(panel)).not.toContain('ssp-draft-2');
    expect(plainText(panel)).not.toContain('ollama pull');
    // An ssp-draft-3 draft open: the note, no banned word, no version string.
    await user.click(within(panel).getByRole('button', { name: `Review the draft for ${REQ_F}` }));
    expect(plainText(panel)).toContain(NOTE);
    expect(bannedWordsIn(plainText(panel))).toEqual([]);
    expect(plainText(panel)).not.toContain('ssp-draft-3');
  });

  it('holds no banned word when Ollama is not running or something else answers', async () => {
    drafts([FAILED], {}, { ...SETTING, ollama: { state: 'not_running' } });
    const panel = await openTab();
    await within(panel).findByText(REQ_E);
    expect(bannedWordsIn(plainText(panel))).toEqual([]);
  });

  it('keeps the model and the prompt version under the IT details of a draft', async () => {
    const user = userEvent.setup();
    drafts([DRAFTED]);
    const panel = await openTab();
    await user.click(
      await within(panel).findByRole('button', { name: `Review the draft for ${REQ_A}` }),
    );
    const sheet = within(within(panel).getByRole('region', { name: `Draft for ${REQ_A}` }));
    const toggle = sheet.getByRole('button', { name: /Details for your IT helper/ });
    await user.click(toggle);
    const details = document.getElementById(toggle.getAttribute('aria-controls') ?? '');
    expect(details?.textContent).toContain(MODEL);
    expect(details?.textContent).toContain('ssp-draft-2');
  });
});

describe('a failure message in plain words', () => {
  it('moves any model tag out of the sentence', () => {
    expect(plainFailure(`The model ${MODEL} answered with nothing usable`)).toEqual({
      text: 'The model answered with nothing usable',
      tags: [MODEL],
    });
    expect(plainFailure('phi4-mini:3.8b and qwen3:4b-instruct are both slow')).toEqual({
      text: 'the model and the model are both slow',
      tags: ['phi4-mini:3.8b', 'qwen3:4b-instruct'],
    });
  });

  it('leaves a sentence with no tag, and an address with a port, as it is', () => {
    const plain = 'The model took longer than 180 s and was stopped';
    expect(plainFailure(plain)).toEqual({ text: plain, tags: [] });
    const address = 'Nothing answered at http://localhost:8080 or 127.0.0.1:8080';
    expect(plainFailure(address)).toEqual({ text: address, tags: [] });
  });
});
