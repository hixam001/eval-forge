import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Express } from 'express';
import {
  connectPolyglotRepositories,
  createApp,
  InMemoryApiStore,
} from '../../src/server/app.js';
import { hashPassword } from '../../src/server/auth/password.js';
import {
  InMemoryTraceRepository,
  MongoRepositoryError,
} from '../../src/server/db/mongo/index.js';
import {
  InMemorySqlRepository,
  PostgresSqlRepository,
  type PgClientLike,
  type PgPoolLike,
  type PgQueryResult,
} from '../../src/server/db/sql/index.js';
import {
  AppendTraceResponseSchema,
  FinalizeRunResponseSchema,
  LeaderboardResponseSchema,
  StartEvalRunResponseSchema,
  ToolFailuresResponseSchema,
} from '../../src/shared/api.js';
import type { UserRole } from '../../src/shared/roles.js';

const TEST_JWT_SECRET = 'test-only-mock-jwt-secret-0123456789abcdef';
const API = '/api/v1';

interface SeededActor {
  userId: number;
  token: string;
}

let store: InMemoryApiStore;
let traceRepository: InMemoryTraceRepository;
let app: Express;

let admin: SeededActor;
let evaluator: SeededActor;
let viewer: SeededActor;
let workspaceId: number;
let modelQwenId: number;
let modelLlamaId: number;
let suiteToolUseId: number;
let suiteCodingId: number;

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

