import { useCallback, useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import type { EvalRun } from '../../shared/domain.js';
import type { ToolCallStatus, Trace, TraceStatus } from '../../shared/traces.js';
import { TOOL_CALL_STATUSES, TRACE_STATUSES } from '../../shared/traces.js';
import { ApiClientError } from '../api.js';
import { useAuth } from '../auth.js';

function describeError(err: unknown, fallback: string): string {
  if (err instanceof ApiClientError && err.status === 503) {
    return `MongoDB trace service unavailable (503): ${err.message}. SQL run state is unaffected; retry shortly.`;
  }
  return err instanceof Error ? err.message : fallback;
}

function sortTraces(traces: Trace[]): Trace[] {
  return [...traces].sort((a, b) => a.step - b.step);
}

export function TraceStepCard({ trace }: { trace: Trace }) {
  return (
    <li className="ef-card ef-section" data-testid={`trace-step-${trace.step}`}>
      <div className="ef-page-header">
        <h3 style={{ margin: 0 }}>Step {trace.step}</h3>
        <span className={`ef-status-badge ef-status-${trace.status}`}>{trace.status}</span>
      </div>
      <p>
        <strong>Prompt:</strong> {trace.prompt}
      </p>
      {trace.response !== undefined && (
        <p>
          <strong>Response:</strong> {trace.response}
        </p>
      )}
      <p className="ef-muted">
        Tokens: {trace.tokensUsed}
        {trace.latencyMs !== undefined && ` · Latency: ${trace.latencyMs} ms`}
      </p>
      {trace.toolCalls.length === 0 ? (
        <p className="ef-muted">No tool calls in this step.</p>
      ) : (
        <table className="ef-table" aria-label={`Tool calls for step ${trace.step}`}>
          <thead>
            <tr>
              <th>Tool</th>
              <th>Status</th>
              <th>Latency (ms)</th>
              <th>Output</th>
            </tr>
          </thead>
          <tbody>
            {trace.toolCalls.map((call, index) => (
              <tr key={`${call.name}-${index}`} data-testid={`tool-call-${trace.step}-${index}`}>
                <td>{call.name}</td>
                <td>
                  <span className={`ef-status-badge ef-tool-${call.status}`}>{call.status}</span>
                </td>
                <td>{call.latencyMs}</td>
                <td>{call.outputPreview ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </li>
  );
}

export function RunTraceDetailPage() {
  const { id } = useParams<{ id: string }>();
  const runId = Number(id);
  const validRunId = Number.isInteger(runId) && runId > 0;
  const { api, canLaunchRun } = useAuth();

  const [run, setRun] = useState<EvalRun | null>(null);
  const [traces, setTraces] = useState<Trace[]>([]);
  const [loading, setLoading] = useState(true);
  const [runError, setRunError] = useState<string | null>(null);
  const [traceError, setTraceError] = useState<string | null>(null);

  // Append-trace form
  const [step, setStep] = useState('');
  const [prompt, setPrompt] = useState('');
  const [responseText, setResponseText] = useState('');
  const [traceTokens, setTraceTokens] = useState('0');
  const [traceLatency, setTraceLatency] = useState('');
  const [traceStatus, setTraceStatus] = useState<TraceStatus>('completed');
  const [toolName, setToolName] = useState('');
  const [toolStatus, setToolStatus] = useState<ToolCallStatus>('ok');
  const [toolLatency, setToolLatency] = useState('0');
  const [appendError, setAppendError] = useState<string | null>(null);
  const [appending, setAppending] = useState(false);

  // Finalize form
  const [finalScore, setFinalScore] = useState('');
  const [actualTokens, setActualTokens] = useState('');
  const [avgLatency, setAvgLatency] = useState('');
  const [finalizeError, setFinalizeError] = useState<string | null>(null);
  const [finalizeMessage, setFinalizeMessage] = useState<string | null>(null);
  const [finalizing, setFinalizing] = useState(false);

  const loadTraces = useCallback(async () => {
    setTraceError(null);
    try {
      const res = await api.listRunTraces(runId);
      setTraces(sortTraces(res.traces));
    } catch (err) {
      setTraceError(describeError(err, 'Failed to load traces'));
    }
  }, [api, runId]);

  useEffect(() => {
    if (!validRunId) {
      setLoading(false);
      setRunError('Invalid run id.');
      return;
    }
    let cancelled = false;
    (async () => {
      setLoading(true);
      setRunError(null);
      try {
        const loaded = await api.getRun(runId);
        if (cancelled) return;
        setRun(loaded);
      } catch (err) {
        if (!cancelled) setRunError(describeError(err, 'Failed to load run'));
      }
      if (!cancelled) {
        await loadTraces();
      }
      if (!cancelled) setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [api, runId, validRunId, loadTraces]);

  const nextStep = useMemo(
    () => traces.reduce((max, t) => Math.max(max, t.step), 0) + 1,
    [traces],
  );

  const isRunning = run?.status === 'running';
  const canMutate = canLaunchRun && isRunning;

  const handleAppend = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setAppendError(null);
    const stepNumber = step.trim() === '' ? nextStep : Number(step);
    const tokens = Number(traceTokens);
    if (!Number.isInteger(stepNumber) || stepNumber < 1) {
      setAppendError('Step must be a positive whole number.');
      return;
    }
    if (prompt.trim() === '') {
      setAppendError('Prompt is required.');
      return;
    }
    if (!Number.isInteger(tokens) || tokens < 0) {
      setAppendError('Tokens used must be a non-negative whole number.');
      return;
    }
    const latency = traceLatency.trim() === '' ? undefined : Number(traceLatency);
    if (latency !== undefined && (!Number.isInteger(latency) || latency < 0)) {
      setAppendError('Latency must be a non-negative whole number.');
      return;
    }
    const toolLatencyNumber = Number(toolLatency);
    if (toolName.trim() !== '' && (!Number.isInteger(toolLatencyNumber) || toolLatencyNumber < 0)) {
      setAppendError('Tool latency must be a non-negative whole number.');
      return;
    }

    setAppending(true);
    try {
      await api.appendTrace(runId, {
        step: stepNumber,
        prompt,
        ...(responseText.trim() !== '' ? { response: responseText } : {}),
        toolCalls:
          toolName.trim() !== ''
            ? [{ name: toolName.trim(), args: {}, status: toolStatus, latencyMs: toolLatencyNumber }]
            : [],
        tokensUsed: tokens,
        ...(latency !== undefined ? { latencyMs: latency } : {}),
        status: traceStatus,
      });
      setStep('');
      setPrompt('');
      setResponseText('');
      setTraceTokens('0');
      setTraceLatency('');
      setToolName('');
      setToolLatency('0');
      await loadTraces();
    } catch (err) {
      setAppendError(describeError(err, 'Failed to append trace'));
    } finally {
      setAppending(false);
    }
  };

  const handleFinalize = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFinalizeError(null);
    setFinalizeMessage(null);
    const score = Number(finalScore);
    const tokens = Number(actualTokens);
    const latency = Number(avgLatency);
    if (finalScore.trim() === '' || Number.isNaN(score) || score < 0 || score > 1) {
      setFinalizeError('Final score must be between 0 and 1.');
      return;
    }
    if (actualTokens.trim() === '' || !Number.isInteger(tokens) || tokens < 0) {
      setFinalizeError('Actual tokens used must be a non-negative whole number.');
      return;
    }
    if (avgLatency.trim() === '' || !Number.isInteger(latency) || latency < 0) {
      setFinalizeError('Average latency must be a non-negative whole number.');
      return;
    }

    setFinalizing(true);
    try {
      const res = await api.finalizeRun(runId, {
        finalScore: score,
        actualTokensUsed: tokens,
        avgLatencyMs: latency,
      });
      setRun((prev) =>
        prev
          ? {
              ...prev,
              status: res.status,
              finalScore: res.finalScore,
              tokensConsumed: tokens,
              avgLatencyMs: latency,
            }
          : prev,
      );
      setFinalizeMessage(
        `Run finalized with score ${res.finalScore}. Remaining workspace budget: ${res.remainingBudget.toLocaleString()} tokens.`,
      );
    } catch (err) {
      setFinalizeError(describeError(err, 'Failed to finalize run'));
    } finally {
      setFinalizing(false);
    }
  };

  return (
    <div>
      <div className="ef-page-header">
        <div>
          <h1>Run #{id} Trace Viewer</h1>
          <p className="ef-subtitle">
            Step-by-step MongoDB execution trace and nested tool-call inspector.
          </p>
        </div>
        {run && (
          <span
            className={`ef-status-badge ef-status-${run.status}`}
            data-testid="run-status"
          >
            {run.status}
          </span>
        )}
      </div>

      {runError && (
        <div className="ef-alert ef-alert-error" role="alert">
          {runError}
        </div>
      )}

      {run && (
        <div className="ef-card ef-section ef-budget-stats" data-testid="run-summary">
          <div className="ef-stat">
            <span className="ef-stat-label">Workspace</span>
            <span className="ef-stat-value">{run.workspaceId}</span>
          </div>
          <div className="ef-stat">
            <span className="ef-stat-label">Final Score</span>
            <span className="ef-stat-value">{run.finalScore ?? '—'}</span>
          </div>
          <div className="ef-stat">
            <span className="ef-stat-label">Tokens Consumed</span>
            <span className="ef-stat-value">{run.tokensConsumed}</span>
          </div>
          <div className="ef-stat">
            <span className="ef-stat-label">Avg Latency (ms)</span>
            <span className="ef-stat-value">{run.avgLatencyMs ?? '—'}</span>
          </div>
        </div>
      )}

      {traceError && (
        <div className="ef-alert ef-alert-error" role="alert" data-testid="trace-error">
          {traceError}
        </div>
      )}

      <section className="ef-section" aria-label="Trace steps">
        <h2>Trace Steps</h2>
        {loading ? (
          <p role="status">Loading run traces…</p>
        ) : traces.length === 0 && !traceError ? (
          <div className="ef-card" data-testid="trace-empty-state">
            <p style={{ margin: 0 }}>No trace steps have been logged for this run yet.</p>
            {canMutate ? (
              <p className="ef-muted">
                Append the first step with the form below to start the MongoDB trace.
              </p>
            ) : (
              <p className="ef-muted">
                Traces appear here as agents log steps.{' '}
                <Link to="/runs/new">Launch a new run</Link>
              </p>
            )}
          </div>
        ) : (
          <ol style={{ listStyle: 'none', padding: 0 }}>
            {traces.map((trace) => (
              <TraceStepCard key={trace.traceId ?? `${trace.runId}-${trace.step}`} trace={trace} />
            ))}
          </ol>
        )}
      </section>

      {run && canLaunchRun && (
        <section className="ef-card ef-section" aria-label="Append trace step">
          <h2>Append Trace Step</h2>
          {!isRunning && (
            <div className="ef-alert ef-alert-info" data-testid="trace-submission-closed">
              This run is {run.status}; trace submission is disabled.
            </div>
          )}
          <form className="ef-form" onSubmit={handleAppend} aria-label="Append trace">
            <fieldset disabled={!isRunning || appending} style={{ border: 0, padding: 0 }}>
              <div className="ef-field">
                <label htmlFor="trace-step">Step</label>
                <input
                  id="trace-step"
                  type="number"
                  min={1}
                  placeholder={String(nextStep)}
                  value={step}
                  onChange={(e) => setStep(e.target.value)}
                />
              </div>
              <div className="ef-field">
                <label htmlFor="trace-prompt">Prompt</label>
                <textarea
                  id="trace-prompt"
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                />
              </div>
              <div className="ef-field">
                <label htmlFor="trace-response">Response</label>
                <textarea
                  id="trace-response"
                  value={responseText}
                  onChange={(e) => setResponseText(e.target.value)}
                />
              </div>
              <div className="ef-field">
                <label htmlFor="trace-tokens">Tokens Used</label>
                <input
                  id="trace-tokens"
                  type="number"
                  min={0}
                  value={traceTokens}
                  onChange={(e) => setTraceTokens(e.target.value)}
                />
              </div>
              <div className="ef-field">
                <label htmlFor="trace-latency">Step Latency (ms)</label>
                <input
                  id="trace-latency"
                  type="number"
                  min={0}
                  value={traceLatency}
                  onChange={(e) => setTraceLatency(e.target.value)}
                />
              </div>
              <div className="ef-field">
                <label htmlFor="trace-status">Step Status</label>
                <select
                  id="trace-status"
                  value={traceStatus}
                  onChange={(e) => setTraceStatus(e.target.value as TraceStatus)}
                >
                  {TRACE_STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </div>
              <div className="ef-field">
                <label htmlFor="tool-name">Tool Call Name (optional)</label>
                <input
                  id="tool-name"
                  value={toolName}
                  onChange={(e) => setToolName(e.target.value)}
                />
              </div>
              <div className="ef-field">
                <label htmlFor="tool-status">Tool Call Status</label>
                <select
                  id="tool-status"
                  value={toolStatus}
                  onChange={(e) => setToolStatus(e.target.value as ToolCallStatus)}
                >
                  {TOOL_CALL_STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </div>
              <div className="ef-field">
                <label htmlFor="tool-latency">Tool Call Latency (ms)</label>
                <input
                  id="tool-latency"
                  type="number"
                  min={0}
                  value={toolLatency}
                  onChange={(e) => setToolLatency(e.target.value)}
                />
              </div>
              {appendError && (
                <div className="ef-alert ef-alert-error" role="alert">
                  {appendError}
                </div>
              )}
              <div className="ef-actions">
                <button type="submit" className="ef-btn ef-btn-primary">
                  {appending ? 'Appending…' : 'Append Trace'}
                </button>
              </div>
            </fieldset>
          </form>
        </section>
      )}

      {run && canLaunchRun && isRunning && (
        <section className="ef-card ef-section" aria-label="Finalize run">
          <h2>Finalize Run</h2>
          <form className="ef-form" onSubmit={handleFinalize} aria-label="Finalize run form">
            <div className="ef-field">
              <label htmlFor="finalize-score">Final Score (0–1)</label>
              <input
                id="finalize-score"
                type="number"
                min={0}
                max={1}
                step="any"
                value={finalScore}
                onChange={(e) => setFinalScore(e.target.value)}
              />
            </div>
            <div className="ef-field">
              <label htmlFor="finalize-tokens">Actual Tokens Used</label>
              <input
                id="finalize-tokens"
                type="number"
                min={0}
                value={actualTokens}
                onChange={(e) => setActualTokens(e.target.value)}
              />
            </div>
            <div className="ef-field">
              <label htmlFor="finalize-latency">Average Latency (ms)</label>
              <input
                id="finalize-latency"
                type="number"
                min={0}
                value={avgLatency}
                onChange={(e) => setAvgLatency(e.target.value)}
              />
            </div>
            {finalizeError && (
              <div className="ef-alert ef-alert-error" role="alert">
                {finalizeError}
              </div>
            )}
            <div className="ef-actions">
              <button type="submit" className="ef-btn ef-btn-primary" disabled={finalizing}>
                {finalizing ? 'Finalizing…' : 'Finalize Run'}
              </button>
            </div>
          </form>
        </section>
      )}

      {finalizeMessage && (
        <div className="ef-alert ef-alert-info" role="status" data-testid="finalize-success">
          {finalizeMessage}
        </div>
      )}

      {!canLaunchRun && (
        <div className="ef-alert ef-alert-info">
          Read-only view: viewer accounts cannot append traces or finalize runs.
        </div>
      )}

      <p style={{ marginTop: '1rem' }}>
        <Link to="/workspaces">Return to Workspaces</Link>
        {' · '}
        {validRunId && <Link to={`/analytics?runId=${runId}`}>View tool analytics</Link>}
      </p>
    </div>
  );
}
