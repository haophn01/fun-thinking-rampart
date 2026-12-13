import { createHash, randomUUID } from 'node:crypto';
import { asc, eq } from 'drizzle-orm';
import type { LightMyRequestResponse } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import {
  BLOCKED_FILES_URL,
  REFUSED_UPLOADS_URL,
  VIRUS_CHECK_URL,
  blockedFilesResponseSchema,
  errorEnvelopeSchema,
  refusedUploadResponseSchema,
  refusedUploadReviewedUrl,
  refusedUploadsResponseSchema,
  virusCheckResponseSchema,
} from '../contract';
import { writeTx } from '../db';
import { auditEvent, opsSettings, refusedUpload } from '../db/tables';
import { ROUTE_MATRIX } from '../security/route-matrix';
import { ADMIN } from '../testing/fixtures';
import { createHarness, type Client, type Harness } from '../testing/harness';
import { insertRefused, recordScan, type RefusedUploadInput } from '../uploads/scan-store';
import { VIRUS_CHECK_ROUTE_MATRIX } from './virus-check-matrix';

// The virus check api: the admin's "refuse uploads no antivirus can check" setting, the list of
// uploads the PC's antivirus refused (marked reviewed once), and the stored files it later found
// a threat in. Every route is an admin's.

const harnesses: Harness[] = [];
afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.close();
});

const CONTRIBUTOR = {
  email: 'contributor@example.com',
  displayName: 'Cora Contributor',
  role: 'contributor',
  password: 'contributor password 1',
};

/** An app with its admin (Ada Admin) and a signed-in contributor. */
async function world() {
  const h = await createHarness();
  harnesses.push(h);
  const admin = await h.setupAdmin();
  const added = await admin.post('/api/users', CONTRIBUTOR);
  expect(added.statusCode, added.body).toBe(201);
  const contributor = await h.signIn(CONTRIBUTOR.email, CONTRIBUTOR.password);
  return { h, admin, contributor };
}

const codeOf = (response: LightMyRequestResponse) =>
  errorEnvelopeSchema.parse(JSON.parse(response.body)).error.code;

const idOf = (client: Client): string => {
  const id = client.user?.id;
  if (id === undefined) throw new Error('the client has no user');
  return id;
};

async function ok(response: Promise<LightMyRequestResponse>, status = 200) {
  const answered = await response;
  expect(answered.statusCode, answered.body).toBe(status);
  return answered.json<unknown>();
}

async function eventsOf(h: Harness, action: string) {
  const rows = await h.db.select().from(auditEvent).orderBy(asc(auditEvent.id));
  return rows.filter((row) => row.action === action);
}

const json = (text: string | null): unknown => (text === null ? null : JSON.parse(text));

async function newEvidence(admin: Client, title: string): Promise<string> {
  const body = (await ok(
    admin.post('/api/evidence', { title, description: null, containsCui: false }),
    201,
  )) as { item: { id: string } };
  return body.item.id;
}

async function newPolicy(admin: Client, title: string): Promise<string> {
  const body = (await ok(admin.post('/api/policies', { title, description: null }), 201)) as {
    item: { id: string };
  };
  return body.item.id;
}

const sha = (text: string) => createHash('sha256').update(text).digest('hex');

/** Records a refused upload straight into the store, as the upload path will. */
async function refuse(h: Harness, input: Partial<RefusedUploadInput> & { uploadedBy: string }) {
  return writeTx(h.db, (tx) =>
    insertRefused(tx, {
      fileName: 'invoice.pdf',
      sha256: sha('invoice'),
      size: 1234,
      threat: 'Malware found',
      antivirus: 'Norton Security',
      place: 'evidence',
      itemId: 'no-such-item',
      uploadedAt: h.clock.now(),
      ...input,
    }),
  );
}

// ---------- the setting ----------

