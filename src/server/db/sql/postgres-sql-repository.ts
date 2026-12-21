import {
  BudgetExceededError,
  ConflictError,
  DomainError,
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
  EvalRunStatus,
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
import {
  assertValidFinalizeEvalRunInput,
  assertValidRole,
  assertValidStartEvalRunInput,
  normalizeCreateBenchmarkSuiteInput,
  normalizeCreateModelInput,
  normalizeCreateUserInput,
  normalizeCreateWorkspaceInput,
} from './validation.js';

export interface PgQueryResult<TRow extends Record<string, unknown> = Record<string, unknown>> {
  rows: TRow[];
  rowCount: number | null;
}

export interface PgQueryable {
  query<TRow extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    values?: readonly unknown[],
  ): Promise<PgQueryResult<TRow>>;
}

export interface PgClientLike extends PgQueryable {
  release(err?: Error | boolean): void;
}

export interface PgPoolLike extends PgQueryable {
  connect(): Promise<PgClientLike>;
  end?(): Promise<void>;
}

interface PgErrorShape {
  code?: unknown;
  message?: unknown;
  detail?: unknown;
  constraint?: unknown;
}

const PG_ROLE_MAP: Readonly<Record<UserRole, string>> = {
  admin: 'evalforge_admin',
  evaluator: 'evalforge_evaluator',
  viewer: 'evalforge_viewer',
};

function toIsoString(value: unknown): string {
  if (value instanceof Date) {
    return value.toISOString();
  }
  return String(value);
}

function toNumber(value: unknown): number {
  if (typeof value === 'number') {
    return value;
  }
  return Number(value);
}

function toNullableNumber(value: unknown): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  return toNumber(value);
}

/**
 * Translates PostgreSQL SQLSTATE errors and trigger/procedure exceptions into
 * EvalForge domain errors matching InMemorySqlRepository semantics.
 */
export function mapPgError(err: unknown): Error {
  if (err instanceof DomainError) {
    return err;
  }

  if (typeof err === 'object' && err !== null) {
    const pgErr = err as PgErrorShape;
    const code = typeof pgErr.code === 'string' ? pgErr.code : '';
    const message = typeof pgErr.message === 'string' ? pgErr.message : 'Database error';

    if (code === 'P0001') {
      if (message.includes('BUDGET_EXCEEDED')) {
        return new BudgetExceededError(message, { cause: err });
      }
      if (message.includes('RUN_NOT_FOUND')) {
        return new NotFoundError(message, { cause: err });
      }
      if (message.includes('RUN_ALREADY_FINALIZED')) {
        return new ConflictError(message, { cause: err });
      }
      return new ValidationError(message, { cause: err });
    }

    switch (code) {
      case '23505':
        return new ConflictError(message, {
          cause: err,
          details: pgErr.constraint ? { constraint: pgErr.constraint } : undefined,
        });
      case '23503':
        return new NotFoundError(message, {
          cause: err,
          details: pgErr.constraint ? { constraint: pgErr.constraint } : undefined,
        });
      case '23514':
      case '22023':
      case '22P02':
        return new ValidationError(message, { cause: err });
      case '42501':
        return new ForbiddenError(message, { cause: err });
      default:
        break;
    }
  }

  if (err instanceof Error) {
    return err;
  }
  return new Error(String(err));
}

// --- Row Mappers ---

function mapUserRow(row: Record<string, unknown>): User {
  return {
    userId: toNumber(row['user_id']),
    username: String(row['username']),
    email: String(row['email']),
    passwordHash: String(row['password_hash']),
    role: String(row['role']) as UserRole,
    createdAt: toIsoString(row['created_at']),
  };
}

function mapPublicUserRow(row: Record<string, unknown>): PublicUser {
  return {
    userId: toNumber(row['user_id']),
    username: String(row['username']),
    email: String(row['email']),
    role: String(row['role']) as UserRole,
    createdAt: toIsoString(row['created_at']),
  };
}