function expectErrorShape(body: unknown, code: string): void {
  expect(body).toMatchObject({
    error: {
      code,
      message: expect.any(String),
    },
  });
  const serialized = JSON.stringify(body);
  expect(serialized).not.toMatch(/stack|at \w+ \(|SELECT|INSERT|ECONNREFUSED|mongodb:\/\//i);
  expect(serialized).not.toContain(TEST_JWT_SECRET);
}

async function seedUser(
  targetStore: { createUser: InMemoryApiStore['createUser'] },
  targetApp: Express,
  username: string,
  role: UserRole,
  password = 'correct-horse-battery',
): Promise<SeededActor> {
  const user = await targetStore.createUser({
    username,
    email: `${username}@evalforge.test`,
    passwordHash: await hashPassword(password),
    role,
  });
  const login = await request(targetApp)
    .post(`${API}/auth/login`)
    .send({ username, password });
  expect(login.status).toBe(200);
  return { userId: user.userId, token: login.body.token as string };
}

beforeEach(async () => {
  store = new InMemoryApiStore();
  traceRepository = new InMemoryTraceRepository();
  app = createApp({ store, traceRepository, jwtSecret: TEST_JWT_SECRET });

  admin = await seedUser(store, app, 'admin_user', 'admin');
  evaluator = await seedUser(store, app, 'eval_user', 'evaluator');
  viewer = await seedUser(store, app, 'viewer_user', 'viewer');

  const modelA = await request(app)
    .post(`${API}/models`)
    .set(bearer(admin.token))
    .send({
      name: 'qwen2.5-7b-q4',
      provider: 'ollama',
      quantization: 'Q4_K_M',
      costPer1kTokens: 0,
    });
  expect(modelA.status).toBe(201);
  modelQwenId = modelA.body.modelId as number;

  const modelB = await request(app)
    .post(`${API}/models`)
    .set(bearer(admin.token))
    .send({
      name: 'llama3.1-8b-q4',
      provider: 'ollama',
      quantization: 'Q4_K_M',
      costPer1kTokens: 0,
    });
  expect(modelB.status).toBe(201);
  modelLlamaId = modelB.body.modelId as number;

  const suiteA = await request(app)
    .post(`${API}/suites`)
    .set(bearer(admin.token))
    .send({
      name: 'AgentTool-Debug-v1',
      category: 'tool_use',
      taskCount: 25,
    });
  expect(suiteA.status).toBe(201);
  suiteToolUseId = suiteA.body.suiteId as number;

  const suiteB = await request(app)
    .post(`${API}/suites`)
    .set(bearer(admin.token))
    .send({
      name: 'HumanEval-Local-Mini',
      category: 'coding',
      taskCount: 40,
    });
  expect(suiteB.status).toBe(201);
  suiteCodingId = suiteB.body.suiteId as number;

  const wsRes = await request(app)
    .post(`${API}/workspaces`)
    .set(bearer(evaluator.token))
    .send({
      name: 'Local LLM Arena',
      monthlyTokenBudget: 500000,
    });
  expect(wsRes.status).toBe(201);
  workspaceId = wsRes.body.workspaceId as number;
});

describe('polyglot evaluation run lifecycle (SQL + MongoDB)', () => {
  it('starts a SQL run, ingests and orders MongoDB traces, finalizes budget & audit log, and serves leaderboard + analytics', async () => {
    // 1. Start evaluation run in SQL
    const startRes = await request(app)
      .post(`${API}/workspaces/${workspaceId}/runs`)
      .set(bearer(evaluator.token))
      .send({
        modelId: modelQwenId,
        suiteId: suiteToolUseId,
        estimatedTokens: 12000,
      });

    expect(startRes.status).toBe(201);
    const parsedStart = StartEvalRunResponseSchema.parse(startRes.body);
    expect(parsedStart).toMatchObject({
      workspaceId,
      modelId: modelQwenId,
      suiteId: suiteToolUseId,
      status: 'running',
    });
    const { runId } = parsedStart;

    // Verify GET /runs/:runId and GET /workspaces/:workspaceId/runs
    const runDetailBefore = await request(app)
      .get(`${API}/runs/${runId}`)
      .set(bearer(evaluator.token));
    expect(runDetailBefore.status).toBe(200);
    expect(runDetailBefore.body).toMatchObject({
      runId,
      workspaceId,
      modelId: modelQwenId,
      suiteId: suiteToolUseId,
      initiatedBy: evaluator.userId,
      status: 'running',
      finalScore: null,
      tokensConsumed: 0,
      avgLatencyMs: null,
    });

    const listRunning = await request(app)
      .get(`${API}/workspaces/${workspaceId}/runs?status=running`)
      .set(bearer(evaluator.token));
    expect(listRunning.status).toBe(200);
    expect(listRunning.body.workspaceId).toBe(workspaceId);
    expect(listRunning.body.runs).toHaveLength(1);
    expect(listRunning.body.runs[0].runId).toBe(runId);

    // 2. Ingest nested traces out-of-order (steps 3, 1, 2) into MongoDB
    const step3Res = await request(app)
      .post(`${API}/runs/${runId}/traces`)
      .set(bearer(evaluator.token))
      .send({
        step: 3,
        prompt: 'Write patch and summarize resolution',
        response: 'Applied fix to app.ts.',
        tokensUsed: 950,
        latencyMs: 310,
        status: 'completed',
        toolCalls: [
          {
            name: 'write_patch',
            args: { file: 'src/app.ts', hunks: 1 },
            outputPreview: '1 hunk applied',
            status: 'ok',
            latencyMs: 85,
          },
        ],
        metadata: { agentRole: 'coder', diffLines: 14 },
      });
    expect(step3Res.status).toBe(201);
    expect(AppendTraceResponseSchema.parse(step3Res.body)).toMatchObject({
      runId,
      step: 3,
      status: 'completed',
    });

    const step1Res = await request(app)
      .post(`${API}/runs/${runId}/traces`)
      .set(bearer(evaluator.token))
      .send({
        step: 1,
        prompt: 'Summarize error log',
        response: 'Detected connection reset in app.log',
        tokensUsed: 850,
        latencyMs: 220,
        status: 'completed',
        toolCalls: [
          {
            name: 'read_file',
            args: { path: 'app.log' },
            outputPreview: 'ERROR: reset',
            status: 'ok',
            latencyMs: 140,
          },
          {
            name: 'read_file',
            args: { path: 'missing.log' },
            status: 'error',
            latencyMs: 60,
          },
        ],
        metadata: { temperature: 0.1 },
      });
    expect(step1Res.status).toBe(201);
    expect(AppendTraceResponseSchema.parse(step1Res.body)).toMatchObject({
      runId,
      step: 1,
      status: 'completed',
    });

    const step2Res = await request(app)
      .post(`${API}/runs/${runId}/traces`)
      .set(bearer(evaluator.token))
      .send({
        step: 2,
        prompt: 'Execute integration test suite',
        tokensUsed: 1200,
        latencyMs: 2800,
        status: 'failed',
        toolCalls: [
          {
            name: 'run_tests',
            args: { target: 'integration' },
            outputPreview: 'Timed out after 2500ms',
            status: 'timeout',
            latencyMs: 2650,
          },
        ],
        metadata: { retryAttempt: 1, reason: 'TIMEOUT' },
      });
    expect(step2Res.status).toBe(201);
    expect(AppendTraceResponseSchema.parse(step2Res.body)).toMatchObject({
      runId,
      step: 2,
      status: 'failed',
    });

    // 3. Read traces ordered by { run_id: 1, step: 1 }
    const tracesRes = await request(app)
      .get(`${API}/runs/${runId}/traces`)
      .set(bearer(evaluator.token));
    expect(tracesRes.status).toBe(200);
    expect(tracesRes.body.runId).toBe(runId);
    expect(tracesRes.body.traces.map((t: { step: number }) => t.step)).toEqual([1, 2, 3]);
    expect(tracesRes.body.traces[0]).toMatchObject({
      runId,
      workspaceId,
      modelName: 'qwen2.5-7b-q4',
      step: 1,
      tokensUsed: 850,
      metadata: { temperature: 0.1 },
    });
    expect(tracesRes.body.traces[0].toolCalls).toHaveLength(2);

    // Before finalization, running runs do not appear on the finalized SQL leaderboard
    const preLeaderboard = await request(app)
      .get(`${API}/leaderboards?suiteId=${suiteToolUseId}`)
      .set(bearer(evaluator.token));
    expect(preLeaderboard.status).toBe(200);
    expect(preLeaderboard.body).toEqual({ suiteId: suiteToolUseId, rankings: [] });

    // 4. Finalize evaluation run in SQL
    const finalizeRes = await request(app)
      .post(`${API}/runs/${runId}/finalize`)
      .set(bearer(evaluator.token))
      .send({
        finalScore: 0.87,
        actualTokensUsed: 11400,
        avgLatencyMs: 420,
      });
    expect(finalizeRes.status).toBe(200);
    expect(FinalizeRunResponseSchema.parse(finalizeRes.body)).toEqual({
      runId,
      status: 'completed',
      finalScore: 0.87,
      remainingBudget: 488600,
    });

    // Verify SQL run row, workspace tokens_used, and budget_audit_log entry
    const runDetailAfter = await request(app)
      .get(`${API}/runs/${runId}`)
      .set(bearer(evaluator.token));
    expect(runDetailAfter.status).toBe(200);
    expect(runDetailAfter.body).toMatchObject({
      runId,
      status: 'completed',
      finalScore: 0.87,
      tokensConsumed: 11400,
      avgLatencyMs: 420,
    });

    const wsAfter = await request(app)
      .get(`${API}/workspaces/${workspaceId}`)
      .set(bearer(evaluator.token));
    expect(wsAfter.status).toBe(200);
    expect(wsAfter.body.tokensUsed).toBe(11400);

    const audits = await store.listBudgetAuditLogs(workspaceId);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      workspaceId,
      runId,
      oldTokensUsed: 0,
      newTokensUsed: 11400,
    });

    // 5. Verify SQL leaderboard and MongoDB tool-failure + latency bucket analytics
    const leaderboardRes = await request(app)
      .get(`${API}/leaderboards?suiteId=${suiteToolUseId}`)
      .set(bearer(evaluator.token));
    expect(leaderboardRes.status).toBe(200);
    expect(LeaderboardResponseSchema.parse(leaderboardRes.body)).toEqual({
      suiteId: suiteToolUseId,
      rankings: [{ modelName: 'qwen2.5-7b-q4', avgScore: 0.87, runs: 1 }],
    });

    const analyticsRes = await request(app)
      .get(`${API}/analytics/tool-failures?runId=${runId}`)
      .set(bearer(evaluator.token));
    expect(analyticsRes.status).toBe(200);
    expect(ToolFailuresResponseSchema.parse(analyticsRes.body).runId).toBe(runId);
    expect(analyticsRes.body).toEqual({
      runId,
      tools: [
        { name: 'read_file', calls: 2, failures: 1, avgLatencyMs: 100 },
        { name: 'run_tests', calls: 1, failures: 1, avgLatencyMs: 2650 },
        { name: 'write_patch', calls: 1, failures: 0, avgLatencyMs: 85 },
      ],
      latencyBuckets: [
        { bucket: 0, count: 2 },
        { bucket: 100, count: 1 },
        { bucket: '2500+', count: 1 },
      ],
    });
  });

  it('supports plugging SqlRepository and TraceRepository directly into createApp', async () => {
    const sqlRepository = new InMemorySqlRepository();
    const mongoRepo = new InMemoryTraceRepository();
    const polyglotApp = createApp({
      sqlRepository,
      traceRepository: mongoRepo,
      jwtSecret: TEST_JWT_SECRET,
    });

    const polyAdmin = await seedUser(sqlRepository, polyglotApp, 'sql_admin', 'admin');
    const polyEval = await seedUser(sqlRepository, polyglotApp, 'sql_eval', 'evaluator');

    const modelRes = await request(polyglotApp)
      .post(`${API}/models`)
      .set(bearer(polyAdmin.token))
      .send({ name: 'deepseek-r1-14b-q5', provider: 'llama.cpp', quantization: 'Q5_K_M', costPer1kTokens: 0 });
    const suiteRes = await request(polyglotApp)
      .post(`${API}/suites`)
      .set(bearer(polyAdmin.token))
      .send({ name: 'GSM8K-Reasoning', category: 'reasoning', taskCount: 50 });
    const wsRes = await request(polyglotApp)
      .post(`${API}/workspaces`)
      .set(bearer(polyEval.token))
      .send({ name: 'Polyglot Arena', monthlyTokenBudget: 25000 });

    const runRes = await request(polyglotApp)
      .post(`${API}/workspaces/${wsRes.body.workspaceId}/runs`)
      .set(bearer(polyEval.token))
      .send({ modelId: modelRes.body.modelId, suiteId: suiteRes.body.suiteId, estimatedTokens: 5000 });
    expect(runRes.status).toBe(201);

    const traceRes = await request(polyglotApp)
      .post(`${API}/runs/${runRes.body.runId}/traces`)
      .set(bearer(polyEval.token))
      .send({
        step: 1,
        prompt: 'Solve equation',
        tokensUsed: 400,
        status: 'completed',
        toolCalls: [{ name: 'calc', args: { expr: '6*7' }, status: 'ok', latencyMs: 12 }],
      });
    expect(traceRes.status).toBe(201);

    const finRes = await request(polyglotApp)
      .post(`${API}/runs/${runRes.body.runId}/finalize`)
      .set(bearer(polyEval.token))
      .send({ finalScore: 0.92, actualTokensUsed: 4800, avgLatencyMs: 190 });
    expect(finRes.status).toBe(200);
    expect(finRes.body.remainingBudget).toBe(20200);

    const runsList = await request(polyglotApp)
      .get(`${API}/workspaces/${wsRes.body.workspaceId}/runs`)
      .set(bearer(polyEval.token));
    expect(runsList.status).toBe(200);
    expect(runsList.body.runs).toHaveLength(1);
  });

  it('returns pre-existing running, failed, and zero-token SQL runs via PostgresSqlRepository without budget_audit_log rows', async () => {
    const password = 'correct-horse-battery';
    const passwordHash = await hashPassword(password);
    const executedQueries: Array<{ sql: string; values: readonly unknown[] | undefined }> = [];

    const seededUsers = [
      {
        user_id: 2,
        username: 'eval_runner',
        email: 'evaluator@evalforge.local',
        password_hash: passwordHash,
        role: 'evaluator',
        created_at: new Date('2026-12-20T10:00:00.000Z'),
      },
    ];

    const seededWorkspaces = [
      {
        workspace_id: 2,
        name: 'Agent Tooling Sandbox',
        owner_id: 2,
        monthly_token_budget: 250000,
        tokens_used: 0,
        created_at: new Date('2026-12-20T10:05:00.000Z'),
      },
    ];

    // Pre-existing / post-restart runs in PostgreSQL with zero budget_audit_log rows:
    // - run 104: seeded running run (mirrors db/sql/04_seed.sql)
    // - run 105: failed run
    // - run 106: 0-token completed run (numeric final_score returned as string by pg)
    // - run 101: running run in another workspace (workspace_id = 1)
    const seededEvalRuns = [
      {
        run_id: 105,
        workspace_id: 2,
        model_id: 2,
        suite_id: 2,
        initiated_by: 2,
        status: 'failed',
        final_score: null,
        tokens_consumed: 0,
        avg_latency_ms: null,
        created_at: new Date('2026-12-20T11:10:00.000Z'),
      },
      {
        run_id: 101,
        workspace_id: 1,
        model_id: 1,
        suite_id: 2,
        initiated_by: 1,
        status: 'running',
        final_score: null,
        tokens_consumed: 0,
        avg_latency_ms: null,
        created_at: new Date('2026-12-20T11:00:00.000Z'),
      },
      {
        run_id: 104,
        workspace_id: 2,
        model_id: 1,
        suite_id: 1,
        initiated_by: 2,
        status: 'running',
        final_score: null,
        tokens_consumed: 0,
        avg_latency_ms: null,
        created_at: new Date('2026-12-20T11:05:00.000Z'),
      },
      {
        run_id: 106,
        workspace_id: 2,
        model_id: 1,
        suite_id: 1,
        initiated_by: 2,
        status: 'completed',
        final_score: '0.7500',
        tokens_consumed: 0,
        avg_latency_ms: 185,
        created_at: new Date('2026-12-20T11:15:00.000Z'),
      },
    ];

    const mockClient: PgClientLike = {
      async query<TRow extends Record<string, unknown> = Record<string, unknown>>(): Promise<
        PgQueryResult<TRow>
      > {
        return { rows: [], rowCount: 0 };
      },
      release() {
        // noop
      },
    };

    const mockPool: PgPoolLike = {
      async query<TRow extends Record<string, unknown> = Record<string, unknown>>(
        text: string,
        values?: readonly unknown[],
      ): Promise<PgQueryResult<TRow>> {
        const normalized = text.replace(/\s+/g, ' ').trim();
        executedQueries.push({ sql: normalized, values });

        if (normalized.includes('FROM users WHERE username = $1')) {
          const rows = seededUsers.filter((u) => u.username === values?.[0]);
          return { rows: rows as unknown as TRow[], rowCount: rows.length };
        }
        if (normalized.includes('FROM users WHERE user_id = $1')) {
          const rows = seededUsers.filter((u) => u.user_id === values?.[0]);
          return { rows: rows as unknown as TRow[], rowCount: rows.length };
        }
        if (normalized.includes('FROM workspaces WHERE workspace_id = $1')) {
          const rows = seededWorkspaces.filter((w) => w.workspace_id === values?.[0]);
          return { rows: rows as unknown as TRow[], rowCount: rows.length };
        }
        if (normalized.includes('FROM eval_runs WHERE workspace_id = $1 AND status = $2')) {
          const rows = seededEvalRuns
            .filter((r) => r.workspace_id === values?.[0] && r.status === values?.[1])
            .sort((a, b) => a.run_id - b.run_id);
          return { rows: rows as unknown as TRow[], rowCount: rows.length };
        }
        if (normalized.includes('FROM eval_runs WHERE workspace_id = $1')) {
          const rows = seededEvalRuns
            .filter((r) => r.workspace_id === values?.[0])
            .sort((a, b) => a.run_id - b.run_id);
          return { rows: rows as unknown as TRow[], rowCount: rows.length };
        }
        if (normalized.includes('FROM eval_runs WHERE run_id = $1')) {
          const rows = seededEvalRuns.filter((r) => r.run_id === values?.[0]);
          return { rows: rows as unknown as TRow[], rowCount: rows.length };
        }
        if (normalized.includes('FROM budget_audit_log')) {
          return { rows: [], rowCount: 0 };
        }
        return { rows: [], rowCount: 0 };
      },
      async connect() {
        return mockClient;
      },
    };

    const pgApp = createApp({
      sqlRepository: new PostgresSqlRepository(mockPool),
      traceRepository: new InMemoryTraceRepository(),
      jwtSecret: TEST_JWT_SECRET,
    });

    const loginRes = await request(pgApp)
      .post(`${API}/auth/login`)
      .send({ username: 'eval_runner', password });
    expect(loginRes.status).toBe(200);
    const evalToken = loginRes.body.token as string;

    // Unfiltered list returns pre-existing running (104), failed (105), and 0-token completed (106) runs
    const allRunsRes = await request(pgApp)
      .get(`${API}/workspaces/2/runs`)
      .set(bearer(evalToken));
    expect(allRunsRes.status).toBe(200);
    expect(allRunsRes.body.workspaceId).toBe(2);
    expect(allRunsRes.body.runs).toEqual([
      {
        runId: 104,
        workspaceId: 2,
        modelId: 1,
        suiteId: 1,
        initiatedBy: 2,
        status: 'running',
        finalScore: null,
        tokensConsumed: 0,
        avgLatencyMs: null,
        createdAt: '2026-12-20T11:05:00.000Z',
      },
      {
        runId: 105,
        workspaceId: 2,
        modelId: 2,
        suiteId: 2,
        initiatedBy: 2,
        status: 'failed',
        finalScore: null,
        tokensConsumed: 0,
        avgLatencyMs: null,
        createdAt: '2026-12-20T11:10:00.000Z',
      },
      {
        runId: 106,
        workspaceId: 2,
        modelId: 1,
        suiteId: 1,
        initiatedBy: 2,
        status: 'completed',
        finalScore: 0.75,
        tokensConsumed: 0,
        avgLatencyMs: 185,
        createdAt: '2026-12-20T11:15:00.000Z',
      },
    ]);

    // Status-filtered queries hit eval_runs directly with (workspace_id, status)
    const runningOnlyRes = await request(pgApp)
      .get(`${API}/workspaces/2/runs?status=running`)
      .set(bearer(evalToken));
    expect(runningOnlyRes.status).toBe(200);
    expect(runningOnlyRes.body.runs.map((r: { runId: number }) => r.runId)).toEqual([104]);

    const failedOnlyRes = await request(pgApp)
      .get(`${API}/workspaces/2/runs?status=failed`)
      .set(bearer(evalToken));
    expect(failedOnlyRes.status).toBe(200);
    expect(failedOnlyRes.body.runs.map((r: { runId: number }) => r.runId)).toEqual([105]);

    expect(
      executedQueries.some(
        (q) =>
          q.sql.includes('FROM eval_runs WHERE workspace_id = $1') &&
          !q.sql.includes('AND status = $2') &&
          q.values?.[0] === 2,
      ),
    ).toBe(true);
    expect(
      executedQueries.some(
        (q) =>
          q.sql.includes('FROM eval_runs WHERE workspace_id = $1 AND status = $2') &&
          q.values?.[0] === 2 &&
          q.values?.[1] === 'running',
      ),
    ).toBe(true);
    expect(
      executedQueries.some(
        (q) =>
          q.sql.includes('FROM eval_runs WHERE workspace_id = $1 AND status = $2') &&
          q.values?.[0] === 2 &&
          q.values?.[1] === 'failed',
      ),
    ).toBe(true);
    expect(executedQueries.some((q) => q.sql.includes('budget_audit_log'))).toBe(false);
  });

  it('closes the PostgreSQL PgPoolLike and MongoDB connection in connectPolyglotRepositories.close()', async () => {
    let pgEndCalls = 0;
    let mongoCloseCalls = 0;

    const mockPool: PgPoolLike = {
      async query<TRow extends Record<string, unknown> = Record<string, unknown>>(): Promise<
        PgQueryResult<TRow>
      > {
        return { rows: [], rowCount: 0 };
      },
      async connect() {
        return {
          query: async <TRow extends Record<string, unknown> = Record<string, unknown>>() => ({
            rows: [] as TRow[],
            rowCount: 0,
          }),
          release: () => undefined,
        };
      },
      async end(this: PgPoolLike) {
        expect(this).toBe(mockPool);
        pgEndCalls += 1;
      },
    };

    const conn = await connectPolyglotRepositories(
      {
        DATABASE_URL: 'postgres://evalforge:test@127.0.0.1:5432/evalforge',
        MONGODB_URI: 'mongodb://127.0.0.1:27017/evalforge',
      },
      {
        createPostgresRepository: async () => new PostgresSqlRepository(mockPool),
        createMongoRepository: async () => ({
          repository: new InMemoryTraceRepository(),
          close: async () => {
            mongoCloseCalls += 1;
          },
        }),
      },
    );

    expect(await conn.store.listEvalRunsByWorkspace(1)).toEqual([]);
    expect(pgEndCalls).toBe(0);
    expect(mongoCloseCalls).toBe(0);

    await conn.close();
    expect(pgEndCalls).toBe(1);
    expect(mongoCloseCalls).toBe(1);

    // Calling close() again is idempotent
    await conn.close();
    expect(pgEndCalls).toBe(1);
    expect(mongoCloseCalls).toBe(1);

    // Also closes PostgreSQL pool if MongoDB startup fails midway
    let leakedPoolEndCalls = 0;
    const poolBeforeFailedMongo: PgPoolLike = {
      query: mockPool.query,
      connect: mockPool.connect,
      async end() {
        leakedPoolEndCalls += 1;
      },
    };

    await expect(
      connectPolyglotRepositories(
        {
          DATABASE_URL: 'postgres://evalforge:test@127.0.0.1:5432/evalforge',
          MONGODB_URI: 'mongodb://127.0.0.1:27017/evalforge',
        },
        {
          createPostgresRepository: async () => new PostgresSqlRepository(poolBeforeFailedMongo),
          createMongoRepository: async () => {
            throw new Error('Mongo startup failed');
          },
        },
      ),
    ).rejects.toThrow('Mongo startup failed');
    expect(leakedPoolEndCalls).toBe(1);
  });
});

