import { Router } from 'express';
import { z } from 'zod';
import { LeaderboardQuerySchema } from '../../shared/api.js';
import { NotFoundError } from '../../shared/errors.js';
import type { ApiStore } from '../app.js';
import { requireAuth } from '../middleware/authenticate.js';

const StrictLeaderboardQuerySchema = z
  .object({
    suiteId: z
      .union([z.string().trim().min(1), z.number()])
      .pipe(LeaderboardQuerySchema.shape.suiteId),
  })
  .strict();

export interface LeaderboardsRouterOptions {
  store: ApiStore;
}

export function createLeaderboardsRouter({ store }: LeaderboardsRouterOptions): Router {
  const router = Router();

  // GET /api/v1/leaderboards?suiteId={id}
  router.get('/', async (req, res) => {
    requireAuth(req);
    const { suiteId } = StrictLeaderboardQuerySchema.parse(req.query);

    const suite = await store.findSuiteById(suiteId);
    if (!suite) {
      throw new NotFoundError('Benchmark suite not found');
    }

    const rankings = await store.getSuiteLeaderboard(suiteId);
    res.status(200).json({
      suiteId,
      rankings,
    });
  });

  return router;
}
