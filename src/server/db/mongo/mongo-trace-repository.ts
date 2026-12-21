import {
  assertNonEmptyString,
  assertNonNegativeInt,
  assertPositiveInt,
  MongoRepositoryError,
} from './errors.js';
import {
  buildToolFailureAndLatencyPipeline,
  buildTraceDiagnosticsLookupPipeline,
  RAW_LOG_INDEX_SPECS,
  TRACE_INDEX_SPECS,
} from './pipelines.js';
import {
  fromMongoRawLogDocument,
  fromMongoTraceDocument,
  normalizeMongoId,
  RAW_LOG_LEVELS,
  RAW_LOG_STREAMS,
  toMongoToolCall,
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

export interface MongoCursorLike<TDoc> {
  sort(spec: Record<string, 1 | -1>): MongoCursorLike<TDoc>;
  toArray(): Promise<TDoc[]>;
}

export interface MongoInsertOneResultLike {
  insertedId: string | { toHexString(): string } | { toString(): string };
}

export interface MongoInsertManyResultLike {
  insertedCount: number;
}

export interface MongoCollectionLike<TDoc> {
  insertOne(doc: TDoc): Promise<MongoInsertOneResultLike>;
  insertMany(
    docs: TDoc[],
    options?: { ordered?: boolean },
  ): Promise<MongoInsertManyResultLike>;
  find(filter: Record<string, unknown>): MongoCursorLike<TDoc>;
  countDocuments(filter: Record<string, unknown>): Promise<number>;
  aggregate<TResult = Record<string, unknown>>(
    pipeline: Record<string, unknown>[],
  ): { toArray(): Promise<TResult[]> };
  createIndex(
    indexSpec: Record<string, 1 | -1>,
    options?: {
      name?: string;
      partialFilterExpression?: Record<string, unknown>;
      expireAfterSeconds?: number;
    },
  ): Promise<string>;
}

export interface MongoDatabaseLike {
  collection<TDoc>(name: string): MongoCollectionLike<TDoc>;
  command(cmd: Record<string, unknown>): Promise<Record<string, unknown>>;
}

interface RawFacetAnalyticsDoc {
  tools?: ToolFailureMetric[];
  latencyBuckets?: LatencyBucket[];
}

interface RawDiagnosticDoc extends MongoTraceDocument {
  raw_logs?: MongoRawLogDocument[];
}

export interface MongoTraceRepositoryOptions {
  tracesCollectionName?: string;
  rawLogsCollectionName?: string;
  bulkBatchSize?: number;
}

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

export class MongoTraceRepository implements TraceRepository {
  private readonly db: MongoDatabaseLike;
  private readonly tracesCollectionName: string;
  private readonly rawLogsCollectionName: string;
  private readonly bulkBatchSize: number;

  constructor(
    db: MongoDatabaseLike,
    options: MongoTraceRepositoryOptions = {},
  ) {
    this.db = db;
    this.tracesCollectionName = options.tracesCollectionName ?? 'traces';
    this.rawLogsCollectionName = options.rawLogsCollectionName ?? 'raw_logs';
    this.bulkBatchSize = options.bulkBatchSize ?? 1000;
  }

  private get tracesCollection(): MongoCollectionLike<MongoTraceDocument> {
    return this.db.collection<MongoTraceDocument>(this.tracesCollectionName);
  }

  private get rawLogsCollection(): MongoCollectionLike<MongoRawLogDocument> {
    return this.db.collection<MongoRawLogDocument>(this.rawLogsCollectionName);
  }

  public async appendTrace(input: AppendTraceInput): Promise<Trace> {
    validateTraceInput(input);

    const createdAt = input.createdAt ? new Date(input.createdAt) : new Date();
    const doc: MongoTraceDocument = {
      run_id: input.runId,
      workspace_id: input.workspaceId,
      model_name: input.modelName,
      step: input.step,
      status: input.status,
      prompt: input.prompt,
      tokens_used: input.tokensUsed,
      tool_calls: input.toolCalls.map(toMongoToolCall),
      created_at: createdAt,
    };

    if (input.response !== undefined) {
      doc.response = input.response;
    }
    if (input.latencyMs !== undefined) {
      doc.latency_ms = input.latencyMs;
    }
    if (input.metadata !== undefined) {
      doc.metadata = input.metadata;
    }

    const result = await this.tracesCollection.insertOne(doc);
    const insertedId = normalizeMongoId(result.insertedId);
    return fromMongoTraceDocument({
      ...doc,
      _id: insertedId,
    });
  }

  public async listTracesByRunId(runId: number): Promise<Trace[]> {
    assertPositiveInt(runId, 'runId');
    const docs = await this.tracesCollection
      .find({ run_id: runId })
      .sort({ step: 1, created_at: 1 })
      .toArray();
    return docs.map(fromMongoTraceDocument);
  }

  public async countTracesByRunId(runId: number): Promise<number> {
    assertPositiveInt(runId, 'runId');
    return this.tracesCollection.countDocuments({ run_id: runId });
  }

  public async appendRawLog(input: AppendRawLogInput): Promise<RawLog> {
    validateRawLogInput(input);

    const createdAt = input.createdAt ? new Date(input.createdAt) : new Date();
    const doc: MongoRawLogDocument = {
      run_id: input.runId,
      level: input.level,
      stream: input.stream,
      message: input.message,
      created_at: createdAt,
    };

    const result = await this.rawLogsCollection.insertOne(doc);
    const insertedId = normalizeMongoId(result.insertedId);
    return fromMongoRawLogDocument({
      ...doc,
      _id: insertedId,
    });
  }

  public async listRawLogsByRunId(runId: number): Promise<RawLog[]> {
    assertPositiveInt(runId, 'runId');
    const docs = await this.rawLogsCollection
      .find({ run_id: runId })
      .sort({ created_at: 1 })
      .toArray();
    return docs.map(fromMongoRawLogDocument);
  }

  public async getToolFailureAnalytics(
    runId: number,
  ): Promise<ToolFailureMetric[]> {
    assertPositiveInt(runId, 'runId');
    const analytics = await this.getToolFailureAndLatencyAnalytics(runId);
    return analytics.tools;
  }

  public async getToolFailureAndLatencyAnalytics(
    runId?: number,
  ): Promise<ToolFailureLatencyAnalytics> {
    if (runId !== undefined) {
      assertPositiveInt(runId, 'runId');
    }

    const pipeline = buildToolFailureAndLatencyPipeline(runId);
    const rows = await this.tracesCollection
      .aggregate<RawFacetAnalyticsDoc>(pipeline)
      .toArray();
    const first = rows[0];

    return {
      runId: runId ?? null,
      tools: first?.tools ?? [],
      latencyBuckets: first?.latencyBuckets ?? [],
    };
  }

  public async getTraceDiagnosticsWithRawLogs(
    runId: number,
  ): Promise<TraceDiagnosticEntry[]> {
    assertPositiveInt(runId, 'runId');
    const pipeline = buildTraceDiagnosticsLookupPipeline(runId);
    const docs = await this.tracesCollection
      .aggregate<RawDiagnosticDoc>(pipeline)
      .toArray();

    return docs.map((doc) => ({
      ...fromMongoTraceDocument(doc),
      rawLogs: (doc.raw_logs ?? []).map(fromMongoRawLogDocument),
    }));
  }

  public async bulkSeed(
    traces: MongoTraceDocument[],
    rawLogs: MongoRawLogDocument[] = [],
  ): Promise<BulkSeedResult> {
    let tracesInserted = 0;
    for (let i = 0; i < traces.length; i += this.bulkBatchSize) {
      const batch = traces.slice(i, i + this.bulkBatchSize);
      const res = await this.tracesCollection.insertMany(batch, {
        ordered: false,
      });
      tracesInserted += res.insertedCount;
    }

    let rawLogsInserted = 0;
    for (let i = 0; i < rawLogs.length; i += this.bulkBatchSize) {
      const batch = rawLogs.slice(i, i + this.bulkBatchSize);
      const res = await this.rawLogsCollection.insertMany(batch, {
        ordered: false,
      });
      rawLogsInserted += res.insertedCount;
    }

    return { tracesInserted, rawLogsInserted };
  }

  public async ensureIndexes(): Promise<void> {
    for (const spec of TRACE_INDEX_SPECS) {
      await this.tracesCollection.createIndex(spec.key, spec.options);
    }
    for (const spec of RAW_LOG_INDEX_SPECS) {
      await this.rawLogsCollection.createIndex(spec.key, spec.options);
    }
  }

  public async ping(): Promise<boolean> {
    try {
      const result = await this.db.command({ ping: 1 });
      return result['ok'] === 1;
    } catch {
      return false;
    }
  }
}

interface DynamicMongoClient {
  connect(): Promise<DynamicMongoClient>;
  db(name?: string): MongoDatabaseLike;
  close(): Promise<void>;
}

interface DynamicMongoModule {
  MongoClient: new (uri: string) => DynamicMongoClient;
}

export async function createMongoTraceRepositoryFromUri(
  uri: string,
  dbName?: string,
  options?: MongoTraceRepositoryOptions,
): Promise<{ repository: MongoTraceRepository; close: () => Promise<void> }> {
  assertNonEmptyString(uri, 'MONGODB_URI');

  let mongoModule: DynamicMongoModule;
  try {
    const moduleName = 'mongodb';
    mongoModule = (await import(moduleName)) as DynamicMongoModule;
  } catch {
    throw new MongoRepositoryError(
      'DRIVER_UNAVAILABLE',
      'MongoDB Node.js driver ("mongodb") is not installed.',
      500,
    );
  }

  const client = new mongoModule.MongoClient(uri);
  await client.connect();
  const db = client.db(dbName);
  const repository = new MongoTraceRepository(db, options);

  return {
    repository,
    close: () => client.close(),
  };
}
