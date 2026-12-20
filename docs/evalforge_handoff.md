# Engineering Handoff: EvalForge

> Living status doc so any teammate (or future you) can pick up the project in under 2 minutes.

## Current Status
- **Phase:** Environment Setup & Schema Design
- **Last Updated:** 2026-12-20
- **Owner:** Hisham Ahmed

## Completed
- [x] Selected CS304 course project: **EvalForge** (Local LLM Evaluation & Multi-Agent Benchmark Arena)
- [x] Analyzed Labs 1–13 (Oracle SQL + MongoDB tracks)
- [x] Documented MongoDB, `mongosh`, and MongoDB Compass installation for Omarchy Linux

## In Progress
- [ ] Verify local `mongodb` service is running (`systemctl status mongodb`)
- [ ] Finalize SQL schema (`users`, `workspaces`, `models`, `benchmark_suites`, `eval_runs`, `budgets`)
- [ ] Finalize MongoDB collections (`traces`, `tool_calls`, `raw_logs`)

## Next Immediate Steps
1. Create SQL DDL script + seed data + triggers/views/stored procedures.
2. Create MongoDB seed script + indexes + aggregation pipelines.
3. Build manual query demo script covering every CS304 lab requirement.

## Environment & How to Run
- **OS:** Omarchy Linux
- **MongoDB URI (local):** `mongodb://127.0.0.1:27017`
- **Shell:** `mongosh`
- **GUI:** MongoDB Compass
- **SQL Engine:** [DECIDE: Oracle XE / PostgreSQL]