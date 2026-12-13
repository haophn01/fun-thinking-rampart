import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { docxMedia, docxText, pngOf } from '../../ssp/testing/docx-text';
import { createMemoryStore, type MemoryFileStore } from '../../storage';
import {
  BLOCKED_TEXT,
  CUI_FILES_URL,
  diagramsResponseSchema,
  diagramResponseSchema,
  errorEnvelopeSchema,
  evidenceItemResponseSchema,
  policyResponseSchema,
  type DiagramLink,
} from '../contract';
import { writeTx } from '../db';
import { createHarness, type Client, type Harness } from '../testing/harness';
import { suiteTempDir } from '../testing/temp-dir';
import { recordScan } from './scan-store';

// Blocked downloads (sprint scan, U1): a stored file whose last answer from the PC's antivirus is
// a threat is never sent, and never embedded in the SSP export. Its other versions, and files no
// antivirus checked, still download.

const tempDir = suiteTempDir();

const harnesses: Harness[] = [];
afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.close();
});

const text = (value: string) => new TextEncoder().encode(value);
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const errorOf = (body: string) => errorEnvelopeSchema.parse(JSON.parse(body)).error;

/** A memory store that records the SHA-256 of every file the app reads. */
function spyStore(): { store: MemoryFileStore; reads: string[] } {
  const inner = createMemoryStore();
  const reads: string[] = [];
  return {
    reads,
    store: {
      ...inner,
      get(key, hash) {
        reads.push(hash);
        return inner.get(key, hash);
      },
    },
  };
}

async function world(
  options: { installed?: boolean; store?: MemoryFileStore } = {},
): Promise<{ h: Harness; admin: Client }> {
  const env: Record<string, string> =
    options.installed === true ? { INSTALLED: 'true', RAMPART_DATA_DIR: tempDir('u1-dl') } : {};
  const h = await createHarness({ env, ...(options.store ? { store: options.store } : {}) });
  harnesses.push(h);
  return { h, admin: await h.setupAdmin() };
}

/** The PC's antivirus later found a threat in these bytes (as a re-check would record it). */
async function markThreat(h: Harness, bytes: Uint8Array): Promise<void> {
  await writeTx(h.db, async (tx) => {
    await recordScan(tx, {
      sha256: sha256(bytes),
      state: 'threat',
      antivirus: 'Norton 360',
      threat: 'Malware found',
      at: h.clock.now(),
    });
  });
}

async function evidenceItem(admin: Client, containsCui = false): Promise<string> {
  const response = await admin.post('/api/evidence', {
    title: 'Network map',
    description: null,
    containsCui,
  });
  expect(response.statusCode, response.body).toBe(201);
  return evidenceItemResponseSchema.parse(response.json()).item.id;
}

async function upload(admin: Client, url: string, bytes: Uint8Array, name: string) {
  const response = await admin.upload(url, bytes, name);
  expect(response.statusCode, response.body).toBe(201);
}

const evidenceFile = (id: string, version: number) =>
  `/api/evidence/${id}/versions/${String(version)}/file`;
const policyFile = (id: string, version: number) =>
  `/api/policies/${id}/versions/${String(version)}/file`;

function expectBlocked(response: { statusCode: number; body: string; headers: object }): void {
  expect(response.statusCode, response.body).toBe(409);
  const error = errorOf(response.body);
  expect(error.code).toBe('file_threat_blocked');
  expect(error.message).toBe(BLOCKED_TEXT);
  expect(response.headers).not.toHaveProperty('content-disposition');
}

