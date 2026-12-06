import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { asc } from 'drizzle-orm';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  bannedWordsIn,
  statusResponseSchema,
  updateCheckResponseSchema,
  updateDismissResponseSchema,
  type StatusResponse,
  type UpdateCheckState,
  type UpdateResultFile,
} from '../contract';
import { auditEvent } from '../db/tables';
import { ROUTE_MATRIX } from '../security/route-matrix';
import {
  ADMIN,
  createHarness,
  type Client,
  type Harness,
  type HarnessOptions,
} from '../testing/harness';
import { readOpsSetting } from './settings';
import { suiteTempDir } from '../testing/temp-dir';

const tempDir = suiteTempDir();

const CHECK = '/api/ops/updates/check';
const DISMISS = '/api/ops/updates/dismiss';
const STATUS = '/api/ops/status';
const RELEASE_URL = 'https://example.com/rampart/releases/v1.1.0';

const harnesses: Harness[] = [];
let root = '';

beforeAll(() => {
  root = tempDir('updates');
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

afterEach(async () => {
  for (const made of harnesses.splice(0)) await made.close();
});

async function harness(options: HarnessOptions = {}): Promise<Harness> {
  const made = await createHarness(options);
  harnesses.push(made);
  return made;
}

let folders = 0;
/** A data folder with an install.json for version 1.0.0, as Setup writes it. */
function dataFolder(): string {
  folders += 1;
  const dir = join(root, `data-${String(folders)}`);
  mkdirSync(join(dir, 'config'), { recursive: true });
  writeFileSync(
    join(dir, 'config', 'install.json'),
    JSON.stringify({ schema: 1, dataDir: dir, version: '1.0.0' }),
  );
  return dir;
}

const installedEnv = (dir: string) => ({ INSTALLED: 'true', RAMPART_DATA_DIR: dir });

function writeUpdateResult(dir: string, result: UpdateResultFile): void {
  writeFileSync(join(dir, 'config', 'update-result.json'), JSON.stringify(result));
}

async function statusOf(client: Client): Promise<StatusResponse> {
  const response = await client.get(STATUS);
  expect(response.statusCode, response.body).toBe(200);
  return statusResponseSchema.parse(response.json());
}

const updatesOf = (status: StatusResponse) => {
  const tile = status.checks.find((one) => one.id === 'updates');
  if (tile === undefined) throw new Error('no updates check');
  return tile;
};

/** The ops events with `action`, oldest first. */
async function eventsOf(h: Harness, action: string) {
  const rows = await h.db.select().from(auditEvent).orderBy(asc(auditEvent.id));
  return rows
    .filter((row) => row.action === action)
    .map((row) => ({
      entityType: row.entityType,
      entityId: row.entityId,
      after: JSON.parse(row.after ?? 'null') as unknown,
    }));
}

/** Sends a matrix entry's sample request as `client`. */
function sendSample(client: Client, key: string): Promise<LightMyRequestResponse> {
  const entry = ROUTE_MATRIX[key];
  if (entry === undefined) throw new Error(`no matrix entry for ${key}`);
  const method = key.split(' ')[0] as 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  const { upload, body } = entry.sample;
  if (upload !== undefined) return client.upload(entry.sample.url, upload.bytes, upload.fileName);
  return client.request(method, entry.sample.url, body === undefined ? {} : { body });
}

/** The routes that end or lock the admin's session go last, so every other one runs signed in. */
const SESSION_ENDERS = ['POST /api/session/lock', 'DELETE /api/session'];

describe('updates', () => {
  it('Check for updates reaches out only when clicked', async () => {
    const dir = dataFolder();
    const h = await harness({ env: installedEnv(dir) });
    const admin = await h.setupAdmin();
    // A second session for the clicks: the samples below lock and end the first one.
    const fresh = await h.signIn(ADMIN.email, ADMIN.password);

    // Every other route, with its sample request, makes no outbound request.
    const keys = Object.keys(ROUTE_MATRIX).filter((key) => key !== `POST ${CHECK}`);
    keys.sort((a, b) => Number(SESSION_ENDERS.includes(a)) - Number(SESSION_ENDERS.includes(b)));
    for (const key of keys) await sendSample(admin, key);
    expect(h.ops.feedChecks).toEqual([]);

    // Each click asks the feed once, with the installed version, and is stored and audited.
    const answers: [UpdateCheckState, string | null, string | null][] = [
      ['up-to-date', '1.0.0', null],
      ['available', '1.1.0', RELEASE_URL],
      ['offline', null, null],
      ['unavailable', null, null],
    ];
    const statuses: StatusResponse[] = [];
    for (const [state, latest, url] of answers) {
      h.clock.advance(60_000);
      h.ops.answerFeed({ state, latest, url });
      const response = await fresh.post(CHECK);
      expect(response.statusCode, response.body).toBe(200);
      const checkedAt = h.clock.now().toISOString();
      expect(updateCheckResponseSchema.parse(response.json())).toEqual({
        state,
        installed: '1.0.0',
        latest,
        url,
        checkedAt,
      });
      expect(await readOpsSetting(h.db, 'updateCheck', { warn: () => undefined })).toEqual({
        checkedAt,
        state,
        latest,
        url,
      });
      const tile = updatesOf(await statusOf(fresh));
      statuses.push(await statusOf(fresh));
      if (state === 'up-to-date') expect(tile).toMatchObject({ state: 'go' });
      if (state === 'available') {
        expect(tile).toMatchObject({ state: 'nogo', line: 'Rampart 1.1.0 is ready to install' });
      }
      // Offline says everything else works; unavailable says whom to ask.
      if (state === 'offline') {
        expect(tile.state).toBe('na');
        expect(tile.line).toContain('Everything else works.');
      }
      if (state === 'unavailable') {
        expect(tile).toMatchObject({
          state: 'na',
          line: 'Rampart can’t check for updates yet. Ask the person who helps you.',
        });
      }
    }
    expect(h.ops.feedChecks).toEqual(['1.0.0', '1.0.0', '1.0.0', '1.0.0']);
    const events = await eventsOf(h, 'ops.update_checked');
    expect(events).toHaveLength(4);
    expect(events.map((event) => [event.entityType, event.entityId])).toEqual(
      Array.from({ length: 4 }, () => ['ops_settings', 'updateCheck']),
    );
    for (const status of statuses) {
      for (const text of [
        ...status.checks.map((one) => one.line),
        ...(status.answer.kind === 'todo'
          ? [status.answer.title, status.answer.text, status.answer.action.label]
          : []),
      ]) {
        expect(bannedWordsIn(text), text).toEqual([]);
      }
    }

    // Outside an installed Rampart there is no installed version: the feed gets null, and the
    // check says it can't tell (the real feed then sends nothing).
    const local = await harness();
    const localAdmin = await local.setupAdmin();
    const answer = await localAdmin.post(CHECK);
    expect(answer.statusCode, answer.body).toBe(200);
    expect(answer.json()).toMatchObject({ state: 'unavailable', installed: null });
    expect(local.ops.feedChecks).toEqual([null]);
  });

  it('a failed update stays on the page until dismissed', async () => {
    const dir = dataFolder();
    const h = await harness({ env: installedEnv(dir) });
    let admin = await h.setupAdmin();
    const firstAt = new Date(h.clock.now().getTime() - 3_600_000).toISOString();
    const reason = 'Rampart didn’t start after the update.';
    writeUpdateResult(dir, {
      schema: 1,
      outcome: 'rolled-back',
      from: '1.0.0',
      to: '1.1.0',
      at: firstAt,
      reason,
      backup: 'Rampart-backup-20261201T020000Z.rampart',
    });

    // NO GO, saying Rampart went back, with the failed-update steps; the reason is for the helper.
    let status = await statusOf(admin);
    expect(updatesOf(status)).toMatchObject({
      state: 'nogo',
      line: 'The update to 1.1.0 didn’t work, so Rampart went back to 1.0.0',
    });
    expect(updatesOf(status).details.join('\n')).toContain(reason);
    expect(status.checks.find((one) => one.id === 'updates')?.state).toBe('nogo');

    // It stays, every time the page asks, until an admin dismisses it.
    h.clock.advance(7 * 24 * 3_600_000);
    // A new session: the last one ended while the clock moved on.
    admin = await h.signIn(ADMIN.email, ADMIN.password);
    expect(updatesOf(await statusOf(admin)).state).toBe('nogo');
    const dismissed = await admin.post(DISMISS);
    expect(dismissed.statusCode, dismissed.body).toBe(200);
    expect(updateDismissResponseSchema.parse(dismissed.json())).toEqual({
      at: h.clock.now().toISOString(),
      resultAt: firstAt,
    });
    status = await statusOf(admin);
    expect(updatesOf(status)).toMatchObject({ state: 'na' });
    expect(await eventsOf(h, 'ops.update_failure_dismissed')).toEqual([
      {
        entityType: 'ops_settings',
        entityId: 'updateDismissed',
        after: { at: h.clock.now().toISOString(), resultAt: firstAt },
      },
    ]);
    // After a restart too.
    const reopened = await h.reopen();
    harnesses.push(reopened);
    const again = await reopened.signIn(ADMIN.email, ADMIN.password);
    expect(updatesOf(await statusOf(again)).state).toBe('na');

    // A newer failure shows again, and is dismissed on its own.
    const secondAt = reopened.clock.now().toISOString();
    writeUpdateResult(dir, {
      schema: 1,
      outcome: 'rolled-back',
      from: '1.0.0',
      to: '1.2.0',
      at: secondAt,
      reason: null,
      backup: null,
    });
    status = await statusOf(again);
    expect(updatesOf(status)).toMatchObject({
      state: 'nogo',
      line: 'The update to 1.2.0 didn’t work, so Rampart went back to 1.0.0',
    });
    expect(status.answer).toMatchObject({
      check: 'backup',
    });
    reopened.clock.advance(1000);
    expect((await again.post(DISMISS)).json()).toMatchObject({ resultAt: secondAt });
    expect(updatesOf(await statusOf(again)).state).toBe('na');

    // An update that worked is no problem, and a dismissal with nothing failed covers nothing.
    writeUpdateResult(dir, {
      schema: 1,
      outcome: 'updated',
      from: '1.0.0',
      to: '1.2.0',
      at: reopened.clock.now().toISOString(),
      reason: null,
      backup: 'Rampart-backup-20261201T020000Z.rampart',
    });
    expect(updatesOf(await statusOf(again)).state).toBe('na');
    expect((await again.post(DISMISS)).json()).toMatchObject({ resultAt: null });

    // A contributor can't dismiss it.
    await again.post('/api/users', {
      email: 'carl@example.com',
      displayName: 'Carl Contributor',
      role: 'contributor',
      password: 'contributor password',
    });
    const carl = await reopened.signIn('carl@example.com', 'contributor password');
    expect((await carl.post(DISMISS)).statusCode).toBe(403);
    expect((await carl.post(CHECK)).statusCode).toBe(403);
  });
});
