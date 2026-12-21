import { Router } from 'express';
import { z } from 'zod';
import {
  AppendTraceRequestSchema,
  FinalizeRunRequestSchema,
  RunIdParamSchema,
  StartEvalRunRequestSchema,
  WorkspaceIdParamSchema,
} from '../../shared/api.js';
import { EvalRunStatusSchema } from '../../shared/domain.js';
import type { EvalRun, Workspace } from '../../shared/domain.js';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ServiceUnavailableError,
  ValidationError,
} from '../../shared/errors.js';
import type { AuthContext } from '../../shared/roles.js';
import type { ApiStore } from '../app.js';
import { MongoRepositoryError, type TraceRepository } from '../db/mongo/index.js';
import { requireAuth } from '../middleware/authenticate.js';
import { requireRole } from '../middleware/rbac.js';

const StartEvalRunBodySchema = StartEvalRunRequestSchema.strict();

const ListWorkspaceRunsQuerySchema = z
  .object({
    status: EvalRunStatusSchema.optional(),
  })
  .strict();

const AppendTraceBodySchema = AppendTraceRequestSchema.strict().refine(
  (body) => body.prompt.trim().length > 0,
  {
    message: 'prompt must not be blank',
    path: ['prompt'],
  },
);

const FinalizeRunBodySchema = FinalizeRunRequestSchema.strict();

/** Admins and viewers (read-only auditors) can read all workspaces; evaluators only their own. */
export function canReadAllWorkspaces(auth: AuthContext): boolean {
  return auth.role === 'admin' || auth.role === 'viewer';
}

export async function loadWorkspaceForRead(
  store: ApiStore,
  auth: AuthContext,
  workspaceId: number,
): Promise<Workspace> {
  const ws = await store.findWorkspaceById(workspaceId);
  if (!ws) {
    throw new NotFoundError('Workspace not found');
  }
  if (!canReadAllWorkspaces(auth) && ws.ownerId !== auth.userId) {
    throw new ForbiddenError('No access to this workspace');
  }
  return ws;
}

export async function loadWorkspaceForWrite(
  store: ApiStore,
  auth: AuthContext,
  workspaceId: number,
): Promise<Workspace> {
  const ws = await store.findWorkspaceById(workspaceId);
  if (!ws) {
    throw new NotFoundError('Workspace not found');
  }
  if (auth.role !== 'admin' && ws.ownerId !== auth.userId) {
    throw new ForbiddenError('No access to this workspace');
  }
  return ws;
}

export async function loadRunForRead(
  store: ApiStore,
  auth: AuthContext,
  runId: number,
): Promise<EvalRun> {
  const run = await store.findEvalRunById(runId);
  if (!run) {
    throw new NotFoundError('Eval run not found');
  }
  await loadWorkspaceForRead(store, auth, run.workspaceId);
  return run;
}

export async function loadRunForWrite(
  store: ApiStore,
  auth: AuthContext,
  runId: number,
): Promise<EvalRun> {
  const run = await store.findEvalRunById(runId);
  if (!run) {
    throw new NotFoundError('Eval run not found');
  }
  await loadWorkspaceForWrite(store, auth, run.workspaceId);
  return run;
}

/**
 * Isolates MongoDB driver/repository failures from SQL state and translates
 * unavailable/broken Mongo operations into a sanitized 503 response.
 */
export async function withMongoGuard<T>(
  operation: () => Promise<T>,
  logError?: (err: unknown) => void,
): Promise<T> {
  try {
    return await operation();
  } catch (err) {
    if (err instanceof MongoRepositoryError && err.code === 'INVALID_INPUT') {
      throw new ValidationError(err.message);
    }
    if (err instanceof ValidationError) {
      throw err;
    }
    logError?.(err);
    throw new ServiceUnavailableError('MongoDB trace service is temporarily unavailable');
  }
}

export interface RunsRouterOptions {
  store: ApiStore;
  traceRepository: TraceRepository;
  logError?: (err: unknown) => void;
}

