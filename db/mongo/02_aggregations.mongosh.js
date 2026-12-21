/* global db, print, printjson, process */
/**
 * EvalForge MongoDB Aggregation Pipelines
 *
 * Usage:
 *   mongosh "$MONGODB_URI" db/mongo/02_aggregations.mongosh.js
 *   EVALFORGE_RUN_ID=101 mongosh "$MONGODB_URI" db/mongo/02_aggregations.mongosh.js
 *
 * Defines:
 *   1. Tool-failure & latency distribution pipeline:
 *      $match -> $unwind -> $group -> $facet (with $bucket latency distribution)
 *   2. Traces-to-raw_logs $lookup diagnostic pipeline
 */

const LATENCY_BUCKET_BOUNDARIES = [0, 100, 250, 500, 1000, 2500];

/**
 * Builds the $match -> $unwind -> $group -> $facet pipeline returning:
 * - tools: per-tool call count, failure count, and average latency in ms
 * - latencyBuckets: per-tool-call latency histogram via $bucket
 */
function buildToolFailureAndLatencyPipeline(runId) {
  const matchStage =
    typeof runId === 'number' && Number.isInteger(runId) && runId > 0
      ? { $match: { run_id: runId } }
      : { $match: {} };

  return [
    matchStage,
    { $unwind: '$tool_calls' },
    {
      $group: {
        _id: '$tool_calls.name',
        calls: { $sum: 1 },
        failures: {
          $sum: {
            $cond: [{ $ne: ['$tool_calls.status', 'ok'] }, 1, 0],
          },
        },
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
              avgLatencyMs: { $round: ['$avgLatencyMs', 2] },
            },
          },
          { $sort: { failures: -1, calls: -1, name: 1 } },
        ],
        latencyBuckets: [
          { $unwind: '$latencies' },
          {
            $bucket: {
              groupBy: '$latencies',
              boundaries: LATENCY_BUCKET_BOUNDARIES,
              default: '2500+',
              output: {
                count: { $sum: 1 },
              },
            },
          },
          {
            $project: {
              _id: 0,
              bucket: '$_id',
              count: 1,
            },
          },
        ],
      },
    },
  ];
}

/**
 * Builds the traces -> raw_logs $lookup diagnostic pipeline ordered by step.
 */
function buildTraceDiagnosticsLookupPipeline(runId) {
  const matchStage =
    typeof runId === 'number' && Number.isInteger(runId) && runId > 0
      ? { $match: { run_id: runId } }
      : { $match: { status: 'failed' } };

  return [
    matchStage,
    { $sort: { run_id: 1, step: 1 } },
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
        _id: 1,
        run_id: 1,
        workspace_id: 1,
        model_name: 1,
        step: 1,
        status: 1,
        prompt: 1,
        response: 1,
        tokens_used: 1,
        latency_ms: 1,
        tool_calls: 1,
        metadata: 1,
        created_at: 1,
        raw_logs: 1,
      },
    },
  ];
}

const envRunId =
  typeof process !== 'undefined' && process.env && process.env.EVALFORGE_RUN_ID
    ? Number(process.env.EVALFORGE_RUN_ID)
    : 101;
const targetRunId = Number.isInteger(envRunId) && envRunId > 0 ? envRunId : 101;

print(`Running tool-failure & latency aggregation for run_id=${targetRunId}...`);
const analyticsResult = db.traces
  .aggregate(buildToolFailureAndLatencyPipeline(targetRunId))
  .toArray();
printjson(analyticsResult);

print(`Running traces -> raw_logs $lookup diagnostic pipeline for run_id=${targetRunId}...`);
const diagnosticsResult = db.traces
  .aggregate(buildTraceDiagnosticsLookupPipeline(targetRunId))
  .toArray();
printjson(diagnosticsResult.slice(0, 5));

print('--- Execution stats (verify IXSCAN vs COLLSCAN on run_id + step) ---');
const explainStats = db.traces
  .find({ run_id: targetRunId })
  .sort({ step: 1 })
  .explain('executionStats');
printjson({
  winningPlan: explainStats.queryPlanner && explainStats.queryPlanner.winningPlan,
  executionTimeMillis: explainStats.executionStats && explainStats.executionStats.executionTimeMillis,
  totalDocsExamined: explainStats.executionStats && explainStats.executionStats.totalDocsExamined,
  totalKeysExamined: explainStats.executionStats && explainStats.executionStats.totalKeysExamined,
});
