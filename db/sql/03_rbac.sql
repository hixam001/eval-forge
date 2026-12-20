-- ============================================================================
-- EvalForge Least-Privilege RBAC Role Definitions & Grants (PostgreSQL)
-- File: db/sql/03_rbac.sql
-- ============================================================================

BEGIN;

-- Create roles idempotently (NOLOGIN group roles; login users can inherit them)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'evalforge_admin') THEN
    CREATE ROLE evalforge_admin NOLOGIN;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'evalforge_evaluator') THEN
    CREATE ROLE evalforge_evaluator NOLOGIN;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'evalforge_viewer') THEN
    CREATE ROLE evalforge_viewer NOLOGIN;
  END IF;
END;
$$;

-- Lock down default PUBLIC privileges
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC;
REVOKE ALL ON ALL PROCEDURES IN SCHEMA public FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC;

-- ----------------------------------------------------------------------------
-- 1. Admin Role: full control over schema objects
-- ----------------------------------------------------------------------------
GRANT USAGE ON SCHEMA public TO evalforge_admin;
GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO evalforge_admin;
GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO evalforge_admin;
GRANT EXECUTE ON PROCEDURE sp_finalize_eval_run(INTEGER, NUMERIC, INTEGER, INTEGER, INTEGER)
  TO evalforge_admin;

-- ----------------------------------------------------------------------------
-- 2. Evaluator Role: create workspaces, launch & finalize runs, read analytics
--    - Cannot read users.password_hash (must use v_users_public)
--    - Cannot delete rows or mutate models/benchmark_suites/audit logs directly
-- ----------------------------------------------------------------------------
GRANT USAGE ON SCHEMA public TO evalforge_evaluator;

REVOKE ALL ON TABLE users FROM evalforge_evaluator;
REVOKE DELETE, TRUNCATE ON TABLE workspaces, models, benchmark_suites, eval_runs, budget_audit_log
  FROM evalforge_evaluator;

GRANT SELECT ON v_users_public TO evalforge_evaluator;
GRANT SELECT ON models, benchmark_suites, budget_audit_log, mv_suite_leaderboard
  TO evalforge_evaluator;
GRANT SELECT, INSERT, UPDATE ON workspaces, eval_runs
  TO evalforge_evaluator;

GRANT USAGE, SELECT ON SEQUENCE
  workspaces_workspace_id_seq,
  eval_runs_run_id_seq,
  budget_audit_log_audit_id_seq
  TO evalforge_evaluator;

GRANT EXECUTE ON PROCEDURE sp_finalize_eval_run(INTEGER, NUMERIC, INTEGER, INTEGER, INTEGER)
  TO evalforge_evaluator;

-- ----------------------------------------------------------------------------
-- 3. Viewer Role: strictly read-only analytical access
--    - Cannot read users.password_hash (must use v_users_public)
--    - Explicitly revoked from INSERT, UPDATE, DELETE, TRUNCATE, and procedure execution
-- ----------------------------------------------------------------------------
GRANT USAGE ON SCHEMA public TO evalforge_viewer;

REVOKE ALL ON TABLE users FROM evalforge_viewer;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE
  workspaces, models, benchmark_suites, eval_runs, budget_audit_log
  FROM evalforge_viewer;
REVOKE EXECUTE ON PROCEDURE sp_finalize_eval_run(INTEGER, NUMERIC, INTEGER, INTEGER, INTEGER)
  FROM evalforge_viewer;

GRANT SELECT ON
  v_users_public,
  workspaces,
  models,
  benchmark_suites,
  eval_runs,
  budget_audit_log,
  mv_suite_leaderboard
  TO evalforge_viewer;

COMMIT;
