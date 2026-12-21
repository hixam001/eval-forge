/* global db, print, printjson */
/**
 * EvalForge MongoDB Collections & Indexes Setup
 *
 * Usage:
 *   mongosh "$MONGODB_URI" db/mongo/01_indexes.mongosh.js
 *
 * Defines:
 *   - traces collection indexes:
 *       1. Compound index { run_id: 1, step: 1 } for ordered trace playback
 *       2. Partial index { status: 1, created_at: -1 } with partialFilterExpression { status: "failed" }
 *       3. Multikey index { "tool_calls.name": 1 } for tool-failure analytics
 *   - raw_logs collection indexes:
 *       4. TTL index { created_at: 1 } with expireAfterSeconds: 2592000 (30 days)
 *       5. Diagnostic lookup index { run_id: 1, created_at: 1 }
 */

const existingCollections = db.getCollectionNames();

if (!existingCollections.includes('traces')) {
  db.createCollection('traces');
}

if (!existingCollections.includes('raw_logs')) {
  db.createCollection('raw_logs');
}

// 1. Compound index for ordered trace playback by run_id and step
db.traces.createIndex(
  { run_id: 1, step: 1 },
  { name: 'idx_traces_run_id_step' },
);

// 2. Partial index targeting only failed traces ordered by recency
db.traces.createIndex(
  { status: 1, created_at: -1 },
  {
    name: 'idx_traces_failed_status_created_at',
    partialFilterExpression: { status: 'failed' },
  },
);

// 3. Multikey index on nested tool_calls.name for tool-failure analytics
db.traces.createIndex(
  { 'tool_calls.name': 1 },
  { name: 'idx_traces_tool_calls_name' },
);

// 4. TTL index on raw_logs expiring entries after 30 days (2,592,000 seconds)
db.raw_logs.createIndex(
  { created_at: 1 },
  {
    name: 'idx_raw_logs_created_at_ttl',
    expireAfterSeconds: 2592000,
  },
);

// 5. Supporting index for traces -> raw_logs $lookup diagnostic joins
db.raw_logs.createIndex(
  { run_id: 1, created_at: 1 },
  { name: 'idx_raw_logs_run_id_created_at' },
);

print('EvalForge MongoDB indexes ensured.');
print('--- traces indexes ---');
printjson(db.traces.getIndexes());
print('--- raw_logs indexes ---');
printjson(db.raw_logs.getIndexes());
