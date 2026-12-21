/**
 * EvalForge CS304 Verification Runner
 *
 * Executes Test Plan scenarios T1-T8 (docs/evalforge_test_plan.md) plus a
 * COLLSCAN-vs-IXSCAN lookup benchmark over 10,000+ synthetic traces, then emits
 * a structured JSON verification report.
 *
 * Usage:
 *   npx vite-node scripts/demo/cs304_verify.cli.ts                     # auto mode
 *   npx vite-node scripts/demo/cs304_verify.cli.ts -- --mode=mock      # deterministic dry run
 *   npx vite-node scripts/demo/cs304_verify.cli.ts -- --mode=live --traces=12000 --out=report.json
 *   (vite-node ships with vitest. With tsx installed, `npx tsx scripts/demo/run_cs304_verification.ts
 *   --mode=mock` runs this module directly.)
 *
 * Modes:
 *   - mock: in-memory SQL repository + in-memory trace store + a deterministic
 *           index simulator. No services or drivers required.
 *   - live: DATABASE_URL (PostgreSQL, via optional "pg" driver) and MONGODB_URI
 *           (via optional "mongodb" driver). All SQL work happens inside one
 *           transaction that is ROLLED BACK; MongoDB work uses scratch
 *           collections that are dropped afterwards.
 *   - auto: each layer runs live when its env var is set, otherwise mock.
 *
 * Credentials are only ever read from the environment and never printed.
 */
import { resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  generateSyntheticRawLogs,
  generateSyntheticTraces,
} from '../../db/mongo/03_seed_10k.js';
import { InMemoryTraceRepository } from '../../src/server/db/mongo/in-memory-trace-repository.js';
import type {
  MongoRawLogDocument,
  MongoToolCall,
  MongoTraceDocument,
  ToolFailureMetric,
} from '../../src/server/db/mongo/types.js';
import { InMemorySqlRepository } from '../../src/server/db/sql/in-memory-sql-repository.js';

// ---------------------------------------------------------------------------
// Report types
// ---------------------------------------------------------------------------

export type VerificationMode = 'mock' | 'live' | 'auto';
export type LayerMode = 'mock' | 'live';
export type ScenarioId = 'T1' | 'T2' | 'T3' | 'T4' | 'T5' | 'T6' | 'T7' | 'T8';
export type ScenarioStatus = 'pass' | 'fail';

export interface ScenarioResult {
  id: ScenarioId;
  title: string;
  layer: string;
  backend: LayerMode;
  expected: string;
  status: ScenarioStatus;
  details: Record<string, unknown>;
  error?: string;
}

export type IndexKind = 'compound' | 'partial' | 'multikey' | 'ttl';

export interface ExplainSummary {
  stage: 'COLLSCAN' | 'IXSCAN';
  stages: string[];
  indexName: string | null;
  nReturned: number;
  totalDocsExamined: number;
  totalKeysExamined: number;
  executionTimeMillis: number;
}

export interface IndexBenchmarkResult {
  kind: IndexKind;
  collection: string;
  indexName: string;
  indexKey: Record<string, 1 | -1>;
  query: string;
  before: ExplainSummary;
  after: ExplainSummary;
  docsExaminedReduction: number;
  improved: boolean;
}

export interface VerificationReport {
  tool: 'evalforge-cs304-verification';
  version: 1;
  generatedAt: string;
  mode: VerificationMode;
  layers: { sql: LayerMode; mongo: LayerMode };
  traceCount: number;
  rawLogCount: number;
  scenarios: ScenarioResult[];
  benchmarks: IndexBenchmarkResult[];
  summary: { total: number; passed: number; failed: number; ok: boolean };
}

export interface VerificationOptions {
  mode?: VerificationMode;
  traceCount?: number;
  env?: Record<string, string | undefined>;
  now?: () => Date;
  /** Injection points for tests / alternative drivers. */
  sqlTarget?: SqlVerificationTarget;
  mongoTarget?: MongoVerificationTarget;
}

export const MIN_TRACE_COUNT = 10_000;
export const T1_WORKSPACE_BUDGET = 500_000;
export const OVER_BUDGET_TOKENS = 600_000;
export const FINALIZE_TOKENS = 12_000;
const FIXED_MOCK_CLOCK = new Date(Date.UTC(2026, 11, 21, 0, 0, 0));
const MOCK_RAW_LOG_BASE_MS = Date.UTC(2026, 11, 1, 0, 0, 0);

// ---------------------------------------------------------------------------
// SQL target abstraction (T1, T2, T3, T5, T7)
// ---------------------------------------------------------------------------

export interface SqlWorkspaceRow {
  workspaceId: number;
  monthlyTokenBudget: number;
  tokensUsed: number;
}

export interface SqlRunRow {
  runId: number;
  workspaceId: number;
  status: string;
  tokensConsumed: number;
}

export interface BlockedAttempt {
  blocked: boolean;
  message: string;
}

export interface ViewerMutationAttempt {
  update: BlockedAttempt;
  delete: BlockedAttempt;
}

export interface SqlVerificationTarget {
  readonly backend: LayerMode;
  createWorkspace(budget: number): Promise<SqlWorkspaceRow>;
  startRun(workspaceId: number, estimatedTokens: number): Promise<SqlRunRow>;
  attemptOverBudgetStart(workspaceId: number, tokens: number): Promise<BlockedAttempt>;
  attemptOverBudgetFinalize(runId: number, tokens: number): Promise<BlockedAttempt>;
  finalizeRun(
    runId: number,
    score: number,
    tokens: number,
    latencyMs: number,
  ): Promise<{ remainingBudget: number }>;
  getRun(runId: number): Promise<SqlRunRow>;
  getWorkspace(workspaceId: number): Promise<SqlWorkspaceRow>;
  countAuditRows(workspaceId: number): Promise<number>;
  attemptViewerMutation(workspaceId: number, runId: number): Promise<ViewerMutationAttempt>;
  close(): Promise<void>;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Mock SQL target backed by InMemorySqlRepository (mirrors triggers / SP / RBAC). */
export class MockSqlVerificationTarget implements SqlVerificationTarget {
  public readonly backend = 'mock' as const;
  private readonly repo: InMemorySqlRepository;
  private ids: { userId: number; modelId: number; suiteId: number } | null = null;

  constructor(now: () => Date = () => FIXED_MOCK_CLOCK) {
    this.repo = new InMemorySqlRepository({ actorRole: 'admin', now });
  }

  private async fixtures(): Promise<{ userId: number; modelId: number; suiteId: number }> {
    if (this.ids) return this.ids;
    const user = await this.repo.createUser({
      username: 'cs304_admin',
      email: 'cs304_admin@evalforge.local',
      passwordHash: '$argon2id$v=19$m=65536,t=3,p=1$bW9jaw$bW9ja2hhc2g',
      role: 'admin',
    });
    const model = await this.repo.createModel({
      name: 'qwen2.5-7b-q4',
      provider: 'ollama',
      quantization: 'Q4_K_M',
      costPer1kTokens: 0,
    });
    const suite = await this.repo.createBenchmarkSuite({
      name: 'AgentTool-Debug-v1',
      category: 'tool_use',
      taskCount: 25,
    });
    this.ids = { userId: user.userId, modelId: model.modelId, suiteId: suite.suiteId };
    return this.ids;
  }

