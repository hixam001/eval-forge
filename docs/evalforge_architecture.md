# Architecture: EvalForge

> High-level system architecture for the polyglot persistence (SQL + NoSQL) platform.

## 1. System Overview
EvalForge separates **strict relational state** (users, workspaces, model registries, budgets, leaderboards) from **variable-schema telemetry** (nested agent traces, tool calls, diffs, stdout/stderr logs).

```text
[ React / Web UI / Manual CLI ]
              |
              v  (REST / JSON)
[ API Server (Node.js / Express) ]
      |                  |
      v                  v
[ SQL DB ]          [ MongoDB ]
(Oracle/PostgreSQL) (Local mongod)
- Users & RBAC      - Agent execution traces
- Workspaces        - Tool call arrays
- Benchmark suites  - Stdout/stderr logs
- Budgets & quotas  - Raw evaluator outputs
- Finalized scores
```

## 2. Database Boundaries (Polyglot Persistence)
| Domain | Store | Why |
|---|---|---|
| Auth, Workspaces, Roles | SQL | Strong ACID, foreign keys, `GRANT`/`REVOKE` RBAC |
| Budgets & Quotas | SQL | Triggers enforce hard token/cost caps atomically |
| Leaderboards & Suites | SQL | Materialized views & complex multi-table joins |
| Agent Traces & Tool Calls | MongoDB | Deeply nested, variable-schema documents |
| Logs & Artifacts | MongoDB | TTL indexes auto-expire verbose debug logs |

## 3. Cross-Database Consistency
- **Reference Key:** SQL `eval_runs.run_id` is stored as `run_id` in MongoDB `traces`.
- **Write Order:** Create the run record in SQL (`status = 'running'`), write trace chunks to MongoDB, then call a SQL stored procedure to finalize scores and deduct budget.
- **Failure Handling:** Failed/orphaned runs stay marked `failed` or `pending` in SQL for reconciliation.

## 4. Performance & Indexing Strategy
- **SQL:** Composite indexes on foreign keys and date filters; materialized views for leaderboard aggregations; `EXPLAIN PLAN` verification.
- **MongoDB:** Compound indexes on `{ run_id: 1, step: 1 }`, partial indexes on `{ status: "failed" }`, and TTL indexes on debug logs.