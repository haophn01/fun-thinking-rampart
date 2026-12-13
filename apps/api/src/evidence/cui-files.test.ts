import { createHash } from 'node:crypto';
import { rmSync } from 'node:fs';
import { and, asc, eq } from 'drizzle-orm';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import {
  CUI_FILES_URL,
  FILE_INTEGRITY_MESSAGE,
  errorEnvelopeSchema,
  evidenceItemResponseSchema,
  type EvidenceItem,
} from '../contract';
import { writeTx } from '../db';
import { auditEvent, evidenceVersion } from '../db/tables';
import { writeOpsSetting } from '../ops/settings';
import { createHarness, type Client, type Harness } from '../testing/harness';
import { samplePdf } from '../uploads/testing/samples';
import { suiteTempDir } from '../testing/temp-dir';

const tempDir = suiteTempDir();

const made: string[] = [];
const harnesses: Harness[] = [];

afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.close();
});

afterAll(() => {
  for (const folder of made.splice(0)) rmSync(folder, { recursive: true, force: true });
});

/** A Rampart installed by Setup (so an admin can turn CUI files on), or a local one. */
async function world(installed = true): Promise<{ h: Harness; admin: Client }> {
  const env: Record<string, string> = {};
  if (installed) {
    const dataDir = tempDir('c1');
    made.push(dataDir);
    Object.assign(env, { INSTALLED: 'true', RAMPART_DATA_DIR: dataDir });
  }
  const h = await createHarness({ env });
  harnesses.push(h);
  return { h, admin: await h.setupAdmin() };
}

/** A text file a CUI drawing's notes might be, with words that must never be found stored. */
const CUI_TEXT = new TextEncoder().encode(
  'CUI//SP-CTI\nPart 4471-B bracket, titanium Ti-6Al-4V, bore 0.375 in +0.002/-0.000.\n'.repeat(20),
);
const SECRET_WORDS = ['CUI//SP-CTI', 'titanium', 'Ti-6Al-4V'];
const PLAIN_TEXT = new TextEncoder().encode('Firewall rule export, nothing controlled.\n');

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const codeOf = (body: string) => errorEnvelopeSchema.parse(JSON.parse(body)).error;
const fileUrl = (id: string, version: number) =>
  `/api/evidence/${id}/versions/${String(version)}/file`;

async function turn(admin: Client, on: boolean): Promise<void> {
  const response = await admin.put(CUI_FILES_URL, on ? { on, understood: true } : { on });
  expect(response.statusCode, response.body).toBe(200);
}

async function create(client: Client, containsCui: boolean): Promise<EvidenceItem> {
  const response = await client.post('/api/evidence', {
    title: containsCui ? 'Bracket drawing' : 'Firewall rules',
    description: null,
    containsCui,
  });
  expect(response.statusCode, response.body).toBe(201);
  return evidenceItemResponseSchema.parse(response.json()).item;
}

async function upload(client: Client, id: string, bytes: Uint8Array, name: string) {
  return client.upload(`/api/evidence/${id}/versions`, bytes, name);
}

async function versionRows(h: Harness, id: string) {
  return h.db
    .select()
    .from(evidenceVersion)
    .where(eq(evidenceVersion.evidenceId, id))
    .orderBy(asc(evidenceVersion.version));
}

async function versionEvents(h: Harness, id: string) {
  return h.db
    .select()
    .from(auditEvent)
    .where(and(eq(auditEvent.entityId, id), eq(auditEvent.action, 'evidence.version_added')))
    .orderBy(asc(auditEvent.id));
}

/** Every byte the store holds, joined, so a search finds plaintext in any stored file. */
async function everythingStored(h: Harness): Promise<Buffer> {
  const held = await Promise.all(h.store.keys().map((key) => h.store.get(key, key)));
  return Buffer.concat(held.map((bytes) => Buffer.from(bytes)));
}

function expectNoPlaintext(stored: Buffer, label: string): void {
  expect(stored.includes(Buffer.from(CUI_TEXT)), label).toBe(false);
  for (const word of SECRET_WORDS) expect(stored.includes(Buffer.from(word)), word).toBe(false);
}

