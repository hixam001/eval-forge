import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { BENCHMARK_SUITE_CATEGORIES } from '../../shared/domain.js';
import type {
  BenchmarkSuite,
  BenchmarkSuiteCategory,
} from '../../shared/domain.js';
import { useAuth } from '../auth.js';

export function SuitesPage() {
  const { api, canManageCatalog, isViewer } = useAuth();
  const [suites, setSuites] = useState<BenchmarkSuite[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Create form state
  const [name, setName] = useState('');
  const [category, setCategory] = useState<BenchmarkSuiteCategory>('coding');
  const [taskCount, setTaskCount] = useState('40');
  const [creating, setCreating] = useState(false);

  // Edit form state
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editName, setEditName] = useState('');
  const [editCategory, setEditCategory] =
    useState<BenchmarkSuiteCategory>('coding');
  const [editTaskCount, setEditTaskCount] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  const loadSuites = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.listSuites();
      setSuites(res.suites);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to load benchmark suites',
      );
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void loadSuites();
  }, [loadSuites]);

  const handleCreate = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);

    const parsedCount = Number(taskCount);
    if (!Number.isInteger(parsedCount) || parsedCount <= 0) {
      setError('Task count must be a positive integer');
      return;
    }

    setCreating(true);
    try {
      const created = await api.createSuite({
        name: name.trim(),
        category,
        taskCount: parsedCount,
      });
      setSuites((prev) => [...prev, created]);
      setName('');
      setCategory('coding');
      setTaskCount('40');
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to create benchmark suite',
      );
    } finally {
      setCreating(false);
    }
  };

  const startEdit = (suite: BenchmarkSuite) => {
    setEditingId(suite.suiteId);
    setEditName(suite.name);
    setEditCategory(suite.category);
    setEditTaskCount(String(suite.taskCount));
    setError(null);
  };

  const cancelEdit = () => {
    setEditingId(null);
  };

  const handleSaveEdit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (editingId === null) return;
    setError(null);

    const parsedCount = Number(editTaskCount);
    if (!Number.isInteger(parsedCount) || parsedCount <= 0) {
      setError('Task count must be a positive integer');
      return;
    }

    setSavingEdit(true);
    try {
      const updated = await api.updateSuite(editingId, {
        name: editName.trim(),
        category: editCategory,
        taskCount: parsedCount,
      });
      setSuites((prev) =>
        prev.map((s) => (s.suiteId === updated.suiteId ? updated : s)),
      );
      setEditingId(null);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to update benchmark suite',
      );
    } finally {
      setSavingEdit(false);
    }
  };

  const handleDelete = async (suite: BenchmarkSuite) => {
    setError(null);
    try {
      await api.deleteSuite(suite.suiteId);
      setSuites((prev) => prev.filter((s) => s.suiteId !== suite.suiteId));
      if (editingId === suite.suiteId) {
        setEditingId(null);
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to delete benchmark suite',
      );
    }
  };

  return (
    <div>
      <div className="ef-page-header">
        <div>
          <h1>Benchmark Suite Catalog</h1>
          <p className="ef-subtitle">
            Standardized coding, reasoning, RAG, and tool-use evaluation suites.
          </p>
        </div>
      </div>

      {!canManageCatalog && (
        <div className="ef-alert ef-alert-info" role="note">
          {isViewer
            ? 'Read-only view: viewer accounts can browse benchmark suites, but cannot create, edit, or delete suites.'
            : 'Read-only catalog: only admin accounts can create, edit, or delete benchmark suites.'}
        </div>
      )}

      {error && (
        <div className="ef-alert ef-alert-error" role="alert">
          {error}
        </div>
      )}

      {canManageCatalog && (
        <section className="ef-card ef-section" aria-label="Create benchmark suite">
          <h2 style={{ fontSize: '1.15rem', marginBottom: '0.75rem' }}>
            Create Benchmark Suite
          </h2>
          <form className="ef-form-inline" onSubmit={handleCreate}>
            <div className="ef-field">
              <label htmlFor="suite-name">Suite Name</label>
              <input
                id="suite-name"
                name="name"
                type="text"
                maxLength={100}
                placeholder="HumanEval-lite"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>

            <div className="ef-field">
              <label htmlFor="suite-category">Category</label>
              <select
                id="suite-category"
                name="category"
                value={category}
                onChange={(e) =>
                  setCategory(e.target.value as BenchmarkSuiteCategory)
                }
              >
                {BENCHMARK_SUITE_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
            </div>

            <div className="ef-field">
              <label htmlFor="suite-task-count">Task Count</label>
              <input
                id="suite-task-count"
                name="taskCount"
                type="number"
                min={1}
                step={1}
                required
                value={taskCount}
                onChange={(e) => setTaskCount(e.target.value)}
              />
            </div>

            <button
              type="submit"
              className="ef-btn ef-btn-primary"
              disabled={creating}
            >
              {creating ? 'Creating…' : 'Create Suite'}
            </button>
          </form>
        </section>
      )}

      {canManageCatalog && editingId !== null && (
        <section className="ef-card ef-section" aria-label="Edit benchmark suite">
          <h2 style={{ fontSize: '1.15rem', marginBottom: '0.75rem' }}>
            Edit Suite #{editingId}
          </h2>
          <form className="ef-form-inline" onSubmit={handleSaveEdit}>
            <div className="ef-field">
              <label htmlFor="edit-suite-name">Edit Suite Name</label>
              <input
                id="edit-suite-name"
                name="name"
                type="text"
                maxLength={100}
                required
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
              />
            </div>

            <div className="ef-field">
              <label htmlFor="edit-suite-category">Edit Category</label>
              <select
                id="edit-suite-category"
                name="category"
                value={editCategory}
                onChange={(e) =>
                  setEditCategory(e.target.value as BenchmarkSuiteCategory)
                }
              >
                {BENCHMARK_SUITE_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
            </div>

            <div className="ef-field">
              <label htmlFor="edit-suite-task-count">Edit Task Count</label>
              <input
                id="edit-suite-task-count"
                name="taskCount"
                type="number"
                min={1}
                step={1}
                required
                value={editTaskCount}
                onChange={(e) => setEditTaskCount(e.target.value)}
              />
            </div>

            <div className="ef-actions">
              <button
                type="submit"
                className="ef-btn ef-btn-primary"
                disabled={savingEdit}
              >
                {savingEdit ? 'Saving…' : 'Save Suite'}
              </button>
              <button
                type="button"
                className="ef-btn ef-btn-secondary"
                onClick={cancelEdit}
              >
                Cancel
              </button>
            </div>
          </form>
        </section>
      )}

      <section className="ef-card" aria-label="Benchmark suites">
        <h2 style={{ fontSize: '1.15rem', marginBottom: '0.75rem' }}>
          Available Suites ({suites.length})
        </h2>

        {loading ? (
          <p role="status">Loading benchmark suites…</p>
        ) : suites.length === 0 ? (
          <p className="ef-muted" style={{ margin: 0 }}>
            No benchmark suites configured yet.
          </p>
        ) : (
          <table className="ef-table">
            <thead>
              <tr>
                <th>ID</th>
                <th>Suite Name</th>
                <th>Category</th>
                <th>Task Count</th>
                {canManageCatalog && <th>Actions</th>}
              </tr>
            </thead>
            <tbody>
              {suites.map((suite) => (
                <tr
                  key={suite.suiteId}
                  data-testid={`suite-row-${suite.suiteId}`}
                >
                  <td>#{suite.suiteId}</td>
                  <td>{suite.name}</td>
                  <td>{suite.category}</td>
                  <td>{suite.taskCount} tasks</td>
                  {canManageCatalog && (
                    <td>
                      <div className="ef-actions">
                        <button
                          type="button"
                          className="ef-btn ef-btn-secondary"
                          aria-label={`Edit ${suite.name}`}
                          onClick={() => startEdit(suite)}
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          className="ef-btn ef-btn-danger"
                          aria-label={`Delete ${suite.name}`}
                          onClick={() => void handleDelete(suite)}
                        >
                          Delete
                        </button>
                      </div>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
