import { Link, NavLink, Navigate, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../auth.js';

export interface NavItem {
  to: string;
  label: string;
}

export const PRIMARY_NAV_ITEMS: readonly NavItem[] = [
  { to: '/workspaces', label: 'Workspaces' },
  { to: '/models', label: 'Models' },
  { to: '/suites', label: 'Suites' },
  { to: '/runs/new', label: 'New Run' },
  { to: '/leaderboards', label: 'Leaderboards' },
  { to: '/analytics', label: 'Analytics' },
] as const;

export function RequireAuth() {
  const { status, isAuthenticated } = useAuth();
  const location = useLocation();

  if (status === 'loading') {
    return (
      <div className="ef-main" role="status">
        Checking session…
      </div>
    );
  }

  if (!isAuthenticated) {
    return <Navigate to="/" replace state={{ from: location.pathname }} />;
  }

  return <Outlet />;
}

export function AppLayout() {
  const { user, logout } = useAuth();

  return (
    <div className="ef-shell">
      <header className="ef-header">
        <Link to="/workspaces" className="ef-brand">
          <span>EvalForge</span>
          <span className="ef-brand-badge">Polyglot Arena</span>
        </Link>

        <nav className="ef-nav" aria-label="Primary navigation">
          {PRIMARY_NAV_ITEMS.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              className={({ isActive }) =>
                isActive ? 'ef-nav-link active' : 'ef-nav-link'
              }
            >
              {item.label}
            </NavLink>
          ))}
        </nav>

        {user && (
          <div className="ef-user-bar">
            <span data-testid="current-username">{user.username}</span>
            <span
              className={`ef-role-pill role-${user.role}`}
              data-testid="current-user-role"
            >
              {user.role}
            </span>
            <button
              type="button"
              className="ef-btn ef-btn-secondary"
              onClick={logout}
            >
              Sign Out
            </button>
          </div>
        )}
      </header>

      <main className="ef-main">
        <Outlet />
      </main>
    </div>
  );
}