describe('422 SQL budget enforcement', () => {
  it('blocks starting a run that exceeds remaining budget with 422 and leaves audit logs untouched', async () => {
    const tightWs = await request(app)
      .post(`${API}/workspaces`)
      .set(bearer(evaluator.token))
      .send({ name: 'Tight Budget Workspace', monthlyTokenBudget: 10000 });
    expect(tightWs.status).toBe(201);
    const tightWsId = tightWs.body.workspaceId as number;

    const overrunStart = await request(app)
      .post(`${API}/workspaces/${tightWsId}/runs`)
      .set(bearer(evaluator.token))
      .send({
        modelId: modelQwenId,
        suiteId: suiteToolUseId,
        estimatedTokens: 10001,
      });

    expect(overrunStart.status).toBe(422);
    expectErrorShape(overrunStart.body, 'BUDGET_EXCEEDED');

    const runsList = await request(app)
      .get(`${API}/workspaces/${tightWsId}/runs`)
      .set(bearer(evaluator.token));
    expect(runsList.body.runs).toEqual([]);
    expect(await store.listBudgetAuditLogs(tightWsId)).toEqual([]);
  });

  it('blocks finalizing a run when actualTokensUsed exceeds remaining budget with 422 and rolls back atomically', async () => {
    const tightWs = await request(app)
      .post(`${API}/workspaces`)
      .set(bearer(evaluator.token))
      .send({ name: 'Finalization Cap Workspace', monthlyTokenBudget: 10000 });
    const tightWsId = tightWs.body.workspaceId as number;

    const runRes = await request(app)
      .post(`${API}/workspaces/${tightWsId}/runs`)
      .set(bearer(evaluator.token))
      .send({
        modelId: modelQwenId,
        suiteId: suiteToolUseId,
        estimatedTokens: 8000,
      });
    expect(runRes.status).toBe(201);
    const runId = runRes.body.runId as number;

    const overrunFinalize = await request(app)
      .post(`${API}/runs/${runId}/finalize`)
      .set(bearer(evaluator.token))
      .send({
        finalScore: 0.91,
        actualTokensUsed: 12500,
        avgLatencyMs: 350,
      });

    expect(overrunFinalize.status).toBe(422);
    expectErrorShape(overrunFinalize.body, 'BUDGET_EXCEEDED');

    // Run remains running (not completed), workspace tokensUsed = 0, audit log empty
    const runAfter = await request(app)
      .get(`${API}/runs/${runId}`)
      .set(bearer(evaluator.token));
    expect(runAfter.body).toMatchObject({
      runId,
      status: 'running',
      finalScore: null,
      tokensConsumed: 0,
    });

    const wsAfter = await request(app)
      .get(`${API}/workspaces/${tightWsId}`)
      .set(bearer(evaluator.token));
    expect(wsAfter.body.tokensUsed).toBe(0);
    expect(await store.listBudgetAuditLogs(tightWsId)).toEqual([]);
  });

  it('serializes concurrent finalizations on the same workspace so combined tokens never breach budget', async () => {
    const tightWs = await request(app)
      .post(`${API}/workspaces`)
      .set(bearer(evaluator.token))
      .send({ name: 'Concurrent Budget Workspace', monthlyTokenBudget: 10000 });
    const tightWsId = tightWs.body.workspaceId as number;

    const [run1, run2] = await Promise.all([
      request(app)
        .post(`${API}/workspaces/${tightWsId}/runs`)
        .set(bearer(evaluator.token))
        .send({ modelId: modelQwenId, suiteId: suiteToolUseId, estimatedTokens: 6000 }),
      request(app)
        .post(`${API}/workspaces/${tightWsId}/runs`)
        .set(bearer(evaluator.token))
        .send({ modelId: modelLlamaId, suiteId: suiteToolUseId, estimatedTokens: 6000 }),
    ]);
    expect(run1.status).toBe(201);
    expect(run2.status).toBe(201);

    const [fin1, fin2] = await Promise.all([
      request(app)
        .post(`${API}/runs/${run1.body.runId}/finalize`)
        .set(bearer(evaluator.token))
        .send({ finalScore: 0.8, actualTokensUsed: 6500, avgLatencyMs: 200 }),
      request(app)
        .post(`${API}/runs/${run2.body.runId}/finalize`)
        .set(bearer(evaluator.token))
        .send({ finalScore: 0.85, actualTokensUsed: 6500, avgLatencyMs: 210 }),
    ]);

    const statuses = [fin1.status, fin2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 422]);

    const wsAfter = await request(app)
      .get(`${API}/workspaces/${tightWsId}`)
      .set(bearer(evaluator.token));
    expect(wsAfter.body.tokensUsed).toBe(6500);
    expect(await store.listBudgetAuditLogs(tightWsId)).toHaveLength(1);
  });
});