  public async createWorkspace(budget: number): Promise<SqlWorkspaceRow> {
    const { userId } = await this.fixtures();
    const ws = await this.repo.createWorkspace({
      name: 'CS304 Verification Workspace',
      ownerId: userId,
      monthlyTokenBudget: budget,
    });
    return {
      workspaceId: ws.workspaceId,
      monthlyTokenBudget: ws.monthlyTokenBudget,
      tokensUsed: ws.tokensUsed,
    };
  }

  public async startRun(workspaceId: number, estimatedTokens: number): Promise<SqlRunRow> {
    const { userId, modelId, suiteId } = await this.fixtures();
    const run = await this.repo.startEvalRun({
      workspaceId,
      modelId,
      suiteId,
      initiatedBy: userId,
      estimatedTokens,
    });
    return {
      runId: run.runId,
      workspaceId: run.workspaceId,
      status: run.status,
      tokensConsumed: run.tokensConsumed,
    };
  }

  public async attemptOverBudgetStart(workspaceId: number, tokens: number): Promise<BlockedAttempt> {
    try {
      await this.startRun(workspaceId, tokens);
      return { blocked: false, message: 'run was created' };
    } catch (err) {
      return { blocked: errorMessage(err).includes('BUDGET_EXCEEDED'), message: errorMessage(err) };
    }
  }

  public async attemptOverBudgetFinalize(runId: number, tokens: number): Promise<BlockedAttempt> {
    try {
      await this.repo.finalizeEvalRun({ runId, finalScore: 0.5, actualTokensUsed: tokens, avgLatencyMs: 100 });
      return { blocked: false, message: 'run was finalized' };
    } catch (err) {
      return { blocked: errorMessage(err).includes('BUDGET_EXCEEDED'), message: errorMessage(err) };
    }
  }

  public async finalizeRun(
    runId: number,
    score: number,
    tokens: number,
    latencyMs: number,
  ): Promise<{ remainingBudget: number }> {
    const result = await this.repo.finalizeEvalRun({
      runId,
      finalScore: score,
      actualTokensUsed: tokens,
      avgLatencyMs: latencyMs,
    });
    return { remainingBudget: result.remainingBudget };
  }

  public async getRun(runId: number): Promise<SqlRunRow> {
    const run = await this.repo.findEvalRunById(runId);
    if (!run) throw new Error(`run ${runId} not found`);
    return {
      runId: run.runId,
      workspaceId: run.workspaceId,
      status: run.status,
      tokensConsumed: run.tokensConsumed,
    };
  }

  public async getWorkspace(workspaceId: number): Promise<SqlWorkspaceRow> {
    const ws = await this.repo.findWorkspaceById(workspaceId);
    if (!ws) throw new Error(`workspace ${workspaceId} not found`);
    return {
      workspaceId: ws.workspaceId,
      monthlyTokenBudget: ws.monthlyTokenBudget,
      tokensUsed: ws.tokensUsed,
    };
  }

  public async countAuditRows(workspaceId: number): Promise<number> {
    return (await this.repo.listBudgetAuditLogs(workspaceId)).length;
  }

  public async attemptViewerMutation(workspaceId: number, runId: number): Promise<ViewerMutationAttempt> {
    const viewer = this.repo.withRole('viewer');
    const attempt = async (fn: () => Promise<unknown>): Promise<BlockedAttempt> => {
      try {
        await fn();
        return { blocked: false, message: 'mutation succeeded' };
      } catch (err) {
        const message = errorMessage(err);
        return { blocked: /permission/i.test(message), message };
      }
    };
    // UPDATE equivalent: finalizing a run updates eval_runs + workspaces.
    const update = await attempt(() =>
      viewer.finalizeEvalRun({ runId, finalScore: 0.1, actualTokensUsed: 1, avgLatencyMs: 1 }),
    );
    // DELETE equivalent: the in-memory store exposes no delete, so the closest
    // destructive mutation (flipping a run to failed) is attempted instead.
    const del = await attempt(() => viewer.markEvalRunFailed(runId));
    void workspaceId;
    return { update, delete: del };
  }

  public async close(): Promise<void> {
    // nothing to release
  }
}

// --- Live PostgreSQL target -------------------------------------------------

export interface PgQueryResultLike {
  rows: Record<string, unknown>[];
}

export interface PgClientLike {
  query(text: string, params?: unknown[]): Promise<PgQueryResultLike>;
  release(): void;
}

export interface PgPoolLike {
  connect(): Promise<PgClientLike>;
  end(): Promise<void>;
}

function num(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) throw new Error(`expected numeric value, received ${String(value)}`);
  return n;
}

/**
 * Live PostgreSQL target. Runs every statement inside a single transaction
 * that is rolled back in close(), so the database is left untouched.
 */
export class LiveSqlVerificationTarget implements SqlVerificationTarget {
  public readonly backend = 'live' as const;
  private savepointCounter = 0;

  private constructor(
    private readonly pool: PgPoolLike,
    private readonly client: PgClientLike,
    private readonly fixtures: { userId: number; modelId: number; suiteId: number },
  ) {}

  public static async connect(pool: PgPoolLike): Promise<LiveSqlVerificationTarget> {
    const client = await pool.connect();
    await client.query('BEGIN');
    try {
      const res = await client.query(
        `SELECT
           (SELECT user_id  FROM users WHERE role IN ('admin', 'evaluator') ORDER BY user_id LIMIT 1) AS user_id,
           (SELECT model_id FROM models ORDER BY model_id LIMIT 1) AS model_id,
           (SELECT suite_id FROM benchmark_suites ORDER BY suite_id LIMIT 1) AS suite_id`,
      );
      const row = res.rows[0] ?? {};
      if (row['user_id'] == null || row['model_id'] == null || row['suite_id'] == null) {
        throw new Error(
          'SQL seed data missing: load db/sql/01_schema.sql .. 04_seed.sql before running live verification',
        );
      }
      return new LiveSqlVerificationTarget(pool, client, {
        userId: num(row['user_id']),
        modelId: num(row['model_id']),
        suiteId: num(row['suite_id']),
      });
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      client.release();
      await pool.end().catch(() => undefined);
      throw err;
    }
  }

  /** Runs fn inside a savepoint; on error rolls back to it and returns the error. */
  private async guarded<T>(fn: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; error: unknown }> {
    const name = `cs304_sp_${++this.savepointCounter}`;
    await this.client.query(`SAVEPOINT ${name}`);
    try {
      const value = await fn();
      await this.client.query(`RELEASE SAVEPOINT ${name}`);
      return { ok: true, value };
    } catch (error) {
      await this.client.query(`ROLLBACK TO SAVEPOINT ${name}`);
      return { ok: false, error };
    }
  }

