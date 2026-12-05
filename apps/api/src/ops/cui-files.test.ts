import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { asc, eq } from 'drizzle-orm';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import {
  CUI_FILES_URL,
  auditVerifyResponseSchema,
  cuiFilesResponseSchema,
  errorEnvelopeSchema,
} from '../contract';
import { writeTx } from '../db';
import { auditEvent, opsSettings } from '../db/tables';
import { createHarness, type Client, type Harness } from '../testing/harness';
import { readCuiFiles } from './cui-files';

const made: string[] = [];
const harnesses: Harness[] = [];

afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.close();
});

afterAll(() => {
  for (const folder of made.splice(0)) rmSync(folder, { recursive: true, force: true });
});

/** An app with its admin and a contributor; installed by Setup when `installed`. */
async function world(installed: boolean) {
  const env: Record<string, string> = {};
  if (installed) {
    const dataDir = mkdtempSync(join(tmpdir(), 'rampart-c1-'));
    made.push(dataDir);
    Object.assign(env, { INSTALLED: 'true', RAMPART_DATA_DIR: dataDir });
  }
  const h = await createHarness({ env });
  harnesses.push(h);
  const admin = await h.setupAdmin();
  const added = await admin.post('/api/users', {
    email: 'contributor@example.com',
    displayName: 'Contributor',
    role: 'contributor',
    password: 'contributor password 1',
  });
  expect(added.statusCode, added.body).toBe(201);
  const contributor = await h.signIn('contributor@example.com', 'contributor password 1');
  return { h, admin, contributor };
}

const codeOf = (body: string) => errorEnvelopeSchema.parse(JSON.parse(body)).error.code;

async function read(client: Client) {
  const response = await client.get(CUI_FILES_URL);
  expect(response.statusCode, response.body).toBe(200);
  return cuiFilesResponseSchema.parse(response.json());
}

async function changes(h: Harness) {
  const rows = await h.db.select().from(auditEvent).orderBy(asc(auditEvent.id));
  return rows.filter((row) => row.action === 'ops.cui_files_changed');
}

async function settingRows(h: Harness) {
  return h.db.select().from(opsSettings).where(eq(opsSettings.key, 'cuiFiles'));
}

