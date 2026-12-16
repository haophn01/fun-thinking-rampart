import { randomUUID } from 'node:crypto';
import { asc, eq } from 'drizzle-orm';
import { afterEach, expect, it } from 'vitest';
import { AI_DEFAULT_QUIET_HOURS, type QuietHours } from '../contract';
import { writeTx } from '../db';
import { assessment, auditEvent, sspAiDraft, user } from '../db/tables';
import { describePg } from '../testing/pg/env';
import { createHarnessDb, type HarnessDb } from '../testing/pg/harness-db';
import type { RubricResult } from './rubric';
import {
  DISCARDED_KEEP_MS,
  claim,
  countQueuedAfter,
  decide,
  finishDrafted,
  finishFailed,
  listDrafts,
  nextQueued,
  purgeDiscarded,
  queueDrafts,
  resetRunning,
  setRunNow,
  type AiDraftRow,
} from './store';

// The draft store on Postgres: every state change moves a row only from the state it expects,
// the next job and the list follow the contract's order, and discarded drafts go after 30 days.

const open: HarnessDb[] = [];
afterEach(async () => {
  for (const h of open.splice(0)) await h.close();
});

const T0 = new Date('2026-12-11T20:00:00.000Z');
/** `T0` plus `ms` milliseconds. */
const at = (ms: number) => new Date(T0.getTime() + ms);
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

const RUBRIC: RubricResult = {
  present_tense: { ok: true, detail: '' },
  objectives_addressed: { ok: true, detail: '' },
  no_invented_names: { ok: true, detail: '' },
  under_300_words: { ok: true, detail: '' },
  no_markup: { ok: false, detail: '<b>' },
  matches_statuses: { ok: true, detail: '' },
  no_copied_help: { ok: true, detail: '' },
  score: 6,
  pass: false,
};

/** A migrated, empty database with two users and two assessments, `a1` and `a2`. */
async function seeded(): Promise<HarnessDb> {
  const h = await createHarnessDb();
  open.push(h);
  const now = T0.toISOString();
  await h.db.insert(user).values(
    ['u1', 'u2'].map((id) => ({
      id,
      email: `${id}@example.com`,
      displayName: id,
      role: 'admin' as const,
      passwordHash: 'not-a-hash',
      createdAt: now,
      updatedAt: now,
    })),
  );
  await h.db.insert(assessment).values([
    { id: 'a1', catalogVersion: 'nist-800-171-r2@1.0.0' },
    { id: 'a2', catalogVersion: 'nist-800-171-r2@1.0.0' },
  ]);
  return h;
}

/** Queues `requirementIds` on `a1` (or `assessmentId`) at `when`, by u1. */
function queue(
  h: HarnessDb,
  requirementIds: readonly string[],
  when: Date,
  options: { assessmentId?: string; runNow?: boolean } = {},
) {
  return writeTx(h.db, (tx) =>
    queueDrafts(tx, {
      assessmentId: options.assessmentId ?? 'a1',
      requirementIds,
      by: 'u1',
      at: when,
      runNow: options.runNow,
    }),
  );
}

/** Queues one requirement and gives its row. */
async function queueOne(
  h: HarnessDb,
  requirementId: string,
  when: Date,
  options: { assessmentId?: string; runNow?: boolean } = {},
): Promise<AiDraftRow> {
  const { queued } = await queue(h, [requirementId], when, options);
  const [row] = queued;
  if (row === undefined) throw new Error(`${requirementId} was already open`);
  return row;
}

async function rowOf(h: HarnessDb, id: string): Promise<AiDraftRow | undefined> {
  const [row] = await h.db.select().from(sspAiDraft).where(eq(sspAiDraft.id, id));
  return row;
}

/** Every stored audit event of `action`, oldest first. */
async function eventsOf(h: HarnessDb, action: string) {
  return h.db
    .select()
    .from(auditEvent)
    .where(eq(auditEvent.action, action))
    .orderBy(asc(auditEvent.id));
}

async function allRows(h: HarnessDb): Promise<AiDraftRow[]> {
  return h.db.select().from(sspAiDraft).orderBy(asc(sspAiDraft.queuedAt), asc(sspAiDraft.id));
}

const drafted = {
  text: 'Access is limited.',
  model: 'qwen3:4b-instruct',
  promptVersion: 'ssp-draft-2',
  rubric: RUBRIC,
};

