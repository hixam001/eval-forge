import { describe, expect, it } from 'vitest';
import {
  AppendTraceRequestSchema,
  AppendTraceResponseSchema,
  BenchmarkSuiteSchema,
  BudgetAuditLogSchema,
  CreateWorkspaceRequestSchema,
  CreateWorkspaceResponseSchema,
  EvalRunSchema,
  FinalizeRunRequestSchema,
  FinalizeRunResponseSchema,
  LeaderboardQuerySchema,
  LeaderboardResponseSchema,
  ModelSchema,
  PublicUserSchema,
  StartEvalRunRequestSchema,
  StartEvalRunResponseSchema,
  ToolFailuresQuerySchema,
  ToolFailuresResponseSchema,
  UserRoleSchema,
  UserSchema,
  WorkspaceSchema,
  canCreateWorkspace,
  canLaunchRun,
  canManageRoles,
} from '../../src/shared/index.js';

describe('Roles and relational domain schemas', () => {
  it('validates user roles and RBAC helpers', () => {
    expect(UserRoleSchema.parse('admin')).toBe('admin');
    expect(UserRoleSchema.parse('evaluator')).toBe('evaluator');
    expect(UserRoleSchema.parse('viewer')).toBe('viewer');
    expect(() => UserRoleSchema.parse('superuser')).toThrow();

    expect(canCreateWorkspace('admin')).toBe(true);
    expect(canCreateWorkspace('evaluator')).toBe(true);
    expect(canCreateWorkspace('viewer')).toBe(false);

    expect(canLaunchRun('evaluator')).toBe(true);
    expect(canLaunchRun('viewer')).toBe(false);

    expect(canManageRoles('admin')).toBe(true);
    expect(canManageRoles('evaluator')).toBe(false);
  });

  it('validates user, workspace, model, benchmark suite, eval run, and budget audit schemas', () => {
    const user = UserSchema.parse({
      userId: 10,
      username: 'ada',
      email: 'ada@evalforge.local',
      passwordHash: '$argon2id$hash',
      role: 'admin',
      createdAt: '2026-12-20T12:00:00Z',
    });
    expect(user.role).toBe('admin');

    const publicUser = PublicUserSchema.parse({
      userId: 10,
      username: 'ada',
      email: 'ada@evalforge.local',
      role: 'admin',
      createdAt: '2026-12-20T12:00:00Z',
    });
    expect('passwordHash' in publicUser).toBe(false);

    expect(
      WorkspaceSchema.parse({
        workspaceId: 1,
        name: 'Local LLM Arena',
        ownerId: 10,
        monthlyTokenBudget: 500000,
        tokensUsed: 0,
        createdAt: '2026-12-20T12:00:00Z',
      }).monthlyTokenBudget,
    ).toBe(500000);

    expect(
      ModelSchema.parse({
        modelId: 3,
        name: 'qwen2.5-7b-q4',
        provider: 'ollama',
        quantization: 'Q4_K_M',
        costPer1kTokens: 0,
      }).name,
    ).toBe('qwen2.5-7b-q4');

    expect(
      BenchmarkSuiteSchema.parse({
        suiteId: 2,
        name: 'Tool Use Core',
        category: 'tool_use',
        taskCount: 25,
      }).category,
    ).toBe('tool_use');

    expect(
      EvalRunSchema.parse({
        runId: 101,
        workspaceId: 1,
        modelId: 3,
        suiteId: 2,
        initiatedBy: 10,
        status: 'running',
        finalScore: null,
        tokensConsumed: 0,
        avgLatencyMs: null,
        createdAt: '2026-12-20T12:00:00Z',
      }).status,
    ).toBe('running');

    expect(
      BudgetAuditLogSchema.parse({
        auditId: 500,
        workspaceId: 1,
        runId: 101,
        oldTokensUsed: 0,
        newTokensUsed: 11400,
        changedAt: '2026-12-20T12:05:00Z',
      }).newTokensUsed,
    ).toBe(11400);
  });
});

