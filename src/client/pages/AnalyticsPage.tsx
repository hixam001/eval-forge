import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import type { ToolFailureMetric } from '../../shared/api.js';
import { ApiClientError } from '../api.js';
import type { LatencyBucket } from '../api.js';
import { useAuth } from '../auth.js';

const BUCKET_BOUNDARIES = [0, 100, 250, 500, 1000, 2500] as const;

export function formatLatencyBucket(bucket: number | string): string {
  if (typeof bucket === 'string') {
    return `${bucket} ms`;
  }
  const index = BUCKET_BOUNDARIES.findIndex((b) => b === bucket);
  const upper = index >= 0 ? BUCKET_BOUNDARIES[index + 1] : undefined;
  return upper !== undefined ? `${bucket}–${upper} ms` : `${bucket}+ ms`;
}

export function AnalyticsPage() {
  const { api } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const runParam = searchParams.get('runId') ?? '';

  const [runInput, setRunInput] = useState(runParam);
  const [tools, setTools] = useState<ToolFailureMetric[]>([]);
  const [buckets, setBuckets] = useState<LatencyBucket[]>([]);
  const [loadedRunId, setLoadedRunId] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setRunInput(runParam);
    const runId = Number(runParam);
    if (runParam === '' || !Number.isInteger(runId) || runId < 1) {
      setLoadedRunId(null);
      setTools([]);
      setBuckets([]);
      return;
    }
    let cancelled = false;
    (async () => {
      setLoading(true);
      setError(null);
      try {
        const res = await api.getToolFailures(runId);
        if (cancelled) return;
        setTools(res.tools);
        setBuckets(res.latencyBuckets ?? []);
        setLoadedRunId(res.runId);
      } catch (err) {
        if (cancelled) return;
        setTools([]);
        setBuckets([]);
        setLoadedRunId(null);
        if (err instanceof ApiClientError && err.status === 503) {
          setError(
            `MongoDB analytics unavailable (503): ${err.message}. Retry once the trace store recovers.`,
          );
        } else {
          setError(err instanceof Error ? err.message : 'Failed to load analytics');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [api, runParam]);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const runId = Number(runInput);
    if (!Number.isInteger(runId) || runId < 1) {
      setError('Enter a valid run ID.');
      return;
    }
    setSearchParams({ runId: String(runId) });
  };

  const totalCalls = tools.reduce((sum, t) => sum + t.calls, 0);
  const totalFailures = tools.reduce((sum, t) => sum + t.failures, 0);
  const maxBucketCount = buckets.reduce((max, b) => Math.max(max, b.count), 0);

  return (
    <div>
      <div className="ef-card">
        <h1>Trace &amp; Tool Analytics</h1>
        <p className="ef-subtitle">
          MongoDB $unwind, $group, and $facet tool failure rates and latency
          distributions.
        </p>
        <form className="ef-form ef-form-inline" onSubmit={handleSubmit} aria-label="Analytics filter">
          <div className="ef-field">
            <label htmlFor="analytics-run-id">Run ID</label>
            <input
              id="analytics-run-id"
              type="number"
              min={1}
              value={runInput}
              onChange={(e) => setRunInput(e.target.value)}
            />
          </div>
          <button type="submit" className="ef-btn ef-btn-primary">
            Load Analytics
          </button>
        </form>
      </div>

      {error && (
        <div className="ef-alert ef-alert-error" role="alert">
          {error}
        </div>
      )}

      {loading && <p role="status">Running MongoDB aggregation…</p>}

      {!loading && loadedRunId === null && !error && (
        <p className="ef-muted" data-testid="analytics-prompt">
          Choose a run to inspect its tool failures and latency distribution.
        </p>
      )}

      {!loading && loadedRunId !== null && (
        <>
          <section className="ef-card ef-section" aria-label="Tool failure metrics">
            <h2>
              Tool Failures for <Link to={`/runs/${loadedRunId}`}>Run #{loadedRunId}</Link>
            </h2>
            {tools.length === 0 ? (
              <p className="ef-muted" data-testid="analytics-empty">
                No tool calls recorded for this run yet.
              </p>
            ) : (
              <>
                <p className="ef-muted">
                  {totalCalls} calls · {totalFailures} failures
                </p>
                <table className="ef-table" aria-label="Per-tool metrics">
                  <thead>
                    <tr>
                      <th>Tool</th>
                      <th>Calls</th>
                      <th>Failures</th>
                      <th>Failure Rate</th>
                      <th>Avg Latency (ms)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {tools.map((tool) => (
                      <tr key={tool.name} data-testid={`tool-metric-${tool.name}`}>
                        <td>{tool.name}</td>
                        <td>{tool.calls}</td>
                        <td>{tool.failures}</td>
                        <td>
                          {tool.calls > 0
                            ? `${((tool.failures / tool.calls) * 100).toFixed(1)}%`
                            : '0.0%'}
                        </td>
                        <td>{Math.round(tool.avgLatencyMs)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}
          </section>

          <section className="ef-card ef-section" aria-label="Latency distribution">
            <h2>Latency Distribution</h2>
            {buckets.length === 0 ? (
              <p className="ef-muted">No latency samples available.</p>
            ) : (
              <table className="ef-table" aria-label="Latency buckets">
                <thead>
                  <tr>
                    <th>Bucket</th>
                    <th>Tool Calls</th>
                    <th>Share</th>
                  </tr>
                </thead>
                <tbody>
                  {buckets.map((b) => (
                    <tr key={String(b.bucket)} data-testid={`latency-bucket-${String(b.bucket)}`}>
                      <td>{formatLatencyBucket(b.bucket)}</td>
                      <td>{b.count}</td>
                      <td>
                        <div className="ef-progress-track" aria-hidden="true">
                          <div
                            className="ef-progress-fill"
                            style={{
                              width: `${maxBucketCount > 0 ? (b.count / maxBucketCount) * 100 : 0}%`,
                            }}
                          />
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        </>
      )}
    </div>
  );
}
