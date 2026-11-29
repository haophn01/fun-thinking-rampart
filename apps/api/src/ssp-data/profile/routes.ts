import { patchSspProfileRequestSchema, sspProfileResponseSchema } from '../../contract';
import { respond } from '../../respond';
import { actorOf } from '../common';
import type { SspDataRoutes } from '../routes';
import { patchSspProfile, readSspProfile } from './repository';

/** The SSP profile, under `/api/ssp/profile`: any signed-in user reads and writes it. */
export const registerSspProfileRoutes: SspDataRoutes = (api, deps) => {
  api.get('/api/ssp/profile', async () =>
    respond(sspProfileResponseSchema, { profile: await readSspProfile(deps.db) }),
  );

  api.patch('/api/ssp/profile', async (request) => {
    const body = patchSspProfileRequestSchema.parse(request.body);
    const profile = await patchSspProfile(deps.db, body, actorOf(request, deps));
    return respond(sspProfileResponseSchema, { profile });
  });
};