describe('the CUI files setting', () => {
  it('CUI files turn on only on an installed Rampart, by an admin who read the note', async () => {
    // Not installed: anyone signed in reads it as off and not available; nobody can turn it on.
    const local = await world(false);
    for (const client of [local.admin, local.contributor]) {
      expect(await read(client)).toEqual({ available: false, on: false, changedAt: null });
    }
    const refused = await local.admin.put(CUI_FILES_URL, { on: true, understood: true });
    expect(refused.statusCode, refused.body).toBe(404);
    expect(codeOf(refused.body)).toBe('cui_files_unavailable');
    expect(await changes(local.h)).toEqual([]);
    expect(await settingRows(local.h)).toEqual([]);
    // A bad body is a 400 there too: the body is checked before the install.
    const badLocal = await local.admin.put(CUI_FILES_URL, { on: true });
    expect(codeOf(badLocal.body)).toBe('validation_failed');

    // Installed: available, and off until an admin turns it on.
    const { h, admin, contributor } = await world(true);
    expect(await read(admin)).toEqual({ available: true, on: false, changedAt: null });
    expect(await read(contributor)).toEqual({ available: true, on: false, changedAt: null });

    // Only an admin.
    const fromContributor = await contributor.put(CUI_FILES_URL, { on: true, understood: true });
    expect(fromContributor.statusCode).toBe(403);
    expect(codeOf(fromContributor.body)).toBe('forbidden');

    // Only once the note is read: anything but the two bodies is a 400.
    for (const body of [
      { on: true },
      { on: true, understood: false },
      { on: false, understood: true },
      { on: 'true', understood: true },
      { on: true, understood: true, by: 'someone' },
      {},
    ]) {
      const response = await admin.put(CUI_FILES_URL, body);
      expect(response.statusCode, JSON.stringify(body)).toBe(400);
      expect(codeOf(response.body)).toBe('validation_failed');
    }
    expect(await changes(h)).toEqual([]);

    // Off when it is already off (never set): 200, and nothing is written.
    const offAlready = await admin.put(CUI_FILES_URL, { on: false });
    expect(offAlready.statusCode, offAlready.body).toBe(200);
    expect(cuiFilesResponseSchema.parse(offAlready.json())).toEqual({
      available: true,
      on: false,
      changedAt: null,
    });
    expect(await settingRows(h)).toEqual([]);
    expect(await changes(h)).toEqual([]);

    // On: the row and one event, with before and after.
    const onAt = h.clock.now().toISOString();
    const turnedOn = await admin.put(CUI_FILES_URL, { on: true, understood: true });
    expect(turnedOn.statusCode, turnedOn.body).toBe(200);
    expect(cuiFilesResponseSchema.parse(turnedOn.json())).toEqual({
      available: true,
      on: true,
      changedAt: onAt,
    });
    const onSetting = { on: true, changedAt: onAt, changedBy: admin.user?.id };
    const [onEvent, ...noMore] = await changes(h);
    expect(noMore).toEqual([]);
    expect(onEvent).toMatchObject({
      actorUserId: admin.user?.id,
      entityType: 'ops_settings',
      entityId: 'cuiFiles',
      at: onAt,
    });
    expect(onEvent?.before).toBeNull();
    expect(JSON.parse(onEvent?.after ?? 'null')).toEqual(onSetting);
    expect(await read(contributor)).toEqual({ available: true, on: true, changedAt: onAt });

    // The same again, later: 200 with the first time kept, and no event.
    h.clock.advance(60_000);
    const repeat = await admin.put(CUI_FILES_URL, { on: true, understood: true });
    expect(repeat.statusCode).toBe(200);
    expect(cuiFilesResponseSchema.parse(repeat.json()).changedAt).toBe(onAt);
    expect(await changes(h)).toHaveLength(1);

    // Off: one more event, from on to off.
    h.clock.advance(60_000);
    const offAt = h.clock.now().toISOString();
    const turnedOff = await admin.put(CUI_FILES_URL, { on: false });
    expect(cuiFilesResponseSchema.parse(turnedOff.json())).toEqual({
      available: true,
      on: false,
      changedAt: offAt,
    });
    const events = await changes(h);
    expect(events).toHaveLength(2);
    expect(JSON.parse(events[1]?.before ?? 'null')).toEqual(onSetting);
    expect(JSON.parse(events[1]?.after ?? 'null')).toEqual({
      on: false,
      changedAt: offAt,
      changedBy: admin.user?.id,
    });
    expect(await read(contributor)).toEqual({ available: true, on: false, changedAt: offAt });

    // Every change sits in the audit chain.
    const verify = auditVerifyResponseSchema.parse((await admin.get('/api/audit/verify')).json());
    expect(verify.ok).toBe(true);
  });

  it('a stored setting that does not read is off, and only its key is logged', async () => {
    const { h, admin } = await world(true);
    await writeTx(h.db, async (tx) => {
      await tx.insert(opsSettings).values({
        key: 'cuiFiles',
        value: '{"on":"yes please"}',
        updatedBy: admin.user?.id ?? null,
        updatedAt: h.clock.now().toISOString(),
      });
    });
    const warnings: unknown[] = [];
    const log = { warn: (fields: unknown) => warnings.push(fields) };
    expect(await readCuiFiles(h.db, log)).toEqual({ on: false, changedAt: null });
    expect(warnings).toEqual([{ key: 'cuiFiles' }]);
    expect(await read(admin)).toEqual({ available: true, on: false, changedAt: null });
    // Turning it on over an unreadable row writes the row and audits from null.
    const turnedOn = await admin.put(CUI_FILES_URL, { on: true, understood: true });
    expect(turnedOn.statusCode).toBe(200);
    const [event] = await changes(h);
    expect(event?.before).toBeNull();
    expect(JSON.stringify(h.logs)).not.toContain('yes please');
  });
});
