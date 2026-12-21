import express from 'express';
import type { Express } from 'express';
import { API_V1_BASE_PATH, type LeaderboardEntry } from '../shared/api.js';
import type {
  BenchmarkSuite,
  BenchmarkSuiteCategory,
  BudgetAuditLog,
  EvalRun,
  EvalRunStatus,
  Model,
  User,
  Workspace,
} from '../shared/domain.js';
import {
  BudgetExceededError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  UnprocessableEntityError,
  ValidationError,
} from '../shared/errors.js';
import type {
  FinalizeEvalRunInput,
  FinalizeEvalRunResult,
  StartEvalRunInput,
} from '../shared/repositories.js';
import type { UserRole } from '../shared/roles.js';
import { assertValidJwtSecret } from './auth/jwt.js';
import {
  createMongoTraceRepositoryFromUri,
  InMemoryTraceRepository,
  type TraceRepository,
} from './db/mongo/index.js';
import {
  createPostgresSqlRepository,
  InMemorySqlRepository,
  mapPgError,
  PostgresSqlRepository,
  type PgPoolLike,
  type SqlRepository,
} from './db/sql/index.js';
import { createAuthenticate } from './middleware/authenticate.js';
import { errorHandler, notFoundHandler } from './middleware/error-handler.js';
import { enforceViewerReadOnly } from './middleware/rbac.js';
import { createAnalyticsRouter } from './routes/analytics.js';
import { createAuthRouter } from './routes/auth.js';
import { createLeaderboardsRouter } from './routes/leaderboards.js';
import { createModelsRouter } from './routes/models.js';
import { createRunsRouter } from './routes/runs.js';
import { createSuitesRouter } from './routes/suites.js';
import { createWorkspacesRouter } from './routes/workspaces.js';

// --- Data access contract used by the HTTP layer ---

export interface CreateUserRecord {
  username: string;
  email: string;
  passwordHash: string;
  role: UserRole;
}

export interface WorkspacePatch {
  name?: string;
  monthlyTokenBudget?: number;
}

export interface ModelRecordInput {
  name: string;
  provider: string;
  quantization: string;
  costPer1kTokens: number;
}

export interface SuiteRecordInput {
  name: string;
  category: BenchmarkSuiteCategory;
  taskCount: number;
}

export interface EvalRunReferenceInput {
  workspaceId: number;
  modelId: number;
  suiteId: number;
  initiatedBy: number;
}

/**
 * Persistence port for the auth, workspace, registry, run lifecycle, audit and
 * leaderboard routes. Implementations enforce the same constraints, triggers
 * and stored-procedure semantics as db/sql/01_schema.sql and
 * db/sql/02_triggers_procs_views.sql.
 */
export interface ApiStore {
  createUser(input: CreateUserRecord): Promise<User>;
  findUserById(userId: number): Promise<User | null>;
  findUserByLogin(usernameOrEmail: string): Promise<User | null>;

  createWorkspace(input: { name: string; ownerId: number; monthlyTokenBudget: number }): Promise<Workspace>;
  findWorkspaceById(workspaceId: number): Promise<Workspace | null>;
  listWorkspaces(filter?: { ownerId?: number }): Promise<Workspace[]>;
  updateWorkspace(workspaceId: number, patch: WorkspacePatch): Promise<Workspace>;

  listModels(): Promise<Model[]>;
  findModelById(modelId: number): Promise<Model | null>;
  createModel(input: ModelRecordInput): Promise<Model>;
  updateModel(modelId: number, patch: Partial<ModelRecordInput>): Promise<Model>;
  deleteModel(modelId: number): Promise<void>;

  listSuites(): Promise<BenchmarkSuite[]>;
  findSuiteById(suiteId: number): Promise<BenchmarkSuite | null>;
  createSuite(input: SuiteRecordInput): Promise<BenchmarkSuite>;
  updateSuite(suiteId: number, patch: Partial<SuiteRecordInput>): Promise<BenchmarkSuite>;
  deleteSuite(suiteId: number): Promise<void>;

  /** Insert an eval_runs row reference (FK-checked). */
  createEvalRunReference(input: EvalRunReferenceInput): Promise<{ runId: number }>;

