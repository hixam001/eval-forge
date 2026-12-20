import {
  assertNonEmptyString,
  assertNonNegativeInt,
  assertPositiveInt,
  MongoRepositoryError,
} from './errors.js';
import {
  LATENCY_BUCKET_BOUNDARIES,
  LATENCY_BUCKET_DEFAULT_LABEL,
  RAW_LOG_INDEX_SPECS,
  TRACE_INDEX_SPECS,
  TTL_RAW_LOGS_EXPIRE_AFTER_SECONDS,
  type MongoIndexSpec,
} from './pipelines.js';
import {
  fromMongoRawLogDocument,
  fromMongoTraceDocument,
  RAW_LOG_LEVELS,
  RAW_LOG_STREAMS,
  TOOL_CALL_STATUSES,
  TRACE_STATUSES,
  type AppendRawLogInput,
  type AppendTraceInput,
  type BulkSeedResult,
  type LatencyBucket,
  type MongoRawLogDocument,
  type MongoTraceDocument,
  type RawLog,
  type ToolFailureLatencyAnalytics,
  type ToolFailureMetric,
  type Trace,
  type TraceDiagnosticEntry,
  type TraceRepository,
} from './types.js';

function validateTraceInput(input: AppendTraceInput): void {
  assertPositiveInt(input.runId, 'runId');
  assertPositiveInt(input.workspaceId, 'workspaceId');
  assertNonEmptyString(input.modelName, 'modelName');
  assertPositiveInt(input.step, 'step');
  assertNonNegativeInt(input.tokensUsed, 'tokensUsed');
  if (!TRACE_STATUSES.includes(input.status)) {
    throw new MongoRepositoryError(
      'INVALID_INPUT',
      `Invalid trace status: ${String(input.status)}`,
      400,
    );
  }
  if (input.latencyMs !== undefined) {
    assertNonNegativeInt(input.latencyMs, 'latencyMs');
  }
  for (const call of input.toolCalls) {
    assertNonEmptyString(call.name, 'toolCall.name');
    assertNonNegativeInt(call.latencyMs, 'toolCall.latencyMs');
    if (!TOOL_CALL_STATUSES.includes(call.status)) {
      throw new MongoRepositoryError(
        'INVALID_INPUT',
        `Invalid tool call status: ${String(call.status)}`,
        400,
      );
    }
  }
}

function validateRawLogInput(input: AppendRawLogInput): void {
  assertPositiveInt(input.runId, 'runId');
  assertNonEmptyString(input.message, 'message');
  if (!RAW_LOG_LEVELS.includes(input.level)) {
    throw new MongoRepositoryError(
      'INVALID_INPUT',
      `Invalid raw log level: ${String(input.level)}`,
      400,
    );
  }
  if (!RAW_LOG_STREAMS.includes(input.stream)) {
    throw new MongoRepositoryError(
      'INVALID_INPUT',
      `Invalid raw log stream: ${String(input.stream)}`,
      400,
    );
  }
}

function resolveLatencyBucket(latencyMs: number): number | string {
  for (let i = 0; i < LATENCY_BUCKET_BOUNDARIES.length - 1; i += 1) {
    const lower = LATENCY_BUCKET_BOUNDARIES[i];
    const upper = LATENCY_BUCKET_BOUNDARIES[i + 1];
    if (lower !== undefined && upper !== undefined && latencyMs >= lower && latencyMs < upper) {
      return lower;
    }
  }
  return LATENCY_BUCKET_DEFAULT_LABEL;
}

function toTimestampMs(value: Date | string): number {
  return value instanceof Date ? value.getTime() : new Date(value).getTime();
}

export class InMemoryTraceRepository implements TraceRepository {
  private readonly traces: MongoTraceDocument[] = [];
  private readonly rawLogs: MongoRawLogDocument[] = [];
  private readonly indexes: MongoIndexSpec[] = [];
  private nextIdCounter = 1;

  private generateObjectIdHex(): string {
    const hex = this.nextIdCounter.toString(16).padStart(24, '0');
    this.nextIdCounter += 1;
    return hex;
  }