  public async createWorkspace(budget: number): Promise<SqlWorkspaceRow> {
    const res = await this.client.query(
      `INSERT INTO workspaces (name, owner_id, monthly_token_budget)
       VALUES ($1, $2, $3)
       RETURNING workspace_id, monthly_token_budget, tokens_used`,
      ['CS304 Verification Workspace', this.fixtures.userId, budget],
    );
    const row = res.rows[0] ?? {};
    return {
      workspaceId: num(row['workspace_id']),
      monthlyTokenBudget: num(row['monthly_token_budget']),
      tokensUsed: num(row['tokens_used']),
    };
  }

  private async insertRun(workspaceId: number, tokensConsumed: number): Promise<SqlRunRow> {
    const res = await this.client.query(
      `INSERT INTO eval_runs (workspace_id, model_id, suite_id, initiated_by, status, tokens_consumed)
       VALUES ($1, $2, $3, $4, 'running', $5)
       RETURNING run_id, workspace_id, status, tokens_consumed`,
      [workspaceId, this.fixtures.modelId, this.fixtures.suiteId, this.fixtures.userId, tokensConsumed],
    );
    const row = res.rows[0] ?? {};
    return {
      runId: num(row['run_id']),
      workspaceId: num(row['workspace_id']),
      status: String(row['status']),
      tokensConsumed: num(row['tokens_consumed']),
    };
  }

  public async startRun(workspaceId: number, _estimatedTokens: number): Promise<SqlRunRow> {
    // Runs start with tokens_consumed = 0; the estimate is enforced by the API layer.
    return this.insertRun(workspaceId, 0);
  }

  public async attemptOverBudgetStart(workspaceId: number, tokens: number): Promise<BlockedAttempt> {
    // trg_eval_runs_budget_guard checks tokens_used + tokens_consumed on INSERT.
    const result = await this.guarded(() => this.insertRun(workspaceId, tokens));
    if (result.ok) return { blocked: false, message: `run ${result.value.runId} was created` };
    const message = errorMessage(result.error);
    return { blocked: message.includes('BUDGET_EXCEEDED'), message };
  }

  public async attemptOverBudgetFinalize(runId: number, tokens: number): Promise<BlockedAttempt> {
    const result = await this.guarded(() =>
      this.client.query('CALL sp_finalize_eval_run($1, $2, $3, $4, NULL)', [runId, 0.5, tokens, 100]),
    );
    if (result.ok) return { blocked: false, message: 'run was finalized' };
    const message = errorMessage(result.error);
    return { blocked: message.includes('BUDGET_EXCEEDED'), message };
  }

  public async finalizeRun(
    runId: number,
    score: number,
    tokens: number,
    latencyMs: number,
  ): Promise<{ remainingBudget: number }> {
    const res = await this.client.query('CALL sp_finalize_eval_run($1, $2, $3, $4, NULL)', [
      runId,
      score,
      tokens,
      latencyMs,
    ]);
    return { remainingBudget: num(res.rows[0]?.['p_remaining_budget']) };
  }

  public async getRun(runId: number): Promise<SqlRunRow> {
    const res = await this.client.query(
      'SELECT run_id, workspace_id, status, tokens_consumed FROM eval_runs WHERE run_id = $1',
      [runId],
    );
    const row = res.rows[0];
    if (!row) throw new Error(`run ${runId} not found`);
    return {
      runId: num(row['run_id']),
      workspaceId: num(row['workspace_id']),
      status: String(row['status']),
      tokensConsumed: num(row['tokens_consumed']),
    };
  }

  public async getWorkspace(workspaceId: number): Promise<SqlWorkspaceRow> {
    const res = await this.client.query(
      'SELECT workspace_id, monthly_token_budget, tokens_used FROM workspaces WHERE workspace_id = $1',
      [workspaceId],
    );
    const row = res.rows[0];
    if (!row) throw new Error(`workspace ${workspaceId} not found`);
    return {
      workspaceId: num(row['workspace_id']),
      monthlyTokenBudget: num(row['monthly_token_budget']),
      tokensUsed: num(row['tokens_used']),
    };
  }

  public async countAuditRows(workspaceId: number): Promise<number> {
    const res = await this.client.query(
      'SELECT COUNT(*)::INTEGER AS n FROM budget_audit_log WHERE workspace_id = $1',
      [workspaceId],
    );
    return num(res.rows[0]?.['n']);
  }

  public async attemptViewerMutation(workspaceId: number, runId: number): Promise<ViewerMutationAttempt> {
    const asViewer = async (sql: string, params: unknown[]): Promise<BlockedAttempt> => {
      const result = await this.guarded(async () => {
        await this.client.query('SET LOCAL ROLE evalforge_viewer');
        return this.client.query(sql, params);
      });
      if (result.ok) return { blocked: false, message: 'mutation succeeded' };
      const err = result.error as { code?: string };
      const message = errorMessage(result.error);
      const denied = err.code === '42501' && !/set role/i.test(message);
      return { blocked: denied, message };
    };
    const update = await asViewer('UPDATE workspaces SET name = $2 WHERE workspace_id = $1', [
      workspaceId,
      'viewer-tampered',
    ]);
    const del = await asViewer('DELETE FROM eval_runs WHERE run_id = $1', [runId]);
    return { update, delete: del };
  }

  public async close(): Promise<void> {
    try {
      await this.client.query('ROLLBACK');
    } finally {
      this.client.release();
      await this.pool.end();
    }
  }
}

// ---------------------------------------------------------------------------
// Mongo target abstraction (T4, T6, T8 + benchmarks)
// ---------------------------------------------------------------------------

export interface MongoVerificationTarget {
  readonly backend: LayerMode;
  readonly traceCollection: string;
  readonly rawLogCollection: string;
  seed(traces: MongoTraceDocument[], rawLogs: MongoRawLogDocument[]): Promise<{ traces: number; rawLogs: number }>;
  insertTrace(doc: MongoTraceDocument): Promise<{ insertedId: string; storedRunId: number | null; toolCalls: number }>;
  toolFailureAggregation(runId: number): Promise<ToolFailureMetric[]>;
  explain(query: BenchmarkQuery): Promise<ExplainSummary>;
  createIndex(query: BenchmarkQuery): Promise<void>;
  close(): Promise<void>;
}

/**
 * One COLLSCAN-vs-IXSCAN benchmark case. `filter`/`sort` drive live explain();
 * `indexKeys`/`bounds`/`matches` drive the deterministic mock index simulator.
 */
export interface BenchmarkQuery {
  kind: IndexKind;
  collection: 'traces' | 'raw_logs';
  indexName: string;
  indexKey: Record<string, 1 | -1>;
  indexOptions: Record<string, unknown>;
  filter: Record<string, unknown>;
  sort?: Record<string, 1 | -1>;
  description: string;
  /** Index entries for a document (multiple => multikey). Empty => not indexed (partial). */
  indexKeys: (doc: Record<string, unknown>) => IndexKeyValue[][];
  bounds: { low: IndexKeyValue[]; high: IndexKeyValue[] };
  matches: (doc: Record<string, unknown>) => boolean;
}

export type IndexKeyValue = number | string;

