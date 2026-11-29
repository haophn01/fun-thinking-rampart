import { z } from 'zod';
import {
  createServiceProviderRequestSchema,
  patchServiceProviderRequestSchema,
  providerResponseSchema,
  providersResponseSchema,
} from '../../contract';
import { respond } from '../../respond';
import { actorOf } from '../common';
import type { SspDataRoutes } from '../routes';
import { createProvider, listProviders, patchProvider, removeProvider } from './repository';

const idParams = z.object({ id: z.string() });

/** Service providers, under `/api/ssp/providers`: any signed-in user reads and writes them. */
export const registerServiceProviderRoutes: SspDataRoutes = (api, deps) => {
  api.get('/api/ssp/providers', async () =>
    respond(providersResponseSchema, { providers: await listProviders(deps.db) }),
  );

  api.post('/api/ssp/providers', async (request, reply) => {
    const body = createServiceProviderRequestSchema.parse(request.body);
    const provider = await createProvider(deps.db, body, actorOf(request, deps));
    return reply.code(201).send(respond(providerResponseSchema, { provider }));
  });

  api.patch('/api/ssp/providers/:id', async (request) => {
    const { id } = idParams.parse(request.params);
    const body = patchServiceProviderRequestSchema.parse(request.body);
    return respond(providerResponseSchema, {
      provider: await patchProvider(deps.db, id, body, actorOf(request, deps)),
    });
  });

  api.delete('/api/ssp/providers/:id', async (request, reply) => {
    const { id } = idParams.parse(request.params);
    await removeProvider(deps.db, id, actorOf(request, deps));
    return reply.code(204).send();
  });
};