describe('the setting is an admin’s', () => {
  it('an admin reads it, turns it on with one event, and a repeat writes none', async () => {
    const { h, admin } = await world();
    const adminId = idOf(admin);

    // Never set: off, with no time.
    expect(virusCheckResponseSchema.parse(await ok(admin.get(VIRUS_CHECK_URL)))).toEqual({
      refuseUnavailable: false,
      changedAt: null,
    });
    // Turning off what is already off changes nothing: no row, no event.
    expect(await ok(admin.put(VIRUS_CHECK_URL, { refuseUnavailable: false }))).toEqual({
      refuseUnavailable: false,
      changedAt: null,
    });
    expect(await h.db.select().from(opsSettings).where(eq(opsSettings.key, 'virusCheck'))).toEqual(
      [],
    );
    expect(await eventsOf(h, 'ops.virus_check_changed')).toEqual([]);

    const onAt = h.clock.now().toISOString();
    expect(await ok(admin.put(VIRUS_CHECK_URL, { refuseUnavailable: true }))).toEqual({
      refuseUnavailable: true,
      changedAt: onAt,
    });
    const [turnedOn, ...more] = await eventsOf(h, 'ops.virus_check_changed');
    expect(more).toEqual([]);
    expect(turnedOn).toMatchObject({
      actorUserId: adminId,
      entityType: 'ops_settings',
      entityId: 'virusCheck',
    });
    expect(json(turnedOn?.before ?? null)).toBeNull();
    expect(json(turnedOn?.after ?? null)).toEqual({
      refuseUnavailable: true,
      changedAt: onAt,
      changedBy: adminId,
    });

    // A repeat later keeps the first time and writes nothing.
    h.clock.advance(60_000);
    expect(await ok(admin.put(VIRUS_CHECK_URL, { refuseUnavailable: true }))).toEqual({
      refuseUnavailable: true,
      changedAt: onAt,
    });
    expect(await eventsOf(h, 'ops.virus_check_changed')).toHaveLength(1);

    // It is kept across a restart.
    const reopened = await h.reopen();
    harnesses.push(reopened);
    const again = await reopened.signIn(ADMIN.email, ADMIN.password);
    expect(await ok(again.get(VIRUS_CHECK_URL))).toEqual({
      refuseUnavailable: true,
      changedAt: onAt,
    });

    // Turning it off is a second event, from on to off.
    const offAt = reopened.clock.now().toISOString();
    expect(await ok(again.put(VIRUS_CHECK_URL, { refuseUnavailable: false }))).toEqual({
      refuseUnavailable: false,
      changedAt: offAt,
    });
    const changes = await eventsOf(reopened, 'ops.virus_check_changed');
    expect(changes).toHaveLength(2);
    expect(json(changes[1]?.before ?? null)).toEqual({
      refuseUnavailable: true,
      changedAt: onAt,
      changedBy: adminId,
    });
  });

  it('two admins turning it on at once write one event', async () => {
    const { h, admin } = await world();
    const answers = await Promise.all(
      Array.from({ length: 4 }, () => admin.put(VIRUS_CHECK_URL, { refuseUnavailable: true })),
    );
    for (const answer of answers) expect(answer.statusCode, answer.body).toBe(200);
    expect(await eventsOf(h, 'ops.virus_check_changed')).toHaveLength(1);
  });

  it('a stored value that can’t be read is off', async () => {
    const { h, admin } = await world();
    await h.db.insert(opsSettings).values({
      key: 'virusCheck',
      value: JSON.stringify({ refuseUnavailable: 'yes' }),
      updatedBy: idOf(admin),
      updatedAt: h.clock.now().toISOString(),
    });
    expect(await ok(admin.get(VIRUS_CHECK_URL))).toEqual({
      refuseUnavailable: false,
      changedAt: null,
    });
    // Turning it on over the unreadable value stores a readable one.
    const at = h.clock.now().toISOString();
    expect(await ok(admin.put(VIRUS_CHECK_URL, { refuseUnavailable: true }))).toEqual({
      refuseUnavailable: true,
      changedAt: at,
    });
    expect(await ok(admin.get(VIRUS_CHECK_URL))).toEqual({
      refuseUnavailable: true,
      changedAt: at,
    });
  });

  it('a bad body is 400 and changes nothing', async () => {
    const { h, admin } = await world();
    for (const body of [
      {},
      { refuseUnavailable: 'true' },
      { refuseUnavailable: 1 },
      { refuseUnavailable: null },
      { refuseUnavailable: true, changedBy: 'someone' },
      [true],
    ]) {
      const response = await admin.put(VIRUS_CHECK_URL, body);
      expect(response.statusCode, JSON.stringify(body)).toBe(400);
      expect(codeOf(response)).toBe('validation_failed');
    }
    expect(await eventsOf(h, 'ops.virus_check_changed')).toEqual([]);
    expect(await ok(admin.get(VIRUS_CHECK_URL))).toEqual({
      refuseUnavailable: false,
      changedAt: null,
    });
  });

  it('a contributor gets 403 on all five routes, and nothing changes', async () => {
    const { h, admin, contributor } = await world();
    const upload = await refuse(h, { uploadedBy: idOf(admin) });
    const attempts: [string, () => Promise<LightMyRequestResponse>][] = [
      ['GET setting', () => contributor.get(VIRUS_CHECK_URL)],
      ['PUT setting', () => contributor.put(VIRUS_CHECK_URL, { refuseUnavailable: true })],
      ['GET refused', () => contributor.get(REFUSED_UPLOADS_URL)],
      ['POST reviewed', () => contributor.post(refusedUploadReviewedUrl(upload.id))],
      ['GET blocked', () => contributor.get(BLOCKED_FILES_URL)],
    ];
    for (const [name, attempt] of attempts) {
      const response = await attempt();
      expect(response.statusCode, name).toBe(403);
      expect(codeOf(response), name).toBe('forbidden');
    }
    expect(await ok(admin.get(VIRUS_CHECK_URL))).toEqual({
      refuseUnavailable: false,
      changedAt: null,
    });
    const [row] = await h.db.select().from(refusedUpload).where(eq(refusedUpload.id, upload.id));
    expect(row?.reviewedAt).toBeNull();
  });

  it('the five routes are in the access matrix as an admin’s', () => {
    expect(Object.keys(VIRUS_CHECK_ROUTE_MATRIX).sort()).toEqual([
      'GET /api/ops/blocked-files',
      'GET /api/ops/refused-uploads',
      'GET /api/ops/virus-check',
      'POST /api/ops/refused-uploads/:id/reviewed',
      'PUT /api/ops/virus-check',
    ]);
    for (const [route, entry] of Object.entries(VIRUS_CHECK_ROUTE_MATRIX)) {
      expect(entry.access, route).toBe('admin');
      expect(ROUTE_MATRIX[route], route).toBe(entry);
    }
  });
});

