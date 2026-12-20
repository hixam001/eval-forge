-- ============================================================================
-- EvalForge Representative Seed Data (PostgreSQL)
-- File: db/sql/04_seed.sql
-- ============================================================================

BEGIN;

-- 1. Seed Users (passwords are representative Argon2id hashes, never plaintext)
INSERT INTO users (user_id, username, email, password_hash, role)
VALUES
  (1, 'admin_dev',   'admin@evalforge.local',     '$argon2id$v=19$m=65536,t=3,p=1$c2VlZGFkbWlu$8c7b3b7e5f2a9e0f1d2c3b4a5e6f7a8b', 'admin'),
  (2, 'eval_runner', 'evaluator@evalforge.local', '$argon2id$v=19$m=65536,t=3,p=1$c2VlZGV2YWw$4a5b6c7d8e9f0a1b2c3d4e5f6a7b8c9d', 'evaluator'),
  (3, 'ta_reviewer', 'viewer@evalforge.local',    '$argon2id$v=19$m=65536,t=3,p=1$c2VlZHZpZXc$1f2e3d4c5b6a79887766554433221100', 'viewer')
ON CONFLICT (username) DO NOTHING;

-- 2. Seed Workspaces
INSERT INTO workspaces (workspace_id, name, owner_id, monthly_token_budget, tokens_used)
VALUES
  (1, 'Local LLM Arena',      1, 500000, 0),
  (2, 'Agent Tooling Sandbox', 2, 250000, 0)
ON CONFLICT (workspace_id) DO NOTHING;

-- 3. Seed Quantized Local Models
INSERT INTO models (model_id, name, provider, quantization, cost_per_1k_tokens)
VALUES
  (1, 'qwen2.5-7b-q4',      'ollama',    'Q4_K_M', 0.0000),
  (2, 'llama3.1-8b-q4',     'ollama',    'Q4_K_M', 0.0000),
  (3, 'deepseek-r1-14b-q5', 'llama.cpp', 'Q5_K_M', 0.0000),
  (4, 'mistral-nemo-12b',   'vllm',      'FP16',   0.0002)
ON CONFLICT (name) DO NOTHING;

-- 4. Seed Benchmark Suites
INSERT INTO benchmark_suites (suite_id, name, category, task_count)
VALUES
  (1, 'HumanEval-Local-Mini',   'coding',    40),
  (2, 'AgentTool-Debug-v1',     'tool_use',  25),
  (3, 'GSM8K-Reasoning-Subset', 'reasoning', 50),
  (4, 'DocRAG-Faithfulness',    'rag',       30)
ON CONFLICT (name) DO NOTHING;

-- 5. Seed Initial Eval Runs (started as running, then finalized via sp_finalize_eval_run)
INSERT INTO eval_runs (run_id, workspace_id, model_id, suite_id, initiated_by, status, tokens_consumed)
VALUES
  (101, 1, 1, 2, 2, 'running', 0),
  (102, 1, 2, 2, 2, 'running', 0),
  (103, 1, 3, 1, 1, 'running', 0),
  (104, 2, 1, 1, 2, 'running', 0)
ON CONFLICT (run_id) DO NOTHING;

-- Finalize runs 101, 102, 103 via stored procedure (populates budget_audit_log & leaderboard)
DO $$
DECLARE
  v_remaining INTEGER;
BEGIN
  IF EXISTS (SELECT 1 FROM eval_runs WHERE run_id = 101 AND status = 'running') THEN
    CALL sp_finalize_eval_run(101, 0.8750, 11400, 420, v_remaining);
  END IF;

  IF EXISTS (SELECT 1 FROM eval_runs WHERE run_id = 102 AND status = 'running') THEN
    CALL sp_finalize_eval_run(102, 0.8125, 13800, 495, v_remaining);
  END IF;

  IF EXISTS (SELECT 1 FROM eval_runs WHERE run_id = 103 AND status = 'running') THEN
    CALL sp_finalize_eval_run(103, 0.9100, 18200, 610, v_remaining);
  END IF;
END;
$$;

-- Synchronize identity sequences after explicit ID inserts
SELECT setval(pg_get_serial_sequence('users', 'user_id'), COALESCE((SELECT MAX(user_id) FROM users), 1));
SELECT setval(pg_get_serial_sequence('workspaces', 'workspace_id'), COALESCE((SELECT MAX(workspace_id) FROM workspaces), 1));
SELECT setval(pg_get_serial_sequence('models', 'model_id'), COALESCE((SELECT MAX(model_id) FROM models), 1));
SELECT setval(pg_get_serial_sequence('benchmark_suites', 'suite_id'), COALESCE((SELECT MAX(suite_id) FROM benchmark_suites), 1));
SELECT setval(pg_get_serial_sequence('eval_runs', 'run_id'), COALESCE((SELECT MAX(run_id) FROM eval_runs), 1));
SELECT setval(pg_get_serial_sequence('budget_audit_log', 'audit_id'), COALESCE((SELECT MAX(audit_id) FROM budget_audit_log), 1));

REFRESH MATERIALIZED VIEW mv_suite_leaderboard;

COMMIT;
