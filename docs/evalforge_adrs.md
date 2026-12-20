# Architecture Decision Records (ADR)

## ADR-001: Polyglot Persistence (SQL + MongoDB)
- **Date:** 2026-12-20
- **Status:** Accepted
- **Context:** CS304 requires either a NoSQL database or both SQL + NoSQL, plus manual query execution across views, triggers, indexing, procedures, RBAC, and MongoDB aggregations.
- **Decision:** Use SQL (Oracle/PostgreSQL) for relational state, budgets, RBAC, and leaderboards; use MongoDB for variable-schema agent execution traces and logs.
- **Consequences:**
  - *Pros:* Natural fit for both data shapes; satisfies every CS304 lab rubric; scales cleanly to an FYP.
  - *Cons:* No cross-engine ACID transactions; must manage write order and reconciliation in application logic.

## ADR-002: Local MongoDB on Omarchy Linux
- **Date:** 2026-12-20
- **Status:** Accepted
- **Context:** Need fast local querying via `mongosh` and Compass without cloud latency during manual demos.
- **Decision:** Install `mongodb-bin`, `mongosh-bin`, and `mongodb-compass-bin` from the AUR and run `mongodb` as a local systemd service.
- **Consequences:**
  - *Pros:* Zero network dependency during demos; full control over indexes and profiling.
  - *Cons:* Requires running `mongod` locally before starting the app.