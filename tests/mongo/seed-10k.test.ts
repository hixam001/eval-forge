import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SEED_TRACE_COUNT,
  generateSyntheticSeedDataset,
  seedRepositoryWithSyntheticData,
} from '../../db/mongo/03_seed_10k.js';
import { InMemoryTraceRepository } from '../../src/server/db/mongo/index.js';

describe('Deterministic 10,000+ MongoDB Synthetic Seed Generator', () => {
  it('deterministically generates >=10,000 variable-schema trace documents with nested tool_calls and sample raw_logs', () => {
    const first = generateSyntheticSeedDataset();
    const second = generateSyntheticSeedDataset();

    expect(first.traces.length).toBeGreaterThanOrEqual(10_000);
    expect(first.traces.length).toBe(DEFAULT_SEED_TRACE_COUNT);
    expect(first.rawLogs.length).toBeGreaterThan(0);

    // Determinism check across independent runs with default seed
    expect(first.traces[0]).toEqual(second.traces[0]);
    expect(first.traces[5000]).toEqual(second.traces[5000]);
    expect(first.traces[first.traces.length - 1]).toEqual(
      second.traces[second.traces.length - 1],
    );
    expect(first.rawLogs[0]).toEqual(second.rawLogs[0]);

    // Verify nested tool_calls arrays and variable-schema metadata
    const statuses = new Set<string>();
    const metadataKeys = new Set<string>();
    let totalToolCalls = 0;

    for (const doc of first.traces) {
      statuses.add(doc.status);
      expect(doc.tool_calls.length).toBeGreaterThanOrEqual(1);
      totalToolCalls += doc.tool_calls.length;
      if (doc.metadata) {
        for (const key of Object.keys(doc.metadata)) {
          metadataKeys.add(key);
        }
      }
    }

    expect(statuses.has('completed')).toBe(true);
    expect(statuses.has('failed')).toBe(true);
    expect(statuses.has('running')).toBe(true);
    expect(totalToolCalls).toBeGreaterThan(10_000);

    // Variable schema: different traces carry distinct optional metadata keys
    expect(metadataKeys.has('quantization')).toBe(true);
    expect(metadataKeys.has('agent_role')).toBe(true);
    expect(metadataKeys.has('retry_count')).toBe(true);
    expect(metadataKeys.has('gpu_layers')).toBe(true);
    expect(metadataKeys.has('error_code')).toBe(true);
  });

  it('bulk seeds 10,000+ traces and raw_logs into InMemoryTraceRepository and supports indexed/analytics queries', async () => {
    const repo = new InMemoryTraceRepository();
    const result = await seedRepositoryWithSyntheticData(repo);

    expect(result.tracesInserted).toBeGreaterThanOrEqual(10_000);
    expect(result.rawLogsInserted).toBeGreaterThan(0);
    expect(repo.getTotalTraceCount()).toBe(result.tracesInserted);
    expect(repo.getTotalRawLogCount()).toBe(result.rawLogsInserted);

    // Verify step ordering for seeded run 101
    const run101Traces = await repo.listTracesByRunId(101);
    expect(run101Traces.length).toBeGreaterThan(1);
    for (let i = 1; i < run101Traces.length; i += 1) {
      const prev = run101Traces[i - 1];
      const curr = run101Traces[i];
      expect(prev).toBeDefined();
      expect(curr).toBeDefined();
      if (prev && curr) {
        expect(curr.step).toBeGreaterThan(prev.step);
      }
    }

    // Verify global tool-failure & latency bucket aggregation across all 10K+ traces
    const analytics = await repo.getToolFailureAndLatencyAnalytics();
    expect(analytics.tools.length).toBeGreaterThan(0);
    expect(analytics.latencyBuckets.length).toBe(6);
    const totalBucketCalls = analytics.latencyBuckets.reduce(
      (sum, bucket) => sum + bucket.count,
      0,
    );
    const totalToolCalls = analytics.tools.reduce(
      (sum, tool) => sum + tool.calls,
      0,
    );
    expect(totalBucketCalls).toBe(totalToolCalls);
  });
});
