import { createHash } from 'node:crypto';
import type { LightMyRequestResponse } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { assessment, auditEvent, diagramLink, evidenceVersion } from '../../db/tables';
import { first, writeTx } from '../../db';
import { writeOpsSetting } from '../../ops/settings';
import { docxText, jpegOf, pngOf } from '../../../ssp/testing/docx-text';
import { createMemoryStore, type MemoryFileStore } from '../../../storage';
import {
  CSRF_HEADER,
  auditPageSchema,
  diagramResponseSchema,
  diagramsResponseSchema,
  errorEnvelopeSchema,
  evidenceItemResponseSchema,
  type AuditPage,
  type DiagramLink,
  type EvidenceItem,
} from '../../contract';
import { ADMIN, START, createHarness, type Client, type Harness } from '../../testing/harness';
import { samplePdf } from '../../uploads/testing/samples';
import { loadDiagramLinks } from './repository';

const URL = '/api/ssp/diagrams';
const MISSING_ID = '00000000-0000-4000-8000-000000000000';

const harnesses: Harness[] = [];
afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.close();
});

async function world(): Promise<{ h: Harness; admin: Client }> {
  const h = await createHarness();
  harnesses.push(h);
  return { h, admin: await h.setupAdmin() };
}

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

async function activeId(h: Harness): Promise<string> {
  const row = first(await h.db.select({ id: assessment.id }).from(assessment).limit(1));
  return row?.id ?? '';
}

function diagramOf(response: LightMyRequestResponse, status = 200): DiagramLink {
  expect(response.statusCode, response.body).toBe(status);
  return diagramResponseSchema.parse(response.json()).diagram;
}

async function list(client: Client): Promise<DiagramLink[]> {
  const response = await client.get(URL);
  expect(response.statusCode, response.body).toBe(200);
  return diagramsResponseSchema.parse(response.json()).diagrams;
}

function errorOf(response: LightMyRequestResponse) {
  return errorEnvelopeSchema.parse(response.json()).error;
}

async function events(client: Client, id: string): Promise<AuditPage['events']> {
  const response = await client.get(`/api/audit?entityType=diagram_link&entityId=${id}`);
  expect(response.statusCode, response.body).toBe(200);
  return auditPageSchema.parse(response.json()).events;
}

async function evidence(client: Client, title: string, containsCui: boolean) {
  const response = await client.post('/api/evidence', { title, description: null, containsCui });
  expect(response.statusCode, response.body).toBe(201);
  return evidenceItemResponseSchema.parse(response.json()).item;
}

async function uploadBytes(client: Client, item: EvidenceItem, bytes: Uint8Array, name: string) {
  const response = await client.upload(`/api/evidence/${item.id}/versions`, bytes, name);
  expect(response.statusCode, response.body).toBe(201);
}

/**
 * A file stored before the upload guard, which refuses these bytes now: seeded straight into the
 * store and the DB.
 */
async function seedLegacy(h: Harness, item: EvidenceItem, bytes: Uint8Array, fileName: string) {
  await h.seedFileVersion({ evidenceItemId: item.id, bytes, fileName });
}

/** A real PNG: the export can embed it. */
const PNG = pngOf(4, 4);

/** A GIF: a picture, but not one the export can embed, and no longer one that can be uploaded. */
const GIF_BYTES = new Uint8Array([
  0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x3b,
]);
/** A WebP header ("RIFF", size, "WEBP", "VP8 "). */
const WEBP_BYTES = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x0c, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
]);

async function addReference(client: Client, item: EvidenceItem, location: string) {
  const response = await client.post(`/api/evidence/${item.id}/references`, {
    location,
    note: null,
  });
  expect(response.statusCode, response.body).toBe(201);
}

async function link(
  client: Client,
  item: EvidenceItem,
  body: { kind?: string; caption?: string; version?: number | null } = {},
): Promise<DiagramLink> {
  return diagramOf(
    await client.post(URL, {
      evidenceId: item.id,
      kind: 'network',
      caption: 'Network diagram',
      version: null,
      ...body,
    }),
    201,
  );
}