  // Eval Runs, Budget Enforcement, Audit Log & Leaderboards
  startEvalRun(input: StartEvalRunInput): Promise<EvalRun>;
  findEvalRunById(runId: number): Promise<EvalRun | null>;
  listEvalRunsByWorkspace(
    workspaceId: number,
    filter?: { status?: EvalRunStatus },
  ): Promise<EvalRun[]>;
  finalizeEvalRun(input: FinalizeEvalRunInput): Promise<FinalizeEvalRunResult>;
  markEvalRunFailed(runId: number): Promise<EvalRun>;
  listBudgetAuditLogs(workspaceId: number): Promise<BudgetAuditLog[]>;
  getSuiteLeaderboard(suiteId: number): Promise<LeaderboardEntry[]>;
}

function roundScore(value: number): number {
  return Math.round(value * 10000) / 10000;
}

// --- In-memory implementation (tests & local dev without PostgreSQL) ---

export class InMemoryApiStore implements ApiStore {
  private readonly users = new Map<number, User>();
  private readonly workspaces = new Map<number, Workspace>();
  private readonly models = new Map<number, Model>();
  private readonly suites = new Map<number, BenchmarkSuite>();
  private readonly runs = new Map<number, EvalRun>();
  private readonly auditLogs: BudgetAuditLog[] = [];
  private readonly workspaceLocks = new Map<number, Promise<void>>();
  private nextIds = { user: 1, workspace: 1, model: 1, suite: 1, run: 1, audit: 1 };

  constructor(private readonly now: () => Date = () => new Date()) {}