function compareKeyValues(a: IndexKeyValue[], b: IndexKeyValue[]): number {
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i += 1) {
    const x = a[i];
    const y = b[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    if (typeof x === 'number' && typeof y === 'number') return x < y ? -1 : 1;
    return String(x) < String(y) ? -1 : 1;
  }
  return 0;
}

function toMillis(value: unknown): number {
  if (value instanceof Date) return value.getTime();
  return new Date(String(value)).getTime();
}

function computeThreshold(sortedMillis: number[], fraction: number): number {
  const index = Math.min(sortedMillis.length - 1, Math.floor(sortedMillis.length * fraction));
  return sortedMillis[index] ?? 0;
}

/**
 * Builds the four rubric benchmark queries (compound, partial, multikey, TTL)
 * against the seeded dataset. Thresholds are derived from the data so the
 * same definitions work for deterministic mock data and live seeds.
 */
export function buildBenchmarkQueries(
  traces: MongoTraceDocument[],
  rawLogs: MongoRawLogDocument[],
): BenchmarkQuery[] {
  const middleRunId = traces[Math.floor(traces.length / 2)]?.run_id ?? 101;
  const failedThreshold = computeThreshold(
    traces.map((t) => toMillis(t.created_at)).sort((a, b) => a - b),
    0.5,
  );
  const ttlThreshold = computeThreshold(
    rawLogs.map((l) => toMillis(l.created_at)).sort((a, b) => a - b),
    0.95,
  );
  const toolName = 'exec_shell';

  return [
    {
      kind: 'compound',
      collection: 'traces',
      indexName: 'idx_traces_run_id_step',
      indexKey: { run_id: 1, step: 1 },
      indexOptions: {},
      filter: { run_id: middleRunId },
      sort: { step: 1 },
      description: `find({ run_id: ${middleRunId} }).sort({ step: 1 })`,
      indexKeys: (doc) => [[Number(doc['run_id']), Number(doc['step'])]],
      bounds: { low: [middleRunId, -Infinity], high: [middleRunId, Infinity] },
      matches: (doc) => doc['run_id'] === middleRunId,
    },
    {
      kind: 'partial',
      collection: 'traces',
      indexName: 'idx_traces_failed_status_created_at',
      indexKey: { status: 1, created_at: -1 },
      indexOptions: { partialFilterExpression: { status: 'failed' } },
      filter: { status: 'failed', created_at: { $gte: new Date(failedThreshold) } },
      sort: { created_at: -1 },
      description: `find({ status: "failed", created_at: { $gte: ISODate("${new Date(failedThreshold).toISOString()}") } }).sort({ created_at: -1 })`,
      indexKeys: (doc) => (doc['status'] === 'failed' ? [['failed', toMillis(doc['created_at'])]] : []),
      bounds: { low: ['failed', failedThreshold], high: ['failed', Infinity] },
      matches: (doc) => doc['status'] === 'failed' && toMillis(doc['created_at']) >= failedThreshold,
    },
    {
      kind: 'multikey',
      collection: 'traces',
      indexName: 'idx_traces_tool_calls_name',
      indexKey: { 'tool_calls.name': 1 },
      indexOptions: {},
      filter: { 'tool_calls.name': toolName, status: 'failed' },
      description: `find({ "tool_calls.name": "${toolName}", status: "failed" })`,
      indexKeys: (doc) => {
        const calls = (doc['tool_calls'] as MongoToolCall[] | undefined) ?? [];
        return [...new Set(calls.map((c) => c.name))].map((name) => [name]);
      },
      bounds: { low: [toolName], high: [toolName] },
      matches: (doc) =>
        doc['status'] === 'failed' &&
        ((doc['tool_calls'] as MongoToolCall[] | undefined) ?? []).some((c) => c.name === toolName),
    },
    {
      kind: 'ttl',
      collection: 'raw_logs',
      indexName: 'idx_raw_logs_created_at_ttl',
      indexKey: { created_at: 1 },
      indexOptions: { expireAfterSeconds: 2_592_000 },
      filter: { created_at: { $gte: new Date(ttlThreshold) } },
      description: `raw_logs.find({ created_at: { $gte: ISODate("${new Date(ttlThreshold).toISOString()}") } })`,
      indexKeys: (doc) => [[toMillis(doc['created_at'])]],
      bounds: { low: [ttlThreshold], high: [Infinity] },
      matches: (doc) => toMillis(doc['created_at']) >= ttlThreshold,
    },
  ];
}

interface SimulatedIndex {
  name: string;
  entries: { key: IndexKeyValue[]; docIndex: number }[];
}

/**
 * Deterministic mock Mongo target: InMemoryTraceRepository for CRUD /
 * aggregation semantics plus a sorted-key index simulator that reproduces
 * COLLSCAN (examine every document) vs IXSCAN (binary-search key bounds).
 */
export class MockMongoVerificationTarget implements MongoVerificationTarget {
  public readonly backend = 'mock' as const;
  public readonly traceCollection = 'traces';
  public readonly rawLogCollection = 'raw_logs';
  private readonly repo = new InMemoryTraceRepository();
  private readonly docs: Record<'traces' | 'raw_logs', Record<string, unknown>[]> = {
    traces: [],
    raw_logs: [],
  };
  private readonly indexes = new Map<string, SimulatedIndex>();

  public async seed(
    traces: MongoTraceDocument[],
    rawLogs: MongoRawLogDocument[],
  ): Promise<{ traces: number; rawLogs: number }> {
    const result = await this.repo.bulkSeed(traces, rawLogs);
    this.docs.traces.push(...traces.map((t) => ({ ...t }) as Record<string, unknown>));
    this.docs.raw_logs.push(...rawLogs.map((l) => ({ ...l }) as Record<string, unknown>));
    return { traces: result.tracesInserted, rawLogs: result.rawLogsInserted };
  }

  public async insertTrace(
    doc: MongoTraceDocument,
  ): Promise<{ insertedId: string; storedRunId: number | null; toolCalls: number }> {
    await this.repo.bulkSeed([doc]);
    this.docs.traces.push({ ...doc } as Record<string, unknown>);
    const stored = (await this.repo.listTracesByRunId(doc.run_id)).find((t) => t.step === doc.step);
    return {
      insertedId: stored?.traceId ?? '',
      storedRunId: stored?.runId ?? null,
      toolCalls: stored?.toolCalls.length ?? 0,
    };
  }

  public async toolFailureAggregation(runId: number): Promise<ToolFailureMetric[]> {
    return this.repo.getToolFailureAnalytics(runId);
  }

  public async createIndex(query: BenchmarkQuery): Promise<void> {
    const entries: SimulatedIndex['entries'] = [];
    this.docs[query.collection].forEach((doc, docIndex) => {
      for (const key of query.indexKeys(doc)) entries.push({ key, docIndex });
    });
    entries.sort((a, b) => compareKeyValues(a.key, b.key) || a.docIndex - b.docIndex);
    this.indexes.set(`${query.collection}.${query.indexName}`, { name: query.indexName, entries });
  }