describe('409 post-finalization rejections and 404 resource existence checks', () => {
  it('rejects appending traces or re-finalizing after a run is completed with 409', async () => {
    const startRes = await request(app)
      .post(`${API}/workspaces/${workspaceId}/runs`)
      .set(bearer(evaluator.token))
      .send({ modelId: modelQwenId, suiteId: suiteToolUseId, estimatedTokens: 5000 });
    const runId = startRes.body.runId as number;

    const firstTrace = await request(app)
      .post(`${API}/runs/${runId}/traces`)
      .set(bearer(evaluator.token))
      .send({
        step: 1,
        prompt: 'Initial step',
        tokensUsed: 500,
        status: 'completed',
        toolCalls: [],
      });
    expect(firstTrace.status).toBe(201);

    const finalizeRes = await request(app)
      .post(`${API}/runs/${runId}/finalize`)
      .set(bearer(evaluator.token))
      .send({ finalScore: 0.9, actualTokensUsed: 5000, avgLatencyMs: 300 });
    expect(finalizeRes.status).toBe(200);

    // Post-finalization trace append -> 409 CONFLICT
    const lateTrace = await request(app)
      .post(`${API}/runs/${runId}/traces`)
      .set(bearer(evaluator.token))
      .send({
        step: 2,
        prompt: 'Late trace after completion',
        tokensUsed: 250,
        status: 'completed',
        toolCalls: [],
      });
    expect(lateTrace.status).toBe(409);
    expectErrorShape(lateTrace.body, 'CONFLICT');

    // MongoDB trace count must remain 1
    const storedTraces = await request(app)
      .get(`${API}/runs/${runId}/traces`)
      .set(bearer(evaluator.token));
    expect(storedTraces.body.traces).toHaveLength(1);

    // Duplicate finalization -> 409 CONFLICT and no double token deduction
    const secondFinalize = await request(app)
      .post(`${API}/runs/${runId}/finalize`)
      .set(bearer(evaluator.token))
      .send({ finalScore: 0.95, actualTokensUsed: 5000, avgLatencyMs: 280 });
    expect(secondFinalize.status).toBe(409);
    expectErrorShape(secondFinalize.body, 'CONFLICT');

    const wsAfter = await request(app)
      .get(`${API}/workspaces/${workspaceId}`)
      .set(bearer(evaluator.token));
    expect(wsAfter.body.tokensUsed).toBe(5000);
  });

  it('returns 404 for unknown workspaces, models, suites, and runs', async () => {
    const auth = bearer(evaluator.token);

    const missingWsStart = await request(app)
      .post(`${API}/workspaces/9999/runs`)
      .set(auth)
      .send({ modelId: modelQwenId, suiteId: suiteToolUseId, estimatedTokens: 100 });
    expect(missingWsStart.status).toBe(404);
    expectErrorShape(missingWsStart.body, 'NOT_FOUND');

    const missingWsList = await request(app).get(`${API}/workspaces/9999/runs`).set(auth);
    expect(missingWsList.status).toBe(404);

    const missingModel = await request(app)
      .post(`${API}/workspaces/${workspaceId}/runs`)
      .set(auth)
      .send({ modelId: 9999, suiteId: suiteToolUseId, estimatedTokens: 100 });
    expect(missingModel.status).toBe(404);

    const missingSuite = await request(app)
      .post(`${API}/workspaces/${workspaceId}/runs`)
      .set(auth)
      .send({ modelId: modelQwenId, suiteId: 9999, estimatedTokens: 100 });
    expect(missingSuite.status).toBe(404);

    const missingRunGet = await request(app).get(`${API}/runs/9999`).set(auth);
    expect(missingRunGet.status).toBe(404);
    expectErrorShape(missingRunGet.body, 'NOT_FOUND');

    const missingRunPostTrace = await request(app)
      .post(`${API}/runs/9999/traces`)
      .set(auth)
      .send({ step: 1, prompt: 'test', tokensUsed: 10, status: 'completed' });
    expect(missingRunPostTrace.status).toBe(404);
    expectErrorShape(missingRunPostTrace.body, 'NOT_FOUND');

    const missingRunGetTraces = await request(app).get(`${API}/runs/9999/traces`).set(auth);
    expect(missingRunGetTraces.status).toBe(404);

    const missingRunFinalize = await request(app)
      .post(`${API}/runs/9999/finalize`)
      .set(auth)
      .send({ finalScore: 0.5, actualTokensUsed: 100, avgLatencyMs: 50 });
    expect(missingRunFinalize.status).toBe(404);

    const missingLeaderboardSuite = await request(app)
      .get(`${API}/leaderboards?suiteId=9999`)
      .set(auth);
    expect(missingLeaderboardSuite.status).toBe(404);

    const missingAnalyticsRun = await request(app)
      .get(`${API}/analytics/tool-failures?runId=9999`)
      .set(auth);
    expect(missingAnalyticsRun.status).toBe(404);
  });
});

