-- ============================================================================
-- EvalForge CS304 Manual SQL Demo (PostgreSQL / psql)
-- File: scripts/demo/sql_cs304_demo.sql
--
-- Walks through every SQL rubric item from docs/evalforge_runbook.md §2:
--   1. Views        - security view (v_users_public) + leaderboard materialized view
--   2. Triggers     - budget overrun enforcement + automatic budget audit log insert
--   3. Indexes      - EXPLAIN before/after the composite index on eval_runs
--   4. Procedure    - sp_finalize_eval_run (score + tokens + audit + MV refresh)
--   5. RBAC         - GRANT / REVOKE with a read-only viewer login denied mutations
--
-- Prerequisites: db/sql/01_schema.sql .. 04_seed.sql loaded.
-- Run as the schema owner (or a superuser such as `postgres`), because the
-- index demo drops/re-creates an index and the RBAC demo creates a role:
--
--   psql "$DATABASE_URL" -f scripts/demo/sql_cs304_demo.sql
--   sudo -u postgres psql -d evalforge -f scripts/demo/sql_cs304_demo.sql
--
-- SAFE TO RE-RUN: everything happens inside ONE transaction that ends with
-- ROLLBACK. ON_ERROR_ROLLBACK wraps each statement in an implicit savepoint,
-- so the *expected* errors (budget overrun, permission denied) are printed
-- and the demo keeps going.
-- ============================================================================

\set ON_ERROR_STOP off
\set ON_ERROR_ROLLBACK on
\pset pager off
\timing on

BEGIN;

\echo ''
\echo '############################################################'
\echo '# 0. Context: seeded rows'
\echo '############################################################'
SELECT
  (SELECT COUNT(*) FROM users)            AS users,
  (SELECT COUNT(*) FROM workspaces)       AS workspaces,
  (SELECT COUNT(*) FROM models)           AS models,
  (SELECT COUNT(*) FROM benchmark_suites) AS suites,
  (SELECT COUNT(*) FROM eval_runs)        AS eval_runs,
  (SELECT COUNT(*) FROM budget_audit_log) AS audit_rows;

-- Demo fixtures: an admin owner, one model and one suite (captured via \gset)
SELECT user_id AS demo_owner
  FROM users
 WHERE role = 'admin'
 ORDER BY user_id
 LIMIT 1 \gset
SELECT MIN(model_id) AS demo_model FROM models \gset
SELECT MIN(suite_id) AS demo_suite FROM benchmark_suites \gset

-- A small-budget workspace used by the trigger / procedure demos
INSERT INTO workspaces (name, owner_id, monthly_token_budget)
VALUES ('CS304 Demo Workspace', :demo_owner, 50000)
RETURNING workspace_id AS demo_ws \gset

INSERT INTO eval_runs (workspace_id, model_id, suite_id, initiated_by, status, tokens_consumed)
VALUES (:demo_ws, :demo_model, :demo_suite, :demo_owner, 'running', 0)
RETURNING run_id AS demo_run \gset

\echo 'Demo workspace id =' :demo_ws ', demo run id =' :demo_run

\echo ''
\echo '############################################################'
\echo '# 1a. VIEW: v_users_public security view (password_hash hidden)'
\echo '############################################################'
SELECT user_id, username, email, role, created_at
  FROM v_users_public
 ORDER BY user_id;

\echo 'Columns exposed by v_users_public (no password_hash):'
SELECT column_name, data_type
  FROM information_schema.columns
 WHERE table_name = 'v_users_public'
 ORDER BY ordinal_position;

\echo 'Columns on the base table users (password_hash present):'
SELECT column_name
  FROM information_schema.columns
 WHERE table_name = 'users'
 ORDER BY ordinal_position;

\echo ''
\echo '############################################################'
\echo '# 1b. MATERIALIZED VIEW: mv_suite_leaderboard'
\echo '############################################################'
SELECT suite_id, suite_name, rank_position, model_name, avg_score, runs
  FROM mv_suite_leaderboard
 ORDER BY suite_id, rank_position, model_name;

SELECT matviewname, ispopulated
  FROM pg_matviews
 WHERE matviewname = 'mv_suite_leaderboard';

\echo ''
\echo '############################################################'
\echo '# 2. TRIGGERS: budget enforcement + audit log'
\echo '############################################################'
SELECT tgname AS trigger_name, tgrelid::regclass AS on_table
  FROM pg_trigger
 WHERE NOT tgisinternal
   AND tgname IN ('trg_workspaces_budget_guard', 'trg_eval_runs_budget_guard', 'trg_workspaces_budget_audit')
 ORDER BY tgname;

SELECT COUNT(*) AS audit_rows_before
  FROM budget_audit_log
 WHERE workspace_id = :demo_ws;

