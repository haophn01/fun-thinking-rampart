import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  backupPlaceResponseSchema,
  backupPlacesResponseSchema,
  backupRunResponseSchema,
  backupsResponseSchema,
  recoverySheetCheckRequestSchema,
  recoverySheetConfirmRequestSchema,
  recoverySheetCreatedSchema,
  recoverySheetStateSchema,
  saveBackupPlaceRequestSchema,
} from '../contract';
import { AppError } from '../errors';
import { respond } from '../respond';
import type { ApiDeps } from '../routes';
import { readSecretKey } from '../security/secret-key';
import { createBackupGate, createBackups, relockThenBackUp, scheduledJobs } from './backups';
import {
  checkSheet,
  confirmSheetWords,
  createSheet,
  readSheetState,
  recordHelperCopy,
  type SheetDeps,
} from './recovery-sheet';
import { createBackupScheduler } from './scheduler';
import type { WriteContext } from './settings';

/** Who is writing, now, from the signed-in admin's request. */
function writeContext(deps: ApiDeps, request: FastifyRequest): WriteContext {
  const actorUserId = request.auth?.user.id;
  if (actorUserId === undefined) throw new AppError('unauthenticated', 'Sign in to continue.');
  return { actorUserId, at: deps.now(), requestId: request.id, log: request.log };
}

/**
 * The Backups page's routes (`/api/ops/backups*` and `/api/ops/recovery-sheet*`, contract "Ops
 * api" › Routes), registered by `registerOpsRoutes` inside the session guard, each an admin's,
 * with its entry in `BACKUP_ROUTE_MATRIX`. On an installed Rampart whose runners say so
 * (`deps.ops.scheduler`), the backup schedule starts with the app and stops when it closes.
 */
export const registerBackupRoutes = (app: FastifyInstance, deps: ApiDeps): void => {
  const dataDir = deps.config.installed ? deps.config.dataDir : null;
  const gate = createBackupGate(deps.ops.engine);
  const backups = createBackups({ db: deps.db, dataDir, gate, platform: deps.machine.platform });
  let masterKey: Buffer | null = null;
  const sheets: SheetDeps = {
    db: deps.db,
    dataDir,
    masterKey: () => (masterKey ??= readSecretKey(deps.config)),
  };

  const scheduler = createBackupScheduler({
    installed: deps.ops.scheduler && dataDir !== null,
    jobs: scheduledJobs(gate),
    read: () => backups.scheduleView(app.log),
    now: deps.now,
    log: app.log,
  });
  app.addHook('onReady', (done) => {
    scheduler.start();
    done();
  });
  app.addHook('onClose', (_instance, done) => {
    scheduler.stop();
    done();
  });

  const admin = { config: { role: 'admin' } } as const;

  app.get('/api/ops/backups', admin, async (request) =>
    respond(backupsResponseSchema, await backups.view(request.log)),
  );

  app.get('/api/ops/backups/places', admin, async (request) =>
    respond(backupPlacesResponseSchema, await backups.places(request.log)),
  );

  app.put('/api/ops/backups/place', admin, async (request) => {
    const body = saveBackupPlaceRequestSchema.parse(request.body);
    const place = await backups.savePlace(body, writeContext(deps, request));
    return respond(backupPlaceResponseSchema, { place });
  });

  app.post('/api/ops/backups/run', admin, async (request, reply) => {
    const started = await backups.backUpNow(writeContext(deps, request), request.log);
    return reply.code(202).send(respond(backupRunResponseSchema, started));
  });

  app.get('/api/ops/recovery-sheet', admin, async (request) =>
    respond(recoverySheetStateSchema, await readSheetState(sheets, deps.now(), request.log)),
  );

  app.post('/api/ops/recovery-sheet', admin, async (request, reply) => {
    const created = await createSheet(sheets, writeContext(deps, request));
    return reply
      .code(201)
      .header('cache-control', 'no-store')
      .send(respond(recoverySheetCreatedSchema, created));
  });

  app.post('/api/ops/recovery-sheet/confirm', admin, async (request) => {
    const body = recoverySheetConfirmRequestSchema.parse(request.body);
    const state = await confirmSheetWords(sheets, body, writeContext(deps, request));
    // The answer doesn't wait: a re-lock takes minutes and a backup hours.
    void relockThenBackUp(gate, app.log);
    return respond(recoverySheetStateSchema, state);
  });

  app.post('/api/ops/recovery-sheet/check', admin, async (request) => {
    const body = recoverySheetCheckRequestSchema.parse(request.body);
    return respond(
      recoverySheetStateSchema,
      await checkSheet(sheets, body, writeContext(deps, request)),
    );
  });

  app.post('/api/ops/recovery-sheet/helper-copy', admin, async (request) =>
    respond(recoverySheetStateSchema, await recordHelperCopy(sheets, writeContext(deps, request))),
  );
};
