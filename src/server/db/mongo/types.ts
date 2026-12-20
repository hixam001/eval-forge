// --- Tool Calls ---

export const TOOL_CALL_STATUSES = ['ok', 'error', 'timeout'] as const;
export type ToolCallStatus = (typeof TOOL_CALL_STATUSES)[number];

export interface ToolCall {
  name: string;
  args: Record<string, unknown>;
  outputPreview?: string;
  status: ToolCallStatus;
  latencyMs: number;
}

export interface MongoToolCall {
  name: string;
  args: Record<string, unknown>;
  output_preview?: string;
  status: ToolCallStatus;
  latency_ms: number;
}

export function toMongoToolCall(toolCall: ToolCall): MongoToolCall {
  const doc: MongoToolCall = {
    name: toolCall.name,
    args: toolCall.args,
    status: toolCall.status,
    latency_ms: toolCall.latencyMs,
  };
  if (toolCall.outputPreview !== undefined) {
    doc.output_preview = toolCall.outputPreview;
  }
  return doc;
}

export function fromMongoToolCall(doc: MongoToolCall): ToolCall {
  const toolCall: ToolCall = {
    name: doc.name,
    args: doc.args,
    status: doc.status,
    latencyMs: doc.latency_ms,
  };
  if (doc.output_preview !== undefined) {
    toolCall.outputPreview = doc.output_preview;
  }
  return toolCall;
}

// --- Traces ---

export const TRACE_STATUSES = ['running', 'completed', 'failed'] as const;
export type TraceStatus = (typeof TRACE_STATUSES)[number];

export interface Trace {
  traceId?: string;
  runId: number;
  workspaceId: number;
  modelName: string;
  step: number;
  status: TraceStatus;
  prompt: string;
  response?: string;
  tokensUsed: number;
  latencyMs?: number;
  toolCalls: ToolCall[];
  metadata?: Record<string, unknown>;
  createdAt: string;
}

export interface MongoTraceDocument {
  _id?: string | { toHexString(): string } | { toString(): string };
  run_id: number;
  workspace_id: number;
  model_name: string;
  step: number;
  status: TraceStatus;
  prompt: string;
  response?: string;
  tokens_used: number;
  latency_ms?: number;
  tool_calls: MongoToolCall[];
  metadata?: Record<string, unknown>;
  created_at: Date | string;
}

function toIsoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : value;
}

export function normalizeMongoId(
  id: string | { toHexString(): string } | { toString(): string } | undefined,
): string | undefined {
  if (id === undefined) {
    return undefined;
  }
  if (typeof id === 'string') {
    return id;
  }
  if ('toHexString' in id && typeof id.toHexString === 'function') {
    return id.toHexString();
  }
  return id.toString();
}

export function toMongoTraceDocument(trace: Trace): MongoTraceDocument {
  const doc: MongoTraceDocument = {
    run_id: trace.runId,
    workspace_id: trace.workspaceId,
    model_name: trace.modelName,
    step: trace.step,
    status: trace.status,
    prompt: trace.prompt,
    tokens_used: trace.tokensUsed,
    tool_calls: trace.toolCalls.map(toMongoToolCall),
    created_at: new Date(trace.createdAt),
  };
  if (trace.traceId !== undefined) {
    doc._id = trace.traceId;
  }
  if (trace.response !== undefined) {
    doc.response = trace.response;
  }
  if (trace.latencyMs !== undefined) {
    doc.latency_ms = trace.latencyMs;
  }
  if (trace.metadata !== undefined) {
    doc.metadata = trace.metadata;
  }
  return doc;
}

export function fromMongoTraceDocument(doc: MongoTraceDocument): Trace {
  const trace: Trace = {
    runId: doc.run_id,
    workspaceId: doc.workspace_id,
    modelName: doc.model_name,
    step: doc.step,
    status: doc.status,
    prompt: doc.prompt,
    tokensUsed: doc.tokens_used,
    toolCalls: doc.tool_calls.map(fromMongoToolCall),
    createdAt: toIsoString(doc.created_at),
  };
  const id = normalizeMongoId(doc._id);
  if (id !== undefined) {
    trace.traceId = id;
  }
  if (doc.response !== undefined) {
    trace.response = doc.response;
  }
  if (doc.latency_ms !== undefined) {
    trace.latencyMs = doc.latency_ms;
  }
  if (doc.metadata !== undefined) {
    trace.metadata = doc.metadata;
  }
  return trace;
}

