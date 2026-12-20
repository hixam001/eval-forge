import { z } from 'zod';
import {
  IsoTimestampSchema,
  NonNegativeIntSchema,
  PositiveIntSchema,
} from './domain.js';

// --- Tool Calls ---

export const TOOL_CALL_STATUSES = ['ok', 'error', 'timeout'] as const;

export const ToolCallStatusSchema = z.enum(TOOL_CALL_STATUSES);
export type ToolCallStatus = z.infer<typeof ToolCallStatusSchema>;

export const ToolCallSchema = z.object({
  name: z.string().trim().min(1).max(120),
  args: z.record(z.string(), z.unknown()),
  outputPreview: z.string().optional(),
  status: ToolCallStatusSchema,
  latencyMs: NonNegativeIntSchema,
});
export type ToolCall = z.infer<typeof ToolCallSchema>;

export const MongoToolCallSchema = z.object({
  name: z.string().trim().min(1).max(120),
  args: z.record(z.string(), z.unknown()),
  output_preview: z.string().optional(),
  status: ToolCallStatusSchema,
  latency_ms: NonNegativeIntSchema,
});
export type MongoToolCall = z.infer<typeof MongoToolCallSchema>;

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

export const TraceStatusSchema = z.enum(TRACE_STATUSES);
export type TraceStatus = z.infer<typeof TraceStatusSchema>;

export const TraceSchema = z.object({
  traceId: z.string().min(1).optional(),
  runId: PositiveIntSchema,
  workspaceId: PositiveIntSchema,
  modelName: z.string().trim().min(1).max(100),
  step: PositiveIntSchema,
  status: TraceStatusSchema,
  prompt: z.string(),
  response: z.string().optional(),
  tokensUsed: NonNegativeIntSchema,
  latencyMs: NonNegativeIntSchema.optional(),
  toolCalls: z.array(ToolCallSchema),
  metadata: z.record(z.string(), z.unknown()).optional(),
  createdAt: IsoTimestampSchema,
});
export type Trace = z.infer<typeof TraceSchema>;

export const MongoDateLikeSchema = z.union([z.date(), IsoTimestampSchema]);

export const MongoTraceDocumentSchema = z.object({
  _id: z.string().min(1).optional(),
  run_id: PositiveIntSchema,
  workspace_id: PositiveIntSchema,
  model_name: z.string().trim().min(1).max(100),
  step: PositiveIntSchema,
  status: TraceStatusSchema,
  prompt: z.string(),
  response: z.string().optional(),
  tokens_used: NonNegativeIntSchema,
  latency_ms: NonNegativeIntSchema.optional(),
  tool_calls: z.array(MongoToolCallSchema),
  metadata: z.record(z.string(), z.unknown()).optional(),
  created_at: MongoDateLikeSchema,
});
export type MongoTraceDocument = z.infer<typeof MongoTraceDocumentSchema>;

function toIsoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : value;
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
  if (doc._id !== undefined) {
    trace.traceId = doc._id;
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
export const RawLogLevelSchema = z.enum(RAW_LOG_LEVELS);
export type RawLogLevel = z.infer<typeof RawLogLevelSchema>;

export const RAW_LOG_STREAMS = ['stdout', 'stderr'] as const;
export const RawLogStreamSchema = z.enum(RAW_LOG_STREAMS);
export type RawLogStream = z.infer<typeof RawLogStreamSchema>;

export const RawLogSchema = z.object({
  logId: z.string().min(1).optional(),
  runId: PositiveIntSchema,
  level: RawLogLevelSchema,
  stream: RawLogStreamSchema,
  message: z.string(),
  createdAt: IsoTimestampSchema,
});
export type RawLog = z.infer<typeof RawLogSchema>;

export const MongoRawLogDocumentSchema = z.object({
  _id: z.string().min(1).optional(),
  run_id: PositiveIntSchema,
  level: RawLogLevelSchema,
  stream: RawLogStreamSchema,
  message: z.string(),
  created_at: MongoDateLikeSchema,
});
export type MongoRawLogDocument = z.infer<typeof MongoRawLogDocumentSchema>;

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
  if (doc._id !== undefined) {
    log.logId = doc._id;
  }
  return log;
}
