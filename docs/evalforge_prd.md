# Product Requirements Document (PRD): EvalForge

## 1. Problem Statement
Developers testing local LLMs and multi-agent workflows lack a single, structured system that enforces strict evaluation budgets and reproducible leaderboards while also storing messy, variable-schema agent execution traces for root-cause analysis.

## 2. Goals & Objectives
1. Provide a working polyglot (SQL + MongoDB) evaluation platform demonstrating all CS304 Advanced DBMS concepts.
2. Enforce 100% hard budget compliance at the database layer via SQL triggers and stored procedures.
3. Reduce trace/tool-failure lookup latency by >50% using targeted MongoDB compound, partial, and multikey indexes.
4. Keep the architecture clean and extensible enough to evolve into a Final Year Project (FYP).

## 3. Success Metrics
- 100% of CS304 lab techniques demonstrated manually (views, triggers, procedures, RBAC, `EXPLAIN PLAN`, CRUD, aggregations, `explain("executionStats")`).
- Zero budget overruns across concurrent test runs.
- Sub-50ms query execution on indexed trace lookups across 10,000+ seeded trace documents.

## 4. Target Personas
- **Local AI Developer (Admin):** Runs quantized models locally, compares benchmarks, cares about latency, tool accuracy, and strict budget caps.
- **Course Evaluator / Reviewer (Viewer):** Inspects SQL leaderboards, verifies database constraints, and runs read-only analytical queries.

## 5. Features & Requirements

### P0 (Must-Have — MVP)
- **Workspace & Budget Management:** *As an Admin, I want to create workspaces with token budgets so that runs cannot exceed allocated limits.*
  - Acceptance criteria: Create/read/update workspaces; trigger blocks overrun; audit row logged automatically.
- **Model & Suite Registry:** *As an Admin, I want to register local models and benchmark suites so that runs are standardized.*
  - Acceptance criteria: CRUD endpoints work; unique names enforced; linked via foreign keys.
- **Run Lifecycle & Trace Logging:** *As an Evaluator, I want to log nested tool-call traces per run so that I can debug agent failures.*
  - Acceptance criteria: SQL run links to MongoDB traces via `run_id`; finalized runs reject new trace writes.
- **SQL Views, Procedures & RBAC:** *As an Evaluator, I want leaderboard views and role-based access so that scoring is secure and fast.*
  - Acceptance criteria: Materialized view ranks models; stored procedure finalizes runs; viewer role cannot mutate tables.
- **MongoDB Aggregation Analytics:** *As an Evaluator, I want tool-failure and latency aggregations so that I can pinpoint weak tools.*
  - Acceptance criteria: `$unwind` + `$group` + `$facet` pipeline returns call count, failure count, and avg latency.

### P1 (Should-Have)
- TTL auto-expiration for `raw_logs` debug collection.
- Bulk synthetic seed generator (10K+ traces) for `COLLSCAN` vs `IXSCAN` benchmarking.

### P2 (Nice-to-Have / FYP Phase)
- Automated CI/CD regression harness triggered on prompt/model changes.
- Vector search / RAG-backed failure clustering and LLM-generated post-mortems.

## 6. Explicitly Out of Scope
- External paid LLM API billing gateways.
- Multi-node Kubernetes/GPU cluster orchestration.
- Real-time collaborative editing or chat.
- Mobile native applications.

## 7. Non-Functional Requirements
- **Performance:** Indexed lookups on 10K+ traces execute via `IXSCAN` in <50ms locally.
- **Security:** Passwords hashed; secrets strictly in `.env`; least-privilege DB roles enforced.
- **Reliability:** Failed writes return explicit error codes without silent data loss.

## 8. Dependencies & Constraints
- **Local OS:** Omarchy Linux (Arch-based).
- **NoSQL:** Local MongoDB (`mongod`), `mongosh`, MongoDB Compass.
- **SQL:** Oracle XE or PostgreSQL.

## 9. Timeline
- **Milestone 1 (Docs & Setup):** Local MongoDB + complete docs bundle (Completed).
- **Milestone 2 (Databases):** SQL DDL/triggers/views/procedures + MongoDB seed/indexes/aggregations.
- **Milestone 3 (API & Demo):** REST API integration + manual query demo script & report.