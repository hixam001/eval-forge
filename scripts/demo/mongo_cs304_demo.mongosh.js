/* global db, print, printjson, process */
/**
 * EvalForge CS304 Manual MongoDB Demo (mongosh)
 *
 * Usage:
 *   mongosh "$MONGODB_URI" scripts/demo/mongo_cs304_demo.mongosh.js
 *   CS304_DEMO_TRACES=20000 mongosh "$MONGODB_URI" scripts/demo/mongo_cs304_demo.mongosh.js
 *   CS304_KEEP_DEMO=1 mongosh "$MONGODB_URI" scripts/demo/mongo_cs304_demo.mongosh.js
 *
 * Prerequisites (for sections 1-2): db/mongo/01_indexes.mongosh.js and
 * db/mongo/03_seed_10k.mongosh.js loaded into `traces` / `raw_logs`.
 *
 * Walks through every MongoDB rubric item from docs/evalforge_runbook.md §2:
 *   1. CRUD        insertOne, find with projection, updateOne with $push, deleteOne
 *   2. Aggregation $match -> $unwind -> $group -> $facet  and  $lookup traces -> raw_logs
 *   3. Indexing    explain("executionStats") BEFORE/AFTER for compound, partial,
 *                  multikey and TTL indexes (COLLSCAN -> IXSCAN) over 10,000+ docs
 *
 * Section 3 uses scratch collections (cs304_demo_traces / cs304_demo_raw_logs)
 * so the real collections keep their indexes. They are dropped at the end
 * unless CS304_KEEP_DEMO=1.
 */

const env = typeof process !== 'undefined' && process.env ? process.env : {};
const requestedCount = Number(env.CS304_DEMO_TRACES || 10000);
const DEMO_TRACE_COUNT =
  Number.isInteger(requestedCount) && requestedCount >= 10000 ? requestedCount : 10000;
const KEEP_DEMO = env.CS304_KEEP_DEMO === '1';
const DEMO_RUN_ID = 990001;

function banner(title) {
  print('');
  print('############################################################');
  print(`# ${title}`);
  print('############################################################');
}

// ---------------------------------------------------------------------------
// 1. CRUD on the real `traces` collection (demo document is removed again)
// ---------------------------------------------------------------------------
banner('1. CRUD: insertOne / find + projection / updateOne $push / deleteOne');

print(`traces before demo: ${db.traces.countDocuments()}`);

// CREATE: nested trace document with a tool_calls array
const insertResult = db.traces.insertOne({
  run_id: DEMO_RUN_ID,
  workspace_id: 1,
  model_name: 'qwen2.5-7b-q4',
  step: 1,
  status: 'running',
  prompt: 'CS304 demo: inspect failing unit tests and propose a fix.',
  tokens_used: 640,
  latency_ms: 512,
  tool_calls: [
    {
      name: 'run_tests',
      args: { suite: 'unit', bail: true },
      status: 'error',
      latency_ms: 430,
      output_preview: 'error:run_tests:2 failing',
    },
  ],
  metadata: { temperature: 0.2, agent_role: 'coder', demo: 'cs304' },
  created_at: new Date(),
});
print('insertOne ->');
printjson(insertResult);

// READ: find with projection (only the fields the trace viewer needs)
// (mongosh: the 2nd find() argument IS the projection document)
print('find({ run_id }, projection) ->');
printjson(
  db.traces
    .find(
      { run_id: DEMO_RUN_ID },
      { _id: 0, run_id: 1, step: 1, status: 1, 'tool_calls.name': 1, 'tool_calls.status': 1 },
    )
    .toArray(),
);

// UPDATE: append a tool call with $push and complete the step
const updateResult = db.traces.updateOne(
  { _id: insertResult.insertedId },
  {
    $push: {
      tool_calls: {
        name: 'write_patch',
        args: { file: 'src/fix_budget.ts', hunks: 1, dryRun: false },
        status: 'ok',
        latency_ms: 95,
        output_preview: 'ok:write_patch',
      },
    },
    $set: { status: 'completed', response: 'Patched off-by-one in budget guard.' },
    $inc: { tokens_used: 210 },
  },
);
print('updateOne with $push ->');
printjson(updateResult);
printjson(
  db.traces.findOne(
    { _id: insertResult.insertedId },
    { _id: 0, status: 1, tokens_used: 1, tool_calls: 1 },
  ),
);

