# Application Flow: EvalForge

> End-to-end user journeys, navigation structure, and state handling.

## 1. Entry Points
- **Direct URL:** `/` (login/dashboard redirect)
- **CLI / Manual Scripts:** `mongosh` & SQL client for CS304 manual query demonstrations
- **API Direct:** REST requests to `/api/v1/*`

## 2. Core User Flows

### Flow A: Start & Finalize an Evaluation Run
1. **Happy Path:**
   - User opens **Workspaces** -> selects a workspace -> sees remaining token budget.
   - Clicks **New Run** -> picks a **Model** and **Benchmark Suite** -> submits.
   - System checks SQL budget -> creates `eval_runs` row (`running`).
   - Evaluator pushes trace chunks to MongoDB (`POST /runs/:id/traces`).
   - User clicks **Finalize Run** -> SQL stored procedure updates score, deducts tokens, writes `budget_audit_log`.
   - Leaderboard materialized view refreshes; user sees updated rank.
2. **Error States:**
   - *Budget exceeded:* SQL trigger rejects run -> API returns `422` -> UI shows remaining budget.
   - *MongoDB unreachable:* API returns `503` -> SQL run remains `pending`/`failed`, never falsely marked `completed`.
3. **Edge Cases:**
   - User abandons run mid-way -> orphaned `running` run remains inspectable for manual cleanup.
   - Concurrent runs on the same workspace -> SQL row-level locking prevents budget race conditions.

### Flow B: Inspect Traces & Run Analytics
1. **Happy Path:**
   - User opens **Run Detail** -> selects a run ID.
   - UI fetches ordered trace steps from MongoDB (using compound index `{ run_id: 1, step: 1 }`).
   - User opens **Analytics** -> inspects tool failure rate, latency distribution (`$bucket`), and SQL leaderboard comparison.
2. **Error States:**
   - No traces exist yet -> empty state prompts user to seed or run traces.

## 3. Navigation Map
```text
/ (Auth / Sign In)
├── /workspaces (Authenticated)
│   └── /workspaces/:id (Budget overview, members, recent runs)
├── /models (Model registry CRUD — Admin writes, all read)
├── /suites (Benchmark suite catalog)
├── /runs
│   ├── /runs/new (Launch run)
│   └── /runs/:id (Step-by-step MongoDB trace viewer)
├── /leaderboards (SQL materialized view rankings)
└── /analytics (MongoDB $facet/$unwind tool & latency dashboards)
```

## 4. Key Decision Points
- **IF** `tokens_used + estimated_tokens > monthly_token_budget` **THEN** reject run (`422`) via SQL trigger.
- **IF** `user.role === 'viewer'` **THEN** allow `GET` / `SELECT` only; block mutations (`403` / RBAC deny).
- **IF** `run.status === 'completed'` **THEN** reject new trace appends (`409`).