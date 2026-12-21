import { useState } from 'react';
import type { FormEvent } from 'react';
import { Navigate } from 'react-router-dom';
import { useAuth } from '../auth.js';

type AuthMode = 'signin' | 'register';

export function AuthPage() {
  const { status, isAuthenticated, login, register } = useAuth();
  const [mode, setMode] = useState<AuthMode>('signin');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (status === 'loading') {
    return (
      <div className="ef-auth-container" role="status">
        Checking session…
      </div>
    );
  }

  if (isAuthenticated) {
    return <Navigate to="/workspaces" replace />;
  }

  const switchMode = (nextMode: AuthMode) => {
    setMode(nextMode);
    setError(null);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      if (mode === 'signin') {
        await login({ username: username.trim(), password });
      } else {
        await register({
          username: username.trim(),
          email: email.trim(),
          password,
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="ef-auth-container">
      <h1>EvalForge</h1>
      <p className="ef-subtitle" style={{ marginBottom: '1.25rem' }}>
        Polyglot SQL + MongoDB evaluation arena for local LLMs and multi-agent benchmarks.
      </p>

      <div className="ef-tabs" role="tablist" aria-label="Authentication mode">
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'signin'}
          className={mode === 'signin' ? 'ef-tab active' : 'ef-tab'}
          onClick={() => switchMode('signin')}
        >
          Sign In
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'register'}
          className={mode === 'register' ? 'ef-tab active' : 'ef-tab'}
          onClick={() => switchMode('register')}
        >
          Create Account
        </button>
      </div>

      {error && (
        <div className="ef-alert ef-alert-error" role="alert">
          {error}
        </div>
      )}

      <form className="ef-form" onSubmit={handleSubmit}>
        <div className="ef-field">
          <label htmlFor="auth-username">
            {mode === 'signin' ? 'Username or Email' : 'Username'}
          </label>
          <input
            id="auth-username"
            name="username"
            type="text"
            autoComplete="username"
            required
            value={username}
            onChange={(e) => setUsername(e.target.value)}
          />
        </div>

        {mode === 'register' && (
          <div className="ef-field">
            <label htmlFor="auth-email">Email</label>
            <input
              id="auth-email"
              name="email"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>
        )}

        <div className="ef-field">
          <label htmlFor="auth-password">Password</label>
          <input
            id="auth-password"
            name="password"
            type="password"
            autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </div>

        <button
          type="submit"
          className="ef-btn ef-btn-primary"
          disabled={submitting}
        >
          {submitting
            ? 'Please wait…'
            : mode === 'signin'
              ? 'Sign In'
              : 'Register Account'}
        </button>
      </form>
    </div>
  );
}
