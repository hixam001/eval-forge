# Changelog

All notable changes to **EvalForge** will be documented in this file.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added
- Selected **EvalForge** as the CS304 Advanced DBMS polyglot (SQL + NoSQL) project.
- Added core documentation bundle (`README.md`, `01_SRD.md`, `07_ARCHITECTURE.md`, `08_HANDOFF.md`, `09_CHANGELOG.md`, `10_DECISIONS_ADR.md`, `11_RUNBOOK.md`).
- Added Omarchy Linux setup instructions for `mongodb-bin`, `mongosh-bin`, and `mongodb-compass-bin`.

---

## [0.1.0] - 2026-12-20
### Added
- Initial project concept, CS304 lab mapping, and architecture blueprint.

## Factory log
Newest entries last. Items listed here are implemented and take precedence over older status lines above.
- [done] Integrate: Implement SQL schema, triggers, views, stored procedures, RBAC, and repository (t_009027ae, 2026-12-20)
  - Files: db/sql/01_schema.sql, db/sql/02_triggers_procs_views.sql, db/sql/03_rbac.sql, db/sql/04_seed.sql, src/server/db/sql/errors.ts, src/server/db/sql/in-memory-sql-repository.ts, src/server/db/sql/index.ts, src/server/db/sql/postgres-sql-repository.ts, src/server/db/sql/types.ts, tests/sql/sql-repository.test.ts, tests/sql/sql-scripts.test.ts
- [done] Bootstrap Node/TypeScript toolchain and shared polyglot contracts (t_0642da0b, 2026-12-20)
  - Files: .env.example, .gitignore, eslint.config.js, package-lock.json, package.json, src/shared/api.ts, src/shared/domain.ts, src/shared/errors.ts, src/shared/index.ts, src/shared/repositories.ts, src/shared/roles.ts, src/shared/traces.ts, tests/contracts/dto-validation.test.ts, tests/contracts/errors.test.ts, tests/contracts/trace-mapper.test.ts, tsconfig.json, vitest.config.ts
  - Verified by the factory: checks passed and reviewed before merge
- [done] Build Express server shell, auth/RBAC middleware, workspaces, and model/suite registry API (t_7565f588, 2026-12-21)
  - Files: package-lock.json, package.json, src/server/app.ts, src/server/auth/jwt.ts, src/server/auth/password.ts, src/server/index.ts, src/server/middleware/authenticate.ts, src/server/middleware/error-handler.ts, src/server/middleware/rbac.ts, src/server/routes/auth.ts, src/server/routes/models.ts, src/server/routes/suites.ts, src/server/routes/workspaces.ts, tests/api/auth-workspaces-registry.test.ts
  - Verified by the factory: checks passed and reviewed before merge
- [done] Build polyglot evaluation runs, trace logging, finalization, leaderboard, and analytics API (t_10de3ae8, 2026-12-21)
  - Files: src/server/app.ts, src/server/routes/analytics.ts, src/server/routes/leaderboards.ts, src/server/routes/runs.ts, tests/api/runs-traces-analytics.test.ts
  - Verified by the factory: checks passed and reviewed before merge
- [done] Build polyglot evaluation runs, trace logging, finalization, leaderboard, and analytics API (t_21080892, 2026-12-21)
  - Files: src/server/app.ts, src/server/routes/analytics.ts, src/server/routes/leaderboards.ts, src/server/routes/runs.ts, tests/api/runs-traces-analytics.test.ts
  - Verified by the factory: checks passed and reviewed before merge
- [done] Build React web UI shell, authentication, workspaces, and model/suite catalogs (t_d99544cb, 2026-12-21)
  - Files: index.html, package-lock.json, package.json, src/client/App.tsx, src/client/api.ts, src/client/auth.tsx, src/client/components/AppLayout.tsx, src/client/components/WorkspaceWidgets.tsx, src/client/index.tsx, src/client/main.tsx, src/client/pages/AuthPage.tsx, src/client/pages/ModelsPage.tsx, src/client/pages/NavigationPlaceholders.tsx, src/client/pages/SuitesPage.tsx, src/client/pages/WorkspaceDetailPage.tsx, src/client/pages/WorkspacesPage.tsx, src/client/styles.css, src/client/tsconfig.json, tests/client/workspaces-registry.test.tsx, vite.config.ts
  - Verified by the factory: checks passed and reviewed before merge
- [done] Build React web UI for run execution, step trace viewer, leaderboards, and analytics (t_2d6f40eb, 2026-12-21)
  - Files: src/client/App.tsx, src/client/api.ts, src/client/pages/AnalyticsPage.tsx, src/client/pages/LeaderboardsPage.tsx, src/client/pages/NavigationPlaceholders.tsx, src/client/pages/NewRunPage.tsx, src/client/pages/RunTraceDetailPage.tsx, src/client/styles.css, tests/client/runs-analytics.test.tsx
  - Verified by the factory: checks passed and reviewed before merge
- [done] Add CS304 manual SQL/mongosh demo scripts, EXPLAIN benchmarks, and runbook updates (t_9a913421, 2026-12-21)
  - Files: README.md, docs/evalforge_runbook.md, scripts/demo/cs304_verify.cli.ts, scripts/demo/mongo_cs304_demo.mongosh.js, scripts/demo/run_cs304_verification.ts, scripts/demo/sql_cs304_demo.sql, tests/demo/cs304-demo.test.ts
  - Verified by the factory: checks passed and reviewed before merge
- [done] Wire the API server to PostgreSQL and MongoDB and add first-admin bootstrap (t_4c6c70ea, 2026-12-21)
  - Files: .env.example, README.md, docs/evalforge_runbook.md, src/server/bootstrap/admin.ts, src/server/bootstrap/catalog.ts, src/server/bootstrap/index.ts, src/server/bootstrap/logger.ts, src/server/index.ts, tests/server/bootstrap.test.ts, tests/server/index.test.ts
  - Verified by the factory: checks passed and reviewed before merge
