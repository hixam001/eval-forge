import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { LeaderboardEntry } from '../../shared/api.js';
import type { BenchmarkSuite } from '../../shared/domain.js';
import { useAuth } from '../auth.js';

export function LeaderboardsPage() {
  const { api } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const suiteParam = searchParams.get('suiteId') ?? '';

  const [suites, setSuites] = useState<BenchmarkSuite[]>([]);
  const [suitesLoading, setSuitesLoading] = useState(true);
  const [rankings, setRankings] = useState<LeaderboardEntry[]>([]);
  const [rankingsLoading, setRankingsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedSuiteId =
    suiteParam !== '' ? suiteParam : suites[0] ? String(suites[0].suiteId) : '';

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await api.listSuites();
        if (!cancelled) setSuites(res.suites);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load suites');
      } finally {
        if (!cancelled) setSuitesLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [api]);

  useEffect(() => {
    const suiteId = Number(selectedSuiteId);
    if (selectedSuiteId === '' || !Number.isInteger(suiteId) || suiteId < 1) {
      setRankings([]);
      return;
    }
    let cancelled = false;
    (async () => {
      setRankingsLoading(true);
      setError(null);
      try {
        const res = await api.getLeaderboard(suiteId);
        if (!cancelled) {
          setRankings([...res.rankings].sort((a, b) => b.avgScore - a.avgScore));
        }
      } catch (err) {
        if (!cancelled) {
          setRankings([]);
          setError(err instanceof Error ? err.message : 'Failed to load leaderboard');
        }
      } finally {
        if (!cancelled) setRankingsLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [api, selectedSuiteId]);

  return (
    <div className="ef-card">
      <h1>Suite Leaderboards</h1>
      <p className="ef-subtitle">
        Finalized model rankings queried from the SQL materialized view.
      </p>

      {suitesLoading ? (
        <p role="status">Loading benchmark suites…</p>
      ) : suites.length === 0 ? (
        <p className="ef-muted">No benchmark suites registered yet.</p>
      ) : (
        <div className="ef-field">
          <label htmlFor="leaderboard-suite">Benchmark Suite</label>
          <select
            id="leaderboard-suite"
            value={selectedSuiteId}
            onChange={(e) => setSearchParams({ suiteId: e.target.value })}
          >
            {suites.map((s) => (
              <option key={s.suiteId} value={String(s.suiteId)}>
                {s.name}
              </option>
            ))}
          </select>
        </div>
      )}

      {error && (
        <div className="ef-alert ef-alert-error" role="alert">
          {error}
        </div>
      )}

      {rankingsLoading ? (
        <p role="status">Loading rankings…</p>
      ) : (
        selectedSuiteId !== '' &&
        !error &&
        (rankings.length === 0 ? (
          <p className="ef-muted" data-testid="leaderboard-empty">
            No finalized runs for this suite yet. Finalize a run to populate the leaderboard.
          </p>
        ) : (
          <table className="ef-table" aria-label="Leaderboard rankings">
            <thead>
              <tr>
                <th>Rank</th>
                <th>Model</th>
                <th>Avg Score</th>
                <th>Runs</th>
              </tr>
            </thead>
            <tbody>
              {rankings.map((entry, index) => (
                <tr key={entry.modelName} data-testid={`leaderboard-row-${index + 1}`}>
                  <td>{index + 1}</td>
                  <td>{entry.modelName}</td>
                  <td>{entry.avgScore.toFixed(3)}</td>
                  <td>{entry.runs}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ))
      )}
    </div>
  );
}