// DELETE: remove the demo trace
const deleteResult = db.traces.deleteOne({ _id: insertResult.insertedId });
print('deleteOne ->');
printjson(deleteResult);
print(`traces after demo: ${db.traces.countDocuments()}`);

// ---------------------------------------------------------------------------
// 2. Aggregation pipelines on the seeded collections
// ---------------------------------------------------------------------------
banner('2a. Aggregation: $match -> $unwind -> $group -> $facet (tool failures + latency)');

// mongosh: projection is the 2nd find() argument; sort/limit are chained cursor methods.
const sampleTraceArr = db.traces.find({}, { _id: 0, run_id: 1 }).sort({ run_id: 1 }).limit(1).toArray();
const sampleTrace = sampleTraceArr.length > 0 ? sampleTraceArr[0] : null;
const AGG_RUN_ID = sampleTrace ? sampleTrace.run_id : 101;
print(`Aggregating run_id=${AGG_RUN_ID}`);

const toolFailurePipeline = [
  { $match: { run_id: AGG_RUN_ID } },
  { $unwind: '$tool_calls' },
  {
    $group: {
      _id: '$tool_calls.name',
      calls: { $sum: 1 },
      failures: { $sum: { $cond: [{ $ne: ['$tool_calls.status', 'ok'] }, 1, 0] } },
      avgLatencyMs: { $avg: '$tool_calls.latency_ms' },
      latencies: { $push: '$tool_calls.latency_ms' },
    },
  },
  {
    $facet: {
      tools: [
        {
          $project: {
            _id: 0,
            name: '$_id',
            calls: 1,
            failures: 1,
            failureRate: { $round: [{ $divide: ['$failures', '$calls'] }, 3] },
            avgLatencyMs: { $round: ['$avgLatencyMs', 2] },
          },
        },
        { $sort: { failures: -1, calls: -1, name: 1 } },
      ],
      totals: [
        { $group: { _id: null, calls: { $sum: '$calls' }, failures: { $sum: '$failures' } } },
        { $project: { _id: 0 } },
      ],
      latencyBuckets: [
        { $unwind: '$latencies' },
        {
          $bucket: {
            groupBy: '$latencies',
            boundaries: [0, 100, 250, 500, 1000, 2500],
            default: '2500+',
            output: { count: { $sum: 1 } },
          },
        },
      ],
    },
  },
];
printjson(db.traces.aggregate(toolFailurePipeline).toArray());

banner('2b. Aggregation: $lookup traces -> raw_logs (failed-step diagnostics)');
printjson(
  db.traces
    .aggregate([
      { $match: { run_id: AGG_RUN_ID, status: 'failed' } },
      { $sort: { step: 1 } },
      { $limit: 3 },
      {
        $lookup: {
          from: 'raw_logs',
          localField: 'run_id',
          foreignField: 'run_id',
          as: 'raw_logs',
        },
      },
      {
        $project: {
          _id: 0,
          run_id: 1,
          step: 1,
          status: 1,
          'metadata.error_code': 1,
          failedTools: {
            $filter: { input: '$tool_calls', as: 'tc', cond: { $ne: ['$$tc.status', 'ok'] } },
          },
          raw_logs: { $slice: ['$raw_logs', 3] },
          rawLogCount: { $size: '$raw_logs' },
        },
      },
    ])
    .toArray(),
);

// ---------------------------------------------------------------------------
// 3. Indexing & explain("executionStats"): COLLSCAN -> IXSCAN
// ---------------------------------------------------------------------------
banner(`3. Indexing: seeding ${DEMO_TRACE_COUNT} demo traces + raw_logs (scratch collections)`);

const demoTraces = db.getCollection('cs304_demo_traces');
const demoLogs = db.getCollection('cs304_demo_raw_logs');
demoTraces.drop();
demoLogs.drop();

const TOOL_NAMES = ['read_file', 'search_code', 'run_tests', 'exec_shell', 'query_sql', 'fetch_docs', 'write_patch'];
const RUN_COUNT = 250;
const nowMs = Date.now();
let rngState = 20261221;
function rand() {
  // Deterministic LCG so every demo run explains identical data
  rngState = (Math.imul(rngState, 1664525) + 1013904223) >>> 0;
  return rngState / 4294967296;
}

