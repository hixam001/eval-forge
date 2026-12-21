import { useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import type { BenchmarkSuite, Model } from '../../shared/domain.js';
import {
  computeRemainingBudget,
  getBudgetExceededDetails,
} from '../api.js';
import type { WorkspaceSummary } from '../api.js';
import { useAuth } from '../auth.js';

interface BudgetAlert {
  message: string;
  remaining: number | null;
  requested: number | null;
}

export function NewRunPage() {
  const { api, canLaunchRun } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([]);
  const [models, setModels] = useState<Model[]>([]);
  const [suites, setSuites] = useState<BenchmarkSuite[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [workspaceId, setWorkspaceId] = useState(searchParams.get('workspaceId') ?? '');
  const [modelId, setModelId] = useState('');
  const [suiteId, setSuiteId] = useState('');
  const [estimatedTokens, setEstimatedTokens] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [budgetAlert, setBudgetAlert] = useState<BudgetAlert | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [wsRes, modelRes, suiteRes] = await Promise.all([
          api.listWorkspaces(),
          api.listModels(),
          api.listSuites(),
        ]);
        if (cancelled) return;
        setWorkspaces(wsRes.workspaces);
        setModels(modelRes.models);
        setSuites(suiteRes.suites);
        setWorkspaceId((prev) =>
          prev !== '' ? prev : wsRes.workspaces[0] ? String(wsRes.workspaces[0].workspaceId) : '',
        );
        setModelId(modelRes.models[0] ? String(modelRes.models[0].modelId) : '');
        setSuiteId(suiteRes.suites[0] ? String(suiteRes.suites[0].suiteId) : '');
      } catch (err) {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : 'Failed to load run options');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [api]);

  const selectedWorkspace = useMemo(
    () => workspaces.find((ws) => String(ws.workspaceId) === workspaceId),
    [workspaces, workspaceId],
  );

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    setBudgetAlert(null);

    const tokens = Number(estimatedTokens);
    if (!workspaceId || !modelId || !suiteId) {
      setError('Select a workspace, model, and benchmark suite.');
      return;
    }
    if (estimatedTokens.trim() === '' || !Number.isInteger(tokens) || tokens < 0) {
      setError('Estimated tokens must be a non-negative whole number.');
      return;
    }

    setSubmitting(true);
    try {
      const run = await api.startEvalRun(Number(workspaceId), {
        modelId: Number(modelId),
        suiteId: Number(suiteId),
        estimatedTokens: tokens,
      });
      navigate(`/runs/${run.runId}`);
    } catch (err) {
      const budget = getBudgetExceededDetails(err);
      if (budget) {
        const remaining =
          budget.monthlyTokenBudget !== undefined && budget.tokensUsed !== undefined
            ? Math.max(0, budget.monthlyTokenBudget - budget.tokensUsed)
            : selectedWorkspace
              ? computeRemainingBudget(selectedWorkspace)
              : null;
        setBudgetAlert({
          message: err instanceof Error ? err.message : 'Workspace token budget exceeded',
          remaining,
          requested: budget.requestedTokens ?? tokens,
        });
      } else {
        setError(err instanceof Error ? err.message : 'Failed to launch evaluation run');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="ef-card">
      <h1>Launch Evaluation Run</h1>
      <p className="ef-subtitle">
        Select a workspace, registered model, and benchmark suite to start a
        SQL-budget-checked evaluation run.
      </p>

      {!canLaunchRun && (
        <div className="ef-alert ef-alert-info" style={{ marginTop: '1rem' }}>
          Read-only view: viewer accounts cannot launch evaluation runs.
        </div>
      )}

      {loadError && (
        <div className="ef-alert ef-alert-error" role="alert">
          {loadError}
        </div>
      )}

      {loading ? (
        <p role="status">Loading workspaces, models, and suites…</p>
      ) : (
        canLaunchRun && (
          <form className="ef-form" onSubmit={handleSubmit} aria-label="Launch evaluation run">
            <div className="ef-field">
              <label htmlFor="run-workspace">Workspace</label>
              <select
                id="run-workspace"
                value={workspaceId}
                onChange={(e) => setWorkspaceId(e.target.value)}
              >
                {workspaces.length === 0 && <option value="">No workspaces available</option>}
                {workspaces.map((ws) => (
                  <option key={ws.workspaceId} value={String(ws.workspaceId)}>
                    {ws.name}
                  </option>
                ))}
              </select>
              {selectedWorkspace && (
                <small className="ef-muted" data-testid="workspace-remaining-budget">
                  Remaining budget:{' '}
                  {computeRemainingBudget(selectedWorkspace).toLocaleString()} tokens
                </small>
              )}
            </div>

            <div className="ef-field">
              <label htmlFor="run-model">Model</label>
              <select id="run-model" value={modelId} onChange={(e) => setModelId(e.target.value)}>
                {models.length === 0 && <option value="">No models registered</option>}
                {models.map((m) => (
                  <option key={m.modelId} value={String(m.modelId)}>
                    {m.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="ef-field">
              <label htmlFor="run-suite">Benchmark Suite</label>
              <select id="run-suite" value={suiteId} onChange={(e) => setSuiteId(e.target.value)}>
                {suites.length === 0 && <option value="">No suites available</option>}
                {suites.map((s) => (
                  <option key={s.suiteId} value={String(s.suiteId)}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="ef-field">
              <label htmlFor="run-estimated-tokens">Estimated Tokens</label>
              <input
                id="run-estimated-tokens"
                type="number"
                min={0}
                step={1}
                value={estimatedTokens}
                onChange={(e) => setEstimatedTokens(e.target.value)}
              />
            </div>

            {budgetAlert && (
              <div
                className="ef-alert ef-alert-error"
                role="alert"
                data-testid="budget-exceeded-alert"
              >
                <strong>Budget exceeded (422).</strong> The SQL budget trigger rejected this
                run.
                {budgetAlert.remaining !== null && (
                  <>
                    {' '}
                    Remaining budget: {budgetAlert.remaining.toLocaleString()} tokens
                    {budgetAlert.requested !== null &&
                      `, requested: ${budgetAlert.requested.toLocaleString()} tokens`}
                    .
                  </>
                )}{' '}
                Lower the estimated tokens or raise the workspace budget.
                <div className="ef-muted">{budgetAlert.message}</div>
              </div>
            )}

            {error && (
              <div className="ef-alert ef-alert-error" role="alert">
                {error}
              </div>
            )}

            <div className="ef-actions">
              <button type="submit" className="ef-btn ef-btn-primary" disabled={submitting}>
                {submitting ? 'Launching…' : 'Launch Run'}
              </button>
            </div>
          </form>
        )
      )}

      <p style={{ marginTop: '1rem' }}>
        <Link to="/workspaces">Return to Workspaces</Link>
      </p>
    </div>
  );
}
