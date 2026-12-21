import { Router } from 'express';
import { z } from 'zod';
import { BenchmarkSuiteCategorySchema } from '../../shared/domain.js';
import { NotFoundError } from '../../shared/errors.js';
import type { ApiStore } from '../app.js';
import { requireRole } from '../middleware/rbac.js';

const SuiteIdParamSchema = z.object({ suiteId: z.coerce.number().int().positive() });

export const CreateSuiteBodySchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    category: BenchmarkSuiteCategorySchema,
    taskCount: z.number().int().positive(),
  })
  .strict();

const UpdateSuiteBodySchema = CreateSuiteBodySchema.partial()
  .strict()
  .refine((b) => Object.keys(b).length > 0, { message: 'At least one field is required' });

export function createSuitesRouter({ store }: { store: ApiStore }): Router {
  const router = Router();
  const adminOnly = requireRole('admin');

  router.get('/', async (_req, res) => {
    res.status(200).json({ suites: await store.listSuites() });
  });

  router.get('/:suiteId', async (req, res) => {
    const { suiteId } = SuiteIdParamSchema.parse(req.params);
    const suite = await store.findSuiteById(suiteId);
    if (!suite) throw new NotFoundError('Benchmark suite not found');
    res.status(200).json(suite);
  });

  router.post('/', adminOnly, async (req, res) => {
    const body = CreateSuiteBodySchema.parse(req.body);
    res.status(201).json(await store.createSuite(body));
  });

  router.patch('/:suiteId', adminOnly, async (req, res) => {
    const { suiteId } = SuiteIdParamSchema.parse(req.params);
    const patch = UpdateSuiteBodySchema.parse(req.body);
    res.status(200).json(await store.updateSuite(suiteId, patch));
  });

  router.put('/:suiteId', adminOnly, async (req, res) => {
    const { suiteId } = SuiteIdParamSchema.parse(req.params);
    const body = CreateSuiteBodySchema.parse(req.body);
    res.status(200).json(await store.updateSuite(suiteId, body));
  });

  router.delete('/:suiteId', adminOnly, async (req, res) => {
    const { suiteId } = SuiteIdParamSchema.parse(req.params);
    await store.deleteSuite(suiteId);
    res.status(204).end();
  });

  return router;
}
