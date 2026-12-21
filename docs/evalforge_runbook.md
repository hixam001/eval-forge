# Runbook & Manual Query Checklist: EvalForge

## 1. Local Service Commands (Omarchy Linux)
```bash
# Start MongoDB
sudo systemctl enable --now mongodb

# Check status
systemctl status mongodb

# Open MongoDB shell
mongosh mongodb://127.0.0.1:27017

# Start PostgreSQL and create the database (once)
sudo systemctl enable --now postgresql
sudo -u postgres createdb evalforge
```

### 1.1 Install, configure and seed
```bash
# Install dependencies
npm ci

# Configure .env from the template (never commit .env or real credentials)
cp .env.example .env
#   edit DATABASE_URL, MONGODB_URI and JWT_SECRET, e.g.:
sed -i "s|^JWT_SECRET=.*|JWT_SECRET=$(openssl rand -hex 32)|" .env
set -a && . ./.env && set +a        # export the values into the current shell

# Seed SQL: schema -> triggers/procedure/views -> RBAC roles -> representative rows
for f in db/sql/01_schema.sql db/sql/02_triggers_procs_views.sql db/sql/03_rbac.sql db/sql/04_seed.sql; do
  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f "$f"
done

# Seed MongoDB: collections + indexes, then 10,000+ deterministic traces and raw_logs
mongosh "$MONGODB_URI" db/mongo/01_indexes.mongosh.js
mongosh "$MONGODB_URI" db/mongo/03_seed_10k.mongosh.js
#   larger optional data set: SEED_TRACE_COUNT=20000 mongosh "$MONGODB_URI" db/mongo/03_seed_10k.mongosh.js
mongosh "$MONGODB_URI" --quiet --eval 'db.traces.countDocuments()'     # expect >= 10000

# Optional: run the reference aggregation pipelines for one run
EVALFORGE_RUN_ID=101 mongosh "$MONGODB_URI" db/mongo/02_aggregations.mongosh.js
```

### 1.2 Start the API and UI
```bash
npm install --no-save pg mongodb    # drivers, only needed when DATABASE_URL / MONGODB_URI are set
npx --yes tsx src/server/index.ts   # API on $PORT (default 3000); refuses to start without JWT_SECRET
npm run dev                         # UI on http://localhost:5173, proxies /api to http://localhost:3000
#   point the UI at another API: API_PROXY_TARGET=http://localhost:3001 npm run dev
```

The API uses PostgreSQL when `DATABASE_URL` is set and MongoDB when `MONGODB_URI` is set. Each falls back to an in-memory store when its variable is unset or empty. The first startup line names the backends and nothing else (no URLs, no passwords):

```
EvalForge storage: SQL backend=postgres, trace backend=mongodb
```

Ctrl+C (`SIGINT`) or `SIGTERM` closes the HTTP server and both database connections.

Startup variables (see `.env.example`):

| Variable | Effect |
|---|---|
| `EVALFORGE_ADMIN_USERNAME` / `EVALFORGE_ADMIN_EMAIL` / `EVALFORGE_ADMIN_PASSWORD` | If all three are set and no admin exists, creates that admin with a scrypt-hashed password. Does nothing once an admin exists and never logs the password. Setting only some of them stops startup with an error. |
| `EVALFORGE_SEED_CATALOG=true` | Loads the 4 models and 4 benchmark suites named in `db/sql/04_seed.sql` into an empty catalog |

Self-registration always creates `evaluator` accounts. Admins come only from this bootstrap or from SQL seed/ops tooling.

```bash
# No databases: in-memory API with an admin and the default catalog
JWT_SECRET=$(openssl rand -hex 32) EVALFORGE_SEED_CATALOG=true \
EVALFORGE_ADMIN_USERNAME=change_me_admin EVALFORGE_ADMIN_EMAIL=admin@example.invalid \
EVALFORGE_ADMIN_PASSWORD='choose-a-strong-password' npx --yes tsx src/server/index.ts
```

Note: `04_seed.sql` inserts `admin_dev` with a placeholder hash that cannot log in, so after loading it the bootstrap is skipped. To get a usable admin on PostgreSQL, apply 01-03 only, then start the API with the admin variables and `EVALFORGE_SEED_CATALOG=true`.

## 2. CS304 Manual Demo Checklist

Run both scripts after the seed steps in §1.1:

```bash
# SQL demo (one transaction ending in ROLLBACK, so it is safe to re-run). Run it as the schema owner or postgres,
# because it drops and re-creates an index and creates a temporary login role.
psql "$DATABASE_URL" -f scripts/demo/sql_cs304_demo.sql
#   or: sudo -u postgres psql -d evalforge -f scripts/demo/sql_cs304_demo.sql

# MongoDB demo (CRUD + pipelines on the seeded collections; index benchmark on 10,000+ scratch docs)
mongosh "$MONGODB_URI" scripts/demo/mongo_cs304_demo.mongosh.js
#   more docs / keep scratch collections for Compass:
#   CS304_DEMO_TRACES=20000 CS304_KEEP_DEMO=1 mongosh "$MONGODB_URI" scripts/demo/mongo_cs304_demo.mongosh.js
```

Lines marked `--> EXPECTED ERROR` in the psql output (BUDGET_EXCEEDED, RUN_ALREADY_FINALIZED, permission denied) are part of the demo. `ON_ERROR_ROLLBACK` lets the script continue past them.