function mapWorkspaceRow(row: Record<string, unknown>): Workspace {
  return {
    workspaceId: toNumber(row['workspace_id']),
    name: String(row['name']),
    ownerId: toNumber(row['owner_id']),
    monthlyTokenBudget: toNumber(row['monthly_token_budget']),
    tokensUsed: toNumber(row['tokens_used']),
    createdAt: toIsoString(row['created_at']),
  };
}

function mapModelRow(row: Record<string, unknown>): Model {
  return {
    modelId: toNumber(row['model_id']),
    name: String(row['name']),
    provider: String(row['provider']),
    quantization: String(row['quantization']),
    costPer1kTokens: toNumber(row['cost_per_1k_tokens']),
  };
}

function mapBenchmarkSuiteRow(row: Record<string, unknown>): BenchmarkSuite {
  return {
    suiteId: toNumber(row['suite_id']),
    name: String(row['name']),
    category: String(row['category']) as BenchmarkSuiteCategory,
    taskCount: toNumber(row['task_count']),
  };
}

function mapEvalRunRow(row: Record<string, unknown>): EvalRun {
  return {
    runId: toNumber(row['run_id']),
    workspaceId: toNumber(row['workspace_id']),
    modelId: toNumber(row['model_id']),
    suiteId: toNumber(row['suite_id']),
    initiatedBy: toNumber(row['initiated_by']),
    status: String(row['status']) as EvalRunStatus,
    finalScore: toNullableNumber(row['final_score']),
    tokensConsumed: toNumber(row['tokens_consumed']),
    avgLatencyMs: toNullableNumber(row['avg_latency_ms']),
    createdAt: toIsoString(row['created_at']),
  };
}

function mapBudgetAuditRow(row: Record<string, unknown>): BudgetAuditLog {
  return {
    auditId: toNumber(row['audit_id']),
    workspaceId: toNumber(row['workspace_id']),
    runId: toNumber(row['run_id']),
    oldTokensUsed: toNumber(row['old_tokens_used']),
    newTokensUsed: toNumber(row['new_tokens_used']),
    changedAt: toIsoString(row['changed_at']),
  };
}

function mapLeaderboardRow(row: Record<string, unknown>): LeaderboardEntry {
  return {
    modelName: String(row['model_name']),
    avgScore: toNumber(row['avg_score']),
    runs: toNumber(row['runs']),
  };
}

export interface PostgresSqlRepositoryOptions {
  actorRole?: UserRole;
  enforcePgRole?: boolean;
}

/**
 * PostgreSQL-backed implementation of SqlRepository.
 * Uses parameterized queries, transactional row-level locking, v_users_public,
 * mv_suite_leaderboard, sp_finalize_eval_run, and optional SET LOCAL ROLE RBAC.
 */
export class PostgresSqlRepository implements SqlRepository {
  private readonly pool: PgPoolLike;
  private readonly actorRole: UserRole;
  private readonly enforcePgRole: boolean;

  constructor(pool: PgPoolLike, options: PostgresSqlRepositoryOptions = {}) {
    this.pool = pool;
    this.actorRole = options.actorRole ?? 'admin';
    this.enforcePgRole = options.enforcePgRole ?? false;
  }

  public withRole(role: UserRole): SqlRepository {
    assertValidRole(role);
    return new PostgresSqlRepository(this.pool, {
      actorRole: role,
      enforcePgRole: this.enforcePgRole,
    });
  }

  private assertCanMutate(
    operation: string,
    allowedRoles: readonly UserRole[] = ['admin', 'evaluator'],
  ): void {
    if (!allowedRoles.includes(this.actorRole)) {
      throw new ForbiddenError(
        `Role '${this.actorRole}' does not have permission to execute ${operation}`,
      );
    }
  }

