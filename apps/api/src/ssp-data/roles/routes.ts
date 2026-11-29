import { z } from 'zod';
import {
  createSystemRoleRequestSchema,
  patchSystemRoleRequestSchema,
  roleResponseSchema,
  rolesResponseSchema,
} from '../../contract';
import { respond } from '../../respond';
import { actorOf } from '../common';
import type { SspDataRoutes } from '../routes';
import { createSystemRole, listSystemRoles, patchSystemRole, removeSystemRole } from './repository';

const roleParams = z.object({ id: z.string() });

/**
 * The SSP's system roles, under `/api/ssp/roles`: any signed-in user lists, creates, changes
 * and removes them. Removal is soft.
 */
export const registerSystemRoleRoutes: SspDataRoutes = (api, deps) => {
  api.get('/api/ssp/roles', async () =>
    respond(rolesResponseSchema, await listSystemRoles(deps.db)),
  );

  api.post('/api/ssp/roles', async (request, reply) => {
    const body = createSystemRoleRequestSchema.parse(request.body);
    const role = await createSystemRole(deps.db, body, actorOf(request, deps));
    return reply.code(201).send(respond(roleResponseSchema, { role }));
  });

  api.patch('/api/ssp/roles/:id', async (request) => {
    const { id } = roleParams.parse(request.params);
    const body = patchSystemRoleRequestSchema.parse(request.body);
    const role = await patchSystemRole(deps.db, id, body, actorOf(request, deps));
    return respond(roleResponseSchema, { role });
  });

  api.delete('/api/ssp/roles/:id', async (request, reply) => {
    const { id } = roleParams.parse(request.params);
    await removeSystemRole(deps.db, id, actorOf(request, deps));
    return reply.code(204).send();
  });
};
