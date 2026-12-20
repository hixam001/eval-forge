import { describe, expect, it } from 'vitest';
import {
  MongoRawLogDocumentSchema,
  MongoTraceDocumentSchema,
  RawLogSchema,
  TraceSchema,
  fromMongoRawLogDocument,
  fromMongoToolCall,
  fromMongoTraceDocument,
  toMongoRawLogDocument,
  toMongoToolCall,
  toMongoTraceDocument,
} from '../../src/shared/index.js';

describe('MongoDB trace and tool_calls snake_case/camelCase mappers', () => {
  it('maps ToolCall between camelCase and snake_case', () => {
    const toolCall = {
      name: 'read_file',
      args: { path: 'app.log' },
      outputPreview: 'ERROR: connection refused',
      status: 'error' as const,
      latencyMs: 140,
    };

    const mongoDoc = toMongoToolCall(toolCall);
    expect(mongoDoc).toEqual({
      name: 'read_file',
      args: { path: 'app.log' },
      output_preview: 'ERROR: connection refused',
      status: 'error',
      latency_ms: 140,
    });

    expect(fromMongoToolCall(mongoDoc)).toEqual(toolCall);
  });

  it('round-trips a full Trace with nested tool_calls between camelCase and MongoDB snake_case', () => {
    const trace = TraceSchema.parse({
      traceId: '6765f0a1b2c3d4e5f6a7b8c9',
      runId: 101,
      workspaceId: 1,
      modelName: 'qwen2.5-7b-q4',
      step: 1,
      status: 'completed',
      prompt: 'Summarize error log',
      response: 'Found 1 connection timeout.',
      tokensUsed: 850,
      latencyMs: 420,
      toolCalls: [
        {
          name: 'read_file',
          args: { path: 'app.log' },
          outputPreview: 'timeout at line 42',
          status: 'ok',
          latencyMs: 140,
        },
      ],
      metadata: { temperature: 0.2, context_len: 8192 },
      createdAt: '2026-12-20T12:00:00.000Z',
    });

    const mongoDoc = MongoTraceDocumentSchema.parse(toMongoTraceDocument(trace));
    expect(mongoDoc._id).toBe('6765f0a1b2c3d4e5f6a7b8c9');
    expect(mongoDoc.run_id).toBe(101);
    expect(mongoDoc.workspace_id).toBe(1);
    expect(mongoDoc.model_name).toBe('qwen2.5-7b-q4');
    expect(mongoDoc.tokens_used).toBe(850);
    expect(mongoDoc.latency_ms).toBe(420);
    expect(mongoDoc.tool_calls[0]?.latency_ms).toBe(140);
    expect(mongoDoc.tool_calls[0]?.output_preview).toBe('timeout at line 42');
    expect(mongoDoc.created_at).toBeInstanceOf(Date);

    const roundTripped = fromMongoTraceDocument(mongoDoc);
    expect(roundTripped).toEqual(trace);
  });

  it('omits undefined optional fields when mapping traces', () => {
    const minimalTrace = TraceSchema.parse({
      runId: 101,
      workspaceId: 1,
      modelName: 'qwen2.5-7b-q4',
      step: 2,
      status: 'running',
      prompt: 'Check status',
      tokensUsed: 120,
      toolCalls: [],
      createdAt: '2026-12-20T12:01:00.000Z',
    });

    const mongoDoc = toMongoTraceDocument(minimalTrace);
    expect('_id' in mongoDoc).toBe(false);
    expect('response' in mongoDoc).toBe(false);
    expect('latency_ms' in mongoDoc).toBe(false);
    expect('metadata' in mongoDoc).toBe(false);

    const roundTripped = fromMongoTraceDocument(mongoDoc);
    expect(roundTripped).toEqual(minimalTrace);
  });

  it('round-trips RawLog documents between camelCase and MongoDB snake_case', () => {
    const rawLog = RawLogSchema.parse({
      logId: '676500000000000000000001',
      runId: 101,
      level: 'DEBUG',
      stream: 'stderr',
      message: 'Worker connected to local runtime',
      createdAt: '2026-12-20T12:00:00.000Z',
    });

    const mongoLog = MongoRawLogDocumentSchema.parse(toMongoRawLogDocument(rawLog));
    expect(mongoLog._id).toBe('676500000000000000000001');
    expect(mongoLog.run_id).toBe(101);
    expect(mongoLog.created_at).toBeInstanceOf(Date);

    expect(fromMongoRawLogDocument(mongoLog)).toEqual(rawLog);
  });
});
