import {
  BrowserRouter,
  MemoryRouter,
  Navigate,
  Route,
  Routes,
} from 'react-router-dom';
import type { EvalForgeApiClient, TokenStorage } from './api.js';
import { AuthProvider } from './auth.js';
import type { AuthSession } from './auth.js';
import { AppLayout, RequireAuth } from './components/AppLayout.js';
import { AuthPage } from './pages/AuthPage.js';
import { ModelsPage } from './pages/ModelsPage.js';
import { AnalyticsPage } from './pages/AnalyticsPage.js';
import { LeaderboardsPage } from './pages/LeaderboardsPage.js';
import { NewRunPage } from './pages/NewRunPage.js';
import { RunTraceDetailPage } from './pages/RunTraceDetailPage.js';
import { SuitesPage } from './pages/SuitesPage.js';
import { WorkspaceDetailPage } from './pages/WorkspaceDetailPage.js';
import { WorkspacesPage } from './pages/WorkspacesPage.js';

export function EvalForgeRoutes() {
  return (
    <Routes>
      <Route path="/" element={<AuthPage />} />
      <Route element={<RequireAuth />}>
        <Route element={<AppLayout />}>
          <Route path="/workspaces" element={<WorkspacesPage />} />
          <Route path="/workspaces/:id" element={<WorkspaceDetailPage />} />
          <Route path="/models" element={<ModelsPage />} />
          <Route path="/suites" element={<SuitesPage />} />
          <Route path="/runs" element={<Navigate to="/runs/new" replace />} />
          <Route path="/runs/new" element={<NewRunPage />} />
          <Route path="/runs/:id" element={<RunTraceDetailPage />} />
          <Route path="/leaderboards" element={<LeaderboardsPage />} />
          <Route path="/analytics" element={<AnalyticsPage />} />
        </Route>
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

export interface AppProps {
  api?: EvalForgeApiClient;
  storage?: TokenStorage | null;
  initialSession?: AuthSession | null;
  initialEntries?: string[];
}

export function App({
  api,
  storage,
  initialSession,
  initialEntries,
}: AppProps = {}) {
  const content = (
    <AuthProvider
      {...(api !== undefined ? { api } : {})}
      {...(storage !== undefined ? { storage } : {})}
      {...(initialSession !== undefined ? { initialSession } : {})}
    >
      <EvalForgeRoutes />
    </AuthProvider>
  );

  if (initialEntries !== undefined) {
    return <MemoryRouter initialEntries={initialEntries}>{content}</MemoryRouter>;
  }

  return <BrowserRouter>{content}</BrowserRouter>;
}
