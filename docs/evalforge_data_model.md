# Data Model: EvalForge MVP

> Shared field reference across SQL (Oracle / PostgreSQL) and MongoDB.

## Part A: Relational Store (SQL)

### `users`
| Field | Type | Notes |
|---|---|---|
| `user_id` | INT / NUMBER PK | Auto-generated / sequence |
| `username` | VARCHAR(50) | UNIQUE, NOT NULL |
| `email` | VARCHAR(100) | UNIQUE, NOT NULL |
| `password_hash` | VARCHAR(255) | Server-hashed |
| `role` | VARCHAR(20) | `admin`, `evaluator`, `viewer` |
| `created_at` | TIMESTAMP | Default current timestamp |

### `workspaces`
| Field | Type | Notes |
|---|---|---|
| `workspace_id` | INT / NUMBER PK | Auto-generated / sequence |
| `name` | VARCHAR(80) | NOT NULL |
| `owner_id` | INT FK -> `users.user_id` | Creator |
| `monthly_token_budget` | INT | CHECK (`>= 0`) |
| `tokens_used` | INT | Default `0`, updated by trigger/procedure |
| `created_at` | TIMESTAMP | Default current timestamp |

### `models`
| Field | Type | Notes |
|---|---|---|
| `model_id` | INT / NUMBER PK | Auto-generated / sequence |
| `name` | VARCHAR(100) | e.g., `qwen2.5-7b-q4` |
| `provider` | VARCHAR(50) | e.g., `ollama`, `llama.cpp`, `vllm` |
| `quantization` | VARCHAR(20) | e.g., `Q4_K_M`, `FP16` |
| `cost_per_1k_tokens` | DECIMAL(10,4) | Default `0.0000` |

### `benchmark_suites`
| Field | Type | Notes |
|---|---|---|
| `suite_id` | INT / NUMBER PK | Auto-generated / sequence |
| `name` | VARCHAR(100) | NOT NULL |
| `category` | VARCHAR(50) | `coding`, `reasoning`, `rag`, `tool_use` |
| `task_count` | INT | CHECK (`> 0`) |

### `eval_runs`
| Field | Type | Notes |
|---|---|---|
| `run_id` | INT / NUMBER PK | Shared cross-DB key referenced by MongoDB |
| `workspace_id` | INT FK -> `workspaces` | NOT NULL |
| `model_id` | INT FK -> `models` | NOT NULL |
| `suite_id` | INT FK -> `benchmark_suites` | NOT NULL |
| `initiated_by` | INT FK -> `users` | NOT NULL |
| `status` | VARCHAR(20) | `running`, `completed`, `failed` |
| `final_score` | DECIMAL(5,4) | Nullable until finalized |
| `tokens_consumed` | INT | Default `0` |
| `avg_latency_ms` | INT | Nullable |
| `created_at` | TIMESTAMP | Default current timestamp |

### `budget_audit_log`
| Field | Type | Notes |
|---|---|---|
| `audit_id` | INT / NUMBER PK | Auto-generated |
| `workspace_id` | INT FK -> `workspaces` | Affected workspace |
| `run_id` | INT FK -> `eval_runs` | Triggering run |
| `old_tokens_used` | INT | Before update |
| `new_tokens_used` | INT | After update |
| `changed_at` | TIMESTAMP | Server-generated |

## Part B: Document Store (MongoDB)

### `traces` collection
```json
{
  "_id": "ObjectId",
  "run_id": 101,
  "workspace_id": 1,
  "model_name": "qwen2.5-7b-q4",
  "step": 1,
  "status": "completed",
  "prompt": "string",
  "response": "string",
  "tokens_used": 850,
  "latency_ms": 420,
  "tool_calls": [
    {
      "name": "read_file",
      "args": { "path": "app.log" },
      "output_preview": "...",
      "status": "ok",
      "latency_ms": 140
    }
  ],
  "metadata": { "temperature": 0.2, "context_len": 8192 },
  "created_at": "ISODate"
}
```

### `raw_logs` collection (TTL-enabled)
```json
{
  "_id": "ObjectId",
  "run_id": 101,
  "level": "DEBUG",
  "stream": "stderr",
  "message": "string",
  "created_at": "ISODate (TTL expires after 30 days)"
}
```

## Indexes & Constraints
- **SQL:** Composite index on `eval_runs(workspace_id, status, created_at)`; materialized view `mv_suite_leaderboard`; trigger blocking inserts/updates where `tokens_used > monthly_token_budget`.
- **MongoDB:**
  - `{ run_id: 1, step: 1 }` (compound index for ordered trace playback)
  - `{ status: 1, created_at: -1 }` with partial filter `{ status: "failed" }`
  - `{ "tool_calls.name": 1 }` (multikey index for tool failure analytics)
  - `{ created_at: 1 }` with `expireAfterSeconds: 2592000` on `raw_logs` (TTL index)