describe('blocked downloads', () => {
  it("a file found with a threat can't be downloaded", async () => {
    const { store, reads } = spyStore();
    const { h, admin } = await world({ store });
    const bad = text('Version one, later found with a threat.\n');
    const good = text('Version two, clean.\n');

    // Evidence: version 1 blocked, version 2 still downloads.
    const id = await evidenceItem(admin);
    await upload(admin, `/api/evidence/${id}/versions`, bad, 'one.txt');
    await upload(admin, `/api/evidence/${id}/versions`, good, 'two.txt');
    await markThreat(h, bad);
    reads.length = 0;
    expectBlocked(await admin.get(evidenceFile(id, 1)));
    // Refused before any byte was read.
    expect(reads).toEqual([]);
    const two = await admin.get(evidenceFile(id, 2));
    expect(two.statusCode, two.body).toBe(200);
    expect(two.body).toBe('Version two, clean.\n');

    // A policy holding the same bytes is blocked too: the record is the file's, not the version's.
    const created = await admin.post('/api/policies', { title: 'Access', description: null });
    const policyId = policyResponseSchema.parse(created.json()).item.id;
    await upload(admin, `/api/policies/${policyId}/versions`, good, 'good.txt');
    await markThreat(h, good);
    reads.length = 0;
    expectBlocked(await admin.get(policyFile(policyId, 1)));
    expectBlocked(await admin.get(evidenceFile(id, 2)));
    expect(reads).toEqual([]);

    // A file no antivirus checked (stored before the virus check, no record) downloads.
    const legacy = await evidenceItem(admin);
    await h.seedFileVersion({ evidenceItemId: legacy, bytes: text('old\n'), fileName: 'old.txt' });
    const old = await admin.get(evidenceFile(legacy, 1));
    expect(old.statusCode, old.body).toBe(200);

    // One saved while no antivirus answered (not_checked) downloads too.
    h.scanner.next({ kind: 'unavailable', reason: 'not Windows' });
    await upload(admin, `/api/evidence/${legacy}/versions`, text('unchecked\n'), 'u.txt');
    const unchecked = await admin.get(evidenceFile(legacy, 2));
    expect(unchecked.statusCode, unchecked.body).toBe(200);

    // An unknown version is still 404, not 409.
    expect((await admin.get(evidenceFile(id, 9))).statusCode).toBe(404);
  });

  it("a sealed CUI file found with a threat can't be downloaded", async () => {
    const { store, reads } = spyStore();
    const { h, admin } = await world({ installed: true, store });
    expect((await admin.put(CUI_FILES_URL, { on: true, understood: true })).statusCode).toBe(200);
    const id = await evidenceItem(admin, true);
    const bytes = text('A CUI drawing note.\n');
    await upload(admin, `/api/evidence/${id}/versions`, bytes, 'note.txt');
    await markThreat(h, bytes);
    reads.length = 0;
    expectBlocked(await admin.get(evidenceFile(id, 1)));
    expect(reads).toEqual([]);
  });
});

async function link(admin: Client, evidenceId: string, caption: string): Promise<DiagramLink> {
  const response = await admin.post('/api/ssp/diagrams', {
    evidenceId,
    kind: 'network',
    caption,
    version: null,
  });
  expect(response.statusCode, response.body).toBe(201);
  return diagramResponseSchema.parse(response.json()).diagram;
}

describe('the SSP export', () => {
  it('the export never embeds a blocked diagram', async () => {
    const { store, reads } = spyStore();
    const { h, admin } = await world({ store });
    const blockedPng = pngOf(12, 12);
    const cleanPng = pngOf(10, 10);
    const blocked = await evidenceItem(admin);
    await upload(admin, `/api/evidence/${blocked}/versions`, blockedPng, 'blocked.png');
    const clean = await evidenceItem(admin);
    await upload(admin, `/api/evidence/${clean}/versions`, cleanPng, 'clean.png');
    // Both read as pictures first (the verdict is remembered), then one is found with a threat.
    expect((await link(admin, blocked, 'Blocked map')).embeddable).toBe(true);
    expect((await link(admin, clean, 'Clean map')).embeddable).toBe(true);
    await markThreat(h, blockedPng);

    // The diagrams list says it won't be embedded.
    const listed = diagramsResponseSchema.parse((await admin.get('/api/ssp/diagrams')).json());
    expect(listed.diagrams.map((diagram) => [diagram.caption, diagram.embeddable])).toEqual(
      expect.arrayContaining([
        ['Blocked map', false],
        ['Clean map', true],
      ]),
    );

    reads.length = 0;
    const logged = h.logs.length;
    const response = await admin.get('/api/ssp/export');
    expect(response.statusCode, response.body).toBe(200);
    const bytes = new Uint8Array(response.rawPayload);
    // Only the clean picture is embedded, and the blocked file's bytes were never read.
    expect(docxMedia(bytes)).toHaveLength(1);
    expect(reads).not.toContain(sha256(blockedPng));
    const lines = docxText(bytes).split('\n');
    const figures = lines.filter((line) => line.startsWith('Figure '));
    expect(figures).toHaveLength(1);
    expect(figures[0]).toContain('Clean map');
    // It is referenced plainly, not as an image that couldn't be read.
    const blockedLine = lines.find((line) => line.startsWith('Blocked map'));
    expect(blockedLine).toBeDefined();
    expect(blockedLine).not.toContain("couldn't be read");
    expect(h.logs.slice(logged).filter((entry) => entry.level === 40)).toEqual([]);
  });
});
