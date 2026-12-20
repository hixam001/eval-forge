import {
  BudgetExceededError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from './errors.js';
import type {
  BenchmarkSuite,
  BenchmarkSuiteCategory,
  BudgetAuditLog,
  CreateBenchmarkSuiteInput,
  CreateModelInput,
  CreateUserInput,
  CreateWorkspaceInput,
  EvalRun,
  FinalizeEvalRunInput,
  FinalizeEvalRunResult,
  LeaderboardEntry,
  Model,
  PublicUser,
  SqlRepository,
  StartEvalRunInput,
  User,
  UserRole,
  Workspace,
} from './types.js';

const VALID_ROLES: ReadonlySet<UserRole> = new Set(['admin', 'evaluator', 'viewer']);
const VALID_CATEGORIES: ReadonlySet<BenchmarkSuiteCategory> = new Set([
  'coding',
  'reasoning',
  'rag',
  'tool_use',
]);

interface InMemoryStoreState {
  users: Map<number, User>;
  workspaces: Map<number, Workspace>;
  models: Map<number, Model>;
  suites: Map<number, BenchmarkSuite>;
  runs: Map<number, EvalRun>;
  auditLogs: BudgetAuditLog[];
  nextUserId: number;
  nextWorkspaceId: number;
  nextModelId: number;
  nextSuiteId: number;
  nextRunId: number;
  nextAuditId: number;
  workspaceLocks: Map<number, Promise<void>>;
}

function createInitialState(): InMemoryStoreState {
  return {
    users: new Map(),
    workspaces: new Map(),
    models: new Map(),
    suites: new Map(),
    runs: new Map(),
    auditLogs: [],
    nextUserId: 1,
    nextWorkspaceId: 1,
    nextModelId: 1,
    nextSuiteId: 1,
    nextRunId: 1,
    nextAuditId: 1,
    workspaceLocks: new Map(),
  };
}

function roundScore(value: number): number {
  return Math.round(value * 10000) / 10000;
}

export interface InMemorySqlRepositoryOptions {
  actorRole?: UserRole;
  now?: () => Date;
}

/**
 * Deterministic in-memory implementation of SqlRepository that enforces the
 * exact same PK, FK, UNIQUE, CHECK, budget overrun trigger (422), atomic
 * finalization with per-workspace locking, audit logging, leaderboard
 * aggregation, security view projection, and RBAC viewer mutation rejection
 * semantics as the PostgreSQL schema and stored procedures.
 */
export class InMemorySqlRepository implements SqlRepository {
  private readonly state: InMemoryStoreState;
  private readonly actorRole: UserRole;
  private readonly now: () => Date;

  constructor(options: InMemorySqlRepositoryOptions = {}, sharedState?: InMemoryStoreState) {
    this.state = sharedState ?? createInitialState();
    this.actorRole = options.actorRole ?? 'admin';
    this.now = options.now ?? (() => new Date());
  }

  public withRole(role: UserRole): SqlRepository {
    if (!VALID_ROLES.has(role)) {
      throw new ValidationError(`Invalid role: ${String(role)}`);
    }
    return new InMemorySqlRepository({ actorRole: role, now: this.now }, this.state);
  }

  private assertCanMutate(operation: string, allowedRoles: readonly UserRole[] = ['admin', 'evaluator']): void {
    if (!allowedRoles.includes(this.actorRole)) {
      throw new ForbiddenError(
        `Role '${this.actorRole}' does not have permission to execute ${operation}`,
      );
    }
  }

  private async withWorkspaceLock<T>(workspaceId: number, fn: () => Promise<T> | T): Promise<T> {
    const previous = this.state.workspaceLocks.get(workspaceId) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = previous.then(() => current);
    this.state.workspaceLocks.set(workspaceId, chained);

    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (this.state.workspaceLocks.get(workspaceId) === chained) {
        this.state.workspaceLocks.delete(workspaceId);
      }
    }
  }

  // --- Users ---

  public async createUser(input: CreateUserInput): Promise<User> {
    this.assertCanMutate('createUser', ['admin']);

    const username = input.username.trim();
    const email = input.email.trim();

    if (username.length === 0 || username.length > 50) {
      throw new ValidationError('Username must be between 1 and 50 characters');
    }
    if (email.length === 0 || email.length > 100 || !email.includes('@')) {
      throw new ValidationError('Valid email up to 100 characters is required');
    }
    if (input.passwordHash.length === 0 || input.passwordHash.length > 255) {
      throw new ValidationError('passwordHash must be between 1 and 255 characters');
    }
    if (!VALID_ROLES.has(input.role)) {
      throw new ValidationError(`Invalid user role: ${String(input.role)}`);
    }

    for (const existing of this.state.users.values()) {
      if (existing.username === username) {
        throw new ConflictError(`Username '${username}' already exists`);
      }
      if (existing.email === email) {
        throw new ConflictError(`Email '${email}' already exists`);
      }
    }

    const user: User = {
      userId: this.state.nextUserId++,
      username,
      email,
      passwordHash: input.passwordHash,
      role: input.role,
      createdAt: this.now().toISOString(),
    };
    this.state.users.set(user.userId, user);
    return { ...user };
  }

  public async findUserById(userId: number): Promise<User | null> {
    if (this.actorRole !== 'admin') {
      throw new ForbiddenError(
        `Role '${this.actorRole}' cannot read raw users table; use listPublicUsers()`,
      );
    }
    const user = this.state.users.get(userId);
    return user ? { ...user } : null;
  }

  public async findUserByUsername(username: string): Promise<User | null> {
    if (this.actorRole !== 'admin') {
      throw new ForbiddenError(
        `Role '${this.actorRole}' cannot read raw users table; use listPublicUsers()`,
      );
    }
    for (const user of this.state.users.values()) {
      if (user.username === username) {
        return { ...user };
      }
    }
    return null;
  }

  public async findUserByEmail(email: string): Promise<User | null> {
    if (this.actorRole !== 'admin') {
      throw new ForbiddenError(
        `Role '${this.actorRole}' cannot read raw users table; use listPublicUsers()`,
      );
    }
    for (const user of this.state.users.values()) {
      if (user.email === email) {
        return { ...user };
      }
    }
    return null;
  }

  public async listPublicUsers(): Promise<PublicUser[]> {
    const result: PublicUser[] = [];
    for (const user of this.state.users.values()) {
      result.push({
        userId: user.userId,
        username: user.username,
        email: user.email,
        role: user.role,
        createdAt: user.createdAt,
      });
    }
    result.sort((a, b) => a.userId - b.userId);
    return result;
  }

  // --- Workspaces ---

  public async createWorkspace(input: CreateWorkspaceInput): Promise<Workspace> {
    this.assertCanMutate('createWorkspace', ['admin', 'evaluator']);

    const name = input.name.trim();
    if (name.length === 0 || name.length > 80) {
      throw new ValidationError('Workspace name must be between 1 and 80 characters');
    }
    if (!Number.isInteger(input.monthlyTokenBudget) || input.monthlyTokenBudget < 0) {
      throw new ValidationError('monthlyTokenBudget must be a non-negative integer');
    }

    const owner = this.state.users.get(input.ownerId);
    if (!owner) {
      throw new NotFoundError(`Owner user ${input.ownerId} does not exist`);
    }
    if (owner.role === 'viewer') {
      throw new ForbiddenError('Viewer users cannot create workspaces');
    }

    const workspace: Workspace = {
      workspaceId: this.state.nextWorkspaceId++,
      name,
      ownerId: input.ownerId,
      monthlyTokenBudget: input.monthlyTokenBudget,
      tokensUsed: 0,
      createdAt: this.now().toISOString(),
    };
    this.state.workspaces.set(workspace.workspaceId, workspace);
    return { ...workspace };
  }

  public async findWorkspaceById(workspaceId: number): Promise<Workspace | null> {
    const ws = this.state.workspaces.get(workspaceId);
    return ws ? { ...ws } : null;
  }

  public async listWorkspacesForUser(userId: number): Promise<Workspace[]> {
    const result: Workspace[] = [];
    for (const ws of this.state.workspaces.values()) {
      if (ws.ownerId === userId) {
        result.push({ ...ws });
      }
    }
    result.sort((a, b) => a.workspaceId - b.workspaceId);
    return result;
  }

  // --- Models ---

  public async createModel(input: CreateModelInput): Promise<Model> {
    this.assertCanMutate('createModel', ['admin']);

    const name = input.name.trim();
    const provider = input.provider.trim();
    const quantization = input.quantization.trim();

    if (name.length === 0 || name.length > 100) {
      throw new ValidationError('Model name must be between 1 and 100 characters');
    }
    if (provider.length === 0 || provider.length > 50) {
      throw new ValidationError('Model provider must be between 1 and 50 characters');
    }
    if (quantization.length === 0 || quantization.length > 20) {
      throw new ValidationError('Model quantization must be between 1 and 20 characters');
    }
    if (!Number.isFinite(input.costPer1kTokens) || input.costPer1kTokens < 0) {
      throw new ValidationError('costPer1kTokens must be a non-negative number');
    }

    for (const existing of this.state.models.values()) {
      if (existing.name === name) {
        throw new ConflictError(`Model '${name}' already exists`);
      }
    }

    const model: Model = {
      modelId: this.state.nextModelId++,
      name,
      provider,
      quantization,
      costPer1kTokens: roundScore(input.costPer1kTokens),
    };
    this.state.models.set(model.modelId, model);
    return { ...model };
  }

  public async findModelById(modelId: number): Promise<Model | null> {
    const model = this.state.models.get(modelId);
    return model ? { ...model } : null;
  }

  public async listModels(): Promise<Model[]> {
    return Array.from(this.state.models.values())
      .map((m) => ({ ...m }))
      .sort((a, b) => a.modelId - b.modelId);
  }

  // --- Benchmark Suites ---

  public async createBenchmarkSuite(input: CreateBenchmarkSuiteInput): Promise<BenchmarkSuite> {
    this.assertCanMutate('createBenchmarkSuite', ['admin']);

    const name = input.name.trim();
    if (name.length === 0 || name.length > 100) {
      throw new ValidationError('Benchmark suite name must be between 1 and 100 characters');
    }
    if (!VALID_CATEGORIES.has(input.category)) {
      throw new ValidationError(`Invalid benchmark suite category: ${String(input.category)}`);
    }
    if (!Number.isInteger(input.taskCount) || input.taskCount <= 0) {
      throw new ValidationError('taskCount must be an integer greater than 0');
    }

    for (const existing of this.state.suites.values()) {
      if (existing.name === name) {
        throw new ConflictError(`Benchmark suite '${name}' already exists`);
      }
    }

    const suite: BenchmarkSuite = {
      suiteId: this.state.nextSuiteId++,
      name,
      category: input.category,
      taskCount: input.taskCount,
    };
    this.state.suites.set(suite.suiteId, suite);
    return { ...suite };
  }

  public async findBenchmarkSuiteById(suiteId: number): Promise<BenchmarkSuite | null> {
    const suite = this.state.suites.get(suiteId);
    return suite ? { ...suite } : null;
  }

  public async listBenchmarkSuites(): Promise<BenchmarkSuite[]> {
    return Array.from(this.state.suites.values())
      .map((s) => ({ ...s }))
      .sort((a, b) => a.suiteId - b.suiteId);
  }

  // --- Eval Runs & Budget Enforcement ---

  public async startEvalRun(input: StartEvalRunInput): Promise<EvalRun> {
    this.assertCanMutate('startEvalRun', ['admin', 'evaluator']);

    if (!Number.isInteger(input.estimatedTokens) || input.estimatedTokens < 0) {
      throw new ValidationError('estimatedTokens must be a non-negative integer');
    }

    const workspace = this.state.workspaces.get(input.workspaceId);
    if (!workspace) {
      throw new NotFoundError(`Workspace ${input.workspaceId} does not exist`);
    }

    return this.withWorkspaceLock(input.workspaceId, () => {
      const currentWorkspace = this.state.workspaces.get(input.workspaceId);
      if (!currentWorkspace) {
        throw new NotFoundError(`Workspace ${input.workspaceId} does not exist`);
      }

      if (!this.state.models.has(input.modelId)) {
        throw new NotFoundError(`Model ${input.modelId} does not exist`);
      }
      if (!this.state.suites.has(input.suiteId)) {
        throw new NotFoundError(`Benchmark suite ${input.suiteId} does not exist`);
      }

      const initiator = this.state.users.get(input.initiatedBy);
      if (!initiator) {
        throw new NotFoundError(`User ${input.initiatedBy} does not exist`);
      }
      if (initiator.role === 'viewer') {
        throw new ForbiddenError('Viewer users cannot start evaluation runs');
      }

      // Trigger equivalent: block when tokens_used + requested_tokens > monthly_token_budget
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
        runId: this.state.nextRunId++,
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
      this.state.runs.set(run.runId, run);
      return { ...run };
    });
  }

  public async findEvalRunById(runId: number): Promise<EvalRun | null> {
    const run = this.state.runs.get(runId);
    return run ? { ...run } : null;
  }

  public async finalizeEvalRun(input: FinalizeEvalRunInput): Promise<FinalizeEvalRunResult> {
    this.assertCanMutate('finalizeEvalRun', ['admin', 'evaluator']);

    if (!Number.isFinite(input.finalScore) || input.finalScore < 0 || input.finalScore > 1) {
      throw new ValidationError('finalScore must be between 0 and 1');
    }
    if (!Number.isInteger(input.actualTokensUsed) || input.actualTokensUsed < 0) {
      throw new ValidationError('actualTokensUsed must be a non-negative integer');
    }
    if (!Number.isInteger(input.avgLatencyMs) || input.avgLatencyMs < 0) {
      throw new ValidationError('avgLatencyMs must be a non-negative integer');
    }

    const existingRun = this.state.runs.get(input.runId);
    if (!existingRun) {
      throw new NotFoundError(`Eval run ${input.runId} not found`);
    }

    // Mirrors sp_finalize_eval_run row-level locking on eval_runs + workspaces
    return this.withWorkspaceLock(existingRun.workspaceId, () => {
      const run = this.state.runs.get(input.runId);
      if (!run) {
        throw new NotFoundError(`Eval run ${input.runId} not found`);
      }
      if (run.status !== 'running') {
        throw new ConflictError(`Eval run ${input.runId} is already ${run.status}`);
      }

      const workspace = this.state.workspaces.get(run.workspaceId);
      if (!workspace) {
        throw new NotFoundError(`Workspace ${run.workspaceId} not found`);
      }

      const oldTokensUsed = workspace.tokensUsed;
      const newTokensUsed = oldTokensUsed + input.actualTokensUsed;

      // Hard budget cap check before any state mutation (atomic rollback semantics)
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

      // Trigger equivalent: trg_workspaces_budget_audit fires when tokens_used changes
      if (newTokensUsed !== oldTokensUsed) {
        this.state.auditLogs.push({
          auditId: this.state.nextAuditId++,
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
    this.assertCanMutate('markEvalRunFailed', ['admin', 'evaluator']);

    const run = this.state.runs.get(runId);
    if (!run) {
      throw new NotFoundError(`Eval run ${runId} not found`);
    }
    if (run.status !== 'running') {
      throw new ConflictError(`Eval run ${runId} is already ${run.status}`);
    }

    run.status = 'failed';
    return { ...run };
  }

  // --- Audit & Leaderboards ---

  public async listBudgetAuditLogs(workspaceId: number): Promise<BudgetAuditLog[]> {
    return this.state.auditLogs
      .filter((entry) => entry.workspaceId === workspaceId)
      .map((entry) => ({ ...entry }))
      .sort((a, b) => a.auditId - b.auditId);
  }

  public async getSuiteLeaderboard(suiteId: number): Promise<LeaderboardEntry[]> {
    const totals = new Map<number, { modelName: string; scoreSum: number; runs: number }>();

    for (const run of this.state.runs.values()) {
      if (run.suiteId !== suiteId || run.status !== 'completed' || run.finalScore === null) {
        continue;
      }
      const model = this.state.models.get(run.modelId);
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

  // --- Health ---

  public async ping(): Promise<boolean> {
    return true;
  }
}