let batch = [];
for (let i = 0; i < DEMO_TRACE_COUNT; i += 1) {
  const runId = 101 + (i % RUN_COUNT);
  const roll = rand();
  const status = roll < 0.82 ? 'completed' : roll < 0.96 ? 'failed' : 'running';
  const calls = [];
  const callCount = 1 + Math.floor(rand() * 4);
  for (let c = 0; c < callCount; c += 1) {
    calls.push({
      name: TOOL_NAMES[Math.floor(rand() * TOOL_NAMES.length)],
      status: rand() < 0.12 ? 'error' : 'ok',
      latency_ms: 10 + Math.floor(rand() * 2000),
    });
  }
  batch.push({
    run_id: runId,
    workspace_id: (i % 5) + 1,
    step: Math.floor(i / RUN_COUNT) + 1,
    status,
    tokens_used: 180 + Math.floor(rand() * 2200),
    tool_calls: calls,
    created_at: new Date(nowMs - (DEMO_TRACE_COUNT - i) * 1000),
  });
  if (batch.length === 1000) {
    demoTraces.insertMany(batch, { ordered: false });
    batch = [];
  }
}
if (batch.length > 0) demoTraces.insertMany(batch, { ordered: false });

batch = [];
for (let i = 0; i < DEMO_TRACE_COUNT; i += 1) {
  batch.push({
    run_id: 101 + (i % RUN_COUNT),
    level: ['DEBUG', 'INFO', 'WARN', 'ERROR'][i % 4],
    message: `CS304 demo log #${i + 1}`,
    // Timestamps stay within the 30-day TTL window so nothing expires mid-demo
    created_at: new Date(nowMs - (DEMO_TRACE_COUNT - i) * 5000),
  });
  if (batch.length === 1000) {
    demoLogs.insertMany(batch, { ordered: false });
    batch = [];
  }
}
if (batch.length > 0) demoLogs.insertMany(batch, { ordered: false });

print(`cs304_demo_traces: ${demoTraces.countDocuments()} docs, cs304_demo_raw_logs: ${demoLogs.countDocuments()} docs`);

function planStages(node, acc) {
  if (!node || typeof node !== 'object') return acc;
  if (node.stage) acc.stages.push(node.stage);
  if (node.indexName && !acc.indexName) acc.indexName = node.indexName;
  if (node.isMultiKey !== undefined && acc.isMultiKey === null) acc.isMultiKey = node.isMultiKey;
  ['queryPlan', 'inputStage', 'outerStage', 'innerStage'].forEach((k) => planStages(node[k], acc));
  (node.inputStages || []).forEach((child) => planStages(child, acc));
  return acc;
}

function summarize(label, explain) {
  const plan = planStages(explain.queryPlanner.winningPlan, { stages: [], indexName: null, isMultiKey: null });
  const stats = explain.executionStats;
  const summary = {
    label,
    stage: plan.stages.includes('IXSCAN') ? 'IXSCAN' : 'COLLSCAN',
    stages: plan.stages.join(' <- '),
    indexName: plan.indexName,
    isMultiKey: plan.isMultiKey,
    nReturned: stats.nReturned,
    totalDocsExamined: stats.totalDocsExamined,
    totalKeysExamined: stats.totalKeysExamined,
    executionTimeMillis: stats.executionTimeMillis,
  };
  printjson(summary);
  return summary;
}

function compare(kind, before, after) {
  const ok =
    before.stage === 'COLLSCAN' &&
    after.stage === 'IXSCAN' &&
    after.totalDocsExamined < before.totalDocsExamined;
  print(
    `${ok ? 'PASS' : 'CHECK'} ${kind}: ${before.stage} (docsExamined=${before.totalDocsExamined}) -> ` +
      `${after.stage} (docsExamined=${after.totalDocsExamined}, keysExamined=${after.totalKeysExamined})`,
  );
  return ok;
}

const results = [];

// --- 3a. Compound index { run_id: 1, step: 1 } ------------------------------
banner('3a. Compound index { run_id: 1, step: 1 } — ordered trace playback');
const compoundQuery = { run_id: 150 };
const compoundBefore = summarize(
  'BEFORE (no index)',
  demoTraces.find(compoundQuery).sort({ step: 1 }).explain('executionStats'),
);
demoTraces.createIndex({ run_id: 1, step: 1 }, { name: 'idx_traces_run_id_step' });
const compoundAfter = summarize(
  'AFTER idx_traces_run_id_step',
  demoTraces.find(compoundQuery).sort({ step: 1 }).explain('executionStats'),
);
results.push(compare('compound', compoundBefore, compoundAfter));