describe('503 MongoDB outage isolation', () => {
  it('returns sanitized 503 when MongoDB fails while leaving the SQL run non-completed, then recovers cleanly', async () => {
    const loggedErrors: unknown[] = [];
    let mongoDown = true;

    const flakyTraceRepo = new InMemoryTraceRepository();
    const realAppend = flakyTraceRepo.appendTrace.bind(flakyTraceRepo);
    const realList = flakyTraceRepo.listTracesByRunId.bind(flakyTraceRepo);
    const realAnalytics = flakyTraceRepo.getToolFailureAndLatencyAnalytics.bind(flakyTraceRepo);

    flakyTraceRepo.appendTrace = async (input) => {
      if (mongoDown) {
        throw new Error(
          'MongoNetworkError: connect ECONNREFUSED mongodb://admin:supersecret@127.0.0.1:27017/evalforge',
        );
      }
      return realAppend(input);
    };
    flakyTraceRepo.listTracesByRunId = async (runId) => {
      if (mongoDown) {
        throw new MongoRepositoryError('CONNECTION_ERROR', 'Topology is closed', 503);
      }
      return realList(runId);
    };
    flakyTraceRepo.getToolFailureAndLatencyAnalytics = async (runId) => {
      if (mongoDown) {
        throw new MongoRepositoryError('QUERY_ERROR', 'Primary stepped down', 500);
      }
      return realAnalytics(runId);
    };

    const isolatedApp = createApp({
      store,
      traceRepository: flakyTraceRepo,
      jwtSecret: TEST_JWT_SECRET,
      logError: (err) => loggedErrors.push(err),
    });

    // Start run in SQL succeeds even when MongoDB is unreachable
    const startRes = await request(isolatedApp)
      .post(`${API}/workspaces/${workspaceId}/runs`)
      .set(bearer(evaluator.token))
      .send({ modelId: modelQwenId, suiteId: suiteToolUseId, estimatedTokens: 4000 });
    expect(startRes.status).toBe(201);
    const runId = startRes.body.runId as number;

    // Trace write during outage returns 503 without leaking secrets
    const failedTraceRes = await request(isolatedApp)
      .post(`${API}/runs/${runId}/traces`)
      .set(bearer(evaluator.token))
      .send({
        step: 1,
        prompt: 'Inspect stack trace',
        tokensUsed: 300,
        status: 'completed',
        toolCalls: [{ name: 'read_file', args: { path: 'a.ts' }, status: 'ok', latencyMs: 45 }],
      });
    expect(failedTraceRes.status).toBe(503);
    expectErrorShape(failedTraceRes.body, 'SERVICE_UNAVAILABLE');
    expect(JSON.stringify(failedTraceRes.body)).not.toContain('supersecret');
    expect(loggedErrors).toHaveLength(1);

    // Trace reads and analytics also return 503 during outage
    const failedReadTraces = await request(isolatedApp)
      .get(`${API}/runs/${runId}/traces`)
      .set(bearer(evaluator.token));
    expect(failedReadTraces.status).toBe(503);
    expectErrorShape(failedReadTraces.body, 'SERVICE_UNAVAILABLE');

    const failedAnalytics = await request(isolatedApp)
      .get(`${API}/analytics/tool-failures?runId=${runId}`)
      .set(bearer(evaluator.token));
    expect(failedAnalytics.status).toBe(503);
    expectErrorShape(failedAnalytics.body, 'SERVICE_UNAVAILABLE');

    // SQL run remains non-completed (running) with zero tokens deducted and no audit entries
    const sqlRunDuringOutage = await request(isolatedApp)
      .get(`${API}/runs/${runId}`)
      .set(bearer(evaluator.token));
    expect(sqlRunDuringOutage.status).toBe(200);
    expect(sqlRunDuringOutage.body.status).not.toBe('completed');
    expect(sqlRunDuringOutage.body.status).toBe('running');
    expect(sqlRunDuringOutage.body.finalScore).toBeNull();
    expect(sqlRunDuringOutage.body.tokensConsumed).toBe(0);
    expect(await store.listBudgetAuditLogs(workspaceId)).toEqual([]);

    // MongoDB recovers -> retry trace append and finalize cleanly
    mongoDown = false;
    const retryTrace = await request(isolatedApp)
      .post(`${API}/runs/${runId}/traces`)
      .set(bearer(evaluator.token))
      .send({
        step: 1,
        prompt: 'Inspect stack trace',
        tokensUsed: 300,
        status: 'completed',
        toolCalls: [{ name: 'read_file', args: { path: 'a.ts' }, status: 'ok', latencyMs: 45 }],
      });
    expect(retryTrace.status).toBe(201);

    const finalizeRes = await request(isolatedApp)
      .post(`${API}/runs/${runId}/finalize`)
      .set(bearer(evaluator.token))
      .send({ finalScore: 0.84, actualTokensUsed: 3800, avgLatencyMs: 260 });
    expect(finalizeRes.status).toBe(200);
    expect(finalizeRes.body.status).toBe('completed');
  });
});

