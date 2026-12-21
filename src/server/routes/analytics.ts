import { Router } from 'express';
import { z } from 'zod';
import { ToolFailuresQuerySchema } from '../../shared/api.js';
import type { ApiStore } from '../app.js';
import type { TraceRepository } from '../db/mongo/index.js';
import { requireAuth } from '../middleware/authenticate.js';
import { loadRunForRead, withMongoGuard } from './runs.js';

const StrictToolFailuresQuerySchema = z
  .object({
    runId: z
      .union([z.string().trim().min(1), z.number()])
      .pipe(ToolFailuresQuerySchema.shape.runId),
  })
  .strict();

export interface AnalyticsRouterOptions {
  store: ApiStore;
  traceRepository: TraceRepository;
  logError?: (err: unknown) => void;
}

export function createAnalyticsRouter(options: AnalyticsRouterOptions): Router {
  const { store, traceRepository, logError } = options;
  const router = Router();

  // GET /api/v1/analytics/tool-failures?runId={id}
  router.get('/tool-failures', async (req, res) => {
    const auth = requireAuth(req);
    const { runId } = StrictToolFailuresQuerySchema.parse(req.query);

    await loadRunForRead(store, auth, runId);

    const analytics = await withMongoGuard(
      () => traceRepository.getToolFailureAndLatencyAnalytics(runId),
      logError,
    );

    res.status(200).json({
      runId,
      tools: analytics.tools,
      latencyBuckets: analytics.latencyBuckets,
    });
  });

  return router;
}
