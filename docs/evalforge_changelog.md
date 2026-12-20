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
- [done] Integrate: Implement MongoDB collections, indexes, 10K+ seed generator, and aggregations (t_2eb007d4, 2026-12-20)
  - Files: db/mongo/01_indexes.mongosh.js, db/mongo/02_aggregations.mongosh.js, db/mongo/03_seed_10k.mongosh.js, db/mongo/03_seed_10k.ts, src/server/db/mongo/errors.ts, src/server/db/mongo/in-memory-trace-repository.ts, src/server/db/mongo/index.ts, src/server/db/mongo/mongo-trace-repository.ts, src/server/db/mongo/pipelines.ts, src/server/db/mongo/types.ts, tests/mongo/mongo-scripts.test.ts, tests/mongo/seed-10k.test.ts, tests/mongo/trace-repository.test.ts
  - Verified by the factory: checks passed and reviewed before merge