### SQL Side (Oracle / PostgreSQL) — `scripts/demo/sql_cs304_demo.sql`
- [ ] Show **Views** (security view hiding sensitive fields + leaderboard materialized view) — §1a `v_users_public` (no `password_hash` column), §1b `mv_suite_leaderboard`
- [ ] Show **Triggers** (budget enforcement + audit log insert) — §2: `trg_workspaces_budget_guard` / `trg_eval_runs_budget_guard` raise `BUDGET_EXCEEDED`, audit count unchanged; a valid update fires `trg_workspaces_budget_audit`
- [ ] Show **Indexes & `EXPLAIN PLAN`** (before/after query cost) — §3: loads 20,000 runs, then compares `EXPLAIN (ANALYZE, BUFFERS)` without and with `idx_eval_runs_workspace_status_created` (Seq Scan -> Index Scan). The Oracle `EXPLAIN PLAN FOR ... DBMS_XPLAN.DISPLAY` equivalent is in a comment block.
- [ ] Show **Stored Procedure** (finalize run score & update budget) — §4: `CALL sp_finalize_eval_run(...)`, then status `completed`, `tokens_used` incremented, audit row added; a re-finalize and an over-budget finalize are rejected
- [ ] Show **RBAC** (`GRANT` / `REVOKE` test with read-only user) — §5: `cs304_readonly_demo` inherits `evalforge_viewer`; its `UPDATE`, `DELETE`, `SELECT password_hash` and `CALL` are denied; `REVOKE SELECT` then `GRANT SELECT` on `eval_runs`

### MongoDB Side (`mongosh` / Compass) — `scripts/demo/mongo_cs304_demo.mongosh.js`
- [ ] Show **CRUD** (`insertOne`, `find` with projection, `updateOne` with `$push`, `deleteOne`) — §1, demo document `run_id: 990001`, removed at the end
- [ ] Show **Aggregation Pipeline** (`$match` -> `$unwind` -> `$group` -> `$facet` / `$lookup`) — §2a tool failures + latency buckets, §2b `traces` -> `raw_logs`
- [ ] Show **Indexing & `explain("executionStats")`** (`COLLSCAN` vs `IXSCAN` on compound/partial/TTL index) — §3a compound `{run_id, step}`, §3b partial `{status, created_at}` where `status: "failed"`, §3c multikey `{'tool_calls.name'}`, §3d TTL `{created_at}` with 30 days `expireAfterSeconds`. Each step prints `PASS <kind>: COLLSCAN (docsExamined=…) -> IXSCAN (…)`.

### 2.1 Automated verification (Test Plan T1-T8)
`scripts/demo/run_cs304_verification.ts` runs scenarios T1-T8 from `docs/evalforge_test_plan.md` plus the COLLSCAN -> IXSCAN benchmark over 10,000+ traces, and prints a structured report.

```bash
# Deterministic dry run (no services needed): in-memory SQL + trace store + index simulator
npx vite-node scripts/demo/cs304_verify.cli.ts -- --mode=mock

# Live: needs DATABASE_URL and MONGODB_URI plus the optional drivers (package.json is not modified)
npm install --no-save pg mongodb
npx vite-node scripts/demo/cs304_verify.cli.ts -- --mode=live --traces=10000 --out=cs304-report.json

# auto (default): each layer is live when its env var is set, otherwise mock; --json prints the full JSON report
npx vite-node scripts/demo/cs304_verify.cli.ts -- --json
```
- Exit codes: `0` = 8/8 passed, `1` = a scenario failed, `2` = aborted (missing env var or driver).
- Live SQL work runs inside one transaction that is rolled back. Live MongoDB work uses scratch collections that are dropped afterwards.
- Save `cs304-report.json` with the psql/mongosh output for the Pre-Demo Checklist in `docs/evalforge_test_plan.md`.

### 2.2 Automated tests
```bash
npm run lint && npm run typecheck && npm test
npx vitest run --config vite.config.ts tests/demo   # runner in mock mode + rubric coverage of both demo scripts
```

## 3. Troubleshooting
| Issue | Fix |
|---|---|
| `mongosh` connection refused | Run `sudo systemctl start mongodb` and re-check `systemctl status mongodb` |
| Slow query on large trace collection | Verify index exists with `db.traces.getIndexes()` and re-run `explain("executionStats")` |
| Port `27017` already in use | Check `ss -tulpn | grep 27017` |
| `permission denied` creating `cs304_readonly_demo` / dropping the index | Run the SQL demo as the schema owner or `sudo -u postgres psql -d evalforge -f scripts/demo/sql_cs304_demo.sql` |
| SQL demo still shows `Index Scan` in the BEFORE plan | Another index is covering the query. Check `\d eval_runs` and confirm the `DROP INDEX` line succeeded. |
| Verifier: `Live mode requires the optional "pg" driver` | `npm install --no-save pg mongodb` |
| Verifier: `--mode=live requires DATABASE_URL` | `set -a && . ./.env && set +a`, or use `--mode=mock` |
| API exits with a JWT secret error | Set `JWT_SECRET` in `.env` and re-export it |
| API exits: `PostgreSQL driver "pg" is not installed` / cannot find `mongodb` | `npm install --no-save pg mongodb`, or unset `DATABASE_URL` / `MONGODB_URI` to use the in-memory stores |
| API exits: `First-admin bootstrap is partially configured` | Set all three `EVALFORGE_ADMIN_*` variables, or none |
| Log says `First-admin bootstrap skipped: an admin user already exists` | Expected after the first start, or when `04_seed.sql` was loaded (its `admin_dev` hash is a placeholder) |
