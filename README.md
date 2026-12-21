# eval-forge
Polyglot (SQL + MongoDB) evaluation arena for local LLMs and multi-agent benchmarks. Tracks workspaces, budgets, RBAC, and leaderboards in SQL while storing nested agent execution traces and logs in MongoDB.

## Quick start

Prerequisites: Node.js 22+ and npm. For the live database demos you also need PostgreSQL 15+ (`psql`) and MongoDB 7+ (`mongosh`).

```bash
# 1. Install dependencies
npm ci

# 2. Configure the environment (never commit .env)
cp .env.example .env
#    then edit .env: DATABASE_URL, MONGODB_URI and a long random JWT_SECRET, e.g.
#    sed -i "s|^JWT_SECRET=.*|JWT_SECRET=$(openssl rand -hex 32)|" .env
set -a && . ./.env && set +a      # export the variables into the current shell

# 3. Seed PostgreSQL (schema -> triggers/procedure/views -> RBAC -> seed rows)
createdb evalforge                # once; skip if it already exists
for f in db/sql/01_schema.sql db/sql/02_triggers_procs_views.sql db/sql/03_rbac.sql db/sql/04_seed.sql; do
  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f "$f"
done

# 4. Seed MongoDB (indexes, then 10,000+ deterministic traces + raw_logs)
mongosh "$MONGODB_URI" db/mongo/01_indexes.mongosh.js
mongosh "$MONGODB_URI" db/mongo/03_seed_10k.mongosh.js                     # 10,000 traces
# SEED_TRACE_COUNT=20000 mongosh "$MONGODB_URI" db/mongo/03_seed_10k.mongosh.js   # larger optional run
mongosh "$MONGODB_URI" --quiet --eval 'db.traces.countDocuments()'         # expect >= 10000

# 5. Start the API (port 3000, needs JWT_SECRET) and the UI (http://localhost:5173, proxies /api)
npx --yes tsx src/server/index.ts     # terminal 1
npm run dev                           # terminal 2
```

> The API server currently uses its in-memory store. `DATABASE_URL` and `MONGODB_URI` are read by the seed scripts, the CS304 demo scripts and the live verification runner.

## CS304 manual demo

```bash
# SQL rubric: views, triggers, EXPLAIN before/after composite index, sp_finalize_eval_run, GRANT/REVOKE.
# Runs inside one transaction that ends in ROLLBACK, so it is safe to repeat. Run it as the schema owner.
psql "$DATABASE_URL" -f scripts/demo/sql_cs304_demo.sql

# MongoDB rubric: CRUD, $match->$unwind->$group->$facet + $lookup, explain("executionStats")
# COLLSCAN -> IXSCAN on compound / partial / multikey / TTL indexes over 10,000+ scratch traces.
mongosh "$MONGODB_URI" scripts/demo/mongo_cs304_demo.mongosh.js
# CS304_DEMO_TRACES=20000 CS304_KEEP_DEMO=1 mongosh "$MONGODB_URI" scripts/demo/mongo_cs304_demo.mongosh.js
```

## Automated verification (Test Plan T1-T8 + 10K trace index benchmark)

```bash
# Deterministic dry run: no databases needed
npx vite-node scripts/demo/cs304_verify.cli.ts -- --mode=mock

# Live against DATABASE_URL + MONGODB_URI (installs the optional drivers without touching package.json)
npm install --no-save pg mongodb
npx vite-node scripts/demo/cs304_verify.cli.ts -- --mode=live --traces=10000 --out=cs304-report.json

# auto (default): each layer runs live if its env var is set, otherwise mock. --json prints the full report.
npx vite-node scripts/demo/cs304_verify.cli.ts -- --json
```

Exit code: `0` all scenarios passed, `1` at least one failed, `2` aborted (for example a missing env var or driver). Live SQL work runs in a transaction that is rolled back, and live MongoDB work uses scratch collections that are dropped afterwards.

## Tests and checks

```bash
npm run lint && npm run typecheck && npm test
npx vitest run --config vite.config.ts tests/demo     # only the CS304 demo checks
```

See [docs/evalforge_runbook.md](docs/evalforge_runbook.md) for the full demo checklist and troubleshooting.