export function createRunsRouter(options: RunsRouterOptions): Router {
  const { store, traceRepository, logError } = options;
  const router = Router();
  const canMutateRuns = requireRole('admin', 'evaluator');

  // POST /api/v1/workspaces/:workspaceId/runs
  router.post('/workspaces/:workspaceId/runs', canMutateRuns, async (req, res) => {
    const auth = requireAuth(req);
    const { workspaceId } = WorkspaceIdParamSchema.parse(req.params);
    const body = StartEvalRunBodySchema.parse(req.body);

    await loadWorkspaceForWrite(store, auth, workspaceId);

    const run = await store.startEvalRun({
      workspaceId,
      modelId: body.modelId,
      suiteId: body.suiteId,
      initiatedBy: auth.userId,
      estimatedTokens: body.estimatedTokens,
    });

    res.status(201).json({
      runId: run.runId,
      workspaceId: run.workspaceId,
      modelId: run.modelId,
      suiteId: run.suiteId,
      status: 'running',
      createdAt: run.createdAt,
    });
  });

  // GET /api/v1/workspaces/:workspaceId/runs
  router.get('/workspaces/:workspaceId/runs', async (req, res) => {
    const auth = requireAuth(req);
    const { workspaceId } = WorkspaceIdParamSchema.parse(req.params);
    const query = ListWorkspaceRunsQuerySchema.parse(req.query);

    await loadWorkspaceForRead(store, auth, workspaceId);

    const runs = await store.listEvalRunsByWorkspace(
      workspaceId,
      query.status !== undefined ? { status: query.status } : undefined,
    );

    res.status(200).json({ workspaceId, runs });
  });

  // GET /api/v1/runs/:runId
  router.get('/runs/:runId', async (req, res) => {
    const auth = requireAuth(req);
    const { runId } = RunIdParamSchema.parse(req.params);

    const run = await loadRunForRead(store, auth, runId);
    res.status(200).json(run);
  });

  // POST /api/v1/runs/:runId/traces
  router.post('/runs/:runId/traces', canMutateRuns, async (req, res) => {
    const auth = requireAuth(req);
    const { runId } = RunIdParamSchema.parse(req.params);
    const body = AppendTraceBodySchema.parse(req.body);

    const run = await loadRunForWrite(store, auth, runId);
    if (run.status !== 'running') {
      throw new ConflictError(`Eval run ${runId} is already ${run.status}`);
    }

    const model = await store.findModelById(run.modelId);
    const modelName = model?.name ?? `model-${run.modelId}`;

    const trace = await withMongoGuard(
      () =>
        traceRepository.appendTrace({
          runId: run.runId,
          workspaceId: run.workspaceId,
          modelName,
          step: body.step,
          status: body.status,
          prompt: body.prompt,
          ...(body.response !== undefined ? { response: body.response } : {}),
          tokensUsed: body.tokensUsed,
          ...(body.latencyMs !== undefined ? { latencyMs: body.latencyMs } : {}),
          toolCalls: body.toolCalls,
          ...(body.metadata !== undefined ? { metadata: body.metadata } : {}),
        }),
      logError,
    );

    res.status(201).json({
      traceId: trace.traceId ?? `${run.runId}-${trace.step}`,
      runId: trace.runId,
      step: trace.step,
      status: trace.status,
    });
  });

  // GET /api/v1/runs/:runId/traces
  router.get('/runs/:runId/traces', async (req, res) => {
    const auth = requireAuth(req);
    const { runId } = RunIdParamSchema.parse(req.params);

    await loadRunForRead(store, auth, runId);

    const rawTraces = await withMongoGuard(
      () => traceRepository.listTracesByRunId(runId),
      logError,
    );
    const traces = [...rawTraces].sort((a, b) => a.runId - b.runId || a.step - b.step);

    res.status(200).json({ runId, traces });
  });

  // POST /api/v1/runs/:runId/finalize
  router.post('/runs/:runId/finalize', canMutateRuns, async (req, res) => {
    const auth = requireAuth(req);
    const { runId } = RunIdParamSchema.parse(req.params);
    const body = FinalizeRunBodySchema.parse(req.body);

    await loadRunForWrite(store, auth, runId);

    const finalized = await store.finalizeEvalRun({
      runId,
      finalScore: body.finalScore,
      actualTokensUsed: body.actualTokensUsed,
      avgLatencyMs: body.avgLatencyMs,
    });

    res.status(200).json({
      runId: finalized.runId,
      status: finalized.status,
      finalScore: finalized.finalScore,
      remainingBudget: finalized.remainingBudget,
    });
  });

  return router;
}
