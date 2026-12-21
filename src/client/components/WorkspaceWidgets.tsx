import { useState } from 'react';
import type { FormEvent } from 'react';
import { Link } from 'react-router-dom';
import {
  computeRemainingBudget,
  getWorkspaceRecentRuns,
} from '../api.js';
import type { WorkspaceRunSummary, WorkspaceSummary } from '../api.js';
import { useAuth } from '../auth.js';

export function formatTokens(count: number): string {
  return count.toLocaleString('en-US');
}

export interface WorkspaceCardProps {
  workspace: WorkspaceSummary;
  showDetailLink?: boolean;
}

export function WorkspaceCard({
  workspace,
  showDetailLink = true,
}: WorkspaceCardProps) {
  const remaining = computeRemainingBudget(workspace);
  const ratio =
    workspace.monthlyTokenBudget > 0
      ? Math.min(100, Math.round((workspace.tokensUsed / workspace.monthlyTokenBudget) * 100))
      : workspace.tokensUsed > 0
        ? 100
        : 0;

  const fillClass =
    ratio >= 100
      ? 'ef-progress-fill at-limit'
      : ratio >= 80
        ? 'ef-progress-fill near-limit'
        : 'ef-progress-fill';

  const recentRuns = getWorkspaceRecentRuns(workspace);

  return (
    <article
      className="ef-card"
      data-testid={`workspace-card-${workspace.workspaceId}`}
    >
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'baseline',
          gap: '0.5rem',
        }}
      >
        <h3 style={{ margin: 0 }}>
          {showDetailLink ? (
            <Link to={`/workspaces/${workspace.workspaceId}`}>{workspace.name}</Link>
          ) : (
            workspace.name
          )}
        </h3>
        <span className="ef-muted">Workspace #{workspace.workspaceId}</span>
      </div>

      <div className="ef-budget-stats">
        <div className="ef-stat">
          <span className="ef-stat-label">Remaining Budget</span>
          <span
            className="ef-stat-value"
            data-testid={`workspace-remaining-${workspace.workspaceId}`}
          >
            {formatTokens(remaining)}
          </span>
        </div>
        <div className="ef-stat">
          <span className="ef-stat-label">Tokens Used</span>
          <span
            className="ef-stat-value"
            data-testid={`workspace-used-${workspace.workspaceId}`}
          >
            {formatTokens(workspace.tokensUsed)}
          </span>
        </div>
        <div className="ef-stat">
          <span className="ef-stat-label">Monthly Budget</span>
          <span
            className="ef-stat-value"
            data-testid={`workspace-budget-${workspace.workspaceId}`}
          >
            {formatTokens(workspace.monthlyTokenBudget)}
          </span>
        </div>
      </div>

      <div
        className="ef-progress-track"
        role="progressbar"
        aria-label={`${workspace.name} token budget usage`}
        aria-valuenow={workspace.tokensUsed}
        aria-valuemin={0}
        aria-valuemax={workspace.monthlyTokenBudget}
      >
        <div className={fillClass} style={{ width: `${ratio}%` }} />
      </div>

      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginTop: '0.6rem',
        }}
      >
        <span className="ef-muted">
          {ratio}% used · {recentRuns.length} recent{' '}
          {recentRuns.length === 1 ? 'run' : 'runs'}
        </span>
        {showDetailLink && (
          <Link to={`/workspaces/${workspace.workspaceId}`}>View Overview →</Link>
        )}
      </div>
    </article>
  );
}

export interface RecentRunsSummaryProps {
  runs: WorkspaceRunSummary[];
  title?: string;
}