  private async runInTransaction<T>(fn: (client: PgClientLike) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      if (this.enforcePgRole) {
        const pgRole = PG_ROLE_MAP[this.actorRole];
        await client.query(`SET LOCAL ROLE ${pgRole}`);
      }
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err: unknown) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Ignore rollback failure so original error is preserved
      }
      throw mapPgError(err);
    } finally {
      client.release();
    }
  }

  private async queryRows<TRow extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    values?: readonly unknown[],
  ): Promise<TRow[]> {
    try {
      const result = await this.pool.query<TRow>(text, values);
      return result.rows;
    } catch (err: unknown) {
      throw mapPgError(err);
    }
  }

  // --- Users ---

  public async createUser(input: CreateUserInput): Promise<User> {
    this.assertCanMutate('createUser', ['admin']);
    const user = normalizeCreateUserInput(input);

    const rows = await this.runInTransaction(async (client) => {
      const res = await client.query(
        `INSERT INTO users (username, email, password_hash, role)
         VALUES ($1, $2, $3, $4)
         RETURNING user_id, username, email, password_hash, role, created_at`,
        [user.username, user.email, user.passwordHash, user.role],
      );
      return res.rows;
    });

    const row = rows[0];
    if (!row) {
      throw new Error('Failed to create user');
    }
    return mapUserRow(row);
  }

  public async findUserById(userId: number): Promise<User | null> {
    if (this.actorRole !== 'admin') {
      throw new ForbiddenError(
        `Role '${this.actorRole}' cannot read raw users table; use listPublicUsers()`,
      );
    }
    const rows = await this.queryRows(
      `SELECT user_id, username, email, password_hash, role, created_at
       FROM users
       WHERE user_id = $1`,
      [userId],
    );
    const row = rows[0];
    return row ? mapUserRow(row) : null;
  }

  public async findUserByUsername(username: string): Promise<User | null> {
    if (this.actorRole !== 'admin') {
      throw new ForbiddenError(
        `Role '${this.actorRole}' cannot read raw users table; use listPublicUsers()`,
      );
    }
    const rows = await this.queryRows(
      `SELECT user_id, username, email, password_hash, role, created_at
       FROM users
       WHERE username = $1`,
      [username],
    );
    const row = rows[0];
    return row ? mapUserRow(row) : null;
  }

  public async findUserByEmail(email: string): Promise<User | null> {
    if (this.actorRole !== 'admin') {
      throw new ForbiddenError(
        `Role '${this.actorRole}' cannot read raw users table; use listPublicUsers()`,
      );
    }
    const rows = await this.queryRows(
      `SELECT user_id, username, email, password_hash, role, created_at
       FROM users
       WHERE email = $1`,
      [email],
    );
    const row = rows[0];
    return row ? mapUserRow(row) : null;
  }

  public async listPublicUsers(): Promise<PublicUser[]> {
    const rows = await this.queryRows(
      `SELECT user_id, username, email, role, created_at
       FROM v_users_public
       ORDER BY user_id ASC`,
    );
    return rows.map(mapPublicUserRow);
  }

  // --- Workspaces ---

  public async createWorkspace(input: CreateWorkspaceInput): Promise<Workspace> {
    this.assertCanMutate('createWorkspace', ['admin', 'evaluator']);
    const workspace = normalizeCreateWorkspaceInput(input);

    return this.runInTransaction(async (client) => {
      const ownerRes = await client.query(
        `SELECT user_id, role FROM v_users_public WHERE user_id = $1`,
        [input.ownerId],
      );
      const ownerRow = ownerRes.rows[0];
      if (!ownerRow) {
        throw new NotFoundError(`Owner user ${input.ownerId} does not exist`);
      }
      if (String(ownerRow['role']) === 'viewer') {
        throw new ForbiddenError('Viewer users cannot create workspaces');
      }

      const res = await client.query(
        `INSERT INTO workspaces (name, owner_id, monthly_token_budget, tokens_used)
         VALUES ($1, $2, $3, 0)
         RETURNING workspace_id, name, owner_id, monthly_token_budget, tokens_used, created_at`,
        [workspace.name, workspace.ownerId, workspace.monthlyTokenBudget],
      );
      const row = res.rows[0];
      if (!row) {
        throw new Error('Failed to create workspace');
      }
      return mapWorkspaceRow(row);
    });
  }

  public async findWorkspaceById(workspaceId: number): Promise<Workspace | null> {
    const rows = await this.queryRows(
      `SELECT workspace_id, name, owner_id, monthly_token_budget, tokens_used, created_at
       FROM workspaces
       WHERE workspace_id = $1`,
      [workspaceId],
    );
    const row = rows[0];
    return row ? mapWorkspaceRow(row) : null;
  }

  public async listWorkspacesForUser(userId: number): Promise<Workspace[]> {
    const rows = await this.queryRows(
      `SELECT workspace_id, name, owner_id, monthly_token_budget, tokens_used, created_at
       FROM workspaces
       WHERE owner_id = $1
       ORDER BY workspace_id ASC`,
      [userId],
    );
    return rows.map(mapWorkspaceRow);
  }

  // --- Models ---

  public async createModel(input: CreateModelInput): Promise<Model> {
    this.assertCanMutate('createModel', ['admin']);
    const model = normalizeCreateModelInput(input);

    const rows = await this.runInTransaction(async (client) => {
      const res = await client.query(
        `INSERT INTO models (name, provider, quantization, cost_per_1k_tokens)
         VALUES ($1, $2, $3, $4)
         RETURNING model_id, name, provider, quantization, cost_per_1k_tokens`,
        [model.name, model.provider, model.quantization, model.costPer1kTokens],
      );
      return res.rows;
    });

    const row = rows[0];
    if (!row) {
      throw new Error('Failed to create model');
    }
    return mapModelRow(row);
  }

  public async findModelById(modelId: number): Promise<Model | null> {
    const rows = await this.queryRows(
      `SELECT model_id, name, provider, quantization, cost_per_1k_tokens
       FROM models
       WHERE model_id = $1`,
      [modelId],
    );
    const row = rows[0];
    return row ? mapModelRow(row) : null;
  }

  public async listModels(): Promise<Model[]> {
    const rows = await this.queryRows(
      `SELECT model_id, name, provider, quantization, cost_per_1k_tokens
       FROM models
       ORDER BY model_id ASC`,
    );
    return rows.map(mapModelRow);
  }

  // --- Benchmark Suites ---

  public async createBenchmarkSuite(input: CreateBenchmarkSuiteInput): Promise<BenchmarkSuite> {
    this.assertCanMutate('createBenchmarkSuite', ['admin']);
    const suite = normalizeCreateBenchmarkSuiteInput(input);

    const rows = await this.runInTransaction(async (client) => {
      const res = await client.query(
        `INSERT INTO benchmark_suites (name, category, task_count)
         VALUES ($1, $2, $3)
         RETURNING suite_id, name, category, task_count`,
        [suite.name, suite.category, suite.taskCount],
      );
      return res.rows;
    });

    const row = rows[0];
    if (!row) {
      throw new Error('Failed to create benchmark suite');
    }
    return mapBenchmarkSuiteRow(row);
  }

  public async findBenchmarkSuiteById(suiteId: number): Promise<BenchmarkSuite | null> {
    const rows = await this.queryRows(
      `SELECT suite_id, name, category, task_count
       FROM benchmark_suites
       WHERE suite_id = $1`,
      [suiteId],
    );
    const row = rows[0];
    return row ? mapBenchmarkSuiteRow(row) : null;
  }

  public async listBenchmarkSuites(): Promise<BenchmarkSuite[]> {
    const rows = await this.queryRows(
      `SELECT suite_id, name, category, task_count
       FROM benchmark_suites
       ORDER BY suite_id ASC`,
    );
    return rows.map(mapBenchmarkSuiteRow);
  }

  // --- Eval Runs & Budget Enforcement ---

  public async startEvalRun(input: StartEvalRunInput): Promise<EvalRun> {
    this.assertCanMutate('startEvalRun', ['admin', 'evaluator']);
    assertValidStartEvalRunInput(input);

    return this.runInTransaction(async (client) => {
      // Explicit FK checks (same order/errors as InMemorySqlRepository) so a
      // missing model/suite surfaces as 404 rather than a later budget 422.
      const modelRes = await client.query(`SELECT 1 FROM models WHERE model_id = $1`, [
        input.modelId,
      ]);
      if (!modelRes.rows[0]) {
        throw new NotFoundError(`Model ${input.modelId} does not exist`);
      }
      const suiteRes = await client.query(
        `SELECT 1 FROM benchmark_suites WHERE suite_id = $1`,
        [input.suiteId],
      );
      if (!suiteRes.rows[0]) {
        throw new NotFoundError(`Benchmark suite ${input.suiteId} does not exist`);
      }

      const initiatorRes = await client.query(
        `SELECT user_id, role FROM v_users_public WHERE user_id = $1`,
        [input.initiatedBy],
      );
      const initiatorRow = initiatorRes.rows[0];
      if (!initiatorRow) {
        throw new NotFoundError(`User ${input.initiatedBy} does not exist`);
      }
      if (String(initiatorRow['role']) === 'viewer') {
        throw new ForbiddenError('Viewer users cannot start evaluation runs');
      }

      const wsRes = await client.query(
        `SELECT workspace_id, tokens_used, monthly_token_budget
         FROM workspaces
         WHERE workspace_id = $1
         FOR UPDATE`,
        [input.workspaceId],
      );
      const wsRow = wsRes.rows[0];
      if (!wsRow) {
        throw new NotFoundError(`Workspace ${input.workspaceId} does not exist`);
      }

      const tokensUsed = toNumber(wsRow['tokens_used']);
      const monthlyTokenBudget = toNumber(wsRow['monthly_token_budget']);
      if (tokensUsed + input.estimatedTokens > monthlyTokenBudget) {
        throw new BudgetExceededError(
          `BUDGET_EXCEEDED: workspace ${input.workspaceId} tokens_used (${tokensUsed}) + requested_tokens (${input.estimatedTokens}) exceeds monthly_token_budget (${monthlyTokenBudget})`,
          {
            details: {
              workspaceId: input.workspaceId,
              tokensUsed,
              requestedTokens: input.estimatedTokens,
              monthlyTokenBudget,
            },
          },
        );
      }

      const insertRes = await client.query(
        `INSERT INTO eval_runs (workspace_id, model_id, suite_id, initiated_by, status, tokens_consumed)
         VALUES ($1, $2, $3, $4, 'running', 0)
         RETURNING run_id, workspace_id, model_id, suite_id, initiated_by, status, final_score, tokens_consumed, avg_latency_ms, created_at`,
        [input.workspaceId, input.modelId, input.suiteId, input.initiatedBy],
      );
      const row = insertRes.rows[0];
      if (!row) {
        throw new Error('Failed to start eval run');
      }
      return mapEvalRunRow(row);
    });
  }

  public async findEvalRunById(runId: number): Promise<EvalRun | null> {
    const rows = await this.queryRows(
      `SELECT run_id, workspace_id, model_id, suite_id, initiated_by, status, final_score, tokens_consumed, avg_latency_ms, created_at
       FROM eval_runs
       WHERE run_id = $1`,
      [runId],
    );
    const row = rows[0];
    return row ? mapEvalRunRow(row) : null;
  }

  public async finalizeEvalRun(input: FinalizeEvalRunInput): Promise<FinalizeEvalRunResult> {
    this.assertCanMutate('finalizeEvalRun', ['admin', 'evaluator']);
    assertValidFinalizeEvalRunInput(input);

    return this.runInTransaction(async (client) => {
      const res = await client.query(
        `CALL sp_finalize_eval_run($1, $2, $3, $4, NULL)`,
        [input.runId, input.finalScore, input.actualTokensUsed, input.avgLatencyMs],
      );
      const procRow = res.rows[0];
      const remainingBudget =
        procRow && procRow['p_remaining_budget'] !== undefined
          ? toNumber(procRow['p_remaining_budget'])
          : 0;

      return {
        runId: input.runId,
        status: 'completed',
        finalScore: Math.round(input.finalScore * 10000) / 10000,
        remainingBudget,
      };
    });
  }

  public async markEvalRunFailed(runId: number): Promise<EvalRun> {
    this.assertCanMutate('markEvalRunFailed', ['admin', 'evaluator']);

    return this.runInTransaction(async (client) => {
      const currentRes = await client.query(
        `SELECT status FROM eval_runs WHERE run_id = $1 FOR UPDATE`,
        [runId],
      );
      const currentRow = currentRes.rows[0];
      if (!currentRow) {
        throw new NotFoundError(`Eval run ${runId} not found`);
      }
      if (String(currentRow['status']) !== 'running') {
        throw new ConflictError(`Eval run ${runId} is already ${String(currentRow['status'])}`);
      }

      const updateRes = await client.query(
        `UPDATE eval_runs
         SET status = 'failed'
         WHERE run_id = $1
         RETURNING run_id, workspace_id, model_id, suite_id, initiated_by, status, final_score, tokens_consumed, avg_latency_ms, created_at`,
        [runId],
      );
      const row = updateRes.rows[0];
      if (!row) {
        throw new Error('Failed to mark eval run as failed');
      }
      return mapEvalRunRow(row);
    });
  }

  // --- Audit & Leaderboards ---

  public async listBudgetAuditLogs(workspaceId: number): Promise<BudgetAuditLog[]> {
    const rows = await this.queryRows(
      `SELECT audit_id, workspace_id, run_id, old_tokens_used, new_tokens_used, changed_at
       FROM budget_audit_log
       WHERE workspace_id = $1
       ORDER BY audit_id ASC`,
      [workspaceId],
    );
    return rows.map(mapBudgetAuditRow);
  }

  public async getSuiteLeaderboard(suiteId: number): Promise<LeaderboardEntry[]> {
    const rows = await this.queryRows(
      `SELECT model_name, avg_score, runs
       FROM mv_suite_leaderboard
       WHERE suite_id = $1
       ORDER BY avg_score DESC, runs DESC, model_name ASC`,
      [suiteId],
    );
    return rows.map(mapLeaderboardRow);
  }

  // --- Health ---

  public async ping(): Promise<boolean> {
    try {
      await this.pool.query('SELECT 1');
      return true;
    } catch {
      return false;
    }
  }
}

/**
 * Dynamically creates a PostgreSQL Pool from DATABASE_URL using the optional `pg`
 * driver at runtime so environments without `pg` installed still typecheck cleanly.
 */
export async function createPostgresSqlRepository(
  connectionString: string,
  options: PostgresSqlRepositoryOptions = {},
): Promise<PostgresSqlRepository> {
  const moduleName = 'pg';
  const pgModule = (await import(moduleName)) as {
    Pool?: new (config: { connectionString: string }) => PgPoolLike;
    default?: { Pool?: new (config: { connectionString: string }) => PgPoolLike };
  };
  const PoolCtor = pgModule.Pool ?? pgModule.default?.Pool;
  if (!PoolCtor) {
    throw new Error('PostgreSQL driver "pg" is not installed or does not export Pool');
  }
  const pool = new PoolCtor({ connectionString });
  return new PostgresSqlRepository(pool, options);
}
