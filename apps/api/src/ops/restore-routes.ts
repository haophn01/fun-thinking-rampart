import { join } from 'node:path';
import { count } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { recordAudit } from '../audit/record';
import {
  restoreListQuerySchema,
  restoreListResponseSchema,
  restoreRequestSchema,
  restoreStartedResponseSchema,
  restoreStateResponseSchema,
  setupRestoreResponseSchema,
  updateCheckResponseSchema,
  updateDismissResponseSchema,
  type RestoreRequest,
} from '../contract';
import { first, writeTx, type AppDb } from '../db';
import { user } from '../db/tables';
import { AppError } from '../errors';
import { respond } from '../respond';
import type { ApiDeps } from '../routes';
import { fromAnotherComputer } from '../security/this-computer';
import {
  NO_DRIVES,
  checkedLocalPlace,
  checkedPlace,
  createRestoreRunner,
  listPlace,
  type DriveLister,
} from './restore';
import { readOpsSetting, type WriteContext } from './settings';
import { askFeed, dismissUpdateFailure, installedVersion, saveUpdateCheck } from './updates';

/** Whether no user exists yet: the window before the first admin, when setup is open. */
async function noUserYet(db: Pick<AppDb, 'select'>): Promise<boolean> {
  const row = first(await db.select({ n: count() }).from(user).limit(1));
  return (row?.n ?? 0) === 0;
}

const NOT_INSTALLED = 'Restoring works only on Rampart installed by Setup.';
const SET_UP_ALREADY =
  'Rampart is already set up here. Sign in, and an admin can restore from Backups.';
const NO_PLACE = 'Choose the folder or drive your backups are in.';
const RESTORE_HERE_ONLY =
  'Restoring before the first admin works only on the computer Rampart is installed on.';

/** Who is writing, now, from the signed-in admin's request. */
function writeContext(deps: ApiDeps, request: FastifyRequest): WriteContext {
  const actorUserId = request.auth?.user.id;
  if (actorUserId === undefined) throw new AppError('unauthenticated', 'Sign in to continue.');
  return { actorUserId, at: deps.now(), requestId: request.id, log: request.log };
}

/**
 * The restore and update routes (`/api/ops/restore*`, `/api/setup/restore`, `/api/ops/updates/*`,
 * contract "Ops api" › Routes), registered by `registerOpsRoutes` inside the session guard. Each
 * has its entry in `RESTORE_ROUTE_MATRIX`. `listDrives` is the drive list the setup restore
 * shows.
 */