  private async withWorkspaceLock<T>(workspaceId: number, fn: () => Promise<T> | T): Promise<T> {
    const previous = this.workspaceLocks.get(workspaceId) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = previous.then(() => current);
    this.workspaceLocks.set(workspaceId, chained);

    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (this.workspaceLocks.get(workspaceId) === chained) {
        this.workspaceLocks.delete(workspaceId);
      }
    }
  }

  public async createUser(input: CreateUserRecord): Promise<User> {
    for (const u of this.users.values()) {
      if (u.username === input.username) throw new ConflictError('Username already exists');
      if (u.email === input.email) throw new ConflictError('Email already exists');
    }
    const user: User = { userId: this.nextIds.user++, ...input, createdAt: this.now().toISOString() };
    this.users.set(user.userId, user);
    return { ...user };
  }

  public async findUserById(userId: number): Promise<User | null> {
    const u = this.users.get(userId);
    return u ? { ...u } : null;
  }

  public async findUserByLogin(usernameOrEmail: string): Promise<User | null> {
    for (const u of this.users.values()) {
      if (u.username === usernameOrEmail || u.email === usernameOrEmail) return { ...u };
    }
    return null;
  }

  public async createWorkspace(input: {
    name: string;
    ownerId: number;
    monthlyTokenBudget: number;
  }): Promise<Workspace> {
    if (!this.users.has(input.ownerId)) {
      throw new ConflictError('Foreign key violation: owner user does not exist');
    }
    const ws: Workspace = {
      workspaceId: this.nextIds.workspace++,
      ...input,
      tokensUsed: 0,
      createdAt: this.now().toISOString(),
    };
    this.workspaces.set(ws.workspaceId, ws);
    return { ...ws };
  }

  public async findWorkspaceById(workspaceId: number): Promise<Workspace | null> {
    const ws = this.workspaces.get(workspaceId);
    return ws ? { ...ws } : null;
  }

  public async listWorkspaces(filter: { ownerId?: number } = {}): Promise<Workspace[]> {
    return [...this.workspaces.values()]
      .filter((ws) => filter.ownerId === undefined || ws.ownerId === filter.ownerId)
      .map((ws) => ({ ...ws }))
      .sort((a, b) => a.workspaceId - b.workspaceId);
  }

  public async updateWorkspace(workspaceId: number, patch: WorkspacePatch): Promise<Workspace> {
    const ws = this.workspaces.get(workspaceId);
    if (!ws) throw new NotFoundError('Workspace not found');
    const budget = patch.monthlyTokenBudget ?? ws.monthlyTokenBudget;
    if (!Number.isInteger(budget) || budget < 0) {
      throw new ValidationError('monthlyTokenBudget must be a non-negative integer');
    }
    // Mirrors the budget trigger: tokens_used may never exceed monthly_token_budget.
    if (ws.tokensUsed > budget) {
      throw new ConflictError('monthlyTokenBudget cannot be lower than tokensUsed');
    }
    if (patch.name !== undefined) ws.name = patch.name;
    ws.monthlyTokenBudget = budget;
    return { ...ws };
  }

  public async listModels(): Promise<Model[]> {
    return [...this.models.values()].map((m) => ({ ...m })).sort((a, b) => a.modelId - b.modelId);
  }

  public async findModelById(modelId: number): Promise<Model | null> {
    const m = this.models.get(modelId);
    return m ? { ...m } : null;
  }

  public async createModel(input: ModelRecordInput): Promise<Model> {
    assertModelChecks(input);
    this.assertUniqueModelName(input.name);
    const model: Model = { modelId: this.nextIds.model++, ...input };
    this.models.set(model.modelId, model);
    return { ...model };
  }

  public async updateModel(modelId: number, patch: Partial<ModelRecordInput>): Promise<Model> {
    const existing = this.models.get(modelId);
    if (!existing) throw new NotFoundError('Model not found');
    const next: Model = { ...existing, ...stripUndefined(patch) };
    assertModelChecks(next);
    if (next.name !== existing.name) this.assertUniqueModelName(next.name);
    this.models.set(modelId, next);
    return { ...next };
  }

  public async deleteModel(modelId: number): Promise<void> {
    if (!this.models.has(modelId)) throw new NotFoundError('Model not found');
    for (const run of this.runs.values()) {
      if (run.modelId === modelId) {
        throw new ConflictError('Model is referenced by existing eval runs');
      }
    }
    this.models.delete(modelId);
  }

  public async listSuites(): Promise<BenchmarkSuite[]> {
    return [...this.suites.values()].map((s) => ({ ...s })).sort((a, b) => a.suiteId - b.suiteId);
  }

  public async findSuiteById(suiteId: number): Promise<BenchmarkSuite | null> {
    const s = this.suites.get(suiteId);
    return s ? { ...s } : null;
  }

  public async createSuite(input: SuiteRecordInput): Promise<BenchmarkSuite> {
    assertSuiteChecks(input);
    this.assertUniqueSuiteName(input.name);
    const suite: BenchmarkSuite = { suiteId: this.nextIds.suite++, ...input };
    this.suites.set(suite.suiteId, suite);
    return { ...suite };
  }

  public async updateSuite(suiteId: number, patch: Partial<SuiteRecordInput>): Promise<BenchmarkSuite> {
    const existing = this.suites.get(suiteId);
    if (!existing) throw new NotFoundError('Benchmark suite not found');
    const next: BenchmarkSuite = { ...existing, ...stripUndefined(patch) };
    assertSuiteChecks(next);
    if (next.name !== existing.name) this.assertUniqueSuiteName(next.name);
    this.suites.set(suiteId, next);
    return { ...next };
  }

  public async deleteSuite(suiteId: number): Promise<void> {
    if (!this.suites.has(suiteId)) throw new NotFoundError('Benchmark suite not found');
    for (const run of this.runs.values()) {
      if (run.suiteId === suiteId) {
        throw new ConflictError('Benchmark suite is referenced by existing eval runs');
      }
    }
    this.suites.delete(suiteId);
  }

  public async createEvalRunReference(input: EvalRunReferenceInput): Promise<{ runId: number }> {
    if (
      !this.workspaces.has(input.workspaceId) ||
      !this.models.has(input.modelId) ||
      !this.suites.has(input.suiteId) ||
      !this.users.has(input.initiatedBy)
    ) {
      throw new ConflictError('Foreign key violation: referenced row does not exist');
    }
    const runId = this.nextIds.run++;
    const run: EvalRun = {
      runId,
      workspaceId: input.workspaceId,
      modelId: input.modelId,
      suiteId: input.suiteId,
      initiatedBy: input.initiatedBy,
      status: 'running',
      finalScore: null,
      tokensConsumed: 0,
      avgLatencyMs: null,
      createdAt: this.now().toISOString(),
    };
    this.runs.set(runId, run);
    return { runId };
  }

  public async startEvalRun(input: StartEvalRunInput): Promise<EvalRun> {
    if (!Number.isInteger(input.estimatedTokens) || input.estimatedTokens < 0) {
      throw new ValidationError('estimatedTokens must be a non-negative integer');
    }

    if (!this.workspaces.has(input.workspaceId)) {
      throw new NotFoundError(`Workspace ${input.workspaceId} does not exist`);
    }

    return this.withWorkspaceLock(input.workspaceId, () => {
      const currentWorkspace = this.workspaces.get(input.workspaceId);
      if (!currentWorkspace) {
        throw new NotFoundError(`Workspace ${input.workspaceId} does not exist`);
      }
      if (!this.models.has(input.modelId)) {
        throw new NotFoundError(`Model ${input.modelId} does not exist`);
      }
      if (!this.suites.has(input.suiteId)) {
        throw new NotFoundError(`Benchmark suite ${input.suiteId} does not exist`);
      }

      const initiator = this.users.get(input.initiatedBy);
      if (!initiator) {
        throw new NotFoundError(`User ${input.initiatedBy} does not exist`);
      }
      if (initiator.role === 'viewer') {
        throw new ForbiddenError('Viewer users cannot start evaluation runs');
      }

      // Mirrors trg_eval_runs_budget_guard: block when tokens_used + requested > monthly_token_budget
      if (currentWorkspace.tokensUsed + input.estimatedTokens > currentWorkspace.monthlyTokenBudget) {
        throw new BudgetExceededError(
          `BUDGET_EXCEEDED: workspace ${currentWorkspace.workspaceId} tokens_used (${currentWorkspace.tokensUsed}) + requested_tokens (${input.estimatedTokens}) exceeds monthly_token_budget (${currentWorkspace.monthlyTokenBudget})`,
          {
            details: {
              workspaceId: currentWorkspace.workspaceId,
              tokensUsed: currentWorkspace.tokensUsed,
              requestedTokens: input.estimatedTokens,
              monthlyTokenBudget: currentWorkspace.monthlyTokenBudget,
            },
          },
        );
      }

      const run: EvalRun = {
        runId: this.nextIds.run++,
        workspaceId: input.workspaceId,
        modelId: input.modelId,
        suiteId: input.suiteId,
        initiatedBy: input.initiatedBy,
        status: 'running',
        finalScore: null,
        tokensConsumed: 0,
        avgLatencyMs: null,
        createdAt: this.now().toISOString(),
      };
      this.runs.set(run.runId, run);
      return { ...run };
    });
  }

  public async findEvalRunById(runId: number): Promise<EvalRun | null> {
    const run = this.runs.get(runId);
    return run ? { ...run } : null;
  }

  public async listEvalRunsByWorkspace(
    workspaceId: number,
    filter?: { status?: EvalRunStatus },
  ): Promise<EvalRun[]> {
    return [...this.runs.values()]
      .filter(
        (run) =>
          run.workspaceId === workspaceId &&
          (filter?.status === undefined || run.status === filter.status),
      )
      .map((run) => ({ ...run }))
      .sort((a, b) => a.runId - b.runId);
  }

  public async finalizeEvalRun(input: FinalizeEvalRunInput): Promise<FinalizeEvalRunResult> {
    if (!Number.isFinite(input.finalScore) || input.finalScore < 0 || input.finalScore > 1) {
      throw new ValidationError('finalScore must be between 0 and 1');
    }
    if (!Number.isInteger(input.actualTokensUsed) || input.actualTokensUsed < 0) {
      throw new ValidationError('actualTokensUsed must be a non-negative integer');
    }
    if (!Number.isInteger(input.avgLatencyMs) || input.avgLatencyMs < 0) {
      throw new ValidationError('avgLatencyMs must be a non-negative integer');
    }

    const existingRun = this.runs.get(input.runId);
    if (!existingRun) {
      throw new NotFoundError(`Eval run ${input.runId} not found`);
    }

    // Mirrors sp_finalize_eval_run row-level locking on eval_runs + workspaces
    return this.withWorkspaceLock(existingRun.workspaceId, () => {
      const run = this.runs.get(input.runId);
      if (!run) {
        throw new NotFoundError(`Eval run ${input.runId} not found`);
      }
      if (run.status !== 'running') {
        throw new ConflictError(`Eval run ${input.runId} is already ${run.status}`);
      }

      const workspace = this.workspaces.get(run.workspaceId);
      if (!workspace) {
        throw new NotFoundError(`Workspace ${run.workspaceId} not found`);
      }

      const oldTokensUsed = workspace.tokensUsed;
      const newTokensUsed = oldTokensUsed + input.actualTokensUsed;

      if (newTokensUsed > workspace.monthlyTokenBudget) {
        throw new BudgetExceededError(
          `BUDGET_EXCEEDED: workspace ${workspace.workspaceId} tokens_used (${oldTokensUsed}) + actual_tokens_used (${input.actualTokensUsed}) exceeds monthly_token_budget (${workspace.monthlyTokenBudget})`,
          {
            details: {
              workspaceId: workspace.workspaceId,
              runId: run.runId,
              tokensUsed: oldTokensUsed,
              actualTokensUsed: input.actualTokensUsed,
              monthlyTokenBudget: workspace.monthlyTokenBudget,
            },
          },
        );
      }

      const normalizedScore = roundScore(input.finalScore);
      run.status = 'completed';
      run.finalScore = normalizedScore;
      run.tokensConsumed = input.actualTokensUsed;
      run.avgLatencyMs = input.avgLatencyMs;

      workspace.tokensUsed = newTokensUsed;

      // Mirrors trg_workspaces_budget_audit on tokens_used updates
      if (newTokensUsed !== oldTokensUsed) {
        this.auditLogs.push({
          auditId: this.nextIds.audit++,
          workspaceId: workspace.workspaceId,
          runId: run.runId,
          oldTokensUsed,
          newTokensUsed,
          changedAt: this.now().toISOString(),
        });
      }

      return {
        runId: run.runId,
        status: 'completed',
        finalScore: normalizedScore,
        remainingBudget: workspace.monthlyTokenBudget - newTokensUsed,
      };
    });
  }

  public async markEvalRunFailed(runId: number): Promise<EvalRun> {
    const run = this.runs.get(runId);
    if (!run) {
      throw new NotFoundError(`Eval run ${runId} not found`);
    }
    if (run.status !== 'running') {
      throw new ConflictError(`Eval run ${runId} is already ${run.status}`);
    }
    run.status = 'failed';
    return { ...run };
  }

  public async listBudgetAuditLogs(workspaceId: number): Promise<BudgetAuditLog[]> {
    return this.auditLogs
      .filter((entry) => entry.workspaceId === workspaceId)
      .map((entry) => ({ ...entry }))
      .sort((a, b) => a.auditId - b.auditId);
  }

  public async getSuiteLeaderboard(suiteId: number): Promise<LeaderboardEntry[]> {
    const totals = new Map<number, { modelName: string; scoreSum: number; runs: number }>();

    for (const run of this.runs.values()) {
      if (run.suiteId !== suiteId || run.status !== 'completed' || run.finalScore === null) {
        continue;
      }
      const model = this.models.get(run.modelId);
      if (!model) {
        continue;
      }
      const bucket = totals.get(model.modelId);
      if (bucket) {
        bucket.scoreSum += run.finalScore;
        bucket.runs += 1;
      } else {
        totals.set(model.modelId, {
          modelName: model.name,
          scoreSum: run.finalScore,
          runs: 1,
        });
      }
    }

    const entries: LeaderboardEntry[] = [];
    for (const bucket of totals.values()) {
      entries.push({
        modelName: bucket.modelName,
        avgScore: roundScore(bucket.scoreSum / bucket.runs),
        runs: bucket.runs,
      });
    }

    entries.sort((a, b) => {
      if (b.avgScore !== a.avgScore) {
        return b.avgScore - a.avgScore;
      }
      if (b.runs !== a.runs) {
        return b.runs - a.runs;
      }
      return a.modelName.localeCompare(b.modelName);
    });

    return entries;
  }

  private assertUniqueModelName(name: string): void {
    for (const m of this.models.values()) {
      if (m.name === name) throw new ConflictError(`Model name '${name}' already exists`);
    }
  }

  private assertUniqueSuiteName(name: string): void {
    for (const s of this.suites.values()) {
      if (s.name === name) throw new ConflictError(`Benchmark suite name '${name}' already exists`);
    }
  }
}