// ---------- refused uploads ----------

const REFUSED_KEYS = [
  'antivirus',
  'fileName',
  'id',
  'itemId',
  'itemTitle',
  'place',
  'reviewedAt',
  'reviewedBy',
  'sha256',
  'size',
  'threat',
  'uploadedAt',
  'uploadedBy',
];

describe('the refused uploads list', () => {
  it('is empty before anything is refused', async () => {
    const { admin } = await world();
    expect(await ok(admin.get(REFUSED_UPLOADS_URL))).toEqual({ uploads: [] });
  });

  it('is newest first, with the uploader’s name and item title, and holds no bytes', async () => {
    const { h, admin, contributor } = await world();
    const evidenceId = await newEvidence(admin, 'Badge logs');
    const policyId = await newPolicy(admin, 'Access control policy');
    const t0 = h.clock.now();
    const at = (minutes: number) => new Date(t0.getTime() + minutes * 60_000);

    const oldest = await refuse(h, {
      uploadedBy: idOf(admin),
      itemId: evidenceId,
      fileName: 'badge-export.csv',
      uploadedAt: at(0),
    });
    const policyOne = await refuse(h, {
      uploadedBy: idOf(contributor),
      place: 'policy',
      itemId: policyId,
      fileName: 'policy.docx',
      threat: "Blocked by your antivirus's policy",
      antivirus: null,
      size: 25 * 1024 * 1024,
      uploadedAt: at(5),
    });
    // Two at the same moment come out by id.
    const sameA = await refuse(h, {
      uploadedBy: idOf(contributor),
      itemId: evidenceId,
      uploadedAt: at(10),
    });
    const sameB = await refuse(h, {
      uploadedBy: idOf(admin),
      itemId: evidenceId,
      uploadedAt: at(10),
    });
    // An evidence id on a policy upload names no policy: the title is empty, not the evidence's.
    const mismatched = await refuse(h, {
      uploadedBy: idOf(admin),
      place: 'policy',
      itemId: evidenceId,
      uploadedAt: at(1),
    });

    const response = await admin.get(REFUSED_UPLOADS_URL);
    expect(response.statusCode, response.body).toBe(200);
    const raw = response.json<{ uploads: Record<string, unknown>[] }>();
    for (const upload of raw.uploads) expect(Object.keys(upload).sort()).toEqual(REFUSED_KEYS);
    const { uploads } = refusedUploadsResponseSchema.parse(raw);

    const sameMoment = [sameA.id, sameB.id].sort();
    expect(uploads.map((u) => u.id)).toEqual([
      ...sameMoment,
      policyOne.id,
      mismatched.id,
      oldest.id,
    ]);
    expect(uploads.find((u) => u.id === policyOne.id)).toEqual({
      id: policyOne.id,
      fileName: 'policy.docx',
      sha256: sha('invoice'),
      size: 25 * 1024 * 1024,
      threat: "Blocked by your antivirus's policy",
      antivirus: null,
      place: 'policy',
      itemId: policyId,
      itemTitle: 'Access control policy',
      uploadedBy: { id: idOf(contributor), displayName: 'Cora Contributor' },
      uploadedAt: at(5).toISOString(),
      reviewedAt: null,
      reviewedBy: null,
    });
    expect(uploads.find((u) => u.id === oldest.id)).toMatchObject({
      itemTitle: 'Badge logs',
      antivirus: 'Norton Security',
      uploadedBy: { id: idOf(admin), displayName: 'Ada Admin' },
    });
    expect(uploads.find((u) => u.id === mismatched.id)?.itemTitle).toBe('');
  });

  it('an upload for an item that no longer exists lists with an empty title', async () => {
    const { h, admin } = await world();
    const gone = await refuse(h, { uploadedBy: idOf(admin), itemId: randomUUID() });
    const { uploads } = refusedUploadsResponseSchema.parse(
      await ok(admin.get(REFUSED_UPLOADS_URL)),
    );
    expect(uploads).toEqual([expect.objectContaining({ id: gone.id, itemTitle: '' })]);
  });

  it('a 255-character file name lists whole', async () => {
    const { h, admin } = await world();
    const fileName = `${'n'.repeat(251)}.pdf`;
    await refuse(h, { uploadedBy: idOf(admin), fileName });
    const { uploads } = refusedUploadsResponseSchema.parse(
      await ok(admin.get(REFUSED_UPLOADS_URL)),
    );
    expect(uploads[0]?.fileName).toBe(fileName);
  });
});

