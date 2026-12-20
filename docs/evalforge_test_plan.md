# Test Plan: EvalForge MVP

> Focused on the core SQL + MongoDB workflow, database constraints, and highest-risk failure cases.

## Critical Tests

| ID | Scenario | Layer | Expected Result |
|---|---|---|---|
| T1 | Admin creates a workspace with budget `500000` | SQL | Workspace persists with `tokens_used = 0` |
| T2 | Evaluator starts a valid run under budget | SQL | `eval_runs` row created with `status = 'running'` |
| T3 | Evaluator starts/finalizes a run exceeding budget | SQL Trigger | Blocked with custom error; `budget_audit_log` unchanged |
| T4 | System logs nested trace with `tool_calls` array | MongoDB | Document inserted with matching `run_id` |
| T5 | Stored procedure finalizes run score & tokens | SQL | `status = 'completed'`, `tokens_used` incremented, audit row added |
| T6 | Tool failure aggregation runs on traces | MongoDB | `$unwind` + `$group` returns accurate call/failure counts |
| T7 | Read-only SQL user attempts `UPDATE` / `DELETE` | SQL RBAC | Rejected with insufficient privileges |
| T8 | Run `explain("executionStats")` before & after index | MongoDB | Shifts from `COLLSCAN` to `IXSCAN` with lower docs examined |

## Pre-Demo Checklist
- [ ] Local `mongodb` service is running (`systemctl status mongodb`).
- [ ] SQL seed data (users, workspaces, models, suites, runs) is loaded.
- [ ] MongoDB seed data (traces + raw_logs) is loaded in Compass/`mongosh`.
- [ ] Triggers, views, stored procedure, and RBAC test user are verified.
- [ ] `EXPLAIN PLAN` (SQL) and `explain("executionStats")` (MongoDB) outputs are saved for comparison.
- [ ] No database credentials or `.env` secrets are committed to GitHub.

## Known Limitations
- Cross-database writes (SQL + MongoDB) are not wrapped in a distributed 2-phase commit; reconciliation relies on `eval_runs.status`.