describe('CUI files', () => {
  it('with CUI files on, a CUI file is stored sealed and reads back whole', async () => {
    const { h, admin } = await world();
    await turn(admin, true);
    const item = await create(admin, true);

    // The upload: 201, the same version answer as any file, with the plaintext's hash and size.
    const response = await upload(admin, item.id, CUI_TEXT, 'bracket notes.txt');
    expect(response.statusCode, response.body).toBe(201);
    const [version] = evidenceItemResponseSchema.parse(response.json()).item.versions;
    expect(version).toMatchObject({
      kind: 'file',
      version: 1,
      fileName: 'bracket notes.txt',
      size: CUI_TEXT.byteLength,
      sha256: sha256(CUI_TEXT),
    });

    // The row: a CUI file whose storage key names the sealed bytes, not the plaintext.
    const [row] = await versionRows(h, item.id);
    expect(row).toMatchObject({
      containsCui: true,
      fileName: 'bracket notes.txt',
      size: CUI_TEXT.byteLength,
      sha256: sha256(CUI_TEXT),
      referenceLocation: null,
      referenceNote: null,
    });
    expect(row?.storageKey).toMatch(/^[0-9a-f]{64}$/);
    expect(row?.storageKey).not.toBe(row?.sha256);
    expect(h.store.keys()).toEqual([row?.storageKey]);
    const sealed = Buffer.from(await h.store.get(row?.storageKey ?? '', row?.storageKey ?? ''));
    expect(sealed.subarray(0, 5)).toEqual(Buffer.from('RCUI\x01', 'latin1'));
    // The store holds no plaintext.
    expectNoPlaintext(await everythingStored(h), 'after the upload');

    // The download: byte for byte, never cached.
    const download = await admin.get(fileUrl(item.id, 1));
    expect(download.statusCode, download.body).toBe(200);
    expect(Buffer.from(download.rawPayload).equals(Buffer.from(CUI_TEXT))).toBe(true);
    expect(download.headers['cache-control']).toBe('no-store');
    expect(download.headers['content-disposition']).toContain('bracket notes.txt');

    // The same file again changes nothing: no new version, no new stored bytes, no event.
    const eventsBefore = await versionEvents(h, item.id);
    expect(eventsBefore).toHaveLength(1);
    expect(JSON.parse(eventsBefore[0]?.after ?? 'null')).toEqual({
      version: 1,
      kind: 'file',
      fileName: 'bracket notes.txt',
      size: CUI_TEXT.byteLength,
      sha256: sha256(CUI_TEXT),
      virusCheck: { state: 'clean', antivirus: null },
    });
    const repeat = await upload(admin, item.id, CUI_TEXT, 'bracket notes.txt');
    expect(repeat.statusCode, repeat.body).toBe(200);
    expect(evidenceItemResponseSchema.parse(repeat.json()).item.versions).toHaveLength(1);
    expect(h.store.keys()).toHaveLength(1);
    expect(await versionEvents(h, item.id)).toHaveLength(1);

    // A PDF next: a second sealed version, read back whole.
    const pdf = samplePdf();
    const second = await upload(admin, item.id, pdf, 'bracket.pdf');
    expect(second.statusCode, second.body).toBe(201);
    const pdfRow = (await versionRows(h, item.id))[1];
    expect(pdfRow?.storageKey).not.toBe(sha256(pdf));
    expect(h.store.keys()).not.toContain(sha256(pdf));
    expect(Buffer.from((await admin.get(fileUrl(item.id, 2))).rawPayload)).toEqual(
      Buffer.from(pdf),
    );

    // References still work on the same item, and each version keeps its kind.
    const reference = await admin.post(`/api/evidence/${item.id}/references`, {
      location: 'Engineering safe, drawer 2',
      note: null,
    });
    expect(reference.statusCode, reference.body).toBe(201);
    const listed = evidenceItemResponseSchema.parse(reference.json()).item;
    expect(listed.versions.map((v) => [v.version, v.kind])).toEqual([
      [3, 'reference'],
      [2, 'file'],
      [1, 'file'],
    ]);
    const reread = await admin.get(`/api/evidence`);
    expect(reread.body).toContain('"kind":"file"');
    expect((await admin.get(fileUrl(item.id, 3))).statusCode).toBe(404);

    // Changed sealed bytes are refused: 500 file_integrity_failed, and no log line holds the file.
    h.store.corrupt(row?.storageKey ?? '');
    const broken = await admin.get(fileUrl(item.id, 1));
    expect(broken.statusCode).toBe(500);
    expect(codeOf(broken.body)).toMatchObject({
      code: 'file_integrity_failed',
      message: FILE_INTEGRITY_MESSAGE,
    });
    const logged = JSON.stringify(h.logs);
    for (const word of SECRET_WORDS) expect(logged).not.toContain(word);
  });

  it('with CUI files off, CUI items refuse files as today', async () => {
    const { h, admin } = await world();
    const cui = await create(admin, true);
    const plain = await create(admin, false);

    // Never turned on: refused, and an admin is told they can turn CUI files on.
    const refused = await upload(admin, cui.id, CUI_TEXT, 'bracket notes.txt');
    expect(refused.statusCode).toBe(409);
    const error = codeOf(refused.body);
    expect(error.code).toBe('cui_file_refused');
    expect(error.message).toMatch(/admin can turn CUI files on/);
    expect(error.message).toMatch(/where the file lives/);
    expect(h.store.keys()).toEqual([]);
    expect(await versionRows(h, cui.id)).toEqual([]);

    // A plain item is unchanged: stored as it is, under its own hash.
    const plainUpload = await upload(admin, plain.id, PLAIN_TEXT, 'rules.txt');
    expect(plainUpload.statusCode, plainUpload.body).toBe(201);
    expect((await versionRows(h, plain.id))[0]?.storageKey).toBe(sha256(PLAIN_TEXT));
    expect(h.store.keys()).toEqual([sha256(PLAIN_TEXT)]);

    // On, one CUI file; then off again.
    await turn(admin, true);
    expect((await upload(admin, cui.id, CUI_TEXT, 'bracket notes.txt')).statusCode).toBe(201);
    const plainWhileOn = await upload(admin, plain.id, samplePdf(), 'rules.pdf');
    expect(plainWhileOn.statusCode).toBe(201);
    expect((await versionRows(h, plain.id))[1]?.storageKey).toBe(sha256(samplePdf()));
    await turn(admin, false);

    // The CUI file kept while it was on still reads back whole.
    const kept = await admin.get(fileUrl(cui.id, 1));
    expect(kept.statusCode, kept.body).toBe(200);
    expect(Buffer.from(kept.rawPayload).equals(Buffer.from(CUI_TEXT))).toBe(true);
    // A new one is refused, and nothing new is stored.
    const storedBefore = h.store.keys().length;
    const again = await upload(admin, cui.id, PLAIN_TEXT, 'more notes.txt');
    expect(again.statusCode).toBe(409);
    expect(codeOf(again.body).code).toBe('cui_file_refused');
    expect(h.store.keys()).toHaveLength(storedBefore);
    expect(await versionRows(h, cui.id)).toHaveLength(1);
    // A plain item still takes files, stored as they are.
    const plainAfter = await upload(admin, plain.id, PLAIN_TEXT, 'rules v3.txt');
    expect(plainAfter.statusCode).toBe(201);
    expect((await versionRows(h, plain.id))[2]?.storageKey).toBe(sha256(PLAIN_TEXT));
    expectNoPlaintext(await everythingStored(h), 'after on and off');
  });

  it('a stored setting decides in any mode', async () => {
    // A Rampart that isn't installed can't turn CUI files on, but honours a stored "on".
    const { h, admin } = await world(false);
    const cui = await create(admin, true);
    expect((await upload(admin, cui.id, CUI_TEXT, 'notes.txt')).statusCode).toBe(409);
    await writeTx(h.db, (tx) =>
      writeOpsSetting(
        tx,
        'cuiFiles',
        { on: true, changedAt: h.clock.now().toISOString(), changedBy: admin.user?.id ?? '' },
        'ops.cui_files_changed',
        { actorUserId: admin.user?.id ?? '', at: h.clock.now(), requestId: 'seed', log: h.app.log },
      ),
    );
    const response = await upload(admin, cui.id, CUI_TEXT, 'notes.txt');
    expect(response.statusCode, response.body).toBe(201);
    expectNoPlaintext(await everythingStored(h), 'local');
    const download = await admin.get(fileUrl(cui.id, 1));
    expect(Buffer.from(download.rawPayload).equals(Buffer.from(CUI_TEXT))).toBe(true);
  });
});
