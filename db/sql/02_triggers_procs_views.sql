-- ============================================================================
-- EvalForge Triggers, Security & Leaderboard Views, and Stored Procedures
-- File: db/sql/02_triggers_procs_views.sql
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. Budget Overrun Enforcement Triggers
--    Blocks inserts/updates when tokens_used + requested_tokens > monthly_token_budget
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION fn_enforce_workspace_budget()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.tokens_used > NEW.monthly_token_budget THEN
    RAISE EXCEPTION
      'BUDGET_EXCEEDED: workspace % tokens_used (%) exceeds monthly_token_budget (%)',
      NEW.workspace_id, NEW.tokens_used, NEW.monthly_token_budget
      USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_workspaces_budget_guard ON workspaces;
CREATE TRIGGER trg_workspaces_budget_guard
  BEFORE INSERT OR UPDATE OF tokens_used, monthly_token_budget
  ON workspaces
  FOR EACH ROW
  EXECUTE FUNCTION fn_enforce_workspace_budget();

CREATE OR REPLACE FUNCTION fn_enforce_eval_run_budget()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_tokens_used          INTEGER;
  v_monthly_token_budget INTEGER;
  v_requested_tokens     INTEGER;
BEGIN
  SELECT w.tokens_used, w.monthly_token_budget
    INTO v_tokens_used, v_monthly_token_budget
    FROM workspaces w
   WHERE w.workspace_id = NEW.workspace_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'WORKSPACE_NOT_FOUND: workspace % does not exist', NEW.workspace_id
      USING ERRCODE = '23503';
  END IF;

  IF TG_OP = 'INSERT' THEN
    v_requested_tokens := COALESCE(NEW.tokens_consumed, 0);
  ELSIF TG_OP = 'UPDATE' THEN
    IF NEW.status = 'completed' AND OLD.status = 'running' THEN
      v_requested_tokens := COALESCE(NEW.tokens_consumed, 0);
    ELSE
      v_requested_tokens := GREATEST(0, COALESCE(NEW.tokens_consumed, 0) - COALESCE(OLD.tokens_consumed, 0));
    END IF;
  ELSE
    v_requested_tokens := 0;
  END IF;

  IF (v_tokens_used + v_requested_tokens) > v_monthly_token_budget THEN
    RAISE EXCEPTION
      'BUDGET_EXCEEDED: workspace % tokens_used (%) + requested_tokens (%) exceeds monthly_token_budget (%)',
      NEW.workspace_id, v_tokens_used, v_requested_tokens, v_monthly_token_budget
      USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_eval_runs_budget_guard ON eval_runs;
CREATE TRIGGER trg_eval_runs_budget_guard
  BEFORE INSERT OR UPDATE OF tokens_consumed, status
  ON eval_runs
  FOR EACH ROW
  EXECUTE FUNCTION fn_enforce_eval_run_budget();

-- ----------------------------------------------------------------------------
-- 2. Automatic Budget Audit Log Trigger on Workspace Token Updates
-- ----------------------------------------------------------------------------

-- SECURITY DEFINER: evaluators hold only SELECT on budget_audit_log (audit rows
-- must not be forged directly), so the trigger writes with the owner's rights.
CREATE OR REPLACE FUNCTION fn_log_workspace_budget_audit()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_run_id_text TEXT;
  v_run_id      INTEGER;
BEGIN
  IF NEW.tokens_used IS NOT DISTINCT FROM OLD.tokens_used THEN
    RETURN NEW;
  END IF;

  v_run_id_text := NULLIF(current_setting('evalforge.current_run_id', true), '');

  IF v_run_id_text IS NOT NULL THEN
    v_run_id := v_run_id_text::INTEGER;
  ELSE
    SELECT er.run_id
      INTO v_run_id
      FROM eval_runs er
     WHERE er.workspace_id = NEW.workspace_id
     ORDER BY er.created_at DESC, er.run_id DESC
     LIMIT 1;
  END IF;

  IF v_run_id IS NULL THEN
    RAISE EXCEPTION
      'AUDIT_RUN_REQUIRED: cannot log budget change for workspace % without an associated run_id',
      NEW.workspace_id
      USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO budget_audit_log (
    workspace_id,
    run_id,
    old_tokens_used,
    new_tokens_used,
    changed_at
  )
  VALUES (
    NEW.workspace_id,
    v_run_id,
    OLD.tokens_used,
    NEW.tokens_used,
    CURRENT_TIMESTAMP
  );

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_workspaces_budget_audit ON workspaces;
CREATE TRIGGER trg_workspaces_budget_audit
  AFTER UPDATE OF tokens_used
  ON workspaces
  FOR EACH ROW
  WHEN (OLD.tokens_used IS DISTINCT FROM NEW.tokens_used)
  EXECUTE FUNCTION fn_log_workspace_budget_audit();

-- ----------------------------------------------------------------------------
-- 3. Security View: v_users_public (omits password_hash)
-- ----------------------------------------------------------------------------

CREATE OR REPLACE VIEW v_users_public AS
SELECT
  u.user_id,
  u.username,
  u.email,
  u.role,
  u.created_at
FROM users u;

-- ----------------------------------------------------------------------------
-- 4. Materialized View: mv_suite_leaderboard
--    Ranks models per suite by avg_score (avgScore) DESC and runs DESC
-- ----------------------------------------------------------------------------

DROP MATERIALIZED VIEW IF EXISTS mv_suite_leaderboard;

