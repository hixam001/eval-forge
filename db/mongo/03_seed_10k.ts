import type {
  BulkSeedResult,
  MongoRawLogDocument,
  MongoToolCall,
  MongoTraceDocument,
  RawLogLevel,
  RawLogStream,
  ToolCallStatus,
  TraceRepository,
  TraceStatus,
} from '../../src/server/db/mongo/types.js';

export const DEFAULT_SEED = 20261220;
export const DEFAULT_SEED_TRACE_COUNT = 10_000;
export const DEFAULT_SEED_RAW_LOG_COUNT = 500;
export const DEFAULT_RUN_ID_START = 101;
export const DEFAULT_RUN_COUNT = 250;

const MODELS = [
  'qwen2.5-7b-q4',
  'llama3.1-8b-q4',
  'mistral-7b-instruct-fp16',
  'deepseek-coder-6.7b-q4',
  'phi3-medium-q4',
] as const;

const TOOL_NAMES = [
  'read_file',
  'search_code',
  'run_tests',
  'exec_shell',
  'query_sql',
  'fetch_docs',
  'write_patch',
] as const;

const PROMPTS = [
  'Inspect application error logs and pinpoint root cause.',
  'Run unit tests and summarize failing assertions.',
  'Query workspace budget usage and detect anomalies.',
  'Search repository for SQL trigger definitions.',
  'Generate a minimal patch for the failing benchmark task.',
  'Verify RAG context chunks for precision and recall.',
] as const;

const LOG_LEVELS: readonly RawLogLevel[] = ['DEBUG', 'INFO', 'WARN', 'ERROR'];
const LOG_STREAMS: readonly RawLogStream[] = ['stdout', 'stderr'];

/**
 * Deterministic Mulberry32 PRNG so synthetic benchmarks are reproducible.
 */
export function createSeededRng(seed: number = DEFAULT_SEED): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(items: readonly T[], rng: () => number): T {
  const index = Math.floor(rng() * items.length);
  const item = items[index];
  if (item === undefined) {
    throw new Error('Cannot pick from an empty list');
  }
  return item;
}

function randomInt(min: number, max: number, rng: () => number): number {
  return min + Math.floor(rng() * (max - min + 1));
}

function buildVariableToolArgs(
  toolName: (typeof TOOL_NAMES)[number],
  step: number,
  rng: () => number,
): Record<string, unknown> {
  switch (toolName) {
    case 'read_file':
      return {
        path: `src/module_${randomInt(1, 25, rng)}.ts`,
        maxLines: randomInt(40, 250, rng),
      };
    case 'search_code':
      return {
        query: step % 2 === 0 ? 'budget_guard' : 'tool_calls',
        caseSensitive: rng() > 0.5,
      };
    case 'run_tests':
      return {
        suite: pick(['unit', 'integration', 'contracts'], rng),
        bail: rng() > 0.7,
      };
    case 'exec_shell':
      return {
        command: pick(['git diff --stat', 'npm run typecheck', 'ls -la'], rng),
        timeoutMs: randomInt(1000, 10000, rng),
      };
    case 'query_sql':
      return {
        sql: 'SELECT workspace_id, tokens_used FROM workspaces WHERE workspace_id = $1',
        params: [randomInt(1, 5, rng)],
      };
    case 'fetch_docs':
      return {
        topic: pick(['mongodb-indexes', 'postgres-triggers', 'vitest'], rng),
        topK: randomInt(3, 10, rng),
      };
    case 'write_patch':
      return {
        file: `src/fix_${randomInt(1, 15, rng)}.ts`,
        hunks: randomInt(1, 4, rng),
        dryRun: rng() > 0.85,
      };
  }
}

function buildToolLatencyMs(rng: () => number): number {
  const roll = rng();
  if (roll < 0.25) return randomInt(10, 95, rng);
  if (roll < 0.5) return randomInt(100, 245, rng);
  if (roll < 0.72) return randomInt(250, 495, rng);
  if (roll < 0.88) return randomInt(500, 995, rng);
  if (roll < 0.96) return randomInt(1000, 2495, rng);
  return randomInt(2500, 4500, rng);
}

function buildToolStatus(
  toolName: (typeof TOOL_NAMES)[number],
  rng: () => number,
): ToolCallStatus {
  const failureRate =
    toolName === 'exec_shell'
      ? 0.22
      : toolName === 'run_tests'
        ? 0.16
        : toolName === 'query_sql'
          ? 0.12
          : 0.07;

  const roll = rng();
  if (roll >= failureRate) {
    return 'ok';
  }
  return rng() < 0.35 ? 'timeout' : 'error';
}

function buildVariableMetadata(
  index: number,
  status: TraceStatus,
  rng: () => number,
): Record<string, unknown> {
  const variant = index % 4;
  const base: Record<string, unknown> = {
    temperature: Number((0.1 + Math.floor(rng() * 8) * 0.1).toFixed(1)),
    context_len: pick([4096, 8192, 16384, 32768], rng),
  };

  if (variant === 0) {
    base['top_p'] = 0.95;
    base['quantization'] = pick(['Q4_K_M', 'Q5_K_M', 'FP16'], rng);
  } else if (variant === 1) {
    base['agent_role'] = pick(['planner', 'coder', 'verifier'], rng);
    base['rag_chunks'] = randomInt(2, 8, rng);
  } else if (variant === 2) {
    base['retry_count'] = status === 'failed' ? randomInt(1, 3, rng) : 0;
    base['seed'] = DEFAULT_SEED + index;
  } else {
    base['gpu_layers'] = pick([24, 32, 40], rng);
    base['cache_hit'] = rng() > 0.4;
  }

  if (status === 'failed') {
    base['error_code'] = pick(
      ['TOOL_TIMEOUT', 'ASSERTION_FAILED', 'CONTEXT_OVERFLOW'],
      rng,
    );
  }

  return base;
}