// --- Raw Logs (TTL-enabled) ---

export const RAW_LOG_LEVELS = ['DEBUG', 'INFO', 'WARN', 'ERROR'] as const;
export type RawLogLevel = (typeof RAW_LOG_LEVELS)[number];

export const RAW_LOG_STREAMS = ['stdout', 'stderr'] as const;
export type RawLogStream = (typeof RAW_LOG_STREAMS)[number];

export interface RawLog {
  logId?: string;
  runId: number;
  level: RawLogLevel;
  stream: RawLogStream;
  message: string;
  createdAt: string;
}

export interface MongoRawLogDocument {
  _id?: string | { toHexString(): string } | { toString(): string };
  run_id: number;
  level: RawLogLevel;
  stream: RawLogStream;
  message: string;
  created_at: Date | string;
}

export function toMongoRawLogDocument(log: RawLog): MongoRawLogDocument {
  const doc: MongoRawLogDocument = {
    run_id: log.runId,
    level: log.level,
    stream: log.stream,
    message: log.message,
    created_at: new Date(log.createdAt),
  };
  if (log.logId !== undefined) {
    doc._id = log.logId;
  }
  return doc;
}

export function fromMongoRawLogDocument(doc: MongoRawLogDocument): RawLog {
  const log: RawLog = {
    runId: doc.run_id,
    level: doc.level,
    stream: doc.stream,
    message: doc.message,
    createdAt: toIsoString(doc.created_at),
  };
  const id = normalizeMongoId(doc._id);
  if (id !== undefined) {
    log.logId = id;
  }
  return log;
}

// --- Analytics & Diagnostics ---

export interface ToolFailureMetric {
  name: string;
  calls: number;
  failures: number;
  avgLatencyMs: number;
}

export interface LatencyBucket {
  bucket: number | string;
  count: number;
}

export interface ToolFailureLatencyAnalytics {
  runId: number | null;
  tools: ToolFailureMetric[];
  latencyBuckets: LatencyBucket[];
}

export interface TraceDiagnosticEntry extends Trace {
  rawLogs: RawLog[];
}

// --- Repository Inputs & Interface ---

export interface AppendTraceInput {
  runId: number;
  workspaceId: number;
  modelName: string;
  step: number;
  status: TraceStatus;
  prompt: string;
  response?: string;
  tokensUsed: number;
  latencyMs?: number;
  toolCalls: ToolCall[];
  metadata?: Record<string, unknown>;
  createdAt?: string;
}

export interface AppendRawLogInput {
  runId: number;
  level: RawLogLevel;
  stream: RawLogStream;
  message: string;
  createdAt?: string;
}

export interface BulkSeedResult {
  tracesInserted: number;
  rawLogsInserted: number;
}

export interface TraceRepository {
  // Traces
  appendTrace(input: AppendTraceInput): Promise<Trace>;
  listTracesByRunId(runId: number): Promise<Trace[]>;
  countTracesByRunId(runId: number): Promise<number>;

  // Raw Logs (TTL-enabled)
  appendRawLog(input: AppendRawLogInput): Promise<RawLog>;
  listRawLogsByRunId(runId: number): Promise<RawLog[]>;

  // Analytics ($match -> $unwind -> $group -> $facet + $bucket)
  getToolFailureAnalytics(runId: number): Promise<ToolFailureMetric[]>;
  getToolFailureAndLatencyAnalytics(
    runId?: number,
  ): Promise<ToolFailureLatencyAnalytics>;

  // Diagnostics ($lookup traces -> raw_logs)
  getTraceDiagnosticsWithRawLogs(runId: number): Promise<TraceDiagnosticEntry[]>;

  // Bulk synthetic seeding & index setup
  bulkSeed(
    traces: MongoTraceDocument[],
    rawLogs?: MongoRawLogDocument[],
  ): Promise<BulkSeedResult>;
  ensureIndexes(): Promise<void>;

  // Health
  ping(): Promise<boolean>;
}