describe('/api/v1 DTO validation', () => {
  it('validates POST /workspaces request and response', () => {
    const req = CreateWorkspaceRequestSchema.parse({
      name: 'Local LLM Arena',
      monthlyTokenBudget: 500000,
    });
    expect(req).toEqual({ name: 'Local LLM Arena', monthlyTokenBudget: 500000 });

    const res = CreateWorkspaceResponseSchema.parse({
      workspaceId: 1,
      name: 'Local LLM Arena',
      ownerId: 10,
      monthlyTokenBudget: 500000,
      tokensUsed: 0,
    });
    expect(res.workspaceId).toBe(1);

    expect(() =>
      CreateWorkspaceRequestSchema.parse({ name: '', monthlyTokenBudget: -1 }),
    ).toThrow();
  });

  it('validates POST /workspaces/:workspaceId/runs request and response', () => {
    const req = StartEvalRunRequestSchema.parse({
      modelId: 3,
      suiteId: 2,
      estimatedTokens: 12000,
    });
    expect(req.estimatedTokens).toBe(12000);

    const res = StartEvalRunResponseSchema.parse({
      runId: 101,
      workspaceId: 1,
      modelId: 3,
      suiteId: 2,
      status: 'running',
      createdAt: '2026-12-20T12:00:00Z',
    });
    expect(res.status).toBe('running');

    expect(() =>
      StartEvalRunRequestSchema.parse({ modelId: 0, suiteId: 2, estimatedTokens: -10 }),
    ).toThrow();
  });

  it('validates POST /runs/:runId/traces request and response', () => {
    const req = AppendTraceRequestSchema.parse({
      step: 1,
      prompt: 'Summarize error log',
      toolCalls: [
        { name: 'read_file', args: { path: 'app.log' }, status: 'ok', latencyMs: 140 },
      ],
      tokensUsed: 850,
      status: 'completed',
    });
    expect(req.toolCalls).toHaveLength(1);
    expect(req.toolCalls[0]?.name).toBe('read_file');

    const res = AppendTraceResponseSchema.parse({
      traceId: '6765abc123',
      runId: 101,
      step: 1,
      status: 'completed',
    });
    expect(res.traceId).toBe('6765abc123');

    expect(() =>
      AppendTraceRequestSchema.parse({
        step: 0,
        prompt: '',
        tokensUsed: -5,
        status: 'invalid',
      }),
    ).toThrow();
  });

  it('validates POST /runs/:runId/finalize request and response', () => {
    const req = FinalizeRunRequestSchema.parse({
      finalScore: 0.87,
      actualTokensUsed: 11400,
      avgLatencyMs: 420,
    });
    expect(req.finalScore).toBe(0.87);

    const res = FinalizeRunResponseSchema.parse({
      runId: 101,
      status: 'completed',
      finalScore: 0.87,
      remainingBudget: 488600,
    });
    expect(res.remainingBudget).toBe(488600);

    expect(() =>
      FinalizeRunRequestSchema.parse({
        finalScore: 1.5,
        actualTokensUsed: 100,
        avgLatencyMs: 10,
      }),
    ).toThrow();
  });

  it('validates leaderboard and tool failure analytics queries and responses', () => {
    expect(LeaderboardQuerySchema.parse({ suiteId: '2' })).toEqual({ suiteId: 2 });
    expect(
      LeaderboardResponseSchema.parse({
        suiteId: 2,
        rankings: [{ modelName: 'qwen2.5-7b-q4', avgScore: 0.87, runs: 14 }],
      }).rankings,
    ).toHaveLength(1);

    expect(ToolFailuresQuerySchema.parse({ runId: '101' })).toEqual({ runId: 101 });
    expect(
      ToolFailuresResponseSchema.parse({
        runId: 101,
        tools: [{ name: 'read_file', calls: 12, failures: 1, avgLatencyMs: 132 }],
      }).tools,
    ).toHaveLength(1);

    expect(() => LeaderboardQuerySchema.parse({ suiteId: 'not-a-number' })).toThrow();
    expect(() => ToolFailuresQuerySchema.parse({ runId: -1 })).toThrow();
  });
});
