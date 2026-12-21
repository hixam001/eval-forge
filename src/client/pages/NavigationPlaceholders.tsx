import { Link, useParams } from 'react-router-dom';
import { useAuth } from '../auth.js';

export function NewRunPage() {
  const { canLaunchRun } = useAuth();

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
      <p style={{ marginTop: '1rem' }}>
        <Link to="/workspaces">Return to Workspaces</Link>
      </p>
    </div>
  );
}

export function RunTraceDetailPage() {
  const { id } = useParams<{ id: string }>();

  return (
    <div className="ef-card">
      <h1>Run #{id} Trace Viewer</h1>
      <p className="ef-subtitle">
        Step-by-step MongoDB execution trace and nested tool-call inspector.
      </p>
      <p style={{ marginTop: '1rem' }}>
        <Link to="/workspaces">Return to Workspaces</Link>
      </p>
    </div>
  );
}

export function LeaderboardsPage() {
  return (
    <div className="ef-card">
      <h1>Suite Leaderboards</h1>
      <p className="ef-subtitle">
        Finalized model rankings queried from the SQL materialized view.
      </p>
    </div>
  );
}

export function AnalyticsPage() {
  return (
    <div className="ef-card">
      <h1>Trace &amp; Tool Analytics</h1>
      <p className="ef-subtitle">
        MongoDB $unwind, $group, and $facet tool failure rates and latency
        distributions.
      </p>
    </div>
  );
}