describe('RBAC, 403 viewer mutation block, and workspace access isolation', () => {
  it('blocks all viewer mutations with 403 while permitting viewer read access to runs, traces, leaderboards, and analytics', async () => {
    const runRes = await request(app)
      .post(`${API}/workspaces/${workspaceId}/runs`)
      .set(bearer(evaluator.token))
      .send({ modelId: modelQwenId, suiteId: suiteToolUseId, estimatedTokens: 2000 });
    const runId = runRes.body.runId as number;

    await request(app)
      .post(`${API}/runs/${runId}/traces`)
      .set(bearer(evaluator.token))
      .send({
        step: 1,
        prompt: 'Check status',
        tokensUsed: 200,
        status: 'completed',
        toolCalls: [{ name: 'ping_service', args: {}, status: 'ok', latencyMs: 30 }],
      });

    // Viewer mutations must all fail with 403 FORBIDDEN
    const viewerStart = await request(app)
      .post(`${API}/workspaces/${workspaceId}/runs`)
      .set(bearer(viewer.token))
      .send({ modelId: modelQwenId, suiteId: suiteToolUseId, estimatedTokens: 1000 });
    expect(viewerStart.status).toBe(403);
    expectErrorShape(viewerStart.body, 'FORBIDDEN');

    const viewerAppendTrace = await request(app)
      .post(`${API}/runs/${runId}/traces`)
      .set(bearer(viewer.token))
      .send({ step: 2, prompt: 'Injected viewer step', tokensUsed: 100, status: 'completed' });
    expect(viewerAppendTrace.status).toBe(403);
    expectErrorShape(viewerAppendTrace.body, 'FORBIDDEN');

    const viewerFinalize = await request(app)
      .post(`${API}/runs/${runId}/finalize`)
      .set(bearer(viewer.token))
      .send({ finalScore: 1, actualTokensUsed: 500, avgLatencyMs: 100 });
    expect(viewerFinalize.status).toBe(403);
    expectErrorShape(viewerFinalize.body, 'FORBIDDEN');

    // Verify viewer did not mutate SQL run or MongoDB traces
    expect((await store.findEvalRunById(runId))?.status).toBe('running');
    expect(await traceRepository.countTracesByRunId(runId)).toBe(1);

    // Viewer read endpoints must all succeed with 200
    for (const readPath of [
      `/workspaces/${workspaceId}/runs`,
      `/runs/${runId}`,
      `/runs/${runId}/traces`,
      `/leaderboards?suiteId=${suiteToolUseId}`,
      `/analytics/tool-failures?runId=${runId}`,
    ]) {
      const res = await request(app).get(`${API}${readPath}`).set(bearer(viewer.token));
      expect(res.status, readPath).toBe(200);
    }
  });

  it('enforces 401 for anonymous requests and 403 when an evaluator accesses another evaluator workspace', async () => {
    const otherEval = await seedUser(store, app, 'other_eval', 'evaluator');

    const runRes = await request(app)
      .post(`${API}/workspaces/${workspaceId}/runs`)
      .set(bearer(evaluator.token))
      .send({ modelId: modelQwenId, suiteId: suiteToolUseId, estimatedTokens: 1000 });
    const runId = runRes.body.runId as number;

    // Anonymous requests -> 401
    for (const req of [
      request(app).post(`${API}/workspaces/${workspaceId}/runs`).send({ modelId: 1, suiteId: 1, estimatedTokens: 10 }),
      request(app).get(`${API}/workspaces/${workspaceId}/runs`),
      request(app).get(`${API}/runs/${runId}`),
      request(app).post(`${API}/runs/${runId}/traces`).send({ step: 1, prompt: 'x', tokensUsed: 1, status: 'completed' }),
      request(app).get(`${API}/runs/${runId}/traces`),
      request(app).post(`${API}/runs/${runId}/finalize`).send({ finalScore: 0.5, actualTokensUsed: 10, avgLatencyMs: 10 }),
      request(app).get(`${API}/leaderboards?suiteId=${suiteToolUseId}`),
      request(app).get(`${API}/analytics/tool-failures?runId=${runId}`),
    ]) {
      const res = await req;
      expect(res.status).toBe(401);
      expectErrorShape(res.body, 'UNAUTHORIZED');
    }

    // Foreign evaluator -> 403 on all workspace-scoped run/trace/analytics endpoints
    const foreignAuth = bearer(otherEval.token);
    expect(
      (
        await request(app)
          .post(`${API}/workspaces/${workspaceId}/runs`)
          .set(foreignAuth)
          .send({ modelId: modelQwenId, suiteId: suiteToolUseId, estimatedTokens: 100 })
      ).status,
    ).toBe(403);
    expect((await request(app).get(`${API}/workspaces/${workspaceId}/runs`).set(foreignAuth)).status).toBe(403);
    expect((await request(app).get(`${API}/runs/${runId}`).set(foreignAuth)).status).toBe(403);
    expect(
      (
        await request(app)
          .post(`${API}/runs/${runId}/traces`)
          .set(foreignAuth)
          .send({ step: 1, prompt: 'x', tokensUsed: 10, status: 'completed' })
      ).status,
    ).toBe(403);
    expect((await request(app).get(`${API}/runs/${runId}/traces`).set(foreignAuth)).status).toBe(403);
    expect(
      (
        await request(app)
          .post(`${API}/runs/${runId}/finalize`)
          .set(foreignAuth)
          .send({ finalScore: 0.5, actualTokensUsed: 100, avgLatencyMs: 50 })
      ).status,
    ).toBe(403);
    expect(
      (await request(app).get(`${API}/analytics/tool-failures?runId=${runId}`).set(foreignAuth)).status,
    ).toBe(403);

    // Admin can manage runs across any workspace
    const adminTrace = await request(app)
      .post(`${API}/runs/${runId}/traces`)
      .set(bearer(admin.token))
      .send({ step: 1, prompt: 'Admin diagnostic step', tokensUsed: 100, status: 'completed' });
    expect(adminTrace.status).toBe(201);
  });
});