// --- Adapter bridging SqlRepository (PostgreSQL / InMemorySqlRepository) to ApiStore ---

export interface SqlApiStoreOptions {
  pgPool?: PgPoolLike;
}

function isPgPoolLike(value: unknown): value is PgPoolLike {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const candidate = value as Partial<PgPoolLike>;
  return typeof candidate.query === 'function' && typeof candidate.connect === 'function';
}

function resolvePgPool(
  sqlRepository: SqlRepository,
  pgPoolOrOptions?: PgPoolLike | SqlApiStoreOptions,
): PgPoolLike | null {
  if (pgPoolOrOptions !== undefined) {
    if (isPgPoolLike(pgPoolOrOptions)) {
      return pgPoolOrOptions;
    }
    if (pgPoolOrOptions.pgPool !== undefined) {
      return pgPoolOrOptions.pgPool;
    }
  }
  if (sqlRepository instanceof PostgresSqlRepository) {
    const candidate: unknown = Reflect.get(sqlRepository, 'pool');
    if (isPgPoolLike(candidate)) {
      return candidate;
    }
  }
  const fallbackCandidate: unknown = Reflect.get(sqlRepository, 'pool');
  if (isPgPoolLike(fallbackCandidate)) {
    return fallbackCandidate;
  }
  return null;
}

