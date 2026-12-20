export interface MongoIndexSpec {
  collection: 'traces' | 'raw_logs';
  key: Record<string, 1 | -1>;
  options: {
    name: string;
    partialFilterExpression?: Record<string, unknown>;
    expireAfterSeconds?: number;
  };
}

export const TTL_RAW_LOGS_EXPIRE_AFTER_SECONDS = 2_592_000;

export const LATENCY_BUCKET_BOUNDARIES = [0, 100, 250, 500, 1000, 2500] as const;
export const LATENCY_BUCKET_DEFAULT_LABEL = '2500+' as const;

export const TRACE_INDEX_SPECS: readonly MongoIndexSpec[] = [
  {
    collection: 'traces',
    key: { run_id: 1, step: 1 },
    options: { name: 'idx_traces_run_id_step' },
  },
  {
    collection: 'traces',
    key: { status: 1, created_at: -1 },
    options: {
      name: 'idx_traces_failed_status_created_at',
      partialFilterExpression: { status: 'failed' },
    },
  },
  {
    collection: 'traces',
    key: { 'tool_calls.name': 1 },
    options: { name: 'idx_traces_tool_calls_name' },
  },
] as const;

export const RAW_LOG_INDEX_SPECS: readonly MongoIndexSpec[] = [
  {
    collection: 'raw_logs',
    key: { created_at: 1 },
    options: {
      name: 'idx_raw_logs_created_at_ttl',
      expireAfterSeconds: TTL_RAW_LOGS_EXPIRE_AFTER_SECONDS,
    },
  },
  {
    collection: 'raw_logs',
    key: { run_id: 1, created_at: 1 },
    options: { name: 'idx_raw_logs_run_id_created_at' },
  },
] as const;

export function buildToolFailureAndLatencyPipeline(
  runId?: number,
): Record<string, unknown>[] {
  const matchStage =
    runId !== undefined ? { $match: { run_id: runId } } : { $match: {} };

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
              boundaries: [...LATENCY_BUCKET_BOUNDARIES],
              default: LATENCY_BUCKET_DEFAULT_LABEL,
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

export function buildTraceDiagnosticsLookupPipeline(
  runId: number,
): Record<string, unknown>[] {
  return [
    { $match: { run_id: runId } },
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
