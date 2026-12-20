/* global db, print, process */
/**
 * EvalForge MongoDB Deterministic 10,000+ Trace & Raw Log Seed Runner (mongosh)
 *
 * Usage:
 *   mongosh "$MONGODB_URI" db/mongo/03_seed_10k.mongosh.js
 *   SEED_TRACE_COUNT=12000 mongosh "$MONGODB_URI" db/mongo/03_seed_10k.mongosh.js
 *
 * Generates realistic variable-schema `traces` documents with nested `tool_calls`
 * arrays and sample `raw_logs` entries for COLLSCAN vs IXSCAN benchmarking.
 */

const DEFAULT_SEED = 20261220;
const envTraceCount =
  typeof process !== 'undefined' && process.env && process.env.SEED_TRACE_COUNT
    ? Number(process.env.SEED_TRACE_COUNT)
    : 10000;
const TRACE_COUNT =
  Number.isInteger(envTraceCount) && envTraceCount >= 10000
    ? envTraceCount
    : 10000;
const RAW_LOG_COUNT = 500;
const RUN_ID_START = 101;
const RUN_COUNT = 250;
const BATCH_SIZE = 1000;
const BASE_TIMESTAMP_MS = Date.UTC(2026, 11, 1, 0, 0, 0);

const MODELS = [
  'qwen2.5-7b-q4',
  'llama3.1-8b-q4',
  'mistral-7b-instruct-fp16',
  'deepseek-coder-6.7b-q4',
  'phi3-medium-q4',
];

const TOOL_NAMES = [
  'read_file',
  'search_code',
  'run_tests',
  'exec_shell',
  'query_sql',
  'fetch_docs',
  'write_patch',
];

const PROMPTS = [
  'Inspect application error logs and pinpoint root cause.',
  'Run unit tests and summarize failing assertions.',
  'Query workspace budget usage and detect anomalies.',
  'Search repository for SQL trigger definitions.',
  'Generate a minimal patch for the failing benchmark task.',
  'Verify RAG context chunks for precision and recall.',
];

const LOG_LEVELS = ['DEBUG', 'INFO', 'WARN', 'ERROR'];
const LOG_STREAMS = ['stdout', 'stderr'];