function toPgNumber(value: unknown): number {
  return typeof value === 'number' ? value : Number(value);
}

function toPgNullableNumber(value: unknown): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  return toPgNumber(value);
}

function toPgIsoString(value: unknown): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

function mapPgEvalRunRow(row: Record<string, unknown>): EvalRun {
  return {
    runId: toPgNumber(row['run_id']),
    workspaceId: toPgNumber(row['workspace_id']),
    modelId: toPgNumber(row['model_id']),
    suiteId: toPgNumber(row['suite_id']),
    initiatedBy: toPgNumber(row['initiated_by']),
    status: String(row['status']) as EvalRunStatus,
    finalScore: toPgNullableNumber(row['final_score']),
    tokensConsumed: toPgNumber(row['tokens_consumed']),
    avgLatencyMs: toPgNullableNumber(row['avg_latency_ms']),
    createdAt: toPgIsoString(row['created_at']),
  };
}

export function createSqlApiStore(
  sqlRepository: SqlRepository,
  pgPoolOrOptions?: PgPoolLike | SqlApiStoreOptions,
): ApiStore {
  const adminRepo = sqlRepository.withRole('admin');
  const pgPool = resolvePgPool(sqlRepository, pgPoolOrOptions);
  const knownRunIds = new Set<number>();

  return {
    createUser: (input) => adminRepo.createUser(input),
    findUserById: (userId) => adminRepo.findUserById(userId),
    findUserByLogin: async (usernameOrEmail) => {
      const byUsername = await adminRepo.findUserByUsername(usernameOrEmail);
      if (byUsername) return byUsername;
      return adminRepo.findUserByEmail(usernameOrEmail);
    },

    createWorkspace: (input) => adminRepo.createWorkspace(input),
    findWorkspaceById: (workspaceId) => adminRepo.findWorkspaceById(workspaceId),
    listWorkspaces: async (filter = {}) => {
      if (filter.ownerId !== undefined) {
        return adminRepo.listWorkspacesForUser(filter.ownerId);
      }
      const users = await adminRepo.listPublicUsers();
      const perUser = await Promise.all(
        users.map((u) => adminRepo.listWorkspacesForUser(u.userId)),
      );
      return perUser.flat().sort((a, b) => a.workspaceId - b.workspaceId);
    },
    updateWorkspace: async () => {
      throw new UnprocessableEntityError('Workspace update is not supported by this SQL adapter');
    },

    listModels: () => adminRepo.listModels(),
    findModelById: (modelId) => adminRepo.findModelById(modelId),
    createModel: (input) => adminRepo.createModel(input),
    updateModel: async () => {
      throw new UnprocessableEntityError('Model update is not supported by this SQL adapter');
    },
    deleteModel: async () => {
      throw new UnprocessableEntityError('Model deletion is not supported by this SQL adapter');
    },

    listSuites: () => adminRepo.listBenchmarkSuites(),
    findSuiteById: (suiteId) => adminRepo.findBenchmarkSuiteById(suiteId),
    createSuite: (input) => adminRepo.createBenchmarkSuite(input),
    updateSuite: async () => {
      throw new UnprocessableEntityError('Benchmark suite update is not supported by this SQL adapter');
    },
    deleteSuite: async () => {
      throw new UnprocessableEntityError('Benchmark suite deletion is not supported by this SQL adapter');
    },

    createEvalRunReference: async (input) => {
      const run = await adminRepo.startEvalRun({ ...input, estimatedTokens: 0 });
      knownRunIds.add(run.runId);
      return { runId: run.runId };
    },

    startEvalRun: async (input) => {
      const run = await adminRepo.startEvalRun(input);
      knownRunIds.add(run.runId);
      return run;
    },
    findEvalRunById: async (runId) => {
      const run = await adminRepo.findEvalRunById(runId);
      if (run) knownRunIds.add(run.runId);
      return run;
    },
    listEvalRunsByWorkspace: async (workspaceId, filter) => {
      if (pgPool) {
        const hasStatus = filter?.status !== undefined;
        const sql = hasStatus
          ? `SELECT run_id, workspace_id, model_id, suite_id, initiated_by, status, final_score, tokens_consumed, avg_latency_ms, created_at
             FROM eval_runs
             WHERE workspace_id = $1 AND status = $2
             ORDER BY run_id ASC`
          : `SELECT run_id, workspace_id, model_id, suite_id, initiated_by, status, final_score, tokens_consumed, avg_latency_ms, created_at
             FROM eval_runs
             WHERE workspace_id = $1
             ORDER BY run_id ASC`;
        const values = hasStatus ? [workspaceId, filter.status] : [workspaceId];
        try {
          const result = await pgPool.query(sql, values);
          return result.rows
            .map(mapPgEvalRunRow)
            .filter(
              (run) =>
                run.workspaceId === workspaceId &&
                (filter?.status === undefined || run.status === filter.status),
            )
            .sort((a, b) => a.runId - b.runId);
        } catch (err: unknown) {
          throw mapPgError(err);
        }
      }

      if (sqlRepository instanceof InMemorySqlRepository) {
        let probeId = 1;
        while (true) {
          const run = await adminRepo.findEvalRunById(probeId);
          if (!run) break;
          knownRunIds.add(run.runId);
          probeId += 1;
        }
      } else {
        const audits = await adminRepo.listBudgetAuditLogs(workspaceId);
        for (const entry of audits) {
          knownRunIds.add(entry.runId);
        }
      }
      const sortedIds = [...knownRunIds].sort((a, b) => a - b);
      const runs = await Promise.all(sortedIds.map((id) => adminRepo.findEvalRunById(id)));
      return runs.filter(
        (run): run is EvalRun =>
          run !== null &&
          run.workspaceId === workspaceId &&
          (filter?.status === undefined || run.status === filter.status),
      );
    },
    finalizeEvalRun: (input) => adminRepo.finalizeEvalRun(input),
    markEvalRunFailed: (runId) => adminRepo.markEvalRunFailed(runId),
    listBudgetAuditLogs: (workspaceId) => adminRepo.listBudgetAuditLogs(workspaceId),
    getSuiteLeaderboard: (suiteId) => adminRepo.getSuiteLeaderboard(suiteId),
  };
}