  public async explain(query: BenchmarkQuery): Promise<ExplainSummary> {
    const docs = this.docs[query.collection];
    const index = this.indexes.get(`${query.collection}.${query.indexName}`);
    const started = performance.now();

    if (!index) {
      const nReturned = docs.filter((d) => query.matches(d)).length;
      return {
        stage: 'COLLSCAN',
        stages: query.sort ? ['SORT', 'COLLSCAN'] : ['COLLSCAN'],
        indexName: null,
        nReturned,
        totalDocsExamined: docs.length,
        totalKeysExamined: 0,
        executionTimeMillis: Math.round(performance.now() - started),
      };
    }

    // Binary search for the first key >= low bound, then walk until > high.
    let lo = 0;
    let hi = index.entries.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const entry = index.entries[mid];
      if (entry && compareKeyValues(entry.key, query.bounds.low) < 0) lo = mid + 1;
      else hi = mid;
    }
    let keysExamined = 0;
    const fetched = new Set<number>();
    for (let i = lo; i < index.entries.length; i += 1) {
      const entry = index.entries[i];
      if (!entry) break;
      keysExamined += 1;
      if (compareKeyValues(entry.key, query.bounds.high) > 0) break;
      fetched.add(entry.docIndex);
    }
    let nReturned = 0;
    for (const docIndex of fetched) {
      const doc = docs[docIndex];
      if (doc && query.matches(doc)) nReturned += 1;
    }
    return {
      stage: 'IXSCAN',
      stages: ['FETCH', 'IXSCAN'],
      indexName: index.name,
      nReturned,
      totalDocsExamined: fetched.size,
      totalKeysExamined: keysExamined,
      executionTimeMillis: Math.round(performance.now() - started),
    };
  }

  public async close(): Promise<void> {
    // nothing to release
  }
}

// --- Live MongoDB target ----------------------------------------------------

export interface MongoCursorLike {
  sort(spec: Record<string, 1 | -1>): MongoCursorLike;
  hint(index: string): MongoCursorLike;
  explain(verbosity: string): Promise<Record<string, unknown>>;
}

export interface MongoAggregateCursorLike {
  toArray(): Promise<Record<string, unknown>[]>;
}

export interface MongoCollectionLike {
  insertMany(docs: Record<string, unknown>[], options?: Record<string, unknown>): Promise<{ insertedCount: number }>;
  insertOne(doc: Record<string, unknown>): Promise<{ insertedId: unknown }>;
  findOne(filter: Record<string, unknown>, options?: Record<string, unknown>): Promise<Record<string, unknown> | null>;
  find(filter: Record<string, unknown>): MongoCursorLike;
  aggregate(pipeline: Record<string, unknown>[]): MongoAggregateCursorLike;
  createIndex(key: Record<string, 1 | -1>, options?: Record<string, unknown>): Promise<string>;
  drop(): Promise<unknown>;
}

export interface MongoDbLike {
  collection(name: string): MongoCollectionLike;
}

/** Recursively collects stage names (classic + SBE queryPlan shapes) from a winningPlan. */
export function collectPlanStages(plan: unknown, acc: { stages: string[]; indexName: string | null } = { stages: [], indexName: null }): { stages: string[]; indexName: string | null } {
  if (!plan || typeof plan !== 'object') return acc;
  const node = plan as Record<string, unknown>;
  if (typeof node['stage'] === 'string') acc.stages.push(node['stage']);
  if (typeof node['indexName'] === 'string' && acc.indexName === null) acc.indexName = node['indexName'];
  for (const key of ['queryPlan', 'inputStage', 'outerStage', 'innerStage']) {
    if (node[key]) collectPlanStages(node[key], acc);
  }
  if (Array.isArray(node['inputStages'])) {
    for (const child of node['inputStages']) collectPlanStages(child, acc);
  }
  return acc;
}

export function summarizeExplain(explain: Record<string, unknown>): ExplainSummary {
  const planner = (explain['queryPlanner'] ?? {}) as Record<string, unknown>;
  const stats = (explain['executionStats'] ?? {}) as Record<string, unknown>;
  const { stages, indexName } = collectPlanStages(planner['winningPlan']);
  return {
    stage: stages.includes('IXSCAN') ? 'IXSCAN' : 'COLLSCAN',
    stages,
    indexName,
    nReturned: Number(stats['nReturned'] ?? 0),
    totalDocsExamined: Number(stats['totalDocsExamined'] ?? 0),
    totalKeysExamined: Number(stats['totalKeysExamined'] ?? 0),
    executionTimeMillis: Number(stats['executionTimeMillis'] ?? 0),
  };
}

/**
 * Live MongoDB target. Uses dedicated scratch collections
 * (cs304_verify_traces / cs304_verify_raw_logs) so the real `traces` and
 * `raw_logs` collections and their indexes are never modified. The scratch
 * collections are dropped in close().
 */
export class LiveMongoVerificationTarget implements MongoVerificationTarget {
  public readonly backend = 'live' as const;
  public readonly traceCollection: string;
  public readonly rawLogCollection: string;

  constructor(
    private readonly db: MongoDbLike,
    private readonly closeClient: () => Promise<void>,
    prefix = 'cs304_verify',
  ) {
    this.traceCollection = `${prefix}_traces`;
    this.rawLogCollection = `${prefix}_raw_logs`;
  }

  private coll(name: 'traces' | 'raw_logs'): MongoCollectionLike {
    return this.db.collection(name === 'traces' ? this.traceCollection : this.rawLogCollection);
  }

  public async seed(
    traces: MongoTraceDocument[],
    rawLogs: MongoRawLogDocument[],
  ): Promise<{ traces: number; rawLogs: number }> {
    await this.coll('traces').drop().catch(() => undefined);
    await this.coll('raw_logs').drop().catch(() => undefined);
    let traceCount = 0;
    for (let i = 0; i < traces.length; i += 1000) {
      const batch = traces.slice(i, i + 1000).map((t) => ({ ...t }) as Record<string, unknown>);
      traceCount += (await this.coll('traces').insertMany(batch, { ordered: false })).insertedCount;
    }
    let logCount = 0;
    for (let i = 0; i < rawLogs.length; i += 1000) {
      const batch = rawLogs.slice(i, i + 1000).map((l) => ({ ...l }) as Record<string, unknown>);
      logCount += (await this.coll('raw_logs').insertMany(batch, { ordered: false })).insertedCount;
    }
    return { traces: traceCount, rawLogs: logCount };
  }

  public async insertTrace(
    doc: MongoTraceDocument,
  ): Promise<{ insertedId: string; storedRunId: number | null; toolCalls: number }> {
    const result = await this.coll('traces').insertOne({ ...doc } as Record<string, unknown>);
    const stored = await this.coll('traces').findOne(
      { _id: result.insertedId },
      { projection: { run_id: 1, tool_calls: 1 } },
    );
    const calls = stored?.['tool_calls'];
    return {
      insertedId: String(result.insertedId),
      storedRunId: stored ? Number(stored['run_id']) : null,
      toolCalls: Array.isArray(calls) ? calls.length : 0,
    };
  }

