import { useCallback, useEffect, useMemo, useState } from 'react';
import { getWorkspaceRecentRuns } from '../api.js';
import type { WorkspaceRunSummary, WorkspaceSummary } from '../api.js';
import { useAuth } from '../auth.js';
import {
  CreateWorkspaceBudgetForm,
  RecentRunsSummary,
  WorkspaceCard,
} from '../components/WorkspaceWidgets.js';

export function WorkspacesPage() {
  const { api } = useAuth();
  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadWorkspaces = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.listWorkspaces();
      setWorkspaces(res.workspaces);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load workspaces');
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void loadWorkspaces();
  }, [loadWorkspaces]);

  const allRecentRuns = useMemo<WorkspaceRunSummary[]>(() => {
    const collected: WorkspaceRunSummary[] = [];
    for (const ws of workspaces) {
      for (const run of getWorkspaceRecentRuns(ws)) {
        collected.push(run);
      }
    }
    return collected;
  }, [workspaces]);

  const handleCreated = (created: WorkspaceSummary) => {
    setWorkspaces((prev) => [...prev, created]);
  };

  return (
    <div>
      <div className="ef-page-header">
        <div>
          <h1>Workspaces &amp; Token Budgets</h1>
          <p className="ef-subtitle">
            Monitor SQL-enforced monthly token quotas and recent benchmark runs.
          </p>
        </div>
      </div>

      <CreateWorkspaceBudgetForm onCreated={handleCreated} />

      {error && (
        <div className="ef-alert ef-alert-error" role="alert">
          {error}
        </div>
      )}

      {loading ? (
        <p role="status">Loading workspaces…</p>
      ) : workspaces.length === 0 ? (
        <div className="ef-card ef-section">
          <p className="ef-muted" style={{ margin: 0 }}>
            No workspaces found yet. Create a workspace above to allocate a monthly
            token budget.
          </p>
        </div>
      ) : (
        <div className="ef-grid" aria-label="Workspace cards">
          {workspaces.map((ws) => (
            <WorkspaceCard key={ws.workspaceId} workspace={ws} />
          ))}
        </div>
      )}

      <RecentRunsSummary runs={allRecentRuns} />
    </div>
  );
}