export function RecentRunsSummary({
  runs,
  title = 'Recent Runs Summary',
}: RecentRunsSummaryProps) {
  const { canLaunchRun } = useAuth();

  return (
    <section className="ef-card ef-section" aria-label={title}>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: '0.75rem',
        }}
      >
        <h2 style={{ margin: 0, fontSize: '1.15rem' }}>{title}</h2>
        {canLaunchRun && (
          <Link to="/runs/new" className="ef-btn ef-btn-secondary">
            Launch New Run
          </Link>
        )}
      </div>

      {runs.length === 0 ? (
        <p className="ef-muted" style={{ margin: 0 }}>
          No recent evaluation runs recorded yet.
        </p>
      ) : (
        <table className="ef-table">
          <thead>
            <tr>
              <th>Run</th>
              <th>Status</th>
              <th>Model / Suite</th>
              <th>Score</th>
              <th>Tokens Consumed</th>
            </tr>
          </thead>
          <tbody>
            {runs.map((run) => (
              <tr key={run.runId}>
                <td>
                  <Link to={`/runs/${run.runId}`}>Run #{run.runId}</Link>
                </td>
                <td>
                  <span className={`ef-status-badge ef-status-${run.status}`}>
                    {run.status}
                  </span>
                </td>
                <td>
                  {run.modelName ?? (run.modelId ? `Model #${run.modelId}` : '—')} /{' '}
                  {run.suiteName ?? (run.suiteId ? `Suite #${run.suiteId}` : '—')}
                </td>
                <td>
                  {run.finalScore !== undefined && run.finalScore !== null
                    ? run.finalScore.toFixed(2)
                    : 'Pending'}
                </td>
                <td>{formatTokens(run.tokensConsumed ?? 0)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

export interface CreateWorkspaceBudgetFormProps {
  onCreated: (workspace: WorkspaceSummary) => void;
}

export function CreateWorkspaceBudgetForm({
  onCreated,
}: CreateWorkspaceBudgetFormProps) {
  const { api, canCreateWorkspace } = useAuth();
  const [name, setName] = useState('');
  const [monthlyTokenBudget, setMonthlyTokenBudget] = useState('500000');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!canCreateWorkspace) {
    return (
      <section className="ef-card ef-section" aria-label="Workspace permissions">
        <div className="ef-alert ef-alert-info" style={{ marginBottom: 0 }}>
          Read-only access: viewer accounts can inspect workspace token budgets and
          runs, but cannot create or modify workspaces.
        </div>
      </section>
    );
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);

    const trimmedName = name.trim();
    const parsedBudget = Number(monthlyTokenBudget);
    if (!trimmedName) {
      setError('Workspace name is required');
      return;
    }
    if (!Number.isInteger(parsedBudget) || parsedBudget < 0) {
      setError('Monthly token budget must be a non-negative integer');
      return;
    }

    setSubmitting(true);
    try {
      const created = await api.createWorkspace({
        name: trimmedName,
        monthlyTokenBudget: parsedBudget,
      });
      setName('');
      setMonthlyTokenBudget('500000');
      onCreated(created);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create workspace');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section className="ef-card ef-section" aria-label="Create workspace">
      <h2 style={{ fontSize: '1.15rem', marginBottom: '0.75rem' }}>
        Create Workspace Budget
      </h2>

      {error && (
        <div className="ef-alert ef-alert-error" role="alert">
          {error}
        </div>
      )}

      <form className="ef-form-inline" onSubmit={handleSubmit}>
        <div className="ef-field">
          <label htmlFor="create-workspace-name">Workspace Name</label>
          <input
            id="create-workspace-name"
            name="name"
            type="text"
            maxLength={80}
            placeholder="Local LLM Arena"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>

        <div className="ef-field">
          <label htmlFor="create-workspace-budget">Monthly Token Budget</label>
          <input
            id="create-workspace-budget"
            name="monthlyTokenBudget"
            type="number"
            min={0}
            step={1}
            required
            value={monthlyTokenBudget}
            onChange={(e) => setMonthlyTokenBudget(e.target.value)}
          />
        </div>

        <button
          type="submit"
          className="ef-btn ef-btn-primary"
          disabled={submitting}
        >
          {submitting ? 'Creating…' : 'Create Workspace'}
        </button>
      </form>
    </section>
  );
}