export interface ConnectPolyglotOptions {
  createPostgresRepository?: (connectionString: string) => Promise<PostgresSqlRepository>;
  createMongoRepository?: (
    uri: string,
  ) => Promise<{ repository: TraceRepository; close: () => Promise<void> }>;
}

/**
 * Resolves polyglot SQL + MongoDB repositories from environment variables
 * (`DATABASE_URL` and `MONGODB_URI`), falling back to deterministic in-memory
 * repositories when omitted.
 */
export async function connectPolyglotRepositories(
  env: NodeJS.ProcessEnv = process.env,
  options: ConnectPolyglotOptions = {},
): Promise<{
  store: ApiStore;
  traceRepository: TraceRepository;
  close: () => Promise<void>;
}> {
  const closers: Array<() => Promise<void>> = [];

  try {
    let store: ApiStore;
    if (env.DATABASE_URL) {
      const createPgRepo = options.createPostgresRepository ?? createPostgresSqlRepository;
      const pgRepository = await createPgRepo(env.DATABASE_URL);
      const pgPool = resolvePgPool(pgRepository);
      if (pgPool && typeof pgPool.end === 'function') {
        closers.push(async () => {
          await pgPool.end?.();
        });
      }
      store = createSqlApiStore(pgRepository, pgPool ?? undefined);
    } else {
      store = new InMemoryApiStore();
    }

    let traceRepository: TraceRepository;
    if (env.MONGODB_URI) {
      const createMongoRepo = options.createMongoRepository ?? createMongoTraceRepositoryFromUri;
      const mongoConn = await createMongoRepo(env.MONGODB_URI);
      traceRepository = mongoConn.repository;
      closers.push(mongoConn.close);
    } else {
      traceRepository = new InMemoryTraceRepository();
    }

    let closed = false;
    return {
      store,
      traceRepository,
      close: async () => {
        if (closed) {
          return;
        }
        closed = true;
        await Promise.all(closers.map((fn) => fn()));
      },
    };
  } catch (err: unknown) {
    await Promise.allSettled(closers.map((fn) => fn()));
    throw err;
  }
}

