# SRD: EvalForge MVP

> Keep this short. Update it only when the build scope changes.

## Goal
Help developers evaluate local LLMs and multi-agent workflows by storing strict metadata, budgets, and leaderboards in SQL while capturing variable-schema execution traces and tool calls in MongoDB.

## Users
- **Admin / Owner:** creates workspaces, registers models, sets token budgets, and manages roles.
- **Evaluator / Member:** launches benchmark runs, inspects traces, and queries analytics.

## MVP workflow
1. User authenticates and opens a workspace.
2. User selects a model and benchmark suite.
3. System checks remaining SQL budget and creates a run record (`status = running`).
4. Agent execution traces and tool calls are logged to MongoDB.
5. SQL stored procedure finalizes the score and deducts token cost from the workspace budget.
6. User inspects leaderboard views (SQL) and trace analytics pipelines (MongoDB).

## Must-have
- Polyglot persistence: SQL (Oracle / PostgreSQL) + MongoDB
- Workspace, model registry, benchmark suite, and budget CRUD
- Triggers for budget enforcement and audit logging
- Materialized/security views and stored procedures in SQL
- Variable-schema trace logging, `$facet`/`$unwind` aggregations, and indexing in MongoDB
- Manual query execution scripts covering all CS304 labs

## Not in MVP
Distributed GPU cluster scheduling, automated CI/CD PR bots, live WebSocket streaming UI, external paid LLM billing gateways.

## Acceptance check
An admin can create a workspace and register a model; a run exceeding the workspace budget is blocked by a SQL trigger; valid traces persist in MongoDB and aggregate correctly by model and tool failure rate.

## Build notes
Local MongoDB (`mongodb://127.0.0.1:27017`) via `mongosh` & Compass on Omarchy Linux; SQL engine: [DECIDE: Oracle XE / PostgreSQL].