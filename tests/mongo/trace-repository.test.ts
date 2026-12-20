import { describe, expect, it } from 'vitest';
import {
  InMemoryTraceRepository,
  MongoRepositoryError,
  MongoTraceRepository,
  TTL_RAW_LOGS_EXPIRE_AFTER_SECONDS,
  type MongoCollectionLike,
  type MongoCursorLike,
  type MongoDatabaseLike,
  type MongoRawLogDocument,
  type MongoTraceDocument,
} from '../../src/server/db/mongo/index.js';

describe('InMemoryTraceRepository (T4, T6, raw_logs TTL, diagnostics)', () => {
  it('T4: inserts nested traces with tool_calls and retrieves them ordered by run_id and step', async () => {
    const repo = new InMemoryTraceRepository();

    // Insert steps out of order across two runs
    const step3 = await repo.appendTrace({
      runId: 101,
      workspaceId: 1,
      modelName: 'qwen2.5-7b-q4',
      step: 3,
      status: 'completed',
      prompt: 'Finalize summary',
      response: 'Done.',
      tokensUsed: 410,
      latencyMs: 210,
      toolCalls: [
        {
          name: 'write_patch',
          args: { file: 'src/app.ts', hunks: 1 },
          outputPreview: 'patched 1 hunk',
          status: 'ok',
          latencyMs: 90,
        },
      ],
      metadata: { temperature: 0.2, context_len: 8192 },
    });

    await repo.appendTrace({
      runId: 202,
      workspaceId: 2,
      modelName: 'llama3.1-8b-q4',
      step: 1,
      status: 'completed',
      prompt: 'Other run prompt',
      tokensUsed: 300,
      toolCalls: [],
    });

    await repo.appendTrace({
      runId: 101,
      workspaceId: 1,
      modelName: 'qwen2.5-7b-q4',
      step: 1,
      status: 'completed',
      prompt: 'Inspect error log',
      response: 'Found stack trace in app.log',
      tokensUsed: 850,
      latencyMs: 420,
      toolCalls: [
        {
          name: 'read_file',
          args: { path: 'app.log' },
          outputPreview: 'ERROR: connection reset',
          status: 'ok',
          latencyMs: 140,
        },
      ],
      metadata: { temperature: 0.1, agent_role: 'planner' },
    });

    await repo.appendTrace({
      runId: 101,
      workspaceId: 1,
      modelName: 'qwen2.5-7b-q4',
      step: 2,
      status: 'failed',
      prompt: 'Run unit tests',
      tokensUsed: 620,
      latencyMs: 910,
      toolCalls: [
        {
          name: 'run_tests',
          args: { suite: 'unit' },
          outputPreview: '1 test failed',
          status: 'error',
          latencyMs: 780,
        },
      ],
      metadata: { retry_count: 1, error_code: 'ASSERTION_FAILED' },
    });

    expect(step3.traceId).toBeDefined();
    expect(await repo.countTracesByRunId(101)).toBe(3);
    expect(await repo.countTracesByRunId(202)).toBe(1);

    const ordered = await repo.listTracesByRunId(101);
    expect(ordered.map((trace) => trace.step)).toEqual([1, 2, 3]);
    expect(ordered[0]?.toolCalls[0]).toEqual({
      name: 'read_file',
      args: { path: 'app.log' },
      outputPreview: 'ERROR: connection reset',
      status: 'ok',
      latencyMs: 140,
    });
    expect(ordered[1]?.status).toBe('failed');
    expect(ordered[1]?.metadata).toEqual({
      retry_count: 1,
      error_code: 'ASSERTION_FAILED',
    });
  });

  it('T6: computes accurate per-tool call count, failure count, avgLatencyMs, and latency bucket distribution', async () => {
    const repo = new InMemoryTraceRepository();

    await repo.appendTrace({
      runId: 301,
      workspaceId: 1,
      modelName: 'qwen2.5-7b-q4',
      step: 1,
      status: 'completed',
      prompt: 'Step 1',
      tokensUsed: 500,
      toolCalls: [
        { name: 'read_file', args: { path: 'a.ts' }, status: 'ok', latencyMs: 50 },
        { name: 'read_file', args: { path: 'b.ts' }, status: 'error', latencyMs: 150 },
        { name: 'run_tests', args: { suite: 'unit' }, status: 'timeout', latencyMs: 2600 },
      ],
    });

    await repo.appendTrace({
      runId: 301,
      workspaceId: 1,
      modelName: 'qwen2.5-7b-q4',
      step: 2,
      status: 'failed',
      prompt: 'Step 2',
      tokensUsed: 700,
      toolCalls: [
        { name: 'run_tests', args: { suite: 'unit' }, status: 'error', latencyMs: 600 },
        { name: 'run_tests', args: { suite: 'unit' }, status: 'ok', latencyMs: 400 },
        { name: 'query_sql', args: { sql: 'SELECT 1' }, status: 'ok', latencyMs: 1200 },
      ],
    });

    // Unrelated run that must not pollute run 301 analytics
    await repo.appendTrace({
      runId: 999,
      workspaceId: 1,
      modelName: 'qwen2.5-7b-q4',
      step: 1,
      status: 'failed',
      prompt: 'Other run',
      tokensUsed: 100,
      toolCalls: [
        { name: 'read_file', args: { path: 'x.ts' }, status: 'error', latencyMs: 9999 },
      ],
    });

    const toolsOnly = await repo.getToolFailureAnalytics(301);
    expect(toolsOnly).toEqual([
      { name: 'run_tests', calls: 3, failures: 2, avgLatencyMs: 1200 },
      { name: 'read_file', calls: 2, failures: 1, avgLatencyMs: 100 },
      { name: 'query_sql', calls: 1, failures: 0, avgLatencyMs: 1200 },
    ]);

    const full = await repo.getToolFailureAndLatencyAnalytics(301);
    expect(full.runId).toBe(301);
    expect(full.tools).toEqual(toolsOnly);
    // Latencies: 50 -> [0,100), 150 -> [100,250), 400 -> [250,500), 600 -> [500,1000), 1200 -> [1000,2500), 2600 -> '2500+'
    expect(full.latencyBuckets).toEqual([
      { bucket: 0, count: 1 },
      { bucket: 100, count: 1 },
      { bucket: 250, count: 1 },
      { bucket: 500, count: 1 },
      { bucket: 1000, count: 1 },
      { bucket: '2500+', count: 1 },
    ]);
  });

  it('writes raw_logs, joins traces with raw_logs for diagnostics, and enforces 30-day TTL purge', async () => {
    const repo = new InMemoryTraceRepository();

    await repo.appendTrace({
      runId: 401,
      workspaceId: 1,
      modelName: 'mistral-7b-instruct-fp16',
      step: 1,
      status: 'failed',
      prompt: 'Run failing step',
      tokensUsed: 320,
      toolCalls: [],
    });

    const oldTimestamp = new Date(
      Date.UTC(2026, 11, 20, 0, 0, 0) -
        (TTL_RAW_LOGS_EXPIRE_AFTER_SECONDS + 60) * 1000,
    ).toISOString();
    const recentTimestamp = new Date(
      Date.UTC(2026, 11, 19, 12, 0, 0),
    ).toISOString();

    await repo.appendRawLog({
      runId: 401,
      level: 'ERROR',
      stream: 'stderr',
      message: 'Expired debug log',
      createdAt: oldTimestamp,
    });
    await repo.appendRawLog({
      runId: 401,
      level: 'DEBUG',
      stream: 'stderr',
      message: 'Recent trace stderr line',
      createdAt: recentTimestamp,
    });

    const diagnostics = await repo.getTraceDiagnosticsWithRawLogs(401);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.rawLogs).toHaveLength(2);

    const removed = repo.purgeExpiredRawLogs(
      new Date(Date.UTC(2026, 11, 20, 0, 0, 0)),
    );
    expect(removed).toBe(1);

    const remainingLogs = await repo.listRawLogsByRunId(401);
    expect(remainingLogs).toHaveLength(1);
    expect(remainingLogs[0]?.message).toBe('Recent trace stderr line');
  });

  it('rejects invalid trace and raw_log inputs with MongoRepositoryError', async () => {
    const repo = new InMemoryTraceRepository();

    await expect(
      repo.appendTrace({
        runId: 0,
        workspaceId: 1,
        modelName: 'qwen2.5-7b-q4',
        step: 1,
        status: 'completed',
        prompt: 'Bad runId',
        tokensUsed: 100,
        toolCalls: [],
      }),
    ).rejects.toBeInstanceOf(MongoRepositoryError);

    await expect(
      repo.appendRawLog({
        runId: 101,
        level: 'DEBUG',
        stream: 'stderr',
        message: '   ',
      }),
    ).rejects.toBeInstanceOf(MongoRepositoryError);
  });
});

