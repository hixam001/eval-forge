import { beforeEach, describe, expect, it } from 'vitest';
import {
  BudgetExceededError,
  ConflictError,
  ForbiddenError,
  InMemorySqlRepository,
  mapPgError,
  NotFoundError,
  PostgresSqlRepository,
  ValidationError,
} from '../../src/server/db/sql/index.js';
import type {
  PgClientLike,
  PgPoolLike,
  PgQueryResult,
} from '../../src/server/db/sql/index.js';

describe('InMemorySqlRepository (Test Plan T1, T2, T3, T5, T7 & Constraints)', () => {
  let repo: InMemorySqlRepository;
  let adminId: number;
  let evaluatorId: number;
  let viewerId: number;
  let modelAId: number;
  let modelBId: number;
  let suiteId: number;

  beforeEach(async () => {
    repo = new InMemorySqlRepository();

    const admin = await repo.createUser({
      username: 'admin_dev',
      email: 'admin@evalforge.local',
      passwordHash: '$argon2id$hash-admin',
      role: 'admin',
    });
    const evaluator = await repo.createUser({
      username: 'eval_runner',
      email: 'evaluator@evalforge.local',
      passwordHash: '$argon2id$hash-eval',
      role: 'evaluator',
    });
    const viewer = await repo.createUser({
      username: 'ta_reviewer',
      email: 'viewer@evalforge.local',
      passwordHash: '$argon2id$hash-viewer',
      role: 'viewer',
    });

    adminId = admin.userId;
    evaluatorId = evaluator.userId;
    viewerId = viewer.userId;

    const modelA = await repo.createModel({
      name: 'qwen2.5-7b-q4',
      provider: 'ollama',
      quantization: 'Q4_K_M',
      costPer1kTokens: 0,
    });
    const modelB = await repo.createModel({
      name: 'llama3.1-8b-q4',
      provider: 'ollama',
      quantization: 'Q4_K_M',
      costPer1kTokens: 0,
    });
    modelAId = modelA.modelId;
    modelBId = modelB.modelId;

    const suite = await repo.createBenchmarkSuite({
      name: 'AgentTool-Debug-v1',
      category: 'tool_use',
      taskCount: 25,
    });
    suiteId = suite.suiteId;
  });

  it('T1: Admin creates a workspace with budget 500000 and tokens_used = 0', async () => {
    const workspace = await repo.createWorkspace({
      name: 'Local LLM Arena',
      ownerId: adminId,
      monthlyTokenBudget: 500000,
    });

    expect(workspace.workspaceId).toBeGreaterThan(0);
    expect(workspace.name).toBe('Local LLM Arena');
    expect(workspace.ownerId).toBe(adminId);
    expect(workspace.monthlyTokenBudget).toBe(500000);
    expect(workspace.tokensUsed).toBe(0);

    const fetched = await repo.findWorkspaceById(workspace.workspaceId);
    expect(fetched).toEqual(workspace);
  });

  it('T2: Evaluator starts a valid run under budget and it persists with status = running', async () => {
    const workspace = await repo.createWorkspace({
      name: 'Local LLM Arena',
      ownerId: adminId,
      monthlyTokenBudget: 500000,
    });

    const evalRepo = repo.withRole('evaluator');
    const run = await evalRepo.startEvalRun({
      workspaceId: workspace.workspaceId,
      modelId: modelAId,
      suiteId,
      initiatedBy: evaluatorId,
      estimatedTokens: 12000,
    });

    expect(run.runId).toBeGreaterThan(0);
    expect(run.workspaceId).toBe(workspace.workspaceId);
    expect(run.modelId).toBe(modelAId);
    expect(run.suiteId).toBe(suiteId);
    expect(run.initiatedBy).toBe(evaluatorId);
    expect(run.status).toBe('running');
    expect(run.finalScore).toBeNull();
    expect(run.tokensConsumed).toBe(0);
  });

  it('T3: Starting or finalizing a run exceeding budget is rejected with 422 and budget_audit_log unchanged', async () => {
    const workspace = await repo.createWorkspace({
      name: 'Tight Budget Arena',
      ownerId: adminId,
      monthlyTokenBudget: 10000,
    });
    const evalRepo = repo.withRole('evaluator');

    // Over-budget start is rejected with 422 BudgetExceededError
    await expect(
      evalRepo.startEvalRun({
        workspaceId: workspace.workspaceId,
        modelId: modelAId,
        suiteId,
        initiatedBy: evaluatorId,
        estimatedTokens: 15000,
      }),
    ).rejects.toSatisfy((err: unknown) => {
      return (
        err instanceof BudgetExceededError &&
        err.statusCode === 422 &&
        err.code === 'BUDGET_EXCEEDED'
      );
    });

    expect(await repo.listBudgetAuditLogs(workspace.workspaceId)).toHaveLength(0);

    // Valid start under budget, followed by over-budget finalization
    const run = await evalRepo.startEvalRun({
      workspaceId: workspace.workspaceId,
      modelId: modelAId,
      suiteId,
      initiatedBy: evaluatorId,
      estimatedTokens: 8000,
    });

    await expect(
      evalRepo.finalizeEvalRun({
        runId: run.runId,
        finalScore: 0.9,
        actualTokensUsed: 12000,
        avgLatencyMs: 410,
      }),
    ).rejects.toSatisfy((err: unknown) => {
      return (
        err instanceof BudgetExceededError &&
        err.statusCode === 422 &&
        err.code === 'BUDGET_EXCEEDED'
      );
    });

    // Run, workspace, and budget_audit_log remain unchanged
    const unchangedRun = await repo.findEvalRunById(run.runId);
    expect(unchangedRun?.status).toBe('running');
    expect(unchangedRun?.tokensConsumed).toBe(0);

    const unchangedWs = await repo.findWorkspaceById(workspace.workspaceId);
    expect(unchangedWs?.tokensUsed).toBe(0);

    const audits = await repo.listBudgetAuditLogs(workspace.workspaceId);
    expect(audits).toHaveLength(0);
  });

  it('T5: Finalize updates status, increments tokens_used, appends audit row, and updates leaderboard', async () => {
    const workspace = await repo.createWorkspace({
      name: 'Local LLM Arena',
      ownerId: adminId,
      monthlyTokenBudget: 500000,
    });
    const evalRepo = repo.withRole('evaluator');

    const run1 = await evalRepo.startEvalRun({
      workspaceId: workspace.workspaceId,
      modelId: modelAId,
      suiteId,
      initiatedBy: evaluatorId,
      estimatedTokens: 12000,
    });
    const run2 = await evalRepo.startEvalRun({
      workspaceId: workspace.workspaceId,
      modelId: modelBId,
      suiteId,
      initiatedBy: evaluatorId,
      estimatedTokens: 15000,
    });
    const run3 = await evalRepo.startEvalRun({
      workspaceId: workspace.workspaceId,
      modelId: modelAId,
      suiteId,
      initiatedBy: evaluatorId,
      estimatedTokens: 10000,
    });

    const res1 = await evalRepo.finalizeEvalRun({
      runId: run1.runId,
      finalScore: 0.87,
      actualTokensUsed: 11400,
      avgLatencyMs: 420,
    });
    expect(res1).toEqual({
      runId: run1.runId,
      status: 'completed',
      finalScore: 0.87,
      remainingBudget: 488600,
    });

    await evalRepo.finalizeEvalRun({
      runId: run2.runId,
      finalScore: 0.81,
      actualTokensUsed: 13600,
      avgLatencyMs: 510,
    });
    await evalRepo.finalizeEvalRun({
      runId: run3.runId,
      finalScore: 0.91,
      actualTokensUsed: 10000,
      avgLatencyMs: 390,
    });

    const finalizedRun1 = await repo.findEvalRunById(run1.runId);
    expect(finalizedRun1?.status).toBe('completed');
    expect(finalizedRun1?.finalScore).toBe(0.87);
    expect(finalizedRun1?.tokensConsumed).toBe(11400);
    expect(finalizedRun1?.avgLatencyMs).toBe(420);

    const updatedWs = await repo.findWorkspaceById(workspace.workspaceId);
    expect(updatedWs?.tokensUsed).toBe(35000);

    const audits = await repo.listBudgetAuditLogs(workspace.workspaceId);
    expect(audits).toHaveLength(3);
    expect(audits[0]).toMatchObject({
      workspaceId: workspace.workspaceId,
      runId: run1.runId,
      oldTokensUsed: 0,
      newTokensUsed: 11400,
    });
    expect(audits[1]).toMatchObject({
      workspaceId: workspace.workspaceId,
      runId: run2.runId,
      oldTokensUsed: 11400,
      newTokensUsed: 25000,
    });
    expect(audits[2]).toMatchObject({
      workspaceId: workspace.workspaceId,
      runId: run3.runId,
      oldTokensUsed: 25000,
      newTokensUsed: 35000,
    });

    const leaderboard = await repo.getSuiteLeaderboard(suiteId);
    expect(leaderboard).toEqual([
      { modelName: 'qwen2.5-7b-q4', avgScore: 0.89, runs: 2 },
      { modelName: 'llama3.1-8b-q4', avgScore: 0.81, runs: 1 },
    ]);
  });

  it('T5 concurrency: Concurrent finalizations serialize safely without budget overrun', async () => {
    const workspace = await repo.createWorkspace({
      name: 'Concurrent Arena',
      ownerId: adminId,
      monthlyTokenBudget: 15000,
    });
    const evalRepo = repo.withRole('evaluator');

    const runA = await evalRepo.startEvalRun({
      workspaceId: workspace.workspaceId,
      modelId: modelAId,
      suiteId,
      initiatedBy: evaluatorId,
      estimatedTokens: 10000,
    });
    const runB = await evalRepo.startEvalRun({
      workspaceId: workspace.workspaceId,
      modelId: modelBId,
      suiteId,
      initiatedBy: evaluatorId,
      estimatedTokens: 10000,
    });

    const results = await Promise.allSettled([
      evalRepo.finalizeEvalRun({
        runId: runA.runId,
        finalScore: 0.85,
        actualTokensUsed: 10000,
        avgLatencyMs: 300,
      }),
      evalRepo.finalizeEvalRun({
        runId: runB.runId,
        finalScore: 0.88,
        actualTokensUsed: 10000,
        avgLatencyMs: 320,
      }),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]?.reason).toBeInstanceOf(BudgetExceededError);

    const wsAfter = await repo.findWorkspaceById(workspace.workspaceId);
    expect(wsAfter?.tokensUsed).toBe(10000);
    expect(await repo.listBudgetAuditLogs(workspace.workspaceId)).toHaveLength(1);
  });

  it('T7: Read-only viewer mutations are denied with 403 while read-only views succeed without passwordHash', async () => {
    const workspace = await repo.createWorkspace({
      name: 'Local LLM Arena',
      ownerId: adminId,
      monthlyTokenBudget: 500000,
    });
    const run = await repo.startEvalRun({
      workspaceId: workspace.workspaceId,
      modelId: modelAId,
      suiteId,
      initiatedBy: evaluatorId,
      estimatedTokens: 5000,
    });

    const viewerRepo = repo.withRole('viewer');

    // Viewer cannot mutate any entity
    await expect(
      viewerRepo.createWorkspace({
        name: 'Illegal WS',
        ownerId: adminId,
        monthlyTokenBudget: 1000,
      }),
    ).rejects.toBeInstanceOf(ForbiddenError);

    await expect(
      viewerRepo.startEvalRun({
        workspaceId: workspace.workspaceId,
        modelId: modelAId,
        suiteId,
        initiatedBy: evaluatorId,
        estimatedTokens: 1000,
      }),
    ).rejects.toBeInstanceOf(ForbiddenError);

    await expect(
      viewerRepo.finalizeEvalRun({
        runId: run.runId,
        finalScore: 0.9,
        actualTokensUsed: 1000,
        avgLatencyMs: 200,
      }),
    ).rejects.toBeInstanceOf(ForbiddenError);

    await expect(viewerRepo.markEvalRunFailed(run.runId)).rejects.toBeInstanceOf(ForbiddenError);

    await expect(
      viewerRepo.createModel({
        name: 'illegal-model',
        provider: 'ollama',
        quantization: 'Q4_K_M',
        costPer1kTokens: 0,
      }),
    ).rejects.toBeInstanceOf(ForbiddenError);

    await expect(
      viewerRepo.createBenchmarkSuite({
        name: 'illegal-suite',
        category: 'coding',
        taskCount: 10,
      }),
    ).rejects.toBeInstanceOf(ForbiddenError);

    // Viewer also cannot read raw users table (passwordHash protected)
    await expect(viewerRepo.findUserById(adminId)).rejects.toBeInstanceOf(ForbiddenError);

    // Even via admin handle, a viewer user cannot be the initiator of a run or owner of a workspace
    await expect(
      repo.startEvalRun({
        workspaceId: workspace.workspaceId,
        modelId: modelAId,
        suiteId,
        initiatedBy: viewerId,
        estimatedTokens: 1000,
      }),
    ).rejects.toBeInstanceOf(ForbiddenError);

    // Read-only analytical queries & v_users_public succeed for viewer
    const publicUsers = await viewerRepo.listPublicUsers();
    expect(publicUsers).toHaveLength(3);
    for (const u of publicUsers) {
      expect('passwordHash' in u).toBe(false);
    }

    expect(await viewerRepo.findWorkspaceById(workspace.workspaceId)).not.toBeNull();
    expect(await viewerRepo.getSuiteLeaderboard(suiteId)).toEqual([]);
  });

  it('enforces UNIQUE, FK, and CHECK constraints identically to SQL schema', async () => {
    // UNIQUE username & email
    await expect(
      repo.createUser({
        username: 'admin_dev',
        email: 'other@evalforge.local',
        passwordHash: 'hash',
        role: 'admin',
      }),
    ).rejects.toBeInstanceOf(ConflictError);

    await expect(
      repo.createUser({
        username: 'other_user',
        email: 'admin@evalforge.local',
        passwordHash: 'hash',
        role: 'admin',
      }),
    ).rejects.toBeInstanceOf(ConflictError);

    // UNIQUE model name & suite name
    await expect(
      repo.createModel({
        name: 'qwen2.5-7b-q4',
        provider: 'ollama',
        quantization: 'Q4_K_M',
        costPer1kTokens: 0,
      }),
    ).rejects.toBeInstanceOf(ConflictError);

    await expect(
      repo.createBenchmarkSuite({
        name: 'AgentTool-Debug-v1',
        category: 'tool_use',
        taskCount: 10,
      }),
    ).rejects.toBeInstanceOf(ConflictError);

    // CHECK monthly_token_budget >= 0 and task_count > 0
    await expect(
      repo.createWorkspace({
        name: 'Negative Budget',
        ownerId: adminId,
        monthlyTokenBudget: -1,
      }),
    ).rejects.toBeInstanceOf(ValidationError);

    await expect(
      repo.createBenchmarkSuite({
        name: 'Zero Tasks',
        category: 'coding',
        taskCount: 0,
      }),
    ).rejects.toBeInstanceOf(ValidationError);

    // FK violations
    await expect(
      repo.createWorkspace({
        name: 'Orphan WS',
        ownerId: 99999,
        monthlyTokenBudget: 1000,
      }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe('PostgresSqlRepository & PostgreSQL Error Mapping Parity', () => {
  it('maps PostgreSQL SQLSTATE codes to matching domain errors', () => {
    const budgetErr = mapPgError({ code: 'P0001', message: 'BUDGET_EXCEEDED: limit reached' });
    expect(budgetErr).toBeInstanceOf(BudgetExceededError);
    expect((budgetErr as BudgetExceededError).statusCode).toBe(422);

    expect(mapPgError({ code: 'P0001', message: 'RUN_NOT_FOUND: run 99' })).toBeInstanceOf(
      NotFoundError,
    );
    expect(mapPgError({ code: 'P0001', message: 'RUN_ALREADY_FINALIZED: run 1' })).toBeInstanceOf(
      ConflictError,
    );
    expect(mapPgError({ code: '23505', message: 'duplicate key' })).toBeInstanceOf(ConflictError);
    expect(mapPgError({ code: '23503', message: 'fk violation' })).toBeInstanceOf(NotFoundError);
    expect(mapPgError({ code: '23514', message: 'check violation' })).toBeInstanceOf(
      ValidationError,
    );
    expect(mapPgError({ code: '42501', message: 'permission denied' })).toBeInstanceOf(
      ForbiddenError,
    );
  });

  it('executes sp_finalize_eval_run inside a transaction and rejects viewer mutations', async () => {
    const executedSql: string[] = [];

    const mockClient: PgClientLike = {
      async query<TRow extends Record<string, unknown> = Record<string, unknown>>(
        text: string,
      ): Promise<PgQueryResult<TRow>> {
        executedSql.push(text.trim());
        if (text.includes('sp_finalize_eval_run')) {
          return {
            rows: [{ p_remaining_budget: 488600 } as unknown as TRow],
            rowCount: 1,
          };
        }
        return { rows: [], rowCount: 0 };
      },
      release() {
        // noop
      },
    };

    const mockPool: PgPoolLike = {
      async query<TRow extends Record<string, unknown> = Record<string, unknown>>(
        text: string,
      ): Promise<PgQueryResult<TRow>> {
        executedSql.push(text.trim());
        if (text.includes('mv_suite_leaderboard')) {
          return {
            rows: [{ model_name: 'qwen2.5-7b-q4', avg_score: '0.8700', runs: 1 } as unknown as TRow],
            rowCount: 1,
          };
        }
        return { rows: [], rowCount: 0 };
      },
      async connect() {
        return mockClient;
      },
    };

    const pgRepo = new PostgresSqlRepository(mockPool, { enforcePgRole: true });
    const evalRepo = pgRepo.withRole('evaluator');

    const result = await evalRepo.finalizeEvalRun({
      runId: 101,
      finalScore: 0.87,
      actualTokensUsed: 11400,
      avgLatencyMs: 420,
    });

    expect(result).toEqual({
      runId: 101,
      status: 'completed',
      finalScore: 0.87,
      remainingBudget: 488600,
    });
    expect(executedSql).toContain('BEGIN');
    expect(executedSql).toContain('SET LOCAL ROLE evalforge_evaluator');
    expect(executedSql.some((q) => q.includes('CALL sp_finalize_eval_run'))).toBe(true);
    expect(executedSql).toContain('COMMIT');

    const leaderboard = await pgRepo.getSuiteLeaderboard(2);
    expect(leaderboard).toEqual([{ modelName: 'qwen2.5-7b-q4', avgScore: 0.87, runs: 1 }]);

    // Viewer mutation is rejected before touching DB
    const viewerRepo = pgRepo.withRole('viewer');
    await expect(
      viewerRepo.finalizeEvalRun({
        runId: 101,
        finalScore: 0.9,
        actualTokensUsed: 100,
        avgLatencyMs: 100,
      }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });
});