  public async appendTrace(input: AppendTraceInput): Promise<Trace> {
    validateTraceInput(input);

    const createdAt = input.createdAt
      ? new Date(input.createdAt)
      : new Date(Date.UTC(2026, 11, 20, 12, 0, 0) + this.nextIdCounter * 1000);

    const doc: MongoTraceDocument = {
      _id: this.generateObjectIdHex(),
      run_id: input.runId,
      workspace_id: input.workspaceId,
      model_name: input.modelName,
      step: input.step,
      status: input.status,
      prompt: input.prompt,
      tokens_used: input.tokensUsed,
      tool_calls: input.toolCalls.map((call) => {
        const mapped: MongoTraceDocument['tool_calls'][number] = {
          name: call.name,
          args: { ...call.args },
          status: call.status,
          latency_ms: call.latencyMs,
        };
        if (call.outputPreview !== undefined) {
          mapped.output_preview = call.outputPreview;
        }
        return mapped;
      }),
      created_at: createdAt,
    };

    if (input.response !== undefined) {
      doc.response = input.response;
    }
    if (input.latencyMs !== undefined) {
      doc.latency_ms = input.latencyMs;
    }
    if (input.metadata !== undefined) {
      doc.metadata = { ...input.metadata };
    }

    this.traces.push(doc);
    return fromMongoTraceDocument(doc);
  }

  public async listTracesByRunId(runId: number): Promise<Trace[]> {
    assertPositiveInt(runId, 'runId');
    return this.traces
      .filter((doc) => doc.run_id === runId)
      .sort((a, b) => {
        if (a.step !== b.step) {
          return a.step - b.step;
        }
        return toTimestampMs(a.created_at) - toTimestampMs(b.created_at);
      })
      .map(fromMongoTraceDocument);
  }

  public async countTracesByRunId(runId: number): Promise<number> {
    assertPositiveInt(runId, 'runId');
    let count = 0;
    for (const doc of this.traces) {
      if (doc.run_id === runId) {
        count += 1;
      }
    }
    return count;
  }

  public async appendRawLog(input: AppendRawLogInput): Promise<RawLog> {
    validateRawLogInput(input);

    const createdAt = input.createdAt
      ? new Date(input.createdAt)
      : new Date(Date.UTC(2026, 11, 20, 12, 0, 0) + this.nextIdCounter * 1000);

    const doc: MongoRawLogDocument = {
      _id: this.generateObjectIdHex(),
      run_id: input.runId,
      level: input.level,
      stream: input.stream,
      message: input.message,
      created_at: createdAt,
    };

    this.rawLogs.push(doc);
    return fromMongoRawLogDocument(doc);
  }

  public async listRawLogsByRunId(runId: number): Promise<RawLog[]> {
    assertPositiveInt(runId, 'runId');
    return this.rawLogs
      .filter((doc) => doc.run_id === runId)
      .sort((a, b) => toTimestampMs(a.created_at) - toTimestampMs(b.created_at))
      .map(fromMongoRawLogDocument);
  }

  public async getToolFailureAnalytics(
    runId: number,
  ): Promise<ToolFailureMetric[]> {
    assertPositiveInt(runId, 'runId');
    const result = await this.getToolFailureAndLatencyAnalytics(runId);
    return result.tools;
  }

