import { asc, eq } from 'drizzle-orm';
import type { LightMyRequestResponse } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { docxText } from '../../../ssp/testing/docx-text';
import { claim, finishDrafted } from '../../ai/store';
import {
  AI_DEFAULT_MODEL,
  AI_DEFAULT_QUIET_HOURS,
  AI_DRAFTS_URL,
  aiDraftListResponseSchema,
} from '../../contract';
import { writeTx } from '../../db';
import { opsSettings, sspAiDraft } from '../../db/tables';
import { createHarness, type Client, type Harness } from '../../testing/harness';
import { suiteTempDir } from '../../testing/temp-dir';

// A draft waiting for review is the AI's text, not the shop's: it stays out of the SSP export
// and the pre-export check until a person accepts it.

const tempDir = suiteTempDir();
const REQUIREMENT = 'AC.L2-3.1.1';
/** Words nothing else in an SSP holds, so finding them means the draft's text got in. */
const WAITING_TEXT = 'Quokka badges open the quarterdeck door for listed users only.';

const harnesses: Harness[] = [];
afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.close();
});

function ok(response: LightMyRequestResponse, status = 200): LightMyRequestResponse {
  expect(response.statusCode, response.body).toBe(status);
  return response;
}

async function exportText(client: Client): Promise<string> {
  const response = ok(await client.get('/api/ssp/export'));
  return docxText(new Uint8Array(response.rawPayload));
}

async function lintBody(client: Client): Promise<string> {
  return ok(await client.get('/api/ssp/lint')).body;
}

/** An installed app with AI stored on, its admin, and `REQUIREMENT`'s first objective Met. */
async function world(): Promise<{ h: Harness; admin: Client }> {
  const h = await createHarness({
    env: { INSTALLED: 'true', RAMPART_DATA_DIR: tempDir('export') },
  });
  harnesses.push(h);
  const admin = await h.setupAdmin();
  const by = admin.user?.id ?? '';
  const at = h.clock.now().toISOString();
  await h.db.insert(opsSettings).values({
    key: 'ai',
    value: JSON.stringify({
      on: true,
      quietHours: AI_DEFAULT_QUIET_HOURS,
      model: AI_DEFAULT_MODEL,
      changedAt: at,
      changedBy: by,
    }),
    updatedBy: by,
    updatedAt: at,
  });
  ok(
    await admin.put(`/api/assessment/objectives/${encodeURIComponent('3.1.1[a]')}`, {
      status: 'met',
      note: null,
    }),
  );
  return { h, admin };
}

describe('a waiting draft stays out of the SSP', () => {
  it("a waiting draft's text is in neither the export nor the pre-export check", async () => {
    const { h, admin } = await world();
    ok(await admin.post(`${AI_DRAFTS_URL}/requirements/${REQUIREMENT}`));
    const [row] = await h.db
      .select()
      .from(sspAiDraft)
      .where(eq(sspAiDraft.requirementId, REQUIREMENT))
      .orderBy(asc(sspAiDraft.queuedAt), asc(sspAiDraft.id));
    if (row === undefined) throw new Error('no draft queued');
    await writeTx(h.db, (tx) => claim(tx, row.id, h.clock.now()));
    await writeTx(h.db, (tx) =>
      finishDrafted(tx, row.id, {
        text: WAITING_TEXT,
        model: AI_DEFAULT_MODEL,
        promptVersion: 'ssp-draft-2',
        rubric: {
          present_tense: { ok: true, detail: '' },
          objectives_addressed: { ok: true, detail: '' },
          no_invented_names: { ok: true, detail: '' },
          under_300_words: { ok: true, detail: '' },
          no_markup: { ok: true, detail: '' },
          matches_statuses: { ok: true, detail: '' },
          no_copied_help: { ok: true, detail: '' },
          score: 7,
          pass: true,
        },
        at: h.clock.now(),
      }),
    );
    // It waits in the review queue...
    const { drafts } = aiDraftListResponseSchema.parse(ok(await admin.get(AI_DRAFTS_URL)).json());
    expect(drafts).toMatchObject([{ id: row.id, state: 'drafted', text: WAITING_TEXT }]);

    // ...and nowhere in the SSP: the export and the pre-export check don't hold it.
    expect(await exportText(admin)).not.toContain('Quokka');
    expect(await lintBody(admin)).not.toContain('Quokka');

    // Accepted, it is the statement, and both read it: the checks above could have found it.
    ok(await admin.post(`${AI_DRAFTS_URL}/${row.id}/accept`, { text: WAITING_TEXT }));
    expect(await exportText(admin)).toContain(WAITING_TEXT);
  });
});