CREATE MATERIALIZED VIEW mv_suite_leaderboard AS
SELECT
  er.suite_id,
  bs.name                                      AS suite_name,
  er.model_id,
  m.name                                       AS model_name,
  ROUND(AVG(er.final_score)::NUMERIC, 4)       AS avg_score,
  COUNT(er.run_id)::INTEGER                    AS runs,
  DENSE_RANK() OVER (
    PARTITION BY er.suite_id
    ORDER BY AVG(er.final_score) DESC, COUNT(er.run_id) DESC, m.name ASC
  )::INTEGER                                   AS rank_position
FROM eval_runs er
INNER JOIN models m
  ON m.model_id = er.model_id
INNER JOIN benchmark_suites bs
  ON bs.suite_id = er.suite_id
WHERE er.status = 'completed'
  AND er.final_score IS NOT NULL
GROUP BY er.suite_id, bs.name, er.model_id, m.name
WITH DATA;

CREATE UNIQUE INDEX IF NOT EXISTS idx_mv_suite_leaderboard_suite_model
  ON mv_suite_leaderboard (suite_id, model_id);

CREATE INDEX IF NOT EXISTS idx_mv_suite_leaderboard_suite_rank
  ON mv_suite_leaderboard (suite_id, avg_score DESC, runs DESC, model_name ASC);

-- ----------------------------------------------------------------------------
-- 5. Stored Procedure: sp_finalize_eval_run
--    Uses row-level locking (FOR UPDATE) on eval_runs and workspaces for
--    concurrent safety, enforces hard budget limits, logs audit rows via
--    trigger, and refreshes mv_suite_leaderboard.
-- ----------------------------------------------------------------------------

CREATE OR REPLACE PROCEDURE sp_finalize_eval_run(
  IN    p_run_id             INTEGER,
  IN    p_final_score        NUMERIC(5, 4),
  IN    p_actual_tokens_used INTEGER,
  IN    p_avg_latency_ms     INTEGER,
  INOUT p_remaining_budget   INTEGER DEFAULT NULL
)
LANGUAGE plpgsql
-- SECURITY DEFINER: REFRESH MATERIALIZED VIEW requires ownership of
-- mv_suite_leaderboard and evaluators hold only SELECT on it; EXECUTE on this
-- procedure is granted explicitly in 03_rbac.sql (admin, evaluator only).
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_workspace_id         INTEGER;
  v_run_status           VARCHAR(20);
  v_tokens_used          INTEGER;
  v_monthly_token_budget INTEGER;
  v_new_tokens_used      INTEGER;
BEGIN
  IF p_final_score IS NULL OR p_final_score < 0 OR p_final_score > 1 THEN
    RAISE EXCEPTION 'INVALID_FINAL_SCORE: final_score must be between 0 and 1'
      USING ERRCODE = '22023';
  END IF;

  IF p_actual_tokens_used IS NULL OR p_actual_tokens_used < 0 THEN
    RAISE EXCEPTION 'INVALID_TOKENS: actual_tokens_used must be >= 0'
      USING ERRCODE = '22023';
  END IF;

  IF p_avg_latency_ms IS NULL OR p_avg_latency_ms < 0 THEN
    RAISE EXCEPTION 'INVALID_LATENCY: avg_latency_ms must be >= 0'
      USING ERRCODE = '22023';
  END IF;

  -- Row-level lock on eval_runs
  SELECT er.workspace_id, er.status
    INTO v_workspace_id, v_run_status
    FROM eval_runs er
   WHERE er.run_id = p_run_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'RUN_NOT_FOUND: eval run % does not exist', p_run_id
      USING ERRCODE = 'P0001';
  END IF;

  IF v_run_status <> 'running' THEN
    RAISE EXCEPTION 'RUN_ALREADY_FINALIZED: eval run % is already %', p_run_id, v_run_status
      USING ERRCODE = 'P0001';
  END IF;

  -- Row-level lock on workspaces to serialize concurrent finalizations
  SELECT w.tokens_used, w.monthly_token_budget
    INTO v_tokens_used, v_monthly_token_budget
    FROM workspaces w
   WHERE w.workspace_id = v_workspace_id
   FOR UPDATE;

  v_new_tokens_used := v_tokens_used + p_actual_tokens_used;

  IF v_new_tokens_used > v_monthly_token_budget THEN
    RAISE EXCEPTION
      'BUDGET_EXCEEDED: workspace % tokens_used (%) + actual_tokens_used (%) exceeds monthly_token_budget (%)',
      v_workspace_id, v_tokens_used, p_actual_tokens_used, v_monthly_token_budget
      USING ERRCODE = 'P0001';
  END IF;

  -- Bind current_run_id in transaction-local GUC for trg_workspaces_budget_audit
  PERFORM set_config('evalforge.current_run_id', p_run_id::TEXT, true);

  UPDATE eval_runs
     SET status          = 'completed',
         final_score     = p_final_score,
         tokens_consumed = p_actual_tokens_used,
         avg_latency_ms  = p_avg_latency_ms
   WHERE run_id = p_run_id;

  -- Updating workspaces.tokens_used fires both trg_workspaces_budget_guard
  -- and trg_workspaces_budget_audit automatically.
  UPDATE workspaces
     SET tokens_used = v_new_tokens_used
   WHERE workspace_id = v_workspace_id;

  -- Refresh leaderboard materialized view so subsequent reads reflect the finalized run
  REFRESH MATERIALIZED VIEW mv_suite_leaderboard;

  p_remaining_budget := v_monthly_token_budget - v_new_tokens_used;
END;
$$;

COMMIT;