// ---------- marking reviewed ----------

describe('marking a refusal reviewed', () => {
  it('records one event; a second answers 200 unchanged with no event', async () => {
    const { h, admin, contributor } = await world();
    const evidenceId = await newEvidence(admin, 'Badge logs');
    const upload = await refuse(h, { uploadedBy: idOf(contributor), itemId: evidenceId });
    const other = await refuse(h, { uploadedBy: idOf(contributor), itemId: evidenceId });
    h.clock.advance(5 * 60_000);
    const reviewedAt = h.clock.now().toISOString();

    const first = refusedUploadResponseSchema.parse(
      await ok(admin.post(refusedUploadReviewedUrl(upload.id))),
    );
    expect(first.upload).toEqual({
      ...upload,
      itemTitle: 'Badge logs',
      reviewedAt,
      reviewedBy: { id: idOf(admin), displayName: 'Ada Admin' },
    });
    const events = await eventsOf(h, 'upload.refusal_reviewed');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      actorUserId: idOf(admin),
      entityType: 'refused_upload',
      entityId: upload.id,
    });
    expect(json(events[0]?.before ?? null)).toEqual({ reviewedAt: null, reviewedBy: null });
    expect(json(events[0]?.after ?? null)).toEqual({ reviewedAt, reviewedBy: idOf(admin) });

    // Later, again: the same answer, the first review kept, and no second event.
    h.clock.advance(60_000);
    const second = refusedUploadResponseSchema.parse(
      await ok(admin.post(refusedUploadReviewedUrl(upload.id))),
    );
    expect(second).toEqual(first);
    expect(await eventsOf(h, 'upload.refusal_reviewed')).toHaveLength(1);

    // The list shows it reviewed, and the other one still not.
    const { uploads } = refusedUploadsResponseSchema.parse(
      await ok(admin.get(REFUSED_UPLOADS_URL)),
    );
    expect(uploads.find((u) => u.id === upload.id)?.reviewedAt).toBe(reviewedAt);
    expect(uploads.find((u) => u.id === other.id)?.reviewedAt).toBeNull();

    const verify = (await ok(admin.get('/api/audit/verify'))) as { ok: boolean };
    expect(verify.ok).toBe(true);
  });

  it('an unknown id is 404, a uuid or not, and writes nothing', async () => {
    const { h, admin } = await world();
    // The route answers a known id, so the 404s below are the id's, not a missing route's.
    const known = await refuse(h, { uploadedBy: idOf(admin) });
    await ok(admin.post(refusedUploadReviewedUrl(known.id)));
    const before = await eventsOf(h, 'upload.refusal_reviewed');
    expect(before).toHaveLength(1);
    for (const id of [randomUUID(), 'not-a-uuid', '00000000-0000-0000-0000-000000000000']) {
      const response = await admin.post(refusedUploadReviewedUrl(id));
      expect(response.statusCode, id).toBe(404);
      expect(codeOf(response), id).toBe('not_found');
      expect(response.body, id).not.toContain('No route');
    }
    expect(await eventsOf(h, 'upload.refusal_reviewed')).toEqual(before);
  });
});

