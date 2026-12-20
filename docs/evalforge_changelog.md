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
  - Verified by the factory: checks passed and reviewed before merge