export interface SeedGeneratorOptions {
  count?: number;
  seed?: number;
  runIdStart?: number;
  runCount?: number;
  baseTimestampMs?: number;
}

export function generateSyntheticTraces(
  options: SeedGeneratorOptions = {},
): MongoTraceDocument[] {
  const count = options.count ?? DEFAULT_SEED_TRACE_COUNT;
  const seed = options.seed ?? DEFAULT_SEED;
  const runIdStart = options.runIdStart ?? DEFAULT_RUN_ID_START;
  const runCount = options.runCount ?? DEFAULT_RUN_COUNT;
  const baseTimestampMs =
    options.baseTimestampMs ?? Date.UTC(2026, 11, 1, 0, 0, 0);

  const rng = createSeededRng(seed);
  const stepByRun = new Map<number, number>();
  const traces: MongoTraceDocument[] = [];

  for (let i = 0; i < count; i += 1) {
    const runOffset = i % runCount;
    const runId = runIdStart + runOffset;
    const step = (stepByRun.get(runId) ?? 0) + 1;
    stepByRun.set(runId, step);

    const workspaceId = (runOffset % 5) + 1;
    const modelName = MODELS[runOffset % MODELS.length] ?? MODELS[0];

    const statusRoll = rng();
    const status: TraceStatus =
      statusRoll < 0.82 ? 'completed' : statusRoll < 0.96 ? 'failed' : 'running';

    const toolCallCount = randomInt(1, 4, rng);
    const toolCalls: MongoToolCall[] = [];
    let sumToolLatency = 0;

    for (let t = 0; t < toolCallCount; t += 1) {
      const toolName = pick(TOOL_NAMES, rng);
      const toolLatency = buildToolLatencyMs(rng);
      const toolStatus = buildToolStatus(toolName, rng);
      sumToolLatency += toolLatency;

      const call: MongoToolCall = {
        name: toolName,
        args: buildVariableToolArgs(toolName, step, rng),
        status: toolStatus,
        latency_ms: toolLatency,
      };
      if (t % 2 === 0 || toolStatus !== 'ok') {
        call.output_preview =
          toolStatus === 'ok'
            ? `ok:${toolName}:step_${step}`
            : `${toolStatus}:${toolName}:step_${step}`;
      }
      toolCalls.push(call);
    }

    const doc: MongoTraceDocument = {
      run_id: runId,
      workspace_id: workspaceId,
      model_name: modelName,
      step,
      status,
      prompt: pick(PROMPTS, rng),
      tokens_used: randomInt(180, 2400, rng),
      latency_ms: sumToolLatency + randomInt(40, 350, rng),
      tool_calls: toolCalls,
      metadata: buildVariableMetadata(i, status, rng),
      created_at: new Date(baseTimestampMs + i * 1000),
    };

    if (status !== 'running') {
      doc.response =
        status === 'completed'
          ? `Completed step ${step} for run ${runId}.`
          : `Failed step ${step} for run ${runId} during tool invocation.`;
    }

    traces.push(doc);
  }

  return traces;
}

export interface RawLogSeedOptions {
  count?: number;
  seed?: number;
  runIdStart?: number;
  runCount?: number;
  baseTimestampMs?: number;
}

export function generateSyntheticRawLogs(
  options: RawLogSeedOptions = {},
): MongoRawLogDocument[] {
  const count = options.count ?? DEFAULT_SEED_RAW_LOG_COUNT;
  const seed = (options.seed ?? DEFAULT_SEED) + 1;
  const runIdStart = options.runIdStart ?? DEFAULT_RUN_ID_START;
  const runCount = options.runCount ?? DEFAULT_RUN_COUNT;
  const baseTimestampMs =
    options.baseTimestampMs ?? Date.UTC(2026, 11, 1, 0, 0, 0);

  const rng = createSeededRng(seed);
  const logs: MongoRawLogDocument[] = [];

  for (let i = 0; i < count; i += 1) {
    const runId = runIdStart + (i % runCount);
    const level = pick(LOG_LEVELS, rng);
    const stream =
      level === 'ERROR' || level === 'WARN' ? 'stderr' : pick(LOG_STREAMS, rng);

    logs.push({
      run_id: runId,
      level,
      stream,
      message: `[${level}] Synthetic runtime log #${i + 1} for run ${runId}`,
      created_at: new Date(baseTimestampMs + i * 5000),
    });
  }

  return logs;
}

export interface SeedDatasetOptions {
  traceCount?: number;
  rawLogCount?: number;
  seed?: number;
  runIdStart?: number;
  runCount?: number;
  baseTimestampMs?: number;
}

export interface SyntheticSeedDataset {
  traces: MongoTraceDocument[];
  rawLogs: MongoRawLogDocument[];
}

export function generateSyntheticSeedDataset(
  options: SeedDatasetOptions = {},
): SyntheticSeedDataset {
  const traces = generateSyntheticTraces({
    count: options.traceCount,
    seed: options.seed,
    runIdStart: options.runIdStart,
    runCount: options.runCount,
    baseTimestampMs: options.baseTimestampMs,
  });

  const rawLogs = generateSyntheticRawLogs({
    count: options.rawLogCount,
    seed: options.seed,
    runIdStart: options.runIdStart,
    runCount: options.runCount,
    baseTimestampMs: options.baseTimestampMs,
  });

  return { traces, rawLogs };
}

export async function seedRepositoryWithSyntheticData(
  repository: TraceRepository,
  options: SeedDatasetOptions = {},
): Promise<BulkSeedResult> {
  const { traces, rawLogs } = generateSyntheticSeedDataset(options);
  return repository.bulkSeed(traces, rawLogs);
}