/** Queues, claims and drafts one requirement: a row waiting for review. */
async function draftedRow(h: HarnessDb, requirementId: string, when: Date): Promise<AiDraftRow> {
  const row = await queueOne(h, requirementId, when);
  await writeTx(h.db, (tx) => claim(tx, row.id, at(MINUTE)));
  await writeTx(h.db, (tx) => finishDrafted(tx, row.id, { ...drafted, at: at(2 * MINUTE) }));
  return (await rowOf(h, row.id)) as AiDraftRow;
}

/** Queues, claims and fails one requirement. */
async function failedRow(h: HarnessDb, requirementId: string, when: Date): Promise<AiDraftRow> {
  const row = await queueOne(h, requirementId, when);
  await writeTx(h.db, (tx) => claim(tx, row.id, at(MINUTE)));
  await writeTx(h.db, (tx) =>
    finishFailed(tx, row.id, { failure: "Ollama isn't running on this computer", at: at(MINUTE) }),
  );
  return (await rowOf(h, row.id)) as AiDraftRow;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describePg('the AI draft store', () => {
  it('each state change moves only from the state it expects', async () => {
    const h = await seeded();

    // Queueing: one new queued row per requirement, in the order asked, each named once.
    const first = await queue(h, ['3.1.1', '3.1.2', '3.1.1'], T0);
    expect(first.alreadyOpen).toEqual([]);
    expect(first.queued.map((row) => row.requirementId)).toEqual(['3.1.1', '3.1.2']);
    const [a, b] = first.queued as [AiDraftRow, AiDraftRow];
    expect(a).toEqual({
      id: expect.stringMatching(UUID) as string,
      assessmentId: 'a1',
      requirementId: '3.1.1',
      state: 'queued',
      runNow: false,
      draftText: null,
      model: null,
      promptVersion: null,
      rubric: null,
      failure: null,
      queuedBy: 'u1',
      queuedAt: T0.toISOString(),
      startedAt: null,
      finishedAt: null,
      decidedAt: null,
      decidedBy: null,
    });
    expect(await allRows(h)).toHaveLength(2);
    // Queueing twice: the open rows stay as they are, and only the new requirement is queued.
    const second = await queue(h, ['3.1.2', '3.1.3', '3.1.1'], at(MINUTE), { runNow: true });
    expect(second.alreadyOpen).toEqual(['3.1.2', '3.1.1']);
    expect(second.queued.map((row) => [row.requirementId, row.runNow])).toEqual([['3.1.3', true]]);
    expect(await rowOf(h, a.id)).toEqual(a);
    expect(await rowOf(h, b.id)).toEqual(b);
    // Nothing to queue is nothing written; another assessment's requirement is its own.
    expect(await queue(h, [], T0)).toEqual({ queued: [], alreadyOpen: [] });
    expect((await queue(h, ['3.1.1'], T0, { assessmentId: 'a2' })).queued).toHaveLength(1);
    expect(await allRows(h)).toHaveLength(4);

    // claim: queued → running, once.
    expect(await writeTx(h.db, (tx) => claim(tx, a.id, at(2 * MINUTE)))).toBe(true);
    expect(await rowOf(h, a.id)).toMatchObject({
      state: 'running',
      startedAt: at(2 * MINUTE).toISOString(),
    });
    expect(await writeTx(h.db, (tx) => claim(tx, a.id, at(3 * MINUTE)))).toBe(false);
    expect((await rowOf(h, a.id))?.startedAt).toBe(at(2 * MINUTE).toISOString());
    expect(await writeTx(h.db, (tx) => claim(tx, randomUUID(), T0))).toBe(false);
    // A running row is still open: queueing it again gives alreadyOpen.
    expect((await queue(h, ['3.1.1'], T0)).alreadyOpen).toEqual(['3.1.1']);

    // finishDrafted acts on a running row only.
    expect(
      await writeTx(h.db, (tx) => finishDrafted(tx, b.id, { ...drafted, at: at(4 * MINUTE) })),
    ).toBe(false);
    expect(await rowOf(h, b.id)).toEqual(b);
    // It stores the text as received, but for NUL characters, which Postgres can't hold.
    const received = ' <b>Fully compliant</b>\u0000 [a] Access\u0000 is limited.\r\n\t“é” ';
    expect(
      await writeTx(h.db, (tx) =>
        finishDrafted(tx, a.id, {
          text: received,
          model: 'qwen3:4b-instruct',
          promptVersion: 'ssp-draft-2',
          rubric: RUBRIC,
          at: at(4 * MINUTE),
        }),
      ),
    ).toBe(true);
    const afterDraft = await rowOf(h, a.id);
    expect(afterDraft).toMatchObject({
      state: 'drafted',
      draftText: ' <b>Fully compliant</b> [a] Access is limited.\r\n\t“é” ',
      model: 'qwen3:4b-instruct',
      promptVersion: 'ssp-draft-2',
      finishedAt: at(4 * MINUTE).toISOString(),
      startedAt: at(2 * MINUTE).toISOString(),
      failure: null,
    });
    expect(JSON.parse(afterDraft?.rubric ?? 'null')).toEqual(RUBRIC);
    // A second finish, drafted or failed, changes nothing.
    expect(
      await writeTx(h.db, (tx) => finishDrafted(tx, a.id, { ...drafted, at: at(5 * MINUTE) })),
    ).toBe(false);
    expect(
      await writeTx(h.db, (tx) => finishFailed(tx, a.id, { failure: 'late', at: at(5 * MINUTE) })),
    ).toBe(false);
    expect(await rowOf(h, a.id)).toEqual(afterDraft);
    // A drafted row is still open, and claim can't take it back.
    expect((await queue(h, ['3.1.1'], T0)).alreadyOpen).toEqual(['3.1.1']);
    expect(await writeTx(h.db, (tx) => claim(tx, a.id, T0))).toBe(false);

    // finishFailed acts on a running row only, and drops NUL characters too.
    expect(await writeTx(h.db, (tx) => finishFailed(tx, b.id, { failure: 'x', at: T0 }))).toBe(
      false,
    );
    expect(await writeTx(h.db, (tx) => claim(tx, b.id, at(5 * MINUTE)))).toBe(true);
    expect(
      await writeTx(h.db, (tx) =>
        finishFailed(tx, b.id, { failure: 'The time limit\u0000 ran out', at: at(6 * MINUTE) }),
      ),
    ).toBe(true);
    expect(await rowOf(h, b.id)).toMatchObject({
      state: 'failed',
      failure: 'The time limit ran out',
      draftText: null,
      finishedAt: at(6 * MINUTE).toISOString(),
    });
    expect(
      await writeTx(h.db, (tx) => finishDrafted(tx, b.id, { ...drafted, at: at(7 * MINUTE) })),
    ).toBe(false);
    // A failed row isn't open: the requirement may be queued again.
    expect((await queue(h, ['3.1.2'], at(7 * MINUTE))).queued).toHaveLength(1);

    // decide: accept only a drafted row.
    const c = (await allRows(h)).find((row) => row.requirementId === '3.1.3') as AiDraftRow;
    for (const id of [c.id, b.id]) {
      expect(await writeTx(h.db, (tx) => decide(tx, id, 'accepted', 'u2', at(8 * MINUTE)))).toBe(
        false,
      );
    }
    expect(await writeTx(h.db, (tx) => decide(tx, a.id, 'accepted', 'u2', at(8 * MINUTE)))).toBe(
      true,
    );
    expect(await rowOf(h, a.id)).toMatchObject({
      state: 'accepted',
      decidedAt: at(8 * MINUTE).toISOString(),
      decidedBy: 'u2',
      draftText: afterDraft?.draftText,
    });
    // An accepted row can be neither accepted again nor discarded.
    expect(await writeTx(h.db, (tx) => decide(tx, a.id, 'accepted', 'u1', at(9 * MINUTE)))).toBe(
      false,
    );
    expect(await writeTx(h.db, (tx) => decide(tx, a.id, 'discarded', 'u1', at(9 * MINUTE)))).toBe(
      false,
    );
    expect((await rowOf(h, a.id))?.decidedBy).toBe('u2');

    // Discard from queued, failed and drafted; never from running, nor twice.
    expect(await writeTx(h.db, (tx) => decide(tx, c.id, 'discarded', 'u1', at(9 * MINUTE)))).toBe(
      true,
    );
    expect(await rowOf(h, c.id)).toMatchObject({
      state: 'discarded',
      decidedAt: at(9 * MINUTE).toISOString(),
      decidedBy: 'u1',
    });
    expect(await writeTx(h.db, (tx) => decide(tx, c.id, 'discarded', 'u1', at(10 * MINUTE)))).toBe(
      false,
    );
    expect((await rowOf(h, c.id))?.decidedAt).toBe(at(9 * MINUTE).toISOString());
    expect(await writeTx(h.db, (tx) => decide(tx, b.id, 'discarded', 'u1', at(9 * MINUTE)))).toBe(
      true,
    );
    const d = await draftedRow(h, '3.1.4', T0);
    expect(await writeTx(h.db, (tx) => decide(tx, d.id, 'discarded', 'u2', at(9 * MINUTE)))).toBe(
      true,
    );
    expect(await rowOf(h, d.id)).toMatchObject({ state: 'discarded', draftText: drafted.text });
    const running = await queueOne(h, '3.1.5', T0);
    await writeTx(h.db, (tx) => claim(tx, running.id, T0));
    expect(
      await writeTx(h.db, (tx) => decide(tx, running.id, 'discarded', 'u1', at(9 * MINUTE))),
    ).toBe(false);
    expect((await rowOf(h, running.id))?.state).toBe('running');
    expect(await writeTx(h.db, (tx) => decide(tx, randomUUID(), 'discarded', 'u1', T0))).toBe(
      false,
    );

    // resetRunning: every running row back to queued, its start forgotten; nothing else moves.
    const before = await allRows(h);
    expect(await writeTx(h.db, (tx) => resetRunning(tx))).toBe(1);
    const after = await allRows(h);
    expect(after.find((row) => row.id === running.id)).toMatchObject({
      state: 'queued',
      startedAt: null,
    });
    expect(after.filter((row) => row.id !== running.id)).toEqual(
      before.filter((row) => row.id !== running.id),
    );
    expect(await writeTx(h.db, (tx) => resetRunning(tx))).toBe(0);
    // Requeued, it can be claimed again.
    expect(await writeTx(h.db, (tx) => claim(tx, running.id, at(MINUTE)))).toBe(true);
  });

  it('run now marks queued rows, and a named running one', async () => {
    const h = await seeded();
    const [r1, r2, r3] = (await queue(h, ['3.1.1', '3.1.2', '3.1.3'], T0)).queued as [
      AiDraftRow,
      AiDraftRow,
      AiDraftRow,
    ];
    const other = await queueOne(h, '3.1.1', T0, { assessmentId: 'a2' });
    await writeTx(h.db, (tx) => claim(tx, r3.id, T0));
    const waiting = await draftedRow(h, '3.1.4', T0);

    // The whole assessment: its queued rows only, not a running, drafted or other assessment's.
    expect(await writeTx(h.db, (tx) => setRunNow(tx, 'a1'))).toBe(2);
    expect((await rowOf(h, r1.id))?.runNow).toBe(true);
    expect((await rowOf(h, r2.id))?.runNow).toBe(true);
    expect((await rowOf(h, r3.id))?.runNow).toBe(false);
    expect((await rowOf(h, waiting.id))?.runNow).toBe(false);
    expect((await rowOf(h, other.id))?.runNow).toBe(false);
    // One requirement ("Draft this one"): its queued or running row, already marked or not.
    expect(await writeTx(h.db, (tx) => setRunNow(tx, 'a1', '3.1.3'))).toBe(1);
    expect(await rowOf(h, r3.id)).toMatchObject({ state: 'running', runNow: true });
    expect(await writeTx(h.db, (tx) => setRunNow(tx, 'a1', '3.1.1'))).toBe(1);
    // A drafted row, or a requirement with no open row, counts 0 and changes nothing.
    expect(await writeTx(h.db, (tx) => setRunNow(tx, 'a1', '3.1.4'))).toBe(0);
    expect((await rowOf(h, waiting.id))?.runNow).toBe(false);
    expect(await writeTx(h.db, (tx) => setRunNow(tx, 'a1', '3.9.9'))).toBe(0);
    expect((await rowOf(h, other.id))?.runNow).toBe(false);
    // A marked running row that a stop puts back stays marked: it may still run outside the hours.
    await writeTx(h.db, (tx) => resetRunning(tx));
    expect(await rowOf(h, r3.id)).toMatchObject({ state: 'queued', runNow: true });
  });

  it('the next job and the list', async () => {
    const h = await seeded();
    const inside = { hour: 19, quietHours: AI_DEFAULT_QUIET_HOURS };
    const outside = { hour: 18, quietHours: AI_DEFAULT_QUIET_HOURS };
    const next = (window: { hour: number; quietHours: QuietHours }) =>
      nextQueued(h.db, window).then((row) => row?.requirementId ?? null);

    // Nothing queued: nothing next.
    expect(await next(inside)).toBeNull();

    // 3.1.3 is oldest; 3.1.1 and 3.1.2, queued one at a time at the same moment, tie on time, so
    // the id breaks the tie.
    const old = await queueOne(h, '3.1.3', T0);
    const tied = [await queueOne(h, '3.1.1', at(MINUTE)), await queueOne(h, '3.1.2', at(MINUTE))];
    const [firstTied, secondTied] = [...tied].sort((x, y) => (x.id < y.id ? -1 : 1)) as [
      AiDraftRow,
      AiDraftRow,
    ];
    const late = await queueOne(h, '3.1.4', at(2 * MINUTE), { runNow: true });
    const elsewhere = await queueOne(h, '3.1.5', at(-MINUTE), { assessmentId: 'a2' });

    // Inside the quiet hours: the oldest queued row, whatever its assessment.
    expect(await next(inside)).toBe('3.1.5');
    await writeTx(h.db, (tx) => decide(tx, elsewhere.id, 'discarded', 'u1', T0));
    expect(await next(inside)).toBe('3.1.3');
    expect(await next({ hour: 5, quietHours: AI_DEFAULT_QUIET_HOURS })).toBe('3.1.3');
    // Outside them: only a run-now row, even though older rows wait.
    expect(await next(outside)).toBe('3.1.4');
    expect(await next({ hour: 6, quietHours: AI_DEFAULT_QUIET_HOURS })).toBe('3.1.4');
    // A window that doesn't cross midnight: 1 to 5.
    const early = { startHour: 1, endHour: 5 };
    expect(await next({ hour: 1, quietHours: early })).toBe('3.1.3');
    expect(await next({ hour: 5, quietHours: early })).toBe('3.1.4');
    // How many more could run now, beside a given row.
    expect(await countQueuedAfter(h.db, old.id, inside)).toBe(3);
    expect(await countQueuedAfter(h.db, old.id, outside)).toBe(1);
    expect(await countQueuedAfter(h.db, late.id, outside)).toBe(0);

    // Claimed, a row is no longer next; running and drafted rows are never next.
    await writeTx(h.db, (tx) => claim(tx, old.id, T0));
    expect(await next(inside)).toBe(firstTied.requirementId);
    expect(await countQueuedAfter(h.db, old.id, inside)).toBe(3);
    await writeTx(h.db, (tx) => claim(tx, firstTied.id, T0));
    await writeTx(h.db, (tx) => finishDrafted(tx, firstTied.id, { ...drafted, at: T0 }));
    expect(await next(inside)).toBe(secondTied.requirementId);
    await writeTx(h.db, (tx) => claim(tx, late.id, T0));
    expect(await next(outside)).toBeNull();
    expect(await countQueuedAfter(h.db, late.id, outside)).toBe(0);

    // The list: queued, running, drafted and failed rows of one assessment, by time then id.
    await writeTx(h.db, (tx) => finishFailed(tx, late.id, { failure: 'stopped', at: T0 }));
    const accepted = await draftedRow(h, '3.1.6', at(-2 * MINUTE));
    await writeTx(h.db, (tx) => decide(tx, accepted.id, 'accepted', 'u1', T0));
    const discarded = await queueOne(h, '3.1.7', at(-2 * MINUTE));
    await writeTx(h.db, (tx) => decide(tx, discarded.id, 'discarded', 'u1', T0));
    const listed = await listDrafts(h.db, 'a1');
    expect(listed.map((row) => [row.requirementId, row.state])).toEqual([
      ['3.1.3', 'running'],
      [firstTied.requirementId, 'drafted'],
      [secondTied.requirementId, 'queued'],
      ['3.1.4', 'failed'],
    ]);
    // One requirement's rows, failed ones included, oldest first.
    const retry = await queueOne(h, '3.1.4', at(3 * MINUTE));
    expect((await listDrafts(h.db, 'a1', { requirementId: '3.1.4' })).map((row) => row.id)).toEqual(
      [late.id, retry.id],
    );
    expect(await listDrafts(h.db, 'a1', { requirementId: '3.1.6' })).toEqual([]);
    expect(await listDrafts(h.db, 'a2')).toEqual([]);
    expect(await listDrafts(h.db, 'a9')).toEqual([]);
  });

  it('a batch lists and runs in the order asked', async () => {
    const h = await seeded();
    const inside = { hour: 19, quietHours: AI_DEFAULT_QUIET_HOURS };
    // Asked in catalog order, and again in another order on a1's second batch: each row is
    // stamped 1 ms after the one before, so the ids never decide.
    const asked = ['3.1.1', '3.1.2', '3.1.3', '3.1.4', '3.1.5', '3.1.6', '3.1.7', '3.1.8'];
    const batch = (await queue(h, asked, T0)).queued;
    expect(batch.map((row) => row.queuedAt)).toEqual(asked.map((_, i) => at(i).toISOString()));
    const later = (await queue(h, ['3.1.20', '3.1.10', '3.1.9'], at(MINUTE))).queued;
    expect(later.map((row) => row.queuedAt)).toEqual(
      [0, 1, 2].map((i) => at(MINUTE + i).toISOString()),
    );

    const order = [...asked, '3.1.20', '3.1.10', '3.1.9'];
    expect((await listDrafts(h.db, 'a1')).map((row) => row.requirementId)).toEqual(order);
    // The jobs take them in the same order.
    const ran: string[] = [];
    for (
      let row = await nextQueued(h.db, inside);
      row !== null;
      row = await nextQueued(h.db, inside)
    ) {
      ran.push(row.requirementId);
      const { id } = row;
      expect(await writeTx(h.db, (tx) => claim(tx, id, T0))).toBe(true);
    }
    expect(ran).toEqual(order);
    // Requirements already open aren't stamped: the new ones keep the asked order among them.
    const failing = batch[1]?.id ?? '';
    expect(
      await writeTx(h.db, (tx) => finishFailed(tx, failing, { failure: 'stopped', at: T0 })),
    ).toBe(true);
    const mixed = await queue(h, ['3.1.1', '3.1.2', '3.1.3'], at(2 * MINUTE));
    expect(mixed.alreadyOpen).toEqual(['3.1.1', '3.1.3']);
    expect(mixed.queued.map((row) => [row.requirementId, row.queuedAt])).toEqual([
      ['3.1.2', at(2 * MINUTE).toISOString()],
    ]);
  });

  it('discarded drafts go after 30 days', async () => {
    const h = await seeded();
    expect(DISCARDED_KEEP_MS).toBe(30 * DAY);
    const decidedAt = at(MINUTE);
    const now = new Date(decidedAt.getTime() + DISCARDED_KEEP_MS);

    const discardedRow = async (requirementId: string, when: Date) => {
      const row = await queueOne(h, requirementId, T0);
      await writeTx(h.db, (tx) => decide(tx, row.id, 'discarded', 'u1', when));
      return row.id;
    };
    const exactly = await discardedRow('3.1.1', decidedAt);
    const younger = await discardedRow('3.1.2', at(MINUTE + 1));
    const older = await discardedRow('3.1.3', at(-DAY));
    const accepted = await draftedRow(h, '3.1.4', T0);
    await writeTx(h.db, (tx) => decide(tx, accepted.id, 'accepted', 'u1', at(-60 * DAY)));
    const failed = await failedRow(h, '3.1.5', at(-60 * DAY));
    const queued = await queueOne(h, '3.1.6', at(-60 * DAY));

    // Nothing is old enough two days early.
    expect(await writeTx(h.db, (tx) => purgeDiscarded(tx, at(28 * DAY)))).toBe(0);
    // At 30 days: the one decided exactly then and the older one go; 1 ms younger stays.
    expect(await writeTx(h.db, (tx) => purgeDiscarded(tx, now))).toBe(2);
    const left = (await allRows(h)).map((row) => row.id).sort();
    expect(left).toEqual([younger, accepted.id, failed.id, queued.id].sort());
    expect(left).not.toContain(exactly);
    expect(left).not.toContain(older);
    // A millisecond later the younger one goes too; accepted, failed and queued rows never do.
    expect(await writeTx(h.db, (tx) => purgeDiscarded(tx, new Date(now.getTime() + 1)))).toBe(1);
    expect(await writeTx(h.db, (tx) => purgeDiscarded(tx, at(10_000 * DAY)))).toBe(0);
    expect((await allRows(h)).map((row) => row.id).sort()).toEqual(
      [accepted.id, failed.id, queued.id].sort(),
    );
  });

  it('a purge that deletes drafts is audited once, by the system, without their text', async () => {
    const h = await seeded();
    const PURGED = 'ssp.ai_drafts_purged';
    const discardedAt = at(3 * MINUTE);
    // Two discarded drafts with text (one on each assessment), and a failed one discarded with
    // its message; a fourth is discarded a millisecond later.
    const first = await draftedRow(h, '3.1.1', T0);
    const second = await queueOne(h, '3.1.2', T0, { assessmentId: 'a2' });
    await writeTx(h.db, (tx) => claim(tx, second.id, at(MINUTE)));
    await writeTx(h.db, (tx) =>
      finishDrafted(tx, second.id, { ...drafted, text: 'Badges open the doors.', at: at(MINUTE) }),
    );
    const failed = await failedRow(h, '3.1.3', T0);
    const young = await draftedRow(h, '3.1.4', T0);
    for (const row of [first, second, failed]) {
      await writeTx(h.db, (tx) => decide(tx, row.id, 'discarded', 'u1', discardedAt));
    }
    await writeTx(h.db, (tx) => decide(tx, young.id, 'discarded', 'u2', at(3 * MINUTE + 1)));

    // A purge that deletes nothing writes nothing.
    expect(await writeTx(h.db, (tx) => purgeDiscarded(tx, at(28 * DAY)))).toBe(0);
    expect(await h.db.select().from(auditEvent)).toEqual([]);

    // Three go at once: one event, by no user, on no assessment, with the count and the cutoff.
    const now = new Date(discardedAt.getTime() + DISCARDED_KEEP_MS);
    expect(await writeTx(h.db, (tx) => purgeDiscarded(tx, now))).toBe(3);
    const events = await eventsOf(h, PURGED);
    expect(events).toHaveLength(1);
    const [event] = events;
    expect(event).toMatchObject({
      at: now.toISOString(),
      actorUserId: null,
      assessmentId: null,
      action: PURGED,
      entityType: 'ssp_ai_draft',
      entityId: 'purge',
      before: null,
      requestId: null,
    });
    // The cutoff is `now` less 30 days: the moment the three were discarded.
    expect(JSON.parse(event?.after ?? 'null')).toEqual({
      count: 3,
      cutoff: discardedAt.toISOString(),
    });
    // It joins the hash chain, and holds no draft's text, failure, requirement or id.
    expect(event?.hash).toMatch(/^[0-9a-f]{64}$/);
    const stored = JSON.stringify(await h.db.select().from(auditEvent));
    for (const secret of [
      drafted.text,
      'Badges open the doors.',
      "Ollama isn't running",
      '3.1.1',
      first.id,
      second.id,
      failed.id,
    ]) {
      expect(stored).not.toContain(secret);
    }
    // Only the purge wrote an event here.
    expect(await h.db.select().from(auditEvent)).toHaveLength(1);

    // Again at once: nothing left to delete, so nothing more is written.
    expect(await writeTx(h.db, (tx) => purgeDiscarded(tx, now))).toBe(0);
    expect(await eventsOf(h, PURGED)).toHaveLength(1);

    // A millisecond later the young one goes: its own event, counting one.
    const later = new Date(now.getTime() + 1);
    expect(await writeTx(h.db, (tx) => purgeDiscarded(tx, later))).toBe(1);
    const after = (await eventsOf(h, PURGED)).map(
      (row) => JSON.parse(row.after ?? 'null') as unknown,
    );
    expect(after).toEqual([
      { count: 3, cutoff: discardedAt.toISOString() },
      { count: 1, cutoff: new Date(later.getTime() - DISCARDED_KEEP_MS).toISOString() },
    ]);
    expect(await allRows(h)).toEqual([]);
  });
});