\echo '--> EXPECTED ERROR (trg_workspaces_budget_guard): BUDGET_EXCEEDED'
UPDATE workspaces
   SET tokens_used = monthly_token_budget + 1
 WHERE workspace_id = :demo_ws;

\echo '--> EXPECTED ERROR (trg_eval_runs_budget_guard): BUDGET_EXCEEDED for 600000 tokens'
INSERT INTO eval_runs (workspace_id, model_id, suite_id, initiated_by, status, tokens_consumed)
VALUES (:demo_ws, :demo_model, :demo_suite, :demo_owner, 'running', 600000);

\echo 'Audit log is unchanged after the blocked attempts:'
SELECT COUNT(*) AS audit_rows_after_blocked
  FROM budget_audit_log
 WHERE workspace_id = :demo_ws;

\echo '--> Valid token update fires trg_workspaces_budget_audit (AFTER UPDATE):'
SELECT set_config('evalforge.current_run_id', :'demo_run', true);
UPDATE workspaces
   SET tokens_used = tokens_used + 1500
 WHERE workspace_id = :demo_ws;

SELECT audit_id, workspace_id, run_id, old_tokens_used, new_tokens_used, changed_at
  FROM budget_audit_log
 WHERE workspace_id = :demo_ws
 ORDER BY audit_id DESC
 LIMIT 5;

\echo ''
\echo '############################################################'
\echo '# 3. INDEXES & EXPLAIN: composite (workspace_id, status, created_at)'
\echo '############################################################'
-- Bulk load 50 workspaces x 400 runs = 20,000 eval_runs so the planner has
-- a realistic table to choose between Seq Scan and Index Scan.
INSERT INTO workspaces (name, owner_id, monthly_token_budget)
SELECT 'CS304 Bench Workspace ' || g, :demo_owner, 1000000
  FROM generate_series(1, 50) AS g;

INSERT INTO eval_runs (workspace_id, model_id, suite_id, initiated_by, status, tokens_consumed, created_at)
SELECT w.workspace_id,
       :demo_model,
       :demo_suite,
       :demo_owner,
       (ARRAY['running', 'completed', 'failed'])[1 + (g % 3)],
       0,
       CURRENT_TIMESTAMP - make_interval(mins => g)
  FROM (SELECT workspace_id
          FROM workspaces
         WHERE name LIKE 'CS304 Bench Workspace %') AS w
  CROSS JOIN generate_series(1, 400) AS g;

SELECT MIN(workspace_id) AS bench_ws
  FROM workspaces
 WHERE name LIKE 'CS304 Bench Workspace %' \gset

ANALYZE eval_runs;
SELECT COUNT(*) AS eval_runs_total FROM eval_runs;

\echo '--- BEFORE: composite index dropped (expect Seq Scan, high cost) ---'
DROP INDEX IF EXISTS idx_eval_runs_workspace_status_created;

EXPLAIN (ANALYZE, BUFFERS, COSTS)
SELECT run_id, status, created_at
  FROM eval_runs
 WHERE workspace_id = :bench_ws
   AND status = 'running'
 ORDER BY created_at DESC
 LIMIT 20;

\echo '--- AFTER: composite index re-created (expect Index Scan, lower cost) ---'
CREATE INDEX idx_eval_runs_workspace_status_created
  ON eval_runs (workspace_id, status, created_at);
ANALYZE eval_runs;

EXPLAIN (ANALYZE, BUFFERS, COSTS)
SELECT run_id, status, created_at
  FROM eval_runs
 WHERE workspace_id = :bench_ws
   AND status = 'running'
 ORDER BY created_at DESC
 LIMIT 20;

/*
  Oracle equivalent (EXPLAIN PLAN) for the same before/after comparison:

    EXPLAIN PLAN FOR
      SELECT run_id, status, created_at
        FROM eval_runs
       WHERE workspace_id = :bench_ws AND status = 'running'
       ORDER BY created_at DESC
       FETCH FIRST 20 ROWS ONLY;
    SELECT * FROM TABLE(DBMS_XPLAN.DISPLAY);

    -- TABLE ACCESS FULL before; INDEX RANGE SCAN DESCENDING after
    CREATE INDEX idx_eval_runs_workspace_status_created
      ON eval_runs (workspace_id, status, created_at);
*/

\echo ''
\echo '############################################################'
\echo '# 4. STORED PROCEDURE: sp_finalize_eval_run'
\echo '############################################################'
SELECT w.workspace_id, w.tokens_used, w.monthly_token_budget,
       r.run_id, r.status, r.final_score, r.tokens_consumed
  FROM workspaces w
  JOIN eval_runs r ON r.workspace_id = w.workspace_id
 WHERE r.run_id = :demo_run;