export function registerRestoreRoutes(
  app: FastifyInstance,
  deps: ApiDeps,
  listDrives: DriveLister = NO_DRIVES,
): void {
  const dataDir = deps.config.installed ? deps.config.dataDir : null;
  const platform = process.platform;
  const runner = createRestoreRunner({
    dataDir,
    engine: deps.ops.engine,
    restoreTask: deps.ops.restoreTask,
    now: deps.now,
    log: app.log,
  });

  /** The folder a restore reads: the one given (checked), or the saved backup place. */
  async function placeOf(
    request: FastifyRequest,
    given: string | undefined,
  ): Promise<string | null> {
    if (given !== undefined) return checkedPlace(given, platform);
    return (await readOpsSetting(deps.db, 'backupPlace', request.log))?.path ?? null;
  }

  /** Stages and hands over one restore; `record` runs once the backup is unlocked. */
  async function restore(body: RestoreRequest, place: string, record: () => Promise<void>) {
    await runner.start({ file: join(place, body.file), secret: body.unlock, record });
    return respond(restoreStartedResponseSchema, { state: 'staging' });
  }

  // ---------- an admin's restore ----------

  app.get('/api/ops/restore', { config: { role: 'admin' } }, async (request) => {
    const { place } = restoreListQuerySchema.parse(request.query);
    if (dataDir === null) return respond(restoreListResponseSchema, { available: false });
    const chosen = await placeOf(request, place);
    const backups = chosen === null ? [] : await listPlace(dataDir, chosen, request.log);
    return respond(restoreListResponseSchema, { available: true, place: chosen, backups });
  });

  app.post('/api/ops/restore', { config: { role: 'admin' } }, async (request, reply) => {
    const body = restoreRequestSchema.parse(request.body);
    if (dataDir === null) throw new AppError('restore_unavailable', NOT_INSTALLED);
    const place = await placeOf(request, body.place);
    if (place === null) throw new AppError('backup_not_found', NO_PLACE);
    const context = writeContext(deps, request);
    const answer = await restore(body, place, () =>
      writeTx(deps.db, async (tx) => {
        await recordAudit(tx, {
          at: deps.now(),
          actorUserId: context.actorUserId,
          action: 'ops.restore_started',
          entityType: 'ops_settings',
          entityId: 'backupPlace',
          before: null,
          after: { file: body.file, place, unlockedWith: body.unlock.method },
          requestId: request.id,
        });
      }),
    );
    return reply.code(202).send(answer);
  });

  app.get('/api/ops/restore/result', { config: { public: true } }, (request) =>
    respond(restoreStateResponseSchema, runner.state(request.log)),
  );

  // ---------- a new computer's restore, before the first admin ----------

  /**
   * Before the first admin, an installed Rampart restores only for someone at the PC it is on:
   * another computer is refused before any drive is listed or any place is read.
   */
  function assertHere(request: FastifyRequest): void {
    if (fromAnotherComputer(deps.config, request.ip)) {
      throw new AppError('restore_unavailable', RESTORE_HERE_ONLY);
    }
  }

  app.get('/api/setup/restore', { config: { public: true } }, async (request) => {
    if (!(await noUserYet(deps.db))) throw new AppError('restore_unavailable', SET_UP_ALREADY);
    assertHere(request);
    const { place } = restoreListQuerySchema.parse(request.query);
    if (dataDir === null) {
      return respond(setupRestoreResponseSchema, { available: false, drives: [], backups: [] });
    }
    const drives = await listDrives();
    const backups =
      place === undefined
        ? []
        : await listPlace(dataDir, checkedLocalPlace(place, drives), request.log);
    return respond(setupRestoreResponseSchema, { available: true, drives, backups });
  });

  app.post('/api/setup/restore', { config: { public: true } }, async (request, reply) => {
    if (!(await noUserYet(deps.db))) throw new AppError('restore_unavailable', SET_UP_ALREADY);
    if (dataDir === null) throw new AppError('restore_unavailable', NOT_INSTALLED);
    assertHere(request);
    const body = restoreRequestSchema.parse(request.body);
    if (body.place === undefined) throw new AppError('backup_not_found', NO_PLACE);
    const place = checkedLocalPlace(body.place, await listDrives());
    // No one is signed in to name, so no event: but if the first admin was made meanwhile, the
    // window has closed and the restore stops.
    const answer = await restore(body, place, async () => {
      if (!(await noUserYet(deps.db))) throw new AppError('restore_unavailable', SET_UP_ALREADY);
    });
    return reply.code(202).send(answer);
  });

  // ---------- Check for updates ----------

  app.post('/api/ops/updates/check', { config: { role: 'admin' } }, async (request) => {
    const context = writeContext(deps, request);
    const found = await askFeed(
      deps.ops.updateFeed,
      installedVersion(dataDir, request.log),
      context.at,
    );
    await writeTx(deps.db, (tx) => saveUpdateCheck(tx, found, context));
    return respond(updateCheckResponseSchema, found);
  });

  app.post('/api/ops/updates/dismiss', { config: { role: 'admin' } }, async (request) => {
    const context = writeContext(deps, request);
    const dismissed = await writeTx(deps.db, (tx) =>
      dismissUpdateFailure(tx, dataDir, { ...context, log: request.log }),
    );
    return respond(updateDismissResponseSchema, dismissed);
  });
}
