# Runbook & Manual Query Checklist: EvalForge

## 1. Local Service Commands (Omarchy Linux)
```bash
# Start MongoDB
sudo systemctl enable --now mongodb

# Check status
systemctl status mongodb

# Open MongoDB shell
mongosh mongodb://127.0.0.1:27017
```

## 2. CS304 Manual Demo Checklist

### SQL Side (Oracle / PostgreSQL)
- [ ] Show **Views** (security view hiding sensitive fields + leaderboard materialized view)
- [ ] Show **Triggers** (budget enforcement + audit log insert)
- [ ] Show **Indexes & `EXPLAIN PLAN`** (before/after query cost)
- [ ] Show **Stored Procedure** (finalize run score & update budget)
- [ ] Show **RBAC** (`GRANT` / `REVOKE` test with read-only user)

### MongoDB Side (`mongosh` / Compass)
- [ ] Show **CRUD** (`insertOne`, `find` with projection, `updateOne` with `$push`, `deleteOne`)
- [ ] Show **Aggregation Pipeline** (`$match` -> `$unwind` -> `$group` -> `$facet` / `$lookup`)
- [ ] Show **Indexing & `explain("executionStats")`** (`COLLSCAN` vs `IXSCAN` on compound/partial/TTL index)

## 3. Troubleshooting
| Issue | Fix |
|---|---|
| `mongosh` connection refused | Run `sudo systemctl start mongodb` and re-check `systemctl status mongodb` |
| Slow query on large trace collection | Verify index exists with `db.traces.getIndexes()` and re-run `explain("executionStats")` |
| Port `27017` already in use | Check `ss -tulpn | grep 27017` |