-- Finalize: score 0.9250, 12000 tokens, 380 ms avg latency. INOUT returns remaining budget.
CALL sp_finalize_eval_run(:demo_run, 0.9250, 12000, 380, NULL);

\echo 'After finalize: status = completed, tokens_used incremented, audit row added'
SELECT w.workspace_id, w.tokens_used, w.monthly_token_budget,
       r.run_id, r.status, r.final_score, r.tokens_consumed, r.avg_latency_ms
  FROM workspaces w
  JOIN eval_runs r ON r.workspace_id = w.workspace_id
 WHERE r.run_id = :demo_run;

SELECT audit_id, run_id, old_tokens_used, new_tokens_used
  FROM budget_audit_log
 WHERE workspace_id = :demo_ws
 ORDER BY audit_id DESC
 LIMIT 3;

\echo '--> EXPECTED ERROR: RUN_ALREADY_FINALIZED (procedure is not re-entrant)'
CALL sp_finalize_eval_run(:demo_run, 0.5000, 10, 10, NULL);

\echo '--> EXPECTED ERROR: BUDGET_EXCEEDED via procedure on a new run'
INSERT INTO eval_runs (workspace_id, model_id, suite_id, initiated_by, status, tokens_consumed)
VALUES (:demo_ws, :demo_model, :demo_suite, :demo_owner, 'running', 0)
RETURNING run_id AS demo_run_over \gset
CALL sp_finalize_eval_run(:demo_run_over, 0.5000, 600000, 100, NULL);

\echo 'Leaderboard now includes the finalized run (procedure refreshes the MV):'
REFRESH MATERIALIZED VIEW mv_suite_leaderboard;
SELECT suite_id, rank_position, model_name, avg_score, runs
  FROM mv_suite_leaderboard
 WHERE suite_id = :demo_suite
 ORDER BY rank_position;

\echo ''
\echo '############################################################'
\echo '# 5. RBAC: GRANT / REVOKE with a read-only viewer login'
\echo '############################################################'
CREATE ROLE cs304_readonly_demo LOGIN;
GRANT evalforge_viewer TO cs304_readonly_demo;
-- Allow this session to impersonate the demo role (creator holds ADMIN OPTION)
GRANT cs304_readonly_demo TO CURRENT_USER;

SELECT has_table_privilege('cs304_readonly_demo', 'eval_runs', 'SELECT')  AS can_select_runs,
       has_table_privilege('cs304_readonly_demo', 'workspaces', 'UPDATE') AS can_update_workspaces,
       has_table_privilege('cs304_readonly_demo', 'eval_runs', 'DELETE')  AS can_delete_runs,
       has_table_privilege('cs304_readonly_demo', 'users', 'SELECT')      AS can_read_users_table;

SET LOCAL ROLE cs304_readonly_demo;
SELECT current_user AS acting_as;

\echo 'Viewer CAN read analytics:'
SELECT run_id, status FROM eval_runs WHERE run_id = :demo_run;
SELECT username, role FROM v_users_public ORDER BY user_id LIMIT 3;

\echo '--> EXPECTED ERROR: permission denied for table workspaces (UPDATE)'
UPDATE workspaces SET name = 'tampered' WHERE workspace_id = :demo_ws;

\echo '--> EXPECTED ERROR: permission denied for table eval_runs (DELETE)'
DELETE FROM eval_runs WHERE run_id = :demo_run;

\echo '--> EXPECTED ERROR: permission denied for table users (password_hash hidden)'
SELECT password_hash FROM users LIMIT 1;

\echo '--> EXPECTED ERROR: permission denied for procedure sp_finalize_eval_run'
CALL sp_finalize_eval_run(:demo_run_over, 0.5000, 10, 10, NULL);

RESET ROLE;

\echo '--- REVOKE SELECT on eval_runs from the viewer group role ---'
REVOKE SELECT ON eval_runs FROM evalforge_viewer;
SELECT has_table_privilege('cs304_readonly_demo', 'eval_runs', 'SELECT') AS can_select_after_revoke;

SET LOCAL ROLE cs304_readonly_demo;
\echo '--> EXPECTED ERROR: permission denied for table eval_runs (SELECT revoked)'
SELECT COUNT(*) FROM eval_runs;
RESET ROLE;

\echo '--- GRANT SELECT back (restores 03_rbac.sql state) ---'
GRANT SELECT ON eval_runs TO evalforge_viewer;
SELECT has_table_privilege('cs304_readonly_demo', 'eval_runs', 'SELECT') AS can_select_after_grant;

\echo ''
\echo '############################################################'
\echo '# Done. Rolling back every demo change (role, rows, index swap).'
\echo '# Replace ROLLBACK with COMMIT to keep the demo data.'
\echo '############################################################'
ROLLBACK;
