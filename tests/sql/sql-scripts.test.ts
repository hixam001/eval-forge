import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const SQL_DIR = resolve(process.cwd(), 'db/sql');

function readSql(filename: string): string {
  return readFileSync(resolve(SQL_DIR, filename), 'utf8');
}

describe('SQL DDL, Triggers, Views, Procedures, RBAC, and Seed Scripts', () => {
  it('01_schema.sql defines all 6 tables, constraints, and composite index', () => {
    const schema = readSql('01_schema.sql');

    for (const table of [
      'CREATE TABLE IF NOT EXISTS users',
      'CREATE TABLE IF NOT EXISTS workspaces',
      'CREATE TABLE IF NOT EXISTS models',
      'CREATE TABLE IF NOT EXISTS benchmark_suites',
      'CREATE TABLE IF NOT EXISTS eval_runs',
      'CREATE TABLE IF NOT EXISTS budget_audit_log',
    ]) {
      expect(schema).toContain(table);
    }

    expect(schema).toContain('UNIQUE (username)');
    expect(schema).toContain('UNIQUE (email)');
    expect(schema).toContain('UNIQUE (name)');
    expect(schema).toContain('CHECK (monthly_token_budget >= 0)');
    expect(schema).toContain('CHECK (task_count > 0)');
    expect(schema).toContain('ON eval_runs (workspace_id, status, created_at)');
  });

  it('02_triggers_procs_views.sql defines budget triggers, audit trigger, views, and locked procedure', () => {
    const sql = readSql('02_triggers_procs_views.sql');

    expect(sql).toContain('trg_workspaces_budget_guard');
    expect(sql).toContain('trg_eval_runs_budget_guard');
    expect(sql).toContain('trg_workspaces_budget_audit');
    expect(sql).toContain('CREATE OR REPLACE VIEW v_users_public');
    expect(sql).toMatch(/CREATE OR REPLACE VIEW v_users_public AS[\s\S]*?FROM users/);
    expect(sql).not.toMatch(/CREATE OR REPLACE VIEW v_users_public AS[^;]*?password_hash[^;]*?FROM users/);
    expect(sql).toMatch(
      /CREATE OR REPLACE FUNCTION fn_log_workspace_budget_audit\(\)[\s\S]*?SECURITY DEFINER[\s\S]*?SET search_path = public, pg_temp[\s\S]*?AS \$\$/,
    );
    expect(sql).toMatch(
      /CREATE OR REPLACE PROCEDURE sp_finalize_eval_run\([\s\S]*?SECURITY DEFINER[\s\S]*?SET search_path = public, pg_temp[\s\S]*?AS \$\$/,
    );
    expect(sql).toContain('CREATE MATERIALIZED VIEW mv_suite_leaderboard');
    expect(sql).toContain('CREATE OR REPLACE PROCEDURE sp_finalize_eval_run');
    expect(sql).toContain('FOR UPDATE');
  });

  it('03_rbac.sql defines least-privilege admin, evaluator, and viewer roles via GRANT/REVOKE', () => {
    const rbac = readSql('03_rbac.sql');

    expect(rbac).toContain('evalforge_admin');
    expect(rbac).toContain('evalforge_evaluator');
    expect(rbac).toContain('evalforge_viewer');
    expect(rbac).toContain('REVOKE ALL ON TABLE users FROM evalforge_viewer');
    expect(rbac).toContain('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE');
    expect(rbac).toContain('GRANT SELECT ON');
  });

  it('04_seed.sql seeds users, workspaces, quantized models, suites, and runs', () => {
    const seed = readSql('04_seed.sql');

    expect(seed).toContain('INSERT INTO users');
    expect(seed).toContain('INSERT INTO workspaces');
    expect(seed).toContain('INSERT INTO models');
    expect(seed).toContain('qwen2.5-7b-q4');
    expect(seed).toContain('Q4_K_M');
    expect(seed).toContain('INSERT INTO benchmark_suites');
    expect(seed).toContain('INSERT INTO eval_runs');
    expect(seed).toContain('CALL sp_finalize_eval_run');
    expect(seed).toContain('REFRESH MATERIALIZED VIEW mv_suite_leaderboard');
  });
});