// --- 3b. Partial index { status: 1, created_at: -1 } (status = failed) ------
banner('3b. Partial index { status: 1, created_at: -1 } where status = "failed"');
const recentCutoff = new Date(nowMs - Math.floor(DEMO_TRACE_COUNT / 2) * 1000);
const partialQuery = { status: 'failed', created_at: { $gte: recentCutoff } };
const partialBefore = summarize(
  'BEFORE (no index)',
  demoTraces.find(partialQuery).sort({ created_at: -1 }).explain('executionStats'),
);
demoTraces.createIndex(
  { status: 1, created_at: -1 },
  { name: 'idx_traces_failed_status_created_at', partialFilterExpression: { status: 'failed' } },
);
const partialAfter = summarize(
  'AFTER idx_traces_failed_status_created_at',
  demoTraces.find(partialQuery).sort({ created_at: -1 }).explain('executionStats'),
);
results.push(compare('partial', partialBefore, partialAfter));
print('Partial index is NOT eligible when the query does not imply status = "failed":');
summarize(
  'status = "completed" (expect COLLSCAN)',
  demoTraces.find({ status: 'completed', created_at: { $gte: recentCutoff } }).explain('executionStats'),
);

// --- 3c. Multikey index { 'tool_calls.name': 1 } -----------------------------
banner("3c. Multikey index { 'tool_calls.name': 1 } — tool-failure analytics");
// Drop the 3b partial index first: the status = 'failed' predicate would otherwise
// let the BEFORE plan use it (IXSCAN), so the baseline would not be a real COLLSCAN.
demoTraces.dropIndex('idx_traces_failed_status_created_at');
const multikeyQuery = { 'tool_calls.name': 'exec_shell', status: 'failed' };
const multikeyBefore = summarize('BEFORE (no index)', demoTraces.find(multikeyQuery).explain('executionStats'));
demoTraces.createIndex({ 'tool_calls.name': 1 }, { name: 'idx_traces_tool_calls_name' });
const multikeyAfter = summarize(
  'AFTER idx_traces_tool_calls_name (isMultiKey: true)',
  demoTraces.find(multikeyQuery).hint('idx_traces_tool_calls_name').explain('executionStats'),
);
results.push(compare('multikey', multikeyBefore, multikeyAfter));

// --- 3d. TTL index { created_at: 1 } expireAfterSeconds 30 days -------------
banner('3d. TTL index { created_at: 1 } on raw_logs (expireAfterSeconds: 2592000)');
const ttlCutoff = new Date(nowMs - Math.floor(DEMO_TRACE_COUNT / 20) * 5000);
const ttlQuery = { created_at: { $gte: ttlCutoff } };
const ttlBefore = summarize('BEFORE (no index)', demoLogs.find(ttlQuery).explain('executionStats'));
demoLogs.createIndex(
  { created_at: 1 },
  { name: 'idx_raw_logs_created_at_ttl', expireAfterSeconds: 2592000 },
);
const ttlAfter = summarize('AFTER idx_raw_logs_created_at_ttl', demoLogs.find(ttlQuery).explain('executionStats'));
results.push(compare('ttl', ttlBefore, ttlAfter));
printjson(
  demoLogs
    .getIndexes()
    .filter((idx) => idx.name === 'idx_raw_logs_created_at_ttl')
    .map((idx) => ({ name: idx.name, key: idx.key, expireAfterSeconds: idx.expireAfterSeconds })),
);

banner('Summary');
print(`${results.filter(Boolean).length}/${results.length} index comparisons moved COLLSCAN -> IXSCAN with fewer docs examined`);
printjson(demoTraces.getIndexes().map((idx) => idx.name));

if (KEEP_DEMO) {
  print('CS304_KEEP_DEMO=1 -> keeping cs304_demo_traces / cs304_demo_raw_logs for Compass.');
} else {
  demoTraces.drop();
  demoLogs.drop();
  print('Dropped scratch collections cs304_demo_traces / cs304_demo_raw_logs.');
}
