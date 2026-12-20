# API Contract: EvalForge MVP

> Document only endpoints used by the MVP. Keep examples aligned with the code and schemas.

Base path: `/api/v1`

## Workspaces & Budgets (SQL)

### `POST /workspaces`
Create a workspace with an initial token/cost budget.
- **Auth:** Authenticated user (`admin` or `evaluator`)
- **Request:**
```json
{ "name": "Local LLM Arena", "monthlyTokenBudget": 500000 }
```
- **Success `201`:**
```json
{ "workspaceId": 1, "name": "Local LLM Arena", "ownerId": 10, "monthlyTokenBudget": 500000, "tokensUsed": 0 }
```
- **Errors:** `400` invalid input · `401` not signed in

## Models & Runs (SQL + MongoDB)

### `POST /workspaces/{workspaceId}/runs`
Start a benchmark evaluation run (checks SQL budget via trigger/procedure before creating the run).
- **Auth:** Workspace member (`admin` or `evaluator`)
- **Request:**
```json
{ "modelId": 3, "suiteId": 2, "estimatedTokens": 12000 }
```
- **Success `201`:**
```json
{ "runId": 101, "workspaceId": 1, "modelId": 3, "suiteId": 2, "status": "running", "createdAt": "2026-12-20T12:00:00Z" }
```
- **Errors:** `400` invalid input · `401` not signed in · `403` no workspace access · `422` budget exceeded (blocked by SQL trigger)

### `POST /runs/{runId}/traces`
Append nested agent execution traces and tool calls for an active run (stored in MongoDB).
- **Auth:** Workspace member
- **Request:**
```json
{
  "step": 1,
  "prompt": "Summarize error log",
  "toolCalls": [{ "name": "read_file", "args": { "path": "app.log" }, "status": "ok", "latencyMs": 140 }],
  "tokensUsed": 850,
  "status": "completed"
}
```
- **Success `201`:**
```json
{ "traceId": "6765...", "runId": 101, "step": 1, "status": "completed" }
```
- **Errors:** `400` invalid input · `404` run not found · `409` run already finalized

### `POST /runs/{runId}/finalize`
Call the SQL stored procedure to finalize scores and deduct total tokens from the workspace budget.
- **Auth:** Workspace member
- **Request:**
```json
{ "finalScore": 0.87, "actualTokensUsed": 11400, "avgLatencyMs": 420 }
```
- **Success `200`:**
```json
{ "runId": 101, "status": "completed", "finalScore": 0.87, "remainingBudget": 488600 }
```
- **Errors:** `400` invalid input · `404` run not found · `422` budget exceeded

## Analytics (SQL Views + MongoDB Aggregations)

### `GET /leaderboards?suiteId={id}`
Read finalized model rankings from the SQL materialized view.
- **Auth:** Workspace member
- **Success `200`:**
```json
{ "suiteId": 2, "rankings": [{ "modelName": "qwen2.5-7b-q4", "avgScore": 0.87, "runs": 14 }] }
```

### `GET /analytics/tool-failures?runId={id}`
Run the MongoDB `$unwind` + `$group` + `$facet` aggregation pipeline over agent tool calls.
- **Auth:** Workspace member
- **Success `200`:**
```json
{ "runId": 101, "tools": [{ "name": "read_file", "calls": 12, "failures": 1, "avgLatencyMs": 132 }] }
```

## Contract Rules
- Validate all inputs on the server before touching SQL or MongoDB.
- Derive `userId` and workspace roles from trusted auth context.
- Never trust a client-supplied budget or score override without server-side validation.
- Return consistent JSON errors without exposing SQL/Mongo stack traces or secrets.