// ---------- blocked files ----------

describe('the blocked files', () => {
  it('none while no file has a threat', async () => {
    const { h, admin } = await world();
    const evidenceId = await newEvidence(admin, 'Badge logs');
    const bytes = new TextEncoder().encode('a clean file');
    await ok(admin.upload(`/api/evidence/${evidenceId}/versions`, bytes, 'clean.txt'), 201);
    await writeTx(h.db, (tx) =>
      recordScan(tx, {
        sha256: sha('a clean file'),
        state: 'clean',
        antivirus: 'Norton Security',
        threat: null,
        at: h.clock.now(),
      }),
    );
    expect(await ok(admin.get(BLOCKED_FILES_URL))).toEqual({ files: [] });
  });

  it('lists each threat file with every evidence and policy use', async () => {
    const { h, admin } = await world();
    const badgeId = await newEvidence(admin, 'Badge logs');
    const scansId = await newEvidence(admin, 'Scan results');
    const policyId = await newPolicy(admin, 'Access control policy');
    const bad = new TextEncoder().encode('a file found with a threat later');
    const fine = new TextEncoder().encode('a file still clean');
    await ok(admin.upload(`/api/evidence/${badgeId}/versions`, fine, 'fine.txt'), 201);
    await ok(admin.upload(`/api/evidence/${badgeId}/versions`, bad, 'badge-v2.txt'), 201);
    await ok(admin.upload(`/api/evidence/${scansId}/versions`, bad, 'scan.txt'), 201);
    await ok(admin.upload(`/api/policies/${policyId}/versions`, bad, 'policy.txt'), 201);
    const badSha = sha('a file found with a threat later');
    const orphanSha = 'f'.repeat(64);
    const checkedAt = h.clock.now();
    await writeTx(h.db, async (tx) => {
      await recordScan(tx, {
        sha256: badSha,
        state: 'threat',
        antivirus: 'Windows Security',
        threat: 'Malware found',
        at: checkedAt,
      });
      await recordScan(tx, {
        sha256: sha('a file still clean'),
        state: 'clean',
        antivirus: 'Windows Security',
        threat: null,
        at: checkedAt,
      });
      // A threat record whose file no version holds any more still lists, with no use.
      await recordScan(tx, {
        sha256: orphanSha,
        state: 'threat',
        antivirus: null,
        threat: "Blocked by your antivirus's policy",
        at: checkedAt,
      });
    });

    const { files } = blockedFilesResponseSchema.parse(await ok(admin.get(BLOCKED_FILES_URL)));
    expect([...files].sort((a, b) => (a.sha256 < b.sha256 ? -1 : 1))).toEqual(files);
    expect(
      files.slice().sort((a, b) => (a.sha256 === badSha ? -1 : b.sha256 === badSha ? 1 : 0)),
    ).toEqual([
      {
        sha256: badSha,
        threat: 'Malware found',
        antivirus: 'Windows Security',
        checkedAt: checkedAt.toISOString(),
        uses: expect.arrayContaining([
          {
            place: 'evidence',
            itemId: badgeId,
            itemTitle: 'Badge logs',
            version: 2,
            fileName: 'badge-v2.txt',
          },
          {
            place: 'evidence',
            itemId: scansId,
            itemTitle: 'Scan results',
            version: 1,
            fileName: 'scan.txt',
          },
          {
            place: 'policy',
            itemId: policyId,
            itemTitle: 'Access control policy',
            version: 1,
            fileName: 'policy.txt',
          },
        ]) as unknown,
      },
      {
        sha256: orphanSha,
        threat: "Blocked by your antivirus's policy",
        antivirus: null,
        checkedAt: checkedAt.toISOString(),
        uses: [],
      },
    ]);
    expect(files.find((file) => file.sha256 === badSha)?.uses).toHaveLength(3);
  });
});
