import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildToolFailureAndLatencyPipeline,
  buildTraceDiagnosticsLookupPipeline,
  LATENCY_BUCKET_BOUNDARIES,
  RAW_LOG_INDEX_SPECS,
  TRACE_INDEX_SPECS,
  TTL_RAW_LOGS_EXPIRE_AFTER_SECONDS,
} from '../../src/server/db/mongo/index.js';

const MONGO_DIR = resolve(process.cwd(), 'db/mongo');

function readMongoScript(filename: string): string {
  return readFileSync(resolve(MONGO_DIR, filename), 'utf8');
}

describe('MongoDB Index, Aggregation, and Seed Scripts', () => {
  it('01_indexes.mongosh.js defines compound, partial, multikey, and 30-day TTL indexes', () => {
    const script = readMongoScript('01_indexes.mongosh.js');

    // Compound index on traces
    expect(script).toContain('db.traces.createIndex');
    expect(script).toMatch(/run_id\s*:\s*1\s*,\s*step\s*:\s*1/);

    // Partial index on failed traces
    expect(script).toMatch(/status\s*:\s*1\s*,\s*created_at\s*:\s*-1/);
    expect(script).toContain('partialFilterExpression');
    expect(script).toMatch(/status\s*:\s*['"]failed['"]/);

    // Multikey index on nested tool_calls.name
    expect(script).toMatch(/['"]tool_calls\.name['"]\s*:\s*1/);

    // TTL index on raw_logs (30 days = 2,592,000 seconds)
    expect(script).toContain('db.raw_logs.createIndex');
    expect(script).toMatch(/created_at\s*:\s*1/);
    expect(script).toMatch(/expireAfterSeconds\s*:\s*2592000/);
  });

  it('02_aggregations.mongosh.js defines $match -> $unwind -> $group -> $facet + $bucket and $lookup pipelines', () => {
    const script = readMongoScript('02_aggregations.mongosh.js');

    const matchIdx = script.indexOf('$match');
    const unwindIdx = script.indexOf('$unwind');
    const groupIdx = script.indexOf('$group');
    const facetIdx = script.indexOf('$facet');
    const bucketIdx = script.indexOf('$bucket');

    expect(matchIdx).toBeGreaterThan(-1);
    expect(unwindIdx).toBeGreaterThan(matchIdx);
    expect(groupIdx).toBeGreaterThan(unwindIdx);
    expect(facetIdx).toBeGreaterThan(groupIdx);
    expect(bucketIdx).toBeGreaterThan(facetIdx);

    // traces -> raw_logs $lookup diagnostic pipeline
    expect(script).toContain('$lookup');
    expect(script).toMatch(/from\s*:\s*['"]raw_logs['"]/);
    expect(script).toMatch(/localField\s*:\s*['"]run_id['"]/);
    expect(script).toMatch(/foreignField\s*:\s*['"]run_id['"]/);
  });

  it('03_seed_10k.mongosh.js deterministically seeds >=10,000 traces and sample raw_logs', () => {
    const script = readMongoScript('03_seed_10k.mongosh.js');

    expect(script).toContain('10000');
    expect(script).toContain('db.traces.insertMany');
    expect(script).toContain('db.raw_logs.insertMany');
    expect(script).toContain('tool_calls');
    expect(script).toContain('createSeededRng');
  });

  it('exports canonical index specs and pipeline builders matching the data model', () => {
    expect(TTL_RAW_LOGS_EXPIRE_AFTER_SECONDS).toBe(2_592_000);

    const compoundSpec = TRACE_INDEX_SPECS.find(
      (spec) => spec.key['run_id'] === 1 && spec.key['step'] === 1,
    );
    expect(compoundSpec).toBeDefined();

    const partialSpec = TRACE_INDEX_SPECS.find(
      (spec) =>
        spec.key['status'] === 1 &&
        spec.key['created_at'] === -1 &&
        spec.options.partialFilterExpression?.['status'] === 'failed',
    );
    expect(partialSpec).toBeDefined();

    const multikeySpec = TRACE_INDEX_SPECS.find(
      (spec) => spec.key['tool_calls.name'] === 1,
    );
    expect(multikeySpec).toBeDefined();

    const ttlSpec = RAW_LOG_INDEX_SPECS.find(
      (spec) =>
        spec.key['created_at'] === 1 &&
        spec.options.expireAfterSeconds === 2_592_000,
    );
    expect(ttlSpec).toBeDefined();

    const analyticsPipeline = buildToolFailureAndLatencyPipeline(101);
    expect(analyticsPipeline.map((stage) => Object.keys(stage)[0])).toEqual([
      '$match',
      '$unwind',
      '$group',
      '$facet',
    ]);
    expect(LATENCY_BUCKET_BOUNDARIES).toEqual([0, 100, 250, 500, 1000, 2500]);

    const lookupPipeline = buildTraceDiagnosticsLookupPipeline(101);
    expect(lookupPipeline.some((stage) => '$lookup' in stage)).toBe(true);
  });
});