describe('leaderboards, tool-failure aggregations, and input validation', () => {
  it('aggregates multi-model SQL leaderboards per suite and isolates unfinished or failed runs', async () => {
    const auth = bearer(evaluator.token);

    async function startAndMaybeFinalize(
      modelId: number,
      suiteId: number,
      finalScore?: number,
    ): Promise<number> {
      const started = await request(app)
        .post(`${API}/workspaces/${workspaceId}/runs`)
        .set(auth)
        .send({ modelId, suiteId, estimatedTokens: 1000 });
      expect(started.status).toBe(201);
      const id = started.body.runId as number;
      if (finalScore !== undefined) {
        const fin = await request(app)
          .post(`${API}/runs/${id}/finalize`)
          .set(auth)
          .send({ finalScore, actualTokensUsed: 1000, avgLatencyMs: 250 });
        expect(fin.status).toBe(200);
      }
      return id;
    }

    // Qwen: two completed runs on suiteToolUseId -> avgScore = (0.80 + 0.90) / 2 = 0.85, runs = 2
    await startAndMaybeFinalize(modelQwenId, suiteToolUseId, 0.8);
    await startAndMaybeFinalize(modelQwenId, suiteToolUseId, 0.9);
    // Llama: one higher-scoring completed run -> avgScore = 0.91, runs = 1
    await startAndMaybeFinalize(modelLlamaId, suiteToolUseId, 0.91);
    // Running and failed runs on suiteToolUseId must be excluded from rankings
    await startAndMaybeFinalize(modelLlamaId, suiteToolUseId);
    const failedRunId = await startAndMaybeFinalize(modelQwenId, suiteToolUseId);
    await store.markEvalRunFailed(failedRunId);
    // Unrelated suite run must not pollute suiteToolUseId
    await startAndMaybeFinalize(modelQwenId, suiteCodingId, 0.99);

    const toolUseBoard = await request(app)
      .get(`${API}/leaderboards?suiteId=${suiteToolUseId}`)
      .set(auth);
    expect(toolUseBoard.status).toBe(200);
    expect(LeaderboardResponseSchema.parse(toolUseBoard.body)).toEqual({
      suiteId: suiteToolUseId,
      rankings: [
        { modelName: 'llama3.1-8b-q4', avgScore: 0.91, runs: 1 },
        { modelName: 'qwen2.5-7b-q4', avgScore: 0.85, runs: 2 },
      ],
    });

    const codingBoard = await request(app)
      .get(`${API}/leaderboards?suiteId=${suiteCodingId}`)
      .set(auth);
    expect(codingBoard.status).toBe(200);
    expect(codingBoard.body).toEqual({
      suiteId: suiteCodingId,
      rankings: [{ modelName: 'qwen2.5-7b-q4', avgScore: 0.99, runs: 1 }],
    });
  });

  it('isolates MongoDB tool-failure analytics by runId and handles runs with zero tool calls', async () => {
    const auth = bearer(evaluator.token);

    const runA = (
      await request(app)
        .post(`${API}/workspaces/${workspaceId}/runs`)
        .set(auth)
        .send({ modelId: modelQwenId, suiteId: suiteToolUseId, estimatedTokens: 1000 })
    ).body.runId as number;

    const runB = (
      await request(app)
        .post(`${API}/workspaces/${workspaceId}/runs`)
        .set(auth)
        .send({ modelId: modelLlamaId, suiteId: suiteToolUseId, estimatedTokens: 1000 })
    ).body.runId as number;

    await request(app)
      .post(`${API}/runs/${runA}/traces`)
      .set(auth)
      .send({
        step: 1,
        prompt: 'Step without tools',
        tokensUsed: 150,
        status: 'completed',
        toolCalls: [],
      });

    await request(app)
      .post(`${API}/runs/${runB}/traces`)
      .set(auth)
      .send({
        step: 1,
        prompt: 'Step with failing tools',
        tokensUsed: 300,
        status: 'failed',
        toolCalls: [
          { name: 'query_db', args: { q: '1' }, status: 'error', latencyMs: 320 },
          { name: 'query_db', args: { q: '2' }, status: 'timeout', latencyMs: 1400 },
          { name: 'query_db', args: { q: '3' }, status: 'ok', latencyMs: 110 },
        ],
      });

    const emptyAnalytics = await request(app)
      .get(`${API}/analytics/tool-failures?runId=${runA}`)
      .set(auth);
    expect(emptyAnalytics.status).toBe(200);
    expect(emptyAnalytics.body).toEqual({
      runId: runA,
      tools: [],
      latencyBuckets: [],
    });

    const runBAnalytics = await request(app)
      .get(`${API}/analytics/tool-failures?runId=${runB}`)
      .set(auth);
    expect(runBAnalytics.status).toBe(200);
    expect(runBAnalytics.body).toEqual({
      runId: runB,
      tools: [{ name: 'query_db', calls: 3, failures: 2, avgLatencyMs: 610 }],
      latencyBuckets: [
        { bucket: 100, count: 1 },
        { bucket: 250, count: 1 },
        { bucket: 1000, count: 1 },
      ],
    });
  });

  it('rejects malformed params, queries, and request bodies with 400 VALIDATION_ERROR', async () => {
    const auth = bearer(evaluator.token);
    const runId = (
      await request(app)
        .post(`${API}/workspaces/${workspaceId}/runs`)
        .set(auth)
        .send({ modelId: modelQwenId, suiteId: suiteToolUseId, estimatedTokens: 1000 })
    ).body.runId as number;

    const invalidRequests = [
      request(app).post(`${API}/workspaces/abc/runs`).set(auth).send({ modelId: 1, suiteId: 1, estimatedTokens: 0 }),
      request(app).post(`${API}/workspaces/${workspaceId}/runs`).set(auth).send({ modelId: 0, suiteId: 1, estimatedTokens: 10 }),
      request(app).post(`${API}/workspaces/${workspaceId}/runs`).set(auth).send({ modelId: 1, suiteId: 1, estimatedTokens: -5 }),
      request(app).post(`${API}/workspaces/${workspaceId}/runs`).set(auth).send({ modelId: 1, suiteId: 1, estimatedTokens: 10, status: 'completed' }),
      request(app).get(`${API}/workspaces/${workspaceId}/runs?status=invalid`).set(auth),
      request(app).get(`${API}/runs/not-an-id`).set(auth),
      request(app).post(`${API}/runs/${runId}/traces`).set(auth).send({ step: 0, prompt: 'hi', tokensUsed: 10, status: 'completed' }),
      request(app).post(`${API}/runs/${runId}/traces`).set(auth).send({ step: 1, prompt: '   ', tokensUsed: 10, status: 'completed' }),
      request(app).post(`${API}/runs/${runId}/traces`).set(auth).send({
        step: 1,
        prompt: 'hi',
        tokensUsed: 10,
        status: 'completed',
        toolCalls: [{ name: '', args: {}, status: 'ok', latencyMs: 5 }],
      }),
      request(app).post(`${API}/runs/${runId}/traces`).set(auth).send({ step: 1, prompt: 'hi', tokensUsed: 10, status: 'completed', runId: 999 }),
      request(app).post(`${API}/runs/${runId}/finalize`).set(auth).send({ finalScore: 1.2, actualTokensUsed: 10, avgLatencyMs: 10 }),
      request(app).post(`${API}/runs/${runId}/finalize`).set(auth).send({ finalScore: -0.1, actualTokensUsed: 10, avgLatencyMs: 10 }),
      request(app).post(`${API}/runs/${runId}/finalize`).set(auth).send({ finalScore: 0.5, actualTokensUsed: -1, avgLatencyMs: 10 }),
      request(app).post(`${API}/runs/${runId}/finalize`).set(auth).send({ finalScore: 0.5, actualTokensUsed: 10, avgLatencyMs: 10, remainingBudget: 999999 }),
      request(app).get(`${API}/leaderboards`).set(auth),
      request(app).get(`${API}/leaderboards?suiteId=abc`).set(auth),
      request(app).get(`${API}/leaderboards?suiteId=0`).set(auth),
      request(app).get(`${API}/analytics/tool-failures`).set(auth),
      request(app).get(`${API}/analytics/tool-failures?runId=-3`).set(auth),
    ];

    for (const req of invalidRequests) {
      const res = await req;
      expect(res.status).toBe(400);
      expectErrorShape(res.body, 'VALIDATION_ERROR');
    }
  });
});