describe('MongoTraceRepository (MongoDB driver adapter)', () => {
  function createMockDb() {
    const createdIndexes: Array<{
      collection: string;
      key: Record<string, 1 | -1>;
      options?: Record<string, unknown>;
    }> = [];
    const aggregatePipelines: Array<{
      collection: string;
      pipeline: Record<string, unknown>[];
    }> = [];
    const sortSpecs: Array<Record<string, 1 | -1>> = [];
    const storedTraces: MongoTraceDocument[] = [];
    const storedLogs: MongoRawLogDocument[] = [];

    const makeCollection = <TDoc extends { _id?: unknown }>(
      name: 'traces' | 'raw_logs',
      store: TDoc[],
    ): MongoCollectionLike<TDoc> => ({
      async insertOne(doc) {
        const id = `${name}-${store.length + 1}`;
        store.push({ ...doc, _id: id });
        return { insertedId: id };
      },
      async insertMany(docs) {
        for (const doc of docs) {
          store.push({ ...doc });
        }
        return { insertedCount: docs.length };
      },
      find(filter) {
        const filtered = store.filter((doc) => {
          const record = doc as Record<string, unknown>;
          return Object.entries(filter).every(
            ([key, val]) => record[key] === val,
          );
        });
        const cursor: MongoCursorLike<TDoc> = {
          sort(spec) {
            sortSpecs.push(spec);
            return cursor;
          },
          async toArray() {
            return filtered;
          },
        };
        return cursor;
      },
      async countDocuments(filter) {
        return store.filter((doc) => {
          const record = doc as Record<string, unknown>;
          return Object.entries(filter).every(
            ([key, val]) => record[key] === val,
          );
        }).length;
      },
      aggregate<TResult>(pipeline: Record<string, unknown>[]) {
        aggregatePipelines.push({ collection: name, pipeline });
        return {
          async toArray(): Promise<TResult[]> {
            if (pipeline.some((stage) => '$facet' in stage)) {
              return [
                {
                  tools: [
                    {
                      name: 'read_file',
                      calls: 4,
                      failures: 1,
                      avgLatencyMs: 125,
                    },
                  ],
                  latencyBuckets: [{ bucket: 100, count: 4 }],
                },
              ] as TResult[];
            }
            return storedTraces.map((trace) => ({
              ...trace,
              raw_logs: storedLogs.filter((l) => l.run_id === trace.run_id),
            })) as TResult[];
          },
        };
      },
      async createIndex(indexSpec, options) {
        createdIndexes.push({ collection: name, key: indexSpec, options });
        return options?.name ?? 'idx';
      },
    });

    const db: MongoDatabaseLike = {
      collection<TDoc>(name: string) {
        if (name === 'traces') {
          return makeCollection('traces', storedTraces) as unknown as MongoCollectionLike<TDoc>;
        }
        return makeCollection('raw_logs', storedLogs) as unknown as MongoCollectionLike<TDoc>;
      },
      async command() {
        return { ok: 1 };
      },
    };

    return {
      db,
      createdIndexes,
      aggregatePipelines,
      sortSpecs,
      storedTraces,
      storedLogs,
    };
  }

  it('creates all required compound, partial, multikey, and TTL indexes via ensureIndexes()', async () => {
    const mock = createMockDb();
    const repo = new MongoTraceRepository(mock.db);

    await repo.ensureIndexes();

    expect(mock.createdIndexes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          collection: 'traces',
          key: { run_id: 1, step: 1 },
        }),
        expect.objectContaining({
          collection: 'traces',
          key: { status: 1, created_at: -1 },
          options: expect.objectContaining({
            partialFilterExpression: { status: 'failed' },
          }),
        }),
        expect.objectContaining({
          collection: 'traces',
          key: { 'tool_calls.name': 1 },
        }),
        expect.objectContaining({
          collection: 'raw_logs',
          key: { created_at: 1 },
          options: expect.objectContaining({
            expireAfterSeconds: 2_592_000,
          }),
        }),
      ]),
    );
  });

  it('delegates trace append, ordered query, raw_logs, aggregations, diagnostics, bulkSeed, and ping', async () => {
    const mock = createMockDb();
    const repo = new MongoTraceRepository(mock.db, { bulkBatchSize: 2 });

    const appended = await repo.appendTrace({
      runId: 501,
      workspaceId: 1,
      modelName: 'qwen2.5-7b-q4',
      step: 1,
      status: 'completed',
      prompt: 'Check DB',
      tokensUsed: 200,
      toolCalls: [
        { name: 'read_file', args: { path: 'a.log' }, status: 'ok', latencyMs: 120 },
      ],
    });
    expect(appended.traceId).toBe('traces-1');

    const traces = await repo.listTracesByRunId(501);
    expect(traces).toHaveLength(1);
    expect(mock.sortSpecs[0]).toEqual({ step: 1, created_at: 1 });

    const log = await repo.appendRawLog({
      runId: 501,
      level: 'INFO',
      stream: 'stdout',
      message: 'Worker started',
    });
    expect(log.logId).toBe('raw_logs-1');

    const analytics = await repo.getToolFailureAndLatencyAnalytics(501);
    expect(analytics.tools).toEqual([
      { name: 'read_file', calls: 4, failures: 1, avgLatencyMs: 125 },
    ]);
    expect(analytics.latencyBuckets).toEqual([{ bucket: 100, count: 4 }]);
    expect(
      mock.aggregatePipelines[0]?.pipeline.map((stage) => Object.keys(stage)[0]),
    ).toEqual(['$match', '$unwind', '$group', '$facet']);

    const diagnostics = await repo.getTraceDiagnosticsWithRawLogs(501);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.rawLogs).toHaveLength(1);
    expect(
      mock.aggregatePipelines[1]?.pipeline.some((stage) => '$lookup' in stage),
    ).toBe(true);

    const seedRes = await repo.bulkSeed(
      [
        {
          run_id: 502,
          workspace_id: 1,
          model_name: 'qwen2.5-7b-q4',
          step: 1,
          status: 'completed',
          prompt: 'Seed 1',
          tokens_used: 100,
          tool_calls: [],
          created_at: new Date(),
        },
        {
          run_id: 502,
          workspace_id: 1,
          model_name: 'qwen2.5-7b-q4',
          step: 2,
          status: 'failed',
          prompt: 'Seed 2',
          tokens_used: 150,
          tool_calls: [],
          created_at: new Date(),
        },
        {
          run_id: 502,
          workspace_id: 1,
          model_name: 'qwen2.5-7b-q4',
          step: 3,
          status: 'completed',
          prompt: 'Seed 3',
          tokens_used: 180,
          tool_calls: [],
          created_at: new Date(),
        },
      ],
      [
        {
          run_id: 502,
          level: 'WARN',
          stream: 'stderr',
          message: 'Seed log',
          created_at: new Date(),
        },
      ],
    );
    expect(seedRes).toEqual({ tracesInserted: 3, rawLogsInserted: 1 });
    expect(await repo.ping()).toBe(true);
  });
});
