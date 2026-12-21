import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { getWorkspaceRecentRuns } from '../api.js';
import type { WorkspaceSummary } from '../api.js';
import { useAuth } from '../auth.js';
import {
  CreateWorkspaceBudgetForm,
  RecentRunsSummary,
  WorkspaceCard,
} from '../components/WorkspaceWidgets.js';

export function WorkspaceDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { api, user } = useAuth();

  const [workspace, setWorkspace] = useState<WorkspaceSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [budgetDraft, setBudgetDraft] = useState('');
  const [updatingBudget, setUpdatingBudget] = useState(false);
  const [updateError, setUpdateError] = useState<string | null>(null);

  const workspaceId = Number(id);

  const loadWorkspace = useCallback(async () => {
    if (!Number.isInteger(workspaceId) || workspaceId <= 0) {
      setError('Invalid workspace ID');
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const ws = await api.getWorkspace(workspaceId);
      setWorkspace(ws);
      setBudgetDraft(String(ws.monthlyTokenBudget));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load workspace');
    } finally {
      setLoading(false);
    }
  }, [api, workspaceId]);

  useEffect(() => {
    void loadWorkspace();
  }, [loadWorkspace]);

  const canEditThisWorkspace =
    workspace !== null &&
    user !== null &&
    (user.role === 'admin' ||
      (user.role === 'evaluator' && workspace.ownerId === user.userId));

  const handleUpdateBudget = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!workspace) return;
    setUpdateError(null);

    const parsed = Number(budgetDraft);
    if (!Number.isInteger(parsed) || parsed < 0) {
      setUpdateError('Monthly token budget must be a non-negative integer');
      return;
    }

    setUpdatingBudget(true);
    try {
      const updated = await api.updateWorkspace(workspace.workspaceId, {
        monthlyTokenBudget: parsed,
      });
      setWorkspace((prev) => ({
        ...prev,
        ...updated,
        recentRuns: updated.recentRuns ?? prev?.recentRuns,
        runs: updated.runs ?? prev?.runs,
      }));
    } catch (err) {
      setUpdateError(
        err instanceof Error ? err.message : 'Failed to update workspace budget',
      );
    } finally {
      setUpdatingBudget(false);
    }
  };

  return (
    <div>
      <div style={{ marginBottom: '1rem' }}>
        <Link to="/workspaces">← Back to All Workspaces</Link>
      </div>

      {error && (
        <div className="ef-alert ef-alert-error" role="alert">
          {error}
        </div>
      )}

      {loading ? (
        <p role="status">Loading workspace overview…</p>
      ) : workspace ? (
        <>
          <div className="ef-page-header">
            <div>
              <h1>{workspace.name}</h1>
              <p className="ef-subtitle">
                Workspace #{workspace.workspaceId} · Owner #{workspace.ownerId}
              </p>
            </div>
          </div>

          <div className="ef-section">
            <WorkspaceCard workspace={workspace} showDetailLink={false} />
          </div>

          {canEditThisWorkspace && (
            <section className="ef-card ef-section" aria-label="Adjust monthly budget">
              <h2 style={{ fontSize: '1.15rem', marginBottom: '0.75rem' }}>
                Adjust Monthly Token Budget
              </h2>
              {updateError && (
                <div className="ef-alert ef-alert-error" role="alert">
                  {updateError}
                </div>
              )}
              <form className="ef-form-inline" onSubmit={handleUpdateBudget}>
                <div className="ef-field">
                  <label htmlFor="update-workspace-budget">
                    Updated Monthly Budget
                  </label>
                  <input
                    id="update-workspace-budget"
                    name="monthlyTokenBudget"
                    type="number"
                    min={0}
                    step={1}
                    required
                    value={budgetDraft}
                    onChange={(e) => setBudgetDraft(e.target.value)}
                  />
                </div>
                <button
                  type="submit"
                  className="ef-btn ef-btn-secondary"
                  disabled={updatingBudget}
                >
                  {updatingBudget ? 'Saving…' : 'Update Budget'}
                </button>
              </form>
            </section>
          )}

          <RecentRunsSummary
            runs={getWorkspaceRecentRuns(workspace)}
            title="Workspace Recent Runs"
          />

          <CreateWorkspaceBudgetForm
            onCreated={(created) => {
              navigate(`/workspaces/${created.workspaceId}`);
            }}
          />
        </>
      ) : null}
    </div>
  );
}
