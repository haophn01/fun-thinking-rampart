import { z } from 'zod';
import {
  approvalResponseSchema,
  createApprovalRequestSchema,
  createRevisionRequestSchema,
  documentControlSchema,
  patchApprovalRequestSchema,
  revisionResponseSchema,
} from '../../contract';
import { respond } from '../../respond';
import { actorOf } from '../common';
import type { SspDataRoutes } from '../routes';
import {
  createApproval,
  createRevision,
  loadDocumentControl,
  patchApproval,
  removeApproval,
} from './repository';

const idParams = z.object({ id: z.string() });
const ADMIN_ONLY = { config: { role: 'admin' as const } };

/**
 * Document control, under `/api/ssp/document-control`, `/api/ssp/revisions`
 * and `/api/ssp/approvals`. Revisions are append-only (no update or delete route); approvals are
 * admin-only to write.
 */
export const registerDocumentControlRoutes: SspDataRoutes = (api, deps) => {
  api.get('/api/ssp/document-control', async () =>
    respond(documentControlSchema, await loadDocumentControl(deps.db, deps.now())),
  );

  api.post('/api/ssp/revisions', async (request, reply) => {
    const body = createRevisionRequestSchema.parse(request.body);
    const revision = await createRevision(deps.db, body, actorOf(request, deps));
    return reply.code(201).send(respond(revisionResponseSchema, { revision }));
  });

  api.post('/api/ssp/approvals', ADMIN_ONLY, async (request, reply) => {
    const body = createApprovalRequestSchema.parse(request.body);
    const approval = await createApproval(deps.db, body, actorOf(request, deps));
    return reply.code(201).send(respond(approvalResponseSchema, { approval }));
  });

  api.patch('/api/ssp/approvals/:id', ADMIN_ONLY, async (request) => {
    const { id } = idParams.parse(request.params);
    const body = patchApprovalRequestSchema.parse(request.body);
    return respond(approvalResponseSchema, {
      approval: await patchApproval(deps.db, id, body, actorOf(request, deps)),
    });
  });

  api.delete('/api/ssp/approvals/:id', ADMIN_ONLY, async (request, reply) => {
    const { id } = idParams.parse(request.params);
    await removeApproval(deps.db, id, actorOf(request, deps));
    return reply.code(204).send();
  });
};