  public async toolFailureAggregation(runId: number): Promise<ToolFailureMetric[]> {
    const rows = await this.coll('traces')
      .aggregate([
        { $match: { run_id: runId } },
        { $unwind: '$tool_calls' },
        {
          $group: {
            _id: '$tool_calls.name',
            calls: { $sum: 1 },
            failures: { $sum: { $cond: [{ $ne: ['$tool_calls.status', 'ok'] }, 1, 0] } },
            avgLatencyMs: { $avg: '$tool_calls.latency_ms' },
          },
        },
        { $sort: { failures: -1, calls: -1, _id: 1 } },
      ])
      .toArray();
    return rows.map((r) => ({
      name: String(r['_id']),
      calls: Number(r['calls']),
      failures: Number(r['failures']),
      avgLatencyMs: Math.round(Number(r['avgLatencyMs']) * 100) / 100,
    }));
  }

  public async createIndex(query: BenchmarkQuery): Promise<void> {
    await this.coll(query.collection).createIndex(query.indexKey, {
      name: query.indexName,
      ...query.indexOptions,
    });
  }

  public async explain(query: BenchmarkQuery, hint?: string): Promise<ExplainSummary> {
    let cursor = this.coll(query.collection).find(query.filter);
    if (query.sort) cursor = cursor.sort(query.sort);
    if (hint) cursor = cursor.hint(hint);
    return summarizeExplain(await cursor.explain('executionStats'));
  }

  public async close(): Promise<void> {
    try {
      await this.coll('traces').drop().catch(() => undefined);
      await this.coll('raw_logs').drop().catch(() => undefined);
    } finally {
      await this.closeClient();
    }
  }
}

// ---------------------------------------------------------------------------
// Driver loading (optional dependencies, never bundled)
// ---------------------------------------------------------------------------

async function loadOptionalModule(name: string): Promise<Record<string, unknown>> {
  try {
    return (await import(name)) as Record<string, unknown>;
  } catch {
    throw new Error(
      `Live mode requires the optional "${name}" driver. Install it with: npm install --no-save pg mongodb`,
    );
  }
}

export async function connectLiveSql(databaseUrl: string): Promise<LiveSqlVerificationTarget> {
  const mod = await loadOptionalModule('pg');
  const def = mod['default'] as Record<string, unknown> | undefined;
  const PoolCtor = (mod['Pool'] ?? def?.['Pool']) as
    | (new (config: { connectionString: string }) => PgPoolLike)
    | undefined;
  if (!PoolCtor) throw new Error('The "pg" driver does not export Pool');
  return LiveSqlVerificationTarget.connect(new PoolCtor({ connectionString: databaseUrl }));
}

export async function connectLiveMongo(mongoUri: string): Promise<LiveMongoVerificationTarget> {
  const mod = await loadOptionalModule('mongodb');
  const def = mod['default'] as Record<string, unknown> | undefined;
  const ClientCtor = (mod['MongoClient'] ?? def?.['MongoClient']) as
    | (new (uri: string) => { connect(): Promise<unknown>; db(name?: string): MongoDbLike; close(): Promise<void> })
    | undefined;
  if (!ClientCtor) throw new Error('The "mongodb" driver does not export MongoClient');
  const client = new ClientCtor(mongoUri);
  await client.connect();
  return new LiveMongoVerificationTarget(client.db(), () => client.close());
}

// ---------------------------------------------------------------------------
// Scenario execution
// ---------------------------------------------------------------------------

const SCENARIO_META: Record<ScenarioId, { title: string; layer: string; expected: string }> = {
  T1: {
    title: 'Admin creates a workspace with budget 500000',
    layer: 'SQL',
    expected: 'Workspace persists with tokens_used = 0',
  },
  T2: {
    title: 'Evaluator starts a valid run under budget',
    layer: 'SQL',
    expected: "eval_runs row created with status = 'running'",
  },
  T3: {
    title: 'Evaluator starts/finalizes a run exceeding budget',
    layer: 'SQL Trigger',
    expected: 'Blocked with custom error; budget_audit_log unchanged',
  },
  T4: {
    title: 'System logs nested trace with tool_calls array',
    layer: 'MongoDB',
    expected: 'Document inserted with matching run_id',
  },
  T5: {
    title: 'Stored procedure finalizes run score & tokens',
    layer: 'SQL',
    expected: "status = 'completed', tokens_used incremented, audit row added",
  },
  T6: {
    title: 'Tool failure aggregation runs on traces',
    layer: 'MongoDB',
    expected: '$unwind + $group returns accurate call/failure counts',
  },
  T7: {
    title: 'Read-only SQL user attempts UPDATE / DELETE',
    layer: 'SQL RBAC',
    expected: 'Rejected with insufficient privileges',
  },
  T8: {
    title: 'Run explain("executionStats") before & after index',
    layer: 'MongoDB',
    expected: 'Shifts from COLLSCAN to IXSCAN with lower docs examined',
  },
};

async function runScenario(
  id: ScenarioId,
  backend: LayerMode,
  fn: () => Promise<{ pass: boolean; details: Record<string, unknown> }>,
): Promise<ScenarioResult> {
  const meta = SCENARIO_META[id];
  try {
    const { pass, details } = await fn();
    return { id, ...meta, backend, status: pass ? 'pass' : 'fail', details };
  } catch (err) {
    return { id, ...meta, backend, status: 'fail', details: {}, error: errorMessage(err) };
  }
}

/** Expected per-tool call/failure counts computed directly from the seed data. */
export function expectedToolCounts(traces: MongoTraceDocument[], runId: number): Map<string, { calls: number; failures: number }> {
  const counts = new Map<string, { calls: number; failures: number }>();
  for (const trace of traces) {
    if (trace.run_id !== runId) continue;
    for (const call of trace.tool_calls) {
      const entry = counts.get(call.name) ?? { calls: 0, failures: 0 };
      entry.calls += 1;
      if (call.status !== 'ok') entry.failures += 1;
      counts.set(call.name, entry);
    }
  }
  return counts;
}