  public async getToolFailureAndLatencyAnalytics(
    runId?: number,
  ): Promise<ToolFailureLatencyAnalytics> {
    if (runId !== undefined) {
      assertPositiveInt(runId, 'runId');
    }

    const statsByTool = new Map<
      string,
      { calls: number; failures: number; totalLatencyMs: number }
    >();
    const bucketCounts = new Map<number | string, number>();

    for (const doc of this.traces) {
      if (runId !== undefined && doc.run_id !== runId) {
        continue;
      }
      for (const call of doc.tool_calls) {
        const existing = statsByTool.get(call.name) ?? {
          calls: 0,
          failures: 0,
          totalLatencyMs: 0,
        };
        existing.calls += 1;
        if (call.status !== 'ok') {
          existing.failures += 1;
        }
        existing.totalLatencyMs += call.latency_ms;
        statsByTool.set(call.name, existing);

        const bucket = resolveLatencyBucket(call.latency_ms);
        bucketCounts.set(bucket, (bucketCounts.get(bucket) ?? 0) + 1);
      }
    }

    const tools: ToolFailureMetric[] = Array.from(statsByTool.entries())
      .map(([name, agg]) => ({
        name,
        calls: agg.calls,
        failures: agg.failures,
        avgLatencyMs: Math.round((agg.totalLatencyMs / agg.calls) * 100) / 100,
      }))
      .sort((a, b) => {
        if (b.failures !== a.failures) {
          return b.failures - a.failures;
        }
        if (b.calls !== a.calls) {
          return b.calls - a.calls;
        }
        return a.name.localeCompare(b.name);
      });

    const latencyBuckets: LatencyBucket[] = [];
    for (let i = 0; i < LATENCY_BUCKET_BOUNDARIES.length - 1; i += 1) {
      const boundary = LATENCY_BUCKET_BOUNDARIES[i];
      if (boundary !== undefined) {
        const count = bucketCounts.get(boundary);
        if (count !== undefined && count > 0) {
          latencyBuckets.push({ bucket: boundary, count });
        }
      }
    }
    const overflowCount = bucketCounts.get(LATENCY_BUCKET_DEFAULT_LABEL);
    if (overflowCount !== undefined && overflowCount > 0) {
      latencyBuckets.push({
        bucket: LATENCY_BUCKET_DEFAULT_LABEL,
        count: overflowCount,
      });
    }

    return {
      runId: runId ?? null,
      tools,
      latencyBuckets,
    };
  }

  public async getTraceDiagnosticsWithRawLogs(
    runId: number,
  ): Promise<TraceDiagnosticEntry[]> {
    assertPositiveInt(runId, 'runId');
    const [traces, rawLogs] = await Promise.all([
      this.listTracesByRunId(runId),
      this.listRawLogsByRunId(runId),
    ]);

    return traces.map((trace) => ({
      ...trace,
      rawLogs: rawLogs.map((log) => ({ ...log })),
    }));
  }

  public async bulkSeed(
    traces: MongoTraceDocument[],
    rawLogs: MongoRawLogDocument[] = [],
  ): Promise<BulkSeedResult> {
    for (const doc of traces) {
      const copy: MongoTraceDocument = {
        ...doc,
        _id: doc._id ?? this.generateObjectIdHex(),
        created_at:
          doc.created_at instanceof Date
            ? new Date(doc.created_at.getTime())
            : new Date(doc.created_at),
      };
      this.traces.push(copy);
    }

    for (const log of rawLogs) {
      const copy: MongoRawLogDocument = {
        ...log,
        _id: log._id ?? this.generateObjectIdHex(),
        created_at:
          log.created_at instanceof Date
            ? new Date(log.created_at.getTime())
            : new Date(log.created_at),
      };
      this.rawLogs.push(copy);
    }

    return {
      tracesInserted: traces.length,
      rawLogsInserted: rawLogs.length,
    };
  }

  public async ensureIndexes(): Promise<void> {
    this.indexes.length = 0;
    this.indexes.push(...TRACE_INDEX_SPECS, ...RAW_LOG_INDEX_SPECS);
  }

  public getEnsuredIndexes(): readonly MongoIndexSpec[] {
    return this.indexes;
  }

  public getTotalTraceCount(): number {
    return this.traces.length;
  }

  public getTotalRawLogCount(): number {
    return this.rawLogs.length;
  }

  /**
   * Simulates MongoDB's 30-day TTL monitor on raw_logs for deterministic tests.
   */
  public purgeExpiredRawLogs(referenceDate: Date = new Date()): number {
    const cutoffMs =
      referenceDate.getTime() - TTL_RAW_LOGS_EXPIRE_AFTER_SECONDS * 1000;
    let removed = 0;
    for (let i = this.rawLogs.length - 1; i >= 0; i -= 1) {
      const doc = this.rawLogs[i];
      if (doc !== undefined && toTimestampMs(doc.created_at) <= cutoffMs) {
        this.rawLogs.splice(i, 1);
        removed += 1;
      }
    }
    return removed;
  }

  public async ping(): Promise<boolean> {
    return true;
  }
}
