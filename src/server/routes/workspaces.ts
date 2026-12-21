import { Router } from 'express';
import { z } from 'zod';
import {
  CreateWorkspaceRequestSchema,
  WorkspaceIdParamSchema,
} from '../../shared/api.js';
import type { Workspace } from '../../shared/domain.js';
import { NonNegativeIntSchema } from '../../shared/domain.js';
import { ForbiddenError, NotFoundError } from '../../shared/errors.js';
import type { AuthContext } from '../../shared/roles.js';
import type { ApiStore } from '../app.js';
import { requireAuth } from '../middleware/authenticate.js';
import { requireRole } from '../middleware/rbac.js';

// Strict: ownerId/tokensUsed/workspaceId can never be client-supplied.
const CreateWorkspaceBodySchema = CreateWorkspaceRequestSchema.strict();

const UpdateWorkspaceBodySchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    monthlyTokenBudget: NonNegativeIntSchema.optional(),
  })
  .strict()
  .refine((b) => b.name !== undefined || b.monthlyTokenBudget !== undefined, {
    message: 'At least one of name or monthlyTokenBudget is required',
  });

export function toWorkspaceResponse(ws: Workspace) {
  return {
    workspaceId: ws.workspaceId,
    name: ws.name,
    ownerId: ws.ownerId,
    monthlyTokenBudget: ws.monthlyTokenBudget,
    tokensUsed: ws.tokensUsed,
  };
}

/** Admins and viewers (read-only auditors) can see every workspace; evaluators only their own. */
function canReadAll(auth: AuthContext): boolean {
  return auth.role === 'admin' || auth.role === 'viewer';
}

async function loadAccessibleWorkspace(store: ApiStore, auth: AuthContext, rawId: unknown): Promise<Workspace> {
  const { workspaceId } = WorkspaceIdParamSchema.parse({ workspaceId: rawId });
  const ws = await store.findWorkspaceById(workspaceId);
  if (!ws) {
    throw new NotFoundError('Workspace not found');
  }
  if (!canReadAll(auth) && ws.ownerId !== auth.userId) {
    throw new ForbiddenError('No access to this workspace');
  }
  return ws;
}

export function createWorkspacesRouter({ store }: { store: ApiStore }): Router {
  const router = Router();

  router.post('/', requireRole('admin', 'evaluator'), async (req, res) => {
    const auth = requireAuth(req);
    const body = CreateWorkspaceBodySchema.parse(req.body);
    const ws = await store.createWorkspace({
      name: body.name,
      ownerId: auth.userId,
      monthlyTokenBudget: body.monthlyTokenBudget,
    });
    res.status(201).json(toWorkspaceResponse(ws));
  });

  router.get('/', async (req, res) => {
    const auth = requireAuth(req);
    const list = await store.listWorkspaces(canReadAll(auth) ? {} : { ownerId: auth.userId });
    res.status(200).json({ workspaces: list.map(toWorkspaceResponse) });
  });

  router.get('/:workspaceId', async (req, res) => {
    const auth = requireAuth(req);
    const ws = await loadAccessibleWorkspace(store, auth, req.params.workspaceId);
    res.status(200).json(toWorkspaceResponse(ws));
  });

  router.patch('/:workspaceId', requireRole('admin', 'evaluator'), async (req, res) => {
    const auth = requireAuth(req);
    const ws = await loadAccessibleWorkspace(store, auth, req.params.workspaceId);
    if (auth.role !== 'admin' && ws.ownerId !== auth.userId) {
      throw new ForbiddenError('Only the workspace owner or an admin can update it');
    }
    const patch = UpdateWorkspaceBodySchema.parse(req.body);
    const updated = await store.updateWorkspace(ws.workspaceId, patch);
    res.status(200).json(toWorkspaceResponse(updated));
  });

  return router;
}