describe('diagram links', () => {
  it('embeddable', async () => {
    const { h, admin } = await world();
    const png = await evidence(admin, 'Network map', false);
    await uploadBytes(admin, png, PNG, 'network.PNG');
    const pdf = await evidence(admin, 'Data flow', false);
    await uploadBytes(admin, pdf, samplePdf(), 'flow.pdf');
    const cui = await evidence(admin, 'Enclave drawing', true);
    await addReference(admin, cui, 'SharePoint CUI site / drawings / enclave.png');

    const pngLink = await link(admin, png);
    expect(pngLink).toEqual({
      id: expect.any(String) as string,
      kind: 'network',
      caption: 'Network diagram',
      evidence: { id: png.id, title: 'Network map', containsCui: false },
      version: null,
      resolved: {
        version: 1,
        kind: 'file',
        fileName: 'network.PNG',
        size: PNG.length,
        sha256: sha256(PNG),
        location: null,
        createdAt: START.toISOString(),
      },
      embeddable: true,
      createdAt: START.toISOString(),
      updatedAt: START.toISOString(),
    });

    const pdfLink = await link(admin, pdf, { kind: 'data_flow', caption: 'CUI flow' });
    expect(pdfLink.resolved).toMatchObject({ kind: 'file', fileName: 'flow.pdf' });
    expect(pdfLink.embeddable).toBe(false);

    // A CUI item links, resolves to its reference, and is never embeddable, even named .png.
    const cuiLink = await link(admin, cui, { caption: 'Enclave' });
    expect(cuiLink.evidence).toEqual({ id: cui.id, title: 'Enclave drawing', containsCui: true });
    expect(cuiLink.resolved).toEqual({
      version: 1,
      kind: 'reference',
      fileName: null,
      size: null,
      sha256: null,
      location: 'SharePoint CUI site / drawings / enclave.png',
      createdAt: START.toISOString(),
    });
    expect(cuiLink.embeddable).toBe(false);
    // Pinned to that version, it is still not embeddable.
    expect((await link(admin, cui, { version: 1 })).embeddable).toBe(false);

    // The list agrees with what each write answered.
    const listed = await list(admin);
    expect(listed.find((d) => d.id === pngLink.id)).toEqual(pngLink);
    expect(listed.filter((d) => d.embeddable).map((d) => d.id)).toEqual([pngLink.id]);

    // Each file's bytes are checked once: corrupted stored files change nothing in the list.
    for (const key of h.store.keys()) h.store.corrupt(key);
    expect(await list(admin)).toEqual(listed);
  });

  it('a diagram that is a CUI file is listed but never read or embedded', async () => {
    // A store that records every read, so a read of the CUI file's sealed bytes would show.
    const memory = createMemoryStore();
    const reads: string[] = [];
    const store: MemoryFileStore = {
      ...memory,
      get: (key, sha) => {
        reads.push(key);
        return memory.get(key, sha);
      },
    };
    const h = await createHarness({ store });
    harnesses.push(h);
    const admin = await h.setupAdmin();
    const actorUserId = admin.user?.id ?? '';
    await writeTx(h.db, (tx) =>
      writeOpsSetting(
        tx,
        'cuiFiles',
        { on: true, changedAt: START.toISOString(), changedBy: actorUserId },
        'ops.cui_files_changed',
        { actorUserId, at: START, requestId: 'seed', log: h.app.log },
      ),
    );

    // The same picture, once on a CUI item (sealed) and once on a plain item.
    const cui = await evidence(admin, 'Enclave drawing', true);
    await uploadBytes(admin, cui, PNG, 'enclave.png');
    const plain = await evidence(admin, 'Office network', false);
    await uploadBytes(admin, plain, PNG, 'office.png');
    const sealedKey = first(
      await h.db
        .select({ key: evidenceVersion.storageKey })
        .from(evidenceVersion)
        .where(and(eq(evidenceVersion.evidenceId, cui.id), eq(evidenceVersion.version, 1))),
    )?.key;
    expect(sealedKey).toMatch(/^[0-9a-f]{64}$/);
    expect(sealedKey).not.toBe(sha256(PNG));

    // It resolves to the file's name and SHA-256, and is never embeddable, newest or pinned.
    const cuiLink = await link(admin, cui, { caption: 'Enclave' });
    expect(cuiLink.evidence).toEqual({ id: cui.id, title: 'Enclave drawing', containsCui: true });
    expect(cuiLink.resolved).toEqual({
      version: 1,
      kind: 'file',
      fileName: 'enclave.png',
      size: PNG.length,
      sha256: sha256(PNG),
      location: null,
      createdAt: START.toISOString(),
    });
    expect(cuiLink.embeddable).toBe(false);
    const pinned = await link(admin, cui, { caption: 'Enclave, pinned', version: 1 });
    expect(pinned.embeddable).toBe(false);
    const plainLink = await link(admin, plain, { caption: 'Office' });
    expect(plainLink.embeddable).toBe(true);

    const listed = await list(admin);
    expect(listed.find((d) => d.id === cuiLink.id)).toEqual(cuiLink);
    expect(listed.filter((d) => d.embeddable).map((d) => d.id)).toEqual([plainLink.id]);
    const loaded = await loadDiagramLinks(h.db, await activeId(h));
    expect(loaded.find((d) => d.id === cuiLink.id)?.embeddable).toBe(false);

    // The pre-export check and the export: the SSP names the file and its SHA-256.
    expect((await admin.get('/api/ssp/lint')).statusCode).toBe(200);
    const exported = await admin.get('/api/ssp/export');
    expect(exported.statusCode, exported.body).toBe(200);
    const text = docxText(new Uint8Array(exported.rawPayload));
    expect(text).toContain(
      `Enclave — Network diagram: Enclave drawing v1, contains CUI, enclave.png, SHA-256 ${sha256(PNG)}`,
    );

    // The plain picture was read for its verdict and its embed; the sealed bytes never were.
    expect(reads).toContain(sha256(PNG));
    expect(reads).not.toContain(sealedKey);
  });

  it('embeddable follows the bytes, not the name', async () => {
    const { h, admin } = await world();
    // Stored before the upload guard: the guard refuses both now.
    const gif = await evidence(admin, 'Old map', false);
    await seedLegacy(h, gif, GIF_BYTES, 'fake.png');
    const webp = await evidence(admin, 'Flow', false);
    await seedLegacy(h, webp, WEBP_BYTES, 'flow.jpg');
    const real = await evidence(admin, 'Real map', false);
    await uploadBytes(admin, real, pngOf(4, 3), 'real.png');

    const gifLink = await link(admin, gif);
    const webpLink = await link(admin, webp, { kind: 'data_flow', caption: 'Flow' });
    const realLink = await link(admin, real, { caption: 'Real' });
    expect([gifLink.embeddable, webpLink.embeddable, realLink.embeddable]).toEqual([
      false,
      false,
      true,
    ]);
    expect(gifLink.resolved).toMatchObject({ kind: 'file', fileName: 'fake.png' });
    // A pinned version is checked the same way.
    const pinned = diagramOf(await admin.patch(`${URL}/${gifLink.id}`, { version: 1 }));
    expect(pinned.embeddable).toBe(false);

    const listed = await list(admin);
    expect(listed.filter((d) => d.embeddable).map((d) => d.id)).toEqual([realLink.id]);

    // A real JPEG is embeddable whatever its case.
    const jpeg = await evidence(admin, 'Photo', false);
    await uploadBytes(admin, jpeg, jpegOf(5, 5), 'photo.JPEG');
    expect((await link(admin, jpeg, { caption: 'Photo' })).embeddable).toBe(true);
  });

  it('a file that cannot be read keeps the name verdict until it reads', async () => {
    const { h, admin } = await world();
    const item = await evidence(admin, 'Map', false);
    await seedLegacy(h, item, GIF_BYTES, 'map.png');
    const [key] = h.store.keys();
    h.store.corrupt(key ?? '');
    // Unreadable: the export will say it couldn't be read, so the list doesn't guess.
    const linked = await link(admin, item);
    expect(linked.embeddable).toBe(true);
    expect((await list(admin))[0]?.embeddable).toBe(true);
    // Once the stored file is whole again (a put replaces a file whose hash is wrong), it is
    // read, and the bytes decide.
    await h.store.put(GIF_BYTES);
    expect((await list(admin))[0]?.embeddable).toBe(false);
  });

  it('version resolution', async () => {
    const { h, admin } = await world();
    const item = await evidence(admin, 'Network map', false);

    // No versions yet: resolved is null and nothing is embeddable.
    const early = await link(admin, item);
    expect(early).toMatchObject({ version: null, resolved: null, embeddable: false });

    await uploadBytes(admin, item, PNG, 'map.png');
    const pinned = await link(admin, item, { version: 1, caption: 'Pinned' });
    expect(pinned.resolved).toMatchObject({ version: 1, fileName: 'map.png' });

    // A later upload: the null link follows it, the pinned one doesn't.
    h.clock.advance(60_000);
    await uploadBytes(admin, item, samplePdf(), 'map-v2.pdf');
    const after = await list(admin);
    const floating = after.find((d) => d.id === early.id);
    expect(floating?.resolved).toMatchObject({
      version: 2,
      fileName: 'map-v2.pdf',
      sha256: sha256(samplePdf()),
      createdAt: h.clock.now().toISOString(),
    });
    expect(floating?.embeddable).toBe(false);
    const stillPinned = after.find((d) => d.id === pinned.id);
    expect(stillPinned?.resolved).toMatchObject({ version: 1, fileName: 'map.png' });
    expect(stillPinned?.embeddable).toBe(true);

    // Re-pinning moves it; unpinning follows the newest again.
    const moved = diagramOf(await admin.patch(`${URL}/${pinned.id}`, { version: 2 }));
    expect(moved.resolved?.version).toBe(2);
    const unpinned = diagramOf(await admin.patch(`${URL}/${early.id}`, { version: 1 }));
    expect(unpinned).toMatchObject({ version: 1, embeddable: true });
    const followed = diagramOf(await admin.patch(`${URL}/${early.id}`, { version: null }));
    expect(followed).toMatchObject({ version: null, resolved: { version: 2 } });
  });

  it('link validation', async () => {
    const { h, admin } = await world();
    const item = await evidence(admin, 'Network map', false);
    await uploadBytes(admin, item, PNG, 'map.png');

    // Unknown evidence: 400 on evidenceId; a non-UUID is a 400 too.
    for (const evidenceId of [MISSING_ID, 'not-a-uuid']) {
      const refused = await admin.post(URL, {
        evidenceId,
        kind: 'network',
        caption: 'X',
        version: null,
      });
      expect(refused.statusCode, refused.body).toBe(400);
      expect(errorOf(refused).code).toBe('validation_failed');
      expect(errorOf(refused).details).toEqual([expect.objectContaining({ path: ['evidenceId'] })]);
    }

    // A pinned version the item doesn't have: 400 on version, on create and on patch.
    const missingVersion = await admin.post(URL, {
      evidenceId: item.id,
      kind: 'network',
      caption: 'X',
      version: 2,
    });
    expect(missingVersion.statusCode, missingVersion.body).toBe(400);
    expect(errorOf(missingVersion).details).toEqual([
      expect.objectContaining({ path: ['version'] }),
    ]);

    // Bad bodies: version is a required key; unknown keys, version 0, blank caption, bad kind.
    for (const body of [
      { evidenceId: item.id, kind: 'network', caption: 'X' },
      { evidenceId: item.id, kind: 'network', caption: 'X', version: 0 },
      { evidenceId: item.id, kind: 'network', caption: '  ', version: null },
      { evidenceId: item.id, kind: 'topology', caption: 'X', version: null },
      { evidenceId: item.id, kind: 'network', caption: 'X', version: null, extra: 1 },
    ]) {
      const bad = await admin.post(URL, body);
      expect(bad.statusCode, JSON.stringify(body)).toBe(400);
    }
    expect(await h.db.select().from(diagramLink)).toEqual([]);

    // Linking the same item twice makes two links.
    const first = await link(admin, item);
    const second = await link(admin, item);
    expect(second.id).not.toBe(first.id);
    expect((await list(admin)).map((d) => d.id).sort()).toEqual([first.id, second.id].sort());

    const badPin = await admin.patch(`${URL}/${first.id}`, { version: 5 });
    expect(badPin.statusCode, badPin.body).toBe(400);
    expect(errorOf(badPin).details).toEqual([expect.objectContaining({ path: ['version'] })]);
    // The evidence item can't change on a patch, and {} is refused.
    const other = await evidence(admin, 'Other', false);
    for (const body of [{ evidenceId: other.id }, {}, { caption: '' }, { version: 0 }]) {
      const bad = await admin.patch(`${URL}/${first.id}`, body);
      expect(bad.statusCode, JSON.stringify(body)).toBe(400);
    }
    expect((await list(admin)).find((d) => d.id === first.id)).toEqual(first);
    expect(await events(admin, first.id)).toHaveLength(1);
  });

  it('diagram lifecycle', async () => {
    const { h, admin } = await world();
    const active = first(await h.db.select({ id: assessment.id }).from(assessment));
    if (!active) throw new Error('no assessment');
    const assessmentId = active.id;
    const item = await evidence(admin, 'Network map', false);
    await uploadBytes(admin, item, PNG, 'map.png');

    const made = await link(admin, item, { caption: ' Main network ', version: 1 });
    expect(made.caption).toBe('Main network');
    let history = await events(admin, made.id);
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({
      action: 'diagram_link.created',
      entityType: 'diagram_link',
      entityId: made.id,
      before: null,
      after: { evidenceId: item.id, kind: 'network', caption: 'Main network', version: 1 },
    });

    // A change audits only the changed fields and moves updatedAt.
    h.clock.advance(60_000);
    const changed = diagramOf(
      await admin.patch(`${URL}/${made.id}`, { kind: 'data_flow', caption: 'Main network' }),
    );
    expect(changed).toMatchObject({ kind: 'data_flow', updatedAt: h.clock.now().toISOString() });
    expect(changed.createdAt).toBe(START.toISOString());
    history = await events(admin, made.id);
    expect(history[0]).toMatchObject({
      action: 'diagram_link.updated',
      before: { kind: 'network' },
      after: { kind: 'data_flow' },
    });

    // A no-op patch writes nothing and keeps updatedAt.
    h.clock.advance(60_000);
    const same = diagramOf(
      await admin.patch(`${URL}/${made.id}`, { caption: ' Main network ', version: 1 }),
    );
    expect(same).toEqual(changed);
    expect(await events(admin, made.id)).toHaveLength(2);

    // Order: kind order, then createdAt.
    h.clock.advance(1000);
    const other = await link(admin, item, { kind: 'other', caption: 'Rack photo' });
    h.clock.advance(1000);
    const net = await link(admin, item, { kind: 'network', caption: 'Later network' });
    h.clock.advance(1000);
    const net2 = await link(admin, item, { kind: 'network', caption: 'A network' });
    expect((await list(admin)).map((d) => d.id)).toEqual([net.id, net2.id, made.id, other.id]);
    expect(await loadDiagramLinks(h.db, assessmentId)).toEqual(await list(admin));

    // Removal: 204, an event with every stored field before, gone from the list.
    h.clock.advance(60_000);
    const removed = await admin.delete(`${URL}/${made.id}`);
    expect(removed.statusCode, removed.body).toBe(204);
    history = await events(admin, made.id);
    expect(history).toHaveLength(3);
    expect(history[0]).toMatchObject({
      action: 'diagram_link.removed',
      before: { evidenceId: item.id, kind: 'data_flow', caption: 'Main network', version: 1 },
      after: null,
    });
    expect((await list(admin)).map((d) => d.id)).toEqual([net.id, net2.id, other.id]);
    const row = (await h.db.select().from(diagramLink)).find((r) => r.id === made.id);
    expect(row?.removedAt).toBe(h.clock.now().toISOString());

    // A second DELETE, a PATCH of a removed link and an unknown id: 404, nothing written.
    expect((await admin.delete(`${URL}/${made.id}`)).statusCode).toBe(404);
    const patchRemoved = await admin.patch(`${URL}/${made.id}`, { caption: 'Back' });
    expect(patchRemoved.statusCode).toBe(404);
    expect(errorOf(patchRemoved).code).toBe('not_found');
    expect((await admin.patch(`${URL}/${MISSING_ID}`, { caption: 'Y' })).statusCode).toBe(404);
    expect((await admin.patch(`${URL}/${MISSING_ID}`, {})).statusCode).toBe(400);
    expect(await events(admin, made.id)).toHaveLength(3);
    for (const e of await h.db.select().from(auditEvent)) {
      if (e.entityType === 'diagram_link') expect(e.assessmentId).toBe(assessmentId);
    }

    // Access: signed out 401, missing CSRF 403; no assessment 404 after a 400 body check.
    const anonymous = h.client();
    expect((await anonymous.get(URL)).statusCode).toBe(401);
    const forged = await admin.delete(`${URL}/${net.id}`, { headers: { [CSRF_HEADER]: null } });
    expect(forged.statusCode).toBe(403);
    expect(errorOf(forged).code).toBe('csrf_failed');
    await h.removeAssessments();
    expect((await admin.get(URL)).statusCode).toBe(404);
    const body = { evidenceId: item.id, kind: 'network', caption: 'X', version: null };
    expect((await admin.post(URL, body)).statusCode).toBe(404);
    expect((await admin.post(URL, { ...body, caption: '' })).statusCode).toBe(400);
  });

  it('links survive a restart', async () => {
    const { h, admin } = await world();
    const item = await evidence(admin, 'Map', false);
    await uploadBytes(admin, item, PNG, 'a.png');
    await link(admin, item, { caption: 'N', version: 1 });
    const gone = await link(admin, item, { kind: 'other', caption: 'Gone' });
    await link(admin, item, { kind: 'data_flow', caption: 'F' });
    expect((await admin.delete(`${URL}/${gone.id}`)).statusCode).toBe(204);
    const before = await list(admin);
    expect(before.map((d) => d.caption)).toEqual(['N', 'F']);

    // A restart: a new app on the same database and store; sign in again.
    const again = await h.reopen();
    harnesses.push(again);
    const client = await again.signIn(ADMIN.email, ADMIN.password);
    expect(await list(client)).toEqual(before);
    // The removal is soft: the row is still stored.
    const stored = await again.db.select().from(diagramLink);
    expect(stored.find((row) => row.id === gone.id)?.removedAt).not.toBeNull();
  });
});
