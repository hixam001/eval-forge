import { Router } from 'express';
import { z } from 'zod';
import { NotFoundError } from '../../shared/errors.js';
import type { ApiStore } from '../app.js';
import { requireRole } from '../middleware/rbac.js';

const ModelIdParamSchema = z.object({ modelId: z.coerce.number().int().positive() });

export const CreateModelBodySchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    provider: z.string().trim().min(1).max(50),
    quantization: z.string().trim().min(1).max(20),
    costPer1kTokens: z.number().finite().nonnegative(),
  })
  .strict();

const UpdateModelBodySchema = CreateModelBodySchema.partial()
  .strict()
  .refine((b) => Object.keys(b).length > 0, { message: 'At least one field is required' });

export function createModelsRouter({ store }: { store: ApiStore }): Router {
  const router = Router();
  const adminOnly = requireRole('admin');

  router.get('/', async (_req, res) => {
    res.status(200).json({ models: await store.listModels() });
  });

  router.get('/:modelId', async (req, res) => {
    const { modelId } = ModelIdParamSchema.parse(req.params);
    const model = await store.findModelById(modelId);
    if (!model) throw new NotFoundError('Model not found');
    res.status(200).json(model);
  });

  router.post('/', adminOnly, async (req, res) => {
    const body = CreateModelBodySchema.parse(req.body);
    res.status(201).json(await store.createModel(body));
  });

  router.patch('/:modelId', adminOnly, async (req, res) => {
    const { modelId } = ModelIdParamSchema.parse(req.params);
    const patch = UpdateModelBodySchema.parse(req.body);
    res.status(200).json(await store.updateModel(modelId, patch));
  });

  router.put('/:modelId', adminOnly, async (req, res) => {
    const { modelId } = ModelIdParamSchema.parse(req.params);
    const body = CreateModelBodySchema.parse(req.body);
    res.status(200).json(await store.updateModel(modelId, body));
  });

  router.delete('/:modelId', adminOnly, async (req, res) => {
    const { modelId } = ModelIdParamSchema.parse(req.params);
    await store.deleteModel(modelId);
    res.status(204).end();
  });

  return router;
}