async function runSqlScenarios(sql: SqlVerificationTarget): Promise<ScenarioResult[]> {
  const results: ScenarioResult[] = [];
  let workspaceId: number | null = null;
  let runId: number | null = null;

  results.push(
    await runScenario('T1', sql.backend, async () => {
      const ws = await sql.createWorkspace(T1_WORKSPACE_BUDGET);
      workspaceId = ws.workspaceId;
      const persisted = await sql.getWorkspace(ws.workspaceId);
      return {
        pass: persisted.tokensUsed === 0 && persisted.monthlyTokenBudget === T1_WORKSPACE_BUDGET,
        details: { ...persisted },
      };
    }),
  );

  results.push(
    await runScenario('T2', sql.backend, async () => {
      if (workspaceId === null) throw new Error('T1 did not create a workspace');
      const run = await sql.startRun(workspaceId, 10_000);
      runId = run.runId;
      const persisted = await sql.getRun(run.runId);
      return { pass: persisted.status === 'running', details: { ...persisted } };
    }),
  );

  results.push(
    await runScenario('T3', sql.backend, async () => {
      if (workspaceId === null) throw new Error('T1 did not create a workspace');
      const auditBefore = await sql.countAuditRows(workspaceId);
      const startAttempt = await sql.attemptOverBudgetStart(workspaceId, OVER_BUDGET_TOKENS);
      const overRun = await sql.startRun(workspaceId, 1_000);
      const finalizeAttempt = await sql.attemptOverBudgetFinalize(overRun.runId, OVER_BUDGET_TOKENS);
      const auditAfter = await sql.countAuditRows(workspaceId);
      const runAfter = await sql.getRun(overRun.runId);
      const wsAfter = await sql.getWorkspace(workspaceId);
      return {
        pass:
          startAttempt.blocked &&
          finalizeAttempt.blocked &&
          auditBefore === auditAfter &&
          runAfter.status === 'running' &&
          wsAfter.tokensUsed === 0,
        details: {
          requestedTokens: OVER_BUDGET_TOKENS,
          startBlocked: startAttempt.blocked,
          startError: startAttempt.message,
          finalizeBlocked: finalizeAttempt.blocked,
          finalizeError: finalizeAttempt.message,
          auditRowsBefore: auditBefore,
          auditRowsAfter: auditAfter,
          workspaceTokensUsed: wsAfter.tokensUsed,
        },
      };
    }),
  );

  results.push(
    await runScenario('T5', sql.backend, async () => {
      if (workspaceId === null || runId === null) throw new Error('T1/T2 prerequisites missing');
      const wsBefore = await sql.getWorkspace(workspaceId);
      const auditBefore = await sql.countAuditRows(workspaceId);
      const { remainingBudget } = await sql.finalizeRun(runId, 0.875, FINALIZE_TOKENS, 420);
      const run = await sql.getRun(runId);
      const wsAfter = await sql.getWorkspace(workspaceId);
      const auditAfter = await sql.countAuditRows(workspaceId);
      return {
        pass:
          run.status === 'completed' &&
          wsAfter.tokensUsed === wsBefore.tokensUsed + FINALIZE_TOKENS &&
          auditAfter === auditBefore + 1 &&
          remainingBudget === wsAfter.monthlyTokenBudget - wsAfter.tokensUsed,
        details: {
          runId,
          status: run.status,
          tokensUsedBefore: wsBefore.tokensUsed,
          tokensUsedAfter: wsAfter.tokensUsed,
          auditRowsBefore: auditBefore,
          auditRowsAfter: auditAfter,
          remainingBudget,
        },
      };
    }),
  );

  results.push(
    await runScenario('T7', sql.backend, async () => {
      if (workspaceId === null) throw new Error('T1 did not create a workspace');
      const target = await sql.startRun(workspaceId, 1_000);
      const attempt = await sql.attemptViewerMutation(workspaceId, target.runId);
      const runAfter = await sql.getRun(target.runId);
      return {
        pass: attempt.update.blocked && attempt.delete.blocked && runAfter.status === 'running',
        details: {
          role: 'evalforge_viewer',
          updateRejected: attempt.update.blocked,
          updateError: attempt.update.message,
          deleteRejected: attempt.delete.blocked,
          deleteError: attempt.delete.message,
        },
      };
    }),
  );

  return results;
}

async function runMongoScenarios(
  mongo: MongoVerificationTarget,
  traces: MongoTraceDocument[],
  rawLogs: MongoRawLogDocument[],
): Promise<{ scenarios: ScenarioResult[]; benchmarks: IndexBenchmarkResult[] }> {
  const scenarios: ScenarioResult[] = [];
  const benchmarks: IndexBenchmarkResult[] = [];

  const seeded = await mongo.seed(traces, rawLogs);
  if (seeded.traces < MIN_TRACE_COUNT) {
    throw new Error(`seeded only ${seeded.traces} traces; at least ${MIN_TRACE_COUNT} are required`);
  }

  // T8 must observe COLLSCAN first, so the "before" explains run before T4
  // inserts anything and before any index exists.
  const queries = buildBenchmarkQueries(traces, rawLogs);
  const before = new Map<IndexKind, ExplainSummary>();
  for (const q of queries) before.set(q.kind, await mongo.explain(q));

  scenarios.push(
    await runScenario('T4', mongo.backend, async () => {
      const runId = 999_001;
      const doc: MongoTraceDocument = {
        run_id: runId,
        workspace_id: 1,
        model_name: 'qwen2.5-7b-q4',
        step: 1,
        status: 'completed',
        prompt: 'CS304 verification: inspect failing test output.',
        response: 'Identified failing assertion in budget trigger test.',
        tokens_used: 512,
        latency_ms: 640,
        tool_calls: [
          { name: 'run_tests', args: { suite: 'unit' }, status: 'error', latency_ms: 410, output_preview: 'error:run_tests' },
          { name: 'read_file', args: { path: 'db/sql/02_triggers_procs_views.sql' }, status: 'ok', latency_ms: 35 },
        ],
        metadata: { verification: 'cs304', temperature: 0.2 },
        created_at: new Date(Date.UTC(2026, 11, 21, 0, 0, 0)),
      };
      const result = await mongo.insertTrace(doc);
      return {
        pass: result.storedRunId === runId && result.toolCalls === 2 && result.insertedId !== '',
        details: { collection: mongo.traceCollection, ...result },
      };
    }),
  );

  scenarios.push(
    await runScenario('T6', mongo.backend, async () => {
      const runId = traces[0]?.run_id ?? 101;
      const expected = expectedToolCounts(traces, runId);
      const actual = await mongo.toolFailureAggregation(runId);
      const mismatches: string[] = [];
      for (const [name, counts] of expected) {
        const row = actual.find((r) => r.name === name);
        if (!row || row.calls !== counts.calls || row.failures !== counts.failures) {
          mismatches.push(name);
        }
      }
      if (actual.length !== expected.size) mismatches.push('tool-count');
      return {
        pass: mismatches.length === 0 && actual.length > 0,
        details: {
          runId,
          tools: actual,
          totalCalls: actual.reduce((sum, r) => sum + r.calls, 0),
          totalFailures: actual.reduce((sum, r) => sum + r.failures, 0),
          mismatches,
        },
      };
    }),
  );

  scenarios.push(
    await runScenario('T8', mongo.backend, async () => {
      for (const q of queries) {
        await mongo.createIndex(q);
        const prior = before.get(q.kind);
        if (!prior) throw new Error(`missing baseline explain for ${q.kind}`);
        const after =
          mongo instanceof LiveMongoVerificationTarget
            ? await mongo.explain(q, q.indexName)
            : await mongo.explain(q);
        benchmarks.push({
          kind: q.kind,
          collection: q.collection === 'traces' ? mongo.traceCollection : mongo.rawLogCollection,
          indexName: q.indexName,
          indexKey: q.indexKey,
          query: q.description,
          before: prior,
          after,
          docsExaminedReduction: prior.totalDocsExamined - after.totalDocsExamined,
          improved:
            prior.stage === 'COLLSCAN' &&
            after.stage === 'IXSCAN' &&
            after.totalDocsExamined < prior.totalDocsExamined &&
            after.nReturned === prior.nReturned,
        });
      }
      return {
        pass: benchmarks.length === 4 && benchmarks.every((b) => b.improved),
        details: {
          comparisons: benchmarks.map((b) => ({
            kind: b.kind,
            before: `${b.before.stage} docsExamined=${b.before.totalDocsExamined}`,
            after: `${b.after.stage} docsExamined=${b.after.totalDocsExamined}`,
          })),
        },
      };
    }),
  );

  return { scenarios, benchmarks };
}

