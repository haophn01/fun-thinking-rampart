import type { FastifyInstance } from 'fastify';
import { FILE_CHECK_URL, fileCheckStateSchema } from '../contract';
import { AppError } from '../errors';
import { respond } from '../respond';
import type { ApiDeps } from '../routes';
import { createRecheck } from './recheck';

/**
 * "Check all files now" (`FILE_CHECK_URL`), registered by `registerOpsRoutes` inside the session
 * guard: admins only, each route with its entry in `RECHECK_ROUTE_MATRIX`. The re-check's night
 * rounds start when the app is ready (on an installed Rampart only) and stop when it closes.
 */
export function registerRecheckRoutes(app: FastifyInstance, deps: ApiDeps): void {
  const recheck = createRecheck({
    db: deps.db,
    store: deps.store,
    keys: deps.keys,
    scanner: deps.scanner,
    antivirus: deps.antivirus,
    installed: deps.config.installed,
    now: deps.now,
    log: app.log,
  });
  app.addHook('onReady', (done) => {
    recheck.start();
    done();
  });
  app.addHook('onClose', async () => {
    await recheck.stop();
  });

  const admin = { config: { role: 'admin' } } as const;

  app.get(FILE_CHECK_URL, admin, async () => respond(fileCheckStateSchema, await recheck.state()));

  // Starts a pass and answers at once; a press while one runs starts nothing.
  app.post(FILE_CHECK_URL, admin, async (request, reply) => {
    const by = request.auth?.user.id;
    if (by === undefined) throw new AppError('unauthenticated', 'Sign in to continue.');
    void recheck.runNow(by, request.id);
    return reply.code(202).send(respond(fileCheckStateSchema, await recheck.state()));
  });
}
