import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import {
  buildBenchmarkQueries,
  collectPlanStages,
  formatReportTable,
  MIN_TRACE_COUNT,
  parseCliArgs,
  runCli,
  runCs304Verification,
  summarizeExplain,
  type ScenarioId,
  type VerificationReport,
} from '../../scripts/demo/run_cs304_verification.js';

const readDemo = (name: string): string =>
  readFileSync(fileURLToPath(new URL(`../../scripts/demo/${name}`, import.meta.url)), 'utf8');

/** Strip comments so rubric checks only match executable statements. */
const stripSqlComments = (sql: string): string =>
  sql.replace(/\/\*[\s\S]*?\*\//g, '').replace(/--[^\n]*/g, '');
const stripJsComments = (js: string): string =>
  js.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/[^\n]*/gm, '');

describe('CS304 verification runner (mock / dry-run mode)', () => {
  let report: VerificationReport;

  beforeAll(async () => {
    report = await runCs304Verification({ mode: 'mock', env: {} });
  }, 60_000);

  it('executes every Test Plan scenario T1-T8 in order and all pass', () => {
    const ids: ScenarioId[] = ['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'T8'];
    expect(report.scenarios.map((s) => s.id)).toEqual(ids);
    for (const scenario of report.scenarios) {
      expect(scenario.error, `${scenario.id}: ${scenario.error ?? ''}`).toBeUndefined();
      expect(scenario.status, scenario.id).toBe('pass');
      expect(scenario.backend).toBe('mock');
      expect(scenario.expected.length).toBeGreaterThan(0);
    }
    expect(report.layers).toEqual({ sql: 'mock', mongo: 'mock' });
    expect(report.summary).toEqual({ total: 8, passed: 8, failed: 0, ok: true });
  });

  it('T1/T2/T5 report workspace budget, running run and stored-procedure finalization', () => {
    const byId = Object.fromEntries(report.scenarios.map((s) => [s.id, s]));
    expect(byId['T1']?.details).toMatchObject({ monthlyTokenBudget: 500_000, tokensUsed: 0 });
    expect(byId['T2']?.details).toMatchObject({ status: 'running' });
    expect(byId['T5']?.details).toMatchObject({
      status: 'completed',
      tokensUsedBefore: 0,
      tokensUsedAfter: 12_000,
      auditRowsAfter: 1,
      remainingBudget: 488_000,
    });
  });

  it('T3 blocks over-budget start and finalize with BUDGET_EXCEEDED and leaves audit log unchanged', () => {
    const t3 = report.scenarios.find((s) => s.id === 'T3');
    expect(t3?.details).toMatchObject({
      startBlocked: true,
      finalizeBlocked: true,
      auditRowsBefore: 0,
      auditRowsAfter: 0,
      workspaceTokensUsed: 0,
    });
    expect(String(t3?.details['startError'])).toContain('BUDGET_EXCEEDED');
    expect(String(t3?.details['finalizeError'])).toContain('BUDGET_EXCEEDED');
  });

  it('T4/T6/T7 cover nested trace insert, accurate tool-failure counts and viewer denial', () => {
    const byId = Object.fromEntries(report.scenarios.map((s) => [s.id, s]));
    expect(byId['T4']?.details).toMatchObject({ storedRunId: 999_001, toolCalls: 2 });
    expect(byId['T6']?.details['mismatches']).toEqual([]);
    expect(Number(byId['T6']?.details['totalCalls'])).toBeGreaterThan(0);
    expect(byId['T7']?.details).toMatchObject({ updateRejected: true, deleteRejected: true });
    expect(String(byId['T7']?.details['updateError'])).toMatch(/permission/i);
  });

  it('benchmarks 10,000+ traces with COLLSCAN -> IXSCAN on compound, partial, multikey and TTL indexes', () => {
    expect(report.traceCount).toBeGreaterThanOrEqual(MIN_TRACE_COUNT);
    expect(report.benchmarks.map((b) => b.kind)).toEqual(['compound', 'partial', 'multikey', 'ttl']);
    for (const bench of report.benchmarks) {
      expect(bench.before.stage).toBe('COLLSCAN');
      expect(bench.after.stage).toBe('IXSCAN');
      expect(bench.after.indexName).toBe(bench.indexName);
      expect(bench.after.totalDocsExamined).toBeLessThan(bench.before.totalDocsExamined);
      expect(bench.after.nReturned).toBe(bench.before.nReturned);
      expect(bench.after.nReturned).toBeGreaterThan(0);
      expect(bench.improved).toBe(true);
    }
    const compound = report.benchmarks.find((b) => b.kind === 'compound');
    expect(compound?.before.totalDocsExamined).toBe(report.traceCount);
    expect(compound?.after.totalDocsExamined).toBe(report.traceCount / 250);
  });

  it('is deterministic across runs (excluding wall-clock timings)', async () => {
    const second = await runCs304Verification({ mode: 'mock', env: {} });
    const strip = (r: VerificationReport) =>
      JSON.parse(
        JSON.stringify(r, (key, value: unknown) => (key === 'executionTimeMillis' ? 0 : value)),
      ) as unknown;
    expect(strip(second)).toEqual(strip(report));
  }, 60_000);

  it('auto mode falls back to mock when DATABASE_URL / MONGODB_URI are absent; live mode requires them', async () => {
    const auto = await runCs304Verification({ mode: 'auto', env: {} });
    expect(auto.layers).toEqual({ sql: 'mock', mongo: 'mock' });
    await expect(runCs304Verification({ mode: 'live', env: {} })).rejects.toThrow(/DATABASE_URL/);
  }, 60_000);

  it('renders a human-readable table and parses CLI flags', () => {
    const table = formatReportTable(report);
    expect(table).toContain('PASS  T1');
    expect(table).toContain('PASS  T8');
    expect(table).toContain('Summary: 8/8 passed');
    expect(parseCliArgs(['--mode=mock', '--traces=12000', '--out=r.json', '--json'])).toEqual({
      mode: 'mock',
      traceCount: 12_000,
      out: 'r.json',
      json: true,
    });
    expect(parseCliArgs(['--dry-run']).mode).toBe('mock');
    expect(parseCliArgs(['--', '--mode=mock']).mode).toBe('mock');
    expect(() => parseCliArgs(['--traces=500'])).toThrow(/10000/);
    expect(() => parseCliArgs(['--mode=prod'])).toThrow(/invalid --mode/);
  });
});

describe('Live explain() parsing helpers', () => {
  it('extracts IXSCAN + index name from classic and SBE winning plans', () => {
    const classic = summarizeExplain({
      queryPlanner: {
        winningPlan: { stage: 'FETCH', inputStage: { stage: 'IXSCAN', indexName: 'idx_traces_run_id_step' } },
      },
      executionStats: { nReturned: 40, totalDocsExamined: 40, totalKeysExamined: 40, executionTimeMillis: 1 },
    });
    expect(classic).toMatchObject({ stage: 'IXSCAN', indexName: 'idx_traces_run_id_step', totalDocsExamined: 40 });

    const sbe = collectPlanStages({
      queryPlan: { stage: 'FETCH', inputStage: { stage: 'IXSCAN', indexName: 'idx_raw_logs_created_at_ttl' } },
    });
    expect(sbe).toEqual({ stages: ['FETCH', 'IXSCAN'], indexName: 'idx_raw_logs_created_at_ttl' });

    const collscan = summarizeExplain({
      queryPlanner: { winningPlan: { stage: 'SORT', inputStage: { stage: 'COLLSCAN' } } },
      executionStats: { nReturned: 40, totalDocsExamined: 10_000, totalKeysExamined: 0, executionTimeMillis: 6 },
    });
    expect(collscan).toMatchObject({ stage: 'COLLSCAN', indexName: null, totalDocsExamined: 10_000 });
  });

  it('builds index definitions matching db/mongo/01_indexes.mongosh.js', () => {
    const queries = buildBenchmarkQueries([], []);
    expect(queries.map((q) => [q.indexName, q.indexKey])).toEqual([
      ['idx_traces_run_id_step', { run_id: 1, step: 1 }],
      ['idx_traces_failed_status_created_at', { status: 1, created_at: -1 }],
      ['idx_traces_tool_calls_name', { 'tool_calls.name': 1 }],
      ['idx_raw_logs_created_at_ttl', { created_at: 1 }],
    ]);
    expect(queries[1]?.indexOptions).toEqual({ partialFilterExpression: { status: 'failed' } });
    expect(queries[3]?.indexOptions).toEqual({ expireAfterSeconds: 2_592_000 });
  });
});

describe('scripts/demo/sql_cs304_demo.sql rubric coverage', () => {
  const sql = stripSqlComments(readDemo('sql_cs304_demo.sql'));
  const raw = readDemo('sql_cs304_demo.sql');

  it('runs as a single rolled-back psql transaction that tolerates expected errors', () => {
    expect(sql).toMatch(/\\set ON_ERROR_ROLLBACK on/);
    expect(sql).toMatch(/^BEGIN;/m);
    expect(sql).toMatch(/^ROLLBACK;/m);
  });

  it('queries the security view and the leaderboard materialized view', () => {
    expect(sql).toMatch(/SELECT[\s\S]+FROM v_users_public/i);
    expect(sql).toMatch(/information_schema\.columns[\s\S]+v_users_public/i);
    expect(sql).toMatch(/SELECT[\s\S]+FROM mv_suite_leaderboard/i);
    expect(sql).toMatch(/REFRESH MATERIALIZED VIEW mv_suite_leaderboard/i);
  });

  it('demonstrates budget overrun and audit triggers', () => {
    expect(sql).toMatch(/UPDATE workspaces[\s\S]+SET tokens_used\s*=\s*monthly_token_budget \+ 1/i);
    expect(sql).toMatch(/INSERT INTO eval_runs[\s\S]+600000/i);
    expect(sql).toMatch(/set_config\('evalforge\.current_run_id'/i);
    expect(sql).toMatch(/FROM budget_audit_log/i);
    expect(sql).toMatch(/pg_trigger[\s\S]+trg_workspaces_budget_guard/i);
    expect(raw).toContain('trg_workspaces_budget_audit');
    expect(raw).toContain('trg_eval_runs_budget_guard');
  });

  it('compares EXPLAIN plans before and after the composite index', () => {
    expect(sql).toMatch(/DROP INDEX IF EXISTS idx_eval_runs_workspace_status_created/i);
    expect(sql).toMatch(/CREATE INDEX idx_eval_runs_workspace_status_created\s+ON eval_runs \(workspace_id, status, created_at\)/i);
    expect((sql.match(/EXPLAIN \(ANALYZE, BUFFERS/gi) ?? []).length).toBeGreaterThanOrEqual(2);
    expect(sql).toMatch(/generate_series/i);
    expect(sql).toMatch(/ANALYZE eval_runs/i);
    expect(raw).toMatch(/EXPLAIN PLAN FOR/);
    expect(raw).toMatch(/DBMS_XPLAN\.DISPLAY/);
  });

  it('executes sp_finalize_eval_run', () => {
    expect(sql).toMatch(/CALL sp_finalize_eval_run\(/i);
    expect(sql).toMatch(/r\.status, r\.final_score, r\.tokens_consumed/i);
    expect(sql).toMatch(/FROM budget_audit_log[\s\S]+WHERE workspace_id = :demo_ws/i);
  });

  it('shows GRANT / REVOKE with a read-only viewer role that is denied mutations', () => {
    expect(sql).toMatch(/CREATE ROLE cs304_readonly_demo/i);
    expect(sql).toMatch(/GRANT evalforge_viewer TO cs304_readonly_demo/i);
    expect(sql).toMatch(/SET (LOCAL )?ROLE cs304_readonly_demo/i);
    expect(sql).toMatch(/UPDATE workspaces/i);
    expect(sql).toMatch(/DELETE FROM eval_runs/i);
    expect(sql).toMatch(/SELECT password_hash FROM users/i);
    expect(sql).toMatch(/REVOKE SELECT ON eval_runs FROM evalforge_viewer/i);
    expect(sql).toMatch(/GRANT SELECT ON eval_runs TO evalforge_viewer/i);
    expect(sql).toMatch(/has_table_privilege/i);
  });
});

describe('CLI exit codes', () => {
  it('runCli sets exitCode 0 for a passing mock run and 2 when live env is missing', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const previous = process.exitCode;
    const savedDb = process.env['DATABASE_URL'];
    try {
      await runCli(['--mode=mock']);
      expect(process.exitCode).toBe(0);
      expect(String(log.mock.calls[0]?.[0])).toContain('Summary: 8/8 passed');

      delete process.env['DATABASE_URL'];
      await runCli(['--mode=live']);
      expect(process.exitCode).toBe(2);
      expect(String(err.mock.calls[0]?.[0])).toMatch(/DATABASE_URL/);
    } finally {
      if (savedDb !== undefined) process.env['DATABASE_URL'] = savedDb;
      process.exitCode = previous;
    }
  }, 60_000);
});

describe('README.md and docs/evalforge_runbook.md setup + demo commands', () => {
  const docs = ['README.md', 'docs/evalforge_runbook.md'].map((p) => [
    p,
    readFileSync(fileURLToPath(new URL(`../../${p}`, import.meta.url)), 'utf8'),
  ]);

  it.each(docs)('%s documents install, .env, seeding, start, demos and tests', (_path, text) => {
    expect(text).toContain('npm ci');
    expect(text).toContain('cp .env.example .env');
    for (const sqlFile of ['01_schema.sql', '02_triggers_procs_views.sql', '03_rbac.sql', '04_seed.sql']) {
      expect(text).toContain(`db/sql/${sqlFile}`);
    }
    expect(text).toContain('mongosh "$MONGODB_URI" db/mongo/01_indexes.mongosh.js');
    expect(text).toContain('mongosh "$MONGODB_URI" db/mongo/03_seed_10k.mongosh.js');
    expect(text).toContain('src/server/index.ts');
    expect(text).toContain('npm run dev');
    expect(text).toContain('psql "$DATABASE_URL" -f scripts/demo/sql_cs304_demo.sql');
    expect(text).toContain('mongosh "$MONGODB_URI" scripts/demo/mongo_cs304_demo.mongosh.js');
    expect(text).toContain('npx vite-node scripts/demo/cs304_verify.cli.ts -- --mode=mock');
    expect(text).toContain('--mode=live');
    expect(text).toContain('npm run lint && npm run typecheck && npm test');
  });
});

describe('scripts/demo/mongo_cs304_demo.mongosh.js rubric coverage', () => {
  const js = stripJsComments(readDemo('mongo_cs304_demo.mongosh.js'));

  it('demonstrates CRUD: insertOne, find with projection, updateOne with $push, deleteOne', () => {
    expect(js).toMatch(/\.insertOne\(/);
    // mongosh takes the projection document directly as the 2nd find() argument.
    expect(js).toMatch(/\.find\(\s*\{[^)]*\}\s*,\s*\{\s*_id:\s*0\s*,\s*run_id:\s*1/);
    expect(js).not.toMatch(/\.find(?:One)?\([^;]*\{\s*projection:/);
    expect(js).toMatch(/\.updateOne\([\s\S]*?\$push/);
    expect(js).toMatch(/\.deleteOne\(/);
  });

  it('runs $match -> $unwind -> $group -> $facet and $lookup aggregation pipelines', () => {
    const pipeline = js.match(/\$match[\s\S]*?\$unwind[\s\S]*?\$group[\s\S]*?\$facet/);
    expect(pipeline).not.toBeNull();
    expect(js).toMatch(/\$lookup[\s\S]*?from:\s*'raw_logs'/);
    expect(js).toMatch(/\.aggregate\(/);
  });

  it('compares explain("executionStats") before/after compound, partial, multikey and TTL indexes', () => {
    expect((js.match(/explain\('executionStats'\)/g) ?? []).length).toBeGreaterThanOrEqual(8);
    expect(js).toMatch(/COLLSCAN/);
    expect(js).toMatch(/IXSCAN/);
    expect(js).toMatch(/createIndex\(\s*\{\s*run_id: 1, step: 1 \}/);
    expect(js).toMatch(/partialFilterExpression:\s*\{\s*status: 'failed'\s*\}/);
    expect(js).toMatch(/createIndex\(\s*\{\s*'tool_calls\.name': 1 \}/);
    expect(js).toMatch(/expireAfterSeconds:\s*2592000/);
    expect(js).toMatch(/totalDocsExamined/);
    expect(js).toMatch(/isMultiKey|multiKeyPaths/);
    expect(js).toMatch(/10000/);
  });
});