function resolveLayerMode(mode: VerificationMode, envValue: string | undefined, name: string): LayerMode {
  if (mode === 'mock') return 'mock';
  if (mode === 'live') {
    if (!envValue) throw new Error(`--mode=live requires ${name} to be set (see .env.example)`);
    return 'live';
  }
  return envValue ? 'live' : 'mock';
}

/** Runs T1-T8 + the 10K-trace index benchmark and returns a structured report. */
export async function runCs304Verification(options: VerificationOptions = {}): Promise<VerificationReport> {
  const mode = options.mode ?? 'auto';
  const env = options.env ?? process.env;
  const traceCount = Math.max(MIN_TRACE_COUNT, Math.floor(options.traceCount ?? MIN_TRACE_COUNT));

  const sqlMode = options.sqlTarget?.backend ?? resolveLayerMode(mode, env['DATABASE_URL'], 'DATABASE_URL');
  const mongoMode = options.mongoTarget?.backend ?? resolveLayerMode(mode, env['MONGODB_URI'], 'MONGODB_URI');
  const now = options.now ?? (sqlMode === 'mock' && mongoMode === 'mock' ? () => FIXED_MOCK_CLOCK : () => new Date());

  const traces = generateSyntheticTraces({ count: traceCount });
  // Live raw_logs are timestamped relative to "now" so the 30-day TTL monitor
  // never deletes them mid-benchmark; mock data stays fixed for determinism.
  const rawLogs = generateSyntheticRawLogs({
    count: traceCount,
    runCount: 250,
    baseTimestampMs: mongoMode === 'live' ? Date.now() - traceCount * 5_000 : MOCK_RAW_LOG_BASE_MS,
  });

  const sql =
    options.sqlTarget ??
    (sqlMode === 'live' ? await connectLiveSql(String(env['DATABASE_URL'])) : new MockSqlVerificationTarget(now));

  let sqlResults: ScenarioResult[];
  try {
    sqlResults = await runSqlScenarios(sql);
  } finally {
    await sql.close();
  }

  const mongo =
    options.mongoTarget ??
    (mongoMode === 'live' ? await connectLiveMongo(String(env['MONGODB_URI'])) : new MockMongoVerificationTarget());

  let mongoResults: { scenarios: ScenarioResult[]; benchmarks: IndexBenchmarkResult[] };
  try {
    mongoResults = await runMongoScenarios(mongo, traces, rawLogs);
  } finally {
    await mongo.close();
  }

  const order: ScenarioId[] = ['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'T8'];
  const scenarios = [...sqlResults, ...mongoResults.scenarios].sort(
    (a, b) => order.indexOf(a.id) - order.indexOf(b.id),
  );
  const passed = scenarios.filter((s) => s.status === 'pass').length;

  return {
    tool: 'evalforge-cs304-verification',
    version: 1,
    generatedAt: now().toISOString(),
    mode,
    layers: { sql: sqlMode, mongo: mongoMode },
    traceCount: traces.length,
    rawLogCount: rawLogs.length,
    scenarios,
    benchmarks: mongoResults.benchmarks,
    summary: {
      total: scenarios.length,
      passed,
      failed: scenarios.length - passed,
      ok: passed === scenarios.length && scenarios.length === order.length,
    },
  };
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

export interface CliArgs {
  mode: VerificationMode;
  traceCount: number;
  out: string | null;
  json: boolean;
}

export function parseCliArgs(argv: readonly string[]): CliArgs {
  const args: CliArgs = { mode: 'auto', traceCount: MIN_TRACE_COUNT, out: null, json: false };
  for (const arg of argv) {
    if (arg === '--') continue;
    const [flag, value] = arg.split('=', 2);
    if (flag === '--mode') {
      if (value !== 'mock' && value !== 'live' && value !== 'auto') {
        throw new Error(`invalid --mode "${String(value)}" (expected mock | live | auto)`);
      }
      args.mode = value;
    } else if (flag === '--dry-run') {
      args.mode = 'mock';
    } else if (flag === '--traces') {
      const n = Number(value);
      if (!Number.isInteger(n) || n < MIN_TRACE_COUNT) {
        throw new Error(`--traces must be an integer >= ${MIN_TRACE_COUNT}`);
      }
      args.traceCount = n;
    } else if (flag === '--out') {
      if (!value) throw new Error('--out requires a file path');
      args.out = value;
    } else if (flag === '--json') {
      args.json = true;
    } else {
      throw new Error(`unknown argument "${arg}"`);
    }
  }
  return args;
}

export function formatReportTable(report: VerificationReport): string {
  const lines = [
    `EvalForge CS304 verification — sql=${report.layers.sql} mongo=${report.layers.mongo} traces=${report.traceCount}`,
    '',
    ...report.scenarios.map(
      (s) => `${s.status === 'pass' ? 'PASS' : 'FAIL'}  ${s.id}  [${s.layer}/${s.backend}] ${s.title}${s.error ? ` — ${s.error}` : ''}`,
    ),
    '',
    'Index benchmarks (explain("executionStats")):',
    ...report.benchmarks.map(
      (b) =>
        `  ${b.kind.padEnd(8)} ${b.before.stage} docs=${b.before.totalDocsExamined} -> ${b.after.stage} docs=${b.after.totalDocsExamined} keys=${b.after.totalKeysExamined} returned=${b.after.nReturned}  (${b.indexName})`,
    ),
    '',
    `Summary: ${report.summary.passed}/${report.summary.total} passed`,
  ];
  return lines.join('\n');
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  const args = parseCliArgs(argv);
  const report = await runCs304Verification({ mode: args.mode, traceCount: args.traceCount });
  const json = JSON.stringify(report, null, 2);
  if (args.out) {
    const { writeFile } = await import('node:fs/promises');
    await writeFile(args.out, `${json}\n`, 'utf8');
  }
  console.log(args.json ? json : formatReportTable(report));
  if (args.out) console.log(`\nReport written to ${args.out}`);
  return report.summary.ok ? 0 : 1;
}

/** Runs main() and maps the outcome to process.exitCode (0 ok, 1 failures, 2 aborted). */
export function runCli(argv: readonly string[] = process.argv.slice(2)): Promise<void> {
  return main(argv).then(
    (code) => {
      process.exitCode = code;
    },
    (err: unknown) => {
      console.error(`Verification aborted: ${errorMessage(err)}`);
      process.exitCode = 2;
    },
  );
}

/**
 * True when a loader that keeps the script path in argv (node/tsx) executes
 * this module directly. vite-node strips the path, so it uses
 * scripts/demo/cs304_verify.cli.ts instead.
 */
const isDirectRun =
  process.argv[1] !== undefined && resolvePath(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  void runCli();
}