function stripUndefined<T extends object>(obj: T): Partial<T> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as Partial<T>;
}

function assertModelChecks(m: ModelRecordInput): void {
  if (!Number.isFinite(m.costPer1kTokens) || m.costPer1kTokens < 0) {
    throw new ValidationError('costPer1kTokens must be a non-negative number');
  }
}

function assertSuiteChecks(s: SuiteRecordInput): void {
  if (!Number.isInteger(s.taskCount) || s.taskCount <= 0) {
    throw new ValidationError('taskCount must be a positive integer');
  }
}

// --- Application factory ---

export interface CreateAppOptions {
  store?: ApiStore;
  sqlRepository?: SqlRepository;
  pgPool?: PgPoolLike;
  traceRepository?: TraceRepository;
  /** Signing secret; production reads JWT_SECRET, tests pass a mock secret. */
  jwtSecret: string;
  tokenTtlSeconds?: number;
  logError?: (err: unknown) => void;
}

export function createApp(options: CreateAppOptions): Express {
  assertValidJwtSecret(options.jwtSecret);
  const store =
    options.store ??
    (options.sqlRepository
      ? createSqlApiStore(options.sqlRepository, options.pgPool)
      : new InMemoryApiStore());
  const traceRepository = options.traceRepository ?? new InMemoryTraceRepository();
  const { jwtSecret } = options;

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '100kb' }));

  const authenticate = createAuthenticate({ store, jwtSecret });

  const api = express.Router();
  api.use(
    '/auth',
    createAuthRouter({
      store,
      jwtSecret,
      authenticate,
      ...(options.tokenTtlSeconds !== undefined ? { tokenTtlSeconds: options.tokenTtlSeconds } : {}),
    }),
  );

  // Everything below requires a valid session; viewers are read-only.
  api.use(authenticate, enforceViewerReadOnly);
  api.use('/workspaces', createWorkspacesRouter({ store }));
  api.use('/models', createModelsRouter({ store }));
  api.use('/suites', createSuitesRouter({ store }));
  api.use(
    createRunsRouter({
      store,
      traceRepository,
      ...(options.logError !== undefined ? { logError: options.logError } : {}),
    }),
  );
  api.use('/leaderboards', createLeaderboardsRouter({ store }));
  api.use(
    '/analytics',
    createAnalyticsRouter({
      store,
      traceRepository,
      ...(options.logError !== undefined ? { logError: options.logError } : {}),
    }),
  );

  app.use(API_V1_BASE_PATH, api);
  app.use(notFoundHandler);
  app.use(errorHandler(options.logError));
  return app;
}
