import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import type { Model } from '../../shared/domain.js';
import { useAuth } from '../auth.js';

export function ModelsPage() {
  const { api, canManageCatalog, isViewer } = useAuth();
  const [models, setModels] = useState<Model[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Create form state
  const [name, setName] = useState('');
  const [provider, setProvider] = useState('ollama');
  const [quantization, setQuantization] = useState('Q4_K_M');
  const [costPer1kTokens, setCostPer1kTokens] = useState('0');
  const [creating, setCreating] = useState(false);

  // Edit form state
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editName, setEditName] = useState('');
  const [editProvider, setEditProvider] = useState('');
  const [editQuantization, setEditQuantization] = useState('');
  const [editCost, setEditCost] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  const loadModels = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.listModels();
      setModels(res.models);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load models');
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void loadModels();
  }, [loadModels]);

  const handleCreate = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);

    const parsedCost = Number(costPer1kTokens);
    if (!Number.isFinite(parsedCost) || parsedCost < 0) {
      setError('Cost per 1K tokens must be a non-negative number');
      return;
    }

    setCreating(true);
    try {
      const created = await api.createModel({
        name: name.trim(),
        provider: provider.trim(),
        quantization: quantization.trim(),
        costPer1kTokens: parsedCost,
      });
      setModels((prev) => [...prev, created]);
      setName('');
      setProvider('ollama');
      setQuantization('Q4_K_M');
      setCostPer1kTokens('0');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to register model');
    } finally {
      setCreating(false);
    }
  };

  const startEdit = (model: Model) => {
    setEditingId(model.modelId);
    setEditName(model.name);
    setEditProvider(model.provider);
    setEditQuantization(model.quantization);
    setEditCost(String(model.costPer1kTokens));
    setError(null);
  };

  const cancelEdit = () => {
    setEditingId(null);
  };

  const handleSaveEdit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (editingId === null) return;
    setError(null);

    const parsedCost = Number(editCost);
    if (!Number.isFinite(parsedCost) || parsedCost < 0) {
      setError('Cost per 1K tokens must be a non-negative number');
      return;
    }

    setSavingEdit(true);
    try {
      const updated = await api.updateModel(editingId, {
        name: editName.trim(),
        provider: editProvider.trim(),
        quantization: editQuantization.trim(),
        costPer1kTokens: parsedCost,
      });
      setModels((prev) =>
        prev.map((m) => (m.modelId === updated.modelId ? updated : m)),
      );
      setEditingId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update model');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleDelete = async (model: Model) => {
    setError(null);
    try {
      await api.deleteModel(model.modelId);
      setModels((prev) => prev.filter((m) => m.modelId !== model.modelId));
      if (editingId === model.modelId) {
        setEditingId(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete model');
    }
  };

  return (
    <div>
      <div className="ef-page-header">
        <div>
          <h1>Model Registry</h1>
          <p className="ef-subtitle">
            Standardized local &amp; quantized LLM configurations stored in SQL.
          </p>
        </div>
      </div>

      {!canManageCatalog && (
        <div className="ef-alert ef-alert-info" role="note">
          {isViewer
            ? 'Read-only view: viewer accounts can inspect registered models, but cannot create, edit, or delete models.'
            : 'Read-only catalog: only admin accounts can create, edit, or delete models.'}
        </div>
      )}

      {error && (
        <div className="ef-alert ef-alert-error" role="alert">
          {error}
        </div>
      )}

      {canManageCatalog && (
        <section className="ef-card ef-section" aria-label="Register model">
          <h2 style={{ fontSize: '1.15rem', marginBottom: '0.75rem' }}>
            Register New Model
          </h2>
          <form className="ef-form-inline" onSubmit={handleCreate}>
            <div className="ef-field">
              <label htmlFor="model-name">Model Name</label>
              <input
                id="model-name"
                name="name"
                type="text"
                maxLength={100}
                placeholder="qwen2.5-7b-q4"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>

            <div className="ef-field">
              <label htmlFor="model-provider">Provider</label>
              <input
                id="model-provider"
                name="provider"
                type="text"
                maxLength={50}
                required
                value={provider}
                onChange={(e) => setProvider(e.target.value)}
              />
            </div>

            <div className="ef-field">
              <label htmlFor="model-quantization">Quantization</label>
              <input
                id="model-quantization"
                name="quantization"
                type="text"
                maxLength={20}
                required
                value={quantization}
                onChange={(e) => setQuantization(e.target.value)}
              />
            </div>

            <div className="ef-field">
              <label htmlFor="model-cost">Cost per 1K Tokens</label>
              <input
                id="model-cost"
                name="costPer1kTokens"
                type="number"
                min={0}
                step="any"
                required
                value={costPer1kTokens}
                onChange={(e) => setCostPer1kTokens(e.target.value)}
              />
            </div>

            <button
              type="submit"
              className="ef-btn ef-btn-primary"
              disabled={creating}
            >
              {creating ? 'Registering…' : 'Register Model'}
            </button>
          </form>
        </section>
      )}

      {canManageCatalog && editingId !== null && (
        <section className="ef-card ef-section" aria-label="Edit model">
          <h2 style={{ fontSize: '1.15rem', marginBottom: '0.75rem' }}>
            Edit Model #{editingId}
          </h2>
          <form className="ef-form-inline" onSubmit={handleSaveEdit}>
            <div className="ef-field">
              <label htmlFor="edit-model-name">Edit Model Name</label>
              <input
                id="edit-model-name"
                name="name"
                type="text"
                maxLength={100}
                required
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
              />
            </div>

            <div className="ef-field">
              <label htmlFor="edit-model-provider">Edit Provider</label>
              <input
                id="edit-model-provider"
                name="provider"
                type="text"
                maxLength={50}
                required
                value={editProvider}
                onChange={(e) => setEditProvider(e.target.value)}
              />
            </div>

            <div className="ef-field">
              <label htmlFor="edit-model-quantization">Edit Quantization</label>
              <input
                id="edit-model-quantization"
                name="quantization"
                type="text"
                maxLength={20}
                required
                value={editQuantization}
                onChange={(e) => setEditQuantization(e.target.value)}
              />
            </div>

            <div className="ef-field">
              <label htmlFor="edit-model-cost">Edit Cost per 1K Tokens</label>
              <input
                id="edit-model-cost"
                name="costPer1kTokens"
                type="number"
                min={0}
                step="any"
                required
                value={editCost}
                onChange={(e) => setEditCost(e.target.value)}
              />
            </div>

            <div className="ef-actions">
              <button
                type="submit"
                className="ef-btn ef-btn-primary"
                disabled={savingEdit}
              >
                {savingEdit ? 'Saving…' : 'Save Model'}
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

      <section className="ef-card" aria-label="Registered models">
        <h2 style={{ fontSize: '1.15rem', marginBottom: '0.75rem' }}>
          Registered Models ({models.length})
        </h2>

        {loading ? (
          <p role="status">Loading models…</p>
        ) : models.length === 0 ? (
          <p className="ef-muted" style={{ margin: 0 }}>
            No models registered yet.
          </p>
        ) : (
          <table className="ef-table">
            <thead>
              <tr>
                <th>ID</th>
                <th>Model Name</th>
                <th>Provider</th>
                <th>Quantization</th>
                <th>Cost / 1K Tokens</th>
                {canManageCatalog && <th>Actions</th>}
              </tr>
            </thead>
            <tbody>
              {models.map((model) => (
                <tr
                  key={model.modelId}
                  data-testid={`model-row-${model.modelId}`}
                >
                  <td>#{model.modelId}</td>
                  <td>{model.name}</td>
                  <td>{model.provider}</td>
                  <td>{model.quantization}</td>
                  <td>${model.costPer1kTokens.toFixed(4)}</td>
                  {canManageCatalog && (
                    <td>
                      <div className="ef-actions">
                        <button
                          type="button"
                          className="ef-btn ef-btn-secondary"
                          aria-label={`Edit ${model.name}`}
                          onClick={() => startEdit(model)}
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          className="ef-btn ef-btn-danger"
                          aria-label={`Delete ${model.name}`}
                          onClick={() => void handleDelete(model)}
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