function createSeededRng(seed) {
  let state = seed >>> 0;
  return function next() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick(items, rng) {
  return items[Math.floor(rng() * items.length)];
}

function randomInt(min, max, rng) {
  return min + Math.floor(rng() * (max - min + 1));
}

function buildToolLatencyMs(rng) {
  const roll = rng();
  if (roll < 0.25) return randomInt(10, 95, rng);
  if (roll < 0.5) return randomInt(100, 245, rng);
  if (roll < 0.72) return randomInt(250, 495, rng);
  if (roll < 0.88) return randomInt(500, 995, rng);
  if (roll < 0.96) return randomInt(1000, 2495, rng);
  return randomInt(2500, 4500, rng);
}

function buildToolStatus(toolName, rng) {
  const failureRate =
    toolName === 'exec_shell'
      ? 0.22
      : toolName === 'run_tests'
        ? 0.16
        : toolName === 'query_sql'
          ? 0.12
          : 0.07;

  if (rng() >= failureRate) {
    return 'ok';
  }
  return rng() < 0.35 ? 'timeout' : 'error';
}

function buildToolArgs(toolName, step, rng) {
  if (toolName === 'read_file') {
    return { path: `src/module_${randomInt(1, 25, rng)}.ts`, maxLines: randomInt(40, 250, rng) };
  }
  if (toolName === 'search_code') {
    return { query: step % 2 === 0 ? 'budget_guard' : 'tool_calls', caseSensitive: rng() > 0.5 };
  }
  if (toolName === 'run_tests') {
    return { suite: pick(['unit', 'integration', 'contracts'], rng), bail: rng() > 0.7 };
  }
  if (toolName === 'exec_shell') {
    return { command: pick(['git diff --stat', 'npm run typecheck', 'ls -la'], rng), timeoutMs: randomInt(1000, 10000, rng) };
  }
  if (toolName === 'query_sql') {
    return { sql: 'SELECT workspace_id, tokens_used FROM workspaces WHERE workspace_id = $1', params: [randomInt(1, 5, rng)] };
  }
  if (toolName === 'fetch_docs') {
    return { topic: pick(['mongodb-indexes', 'postgres-triggers', 'vitest'], rng), topK: randomInt(3, 10, rng) };
  }
  return { file: `src/fix_${randomInt(1, 15, rng)}.ts`, hunks: randomInt(1, 4, rng), dryRun: rng() > 0.85 };
}

function buildMetadata(index, status, rng) {
  const variant = index % 4;
  const meta = {
    temperature: Number((0.1 + Math.floor(rng() * 8) * 0.1).toFixed(1)),
    context_len: pick([4096, 8192, 16384, 32768], rng),
  };

  if (variant === 0) {
    meta.top_p = 0.95;
    meta.quantization = pick(['Q4_K_M', 'Q5_K_M', 'FP16'], rng);
  } else if (variant === 1) {
    meta.agent_role = pick(['planner', 'coder', 'verifier'], rng);
    meta.rag_chunks = randomInt(2, 8, rng);
  } else if (variant === 2) {
    meta.retry_count = status === 'failed' ? randomInt(1, 3, rng) : 0;
    meta.seed = DEFAULT_SEED + index;
  } else {
    meta.gpu_layers = pick([24, 32, 40], rng);
    meta.cache_hit = rng() > 0.4;
  }

  if (status === 'failed') {
    meta.error_code = pick(['TOOL_TIMEOUT', 'ASSERTION_FAILED', 'CONTEXT_OVERFLOW'], rng);
  }

  return meta;
}

print(`Seeding ${TRACE_COUNT} synthetic traces and ${RAW_LOG_COUNT} raw_logs...`);

const traceRng = createSeededRng(DEFAULT_SEED);
const stepByRun = {};
let traceBatch = [];
let insertedTraces = 0;

for (let i = 0; i < TRACE_COUNT; i += 1) {
  const runOffset = i % RUN_COUNT;
  const runId = RUN_ID_START + runOffset;
  stepByRun[runId] = (stepByRun[runId] || 0) + 1;
  const step = stepByRun[runId];

  const statusRoll = traceRng();
  const status =
    statusRoll < 0.82 ? 'completed' : statusRoll < 0.96 ? 'failed' : 'running';

  const toolCallCount = randomInt(1, 4, traceRng);
  const toolCalls = [];
  let sumToolLatency = 0;

  for (let t = 0; t < toolCallCount; t += 1) {
    const toolName = pick(TOOL_NAMES, traceRng);
    const latencyMs = buildToolLatencyMs(traceRng);
    const toolStatus = buildToolStatus(toolName, traceRng);
    sumToolLatency += latencyMs;

    const call = {
      name: toolName,
      args: buildToolArgs(toolName, step, traceRng),
      status: toolStatus,
      latency_ms: latencyMs,
    };
    if (t % 2 === 0 || toolStatus !== 'ok') {
      call.output_preview = `${toolStatus}:${toolName}:step_${step}`;
    }
    toolCalls.push(call);
  }

  const doc = {
    run_id: runId,
    workspace_id: (runOffset % 5) + 1,
    model_name: MODELS[runOffset % MODELS.length],
    step,
    status,
    prompt: pick(PROMPTS, traceRng),
    tokens_used: randomInt(180, 2400, traceRng),
    latency_ms: sumToolLatency + randomInt(40, 350, traceRng),
    tool_calls: toolCalls,
    metadata: buildMetadata(i, status, traceRng),
    created_at: new Date(BASE_TIMESTAMP_MS + i * 1000),
  };

  if (status !== 'running') {
    doc.response =
      status === 'completed'
        ? `Completed step ${step} for run ${runId}.`
        : `Failed step ${step} for run ${runId} during tool invocation.`;
  }

  traceBatch.push(doc);

  if (traceBatch.length >= BATCH_SIZE) {
    db.traces.insertMany(traceBatch, { ordered: false });
    insertedTraces += traceBatch.length;
    traceBatch = [];
  }
}

if (traceBatch.length > 0) {
  db.traces.insertMany(traceBatch, { ordered: false });
  insertedTraces += traceBatch.length;
}

const logRng = createSeededRng(DEFAULT_SEED + 1);
const rawLogDocs = [];
for (let i = 0; i < RAW_LOG_COUNT; i += 1) {
  const runId = RUN_ID_START + (i % RUN_COUNT);
  const level = pick(LOG_LEVELS, logRng);
  const stream =
    level === 'ERROR' || level === 'WARN' ? 'stderr' : pick(LOG_STREAMS, logRng);
  rawLogDocs.push({
    run_id: runId,
    level,
    stream,
    message: `[${level}] Synthetic runtime log #${i + 1} for run ${runId}`,
    created_at: new Date(BASE_TIMESTAMP_MS + i * 5000),
  });
}

db.raw_logs.insertMany(rawLogDocs, { ordered: false });

print(
  `Seed complete: inserted ${insertedTraces} traces and ${rawLogDocs.length} raw_logs.`,
);
